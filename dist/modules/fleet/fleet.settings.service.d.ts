import { IFleetSettings, IFuelPrice } from './fleet.models';
interface AuditCtx {
    ip?: string;
    ua?: string;
}
export declare class FleetSettingsService {
    static getSettings(): Promise<IFleetSettings>;
    static updateSettings(body: any, userId: string, auditCtx?: AuditCtx): Promise<IFleetSettings>;
    static resetSettings(userId: string, auditCtx?: AuditCtx): Promise<IFleetSettings>;
    static listPrices(filters?: {
        fuelType?: string;
    }): Promise<IFuelPrice[]>;
    static resolvePrice(fuelType: string, date?: string): Promise<{
        fuelType: string;
        pricePerLiter: number;
        effectiveFrom: Date;
    } | null>;
    private static assertFuelTypeAllowed;
    static createPrice(body: any, userId: string, auditCtx?: AuditCtx): Promise<IFuelPrice>;
    static updatePrice(id: string, body: any, userId: string, auditCtx?: AuditCtx): Promise<IFuelPrice>;
    static deletePrice(id: string, userId: string, auditCtx?: AuditCtx): Promise<{
        deleted: true;
    }>;
}
export {};
//# sourceMappingURL=fleet.settings.service.d.ts.map