import { Types } from 'mongoose';
import { IFleetSettings } from './fleet.models';
interface AuditCtx {
    ip?: string;
    ua?: string;
}
export declare class FleetFuelService {
    static listFuelLogs(filters?: {
        vehicleId?: string;
        driverId?: string;
        status?: string;
        fuelType?: string;
        from?: string;
        to?: string;
        q?: string;
        page?: string | number;
        limit?: string | number;
    }): Promise<{
        data: any;
        pagination: {
            page: number;
            limit: number;
            total: number;
            totalPages: number;
        };
        summary: {
            totalLiters: number;
            totalCost: number;
            avgKmPerL: number | null;
            count: any;
        };
    }>;
    static getFuelLog(id: string): Promise<any>;
    private static resolveVehicleAndAssignment;
    private static resolveDriver;
    private static assertPayload;
    private static assertOdometerChain;
    static createFuelLog(body: any, userId: string, auditCtx?: AuditCtx, opts?: {
        allowDriverOverride?: boolean;
    }): Promise<any>;
    static updateFuelLog(id: string, body: any, userId: string, auditCtx?: AuditCtx, opts?: {
        allowDriverOverride?: boolean;
    }): Promise<any>;
    static deleteFuelLog(id: string, userId: string, auditCtx?: AuditCtx): Promise<{
        deleted: boolean;
    }>;
    static submitFuelLog(id: string, userId: string, auditCtx?: AuditCtx): Promise<any>;
    static approveFuelLog(id: string, userId: string, auditCtx?: AuditCtx): Promise<any>;
    static rejectFuelLog(id: string, reason: string, userId: string, auditCtx?: AuditCtx): Promise<any>;
    static listAnomalies(filters?: {
        status?: string;
        severity?: string;
        vehicleId?: string;
        from?: string;
        to?: string;
    }): Promise<{
        data: any[];
        total: number;
    }>;
    static reviewAnomaly(fuelLogId: string, code: string, body: {
        action?: string;
        note?: string;
    }, userId: string, auditCtx?: AuditCtx): Promise<any>;
    /**
     * Recompute distance, consumption, cost/km, anomalies and the vehicle
     * odometer for every non-deleted fuel entry of one vehicle.
     * Must run inside withVehicleLock().
     */
    static recomputeVehicleChain(vehicleId: Types.ObjectId, settings?: IFleetSettings): Promise<{
        updated: number;
        odometer: number;
    }>;
}
export {};
//# sourceMappingURL=fleet.fuel.service.d.ts.map