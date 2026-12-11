import mongoose from 'mongoose';
import { GuardSiteCompensation } from '../models/GuardSiteCompensation';

/**
 * Indexes that an older schema created when a site had ONE rate (the guard tier)
 * only. They were unique on the site, so a second post (female guard, site
 * leader, shift leader, supervisor) could never be inserted: the server aborted
 * the write with "Transaction with { txnNumber: N } has been aborted".
 *
 * The current rule is one current rate per (site, role) — several posts per site.
 * A stale unique site index has to go, otherwise those posts can never be saved.
 */
const LEGACY_UNIQUE_KEYS: Record<string, number>[] = [
  { siteId: 1, isCurrent: 1 },
  { siteId: 1 },
];

const sameKey = (a: Record<string, number>, b: Record<string, number>) =>
  JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());

/** Drop stale unique site indexes and make sure the per-post unique index exists. */
export const ensureCompensationIndexes = async (): Promise<void> => {
  const collection = GuardSiteCompensation.collection;
  const existing = await collection.indexes().catch(() => [] as mongoose.mongo.IndexDescription[]);

  for (const index of existing as mongoose.mongo.IndexDescription[]) {
    if (!index.unique) continue;
    if (!LEGACY_UNIQUE_KEYS.some((key) => sameKey(key, index.key as Record<string, number>))) continue;
    await collection.dropIndex(index.name as string);
    console.log(`[DB] Dropped legacy unique index ${index.name} on ${collection.collectionName} — a site can hold one rate per post`);
  }

  try {
    await collection.createIndex(
      { siteId: 1, role: 1 },
      { unique: true, partialFilterExpression: { isCurrent: true } }
    );
  } catch (error) {
    console.warn('[DB] Could not create the per-post unique rate index:', (error as Error).message);
  }
};
