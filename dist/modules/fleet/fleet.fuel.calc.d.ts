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
export declare function round2(n: number): number;
export declare function round3(n: number): number;
/** Auto-calculated total: liters x price, rounded to 2 decimals (ETB). */
export declare function computeTotal(liters: number, pricePerLiter: number): number;
/** True when |total - liters*price| is inside the amount OR percent tolerance. */
export declare function isTotalWithinTolerance(total: number, liters: number, pricePerLiter: number, toleranceAmount?: number, tolerancePercent?: number): boolean;
/**
 * Compute the fuel chain for one vehicle. Logs may be supplied in any order;
 * the result is returned in odometer order (then date, then createdAt).
 */
export declare function computeFuelChain<T extends FuelChainInput>(logs: T[]): FuelChainResult<T>[];
/** True when HH:mm is outside the working window. Supports overnight windows. */
export declare function isOutsideWorkingHours(time: string | null | undefined, start?: string, end?: string): boolean;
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
export declare function detectFuelAnomalies(ctx: FuelAnomalyContext): FuelAnomalyDescriptor[];
//# sourceMappingURL=fleet.fuel.calc.d.ts.map