import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { SiteCompensationService, compensationKey, normalizeRateMode } from '../src/modules/guardPayroll/siteCompensation.service';
import { GuardPayrollConfigService } from '../src/modules/guardPayroll/guardPayrollConfig.service';
import { GuardSiteCompensation } from '../src/models/GuardSiteCompensation';
import { GuardPayrollRun } from '../src/models/GuardPayrollRun';
import { GuardPayrollRecord } from '../src/models/GuardPayrollRecord';
import { Site } from '../src/models/Site';
import { PayrollRecordStatus } from '../src/types';
import { computeGuardPayroll, computePrimarySite } from '../src/modules/guardPayroll/guardPayrollEngine';
import { SiteStatus, SiteType } from '../src/types';

/**
 * Isolated check for the three tester-reported payroll fixes:
 *   1. per-site formula overrides (rate source GuardSiteCompensation.formula)
 *   2. same-day compensation change amends the current row instead of erroring
 *   3. idempotent repeated saves do not create duplicate history/rows
 *   4. a wrongly saved rate can be corrected IN PLACE (amount + effective date)
 *      until payroll for its month leaves the editable states
 * Runs on a throwaway guard_comp_check_* database; no replica set required
 * because the transactional wrapper is bypassed via createTransactional
 * (the transaction guard is verified separately by the type system + server).
 * Usage: npx ts-node --transpile-only tests/siteCompensationFormula.check.ts
 */
const dbName = `guard_comp_check_${Date.now()}`;
const uri = `mongodb://127.0.0.1:27017/${dbName}`;

const GLOBAL = { transportMultiplier: 0.25, standardMonthlyHours: 240, sundayStructuralHours: 32, basicHourlyDivisor: 208 };
const createTx = (SiteCompensationService as any).createTransactional.bind(SiteCompensationService);

let failures = 0;
function check(name: string, ok: boolean, detail = '') {
  if (ok) console.log(`PASS ${name}`);
  else { failures++; console.error(`FAIL ${name} ${detail}`); }
}

async function main() {
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
  if (!mongoose.connection.db!.databaseName.startsWith('guard_comp_check_')) {
    throw new Error('Refusing non-isolated database');
  }
  await Promise.all([
    GuardSiteCompensation.init(),
    Site.init(),
    GuardPayrollRun.init(),
    GuardPayrollRecord.init(),
  ]);
  await GuardPayrollConfigService.get(); // creates the global singleton with defaults

  const stamp = Date.now();
  const siteA = await Site.create({ siteName: `Formula Site A ${stamp}`, siteCode: `FSA${stamp}`, location: 'Addis Ababa', siteType: SiteType.COMMERCIAL, status: SiteStatus.ACTIVE, radiusMeters: 100, agreedManpower: 1, actualManpower: 1 });
  const siteB = await Site.create({ siteName: `Formula Site B ${stamp}`, siteCode: `FSB${stamp}`, location: 'Addis Ababa', siteType: SiteType.COMMERCIAL, status: SiteStatus.ACTIVE, radiusMeters: 100, agreedManpower: 1, actualManpower: 1 });
  const siteAId = (siteA._id as any).toString();
  const siteBId = (siteB._id as any).toString();
  const userId = new mongoose.Types.ObjectId();
  const today = new Date().toISOString().slice(0, 10);
  const ymdOf = (d?: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

  // 1. Baseline create — no per-site formula.
  const rowA = await createTx({ siteId: siteAId, compensationAmount: 9000, effectiveFrom: today, userId });
  check('create returns current row', !!rowA.isCurrent);

  // 2. Same-day change AMENDS instead of the "later compensation" error.
  const amended = await createTx({ siteId: siteAId, compensationAmount: 8000, effectiveFrom: today, userId, reason: 'tester retry' });
  check('same-day change amends the current row (no error)', String(amended._id) === String(rowA._id));
  check('same-day amendment applied the new amount', amended.compensationAmount === 8000);
  check('same-day amendment keeps one audit entry', amended.changeHistory.length === 1
    && amended.changeHistory[0].previousAmount === 9000
    && amended.changeHistory[0].newAmount === 8000);
  const rowsAfterAmend = await GuardSiteCompensation.find({ siteId: siteAId });
  check('same-day amendment does not create a second row', rowsAfterAmend.length === 1);

  // 3. Idempotent repeated save — no extra history.
  const again = await createTx({ siteId: siteAId, compensationAmount: 8000, effectiveFrom: today, userId });
  check('identical same-day save is idempotent', String(again._id) === String(rowA._id) && again.changeHistory.length === 1);

  // 4. Per-site formula via the same-day path.
  const withFormula = await createTx({
    siteId: siteAId, compensationAmount: 8000, effectiveFrom: today, userId,
    formula: { standardMonthlyHours: 200, transportMultiplier: 0.4 },
  });
  check('same-day formula amendment stores overrides', withFormula.formula?.standardMonthlyHours === 200 && withFormula.formula?.transportMultiplier === 0.4);
  check('formula path also keeps an audit entry', withFormula.changeHistory.length === 2);

  // 5. Resolved formula falls back to global defaults for missing values.
  const resolvedA = await SiteCompensationService.formulaFor(withFormula);
  check('per-site override wins', resolvedA.standardMonthlyHours === 200 && resolvedA.transportMultiplier === 0.4);
  check('unset values fall back to global config', resolvedA.sundayStructuralHours === GLOBAL.sundayStructuralHours && resolvedA.basicHourlyDivisor === GLOBAL.basicHourlyDivisor);
  const rowB = await createTx({ siteId: siteBId, compensationAmount: 12000, effectiveFrom: today, userId });
  const resolvedB = await SiteCompensationService.formulaFor(rowB);
  check('site without overrides resolves to pure global config', JSON.stringify(resolvedB) === JSON.stringify(GLOBAL));

  // 5a. The rate list must keep the raw override separate from resolved values,
  // so editing a site does not save the old global default as a site override.
  await GuardPayrollConfigService.update({ basicHourlyDivisor: 192, userId });
  const listedSiteB: any = (await SiteCompensationService.listAll({ siteId: siteBId }))[0];
  check('listed rate exposes no saved divisor override', listedSiteB.formulaOverrides?.basicHourlyDivisor == null);
  check('listed rate resolves the changed global divisor (192)', listedSiteB.formula.basicHourlyDivisor === 192);
  await GuardPayrollConfigService.update({ basicHourlyDivisor: GLOBAL.basicHourlyDivisor, userId });

  // 6. Engine honours per-site formula.
  const siteCalc = computePrimarySite({ siteId: siteAId, compensationAmount: 8000, hours: { normalHours: 10, sundayHours: 0, otHours: 0 }, formula: { standardMonthlyHours: 200, transportMultiplier: 0.4 } }, GLOBAL);
  check('engine OT rate uses the per-site divisor (8000/200)', siteCalc.otRate === 40);
  const defaultCalc = computePrimarySite({ siteId: siteBId, compensationAmount: 12000, hours: { normalHours: 10, sundayHours: 0, otHours: 0 } }, GLOBAL);
  check('engine default divisor unchanged (12000/240)', defaultCalc.otRate === 50);

  // 7. Normal future-dated flow still retires the old row. The dates are
  // derived from today so the check cannot go stale as time passes.
  const futureFrom = new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString().slice(0, 10);
  const dayBeforeFuture = new Date(Date.now() + 29 * 24 * 3600 * 1000).toISOString().slice(0, 10);
  await createTx({ siteId: siteAId, compensationAmount: 9500, effectiveFrom: futureFrom, userId });
  const finalRows = await GuardSiteCompensation.find({ siteId: siteAId }).sort({ effectiveFrom: 1 });
  check('future-dated change still creates a new current row', finalRows.length === 2 && finalRows[1].isCurrent && finalRows[1].compensationAmount === 9500);
  check('previous row is closed the day before', ymdOf(finalRows[0].effectiveTo) === dayBeforeFuture && !finalRows[0].isCurrent);

  // 8. The DB index blocks a second current rate for the same site outright.
  const blockedRow = await GuardSiteCompensation.create({ siteId: siteBId, compensationAmount: 9999, effectiveFrom: new Date(Date.now() - 90 * 24 * 3600 * 1000), isCurrent: false });
  let uniqueBlocked = false;
  try {
    await GuardSiteCompensation.updateOne({ _id: blockedRow._id }, { $set: { isCurrent: true } });
    const currents = await GuardSiteCompensation.find({ siteId: siteBId, isCurrent: true });
    uniqueBlocked = currents.length === 1; // update silently kept single current (unexpected)
  } catch {
    uniqueBlocked = true; // the unique index rejected the second current row
  }
  check('unique index enforces one current rate per site', uniqueBlocked);

  // 9. Legacy databases (no index yet) could hold stray duplicate currents;
  // create() must self-heal them. Simulate by dropping the index temporarily.
  // Drop the unique one-current-per-tier index (whatever its generated name is)
  // to reproduce a legacy database that could hold two current rows.
  const compensationIndexes = await mongoose.connection.db!.collection('guardsitecompensations').indexes();
  for (const idx of compensationIndexes) {
    const key = idx.key as Record<string, number>;
    if (idx.unique && key.siteId === 1 && key.role === 1 && !('isCurrent' in key)) {
      await mongoose.connection.db!.collection('guardsitecompensations').dropIndex(idx.name as string);
    }
  }
  await GuardSiteCompensation.updateOne({ _id: blockedRow._id }, { $set: { isCurrent: true } });
  const strays = await GuardSiteCompensation.find({ siteId: siteBId, isCurrent: true });
  check('stray duplicate current injected (legacy simulation)', strays.length === 2);
  const all = await SiteCompensationService.listAll({ siteId: siteAId });
  check('listAll returns resolved formula for each row', Array.isArray(all) && all.length === 2 && (all[1] as any).formula.transportMultiplier === 0.4);
  const healed = await createTx({ siteId: siteBId, compensationAmount: 12500, effectiveFrom: today, userId });
  check('create retires the stray duplicate current rate', healed.compensationAmount === 12500);
  const currentsAfterHeal = await GuardSiteCompensation.find({ siteId: siteBId, isCurrent: true });
  check('exactly ONE current rate remains for the site after self-heal', currentsAfterHeal.length === 1 && String(currentsAfterHeal[0]._id) === String(healed._id));
  await GuardSiteCompensation.init().catch(() => {}); // rebuild the unique index
  await GuardSiteCompensation.syncIndexes();
  let reblocked = false;
  try {
    await GuardSiteCompensation.updateOne({ _id: blockedRow._id }, { $set: { isCurrent: true } });
  } catch {
    reblocked = true;
  }
  check('unique index is rebuilt after self-heal', reblocked);

  // ── 10. In-place correction of a wrongly saved rate (the reported blocker) ──
  const updateTx = (SiteCompensationService as any).updateTransactional.bind(SiteCompensationService);

  const siteC = await Site.create({ siteName: `Correction Site C ${stamp}`, siteCode: `CSC${stamp}`, location: 'Addis Ababa', siteType: SiteType.COMMERCIAL, status: SiteStatus.ACTIVE, radiusMeters: 100, agreedManpower: 1, actualManpower: 1 });
  const siteCId = (siteC._id as any).toString();
  const started = await createTx({ siteId: siteCId, compensationAmount: 7000, effectiveFrom: '2026-09-01', userId });

  const corrected = await updateTx(String(started._id), { compensationAmount: 7500, userId, reason: 'wrong amount' });
  check('update corrects the amount in place', String(corrected._id) === String(started._id) && corrected.compensationAmount === 7500);
  check('update keeps ONE audit entry describing the correction', corrected.changeHistory.length === 1
    && corrected.changeHistory[0].previousAmount === 7000
    && corrected.changeHistory[0].newAmount === 7500
    && ymdOf(corrected.changeHistory[0].previousEffectiveFrom) === '2026-09-01'
    && ymdOf(corrected.changeHistory[0].newEffectiveFrom) === '2026-09-01');
  const rowsAfterCorrection = await GuardSiteCompensation.find({ siteId: siteCId });
  check('update does not stack a second row', rowsAfterCorrection.length === 1);

  const untouched = await updateTx(String(started._id), { compensationAmount: 7500, effectiveFrom: '2026-09-01', userId });
  check('an unchanged correction is idempotent', untouched.changeHistory.length === 1);

  const laterRow = await createTx({ siteId: siteCId, compensationAmount: 8000, effectiveFrom: '2026-11-01', userId });
  const moved = await updateTx(String(laterRow._id), { effectiveFrom: '2026-10-15', userId });
  const afterMove = await GuardSiteCompensation.find({ siteId: siteCId }).sort({ effectiveFrom: 1 });
  check('back-dated correction moves the row and keeps it current', ymdOf(moved.effectiveFrom) === '2026-10-15' && moved.isCurrent && moved.effectiveTo === null);
  check('previous row is relinked to end the day before', afterMove.length === 2 && ymdOf(afterMove[0].effectiveTo) === '2026-10-14');
  check('history records the corrected effective date', moved.changeHistory.length === 1 && ymdOf(moved.changeHistory[0].newEffectiveFrom) === '2026-10-15');

  let outOfOrder = '';
  try { await updateTx(String(laterRow._id), { effectiveFrom: '2026-09-01', userId }); } catch (e: any) { outOfOrder = e?.message || ''; }
  check('a date before the previous row is rejected', /must be later than 2026-09-01/.test(outOfOrder), outOfOrder);

  // ── 11. A rate carried by a submitted payroll month is frozen ──
  const nowD = new Date();
  const thisMonthKey = `${nowD.getUTCFullYear()}-${String(nowD.getUTCMonth() + 1).padStart(2, '0')}`;
  const nextMonthKey = nowD.getUTCMonth() === 11
    ? `${nowD.getUTCFullYear() + 1}-01`
    : `${nowD.getUTCFullYear()}-${String(nowD.getUTCMonth() + 2).padStart(2, '0')}`;

  const siteD = await Site.create({ siteName: `Correction Site D ${stamp}`, siteCode: `CSD${stamp}`, location: 'Addis Ababa', siteType: SiteType.COMMERCIAL, status: SiteStatus.ACTIVE, radiusMeters: 100, agreedManpower: 1, actualManpower: 1 });
  const siteDId = (siteD._id as any).toString();
  const guarded = await createTx({ siteId: siteDId, compensationAmount: 6000, effectiveFrom: `${thisMonthKey}-01`, userId });
  const submittedRun = await GuardPayrollRun.create({ periodKey: thisMonthKey, status: PayrollRecordStatus.SUBMITTED });
  await GuardPayrollRecord.create({
    runId: submittedRun._id,
    periodKey: thisMonthKey,
    employeeId: new mongoose.Types.ObjectId(),
    snapshot: { employeeCode: `CHK${stamp}`, fullName: 'Check Guard', pensionEnrolled: false },
    primarySite: {
      siteId: siteDId,
      siteName: `Correction Site D ${stamp}`,
      role: 'GUARD',
      compensationAmount: 6000,
      transportPercent: 20,
      standardMonthlyHours: 240,
      sundayStructuralHours: 32,
      basicHourlyDivisor: 208,
      otRate: 25,
      sundayStructuralAllocation: 800,
      remaining: 5200,
      transportFull: 1040,
      basicSalary: 4160,
      basicHourlyRate: 20,
    },
    additionalSites: [],
  });

  let lockMessage = '';
  try { await updateTx(String(guarded._id), { compensationAmount: 6500, userId }); } catch (e: any) { lockMessage = e?.message || ''; }
  check('a submitted payroll month freezes the rate', /cannot be edited/.test(lockMessage) && lockMessage.includes(`${nextMonthKey}-01`), lockMessage);

  const listedD = await SiteCompensationService.listAll({ siteId: siteDId });
  check('listAll exposes the frozen month', Array.isArray(listedD) && ((listedD[0] as any).lockedPeriods || []).includes(thisMonthKey));

  await GuardPayrollRun.updateOne({ _id: submittedRun._id }, { status: PayrollRecordStatus.CALCULATED });
  const allowed = await updateTx(String(guarded._id), { compensationAmount: 6500, userId });
  check('an editable run does not freeze the rate', allowed.compensationAmount === 6500);

  // 8. MANUAL pricing — the payroll officer enters the three prices and the
  //    monthly compensation becomes a calculated reference.
  const manualSite = await Site.create({ siteName: `Manual Site E ${stamp}`, siteCode: `FSE${stamp}`, location: 'Addis Ababa', siteType: SiteType.COMMERCIAL, status: SiteStatus.ACTIVE, radiusMeters: 100, agreedManpower: 1, actualManpower: 1 });
  const manualSiteId = String(manualSite._id);
  const manual = await createTx({
    siteId: manualSiteId,
    rateMode: 'MANUAL',
    rates: { basicHourlyRate: 26.5, otRate: 32 },
    compensationAmount: 50000, // deliberately wrong — must be ignored
    effectiveFrom: today,
    userId,
  });
  check('manual row stores the entered prices', manual.rateMode === 'MANUAL'
    && manual.rates?.basicHourlyRate === 26.5
    && manual.rates?.otRate === 32);
  check('manual row derives the monthly value (26.5×208 + 32×32)', manual.compensationAmount === 6536, String(manual.compensationAmount));

  const manualCalc = computePrimarySite({
    siteId: manualSiteId,
    compensationAmount: manual.compensationAmount,
    rateMode: 'MANUAL',
    rates: manual.rates,
    hours: { normalHours: 200, sundayHours: 24, otHours: 0 },
  }, GLOBAL);
  check('engine pays the entered rates (normal 5300 · Sunday 768 · transport 200h×6.625)', manualCalc.normalPay === 5300 && manualCalc.sundayPay === 768 && manualCalc.transportPaid === 1325);

  // Every price is required — a half-entered rate card is refused, not guessed.
  let partialMessage = '';
  try {
    await createTx({ siteId: manualSiteId, rateMode: 'MANUAL', rates: { basicHourlyRate: 20 } as any, effectiveFrom: today, userId });
  } catch (e: any) { partialMessage = e?.message || ''; }
  check('partial entered rates are rejected', /OT rate/.test(partialMessage), partialMessage);

  // Switching back to FORMULA clears the entered prices.
  const backToFormula = await createTx({ siteId: manualSiteId, rateMode: 'FORMULA', compensationAmount: 9000, effectiveFrom: today, userId });
  check('switching back to FORMULA clears the entered prices', backToFormula.rateMode === 'FORMULA' && !backToFormula.rates);
  check('switching back to FORMULA keeps the supplied amount', backToFormula.compensationAmount === 9000);

  // 8a. The payroll run passes the saved Mongoose formula document directly to
  // the engine. Its 192-hour divisor must reach MANUAL basic salary and pension
  // instead of falling back to the global 208.
  const manual192Site = await Site.create({ siteName: `Manual 192 Site ${stamp}`, siteCode: `FM192${stamp}`, location: 'Addis Ababa', siteType: SiteType.COMMERCIAL, status: SiteStatus.ACTIVE, radiusMeters: 100, agreedManpower: 1, actualManpower: 1 });
  const manual192SiteId = String(manual192Site._id);
  await createTx({
    siteId: manual192SiteId,
    rateMode: 'MANUAL',
    rates: { basicHourlyRate: 56.25, otRate: 70.31 },
    formula: { transportMultiplier: 0.25, standardMonthlyHours: 224, sundayStructuralHours: 32, basicHourlyDivisor: 192 },
    effectiveFrom: today,
    userId,
  });
  const fetchedRates = await SiteCompensationService.getForSites([manual192SiteId], new Date(today), new Date(today));
  const fetchedManual = fetchedRates.get(compensationKey(manual192SiteId, 'GUARD_MALE'));
  check('getForSites returns the saved site rate', !!fetchedManual);
  const fetchedCalc = computeGuardPayroll({
    primary: {
      siteId: manual192SiteId,
      compensationAmount: fetchedManual!.compensationAmount,
      formula: fetchedManual!.formula as any,
      rateMode: normalizeRateMode(fetchedManual!.rateMode),
      rates: fetchedManual!.rates as any,
      hours: { normalHours: 120, sundayHours: 0, otHours: 0 },
    },
    additionalSites: [],
    config: GLOBAL,
    pensionEnrolled: true,
    pension: { employeePercent: 7, employerPercent: 11 },
    taxBrackets: [],
    deductions: [],
  });
  check('payroll engine reads divisor from the saved Mongoose formula document', fetchedCalc.primary.basicHourlyDivisor === 192 && fetchedCalc.primary.basicSalary === 10800, JSON.stringify({ divisor: fetchedCalc.primary.basicHourlyDivisor, basic: fetchedCalc.primary.basicSalary }));
  check('MANUAL pension base uses 56.25 × 192, not × 208', fetchedCalc.pensionBase === 10800 && fetchedCalc.employeePension === 756, JSON.stringify({ base: fetchedCalc.pensionBase, employee: fetchedCalc.employeePension }));

  // 9. Old 'GUARD' rows share the male tier. A mid-month raise on one is a real
  // rate change and must be refused; a leftover overlapping row is ignored.
  const legacySite = await Site.create({ siteName: `Legacy Site ${stamp}`, siteCode: `LG${stamp}`, location: 'Addis Ababa', siteType: SiteType.COMMERCIAL, status: SiteStatus.ACTIVE, radiusMeters: 100, agreedManpower: 1, actualManpower: 1 });
  const legacyId = String(legacySite._id);
  const legacyRow = await GuardSiteCompensation.collection.insertOne({ siteId: legacySite._id, role: 'GUARD', compensationAmount: 12000, effectiveFrom: new Date('2026-01-01'), effectiveTo: null, isCurrent: true } as any);
  await createTx({ siteId: legacyId, compensationAmount: 18000, effectiveFrom: '2026-03-16', userId });
  const month = (m: number) => [new Date(Date.UTC(2026, m - 1, 1)), new Date(Date.UTC(2026, m, 0, 23, 59, 59, 999))] as const;
  const rateIn = async (m: number) => (await SiteCompensationService.getForSites([legacyId], ...month(m))).get(compensationKey(legacyId, 'GUARD_MALE'))?.compensationAmount;
  const midMonth = await rateIn(3).then(() => '', (e: Error) => e.message);
  check('mid-month raise on an old GUARD rate is refused, naming the site', midMonth.includes('Legacy Site'), midMonth);
  check('month before the raise uses the old rate', (await rateIn(2)) === 12000);
  check('month after the raise uses the new rate', (await rateIn(4)) === 18000);
  await GuardSiteCompensation.collection.updateOne({ _id: legacyRow.insertedId }, { $set: { effectiveTo: null } });
  check('a leftover overlapping GUARD row is still ignored', (await rateIn(4)) === 18000);

  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch(async (e) => {
  console.error(e);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
