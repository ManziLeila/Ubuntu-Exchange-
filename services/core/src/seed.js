require('dotenv').config();
const { PrismaClient } = require('@prisma/client');
const bcrypt = require('bcrypt');

const prisma = new PrismaClient();

async function main() {
  console.log('🌱 Seeding GlobalTransact v2 database...');

  // ── 1. Demo Users (3 roles: client | agent | admin) ────────────────────────
  const [clientHash, agentHash, adminHash, agentRwHash, agentGhHash] =
    await Promise.all([
      bcrypt.hash('Client@12345', 12),
      bcrypt.hash('Agent@12345',  12),
      bcrypt.hash('Admin@12345',  12),
      bcrypt.hash('Agent@Kigali2024!', 12),
      bcrypt.hash('Agent@Accra2024!',  12),
    ]);

  const client = await prisma.user.upsert({
    where: { email: 'client@demo.com' },
    update: { passwordHash: clientHash, status: 'active', loginAttempts: 0, lockedUntil: null },
    create: {
      email: 'client@demo.com',
      name: 'Alice Uwase',
      role: 'client',
      country: 'RW',
      msisdn: '+250780000001',
      passwordHash: clientHash,
    },
  });
  await prisma.clientWallet.upsert({
    where: { userId: client.id },
    update: {},
    create: { userId: client.id, currency: 'RWF', balance: 500000 },
  });
  console.log('✅ client@demo.com — Client@12345');

  const agent = await prisma.user.upsert({
    where: { email: 'agent@demo.com' },
    update: { passwordHash: agentHash, status: 'active', loginAttempts: 0, lockedUntil: null },
    create: {
      email: 'agent@demo.com',
      name: 'John Agente',
      role: 'agent',
      country: 'RW',
      msisdn: '+250781000099',
      passwordHash: agentHash,
    },
  });
  for (const [currency, balance] of [['RWF', 10000000], ['GHS', 100000], ['USD', 5000]]) {
    await prisma.agentWallet.upsert({
      where: { agentId_currency: { agentId: agent.id, currency } },
      update: {},
      create: { agentId: agent.id, currency, balance },
    });
  }
  await prisma.agentProfile.upsert({
    where: { agentId: agent.id },
    update: {},
    create: {
      agentId: agent.id,
      commissionRate: 0.005,
      territory: 'Kigali, Rwanda',
      isVerified: true,
    },
  });
  console.log('✅ agent@demo.com — Agent@12345');

  const admin = await prisma.user.upsert({
    where: { email: 'admin@demo.com' },
    update: { passwordHash: adminHash, status: 'active', loginAttempts: 0, lockedUntil: null },
    create: {
      email: 'admin@demo.com',
      name: 'Admin User',
      role: 'admin',
      country: 'RW',
      passwordHash: adminHash,
    },
  });
  console.log('✅ admin@demo.com — Admin@12345');

  // Primary local admin (password login) — assigns roles after Google sign-in
  const ubuntuAdmin = await prisma.user.upsert({
    where: { email: 'admin@ubuntu.com' },
    update: { passwordHash: adminHash, status: 'active', role: 'admin', name: 'Ubuntu Admin', loginAttempts: 0, lockedUntil: null },
    create: {
      email: 'admin@ubuntu.com',
      name: 'Ubuntu Admin',
      role: 'admin',
      country: 'RW',
      passwordHash: adminHash,
    },
  });
  console.log('✅ admin@ubuntu.com — Admin@12345');

  // ── 1b. Ubuntu Intelligence staff roles (Master Plan accountability) ───────
  const staffRoles = [
    { email: 'ceo@demo.com', name: 'Ngiriyeze Mudeyi Abdoul', role: 'ceo', password: 'Ceo@12345' },
    { email: 'finance@demo.com', name: 'Teddy Mushesharugo', role: 'finance', password: 'Finance@12345' },
    { email: 'mlro@demo.com', name: 'Nice Arlene Rugolirwera', role: 'mlro', password: 'Mlro@12345' },
    { email: 'ops@demo.com', name: 'Mudeyi Acquite', role: 'ops', password: 'Ops@12345' },
    { email: 'tech@demo.com', name: 'Shema Abdul-Qhadri', role: 'tech', password: 'Tech@12345' },
  ];
  for (const s of staffRoles) {
    const hash = await bcrypt.hash(s.password, 12);
    await prisma.user.upsert({
      where: { email: s.email },
      update: { passwordHash: hash, status: 'active', role: s.role, name: s.name, loginAttempts: 0, lockedUntil: null },
      create: {
        email: s.email,
        name: s.name,
        role: s.role,
        country: 'RW',
        passwordHash: hash,
      },
    });
    console.log(`✅ ${s.email} — ${s.password} (${s.role})`);
  }

  // ── 2. Legacy agents (kept from v1) ────────────────────────────────────────
  const agentRW = await prisma.user.upsert({
    where: { email: 'agent.kigali@globaltransact.com' },
    update: {},
    create: {
      email: 'agent.kigali@globaltransact.com',
      name: 'Kigali Agent',
      role: 'agent',
      country: 'RW',
      msisdn: '+250781000001',
      passwordHash: agentRwHash,
    },
  });
  await prisma.agentWallet.upsert({
    where: { agentId_currency: { agentId: agentRW.id, currency: 'RWF' } },
    update: {},
    create: { agentId: agentRW.id, currency: 'RWF', balance: 5000000 },
  });
  await prisma.agentProfile.upsert({
    where: { agentId: agentRW.id },
    update: {},
    create: { agentId: agentRW.id, commissionRate: 0.005, territory: 'Kigali', isVerified: true },
  });

  const agentGH = await prisma.user.upsert({
    where: { email: 'agent.accra@globaltransact.com' },
    update: {},
    create: {
      email: 'agent.accra@globaltransact.com',
      name: 'Accra Agent',
      role: 'agent',
      country: 'GH',
      msisdn: '+233241000001',
      passwordHash: agentGhHash,
    },
  });
  await prisma.agentWallet.upsert({
    where: { agentId_currency: { agentId: agentGH.id, currency: 'GHS' } },
    update: {},
    create: { agentId: agentGH.id, currency: 'GHS', balance: 50000 },
  });
  await prisma.agentProfile.upsert({
    where: { agentId: agentGH.id },
    update: {},
    create: { agentId: agentGH.id, commissionRate: 0.005, territory: 'Accra', isVerified: true },
  });

  // ── 3. Legacy test client ───────────────────────────────────────────────────
  const alice = await prisma.user.upsert({
    where: { email: 'alice@example.com' },
    update: {},
    create: {
      email: 'alice@example.com',
      name: 'Alice Uwase',
      role: 'client',
      country: 'RW',
      msisdn: '+250780000002',
      passwordHash: await bcrypt.hash('Client@Test2024!', 12),
    },
  });
  await prisma.clientWallet.upsert({
    where: { userId: alice.id },
    update: {},
    create: { userId: alice.id, currency: 'RWF', balance: 500000 },
  });

  // ── 4. Platform liquidity pools ─────────────────────────────────────────────
  const pools = [
    { currency: 'RWF', country: 'RW', type: 'collection', label: 'Rwanda Collection Pool', balance: 50000000, alertThreshold: 5000000 },
    { currency: 'GHS', country: 'GH', type: 'payout',     label: 'Ghana Payout Pool',      balance: 500000,   alertThreshold: 50000   },
    { currency: 'UGX', country: 'UG', type: 'payout',     label: 'Uganda Payout Pool',     balance: 100000000,alertThreshold: 10000000 },
    { currency: 'KES', country: 'KE', type: 'payout',     label: 'Kenya Payout Pool',      balance: 2000000,  alertThreshold: 200000  },
    { currency: 'USD', country: 'US', type: 'payout',     label: 'USD Settlement Pool',    balance: 100000,   alertThreshold: 10000   },
  ];
  for (const pool of pools) {
    await prisma.platformAccount.upsert({
      where: { currency: pool.currency },
      update: {},
      create: pool,
    });
    console.log(`✅ Pool: ${pool.currency} ${pool.balance.toLocaleString()}`);
  }

  // ── 5. Forex rates ───────────────────────────────────────────────────────────
  const rates = [
    { corridor: 'RWF_KES', fromCcy: 'RWF', toCcy: 'KES', midRate: 0.1286, spreadPct: 0.022, clientRate: 0.1258 },
    { corridor: 'RWF_UGX', fromCcy: 'RWF', toCcy: 'UGX', midRate: 3.45, spreadPct: 0.020, clientRate: 3.381 },
    { corridor: 'RWF_AED', fromCcy: 'RWF', toCcy: 'AED', midRate: 0.00265, spreadPct: 0.030, clientRate: 0.00257 },
    { corridor: 'RWF_TZS', fromCcy: 'RWF', toCcy: 'TZS', midRate: 1.95, spreadPct: 0.022, clientRate: 1.907 },
    { corridor: 'RWF_RWF', fromCcy: 'RWF', toCcy: 'RWF', midRate: 1, spreadPct: 0, clientRate: 1 },
  ];
  for (const r of rates) {
    const existing = await prisma.forexRate.findFirst({ where: { corridor: r.corridor }, orderBy: { fetchedAt: 'desc' } });
    if (!existing) {
      await prisma.forexRate.create({ data: { ...r, fetchedAt: new Date() } });
      console.log(`✅ Rate: ${r.corridor}`);
    }
  }

  // ── 6. SystemConfig ──────────────────────────────────────────────────────────
  const configs = [
    { key: 'fraud.velocity.max_transfers_per_hour', value: '5',       category: 'fraud',  description: 'Max transfers per user per hour before velocity flag' },
    { key: 'fraud.large_tx.threshold_rwf',          value: '500000',  category: 'fraud',  description: 'Transfers above this RWF amount trigger large-TX flag' },
    { key: 'fraud.high_risk_countries',             value: JSON.stringify(['KP','IR','SY','MM','BY','CU']), category: 'fraud', description: 'ISO-2 country codes treated as high risk' },
    { key: 'tx.limit.client.daily_rwf',             value: '2000000', category: 'limits', description: 'Daily send limit per client in RWF' },
    { key: 'tx.limit.client.single_rwf',            value: '1000000', category: 'limits', description: 'Single transfer cap per client in RWF' },
    { key: 'tx.fee.flat_rwf',                       value: '500',     category: 'fees',   description: 'Flat fee in RWF applied to every transfer' },
    { key: 'tx.fee.pct',                            value: '0.01',    category: 'fees',   description: 'Percentage fee (decimal) applied to transfer amount' },
    { key: 'kyc.required',                          value: 'false',   category: 'kyc',    description: 'Require approved KYC before sending a transfer' },
    { key: 'kyc.auto_approve_demo',                 value: 'true',    category: 'kyc',    description: 'Auto-approve KYC submissions in demo/dev mode' },
    { key: 'agent.default_commission_rate',         value: '0.005',   category: 'general',description: 'Default commission rate for new agents (0.5%)' },
    { key: 'notification.otp_expiry_minutes',       value: '10',      category: 'notifications', description: 'OTP validity window in minutes' },
    { key: 'platform.maintenance_mode',             value: 'false',   category: 'general',description: 'Put platform into maintenance mode (blocks all transfers)' },
    { key: 'platform.support_email',                value: 'support@globaltransact.com', category: 'general', description: 'Support email shown in notifications' },
  ];
  for (const cfg of configs) {
    await prisma.systemConfig.upsert({
      where: { key: cfg.key },
      update: {},
      create: { ...cfg, updatedBy: admin.id },
    });
  }
  console.log(`✅ SystemConfig: ${configs.length} entries`);

  // ── 6b. Ubuntu Intelligence registry, ledger accounts, KPIs, AED corridor ──
  const intelligenceConfigs = [
    { key: 'intelligence.kill_switch', value: 'false', category: 'intelligence', description: 'Global AI kill switch' },
    { key: 'intelligence.settlement.first', value: 'true', category: 'intelligence', description: 'Settlement Intelligence is first-release agent' },
    { key: 'intelligence.principal_model', value: 'Model_A_UIE_principal', category: 'intelligence', description: 'Primary UAE principal model pending Board confirmation' },
    { key: 'intelligence.ai_budget_usd', value: '90000', category: 'intelligence', description: 'AI sub-allocation within $136k technology envelope' },
    { key: 'corridor.primary', value: 'AED_RWF', category: 'general', description: 'Master Plan primary corridor UAE→Rwanda' },
  ];
  for (const cfg of intelligenceConfigs) {
    await prisma.systemConfig.upsert({
      where: { key: cfg.key },
      update: {},
      create: { ...cfg, updatedBy: admin.id },
    });
  }

  try {
    const { seedRegistry } = require('./services/intelligence/modelRegistry');
    const { ensureDefaultAccounts } = require('./services/intelligence/journalService');
    await seedRegistry();
    await ensureDefaultAccounts();
    console.log('✅ Ubuntu Intelligence: agent registry + ledger accounts');
  } catch (err) {
    console.warn('⚠️  Intelligence seed skipped (run after migrate):', err.message);
  }

  const aedRate = await prisma.forexRate.findFirst({ where: { corridor: 'AED_RWF' }, orderBy: { fetchedAt: 'desc' } });
  if (!aedRate) {
    await prisma.forexRate.create({
      data: {
        corridor: 'AED_RWF',
        fromCcy: 'AED',
        toCcy: 'RWF',
        midRate: 360,
        spreadPct: 0.02,
        clientRate: 352.8,
        fetchedAt: new Date(),
      },
    });
    console.log('✅ Rate: AED_RWF (UAE→Rwanda corridor)');
  }

  await prisma.platformAccount.upsert({
    where: { currency: 'AED' },
    update: {},
    create: {
      currency: 'AED',
      country: 'AE',
      type: 'collection',
      label: 'UAE Collection Pool',
      balance: 500000,
      alertThreshold: 50000,
    },
  });

  const kpiSeeds = [
    { kpiKey: 'reconciliation_precision', label: 'Reconciliation precision', target: '≥99.5%', unit: 'pct' },
    { kpiKey: 'auto_match_coverage', label: 'Auto-match coverage', target: '≥85%', unit: 'pct' },
    { kpiKey: 'payout_success', label: 'Payout success', target: '≥98.5%', unit: 'pct' },
    { kpiKey: 'all_in_customer_cost', label: 'All-in customer cost', target: '1.5–1.9%', unit: 'pct' },
    { kpiKey: 'critical_control_breach', label: 'Critical control breach', target: '0', unit: 'count' },
  ];
  for (const k of kpiSeeds) {
    const exists = await prisma.pilotKpiSnapshot.findFirst({ where: { kpiKey: k.kpiKey } });
    if (!exists) {
      await prisma.pilotKpiSnapshot.create({
        data: { ...k, measured: null, notes: 'Master Plan proposed target — not an achieved result' },
      });
    }
  }
  console.log('✅ Pilot KPI target snapshots');

  // ── 7. Demo KYC application (APPROVED) for client@demo.com ─────────────────
  await prisma.kycApplication.upsert({
    where: { userId: client.id },
    update: {},
    create: {
      userId:      client.id,
      status:      'APPROVED',
      reviewedBy:  admin.id,
      reviewedAt:  new Date(),
      reviewNotes: 'Demo auto-approved for dev/test environment.',
      riskScore:   12,
      riskLevel:   'LOW',
    },
  });
  const existingDoc = await prisma.kycDocument.findFirst({ where: { userId: client.id } });
  if (!existingDoc) {
    await prisma.kycDocument.create({
      data: {
        userId:        client.id,
        type:          'national_id',
        fileName:      'national_id_demo.jpg',
        fileUrl:       'kyc/demo/national_id_demo.jpg',
        mimeType:      'image/jpeg',
        ocrData:       { name: 'Alice Uwase', dob: '1992-03-15', document_number: 'RW1234567', nationality: 'Rwandan' },
        faceMatchScore: 0.96,
        status:        'APPROVED',
      },
    });
  }
  console.log('✅ KYC: approved for client@demo.com');

  // ── 8. Demo beneficiary for client ─────────────────────────────────────────
  const existingBeneficiary = await prisma.beneficiary.findFirst({ where: { userId: client.id } });
  if (!existingBeneficiary) {
    await prisma.beneficiary.create({
      data: {
        userId:      client.id,
        nickname:    'Mom Ghana',
        fullName:    'Grace Mensah',
        msisdn:      '+233201234567',
        country:     'GH',
        currency:    'GHS',
        payoutMethod:'momo',
        isFavorite:  true,
      },
    });
  }
  console.log('✅ Beneficiary: "Mom Ghana" for client@demo.com');

  // ── 9. Demo FraudAlert ──────────────────────────────────────────────────────
  const existingAlert = await prisma.fraudAlert.findFirst({ where: { userId: client.id } });
  if (!existingAlert) {
    await prisma.fraudAlert.create({
      data: {
        userId:   client.id,
        type:     'large_transaction',
        severity: 'MEDIUM',
        status:   'OPEN',
        details:  { amount: 750000, currency: 'RWF', corridor: 'RWF_KES', description: 'Client attempted a transfer of 750,000 RWF which exceeds the large-transaction threshold.' },
      },
    });
  }
  console.log('✅ FraudAlert: demo large-TX alert for client@demo.com');

  // ── 10. Demo AmlCheck ──────────────────────────────────────────────────────
  const existingAml = await prisma.amlCheck.findFirst({ where: { userId: client.id } });
  if (!existingAml) {
    await prisma.amlCheck.create({
      data: {
        userId:       client.id,
        status:       'CLEAR',
        riskScore:    0,
        matchDetails: { status: 'CLEAR', matchScore: 0, pepMatch: false, sanctionMatch: false },
        screenedAt:   new Date(),
      },
    });
  }
  console.log('✅ AmlCheck: CLEAR for client@demo.com');

  // ── 11. Welcome notification ────────────────────────────────────────────────
  await prisma.notification.create({
    data: {
      userId:  client.id,
      channel: 'in_app',
      type:    'system',
      title:   'Welcome to GlobalTransact!',
      body:    'Your account is set up and ready. Complete KYC to unlock higher transfer limits.',
      isRead:  false,
    },
  });
  console.log('✅ Notification: welcome message for client@demo.com');

  // ── Done ─────────────────────────────────────────────────────────────────────
  console.log('\n🎉 Seed complete!\n');
  console.log('  Demo accounts:');
  console.log('    client@demo.com   / Client@12345');
  console.log('    agent@demo.com    / Agent@12345');
  console.log('    admin@ubuntu.com  / Admin@12345  (primary local admin — assign roles)');
  console.log('    admin@demo.com    / Admin@12345  (full admin + compliance + system access)');
  console.log('    ceo@demo.com      / Ceo@12345');
  console.log('    finance@demo.com  / Finance@12345');
  console.log('    mlro@demo.com     / Mlro@12345');
  console.log('    ops@demo.com      / Ops@12345');
  console.log('    tech@demo.com     / Tech@12345');
  console.log('\n  Legacy accounts:');
  console.log('    admin@globaltransact.com          (unchanged)');
  console.log('    agent.kigali@globaltransact.com   / Agent@Kigali2024!');
  console.log('    agent.accra@globaltransact.com    / Agent@Accra2024!');
  console.log('    alice@example.com                 / Client@Test2024!');
}

main()
  .catch(console.error)
  .finally(() => prisma.$disconnect());
