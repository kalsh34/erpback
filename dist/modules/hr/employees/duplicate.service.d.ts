export type DuplicateReason = 'name' | 'phone' | 'accountNumber' | 'email' | 'guarantorPhone' | 'guarantorName';
export interface DuplicateEmployeeSummary {
    _id: string;
    employeeCode: string;
    fullName: string;
    phone?: string;
    email?: string;
    accountNumber?: string;
    bankName?: string;
    category: string;
    status: string;
}
export interface DuplicateGroup {
    key: string;
    reason: DuplicateReason;
    value: string;
    employees: DuplicateEmployeeSummary[];
}
export interface DuplicateMatch {
    employee: DuplicateEmployeeSummary;
    reasons: DuplicateReason[];
}
export interface EmployeeCandidate {
    firstName?: string;
    middleName?: string;
    lastName?: string;
    phone?: string;
    email?: string;
    accountNumber?: string;
    guarantorName?: string;
    guarantorPhone?: string;
    excludeId?: string;
}
export interface GuarantorCandidate {
    fullName?: string;
    phone?: string;
    excludeGuarantorId?: string;
}
export declare function normalizeText(value: any): string;
export declare function normalizeName(value: any): string;
/**
 * Name key independent of word order and spacing. Requires at least two words
 * so a single common name does not flag every person with that name.
 */
export declare function nameKey(value: any): string;
export declare function employeeNameKey(emp: {
    firstName?: string;
    middleName?: string;
    lastName?: string;
}): string;
/** Ethiopian mobile numbers keep their 9 digits after removing 0 / +251. */
export declare function normalizePhone(value: any): string;
export declare function normalizeAccount(value: any): string;
export declare function normalizeEmail(value: any): string;
export declare class DuplicateService {
    /** Check one employee form against all existing employees and guarantors. */
    static checkEmployee(candidate: EmployeeCandidate): Promise<{
        duplicates: DuplicateMatch[];
    }>;
    /** Check one guarantor form against all other guarantors on file. */
    static checkGuarantor(candidate: GuarantorCandidate): Promise<{
        duplicates: DuplicateMatch[];
    }>;
    /** Find all duplicate clusters across guards and staff. */
    static scan(options?: {
        reason?: string;
        category?: string;
        search?: string;
    }): Promise<{
        groups: DuplicateGroup[];
        totalGroups: number;
        flaggedEmployees: number;
        scannedEmployees: number;
    }>;
}
//# sourceMappingURL=duplicate.service.d.ts.map