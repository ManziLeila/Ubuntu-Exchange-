const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const prisma = require('../utils/prisma');
const logger = require('../utils/logger');
const { generateResetToken } = require('../utils/helpers');
const otpService = require('./otpService');
const Bull = require('bull');

const notifQueue = new Bull('notifications', process.env.REDIS_URL, {
  redis: { enableOfflineQueue: false, maxRetriesPerRequest: null, retryStrategy: (n) => Math.min(n * 5000, 60000) }
});
let _authQueueErrLogged = false;
notifQueue.on('error', (err) => {
  if (!_authQueueErrLogged) { console.error('[core] authService queue: Redis unavailable, email notifications disabled'); _authQueueErrLogged = true; }
});

const BCRYPT_ROUNDS = 12;
const MAX_LOGIN_ATTEMPTS = 10;
const LOCKOUT_MINUTES = 30;
const WINDOW_MINUTES = 15;

async function register(data, requestId) {
  const { email, name, password, country, msisdn } = data;

  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    const err = new Error('Email already registered');
    err.status = 409;
    throw err;
  }

  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);

  const user = await prisma.$transaction(async (tx) => {
    const u = await tx.user.create({
      data: { email, name, passwordHash, country, msisdn, role: 'client', status: 'pending' }
    });
    // Create wallet for client
    await tx.clientWallet.create({ data: { userId: u.id, currency: 'RWF' } });
    // Audit
    await tx.auditLog.create({
      data: {
        entityType: 'user', entityId: u.id, action: 'register',
        actorId: u.id, actorRole: 'client',
        payload: { email, name }, requestId
      }
    });
    return u;
  });

  // Generate email verification OTP (welcome email sent after verification)
  const { otpId } = await otpService.generateOtp(user.id, 'email_verify');

  logger.info({ msg: 'User registered (pending verification)', userId: user.id, requestId });
  return { requiresVerification: true, otpId, userId: user.id };
}

async function login(email, password, requestId) {
  const user = await prisma.user.findUnique({ where: { email } });

  // Check lockout
  if (user?.lockedUntil && user.lockedUntil > new Date()) {
    const err = new Error('Account locked. Please try again later or check your email.');
    err.status = 423;
    throw err;
  }

  const valid = user && await bcrypt.compare(password, user.passwordHash);

  if (!valid) {
    if (user) {
      const attempts = user.loginAttempts + 1;
      const lockedUntil = attempts >= MAX_LOGIN_ATTEMPTS
        ? new Date(Date.now() + LOCKOUT_MINUTES * 60 * 1000)
        : null;

      await prisma.user.update({
        where: { id: user.id },
        data: { loginAttempts: attempts, lockedUntil }
      });

      if (lockedUntil) {
        await notifQueue.add('send_email', {
          template: 'account_locked',
          to: user.email,
          data: { name: user.name, lockMinutes: LOCKOUT_MINUTES },
          idempotency_key: `lock_${user.id}_${Date.now()}`
        });
      }
    }

    await prisma.auditLog.create({
      data: {
        entityType: 'session', entityId: user?.id || 'unknown',
        action: 'login_failed', payload: { email }, requestId
      }
    });

    const err = new Error('Invalid email or password');
    err.status = 401;
    throw err;
  }

  // Block unverified accounts
  if (user.status === 'pending') {
    const err = new Error('Please verify your email address before signing in.');
    err.status = 403;
    err.code = 'EMAIL_NOT_VERIFIED';
    throw err;
  }

  if (user.status === 'suspended' || user.status === 'deleted') {
    const err = new Error(user.status === 'deleted'
      ? 'Account no longer exists. Please contact support.'
      : 'Account suspended. Please contact support.');
    err.status = 403;
    throw err;
  }

  // Reset login attempts on success
  await prisma.user.update({
    where: { id: user.id },
    data: { loginAttempts: 0, lockedUntil: null }
  });

  const tokens = generateTokens(user);

  await prisma.auditLog.create({
    data: {
      entityType: 'session', entityId: user.id,
      action: 'login', actorId: user.id, actorRole: user.role,
      payload: { email }, requestId
    }
  });

  return { user: sanitizeUser(user), ...tokens };
}

async function refreshToken(refreshToken) {
  try {
    const payload = jwt.verify(refreshToken, process.env.JWT_REFRESH_SECRET);
    const user = await prisma.user.findUnique({ where: { id: payload.sub } });
    if (!user || user.status === 'suspended' || user.status === 'deleted') {
      throw new Error('User not found or suspended');
    }
    return generateTokens(user);
  } catch (err) {
    const e = new Error('Invalid refresh token');
    e.status = 401;
    throw e;
  }
}

async function forgotPassword(email, requestId) {
  const user = await prisma.user.findUnique({ where: { email } });
  // Always return success to prevent user enumeration
  if (!user) return;

  const token = generateResetToken();
  const expiresAt = new Date(Date.now() + 60 * 60 * 1000); // 1 hour

  await prisma.user.update({
    where: { id: user.id },
    data: { resetToken: token, resetTokenExpiresAt: expiresAt }
  });

  const resetUrl = `${process.env.FRONTEND_URL}/reset-password?token=${token}`;
  await notifQueue.add('send_email', {
    template: 'password_reset',
    to: email,
    data: { name: user.name, resetUrl, expiresInHours: 1 },
    idempotency_key: `reset_${user.id}_${token}`
  });
}

async function resetPassword(token, newPassword, requestId) {
  const user = await prisma.user.findFirst({
    where: {
      resetToken: token,
      resetTokenExpiresAt: { gt: new Date() }
    }
  });

  if (!user) {
    const err = new Error('Invalid or expired reset token');
    err.status = 400;
    throw err;
  }

  const passwordHash = await bcrypt.hash(newPassword, BCRYPT_ROUNDS);
  await prisma.user.update({
    where: { id: user.id },
    data: { passwordHash, resetToken: null, resetTokenExpiresAt: null, loginAttempts: 0 }
  });

  await prisma.auditLog.create({
    data: {
      entityType: 'user', entityId: user.id,
      action: 'password_reset', actorId: user.id,
      payload: {}, requestId
    }
  });
}

async function verifyEmail(userId, otpId, code) {
  await otpService.verifyOtp(userId, otpId, code, 'email_verify');

  const existing = await prisma.user.findUnique({ where: { id: userId } });
  // Clients stay pending_kyc until admin approves KYC; staff/agents can go active
  const nextStatus = existing?.role === 'client' ? 'pending_kyc' : 'active';

  const user = await prisma.user.update({
    where: { id: userId },
    data: { status: nextStatus },
  });

  if (user.role === 'client') {
    await prisma.kycApplication.upsert({
      where: { userId: user.id },
      create: { userId: user.id, status: 'PENDING' },
      update: {},
    });
  }

  // Send welcome email now that account is verified
  await notifQueue.add('send_email', {
    template: 'welcome_client',
    to: user.email,
    data: { name: user.name },
    idempotency_key: `welcome_${user.id}`,
  });

  logger.info({ msg: 'Email verified', userId, status: nextStatus });
  return sanitizeUser(user);
}

async function resendVerificationOtp(userId) {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) {
    const err = new Error('User not found');
    err.status = 404;
    throw err;
  }
  if (user.status !== 'pending') {
    const err = new Error('Account is already verified');
    err.status = 400;
    throw err;
  }

  const { otpId } = await otpService.generateOtp(userId, 'email_verify');
  return { otpId };
}

// ── Helpers ───────────────────────────────────────────────────────────────────
function generateTokens(user) {
  const payload = { sub: user.id, email: user.email, role: user.role };
  const accessToken = jwt.sign(payload, process.env.JWT_SECRET, {
    expiresIn: process.env.JWT_EXPIRES_IN || '30m'
  });
  const refreshToken = jwt.sign({ sub: user.id }, process.env.JWT_REFRESH_SECRET, {
    expiresIn: process.env.JWT_REFRESH_EXPIRES_IN || '7d'
  });
  return { accessToken, refreshToken };
}

function sanitizeUser(user) {
  const { passwordHash, resetToken, resetTokenExpiresAt, loginAttempts, lockedUntil, ...safe } = user;
  return safe;
}

async function googleAuth(idToken, requestId) {
  const response = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${idToken}`);

  if (!response.ok) {
    const err = new Error('Invalid Google token');
    err.status = 401;
    throw err;
  }

  const { sub: googleId, email, name } = await response.json();

  if (!email) {
    const err = new Error('Google account has no email address');
    err.status = 400;
    throw err;
  }

  // Find existing user by googleId or email (ignore soft-deleted rows)
  let user = await prisma.user.findFirst({
    where: {
      OR: [{ googleId }, { email }],
      status: { not: 'deleted' },
    },
  });
  let isNewUser = false;

  // If a soft-deleted row still holds this googleId, free it so re-registration works
  if (googleId) {
    const deletedHit = await prisma.user.findFirst({
      where: { googleId, status: 'deleted' },
      select: { id: true },
    });
    if (deletedHit) {
      await prisma.user.update({
        where: { id: deletedHit.id },
        data: { googleId: null },
      });
    }
  }

  if (user) {
    if (user.status === 'suspended') {
      const err = new Error('Account suspended');
      err.status = 403;
      throw err;
    }
    // Link googleId if they previously registered with email
    if (!user.googleId) {
      user = await prisma.user.update({
        where: { id: user.id },
        data: { googleId },
      });
    }
    // Existing client without KYC approval must stay pending_kyc
    if (user.role === 'client' && user.status === 'active') {
      const kycRow = await prisma.kycApplication.findUnique({
        where: { userId: user.id },
        select: { status: true },
      });
      if (!kycRow || kycRow.status !== 'APPROVED') {
        user = await prisma.user.update({
          where: { id: user.id },
          data: { status: 'pending_kyc' },
        });
      }
    }
  } else {
    // New Google user (including previously removed accounts re-registering):
    // can sign in, but is pending_kyc until admin approves.
    isNewUser = true;
    user = await prisma.$transaction(async (tx) => {
      const u = await tx.user.create({
        data: { email, name, googleId, role: 'client', status: 'pending_kyc' },
      });
      await tx.clientWallet.create({ data: { userId: u.id, currency: 'RWF' } });
      await tx.kycApplication.create({
        data: { userId: u.id, status: 'PENDING' },
      });
      await tx.auditLog.create({
        data: {
          entityType: 'user', entityId: u.id, action: 'register_google',
          actorId: u.id, actorRole: 'client',
          payload: { email, name }, requestId,
        },
      });
      return u;
    });

    await notifQueue.add('send_email', {
      template: 'welcome_client',
      to: email,
      data: { name },
      idempotency_key: `welcome_${user.id}`,
    });

    logger.info({ msg: 'User registered via Google (pending_kyc)', userId: user.id, requestId });
  }

  const kyc = await prisma.kycApplication.findUnique({
    where: { userId: user.id },
    select: { status: true },
  });

  const tokens = generateTokens(user);
  return {
    user: sanitizeUser(user),
    ...tokens,
    isNewUser,
    kycStatus: kyc?.status || 'NOT_STARTED',
    kycRequired: user.role === 'client' && kyc?.status !== 'APPROVED',
  };
}

module.exports = { register, login, googleAuth, refreshToken, forgotPassword, resetPassword, verifyEmail, resendVerificationOtp };
