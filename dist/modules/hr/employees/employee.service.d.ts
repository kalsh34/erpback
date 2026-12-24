import mongoose from 'mongoose';
import { IEmployee } from '../../../models/Employee';
import { EmployeeCategory, EmployeeStatus } from '../../../types';
export declare class EmployeeService {
    static getAll(query: {
        page?: number;
        limit?: number;
        category?: EmployeeCategory;
        status?: EmployeeStatus;
        search?: string;
        department?: string;
        position?: string;
        joinedFrom?: string;
        joinedTo?: string;
        contractStatus?: string;
        guarantorStatus?: string;
        companyId?: string;
        siteId?: string;
        sortBy?: string;
        sortOrder?: string;
    }): Promise<{
        data: any;
        pagination: {
            page: number;
            limit: number;
            total: number;
            totalPages: number;
        };
    }>;
    static getById(id: string): Promise<IEmployee>;
    /**
     * Full employee profile for the detail sidebar: employee + their active
     * contract (wage/allowance history), the contract salary history, guarantors
     * on file and any documents/uploads.
     */
    static getDetail(id: string): Promise<{
        employee: IEmployee;
        contract: (mongoose.Document<unknown, {}, import("../../../models/Contract").IContract, {}, {}> & import("../../../models/Contract").IContract & Required<{
            _id: mongoose.Types.ObjectId;
        }> & {
            __v: number;
        }) | null;
        contractHistory: (mongoose.FlattenMaps<import("../../../models/SalaryHistory").ISalaryHistory> & Required<{
            _id: mongoose.Types.ObjectId;
        }> & {
            __v: number;
        })[];
        guarantors: (mongoose.Document<unknown, {}, import("../../../models/Guarantor").IGuarantor, {}, {}> & import("../../../models/Guarantor").IGuarantor & Required<{
            _id: mongoose.Types.ObjectId;
        }> & {
            __v: number;
        })[];
        documents: {
            title: string;
            url: string;
            fileName: string;
            uploadedAt: Date;
        }[];
        files: (mongoose.FlattenMaps<import("../../../core/files/FileAttachment").IFileAttachment> & Required<{
            _id: mongoose.Types.ObjectId;
        }> & {
            __v: number;
        })[];
    }>;
    private static assertNoDuplicate;
    static create(data: Partial<IEmployee>, auditCtx?: {
        userId: string;
        ip?: string;
        ua?: string;
    }): Promise<IEmployee>;
    static update(id: string, data: Partial<IEmployee>, auditCtx?: {
        userId: string;
        ip?: string;
        ua?: string;
    }): Promise<IEmployee>;
    static delete(id: string, auditCtx?: {
        userId: string;
        ip?: string;
        ua?: string;
    }): Promise<void>;
    static getGuards(query: {
        page?: number;
        limit?: number;
        search?: string;
    }): Promise<{
        data: any;
        pagination: {
            page: number;
            limit: number;
            total: number;
            totalPages: number;
        };
    }>;
    static getOfficeStaff(query: {
        page?: number;
        limit?: number;
        search?: string;
    }): Promise<{
        data: any;
        pagination: {
            page: number;
            limit: number;
            total: number;
            totalPages: number;
        };
    }>;
    static changeStatus(id: string, data: {
        status: EmployeeStatus;
        reason: string;
    }, auditCtx?: {
        userId: string;
        ip?: string;
        ua?: string;
    }): Promise<IEmployee>;
    private static statusAtMonthEnd;
    static getAnalytics(months?: number): Promise<{
        total: number;
        byStatus: Record<string, number>;
        byCategory: Record<string, {
            total: number;
            active: number;
            inactive: number;
        }>;
        activeTotal: number;
        inactiveTotal: number;
        trend: {
            year: number;
            month: number;
            monthName: string;
            active: number;
            inactive: number;
            onLeave: number;
            newHires: number;
            deactivated: number;
        }[];
        generatedAt: string;
    }>;
}
//# sourceMappingURL=employee.service.d.ts.map