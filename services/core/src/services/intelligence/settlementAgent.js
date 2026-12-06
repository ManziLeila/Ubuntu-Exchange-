const prisma = require('../../utils/prisma');
const { Decimal } = require('@prisma/client/runtime/library');
const { createProposal, isAgentAlive } = require('./modelRegistry');
const { emitEvent } = require('./canonicalEventService');

/**
 * A1 Settlement Intelligence — exact match first; fuzzy only as proposal.
 * Never posts ledger, releases payment, or closes settlement autonomously.
 */
async function runSettlementBatch({ actorId, actorRole } = {}) {
  if (!(await isAgentAlive('A1'))) {
    throw Object.assign(new Error('Settlement agent killed/disabled'), { status: 403 });
  }

  const transfers = await prisma.transfer.findMany({
    where: { status: { in: ['COMPLETED', 'PAYOUT_INITIATED', 'APPROVED', 'FUNDS_RECEIVED', 'PENDING_APPROVAL'] } },
    orderBy: { createdAt: 'desc' },
    take: 200,
  });

  const results = { matched: 0, exceptions: 0, proposals: 0, scanned: transfers.length };

  for (const t of transfers) {
    const collectionOk = Boolean(t.momoCollectionRef) || t.fundingMethod === 'wallet' || t.fundingMethod === 'cash';
    const payoutOk = Boolean(t.momoPayoutRef) || t.status !== 'COMPLETED';
    const ledgerLines = await prisma.platformLedger.count({ where: { transferId: t.id } });
    const chain = await prisma.blockchainMapping.findFirst({ where: { transferId: t.id } });

    const gaps = [];
    if (!collectionOk && ['FUNDS_RECEIVED', 'PENDING_APPROVAL', 'APPROVED', 'COMPLETED', 'PAYOUT_INITIATED'].includes(t.status)) {
      gaps.push('missing_collection');
    }
    if (t.status === 'COMPLETED' && !t.momoPayoutRef) gaps.push('missing_payout');
    if (ledgerLines === 0 && ['PENDING_APPROVAL', 'APPROVED', 'COMPLETED'].includes(t.status)) {
      gaps.push('missing_ledger');
    }

    if (gaps.length === 0 && t.status === 'COMPLETED') {
      const confidence = chain ? new Decimal('1.0000') : new Decimal('0.9800');
      const match = await prisma.settlementMatch.create({
        data: {
          transferId: t.id,
          urc: t.urc,
          collectionRef: t.momoCollectionRef,
          payoutRef: t.momoPayoutRef,
          blockchainRef: chain?.chainRef || null,
          matchType: 'exact',
          confidence,
          status: 'PROPOSED',
          evidence: {
            status: t.status,
            sendAmount: t.sendAmount.toString(),
            recvAmount: t.recvAmount.toString(),
            corridor: t.corridor,
            ledgerLines,
            hasBlockchain: Boolean(chain),
          },
        },
      });
      await createProposal({
        agentCode: 'A1',
        entityType: 'transfer',
        entityId: t.id,
        proposalType: 'match',
        confidence,
        payload: { matchId: match.id, urc: t.urc, type: 'exact' },
      });
      results.matched += 1;
      results.proposals += 1;
    } else if (gaps.length) {
      for (const breakType of gaps) {
        const existing = await prisma.settlementException.findFirst({
          where: { transferId: t.id, breakType, status: { in: ['OPEN', 'INVESTIGATING'] } },
        });
        if (existing) continue;
        await prisma.settlementException.create({
          data: {
            transferId: t.id,
            urc: t.urc,
            breakType,
            severity: breakType === 'missing_payout' ? 'HIGH' : 'MEDIUM',
            status: 'OPEN',
            details: {
              transferStatus: t.status,
              momoCollectionRef: t.momoCollectionRef,
              momoPayoutRef: t.momoPayoutRef,
              ledgerLines,
            },
          },
        });
        await emitEvent({
          transferId: t.id,
          urc: t.urc,
          eventType: 'exception_opened',
          sourceSystem: 'ai_agent',
          actorId,
          actorRole,
          payload: { agent: 'A1', breakType },
        });
        results.exceptions += 1;
      }
    }
  }

  return results;
}

async function listMatches({ status, limit = 50 } = {}) {
  const where = {};
  if (status) where.status = status;
  return prisma.settlementMatch.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    take: Math.min(limit, 200),
  });
}

async function listExceptions({ status, limit = 50 } = {}) {
  const where = {};
  if (status) where.status = status;
  return prisma.settlementException.findMany({
    where,
    orderBy: { openedAt: 'desc' },
    take: Math.min(limit, 200),
  });
}

async function reviewMatch(id, { status, reviewedBy }) {
  if (!['ACCEPTED', 'REJECTED'].includes(status)) {
    throw Object.assign(new Error('Invalid match status'), { status: 400 });
  }
  return prisma.settlementMatch.update({
    where: { id },
    data: { status, reviewedBy, reviewedAt: new Date() },
  });
}

async function resolveException(id, { resolution, resolvedBy, status = 'RESOLVED' }) {
  const row = await prisma.settlementException.update({
    where: { id },
    data: {
      status,
      resolution,
      resolvedBy,
      resolvedAt: new Date(),
    },
  });
  await emitEvent({
    transferId: row.transferId,
    urc: row.urc,
    eventType: 'exception_resolved',
    sourceSystem: 'manual',
    actorId: resolvedBy,
    actorRole: 'finance',
    payload: { exceptionId: id, resolution },
  });
  return row;
}

async function settlementKpis() {
  const [proposed, accepted, openEx, transfersCompleted] = await Promise.all([
    prisma.settlementMatch.count({ where: { status: 'PROPOSED' } }),
    prisma.settlementMatch.count({ where: { status: 'ACCEPTED' } }),
    prisma.settlementException.count({ where: { status: 'OPEN' } }),
    prisma.transfer.count({ where: { status: 'COMPLETED' } }),
  ]);
  const autoMatchCoverage = transfersCompleted
    ? ((accepted + proposed) / transfersCompleted) * 100
    : 0;
  return {
    proposedMatches: proposed,
    acceptedMatches: accepted,
    openExceptions: openEx,
    completedTransfers: transfersCompleted,
    autoMatchCoveragePct: Number(autoMatchCoverage.toFixed(2)),
    precisionTarget: '≥99.5% before operational reliance',
    note: 'Targets from Master Plan — not claimed as achieved results',
  };
}

module.exports = {
  runSettlementBatch,
  listMatches,
  listExceptions,
  reviewMatch,
  resolveException,
  settlementKpis,
};
