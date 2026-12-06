const prisma = require('../../utils/prisma');
const { Decimal } = require('@prisma/client/runtime/library');

/**
 * Authoritative double-entry journal.
 * AI agents MUST NEVER call postEntry — source must be system|finance|ops.
 */
async function ensureDefaultAccounts() {
  const defaults = [
    { code: 'CASH_COLLECTION', name: 'Collection Cash / Partner', type: 'asset', currency: 'AED' },
    { code: 'CASH_PAYOUT_MTN', name: 'MTN MoMo Payout Float', type: 'asset', currency: 'RWF' },
    { code: 'CASH_PAYOUT_AIRTEL', name: 'Airtel Money Payout Float', type: 'asset', currency: 'RWF' },
    { code: 'CLIENT_FUNDS', name: 'Client Money Liability', type: 'liability', currency: 'AED' },
    { code: 'FEES_INCOME', name: 'Transfer Fee Income', type: 'income', currency: 'AED' },
    { code: 'FX_SPREAD_INCOME', name: 'FX Spread Income', type: 'income', currency: 'AED' },
    { code: 'PARTNER_FEES', name: 'Partner / Rail Fees', type: 'expense', currency: 'AED' },
  ];
  for (const a of defaults) {
    await prisma.ledgerAccount.upsert({
      where: { code: a.code },
      update: {},
      create: a,
    });
  }
}

async function postEntry({ transferId, urc, memo, source = 'system', postedBy, lines }) {
  if (!['system', 'finance', 'ops'].includes(source)) {
    throw Object.assign(new Error('Journal posting source not allowed (AI cannot post)'), { status: 403 });
  }
  if (!Array.isArray(lines) || lines.length < 2) {
    throw Object.assign(new Error('Journal entry requires at least two lines'), { status: 400 });
  }

  const debit = lines.filter((l) => l.direction === 'debit').reduce((s, l) => s.plus(l.amount), new Decimal(0));
  const credit = lines.filter((l) => l.direction === 'credit').reduce((s, l) => s.plus(l.amount), new Decimal(0));
  if (!debit.equals(credit)) {
    throw Object.assign(new Error(`Unbalanced journal: debit ${debit} != credit ${credit}`), { status: 400 });
  }

  return prisma.$transaction(async (tx) => {
    const entry = await tx.journalEntry.create({
      data: { transferId, urc, memo, source, postedBy },
    });
    for (const line of lines) {
      const account = await tx.ledgerAccount.findUnique({ where: { code: line.accountCode } });
      if (!account) throw Object.assign(new Error(`Unknown account ${line.accountCode}`), { status: 400 });
      await tx.journalLine.create({
        data: {
          entryId: entry.id,
          accountId: account.id,
          direction: line.direction,
          amount: line.amount,
          currency: line.currency || account.currency,
        },
      });
    }
    return tx.journalEntry.findUnique({
      where: { id: entry.id },
      include: { lines: { include: { account: true } } },
    });
  });
}

async function listEntries({ transferId, urc, limit = 50 } = {}) {
  const where = {};
  if (transferId) where.transferId = transferId;
  if (urc) where.urc = urc;
  return prisma.journalEntry.findMany({
    where,
    include: { lines: { include: { account: true } } },
    orderBy: { postedAt: 'desc' },
    take: Math.min(limit, 200),
  });
}

module.exports = { ensureDefaultAccounts, postEntry, listEntries };
