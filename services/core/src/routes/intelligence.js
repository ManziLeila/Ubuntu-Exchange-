const express = require('express');
const { authenticate, authorize } = require('../middleware/auth');
const settlement = require('../services/intelligence/settlementAgent');
const compliance = require('../services/intelligence/complianceAgent');
const payment = require('../services/intelligence/paymentAgent');
const fraud = require('../services/intelligence/fraudAgent');
const finance = require('../services/intelligence/financeAgent');
const registry = require('../services/intelligence/modelRegistry');
const events = require('../services/intelligence/canonicalEventService');
const journal = require('../services/intelligence/journalService');

const router = express.Router();

// All Intelligence staff roles share view + agent actions for pilot testing
const STAFF = ['admin', 'ceo', 'finance', 'mlro', 'ops', 'tech'];

router.use(authenticate);

// ── Overview / registry ───────────────────────────────────────────────────────
router.get('/overview', authorize(...STAFF), async (req, res, next) => {
  try {
    const [agents, scorecard, settlementKpis] = await Promise.all([
      registry.listAgents(),
      finance.boardScorecard(),
      settlement.settlementKpis(),
    ]);
    res.json({
      programme: 'Ubuntu Intelligence™',
      sequence: 'Settlement first → Compliance → Payment → Fraud shadow → Financial',
      agents,
      scorecard,
      settlementKpis,
    });
  } catch (err) { next(err); }
});

router.get('/agents', authorize(...STAFF), async (req, res, next) => {
  try { res.json(await registry.listAgents()); }
  catch (err) { next(err); }
});

router.post('/agents/:code/status', authorize(...STAFF), async (req, res, next) => {
  try {
    const row = await registry.setAgentStatus(req.params.code, req.body.status, req.user.id);
    res.json(row);
  } catch (err) { next(err); }
});

router.get('/proposals', authorize(...STAFF), async (req, res, next) => {
  try {
    res.json(await registry.listProposals({
      agentCode: req.query.agent,
      status: req.query.status,
      limit: Number(req.query.limit) || 50,
    }));
  } catch (err) { next(err); }
});

router.post('/proposals/:id/review', authorize(...STAFF), async (req, res, next) => {
  try {
    res.json(await registry.reviewProposal(req.params.id, {
      status: req.body.status,
      reviewedBy: req.user.id,
    }));
  } catch (err) { next(err); }
});

// ── Canonical events & journal ────────────────────────────────────────────────
router.get('/events', authorize(...STAFF), async (req, res, next) => {
  try {
    res.json(await events.listEvents({
      transferId: req.query.transferId,
      urc: req.query.urc,
      eventType: req.query.eventType,
      limit: Number(req.query.limit) || 100,
    }));
  } catch (err) { next(err); }
});

router.get('/journal', authorize(...STAFF), async (req, res, next) => {
  try {
    res.json(await journal.listEntries({
      transferId: req.query.transferId,
      urc: req.query.urc,
      limit: Number(req.query.limit) || 50,
    }));
  } catch (err) { next(err); }
});

router.post('/journal', authorize(...STAFF), async (req, res, next) => {
  try {
    const entry = await journal.postEntry({
      ...req.body,
      source: req.body.source === 'ops' ? 'ops' : (req.user.role === 'finance' ? 'finance' : 'system'),
      postedBy: req.user.id,
    });
    res.status(201).json(entry);
  } catch (err) { next(err); }
});

// ── A1 Settlement ─────────────────────────────────────────────────────────────
router.post('/settlement/run', authorize(...STAFF), async (req, res, next) => {
  try {
    res.json(await settlement.runSettlementBatch({
      actorId: req.user.id,
      actorRole: req.user.role,
    }));
  } catch (err) { next(err); }
});

router.get('/settlement/matches', authorize(...STAFF), async (req, res, next) => {
  try {
    res.json(await settlement.listMatches({
      status: req.query.status,
      limit: Number(req.query.limit) || 50,
    }));
  } catch (err) { next(err); }
});

router.post('/settlement/matches/:id/review', authorize(...STAFF), async (req, res, next) => {
  try {
    res.json(await settlement.reviewMatch(req.params.id, {
      status: req.body.status,
      reviewedBy: req.user.id,
    }));
  } catch (err) { next(err); }
});

router.get('/settlement/exceptions', authorize(...STAFF), async (req, res, next) => {
  try {
    res.json(await settlement.listExceptions({
      status: req.query.status,
      limit: Number(req.query.limit) || 50,
    }));
  } catch (err) { next(err); }
});

router.post('/settlement/exceptions/:id/resolve', authorize(...STAFF), async (req, res, next) => {
  try {
    res.json(await settlement.resolveException(req.params.id, {
      resolution: req.body.resolution,
      resolvedBy: req.user.id,
      status: req.body.status || 'RESOLVED',
    }));
  } catch (err) { next(err); }
});

router.get('/settlement/kpis', authorize(...STAFF), async (req, res, next) => {
  try { res.json(await settlement.settlementKpis()); }
  catch (err) { next(err); }
});

// ── A2 Compliance ─────────────────────────────────────────────────────────────
router.get('/compliance/workqueue', authorize(...STAFF), async (req, res, next) => {
  try { res.json(await compliance.listOpenComplianceWork()); }
  catch (err) { next(err); }
});

router.post('/compliance/kyc/:id/summarise', authorize(...STAFF), async (req, res, next) => {
  try {
    res.json(await compliance.summariseKycCase(req.params.id, { actorId: req.user.id }));
  } catch (err) { next(err); }
});

// ── A3 Payment ────────────────────────────────────────────────────────────────
router.post('/payments/refresh', authorize(...STAFF), async (req, res, next) => {
  try { res.json(await payment.refreshRailHealthFromTransfers()); }
  catch (err) { next(err); }
});

router.get('/payments/health', authorize(...STAFF), async (req, res, next) => {
  try { res.json(await payment.latestHealth({ limit: Number(req.query.limit) || 40 })); }
  catch (err) { next(err); }
});

// ── A4 Fraud shadow ───────────────────────────────────────────────────────────
router.post('/fraud/shadow/:transferId', authorize(...STAFF), async (req, res, next) => {
  try { res.json(await fraud.shadowScoreTransfer(req.params.transferId)); }
  catch (err) { next(err); }
});

router.post('/fraud/shadow-batch', authorize(...STAFF), async (req, res, next) => {
  try { res.json(await fraud.runShadowBatch(Number(req.body.limit) || 50)); }
  catch (err) { next(err); }
});

// ── A5 Finance / Board ────────────────────────────────────────────────────────
router.get('/finance/unit-economics', authorize(...STAFF), async (req, res, next) => {
  try {
    res.json(await finance.computeUnitEconomics({
      days: Number(req.query.days) || 30,
    }));
  } catch (err) { next(err); }
});

router.get('/board/scorecard', authorize(...STAFF), async (req, res, next) => {
  try { res.json(await finance.boardScorecard()); }
  catch (err) { next(err); }
});

module.exports = router;
