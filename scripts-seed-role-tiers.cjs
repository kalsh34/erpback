/**
 * DEMO SEED — one site priced for BOTH posts (normal guard + site leader).
 *
 * Run from erpback:  node scripts-seed-role-tiers.cjs [YYYY-MM]
 *
 * Why a script: recording site compensation and correcting an assignment both
 * run inside payrollTransaction(), which returns 409 on a standalone mongod.
 * Until the local MongoDB runs as a replica set this script writes the same
 * rows the API would (effective-dated rate tiers, role on the assignment,
 * roster position, audit entry).
 *
 * Idempotent: existing current tiers are left untouched; the promoted guard is
 * skipped when it is already a site leader.
 */
const mongoose = require('mongoose');

const SITE_CODE = 'VSP-S001';
const GUARD_AMOUNT = 6391.2;
const LEADER_AMOUNT = 9000;

(async () => {
  const uri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/vitalpayroll';
  await mongoose.connect(uri);
  const db = mongoose.connection.db;

  const site = await db.collection('sites').findOne({ siteCode: SITE_CODE });
  if (!site) throw new Error(`Site ${SITE_CODE} not found`);

  const from = new Date(`${process.argv[2] || '2026-11'}-01T00:00:00.000Z`);
  const comps = db.collection('guardsitecompensations');

  async function ensureTier(role, amount) {
    const current = await comps.findOne({ siteId: site._id, role, isCurrent: true });
    if (current) {
      console.log(`[seed] ${role}: current ${current.compensationAmount} from ${current.effectiveFrom.toISOString().slice(0, 10)} (kept)`);
      return current;
    }
    const doc = {
      siteId: site._id,
      role,
      compensationAmount: amount,
      effectiveFrom: from,
      effectiveTo: null,
      isCurrent: true,
      notes: role === 'SUPERVISOR' ? 'Agreed site-leader compensation' : 'Agreed guard compensation',
      changeHistory: [],
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const res = await comps.insertOne(doc);
    console.log(`[seed] ${role}: created ${amount} effective ${from.toISOString().slice(0, 10)}`);
    return { ...doc, _id: res.insertedId };
  }

  await ensureTier('GUARD', GUARD_AMOUNT);
  await ensureTier('SUPERVISOR', LEADER_AMOUNT);

  // Promote ONE guard at this site to site leader so the demo shows both posts.
  const assignments = await db.collection('primarysiteassignments')
    .find({ siteId: site._id, isCurrent: true, isPrimary: true })
    .toArray();
  if (!assignments.length) throw new Error('No primary guard assignment at this site');
  const leader = assignments.find((a) => a.role === 'SUPERVISOR');
  if (leader) {
    console.log(`[seed] site leader assignment already present (${leader._id})`);
  } else {
    const target = assignments.sort((a, b) => String(a.guardId).localeCompare(String(b.guardId)))[0];
    const employee = await db.collection('employees').findOne({ _id: target.guardId });
    const oldRole = target.role || 'GUARD';
    await db.collection('primarysiteassignments').updateOne(
      { _id: target._id },
      { $set: { role: 'SUPERVISOR', updatedAt: new Date() } }
    );
    await db.collection('guardprofiles').updateOne(
      { employeeId: target.guardId },
      { $set: { position: 'SITE_LEADER', updatedAt: new Date() } }
    );
    const admin = await db.collection('users').findOne({ role: 'SUPER_ADMIN' });
    await db.collection('auditlogs').insertOne({
      userId: admin?._id || null,
      action: 'GUARD_ASSIGNMENT_HISTORY_CORRECT',
      entity: 'PrimarySiteAssignment',
      entityId: String(target._id),
      oldValues: { role: oldRole },
      newValues: { role: 'SUPERVISOR', position: 'SITE_LEADER' },
      reason: 'Demo seed: promote to site leader so guard and leader tiers are both exercised',
      createdAt: new Date(),
    });
    console.log(`[seed] promoted ${employee?.employeeCode} ${employee?.firstName} ${employee?.lastName} to SUPERVISOR (assignment ${target._id})`);
  }

  const tiers = await comps.find({ siteId: site._id }).sort({ role: 1, effectiveFrom: -1 }).toArray();
  console.log('[seed] site tiers:', tiers.map((t) => `${t.role}=${t.compensationAmount}${t.isCurrent ? ' (current)' : ''}`).join(' | '));
  await mongoose.disconnect();
  process.exit(0);
})().catch(async (err) => {
  console.error('[seed] FAILED:', err.message);
  try { await mongoose.disconnect(); } catch { /* ignore */ }
  process.exit(1);
});
