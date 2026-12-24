import { IContract } from '../../../models/Contract';
export declare class ContractService {
    static getByEmployeeId(employeeId: string): Promise<IContract | null>;
    /** Full salary-change history for one employee (newest first). */
    static getSalaryHistory(employeeId: string): Promise<(import("mongoose").Document<unknown, {}, import("../../../models/SalaryHistory").ISalaryHistory, {}, {}> & import("../../../models/SalaryHistory").ISalaryHistory & Required<{
        _id: import("mongoose").Types.ObjectId;
    }> & {
        __v: number;
    })[]>;
    static getAll(query: {
        page?: number;
        limit?: number;
        status?: string;
        search?: string;
        contractType?: string;
        category?: string;
        employeeStatus?: string;
        department?: string;
        position?: string;
        startFrom?: string;
        startTo?: string;
        endFrom?: string;
        endTo?: string;
        expiryWindow?: number;
        pensionEnrolled?: boolean;
        minSalary?: number;
        maxSalary?: number;
        incomplete?: boolean;
    }): Promise<{
        data: any;
        pagination: {
            page: number;
            limit: number;
            total: any;
            totalPages: number;
        };
    }>;
    static getOverview(query: {
        page?: number;
        limit?: number;
        status?: string;
        noContract?: boolean;
        contractType?: string;
        category?: string;
        employeeStatus?: string;
        department?: string;
        position?: string;
        search?: string;
        startFrom?: string;
        startTo?: string;
        endFrom?: string;
        endTo?: string;
        expiryWindow?: number;
        pensionEnrolled?: boolean;
        minSalary?: number;
        maxSalary?: number;
        incomplete?: boolean;
        sortBy?: string;
        sortOrder?: string;
    }): Promise<{
        data: any;
        summary: {
            total: any;
            active: any;
            expired: any;
            terminated: any;
            noContract: any;
        };
        pagination: {
            page: number;
            limit: number;
            total: any;
            totalPages: number;
        };
    }>;
    private static assertStaffTransportField;
    static create(data: Partial<IContract>, auditCtx?: {
        userId: string;
        ip?: string;
        ua?: string;
    }): Promise<IContract>;
    static update(id: string, data: Partial<IContract>, auditCtx?: {
        userId: string;
        ip?: string;
        ua?: string;
    }): Promise<IContract>;
    static delete(id: string, auditCtx?: {
        userId: string;
        ip?: string;
        ua?: string;
    }): Promise<void>;
}
//# sourceMappingURL=contract.service.d.ts.map