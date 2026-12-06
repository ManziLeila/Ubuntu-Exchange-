const prisma = require('../../utils/prisma');
const { Decimal } = require('@prisma/client/runtime/library');
const { createProposal, isAgentAlive } = require('./modelRegistry');

/**
 * A5 Financial Intelligence — deterministic metrics + narrative proposal.
 * Cannot journal, change pricing, or move liquidity.
 */
async function computeUnitEconomics({ days = 30 } = {}) {
  if (!(await isAgentAlive('A5'))) {
    throw Object.assign(new Error('Finance agent killed/disabled'), { status: 403 });
  }

  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const transfers = await prisma.transfer.findMany({
    where: { createdAt: { gte: since }, status: { in: ['COMPLETED', 'PENDING_APPROVAL', 'APPROVED'] } },
  });

  let feeIncome = new Decimal(0);
  let sendVolume = new Decimal(0);
  let completed = 0;
  for (const t of transfers) {
    feeIncome = feeIncome.plus(t.fee || 0);
    sendVolume = sendVolume.plus(t.sendAmount || 0);
    if (t.status === 'COMPLETED') completed += 1;
  }

  const n = transfers.length || 1;
  const costPerTransferEstimate = feeIncome.div(n).mul(0.35); // placeholder ops share until real cost stack
  const allInCustomerCostPct = sendVolume.gt(0)
    ? feeIncome.div(sendVolume).mul(100)
    : new Decimal(0);

  const metrics = {
    periodDays: days,
    transferCount: transfers.length,
    completedCount: completed,
    sendVolume: sendVolume.toFixed(2),
    feeIncome: feeIncome.toFixed(2),
    avgFee: feeIncome.div(n).toFixed(2),
    estimatedCostPerTransfer: costPerTransferEstimate.toFixed(2),
    allInCustomerCostPct: allInCustomerCostPct.toFixed(3),
    customerCostTarget: '1.5–1.9% (Master Plan target — not achieved claim)',
    contributionMarginEstimate: feeIncome.minus(costPerTransferEstimate.mul(n)).toFixed(2),
  };

  const narrative = [
    `Over the last ${days} days, ${transfers.length} transfers generated ${metrics.feeIncome} in fees on ${metrics.sendVolume} send volume.`,
    `Estimated all-in customer fee load is ${metrics.allInCustomerCostPct}% vs Master Plan target band 1.5–1.9%.`,
    `AI narrative only — Finance owns model; CEO approves investor statements; agent cannot post journals or change pricing.`,
  ].join(' ');

  const proposal = await createProposal({
    agentCode: 'A5',
    entityType: 'report',
    entityId: null,
    proposalType: 'finance_narrative',
    confidence: 0.85,
    payload: { metrics, narrative },
  });

  return { metrics, narrative, proposalId: proposal.id };
}

async function boardScorecard() {
  const [settlementOpen, kycPending, fraudOpen, completed24h, agents] = await Promise.all([
    prisma.settlementException.count({ where: { status: 'OPEN' } }),
    prisma.kycApplication.count({ where: { status: { in: ['PENDING', 'UNDER_REVIEW'] } } }),
    prisma.fraudAlert.count({ where: { status: 'OPEN' } }),
    prisma.transfer.count({
      where: { status: 'COMPLETED', completedAt: { gte: new Date(Date.now() - 86400000) } },
    }),
    prisma.aiModelRegistry.findMany({ orderBy: { agentCode: 'asc' } }),
  ]);

  return {
    asOf: new Date().toISOString(),
    settlementOpenExceptions: settlementOpen,
    kycPending,
    fraudOpen,
    completedTransfers24h: completed24h,
    agents: agents.map((a) => ({
      code: a.agentCode,
      name: a.name,
      status: a.status,
      version: a.version,
    })),
    regulatoryNote: 'DFSA ITL is an application pathway, not a granted licence. No live activity assumed authorised.',
    budgetNote: 'AI programme US$90,000 within existing US$136,000 technology envelope.',
  };
}

module.exports = { computeUnitEconomics, boardScorecard };
