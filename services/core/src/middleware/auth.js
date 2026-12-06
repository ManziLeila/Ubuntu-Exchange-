const jwt = require('jsonwebtoken');
const logger = require('../utils/logger');
const prisma = require('../utils/prisma');

/**
 * Middleware: verify end-user JWT (Authorization: Bearer <token>)
 */
function authenticate(req, res, next) {
  try {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Missing or invalid Authorization header' });
    }
    const token = header.split(' ')[1];
    const payload = jwt.verify(token, process.env.JWT_SECRET);
    req.user = { ...payload, id: payload.sub }; // normalise: id === sub
    next();
  } catch (err) {
    logger.warn({ msg: 'JWT verification failed', error: err.message });
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

/**
 * Middleware factory: restrict to specific roles
 */
function authorize(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({ error: 'Insufficient permissions' });
    }
    next();
  };
}

/**
 * Middleware: verify internal service-to-service JWT
 */
function authenticateService(req, res, next) {
  try {
    const header = req.headers['x-service-token'];
    if (!header) {
      return res.status(401).json({ error: 'Missing service token' });
    }
    const payload = jwt.verify(header, process.env.SERVICE_JWT_SECRET);
    req.service = payload;
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid service token' });
  }
}

const ROLES = {
  CLIENT: 'client',
  AGENT: 'agent',
  ADMIN: 'admin',
  CEO: 'ceo',
  FINANCE: 'finance',
  MLRO: 'mlro',
  OPS: 'ops',
  TECH: 'tech',
};

/** Staff roles that may access Ubuntu Intelligence surfaces */
const INTELLIGENCE_ROLES = [
  ROLES.ADMIN,
  ROLES.CEO,
  ROLES.FINANCE,
  ROLES.MLRO,
  ROLES.OPS,
  ROLES.TECH,
];

/**
 * Middleware: require approved KYC before allowing sensitive operations.
 * Source of truth is the KYC application row in Postgres (not Redis).
 * Set KYC_REQUIRED=false only for local demos.
 */
async function requireKyc(req, res, next) {
  try {
    if (process.env.KYC_REQUIRED === 'false') return next();
    if (!req.user) return res.status(401).json({ error: 'Unauthenticated' });
    // Staff roles are not subject to client KYC
    if (req.user.role !== ROLES.CLIENT) return next();

    const app = await prisma.kycApplication.findUnique({
      where: { userId: req.user.id },
      select: { status: true },
    });

    if (!app || app.status !== 'APPROVED') {
      return res.status(403).json({
        error: 'KYC verification required before sending money. Submit documents and wait for admin approval.',
        code: 'KYC_REQUIRED',
        kycStatus: app?.status || 'NOT_STARTED',
      });
    }
    return next();
  } catch (err) {
    logger.error({ msg: 'requireKyc failed', error: err.message });
    return res.status(503).json({ error: 'Unable to verify KYC status', code: 'KYC_CHECK_FAILED' });
  }
}

module.exports = { authenticate, authorize, authenticateService, ROLES, INTELLIGENCE_ROLES, requireKyc };
