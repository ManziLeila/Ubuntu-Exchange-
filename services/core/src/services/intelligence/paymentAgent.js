const prisma = require('../../utils/prisma');
const { createProposal, isAgentAlive } = require('./modelRegistry');

/**
 * A3 Payment Intelligence — observability & recommendations only.
 * Deterministic orchestration still executes payouts.
 */
async function recordSample({ rail, metric, value, metadata = {} }) {
  const now = new Date();
  const windowStart = new Date(now.getTime() - 5 * 60 * 1000);
  return prisma.railHealthSample.create({
    data: {
      rail,
      metric,
      value,
      windowStart,
      windowEnd: now,
      metadata,
    },
  });
}

async function refreshRailHealthFromTransfers() {
  if (!(await isAgentAlive('A3'))) {
    throw Object.assign(new Error('Payment agent killed/disabled'), { status: 403 });
  }

  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const transfers = await prisma.transfer.findMany({
    where: { createdAt: { gte: since } },
    select: {
      id: true,
      status: true,
      payoutMethod: true,
      momoPayoutRef: true,
      payoutInitiatedAt: true,
      completedAt: true,
      failedAt: true,
    },
  });

  const byRail = {};
  for (const t of transfers) {
    const rail = t.payoutMethod === 'airtel' ? 'airtel' : 'momo';
    if (!byRail[rail]) byRail[rail] = { total: 0, success: 0, failed: 0, latencies: [], callbacks: 0 };
    byRail[rail].total += 1;
    if (t.status === 'COMPLETED') {
      byRail[rail].success += 1;
      if (t.momoPayoutRef) byRail[rail].callbacks += 1;
      if (t.payoutInitiatedAt && t.completedAt) {
        byRail[rail].latencies.push(t.completedAt - t.payoutInitiatedAt);
      }
    }
    if (t.status === 'FAILED') byRail[rail].failed += 1;
  }

  const snapshot = [];
  for (const [rail, s] of Object.entries(byRail)) {
    const successRate = s.total ? (s.success / s.total) * 100 : 0;
    const callbackCompleteness = s.success ? (s.callbacks / s.success) * 100 : 0;
    const avgLatency = s.latencies.length
      ? s.latencies.reduce((a, b) => a + b, 0) / s.latencies.length
      : 0;

    await recordSample({ rail, metric: 'payout_success', value: successRate, metadata: { window: '24h', n: s.total } });
    await recordSample({ rail, metric: 'callback_complete', value: callbackCompleteness, metadata: { window: '24h' } });
    await recordSample({ rail, metric: 'latency_ms', value: avgLatency, metadata: { window: '24h' } });

    snapshot.push({
      rail,
      payoutSuccessPct: Number(successRate.toFixed(2)),
      callbackCompletenessPct: Number(callbackCompleteness.toFixed(2)),
      avgCreditLatencyMs: Math.round(avgLatency),
      sampleSize: s.total,
      recommendation:
        successRate < 98.5
          ? 'Investigate rail incidents; do not auto-switch routes — Ops must approve.'
          : 'Within Master Plan payout-success target band (≥98.5%).',
    });
  }

  if (snapshot.length) {
    await createProposal({
      agentCode: 'A3',
      entityType: 'report',
      entityId: null,
      proposalType: 'route_recommend',
      confidence: 0.75,
      payload: { snapshot, note: 'Recommendation only — no unilateral route switch' },
    });
  }

  return { rails: snapshot };
}

async function latestHealth({ limit = 40 } = {}) {
  return prisma.railHealthSample.findMany({
    orderBy: { createdAt: 'desc' },
    take: Math.min(limit, 200),
  });
}

module.exports = { recordSample, refreshRailHealthFromTransfers, latestHealth };
