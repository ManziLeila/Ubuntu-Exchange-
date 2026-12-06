const prisma = require('../../utils/prisma');
const logger = require('../../utils/logger');

/**
 * Emit a canonical TransactionEvent (Ubuntu Intelligence data foundation).
 * Non-blocking for callers — failures are logged, never throw into money path.
 */
async function emitEvent({
  transferId = null,
  urc = null,
  eventType,
  sourceSystem = 'core',
  sourceRef = null,
  correlationId = null,
  actorId = null,
  actorRole = null,
  amount = null,
  currency = null,
  payload = null,
  evidencePtr = null,
  schemaVersion = '1.0',
}) {
  try {
    if (!eventType) throw new Error('eventType required');
    return await prisma.transactionEvent.create({
      data: {
        transferId,
        urc,
        eventType,
        sourceSystem,
        sourceRef,
        correlationId: correlationId || transferId || urc,
        actorId,
        actorRole,
        amount,
        currency,
        payload: payload || undefined,
        evidencePtr,
        schemaVersion,
      },
    });
  } catch (err) {
    logger.error({ msg: 'canonicalEvent.emit failed', eventType, error: err.message });
    return null;
  }
}

async function listEvents({ transferId, urc, eventType, limit = 100 } = {}) {
  const where = {};
  if (transferId) where.transferId = transferId;
  if (urc) where.urc = urc;
  if (eventType) where.eventType = eventType;
  return prisma.transactionEvent.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    take: Math.min(limit, 500),
  });
}

module.exports = { emitEvent, listEvents };
