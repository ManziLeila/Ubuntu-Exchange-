const prisma = require('../../utils/prisma');

const DEFAULT_AGENTS = [
  {
    agentCode: 'A1',
    name: 'Settlement Intelligence',
    version: '1.0.0',
    description: 'Match collection, ledger, blockchain mapping and MTN/Airtel payout refs.',
    prohibitions: ['no_autonomous_ledger_posting', 'no_payment_release', 'no_write_off', 'no_settlement_close'],
  },
  {
    agentCode: 'A2',
    name: 'Compliance Intelligence',
    version: '1.0.0',
    description: 'Organise eKYC evidence, triage alerts, summarise cases for human MLRO review.',
    prohibitions: ['no_kyc_decision', 'no_sanctions_clearance', 'no_str_filing', 'no_material_alert_closure'],
  },
  {
    agentCode: 'A3',
    name: 'Payment Intelligence',
    version: '1.0.0',
    description: 'Monitor partner API health, latency, callbacks and payout outcomes.',
    prohibitions: ['no_unilateral_route_switch', 'no_duplicate_retry', 'no_payout_instruction'],
  },
  {
    agentCode: 'A4',
    name: 'Fraud & Transaction Risk',
    version: '1.0.0',
    description: 'Surface velocity, duplicate and linked-pattern anomalies in shadow mode first.',
    prohibitions: ['no_autonomous_freeze', 'no_customer_restriction', 'no_fund_diversion'],
  },
  {
    agentCode: 'A5',
    name: 'Financial Intelligence',
    version: '1.0.0',
    description: 'Cost per transfer, revenue, partner fees, liquidity forecast and reporting narrative.',
    prohibitions: ['no_ledger_journal', 'no_pricing_change', 'no_liquidity_transfer', 'no_capital_decision'],
  },
];

async function seedRegistry() {
  for (const a of DEFAULT_AGENTS) {
    await prisma.aiModelRegistry.upsert({
      where: { agentCode_version: { agentCode: a.agentCode, version: a.version } },
      update: {},
      create: {
        ...a,
        status: 'active',
        prohibitions: a.prohibitions,
        config: { humanDecisionRequired: true },
        validatedAt: new Date(),
      },
    });
  }
}

async function listAgents() {
  return prisma.aiModelRegistry.findMany({ orderBy: { agentCode: 'asc' } });
}

async function isAgentAlive(agentCode) {
  const row = await prisma.aiModelRegistry.findFirst({
    where: { agentCode, status: { in: ['active', 'shadow'] } },
    orderBy: { updatedAt: 'desc' },
  });
  return Boolean(row);
}

async function setAgentStatus(agentCode, status, actorId) {
  const allowed = ['active', 'shadow', 'disabled', 'killed'];
  if (!allowed.includes(status)) {
    throw Object.assign(new Error('Invalid agent status'), { status: 400 });
  }
  const latest = await prisma.aiModelRegistry.findFirst({
    where: { agentCode },
    orderBy: { updatedAt: 'desc' },
  });
  if (!latest) throw Object.assign(new Error('Agent not found'), { status: 404 });
  return prisma.aiModelRegistry.update({
    where: { id: latest.id },
    data: {
      status,
      config: { ...(latest.config || {}), lastStatusChangeBy: actorId, at: new Date().toISOString() },
    },
  });
}

async function createProposal({ agentCode, entityType, entityId, proposalType, confidence, payload }) {
  const alive = await isAgentAlive(agentCode);
  if (!alive) {
    throw Object.assign(new Error(`Agent ${agentCode} is disabled or killed`), { status: 403 });
  }
  return prisma.aiProposal.create({
    data: {
      agentCode,
      entityType,
      entityId,
      proposalType,
      confidence,
      payload,
      status: 'PENDING',
    },
  });
}

async function reviewProposal(id, { status, reviewedBy }) {
  if (!['ACCEPTED', 'REJECTED'].includes(status)) {
    throw Object.assign(new Error('status must be ACCEPTED or REJECTED'), { status: 400 });
  }
  return prisma.aiProposal.update({
    where: { id },
    data: { status, reviewedBy, reviewedAt: new Date() },
  });
}

async function listProposals({ agentCode, status, limit = 50 } = {}) {
  const where = {};
  if (agentCode) where.agentCode = agentCode;
  if (status) where.status = status;
  return prisma.aiProposal.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    take: Math.min(limit, 200),
  });
}

module.exports = {
  DEFAULT_AGENTS,
  seedRegistry,
  listAgents,
  isAgentAlive,
  setAgentStatus,
  createProposal,
  reviewProposal,
  listProposals,
};
