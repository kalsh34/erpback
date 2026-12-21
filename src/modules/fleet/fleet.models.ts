import mongoose, { Schema, Document } from 'mongoose';

/**
 * FLEET PHASE 1 MODELS — vehicles, drivers (employee links), effective-dated
 * assignments, maintenance and vehicle documents. Trips, fuel, Finance and
 * GPS are deliberately out of scope for Phase 1.
 */

export enum VehicleType {
  CAR = 'CAR',
  PICKUP = 'PICKUP',
  MOTORCYCLE = 'MOTORCYCLE',
  TRUCK = 'TRUCK',
  VAN = 'VAN',
  OTHER = 'OTHER',
}

export enum VehicleStatus {
  ACTIVE = 'ACTIVE',
  INACTIVE = 'INACTIVE',
  IN_MAINTENANCE = 'IN_MAINTENANCE',
  DISPOSED = 'DISPOSED',
}

export enum MaintenanceType {
  ROUTINE_SERVICE = 'ROUTINE_SERVICE',
  REPAIR = 'REPAIR',
  INSPECTION = 'INSPECTION',
  TIRE_CHANGE = 'TIRE_CHANGE',
  OTHER = 'OTHER',
}

export enum MaintenanceStatus {
  SCHEDULED = 'SCHEDULED',
  IN_PROGRESS = 'IN_PROGRESS',
  COMPLETED = 'COMPLETED',
  CANCELLED = 'CANCELLED',
}

export enum FuelLogStatus {
  DRAFT = 'DRAFT',
  SUBMITTED = 'SUBMITTED',
  APPROVED = 'APPROVED',
  REJECTED = 'REJECTED',
}

export enum AnomalySeverity {
  LOW = 'LOW',
  MEDIUM = 'MEDIUM',
  HIGH = 'HIGH',
}

export enum AnomalyStatus {
  OPEN = 'OPEN',
  CONFIRMED = 'CONFIRMED',
  DISMISSED = 'DISMISSED',
}

export enum ConsumptionDisplay {
  BOTH = 'BOTH',
  KM_PER_L = 'KM_PER_L',
  L_PER_100KM = 'L_PER_100KM',
}

export interface IVehicle extends Document {
  plateNumber: string;
  make: string;
  /** Vehicle model name (string, not the mongoose `model` helper). */
  modelName: string;
  vehicleType: VehicleType;
  year?: number;
  color?: string;
  vin?: string;
  status: VehicleStatus;
  assignedSiteId?: mongoose.Types.ObjectId | null;
  currentOdometer?: number;
  /** Fuel tank capacity in liters. Used to reject impossible fill volumes. */
  tankCapacity?: number;
  /** Expected fuel economy baseline in km/L. Used for consumption anomaly flags. */
  baselineKmPerL?: number;
  /** When the current status was set. Used to date-check fuel anomalies. */
  statusChangedAt?: Date;
  /** Monotonic counter used to serialize fuel-chain recomputes per vehicle. */
  fuelChainVersion: number;
  notes?: string;
  createdBy: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const vehicleSchema = new Schema<IVehicle>(
  {
    plateNumber: { type: String, required: true, unique: true, trim: true, uppercase: true },
    make: { type: String, required: true, trim: true },
    modelName: { type: String, required: true, trim: true },
    vehicleType: { type: String, enum: Object.values(VehicleType), required: true },
    year: { type: Number, min: 1950, max: 2100 },
    color: { type: String, trim: true },
    vin: { type: String, trim: true, uppercase: true },
    status: { type: String, enum: Object.values(VehicleStatus), default: VehicleStatus.ACTIVE },
    assignedSiteId: { type: Schema.Types.ObjectId, ref: 'Site', default: null },
    currentOdometer: { type: Number, min: 0, default: 0 },
    tankCapacity: { type: Number, min: 0 },
    baselineKmPerL: { type: Number, min: 0 },
    statusChangedAt: { type: Date, default: Date.now },
    fuelChainVersion: { type: Number, default: 0 },
    notes: { type: String, trim: true },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true }
);

vehicleSchema.index({ status: 1 });
vehicleSchema.index({ assignedSiteId: 1 });

export interface IDriver extends Document {
  employeeId: mongoose.Types.ObjectId;
  licenseNumber: string;
  licenseType?: string;
  licenseExpiry?: Date;
  isAvailable: boolean;
  /** Free-form note, e.g. suspension. Availability flips automatically on vehicle assignment. */
  notes?: string;
  createdBy: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const driverSchema = new Schema<IDriver>(
  {
    employeeId: { type: Schema.Types.ObjectId, ref: 'Employee', required: true, unique: true },
    licenseNumber: { type: String, required: true, trim: true },
    licenseType: { type: String, trim: true },
    licenseExpiry: { type: Date },
    isAvailable: { type: Boolean, default: true },
    notes: { type: String, trim: true },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true }
);

driverSchema.index({ isAvailable: 1 });

export interface IVehicleAssignment extends Document {
  vehicleId: mongoose.Types.ObjectId;
  driverId: mongoose.Types.ObjectId;
  purpose?: string;
  effectiveFrom: Date;
  effectiveTo?: Date | null;
  assignedBy: mongoose.Types.ObjectId;
  isCurrent: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const vehicleAssignmentSchema = new Schema<IVehicleAssignment>(
  {
    vehicleId: { type: Schema.Types.ObjectId, ref: 'Vehicle', required: true },
    driverId: { type: Schema.Types.ObjectId, ref: 'Driver', required: true },
    purpose: { type: String, trim: true },
    effectiveFrom: { type: Date, required: true },
    effectiveTo: { type: Date, default: null },
    assignedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    isCurrent: { type: Boolean, default: true },
  },
  { timestamps: true }
);

vehicleAssignmentSchema.index({ vehicleId: 1, isCurrent: 1 });
vehicleAssignmentSchema.index({ driverId: 1, isCurrent: 1 });
// Overlap prevention: one current assignment per vehicle and per driver.
vehicleAssignmentSchema.index(
  { vehicleId: 1 },
  { unique: true, partialFilterExpression: { isCurrent: true, effectiveTo: null } }
);
vehicleAssignmentSchema.index(
  { driverId: 1 },
  { unique: true, partialFilterExpression: { isCurrent: true, effectiveTo: null } }
);

export interface IVehicleMaintenance extends Document {
  vehicleId: mongoose.Types.ObjectId;
  maintenanceType: MaintenanceType;
  status: MaintenanceStatus;
  scheduledDate?: Date;
  completedDate?: Date;
  odometerAtService?: number;
  description?: string;
  serviceCenter?: string;
  createdBy: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const vehicleMaintenanceSchema = new Schema<IVehicleMaintenance>(
  {
    vehicleId: { type: Schema.Types.ObjectId, ref: 'Vehicle', required: true },
    maintenanceType: { type: String, enum: Object.values(MaintenanceType), required: true },
    status: { type: String, enum: Object.values(MaintenanceStatus), default: MaintenanceStatus.SCHEDULED },
    scheduledDate: { type: Date },
    completedDate: { type: Date },
    odometerAtService: { type: Number, min: 0 },
    description: { type: String, trim: true },
    serviceCenter: { type: String, trim: true },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true }
);

vehicleMaintenanceSchema.index({ vehicleId: 1, status: 1 });
vehicleMaintenanceSchema.index({ scheduledDate: 1 });

export interface IVehicleDocument extends Document {
  vehicleId: mongoose.Types.ObjectId;
  documentType: string;
  fileName: string;
  fileUrl: string;
  issuedDate?: Date;
  expiryDate?: Date;
  uploadedBy: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const vehicleDocumentSchema = new Schema<IVehicleDocument>(
  {
    vehicleId: { type: Schema.Types.ObjectId, ref: 'Vehicle', required: true },
    documentType: { type: String, required: true, trim: true },
    fileName: { type: String, required: true, trim: true },
    fileUrl: { type: String, required: true, trim: true },
    issuedDate: { type: Date },
    expiryDate: { type: Date },
    uploadedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true }
);

vehicleDocumentSchema.index({ vehicleId: 1 });
vehicleDocumentSchema.index({ expiryDate: 1 });

// ── Fuel management ─────────────────────────────────────────────────

export interface IFuelAnomaly {
  code: string;
  severity: AnomalySeverity;
  message: string;
  details?: Record<string, unknown>;
  status: AnomalyStatus;
  note?: string;
  reviewedBy?: mongoose.Types.ObjectId;
  reviewedAt?: Date;
}

const fuelAnomalySchema = new Schema<IFuelAnomaly>(
  {
    code: { type: String, required: true, trim: true },
    severity: { type: String, enum: Object.values(AnomalySeverity), required: true },
    message: { type: String, required: true, trim: true },
    details: { type: Schema.Types.Mixed },
    status: { type: String, enum: Object.values(AnomalyStatus), default: AnomalyStatus.OPEN },
    note: { type: String, trim: true },
    reviewedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    reviewedAt: { type: Date },
  },
  { _id: false }
);

export interface IFuelLog extends Document {
  vehicleId: mongoose.Types.ObjectId;
  driverId?: mongoose.Types.ObjectId | null;
  /** Gregorian calendar date of the fill (stored at local midnight). */
  date: Date;
  /** Optional local time in HH:mm. Used for working-hours anomaly checks. */
  time?: string;
  fuelType: string;
  liters: number;
  pricePerLiter: number;
  total: number;
  odometer: number;
  fullTank: boolean;
  station?: string;
  receiptNumber?: string;
  paymentMethod: string;
  receiptPhotoUrl?: string;
  receiptPhotoName?: string;
  remark?: string;
  status: FuelLogStatus;
  rejectionReason?: string;
  approvedBy?: mongoose.Types.ObjectId;
  approvedAt?: Date;
  submittedBy?: mongoose.Types.ObjectId;
  submittedAt?: Date;
  // Computed fields — recalculated for the whole vehicle chain on every write.
  distanceSincePrevious?: number | null;
  consumptionDistance?: number | null;
  consumptionLiters?: number | null;
  kmPerL?: number | null;
  lPer100km?: number | null;
  costPerKm?: number | null;
  anomalies: IFuelAnomaly[];
  isDeleted: boolean;
  deletedAt?: Date;
  deletedBy?: mongoose.Types.ObjectId;
  createdBy: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const fuelLogSchema = new Schema<IFuelLog>(
  {
    vehicleId: { type: Schema.Types.ObjectId, ref: 'Vehicle', required: true },
    driverId: { type: Schema.Types.ObjectId, ref: 'Driver', default: null },
    date: { type: Date, required: true },
    time: { type: String, trim: true },
    fuelType: { type: String, required: true, trim: true, uppercase: true },
    liters: { type: Number, required: true, min: 0 },
    pricePerLiter: { type: Number, required: true, min: 0 },
    total: { type: Number, required: true, min: 0 },
    odometer: { type: Number, required: true, min: 0 },
    fullTank: { type: Boolean, default: true },
    station: { type: String, trim: true },
    receiptNumber: { type: String, trim: true },
    paymentMethod: { type: String, required: true, trim: true, uppercase: true },
    receiptPhotoUrl: { type: String, trim: true },
    receiptPhotoName: { type: String, trim: true },
    remark: { type: String, trim: true },
    status: { type: String, enum: Object.values(FuelLogStatus), default: FuelLogStatus.DRAFT },
    rejectionReason: { type: String, trim: true },
    approvedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    approvedAt: { type: Date },
    submittedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    submittedAt: { type: Date },
    distanceSincePrevious: { type: Number, default: null },
    consumptionDistance: { type: Number, default: null },
    consumptionLiters: { type: Number, default: null },
    kmPerL: { type: Number, default: null },
    lPer100km: { type: Number, default: null },
    costPerKm: { type: Number, default: null },
    anomalies: { type: [fuelAnomalySchema], default: [] },
    isDeleted: { type: Boolean, default: false },
    deletedAt: { type: Date },
    deletedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true }
);

fuelLogSchema.index({ vehicleId: 1, date: -1 });
fuelLogSchema.index({ vehicleId: 1, odometer: 1 });
fuelLogSchema.index({ driverId: 1, date: -1 });
fuelLogSchema.index({ status: 1 });
fuelLogSchema.index({ receiptNumber: 1 });
fuelLogSchema.index({ 'anomalies.status': 1 });
fuelLogSchema.index({ isDeleted: 1 });

export interface IFuelPrice extends Document {
  fuelType: string;
  pricePerLiter: number;
  effectiveFrom: Date;
  createdBy: mongoose.Types.ObjectId;
  updatedBy?: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const fuelPriceSchema = new Schema<IFuelPrice>(
  {
    fuelType: { type: String, required: true, trim: true, uppercase: true },
    pricePerLiter: { type: Number, required: true, min: 0 },
    effectiveFrom: { type: Date, required: true },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

fuelPriceSchema.index({ fuelType: 1, effectiveFrom: 1 }, { unique: true });

export interface IFleetSettings extends Document {
  key: string;
  consumptionDisplay: ConsumptionDisplay;
  fuelTypes: string[];
  paymentMethods: string[];
  totalToleranceAmount: number;
  totalTolerancePercent: number;
  receiptRequiredAbove: number;
  duplicateFillWindowHours: number;
  baselineWorsePercent: number;
  nearZeroDistanceKm: number;
  workingHoursStart: string;
  workingHoursEnd: string;
  updatedBy?: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const fleetSettingsSchema = new Schema<IFleetSettings>(
  {
    key: { type: String, default: 'default', unique: true },
    consumptionDisplay: { type: String, enum: Object.values(ConsumptionDisplay), default: ConsumptionDisplay.BOTH },
    fuelTypes: { type: [String], default: ['BENZINE', 'DIESEL'] },
    paymentMethods: { type: [String], default: ['CASH', 'COUPON', 'CARD', 'CREDIT'] },
    totalToleranceAmount: { type: Number, default: 1, min: 0 },
    totalTolerancePercent: { type: Number, default: 0.5, min: 0 },
    receiptRequiredAbove: { type: Number, default: 1000, min: 0 },
    duplicateFillWindowHours: { type: Number, default: 12, min: 0 },
    baselineWorsePercent: { type: Number, default: 20, min: 0 },
    nearZeroDistanceKm: { type: Number, default: 1, min: 0 },
    workingHoursStart: { type: String, default: '06:00', trim: true },
    workingHoursEnd: { type: String, default: '22:00', trim: true },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

export const Vehicle = mongoose.model<IVehicle>('Vehicle', vehicleSchema);
export const Driver = mongoose.model<IDriver>('Driver', driverSchema);
export const VehicleAssignment = mongoose.model<IVehicleAssignment>('VehicleAssignment', vehicleAssignmentSchema);
export const VehicleMaintenance = mongoose.model<IVehicleMaintenance>('VehicleMaintenance', vehicleMaintenanceSchema);
export const VehicleDocument = mongoose.model<IVehicleDocument>('VehicleDocument', vehicleDocumentSchema);
export const FuelLog = mongoose.model<IFuelLog>('FuelLog', fuelLogSchema);
export const FuelPrice = mongoose.model<IFuelPrice>('FuelPrice', fuelPriceSchema);
export const FleetSettings = mongoose.model<IFleetSettings>('FleetSettings', fleetSettingsSchema);
