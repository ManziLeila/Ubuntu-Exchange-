const express = require('express');
const router = express.Router();
const { authenticate, authorize, ROLES } = require('../middleware/auth');
const { systemConfigSchema, transactionLimitSchema } = require('../middleware/validate');
const prisma = require('../utils/prisma');

router.get('/config', authenticate, authorize(ROLES.ADMIN), async (req, res, next) => {
  try {
    const configs = await prisma.systemConfig.findMany({ orderBy: [{ category: 'asc' }, { key: 'asc' }] });
    res.json({ configs });
  } catch (err) { next(err); }
});

router.put('/config/:key', authenticate, authorize(ROLES.ADMIN), async (req, res, next) => {
  try {
    const parsed = systemConfigSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Validation failed', details: parsed.error.issues });
    const config = await prisma.systemConfig.upsert({
      where: { key: req.params.key },
      update: { value: parsed.data.value, description: parsed.data.description, updatedBy: req.user.id, category: parsed.data.category },
      create: { key: req.params.key, value: parsed.data.value, description: parsed.data.description, updatedBy: req.user.id, category: parsed.data.category || 'general' },
    });
    res.json(config);
  } catch (err) { next(err); }
});

router.get('/users', authenticate, authorize(ROLES.ADMIN), async (req, res, next) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 20;
    const where = { status: { not: 'deleted' } };
    if (req.query.role) where.role = req.query.role;
    if (req.query.status) where.status = req.query.status;
    if (req.query.search) {
      where.OR = [
        { name: { contains: req.query.search, mode: 'insensitive' } },
        { email: { contains: req.query.search, mode: 'insensitive' } },
      ];
    }
    const skip = (page - 1) * limit;
    const [users, total] = await Promise.all([
      prisma.user.findMany({
        where,
        select: { id: true, name: true, email: true, role: true, status: true, country: true, msisdn: true, createdAt: true, loginAttempts: true, lockedUntil: true },
        orderBy: { createdAt: 'desc' },
        skip, take: limit,
      }),
      prisma.user.count({ where }),
    ]);
    res.json({ users, total, page, totalPages: Math.ceil(total / limit) });
  } catch (err) { next(err); }
});

router.put('/users/:id/role', authenticate, authorize(ROLES.ADMIN), async (req, res, next) => {
  try {
    const validRoles = Object.values(ROLES);
    if (!validRoles.includes(req.body.role)) {
      return res.status(400).json({ error: `Invalid role. Valid roles: ${validRoles.join(', ')}` });
    }
    if (req.params.id === req.user.id) {
      return res.status(400).json({ error: 'Cannot change your own role' });
    }
    const user = await prisma.user.update({
      where: { id: req.params.id },
      data: { role: req.body.role },
      select: { id: true, name: true, email: true, role: true },
    });
    res.json(user);
  } catch (err) { next(err); }
});

router.put('/users/:id/status', authenticate, authorize(ROLES.ADMIN), async (req, res, next) => {
  try {
    const { status } = req.body;
    if (!['active', 'suspended', 'pending'].includes(status)) {
      return res.status(400).json({ error: 'Invalid status' });
    }
    const user = await prisma.user.update({
      where: { id: req.params.id },
      data: { status },
      select: { id: true, name: true, email: true, status: true },
    });
    res.json(user);
  } catch (err) { next(err); }
});

async function softDeleteUser(userId, actor) {
  if (userId === actor.id) {
    const err = new Error('Cannot delete your own account');
    err.status = 400;
    throw err;
  }

  const existing = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, name: true, email: true, role: true, status: true },
  });
  if (!existing || existing.status === 'deleted') {
    const err = new Error('User not found');
    err.status = 404;
    throw err;
  }

  const user = await prisma.user.update({
    where: { id: userId },
    data: {
      status: 'deleted',
      email: `deleted+${userId}@removed.local`,
      name: 'Removed User',
      msisdn: null,
      passwordHash: null,
      googleId: null,
      resetToken: null,
      resetTokenExpiresAt: null,
      loginAttempts: 0,
      lockedUntil: null,
    },
    select: { id: true, status: true },
  });

  await prisma.auditLog.create({
    data: {
      entityType: 'user',
      entityId: existing.id,
      action: 'user_deleted',
      actorId: actor.id,
      actorRole: actor.role,
      payload: {
        previousEmail: existing.email,
        previousName: existing.name,
        previousRole: existing.role,
      },
    },
  });

  return user;
}

/** Soft-delete user: revoke access, free email/google for re-registration, keep transfer history */
router.delete('/users/:id', authenticate, authorize(ROLES.ADMIN), async (req, res, next) => {
  try {
    const user = await softDeleteUser(req.params.id, req.user);
    res.json({ ok: true, user });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

/** Bulk soft-delete users */
router.post('/users/bulk-delete', authenticate, authorize(ROLES.ADMIN), async (req, res, next) => {
  try {
    const ids = Array.isArray(req.body?.ids) ? [...new Set(req.body.ids.filter(Boolean))] : [];
    if (!ids.length) return res.status(400).json({ error: 'ids array is required' });
    if (ids.length > 100) return res.status(400).json({ error: 'Maximum 100 users per request' });

    const deleted = [];
    const skipped = [];

    for (const id of ids) {
      try {
        await softDeleteUser(id, req.user);
        deleted.push(id);
      } catch (err) {
        skipped.push({ id, error: err.message || 'Failed' });
      }
    }

    res.json({ ok: true, deleted: deleted.length, skipped });
  } catch (err) { next(err); }
});

router.get('/audit', authenticate, authorize(ROLES.ADMIN), async (req, res, next) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = Math.min(parseInt(req.query.limit) || 50, 100);
    const where = {};
    if (req.query.actorId) where.actorId = req.query.actorId;
    if (req.query.entityType) where.entityType = req.query.entityType;
    if (req.query.action) where.action = req.query.action;
    if (req.query.dateFrom || req.query.dateTo) {
      where.createdAt = {};
      if (req.query.dateFrom) where.createdAt.gte = new Date(req.query.dateFrom);
      if (req.query.dateTo) where.createdAt.lte = new Date(req.query.dateTo);
    }
    const skip = (page - 1) * limit;
    const [logs, total] = await Promise.all([
      prisma.auditLog.findMany({
        where, orderBy: { createdAt: 'desc' }, skip, take: limit,
        include: { actor: { select: { id: true, name: true, email: true, role: true } } },
      }),
      prisma.auditLog.count({ where }),
    ]);
    res.json({ logs, total, page, totalPages: Math.ceil(total / limit) });
  } catch (err) { next(err); }
});

router.get('/platform-stats', authenticate, authorize(ROLES.ADMIN), async (req, res, next) => {
  try {
    const [
      totalUsers, totalTransfers, totalAgents, completedTransfers,
      pendingTransfers, totalRevenue, openAlerts, platformAccounts,
    ] = await Promise.all([
      prisma.user.count({ where: { status: { not: 'deleted' } } }),
      prisma.transfer.count(),
      prisma.user.count({ where: { role: 'agent', status: { not: 'deleted' } } }),
      prisma.transfer.count({ where: { status: 'COMPLETED' } }),
      prisma.transfer.count({ where: { status: 'PENDING_APPROVAL' } }),
      prisma.transfer.aggregate({ where: { status: 'COMPLETED' }, _sum: { fee: true } }),
      prisma.fraudAlert.count({ where: { status: 'OPEN' } }),
      prisma.platformAccount.findMany(),
    ]);
    res.json({
      totalUsers, totalTransfers, totalAgents, completedTransfers,
      pendingTransfers, openAlerts,
      totalRevenue: totalRevenue._sum.fee || 0,
      platformAccounts,
    });
  } catch (err) { next(err); }
});

router.post('/limits', authenticate, authorize(ROLES.ADMIN), async (req, res, next) => {
  try {
    const parsed = transactionLimitSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Validation failed', details: parsed.error.issues });
    const { role, maxSingleAmount, maxDailyAmount, maxMonthlyAmount, currency } = parsed.data;
    const key = `limits.${role}`;
    const config = await prisma.systemConfig.upsert({
      where: { key },
      update: { value: { maxSingleAmount, maxDailyAmount, maxMonthlyAmount, currency: currency || 'RWF' }, updatedBy: req.user.id },
      create: { key, value: { maxSingleAmount, maxDailyAmount, maxMonthlyAmount, currency: currency || 'RWF' }, category: 'limits', updatedBy: req.user.id },
    });
    res.json(config);
  } catch (err) { next(err); }
});

module.exports = router;
