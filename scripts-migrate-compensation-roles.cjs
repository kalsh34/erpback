/**
 * MIGRATION — site compensation role tiers (normal guard vs site leader).
 *
 * Run from erpback:  node scripts-migrate-compensation-roles.cjs
 *
 * What it does (idempotent):
 *   1. Backfills `role: 'GUARD'` on every compensation row that predates tiers.
 *   2. Retires duplicate current rows within one (site, role) tier, keeping the
 *      newest effective row — history rows are never deleted.
 *   3. Drops the old "one current row per site" unique index (`siteId_1`) and
 *      creates the composite partial unique index `{ siteId, role }`.
 *
 * Safe to re-run: every step checks before it changes anything.
 */
const mongoose = require('mongoose');

const ROLE = 'GUARD';
const DAY_MS = 24 * 60 * 60 * 1000;

const ymd = (d) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;

(async () => {
  const uri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/vitalpayroll';
  await mongoose.connect(uri);
  const dbName = mongoose.connection.name;
  if (dbName !== 'vitalpayroll') {
    throw new Error(`Refusing to migrate database "${dbName}" — expected vitalpayroll`);
  }

  const coll = mongoose.connection.db.collection('guardsitecompensations');
  const total = await coll.countDocuments({});
  console.log(`[migrate] guardsitecompensations: ${total} row(s)`);

  // ── 1. Backfill the tier on rows written before roles existed ─────────────
  const backfill = await coll.updateMany(
    { $or: [{ role: { $exists: false } }, { role: null }, { role: '' }] },
    { $set: { role: ROLE } }
  );
  console.log(`[migrate] backfilled role=${ROLE} on ${backfill.modifiedCount} row(s)`);

  // ── 2. One current row per (site, role) ───────────────────────────────────
  const currents = await coll
    .find({ isCurrent: true })
    .sort({ siteId: 1, role: 1, effectiveFrom: -1 })
    .toArray();
  const groups = new Map();
  for (const row of currents) {
    const key = `${row.siteId}:${row.role}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }

  let retired = 0;
  for (const [key, rows] of groups) {
    if (rows.length <= 1) continue;
    const [keep, ...strays] = rows; // rows are sorted newest effective first
    for (const stray of strays) {
      const end = new Date(new Date(keep.effectiveFrom).getTime() - DAY_MS);
      await coll.updateOne(
        { _id: stray._id },
        { $set: { isCurrent: false, effectiveTo: ymd(end) > ymd(new Date(stray.effectiveFrom)) ? end : new Date(stray.effectiveFrom) } }
      );
      retired += 1;
    }
    console.log(`[migrate] ${key}: kept row ${keep._id} (${ymd(new Date(keep.effectiveFrom))}), retired ${strays.length}`);
  }
  console.log(`[migrate] retired ${retired} duplicate current row(s)`);

  // ── 3. Index swap ─────────────────────────────────────────────────────────
  const indexes = await coll.indexes();
  const names = indexes.map((i) => i.name);
  // The pre-tier rule was a partial unique index on siteId alone; it would block
  // a second current row (the leader tier) for the same site.
  const legacy = indexes.find(
    (i) => i.unique && i.partialFilterExpression && i.partialFilterExpression.isCurrent === true && !i.key.role
  );
  if (legacy) {
    await coll.dropIndex(legacy.name);
    console.log(`[migrate] dropped legacy unique index ${legacy.name}`);
  }

  const compositeExists = indexes.some((i) => i.unique && i.key.siteId === 1 && i.key.role === 1);
  if (!compositeExists) {
    await coll.createIndex(
      { siteId: 1, role: 1 },
      { unique: true, partialFilterExpression: { isCurrent: true }, name: 'siteId_1_role_1' }
    );
    console.log('[migrate] created unique index siteId_1_role_1');
  } else {
    console.log('[migrate] unique index on { siteId, role } already present');
  }

  const after = await coll.aggregate([
    { $match: { isCurrent: true } },
    { $group: { _id: { siteId: '$siteId', role: '$role' }, n: { $sum: 1 } } },
    { $match: { n: { $gt: 1 } } },
  ]).toArray();
  if (after.length) throw new Error(`Duplicate current tiers remain: ${JSON.stringify(after)}`);

  const roleCounts = await coll.aggregate([{ $group: { _id: '$role', n: { $sum: 1 } } }]).toArray();
  console.log('[migrate] rows by role:', roleCounts.map((r) => `${r._id}=${r.n}`).join(', ') || 'none');
  console.log('[migrate] done');
  await mongoose.disconnect();
  process.exit(0);
})().catch(async (err) => {
  console.error('[migrate] FAILED:', err.message);
  try { await mongoose.disconnect(); } catch { /* ignore */ }
  process.exit(1);
});
