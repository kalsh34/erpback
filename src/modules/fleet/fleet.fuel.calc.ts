/**
 * Pure fuel calculations and anomaly rules for Fleet Phase 1.
 *
 * Method (matches the paper fuel log):
 *  - distance = current odometer - previous odometer (for every fill)
 *  - consumption is valid ONLY between consecutive FULL-tank fills
 *  - partial fills between two full fills are accumulated into the next
 *    full fill's liters and cost
 *  - km/L = distance / liters; L/100km = liters / distance * 100
 *  - cost/km = accumulated cost / distance
 */

export type AnomalySeverityValue = 'LOW' | 'MEDIUM' | 'HIGH';

export interface FuelChainInput {
  _id?: string;
  odometer: number;
  liters: number;
  total: number;
  fullTank: boolean;
  date: Date | string;
  time?: string | null;
  createdAt?: Date | string;
}

export interface FuelChainMetrics {
  distanceSincePrevious: number | null;
  consumptionDistance: number | null;
  consumptionLiters: number | null;
  kmPerL: number | null;
  lPer100km: number | null;
  costPerKm: number | null;
}

export interface FuelChainResult<T extends FuelChainInput> extends FuelChainMetrics {
  log: T;
}

export interface FuelAnomalyDescriptor {
  code: string;
  severity: AnomalySeverityValue;
  message: string;
  details?: Record<string, unknown>;
}

export function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function round3(n: number): number {
  return Math.round((n + Number.EPSILON) * 1000) / 1000;
}

/** Auto-calculated total: liters x price, rounded to 2 decimals (ETB). */
export function computeTotal(liters: number, pricePerLiter: number): number {
  return round2(liters * pricePerLiter);
}

/** True when |total - liters*price| is inside the amount OR percent tolerance. */
export function isTotalWithinTolerance(
  total: number,
  liters: number,
  pricePerLiter: number,
  toleranceAmount = 1,
  tolerancePercent = 0.5
): boolean {
  const expected = liters * pricePerLiter;
  const diff = Math.abs(total - expected);
  const tolerance = Math.max(Number(toleranceAmount) || 0, expected * (Number(tolerancePercent) || 0) / 100);
  return diff <= tolerance + 1e-9;
}

function dateValue(d: Date | string): number {
  const date = d instanceof Date ? d : new Date(d);
  const t = date.getTime();
  return Number.isFinite(t) ? t : 0;
}

function timeMinutes(value?: string | null): number | null {
  if (!value) return null;
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(value).trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

/**
 * Compute the fuel chain for one vehicle. Logs may be supplied in any order;
 * the result is returned in odometer order (then date, then createdAt).
 */
export function computeFuelChain<T extends FuelChainInput>(logs: T[]): FuelChainResult<T>[] {
  const sorted = [...logs].sort((a, b) => {
    const byOdo = Number(a.odometer) - Number(b.odometer);
    if (byOdo !== 0) return byOdo;
    const byDate = dateValue(a.date) - dateValue(b.date);
    if (byDate !== 0) return byDate;
    return dateValue(a.createdAt ?? a.date) - dateValue(b.createdAt ?? b.date);
  });

  let lastFullIndex = -1;
  const results: FuelChainResult<T>[] = [];

  for (let i = 0; i < sorted.length; i += 1) {
    const log = sorted[i];
    const prev = i > 0 ? sorted[i - 1] : null;
    const distanceSincePrevious = prev ? round2(Number(log.odometer) - Number(prev.odometer)) : null;

    let consumptionDistance: number | null = null;
    let consumptionLiters: number | null = null;
    let kmPerL: number | null = null;
    let lPer100km: number | null = null;
    let costPerKm: number | null = null;

    if (log.fullTank) {
      if (lastFullIndex >= 0) {
        const previousFull = sorted[lastFullIndex];
        const distance = Number(log.odometer) - Number(previousFull.odometer);
        let liters = 0;
        let cost = 0;
        for (let j = lastFullIndex + 1; j <= i; j += 1) {
          liters += Number(sorted[j].liters) || 0;
          cost += Number(sorted[j].total) || 0;
        }
        if (distance > 0 && liters > 0) {
          consumptionDistance = round2(distance);
          consumptionLiters = round3(liters);
          kmPerL = round2(distance / liters);
          lPer100km = round2((liters / distance) * 100);
          costPerKm = round2(cost / distance);
        } else if (distance > 0) {
          consumptionDistance = round2(distance);
          consumptionLiters = round3(liters);
        }
      }
      lastFullIndex = i;
    }

    results.push({
      log,
      distanceSincePrevious,
      consumptionDistance,
      consumptionLiters,
      kmPerL,
      lPer100km,
      costPerKm,
    });
  }

  return results;
}

/** True when HH:mm is outside the working window. Supports overnight windows. */
export function isOutsideWorkingHours(time: string | null | undefined, start = '06:00', end = '22:00'): boolean {
  const t = timeMinutes(time);
  const s = timeMinutes(start);
  const e = timeMinutes(end);
  if (t == null || s == null || e == null) return false;
  if (s === e) return false;
  if (s < e) return t < s || t > e;
  return t < s && t > e;
}

export interface FuelAnomalyContext {
  liters: number;
  pricePerLiter: number;
  total: number;
  fullTank: boolean;
  odometer: number;
  time?: string | null;
  receiptPhotoUrl?: string | null;
  metrics: FuelChainMetrics;
  baselineKmPerL?: number | null;
  baselineWorsePercent?: number;
  nearZeroDistanceKm?: number;
  vehicleUnavailableAtFill?: boolean;
  workingHoursStart?: string;
  workingHoursEnd?: string;
  previousByDateOdometer?: number | null;
  duplicateReceipt?: boolean;
  frequentFill?: boolean;
  duplicateFillWindowHours?: number;
  totalToleranceAmount?: number;
  totalTolerancePercent?: number;
  receiptRequiredAbove?: number;
}

/**
 * Detect fuel anomalies for one entry. The caller supplies cross-record facts
 * (duplicate receipt, frequent fill, previous reading by date, vehicle status)
 * and this function applies the configured thresholds.
 */
export function detectFuelAnomalies(ctx: FuelAnomalyContext): FuelAnomalyDescriptor[] {
  const anomalies: FuelAnomalyDescriptor[] = [];
  const m = ctx.metrics;

  const baseline = Number(ctx.baselineKmPerL) || 0;
  const worsePct = ctx.baselineWorsePercent ?? 20;
  if (ctx.fullTank && m.kmPerL != null && baseline > 0 && worsePct > 0) {
    const threshold = baseline * (1 - worsePct / 100);
    if (m.kmPerL < threshold) {
      anomalies.push({
        code: 'HIGH_CONSUMPTION',
        severity: 'HIGH',
        message: `Consumption ${m.kmPerL.toFixed(2)} km/L is more than ${worsePct}% worse than the ${baseline.toFixed(2)} km/L baseline.`,
        details: {
          kmPerL: m.kmPerL,
          baselineKmPerL: baseline,
          worsePercent: round2(((baseline - m.kmPerL) / baseline) * 100),
          thresholdKmPerL: round2(threshold),
        },
      });
    }
  }

  const nearZero = ctx.nearZeroDistanceKm ?? 1;
  if (m.distanceSincePrevious != null && m.distanceSincePrevious >= 0 && m.distanceSincePrevious <= nearZero) {
    anomalies.push({
      code: 'NEAR_ZERO_DISTANCE',
      severity: 'MEDIUM',
      message: `Distance since the previous fill is ${m.distanceSincePrevious} km, at or below the ${nearZero} km threshold.`,
      details: { distanceSincePrevious: m.distanceSincePrevious, thresholdKm: nearZero },
    });
  }

  if (ctx.vehicleUnavailableAtFill) {
    anomalies.push({
      code: 'VEHICLE_UNAVAILABLE',
      severity: 'HIGH',
      message: 'Fuel was recorded for a vehicle that was in maintenance or inactive at the fill date.',
    });
  }

  if (isOutsideWorkingHours(ctx.time, ctx.workingHoursStart || '06:00', ctx.workingHoursEnd || '22:00')) {
    anomalies.push({
      code: 'OUTSIDE_WORKING_HOURS',
      severity: 'LOW',
      message: `Fill time ${ctx.time} is outside working hours (${ctx.workingHoursStart || '06:00'}–${ctx.workingHoursEnd || '22:00'}).`,
      details: { time: ctx.time, start: ctx.workingHoursStart || '06:00', end: ctx.workingHoursEnd || '22:00' },
    });
  }

  const rollbackFromDate = ctx.previousByDateOdometer != null && Number(ctx.odometer) < Number(ctx.previousByDateOdometer);
  const rollbackFromChain = m.distanceSincePrevious != null && m.distanceSincePrevious < 0;
  if (rollbackFromDate || rollbackFromChain) {
    anomalies.push({
      code: 'ODOMETER_ROLLBACK',
      severity: 'HIGH',
      message: 'Odometer reading is lower than the previous reading.',
      details: {
        odometer: ctx.odometer,
        previousByDateOdometer: ctx.previousByDateOdometer ?? null,
        distanceSincePrevious: m.distanceSincePrevious,
      },
    });
  }

  if (ctx.duplicateReceipt) {
    anomalies.push({
      code: 'DUPLICATE_RECEIPT',
      severity: 'HIGH',
      message: 'The receipt / coupon number is used by another fuel entry.',
    });
  }

  if (ctx.frequentFill) {
    anomalies.push({
      code: 'FREQUENT_FILL',
      severity: 'LOW',
      message: 'This vehicle was fueled again inside the second-fill warning window.',
      details: { windowHours: ctx.duplicateFillWindowHours ?? 12 },
    });
  }

  if (!isTotalWithinTolerance(
    ctx.total,
    ctx.liters,
    ctx.pricePerLiter,
    ctx.totalToleranceAmount ?? 1,
    ctx.totalTolerancePercent ?? 0.5
  )) {
    const expected = round2(ctx.liters * ctx.pricePerLiter);
    anomalies.push({
      code: 'TOTAL_MISMATCH',
      severity: 'MEDIUM',
      message: `Total ${round2(ctx.total).toFixed(2)} ETB differs from liters × price (${expected.toFixed(2)} ETB) by more than the allowed tolerance.`,
      details: {
        total: round2(ctx.total),
        expected,
        difference: round2(ctx.total - expected),
        toleranceAmount: ctx.totalToleranceAmount ?? 1,
        tolerancePercent: ctx.totalTolerancePercent ?? 0.5,
      },
    });
  }

  const receiptAbove = ctx.receiptRequiredAbove ?? 1000;
  if (ctx.total > receiptAbove && !ctx.receiptPhotoUrl) {
    anomalies.push({
      code: 'RECEIPT_MISSING',
      severity: 'MEDIUM',
      message: `Receipt photo is missing for a fill above ${receiptAbove} ETB.`,
      details: { total: round2(ctx.total), receiptRequiredAbove: receiptAbove },
    });
  }

  return anomalies;
}
