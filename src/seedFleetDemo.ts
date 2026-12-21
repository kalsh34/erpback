/**
 * DEV-ONLY Fleet demo seed.
 *
 * Never run in production. Requires --confirm-dev and refuses when
 * NODE_ENV=production. Idempotent: existing demo records are reused.
 *
 * Usage (local development only):
 *   npx ts-node --transpile-only src/seedFleetDemo.ts --confirm-dev
 */
import fs from 'fs';
import path from 'path';
import mongoose from 'mongoose';
import { config } from './config/env';
import { User } from './models/User';
import { Employee } from './models/Employee';
import { EmployeeCategory, EmployeeStatus } from './types';
import { Vehicle, Driver, VehicleAssignment, FuelLog, VehicleType } from './modules/fleet/fleet.models';
import { FleetService } from './modules/fleet/fleet.service';
import { FleetFuelService } from './modules/fleet/fleet.fuel.service';
import { FleetSettingsService } from './modules/fleet/fleet.settings.service';

async function main() {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to seed Fleet demo data in production.');
  }
  if (!process.argv.includes('--confirm-dev')) {
    console.log('Dev-only seed. Re-run with --confirm-dev to add demo Fleet data.');
    process.exit(1);
  }

  await mongoose.connect(config.mongoUri);
  console.log(`[seed] Connected to ${mongoose.connection.host}/${mongoose.connection.name}`);

  const admin = await User.findOne({ email: 'admin@vitalpayroll.com' }).select('_id email').lean();
  if (!admin) throw new Error('Default admin user admin@vitalpayroll.com was not found. Run the normal bootstrap first.');
  const userId = String(admin._id);

  await FleetSettingsService.getSettings();

  // Fuel price master.
  for (const price of [
    { fuelType: 'BENZINE', pricePerLiter: 180.46, effectiveFrom: '2026-12-01' },
    { fuelType: 'DIESEL', pricePerLiter: 175.0, effectiveFrom: '2026-12-01' },
  ]) {
    const existing = await FleetSettingsService.resolvePrice(price.fuelType, price.effectiveFrom);
    if (!existing) {
      await FleetSettingsService.createPrice(price, userId);
      console.log(`[seed] Added ${price.fuelType} price ${price.pricePerLiter}`);
    }
  }

  // Demo receipt file (1x1 PNG) so receipt links resolve.
  const receiptDir = path.join(process.cwd(), 'uploads', 'fleet', 'receipts');
  fs.mkdirSync(receiptDir, { recursive: true });
  const receiptFile = path.join(receiptDir, 'demo-receipt.png');
  if (!fs.existsSync(receiptFile)) {
    fs.writeFileSync(
      receiptFile,
      Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
    );
  }
  const receiptUrl = '/uploads/fleet/receipts/demo-receipt.png';

  // Demo employee + driver.
  let employee = await Employee.findOne({ employeeCode: 'DEMO-FLT-001' });
  if (!employee) {
    employee = await Employee.create({
      employeeCode: 'DEMO-FLT-001',
      firstName: 'Demo',
      lastName: 'Driver',
      category: EmployeeCategory.OFFICE_STAFF,
      status: EmployeeStatus.ACTIVE,
      phone: '0911000001',
    });
    console.log('[seed] Created demo employee DEMO-FLT-001');
  }

  let vehicle = await Vehicle.findOne({ plateNumber: 'AA-DEMO-01' });
  if (!vehicle) {
    vehicle = await FleetService.createVehicle({
      plateNumber: 'AA-DEMO-01',
      make: 'Toyota',
      model: 'Hilux',
      vehicleType: VehicleType.PICKUP,
      year: 2022,
      color: 'White',
      vin: 'DEMOVIN0000000001',
      tankCapacity: 80,
      baselineKmPerL: 12,
      currentOdometer: 232201,
      notes: 'Dev-only Fleet demo vehicle.',
    } as any, userId);
    console.log('[seed] Created demo vehicle AA-DEMO-01');
  }

  let driver = await Driver.findOne({ employeeId: employee._id });
  if (!driver) {
    driver = await FleetService.createDriver({
      employeeId: String(employee._id),
      licenseNumber: 'DEMO-LIC-001',
      licenseType: 'B',
      licenseExpiry: '2027-12-31',
    } as any, userId);
    console.log('[seed] Created demo driver DEMO-LIC-001');
  }

  const currentAssignment = await VehicleAssignment.findOne({ vehicleId: vehicle._id, isCurrent: true, effectiveTo: null });
  if (!currentAssignment) {
    await FleetService.createAssignment({
      vehicleId: String(vehicle._id),
      driverId: String(driver._id),
      purpose: 'Demo site supervision',
    } as any, userId);
    console.log('[seed] Created current demo assignment');
  }

  // Paper-row examples plus one anomaly example.
  const demoLogs = [
    {
      receiptNumber: 'DEMO-RCPT-001',
      date: '2026-12-01', time: '09:00', odometer: 232201, liters: 35, pricePerLiter: 180.46,
      total: undefined, fullTank: true, station: 'Total Bole', paymentMethod: 'CASH',
      remark: 'Opening full tank (demo).', status: 'APPROVED' as const,
    },
    {
      receiptNumber: 'DEMO-RCPT-002',
      date: '2026-12-05', time: '10:00', odometer: 232566, liters: 36.61, pricePerLiter: 180.46,
      total: 6606, fullTank: true, station: 'Total Bole', paymentMethod: 'CASH',
      remark: 'Paper row 1: 365 km, 9.97 km/L (demo).', status: 'APPROVED' as const,
    },
    {
      receiptNumber: 'DEMO-RCPT-003',
      date: '2026-12-09', time: '11:00', odometer: 232897, liters: 33.25, pricePerLiter: 180.46,
      total: 6000, fullTank: true, station: 'NOC Meskel', paymentMethod: 'COUPON',
      remark: 'Paper row 2: paper total 6000.00, system auto total 6000.30 (demo).', status: 'SUBMITTED' as const,
    },
    {
      receiptNumber: 'DEMO-RCPT-002',
      date: '2026-12-12', time: '23:30', odometer: 233100, liters: 10, pricePerLiter: 180.46,
      total: 1000, fullTank: false, station: 'Total Bole', paymentMethod: 'CASH',
      remark: 'Demo anomaly: duplicate receipt, total mismatch, outside working hours.', status: 'DRAFT' as const,
    },
  ];

  for (const item of demoLogs) {
    const existing = await FuelLog.findOne({ receiptNumber: item.receiptNumber, odometer: item.odometer, isDeleted: { $ne: true } });
    if (existing) continue;
    const created = await FleetFuelService.createFuelLog({
      vehicleId: String(vehicle._id),
      date: item.date,
      time: item.time,
      fuelType: 'BENZINE',
      liters: item.liters,
      pricePerLiter: item.pricePerLiter,
      ...(item.total !== undefined ? { total: item.total } : {}),
      odometer: item.odometer,
      fullTank: item.fullTank,
      station: item.station,
      receiptNumber: item.receiptNumber,
      paymentMethod: item.paymentMethod,
      receiptPhotoUrl: receiptUrl,
      receiptPhotoName: 'demo-receipt.png',
      remark: item.remark,
      status: item.status === 'APPROVED' ? 'SUBMITTED' : item.status,
    }, userId);
    if (item.status === 'APPROVED') {
      await FleetFuelService.approveFuelLog(String(created._id), userId);
    }
    console.log(`[seed] Added fuel entry ${item.receiptNumber} @ ${item.odometer} km`);
  }

  console.log('[seed] Fleet demo data ready.');
  await mongoose.disconnect();
}

main().catch(async (e) => {
  console.error('[seed] Failed:', e?.message || e);
  try { await mongoose.disconnect(); } catch { /* ignore */ }
  process.exit(1);
});
