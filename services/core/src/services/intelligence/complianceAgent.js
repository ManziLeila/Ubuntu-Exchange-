const prisma = require('../../utils/prisma');
const { createProposal, isAgentAlive } = require('./modelRegistry');

/**
 * A2 Compliance Intelligence — drafts only. MLRO decides KYC / STR / sanctions.
 */
async function summariseKycCase(applicationId, { actorId } = {}) {
  if (!(await isAgentAlive('A2'))) {
    throw Object.assign(new Error('Compliance agent killed/disabled'), { status: 403 });
  }

  const app = await prisma.kycApplication.findUnique({
    where: { id: applicationId },
    include: { user: true },
  });
  if (!app) throw Object.assign(new Error('KYC application not found'), { status: 404 });

  const docs = await prisma.kycDocument.findMany({ where: { userId: app.userId } });
  const aml = await prisma.amlCheck.findMany({
    where: { userId: app.userId },
    orderBy: { screenedAt: 'desc' },
    take: 5,
  });

  const requiredTypes = ['national_id', 'selfie'];
  const present = new Set(docs.map((d) => d.type));
  const missing = requiredTypes.filter((t) => !present.has(t));
  const pendingDocs = docs.filter((d) => d.status === 'PENDING');

  const summary = {
    applicant: { id: app.userId, name: app.user?.name, email: app.user?.email, country: app.user?.country },
    applicationStatus: app.status,
    riskScore: app.riskScore,
    riskLevel: app.riskLevel,
    documents: docs.map((d) => ({
      type: d.type,
      status: d.status,
      ocrFields: d.ocrData ? Object.keys(d.ocrData) : [],
      faceMatchScore: d.faceMatchScore,
    })),
    missingDocuments: missing,
    pendingReviewCount: pendingDocs.length,
    latestAml: aml[0]
      ? { status: aml[0].status, riskScore: aml[0].riskScore, provider: aml[0].provider }
      : null,
    draftNarrative: [
      `KYC case for ${app.user?.name || app.userId} is ${app.status}.`,
      missing.length ? `Missing documents: ${missing.join(', ')}.` : 'Core document set present.',
      aml[0] ? `Latest AML screen: ${aml[0].status} (score ${aml[0].riskScore}).` : 'No AML screen on file.',
      'AI recommendation only — MLRO must approve/reject; agent cannot clear sanctions or file STR.',
    ].join(' '),
    prohibitionsHonoured: true,
  };

  const proposal = await createProposal({
    agentCode: 'A2',
    entityType: 'kyc',
    entityId: applicationId,
    proposalType: 'case_summary',
    confidence: missing.length ? 0.7 : 0.9,
    payload: summary,
  });

  return { proposalId: proposal.id, summary, generatedBy: actorId || null };
}

async function listOpenComplianceWork() {
  const [pendingKyc, openFraud, flaggedAml] = await Promise.all([
    prisma.kycApplication.findMany({
      where: { status: { in: ['PENDING', 'UNDER_REVIEW', 'REQUIRES_DOCS'] } },
      include: { user: { select: { id: true, name: true, email: true } } },
      take: 50,
      orderBy: { updatedAt: 'desc' },
    }),
    prisma.fraudAlert.findMany({
      where: { status: { in: ['OPEN', 'INVESTIGATING'] } },
      take: 50,
      orderBy: { createdAt: 'desc' },
    }),
    prisma.amlCheck.findMany({
      where: { status: { in: ['FLAGGED', 'REVIEW'] } },
      take: 50,
      orderBy: { screenedAt: 'desc' },
    }),
  ]);
  return { pendingKyc, openFraud, flaggedAml };
}

module.exports = { summariseKycCase, listOpenComplianceWork };
