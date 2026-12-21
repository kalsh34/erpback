import mongoose, { Document } from 'mongoose';
/**
 * FLEET PHASE 1 MODELS — vehicles, drivers (employee links), effective-dated
 * assignments, maintenance and vehicle documents. Trips, fuel, Finance and
 * GPS are deliberately out of scope for Phase 1.
 */
export declare enum VehicleType {
    CAR = "CAR",
    PICKUP = "PICKUP",
    MOTORCYCLE = "MOTORCYCLE",
    TRUCK = "TRUCK",
    VAN = "VAN",
    OTHER = "OTHER"
}
export declare enum VehicleStatus {
    ACTIVE = "ACTIVE",
    INACTIVE = "INACTIVE",
    IN_MAINTENANCE = "IN_MAINTENANCE",
    DISPOSED = "DISPOSED"
}
export declare enum MaintenanceType {
    ROUTINE_SERVICE = "ROUTINE_SERVICE",
    REPAIR = "REPAIR",
    INSPECTION = "INSPECTION",
    TIRE_CHANGE = "TIRE_CHANGE",
    OTHER = "OTHER"
}
export declare enum MaintenanceStatus {
    SCHEDULED = "SCHEDULED",
    IN_PROGRESS = "IN_PROGRESS",
    COMPLETED = "COMPLETED",
    CANCELLED = "CANCELLED"
}
export declare enum FuelLogStatus {
    DRAFT = "DRAFT",
    SUBMITTED = "SUBMITTED",
    APPROVED = "APPROVED",
    REJECTED = "REJECTED"
}
export declare enum AnomalySeverity {
    LOW = "LOW",
    MEDIUM = "MEDIUM",
    HIGH = "HIGH"
}
export declare enum AnomalyStatus {
    OPEN = "OPEN",
    CONFIRMED = "CONFIRMED",
    DISMISSED = "DISMISSED"
}
export declare enum ConsumptionDisplay {
    BOTH = "BOTH",
    KM_PER_L = "KM_PER_L",
    L_PER_100KM = "L_PER_100KM"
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
export interface IFuelPrice extends Document {
    fuelType: string;
    pricePerLiter: number;
    effectiveFrom: Date;
    createdBy: mongoose.Types.ObjectId;
    updatedBy?: mongoose.Types.ObjectId;
    createdAt: Date;
    updatedAt: Date;
}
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
export declare const Vehicle: mongoose.Model<IVehicle, {}, {}, {}, mongoose.Document<unknown, {}, IVehicle, {}, {}> & IVehicle & Required<{
    _id: mongoose.Types.ObjectId;
}> & {
    __v: number;
}, any>;
export declare const Driver: mongoose.Model<IDriver, {}, {}, {}, mongoose.Document<unknown, {}, IDriver, {}, {}> & IDriver & Required<{
    _id: mongoose.Types.ObjectId;
}> & {
    __v: number;
}, any>;
export declare const VehicleAssignment: mongoose.Model<IVehicleAssignment, {}, {}, {}, mongoose.Document<unknown, {}, IVehicleAssignment, {}, {}> & IVehicleAssignment & Required<{
    _id: mongoose.Types.ObjectId;
}> & {
    __v: number;
}, any>;
export declare const VehicleMaintenance: mongoose.Model<IVehicleMaintenance, {}, {}, {}, mongoose.Document<unknown, {}, IVehicleMaintenance, {}, {}> & IVehicleMaintenance & Required<{
    _id: mongoose.Types.ObjectId;
}> & {
    __v: number;
}, any>;
export declare const VehicleDocument: mongoose.Model<IVehicleDocument, {}, {}, {}, mongoose.Document<unknown, {}, IVehicleDocument, {}, {}> & IVehicleDocument & Required<{
    _id: mongoose.Types.ObjectId;
}> & {
    __v: number;
}, any>;
export declare const FuelLog: mongoose.Model<IFuelLog, {}, {}, {}, mongoose.Document<unknown, {}, IFuelLog, {}, {}> & IFuelLog & Required<{
    _id: mongoose.Types.ObjectId;
}> & {
    __v: number;
}, any>;
export declare const FuelPrice: mongoose.Model<IFuelPrice, {}, {}, {}, mongoose.Document<unknown, {}, IFuelPrice, {}, {}> & IFuelPrice & Required<{
    _id: mongoose.Types.ObjectId;
}> & {
    __v: number;
}, any>;
export declare const FleetSettings: mongoose.Model<IFleetSettings, {}, {}, {}, mongoose.Document<unknown, {}, IFleetSettings, {}, {}> & IFleetSettings & Required<{
    _id: mongoose.Types.ObjectId;
}> & {
    __v: number;
}, any>;
//# sourceMappingURL=fleet.models.d.ts.map