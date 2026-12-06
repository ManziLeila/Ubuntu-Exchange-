const prisma = require('../../utils/prisma');
const { createProposal, isAgentAlive } = require('./modelRegistry');

/**
 * A4 Fraud & Transaction Risk — shadow scoring + proposals.
 * Material freezes / restrictions remain human-controlled.
 */
async function shadowScoreTransfer(transferId) {
  if (!(await isAgentAlive('A4'))) {
    throw Object.assign(new Error('Fraud agent killed/disabled'), { status: 403 });
  }

  const transfer = await prisma.transfer.findUnique({ where: { id: transferId } });
  if (!transfer) throw Object.assign(new Error('Transfer not found'), { status: 404 });

  const since = new Date(Date.now() - 60 * 60 * 1000);
  const [velocity, sameBeneficiary, existingAlerts] = await Promise.all([
    prisma.transfer.count({
      where: { senderId: transfer.senderId, createdAt: { gte: since } },
    }),
    prisma.transfer.count({
      where: {
        senderId: transfer.senderId,
        recipientMsisdn: transfer.recipientMsisdn,
        createdAt: { gte: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000) },
      },
    }),
    prisma.fraudAlert.count({
      where: { userId: transfer.senderId, status: 'OPEN' },
    }),
  ]);

  let score = transfer.riskScore || 0;
  const reasons = [];
  if (velocity >= 5) {
    score += 25;
    reasons.push({ code: 'velocity', detail: `${velocity} transfers in last hour` });
  }
  if (sameBeneficiary >= 3) {
    score += 15;
    reasons.push({ code: 'repeated_beneficiary', detail: `${sameBeneficiary} sends to same MSISDN in 7d` });
  }
  if (Number(transfer.sendAmount) >= 500000) {
    score += 20;
    reasons.push({ code: 'large_amount', detail: `sendAmount ${transfer.sendAmount}` });
  }
  if (existingAlerts > 0) {
    score += 10;
    reasons.push({ code: 'open_alerts', detail: `${existingAlerts} open fraud alerts` });
  }
  score = Math.min(score, 100);

  const proposal = await createProposal({
    agentCode: 'A4',
    entityType: 'transfer',
    entityId: transferId,
    proposalType: 'fraud_score',
    confidence: 0.8,
    payload: {
      shadowScore: score,
      reasons,
      mode: 'shadow',
      action: score >= 80 ? 'recommend_human_review' : 'monitor',
      note: 'No autonomous freeze or fund diversion',
    },
  });

  return { transferId, shadowScore: score, reasons, proposalId: proposal.id };
}

async function runShadowBatch(limit = 50) {
  const transfers = await prisma.transfer.findMany({
    where: { status: { in: ['PENDING_APPROVAL', 'FLAGGED', 'APPROVED'] } },
    orderBy: { createdAt: 'desc' },
    take: limit,
  });
  const out = [];
  for (const t of transfers) {
    out.push(await shadowScoreTransfer(t.id));
  }
  return { scored: out.length, results: out };
}

module.exports = { shadowScoreTransfer, runShadowBatch };
