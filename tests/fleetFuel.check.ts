/**
 * FLEET PHASE 1 FUEL CHECK SUITE
 *
 * Covers:
 *  - paper fuel-log calculations (rows 1 and 2)
 *  - partial-fill accumulation and full-to-full consumption
 *  - total rounding and tolerance
 *  - anomaly detection rules
 *  - fuel service validation, odometer chain, back-dating, recompute,
 *    status workflow, anomaly review, settings and price master
 *  - API fuel + assignment flows and permission checks
 */
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import app from '../src/app';
import { Employee } from '../src/models/Employee';
import { User } from '../src/models/User';
import {
  Vehicle, Driver, VehicleAssignment, VehicleMaintenance, FuelLog, FuelPrice, FleetSettings,
  VehicleType, VehicleStatus, MaintenanceType, MaintenanceStatus, FuelLogStatus, AnomalyStatus,
} from '../src/modules/fleet/fleet.models';
import { FleetService } from '../src/modules/fleet/fleet.service';
import { FleetFuelService } from '../src/modules/fleet/fleet.fuel.service';
import { FleetSettingsService } from '../src/modules/fleet/fleet.settings.service';
import {
  computeFuelChain, computeTotal, isTotalWithinTolerance, detectFuelAnomalies,
  isOutsideWorkingHours,
} from '../src/modules/fleet/fleet.fuel.calc';
import { registerFleetPermissions } from '../src/modules/fleet/fleet.permissions';

const uri = process.env.FLEET_TEST_URI || 'mongodb://127.0.0.1:27017/vitalpayroll_fleet_fuel_test';

let checks = 0;
let failures = 0;
function ok(name: string, cond: boolean, detail?: unknown) {
  checks += 1;
  if (cond) console.log(`  PASS  ${name}`);
  else {
    failures += 1;
    console.log(`  FAIL  ${name}${detail !== undefined ? ' — ' + JSON.stringify(detail).slice(0, 400) : ''}`);
  }
}

async function expectError(name: string, fn: () => Promise<unknown>, status?: number) {
  try {
    await fn();
    ok(name, false, 'no error thrown');
  } catch (e: any) {
    const actual = e?.statusCode ?? e?.status;
    ok(name, status === undefined || actual === status, { message: e?.message, status: actual });
  }
}

function approx(actual: number | null | undefined, expected: number, tolerance = 0.011) {
  return actual != null && Math.abs(Number(actual) - expected) <= tolerance;
}

async function main() {
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 8000 });
  await mongoose.connection.dropDatabase();
  registerFleetPermissions();
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));

  // ── Pure calculations: the two paper rows ──────────────────────────
  console.log('\nPaper fuel-log calculations:');
  const row1 = computeFuelChain([
    { _id: 'prev', odometer: 232201, liters: 35, total: 6316.1, fullTank: true, date: '2026-12-01' },
    { _id: 'row1', odometer: 232566, liters: 36.61, total: 6606, fullTank: true, date: '2026-12-05' },
  ]);
  const r1 = row1.find((r) => r.log._id === 'row1')!;
  ok('row 1 distance = 365 km', r1.distanceSincePrevious === 365, r1.distanceSincePrevious);
  ok('row 1 consumption = 9.97 km/L', r1.kmPerL === 9.97, r1.kmPerL);
  ok('row 1 consumption = 10.03 L/100km', r1.lPer100km === 10.03, r1.lPer100km);
  ok('row 1 cost/km = 18.10 ETB', r1.costPerKm === 18.1, r1.costPerKm);
  ok('row 1 total is within tolerance', isTotalWithinTolerance(6606, 36.61, 180.46, 1, 0.5));

  const row2Total = computeTotal(33.25, 180.46);
  ok('row 2 auto total = 6000.30 (system rounds to 2 decimals)', row2Total === 6000.3, row2Total);
  ok('row 2 paper total 6000.00 is within tolerance', isTotalWithinTolerance(6000, 33.25, 180.46, 1, 0.5));
  ok('row 2 total far outside tolerance is flagged', !isTotalWithinTolerance(5000, 33.25, 180.46, 1, 0.5));

  // ── Partial fills accumulate until the next full fill ──────────────
  console.log('\nPartial-fill accumulation:');
  const partial = computeFuelChain([
    { _id: 'full1', odometer: 1000, liters: 30, total: 5400, fullTank: true, date: '2026-12-01' },
    { _id: 'part1', odometer: 1200, liters: 10, total: 1800, fullTank: false, date: '2026-12-02' },
    { _id: 'full2', odometer: 1500, liters: 20, total: 3600, fullTank: true, date: '2026-12-03' },
  ]);
  const p1 = partial.find((r) => r.log._id === 'part1')!;
  const f2 = partial.find((r) => r.log._id === 'full2')!;
  ok('partial fill has distance 200 km', p1.distanceSincePrevious === 200, p1.distanceSincePrevious);
  ok('partial fill has no consumption yet', p1.kmPerL === null && p1.lPer100km === null, p1);
  ok('next full fill accumulates 30 L over 500 km', f2.consumptionDistance === 500 && f2.consumptionLiters === 30, f2);
  ok('next full fill = 16.67 km/L', f2.kmPerL === 16.67, f2.kmPerL);
  ok('next full fill = 6.00 L/100km', f2.lPer100km === 6, f2.lPer100km);
  ok('next full fill cost/km = 10.80 ETB', f2.costPerKm === 10.8, f2.costPerKm);

  // ── Anomaly rules ──────────────────────────────────────────────────
  console.log('\nAnomaly detection:');
  const baseMetrics = {
    distanceSincePrevious: 365, consumptionDistance: 365, consumptionLiters: 36.61,
    kmPerL: 9.97, lPer100km: 10.03, costPerKm: 18.1,
  };
  const high = detectFuelAnomalies({
    liters: 36.61, pricePerLiter: 180.46, total: 6606, fullTank: true, odometer: 232566,
    metrics: baseMetrics, baselineKmPerL: 13, baselineWorsePercent: 20,
  });
  ok('high consumption anomaly when worse than baseline by >20%', high.some((a) => a.code === 'HIGH_CONSUMPTION' && a.severity === 'HIGH'), high);
  const normal = detectFuelAnomalies({
    liters: 36.61, pricePerLiter: 180.46, total: 6606, fullTank: true, odometer: 232566,
    metrics: baseMetrics, baselineKmPerL: 11, baselineWorsePercent: 20,
  });
  ok('no high consumption anomaly when within 20% of baseline', !normal.some((a) => a.code === 'HIGH_CONSUMPTION'), normal);
  const nearZero = detectFuelAnomalies({
    liters: 10, pricePerLiter: 180.46, total: 1804.6, fullTank: false, odometer: 232567,
    metrics: { ...baseMetrics, distanceSincePrevious: 0.5 }, nearZeroDistanceKm: 1,
  });
  ok('near-zero distance anomaly', nearZero.some((a) => a.code === 'NEAR_ZERO_DISTANCE'), nearZero);
  const outside = detectFuelAnomalies({
    liters: 10, pricePerLiter: 180.46, total: 1804.6, fullTank: false, odometer: 232600, time: '23:30',
    metrics: baseMetrics, workingHoursStart: '06:00', workingHoursEnd: '22:00',
  });
  ok('outside working hours anomaly', outside.some((a) => a.code === 'OUTSIDE_WORKING_HOURS'), outside);
  ok('working-hours helper handles overnight window', isOutsideWorkingHours('23:30', '22:00', '06:00') === false && isOutsideWorkingHours('12:00', '22:00', '06:00') === true);
  const rollback = detectFuelAnomalies({
    liters: 10, pricePerLiter: 180.46, total: 1804.6, fullTank: false, odometer: 232500,
    metrics: { ...baseMetrics, distanceSincePrevious: -66 }, previousByDateOdometer: 232566,
  });
  ok('odometer rollback anomaly', rollback.some((a) => a.code === 'ODOMETER_ROLLBACK'), rollback);
  const duplicate = detectFuelAnomalies({
    liters: 10, pricePerLiter: 180.46, total: 1804.6, fullTank: false, odometer: 232600,
    metrics: baseMetrics, duplicateReceipt: true, frequentFill: true, duplicateFillWindowHours: 12,
  });
  ok('duplicate receipt anomaly', duplicate.some((a) => a.code === 'DUPLICATE_RECEIPT'), duplicate);
  ok('frequent fill anomaly', duplicate.some((a) => a.code === 'FREQUENT_FILL'), duplicate);
  const mismatch = detectFuelAnomalies({
    liters: 10, pricePerLiter: 180.46, total: 1000, fullTank: false, odometer: 232600,
    metrics: baseMetrics, totalToleranceAmount: 1, totalTolerancePercent: 0.5,
  });
  ok('total mismatch anomaly', mismatch.some((a) => a.code === 'TOTAL_MISMATCH'), mismatch);
  const missingReceipt = detectFuelAnomalies({
    liters: 10, pricePerLiter: 180.46, total: 1804.6, fullTank: false, odometer: 232600,
    metrics: baseMetrics, receiptRequiredAbove: 1000,
  });
  ok('missing receipt anomaly', missingReceipt.some((a) => a.code === 'RECEIPT_MISSING'), missingReceipt);
  const unavailable = detectFuelAnomalies({
    liters: 10, pricePerLiter: 180.46, total: 1804.6, fullTank: false, odometer: 232600,
    metrics: baseMetrics, vehicleUnavailableAtFill: true,
  });
  ok('vehicle unavailable anomaly', unavailable.some((a) => a.code === 'VEHICLE_UNAVAILABLE'), unavailable);

  // ── Service fixtures ───────────────────────────────────────────────
  console.log('\nService fixtures:');
  const admin = await User.create({
    email: 'fleet-fuel-admin@vital-test.invalid',
    password: await bcrypt.hash('FleetFuel-Test-2026!', 10),
    firstName: 'Fleet', lastName: 'Admin', role: 'SUPER_ADMIN',
  });
  const finance = await User.create({
    email: 'fleet-fuel-finance@vital-test.invalid',
    password: await bcrypt.hash('FleetFuel-Test-2026!', 10),
    firstName: 'Fleet', lastName: 'Finance', role: 'FINANCE_OFFICER',
  });
  const guard = await User.create({
    email: 'fleet-fuel-guard@vital-test.invalid',
    password: await bcrypt.hash('FleetFuel-Test-2026!', 10),
    firstName: 'Fleet', lastName: 'Guard', role: 'GUARD',
  });
  const employee = await Employee.create({
    employeeCode: 'FF-001', firstName: 'Fuel', lastName: 'Driver',
    category: 'OFFICE_STAFF', status: 'ACTIVE',
  });
  const vehicle = await FleetService.createVehicle({
    plateNumber: 'AA-FUEL-1', make: 'Toyota', model: 'Hilux', vehicleType: VehicleType.PICKUP,
    tankCapacity: 50, baselineKmPerL: 12, currentOdometer: 232000,
  } as any, String(admin._id));
  const driver = await FleetService.createDriver({
    employeeId: String(employee._id), licenseNumber: 'LIC-FUEL-1', licenseType: 'B',
  } as any, String(admin._id));
  const assignment = await FleetService.createAssignment({
    vehicleId: String(vehicle._id), driverId: String(driver._id), purpose: 'Fuel test',
  } as any, String(admin._id));

  // ── Fuel service: create, compute, odometer, back-date, delete ─────
  console.log('\nFuel service calculations and recompute:');
  const log1 = await FleetFuelService.createFuelLog({
    vehicleId: String(vehicle._id), date: '2026-12-01', time: '09:00', fuelType: 'BENZINE',
    liters: 35, pricePerLiter: 180.46, odometer: 232201, fullTank: true,
    paymentMethod: 'CASH', receiptPhotoUrl: '/uploads/test-receipt.jpg', status: 'DRAFT',
  }, String(admin._id));
  ok('first full fill has no consumption yet', log1.kmPerL == null && log1.distanceSincePrevious == null, log1);
  ok('driver auto-filled from current assignment', String((log1 as any).driverId?._id || log1.driverId) === String(driver._id));

  const log2 = await FleetFuelService.createFuelLog({
    vehicleId: String(vehicle._id), date: '2026-12-05', time: '10:00', fuelType: 'BENZINE',
    liters: 36.61, pricePerLiter: 180.46, total: 6606, odometer: 232566, fullTank: true,
    paymentMethod: 'CASH', receiptPhotoUrl: '/uploads/test-receipt.jpg', status: 'SUBMITTED',
  }, String(admin._id));
  ok('row 1 distance = 365 km in service', log2.distanceSincePrevious === 365, log2.distanceSincePrevious);
  ok('row 1 km/L = 9.97 in service', log2.kmPerL === 9.97, log2.kmPerL);
  ok('row 1 L/100km = 10.03 in service', log2.lPer100km === 10.03, log2.lPer100km);
  ok('row 1 cost/km = 18.10 in service', log2.costPerKm === 18.1, log2.costPerKm);
  ok('vehicle odometer updated to 232566', (await Vehicle.findById(vehicle._id))!.currentOdometer === 232566);

  const partialLog = await FleetFuelService.createFuelLog({
    vehicleId: String(vehicle._id), date: '2026-12-07', time: '11:00', fuelType: 'BENZINE',
    liters: 10, pricePerLiter: 180.46, odometer: 232700, fullTank: false,
    paymentMethod: 'CASH', receiptPhotoUrl: '/uploads/test-receipt.jpg', status: 'DRAFT',
  }, String(admin._id));
  ok('partial fill has distance 134 km', partialLog.distanceSincePrevious === 134, partialLog.distanceSincePrevious);
  ok('partial fill has no consumption', partialLog.kmPerL == null, partialLog.kmPerL);

  const fullLog = await FleetFuelService.createFuelLog({
    vehicleId: String(vehicle._id), date: '2026-12-09', time: '12:00', fuelType: 'BENZINE',
    liters: 20, pricePerLiter: 180.46, odometer: 232900, fullTank: true,
    paymentMethod: 'CASH', receiptPhotoUrl: '/uploads/test-receipt.jpg', status: 'DRAFT',
  }, String(admin._id));
  ok('next full fill accumulates 30 L over 334 km', fullLog.consumptionDistance === 334 && fullLog.consumptionLiters === 30, fullLog);
  ok('next full fill = 11.13 km/L', fullLog.kmPerL === 11.13, fullLog.kmPerL);
  ok('next full fill = 8.98 L/100km', fullLog.lPer100km === 8.98, fullLog.lPer100km);

  // Back-date a partial fill between log1 and log2.
  const backDated = await FleetFuelService.createFuelLog({
    vehicleId: String(vehicle._id), date: '2026-12-03', time: '08:00', fuelType: 'BENZINE',
    liters: 10, pricePerLiter: 180.46, odometer: 232300, fullTank: false,
    paymentMethod: 'CASH', receiptPhotoUrl: '/uploads/test-receipt.jpg', status: 'DRAFT',
  }, String(admin._id));
  const log2AfterBackdate = await FleetFuelService.getFuelLog(String(log2._id));
  ok('back-dated fill is accepted between neighbours', !!backDated._id);
  ok('back-dated fill makes next fill distance 266 km', log2AfterBackdate.distanceSincePrevious === 266, log2AfterBackdate.distanceSincePrevious);
  ok('back-dated fill keeps full-to-full distance at 365 km', log2AfterBackdate.consumptionDistance === 365, log2AfterBackdate.consumptionDistance);
  ok('back-dated fill recalculates next full fill liters to 46.61 L', log2AfterBackdate.consumptionLiters === 46.61, log2AfterBackdate.consumptionLiters);
  ok('back-dated fill recalculates km/L to 7.83', log2AfterBackdate.kmPerL === 7.83, log2AfterBackdate.kmPerL);

  await FleetFuelService.deleteFuelLog(String(backDated._id), String(admin._id));
  const log2AfterDelete = await FleetFuelService.getFuelLog(String(log2._id));
  ok('deleting back-dated fill restores row 1 km/L to 9.97', log2AfterDelete.kmPerL === 9.97, log2AfterDelete.kmPerL);
  ok('soft-deleted fill is excluded from list', !(await FleetFuelService.listFuelLogs({ vehicleId: String(vehicle._id) })).data.some((l: any) => String(l._id) === String(backDated._id)));

  // ── Validation rules ───────────────────────────────────────────────
  console.log('\nValidation rules:');
  await expectError('rejects odometer rollback', () => FleetFuelService.createFuelLog({
    vehicleId: String(vehicle._id), date: '2026-12-10', fuelType: 'BENZINE', liters: 5,
    pricePerLiter: 180.46, odometer: 232800, fullTank: true, paymentMethod: 'CASH',
    receiptPhotoUrl: '/uploads/test-receipt.jpg',
  }, String(admin._id)), 400);
  await expectError('rejects liters above tank capacity', () => FleetFuelService.createFuelLog({
    vehicleId: String(vehicle._id), date: '2026-12-10', fuelType: 'BENZINE', liters: 51,
    pricePerLiter: 180.46, odometer: 232950, fullTank: true, paymentMethod: 'CASH',
    receiptPhotoUrl: '/uploads/test-receipt.jpg',
  }, String(admin._id)), 400);
  await expectError('rejects receipt missing above threshold on submit', () => FleetFuelService.createFuelLog({
    vehicleId: String(vehicle._id), date: '2026-12-10', fuelType: 'BENZINE', liters: 10,
    pricePerLiter: 180.46, odometer: 232950, fullTank: true, paymentMethod: 'CASH', status: 'SUBMITTED',
  }, String(admin._id)), 400);
  await expectError('rejects unknown fuel type', () => FleetFuelService.createFuelLog({
    vehicleId: String(vehicle._id), date: '2026-12-10', fuelType: 'WATER', liters: 5,
    pricePerLiter: 180.46, odometer: 232950, fullTank: true, paymentMethod: 'CASH',
    receiptPhotoUrl: '/uploads/test-receipt.jpg',
  }, String(admin._id)), 400);
  await expectError('rejects unknown payment method', () => FleetFuelService.createFuelLog({
    vehicleId: String(vehicle._id), date: '2026-12-10', fuelType: 'BENZINE', liters: 5,
    pricePerLiter: 180.46, odometer: 232950, fullTank: true, paymentMethod: 'BARTER',
    receiptPhotoUrl: '/uploads/test-receipt.jpg',
  }, String(admin._id)), 400);

  // Inactive vehicle and vehicle without assignment.
  const vehicle2 = await FleetService.createVehicle({
    plateNumber: 'AA-FUEL-2', make: 'Isuzu', model: 'D-Max', vehicleType: VehicleType.PICKUP,
    tankCapacity: 50, baselineKmPerL: 10,
  } as any, String(admin._id));
  await expectError('rejects vehicle with no current assignment', () => FleetFuelService.createFuelLog({
    vehicleId: String(vehicle2._id), date: '2026-12-10', fuelType: 'BENZINE', liters: 5,
    pricePerLiter: 180.46, odometer: 1000, fullTank: true, paymentMethod: 'CASH',
    receiptPhotoUrl: '/uploads/test-receipt.jpg',
  }, String(admin._id)), 409);
  await FleetService.setVehicleStatus(String(vehicle2._id), VehicleStatus.IN_MAINTENANCE, String(admin._id));
  await expectError('rejects inactive/maintenance vehicle', () => FleetFuelService.createFuelLog({
    vehicleId: String(vehicle2._id), date: '2026-12-10', fuelType: 'BENZINE', liters: 5,
    pricePerLiter: 180.46, odometer: 1000, fullTank: true, paymentMethod: 'CASH',
    receiptPhotoUrl: '/uploads/test-receipt.jpg',
  }, String(admin._id)), 409);

  // Driver override permission.
  const employee2 = await Employee.create({
    employeeCode: 'FF-002', firstName: 'Other', lastName: 'Driver',
    category: 'OFFICE_STAFF', status: 'ACTIVE',
  });
  const driver2 = await FleetService.createDriver({
    employeeId: String(employee2._id), licenseNumber: 'LIC-FUEL-2', licenseType: 'B',
  } as any, String(admin._id));
  await expectError('driver override without permission is rejected', () => FleetFuelService.createFuelLog({
    vehicleId: String(vehicle._id), date: '2026-12-10', fuelType: 'BENZINE', liters: 5,
    pricePerLiter: 180.46, odometer: 232950, fullTank: true, paymentMethod: 'CASH',
    receiptPhotoUrl: '/uploads/test-receipt.jpg', driverId: String(driver2._id),
  }, String(admin._id), undefined, { allowDriverOverride: false }), 403);
  const overridden = await FleetFuelService.createFuelLog({
    vehicleId: String(vehicle._id), date: '2026-12-10', fuelType: 'BENZINE', liters: 5,
    pricePerLiter: 180.46, odometer: 232950, fullTank: true, paymentMethod: 'CASH',
    receiptPhotoUrl: '/uploads/test-receipt.jpg', driverId: String(driver2._id),
  }, String(admin._id), undefined, { allowDriverOverride: true });
  ok('driver override with permission is saved', String((overridden as any).driverId?._id || overridden.driverId) === String(driver2._id));

  // ── Anomalies: duplicate receipt, frequent fill, total mismatch ────
  console.log('\nAnomalies in service:');
  const anomalyLog = await FleetFuelService.createFuelLog({
    vehicleId: String(vehicle._id), date: '2026-12-10', time: '10:00', fuelType: 'BENZINE',
    liters: 10, pricePerLiter: 180.46, total: 1000, odometer: 233100, fullTank: true,
    paymentMethod: 'CASH', receiptNumber: 'DUP-001', receiptPhotoUrl: '/uploads/test-receipt.jpg',
  }, String(admin._id));
  ok('total mismatch anomaly is flagged', anomalyLog.anomalies.some((a) => a.code === 'TOTAL_MISMATCH'), anomalyLog.anomalies);
  ok('frequent fill anomaly is flagged for same-day second fill', anomalyLog.anomalies.some((a) => a.code === 'FREQUENT_FILL'), anomalyLog.anomalies);
  const anomalyLog2 = await FleetFuelService.createFuelLog({
    vehicleId: String(vehicle._id), date: '2026-12-11', time: '09:00', fuelType: 'BENZINE',
    liters: 10, pricePerLiter: 180.46, odometer: 233300, fullTank: true,
    paymentMethod: 'CASH', receiptNumber: 'DUP-001', receiptPhotoUrl: '/uploads/test-receipt.jpg',
  }, String(admin._id));
  ok('duplicate receipt anomaly is flagged', anomalyLog2.anomalies.some((a) => a.code === 'DUPLICATE_RECEIPT'), anomalyLog2.anomalies);

  // Review anomaly with note.
  await expectError('anomaly review requires a note', () => FleetFuelService.reviewAnomaly(
    String(anomalyLog._id), 'TOTAL_MISMATCH', { action: 'CONFIRMED', note: '' }, String(admin._id)
  ), 400);
  const reviewed = await FleetFuelService.reviewAnomaly(
    String(anomalyLog._id), 'TOTAL_MISMATCH', { action: 'CONFIRMED', note: 'Paper receipt rounded by staff.' }, String(admin._id)
  );
  const reviewedAnomaly = reviewed.anomalies.find((a) => a.code === 'TOTAL_MISMATCH')!;
  ok('anomaly review sets CONFIRMED and note', reviewedAnomaly.status === AnomalyStatus.CONFIRMED && reviewedAnomaly.note === 'Paper receipt rounded by staff.', reviewedAnomaly);
  const anomalyList = await FleetFuelService.listAnomalies({ status: 'OPEN' });
  ok('anomalies list returns open anomalies', anomalyList.data.length > 0 && anomalyList.data.every((a: any) => a.anomaly.status === 'OPEN'), anomalyList.total);

  // ── Status workflow ────────────────────────────────────────────────
  console.log('\nStatus workflow:');
  const draft = await FleetFuelService.createFuelLog({
    vehicleId: String(vehicle._id), date: '2026-12-12', time: '09:00', fuelType: 'BENZINE',
    liters: 5, pricePerLiter: 180.46, odometer: 233500, fullTank: true,
    paymentMethod: 'CASH', receiptPhotoUrl: '/uploads/test-receipt.jpg', status: 'DRAFT',
  }, String(admin._id));
  const submitted = await FleetFuelService.submitFuelLog(String(draft._id), String(admin._id));
  ok('draft submits to SUBMITTED', submitted.status === FuelLogStatus.SUBMITTED, submitted.status);
  const approved = await FleetFuelService.approveFuelLog(String(draft._id), String(admin._id));
  ok('submitted approves to APPROVED', approved.status === FuelLogStatus.APPROVED && !!approved.approvedBy, approved.status);
  await expectError('approved entry cannot be edited', () => FleetFuelService.updateFuelLog(String(draft._id), { liters: 6 }, String(admin._id)), 409);
  await expectError('approved entry cannot be deleted', () => FleetFuelService.deleteFuelLog(String(draft._id), String(admin._id)), 409);

  const rejectDraft = await FleetFuelService.createFuelLog({
    vehicleId: String(vehicle._id), date: '2026-12-13', time: '09:00', fuelType: 'BENZINE',
    liters: 5, pricePerLiter: 180.46, odometer: 233700, fullTank: true,
    paymentMethod: 'CASH', receiptPhotoUrl: '/uploads/test-receipt.jpg', status: 'SUBMITTED',
  }, String(admin._id));
  await expectError('reject requires a reason', () => FleetFuelService.rejectFuelLog(String(rejectDraft._id), '', String(admin._id)), 400);
  const rejected = await FleetFuelService.rejectFuelLog(String(rejectDraft._id), 'Receipt is unreadable.', String(admin._id));
  ok('submitted rejects to REJECTED with reason', rejected.status === FuelLogStatus.REJECTED && rejected.rejectionReason === 'Receipt is unreadable.', rejected.status);
  const editedRejected = await FleetFuelService.updateFuelLog(String(rejectDraft._id), { remark: 'Receipt re-uploaded.' }, String(admin._id));
  ok('editing a rejected entry returns it to DRAFT', editedRejected.status === FuelLogStatus.DRAFT, editedRejected.status);

  // ── Settings and price master ──────────────────────────────────────
  console.log('\nSettings and price master:');
  const settings = await FleetSettingsService.getSettings();
  ok('default fuel types are BENZINE and DIESEL', settings.fuelTypes.join(',') === 'BENZINE,DIESEL', settings.fuelTypes);
  ok('default payment methods include CASH, COUPON, CARD, CREDIT', ['CASH', 'COUPON', 'CARD', 'CREDIT'].every((p) => settings.paymentMethods.includes(p)), settings.paymentMethods);
  const updatedSettings = await FleetSettingsService.updateSettings({
    totalToleranceAmount: 2, baselineWorsePercent: 25, workingHoursStart: '07:00', workingHoursEnd: '21:00',
  }, String(admin._id));
  ok('settings update persists thresholds', updatedSettings.totalToleranceAmount === 2 && updatedSettings.baselineWorsePercent === 25, updatedSettings);
  await expectError('settings reject invalid working hours', () => FleetSettingsService.updateSettings({ workingHoursStart: '25:00' }, String(admin._id)), 400);
  await expectError('settings reject equal working hours', () => FleetSettingsService.updateSettings({ workingHoursStart: '08:00', workingHoursEnd: '08:00' }, String(admin._id)), 400);

  const price = await FleetSettingsService.createPrice({
    fuelType: 'BENZINE', pricePerLiter: 180.46, effectiveFrom: '2026-12-01',
  }, String(admin._id));
  const resolved = await FleetSettingsService.resolvePrice('BENZINE', '2026-12-05');
  ok('price master resolves effective price', resolved?.pricePerLiter === 180.46, resolved);
  await expectError('duplicate price for same fuel type and date is rejected', () => FleetSettingsService.createPrice({
    fuelType: 'BENZINE', pricePerLiter: 181, effectiveFrom: '2026-12-01',
  }, String(admin._id)), 409);
  const updatedPrice = await FleetSettingsService.updatePrice(String(price._id), { pricePerLiter: 181.5 }, String(admin._id));
  ok('price master update persists', updatedPrice.pricePerLiter === 181.5, updatedPrice.pricePerLiter);
  await FleetSettingsService.deletePrice(String(price._id), String(admin._id));
  ok('price master delete removes price', (await FleetSettingsService.resolvePrice('BENZINE', '2026-12-05')) === null);

  // ── API tests: fuel + assignment flows and permissions ─────────────
  console.log('\nAPI fuel and assignment flows:');
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve, reject) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    listener.on('error', reject);
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;

  async function login(email: string): Promise<string> {
    const res = await fetch(`${origin}/api/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: 'FleetFuel-Test-2026!' }),
      signal: AbortSignal.timeout(15000),
    });
    const json = await res.json() as any;
    assert.equal(res.status, 200, `login ${email}: ${JSON.stringify(json)}`);
    return json.data.token;
  }
  async function api(token: string, method: string, route: string, body?: unknown, expected = 200) {
    const res = await fetch(`${origin}/api${route}`, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(15000),
    });
    const json = await res.json() as any;
    assert.equal(res.status, expected, `${method} ${route}: ${JSON.stringify(json)}`);
    return json.data;
  }

  const adminToken = await login(admin.email);
  const financeToken = await login(finance.email);
  const guardToken = await login(guard.email);

  // Assignment flow via API.
  const apiEmployee = await Employee.create({
    employeeCode: 'FF-API-1', firstName: 'Api', lastName: 'Driver',
    category: 'OFFICE_STAFF', status: 'ACTIVE',
  });
  const apiVehicle = await api(adminToken, 'POST', '/v2/fleet/vehicles', {
    plateNumber: 'AA-API-1', make: 'Toyota', model: 'Corolla', vehicleType: 'CAR',
    tankCapacity: 45, baselineKmPerL: 14, currentOdometer: 1000,
  }, 201);
  const apiDriver = await api(adminToken, 'POST', '/v2/fleet/drivers', {
    employeeId: String(apiEmployee._id), licenseNumber: 'LIC-API-1', licenseType: 'B',
  }, 201);
  const apiAssignment = await api(adminToken, 'POST', '/v2/fleet/assignments', {
    vehicleId: apiVehicle._id, driverId: apiDriver._id, purpose: 'API test',
  }, 201);
  ok('API assignment creates current assignment', apiAssignment.isCurrent === true, apiAssignment);
  const ended = await api(adminToken, 'POST', `/v2/fleet/assignments/${apiAssignment._id}/end`, {});
  ok('API assignment end closes assignment', ended.isCurrent === false, ended);
  const driversAfter = await api(adminToken, 'GET', '/v2/fleet/drivers');
  const apiDriverAfter = driversAfter.find((d: any) => String(d._id) === String(apiDriver._id));
  ok('API assignment end frees driver', apiDriverAfter?.isAvailable === true, apiDriverAfter);

  // Re-assign for fuel API tests.
  await api(adminToken, 'POST', '/v2/fleet/assignments', {
    vehicleId: apiVehicle._id, driverId: apiDriver._id, purpose: 'Fuel API test',
  }, 201);

  // Receipt upload via API.
  const form = new FormData();
  form.append('receipt', new Blob([Buffer.from('89504e470d0a1a0a', 'hex')], { type: 'image/png' }), 'receipt.png');
  const uploadRes = await fetch(`${origin}/api/v2/fleet/fuel/upload-receipt`, {
    method: 'POST', headers: { Authorization: `Bearer ${adminToken}` }, body: form,
    signal: AbortSignal.timeout(15000),
  });
  const uploadJson = await uploadRes.json() as any;
  assert.equal(uploadRes.status, 201, JSON.stringify(uploadJson));
  ok('API receipt upload returns a file URL', typeof uploadJson.data?.url === 'string' && uploadJson.data.url.startsWith('/uploads/fleet/receipts/'), uploadJson.data);

  const apiFuel = await api(adminToken, 'POST', '/v2/fleet/fuel/logs', {
    vehicleId: apiVehicle._id, date: '2026-12-05', time: '10:00', fuelType: 'BENZINE',
    liters: 30, pricePerLiter: 180.46, odometer: 1300, fullTank: true,
    paymentMethod: 'CASH', receiptPhotoUrl: uploadJson.data.url, status: 'SUBMITTED',
  }, 201);
  ok('API fuel create computes total 5413.80', apiFuel.total === 5413.8, apiFuel.total);
  ok('API fuel create updates vehicle odometer', (await Vehicle.findById(apiVehicle._id))!.currentOdometer === 1300);
  const apiList = await api(adminToken, 'GET', `/v2/fleet/fuel/logs?vehicleId=${apiVehicle._id}`);
  ok('API fuel list returns pagination and summary', apiList.data.length === 1 && apiList.pagination.total === 1 && apiList.summary.totalCost === 5413.8, apiList);

  // Permission checks.
  const financeCreate = await fetch(`${origin}/api/v2/fleet/fuel/logs`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${financeToken}` },
    body: JSON.stringify({ vehicleId: apiVehicle._id, date: '2026-12-06', fuelType: 'BENZINE', liters: 5, pricePerLiter: 180.46, odometer: 1350, fullTank: true, paymentMethod: 'CASH' }),
    signal: AbortSignal.timeout(15000),
  });
  ok('Finance cannot create fuel entries (403)', financeCreate.status === 403, financeCreate.status);
  const financeApprove = await api(financeToken, 'POST', `/v2/fleet/fuel/logs/${apiFuel._id}/approve`, {}, 200);
  ok('Finance can approve fuel entries', financeApprove.status === 'APPROVED', financeApprove.status);
  const guardList = await fetch(`${origin}/api/v2/fleet/fuel/logs`, {
    headers: { Authorization: `Bearer ${guardToken}` }, signal: AbortSignal.timeout(15000),
  });
  ok('Guard cannot read fuel entries (403)', guardList.status === 403, guardList.status);

  // Cleanup API server and test database.
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();

  console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : failures + ' CHECK(S) FAILED'} — ${checks} checks run`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch(async (e) => {
  console.error('FLEET FUEL CHECKS FAILED:', e?.stack || e?.message || e);
  try { await mongoose.connection.dropDatabase(); } catch { /* ignore */ }
  try { await mongoose.disconnect(); } catch { /* ignore */ }
  process.exit(1);
});
