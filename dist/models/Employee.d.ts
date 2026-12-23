import mongoose, { Document } from 'mongoose';
import { EmployeeCategory, EmployeeStatus, Gender, EmploymentType } from '../types';
export interface IEmployee extends Document {
    employeeCode: string;
    firstName: string;
    middleName?: string;
    lastName: string;
    category: EmployeeCategory;
    status: EmployeeStatus;
    companyId?: mongoose.Types.ObjectId;
    partyId?: mongoose.Types.ObjectId;
    homeSiteId?: mongoose.Types.ObjectId;
    dateOfBirth?: Date;
    gender?: Gender;
    phone?: string;
    email?: string;
    address?: string;
    hireDate?: Date;
    department?: string;
    position?: string;
    documents?: {
        title: string;
        url: string;
        fileName: string;
        uploadedAt: Date;
    }[];
    bankName?: string;
    bankBranch?: string;
    accountNumber?: string;
    /** @deprecated Legacy fallback only. Pay comes from the ACTIVE contract. */
    salary?: number;
    /** @deprecated Legacy fallback only. Allowances come from the ACTIVE contract. */
    transportAllowance?: number;
    /** Educational level, e.g. "Grade 8", "Grade 12", "Diploma", "Degree". */
    education?: string;
    /** Whether the person brought/documents their fingerprint at registration. */
    fingerprint?: boolean;
    statusHistory?: {
        from: EmployeeStatus;
        to: EmployeeStatus;
        reason: string;
        changedBy?: mongoose.Types.ObjectId;
        changedAt: Date;
    }[];
    /** Stamped when the employee is set to TERMINATED (see EmployeeService.changeStatus). */
    terminationDate?: Date;
    terminationReason?: string;
    guardInfo?: {
        employmentType: EmploymentType;
        idCardNumber?: string;
    };
    createdAt: Date;
    updatedAt: Date;
}
export declare const Employee: mongoose.Model<IEmployee, {}, {}, {}, mongoose.Document<unknown, {}, IEmployee, {}, {}> & IEmployee & Required<{
    _id: mongoose.Types.ObjectId;
}> & {
    __v: number;
}, any>;
//# sourceMappingURL=Employee.d.ts.map