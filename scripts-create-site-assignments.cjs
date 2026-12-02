/**
 * Creates the guard -> site assignment rows that POST /api/guards/assign-site
 * would create, for the local dev database.
 *
 * Why not the endpoint: GuardService.assignSite runs inside payrollTransaction()
 * and refuses to write unless MongoDB is a replica set. The local mongod here is
 * a standalone Windows service, so the endpoint returns 409 before writing.
 * This script mirrors assignSiteTransactional() field for field — primary flag,
 * 240 standard hours, the guard profile's rate and transport allowance, the
 * employee's homeSiteId, and the GUARD_ASSIGN_SITE audit entry.
 *
 * Usage: node scripts-create-site-assignments.cjs [YYYY-MM-DD]
 */
const path = require('path');
const mongoose = require('mongoose');
require('dotenv').config({ path: path.join(__dirname, '.env') });

const SITE_CODE = 'VSP-S001';
const ADMIN_EMAIL = 'admin@vitalpayroll.com';
const startArg = process.argv[2] && /^\d{4}-\d{2}-\d{2}$/.test(process.argv[2]) ? process.argv[2] : null;

(async () => {
  const uri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/vitalpayroll';
  await mongoose.connect(uri);
  const db = mongoose.connection.db;
  console.log(`connected: ${uri.replace(/\/\/[^@]*@/, '//***@')}`);

  const site = await db.collection('sites').findOne({ siteCode: SITE_CODE });
  if (!site) throw new Error(`Site ${SITE_CODE} not found`);

  const admin = await db.collection('users').findOne({ email: ADMIN_EMAIL });
  if (!admin) throw new Error(`Admin ${ADMIN_EMAIL} not found`);

  const guards = await db.collection('employees').find({ category: 'GUARD' }).sort({ employeeCode: 1 }).toArray();
  if (guards.length === 0) throw new Error('No guards found');

  const assignments = await db.collection('primarysiteassignments').find({ siteId: site._id }).toArray();
  const firstStart = assignments.length
    ? new Date(Math.min(...assignments.map((a) => new Date(a.effectiveFrom).getTime())))
    : new Date('2026-11-01T00:00:00.000Z');
  // Keep every guard on the SAME start date so one month of attendance fits all.
  const wantStart = startArg ? new Date(`${startArg}T00:00:00.000Z`) : firstStart;
  const start = new Date(Math.min(wantStart.getTime(), firstStart.getTime()));

  for (const guard of guards) {
    const existing = await db.collection('primarysiteassignments').findOne({ guardId: guard._id, siteId: site._id, isCurrent: true });
    if (existing) {
      console.log(`exists  ${guard.employeeCode} ${guard.firstName} ${guard.lastName}: from ${new Date(existing.effectiveFrom).toISOString().slice(0, 10)} primary=${existing.isPrimary} current=${existing.isCurrent}`);
      continue;
    }

    const profile = await db.collection('guardprofiles').findOne({ employeeId: guard._id });
    const currentCount = await db.collection('primarysiteassignments').countDocuments({ guardId: guard._id, isCurrent: true });
    const isPrimary = currentCount === 0;
    const now = new Date();

    const doc = {
      guardId: guard._id,
      siteId: site._id,
      role: 'GUARD',
      isPrimary,
      standardMonthlyHours: 240,
      hourlyRate: profile?.rate || 0,
      transportAllowance: profile?.transportAllowance || 0,
      effectiveFrom: start,
      effectiveTo: null,
      isCurrent: true,
      createdAt: now,
      updatedAt: now,
      __v: 0,
    };
    const { insertedId } = await db.collection('primarysiteassignments').insertOne(doc);

    if (isPrimary) {
      await db.collection('employees').updateOne({ _id: guard._id }, { $set: { homeSiteId: site._id } });
    }

    await db.collection('auditlogs').insertOne({
      userId: admin._id,
      action: 'GUARD_ASSIGN_SITE',
      entity: 'PrimarySiteAssignment',
      entityId: insertedId,
      newValues: { guardId: String(guard._id), siteId: String(site._id), role: 'GUARD', isPrimary },
      createdAt: now,
      updatedAt: now,
      __v: 0,
    });

    console.log(`created ${guard.employeeCode} ${guard.firstName} ${guard.lastName}: from ${start.toISOString().slice(0, 10)} primary=${isPrimary} rate=${doc.hourlyRate} transport=${doc.transportAllowance}`);
  }

  const total = await db.collection('primarysiteassignments').countDocuments({ siteId: site._id, isCurrent: true });
  console.log(`current assignments at ${site.siteCode}: ${total}`);
  await mongoose.disconnect();
})().catch(async (e) => {
  console.error('FAILED:', e.message);
  try { await mongoose.disconnect(); } catch {}
  process.exit(1);
});
