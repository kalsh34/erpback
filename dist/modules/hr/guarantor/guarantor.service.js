"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.GuarantorService = void 0;
const Guarantor_1 = require("../../../models/Guarantor");
const Employee_1 = require("../../../models/Employee");
const activation_1 = require("../employees/activation");
const ApiError_1 = require("../../../common/ApiError");
const AuditService_1 = require("../../../core/audit/AuditService");
const EventBus_1 = require("../../../core/events/EventBus");
const duplicate_service_1 = require("../employees/duplicate.service");
class GuarantorService {
    static async getByEmployeeId(employeeId) {
        return Guarantor_1.Guarantor.find({ employeeId }).sort({ createdAt: -1 });
    }
    static async getById(id) {
        const guarantor = await Guarantor_1.Guarantor.findById(id);
        if (!guarantor)
            throw ApiError_1.ApiError.notFound('Guarantor not found');
        return guarantor;
    }
    /** Aggregated guarantor counts per employee (one query for list pages). */
    static async getSummaryByEmployee() {
        return Guarantor_1.Guarantor.aggregate([
            {
                $group: {
                    _id: '$employeeId',
                    guarantorCount: { $sum: 1 },
                    verifiedCount: {
                        $sum: { $cond: [{ $eq: ['$verificationStatus', Guarantor_1.GuarantorVerificationStatus.VERIFIED] }, 1, 0] },
                    },
                    pendingCount: {
                        $sum: { $cond: [{ $eq: ['$verificationStatus', Guarantor_1.GuarantorVerificationStatus.PENDING] }, 1, 0] },
                    },
                    rejectedCount: {
                        $sum: { $cond: [{ $eq: ['$verificationStatus', Guarantor_1.GuarantorVerificationStatus.REJECTED] }, 1, 0] },
                    },
                },
            },
            {
                $project: {
                    _id: 0,
                    employeeId: { $toString: '$_id' },
                    guarantorCount: 1,
                    verifiedCount: 1,
                    pendingCount: 1,
                    rejectedCount: 1,
                    hasVerifiedGuarantor: { $gt: ['$verifiedCount', 0] },
                },
            },
        ]);
    }
    static async assertNoDuplicate(data, excludeGuarantorId, forceDuplicate) {
        if (forceDuplicate)
            return;
        const check = await duplicate_service_1.DuplicateService.checkGuarantor({
            fullName: data.fullName,
            phone: data.phone,
            excludeGuarantorId,
        });
        if (check.duplicates.length > 0) {
            const first = check.duplicates[0];
            throw ApiError_1.ApiError.conflict(`Possible duplicate guarantor of ${first.employee.fullName} (${first.employee.employeeCode}) on ${first.reasons.join(', ')}. Confirm this is a different guarantor to save anyway.`);
        }
    }
    static async create(data, auditCtx) {
        const employee = await Employee_1.Employee.findById(data.employeeId);
        if (!employee)
            throw ApiError_1.ApiError.notFound('Employee not found');
        const payload = { ...data };
        const forceDuplicate = payload.forceDuplicate === true;
        delete payload.forceDuplicate;
        await this.assertNoDuplicate(payload, undefined, forceDuplicate);
        const guarantor = await Guarantor_1.Guarantor.create(payload);
        if (auditCtx) {
            AuditService_1.AuditService.log({
                userId: auditCtx.userId,
                action: 'GUARANTOR_CREATE',
                entity: 'Guarantor',
                entityId: guarantor._id.toString(),
                newValues: data,
                ipAddress: auditCtx.ip,
                userAgent: auditCtx.userAgent,
            });
        }
        EventBus_1.eventBus.emit('hr.guarantor.created', { guarantorId: guarantor._id, employeeId: data.employeeId });
        return guarantor;
    }
    static async update(id, data, auditCtx) {
        const current = await Guarantor_1.Guarantor.findById(id);
        if (!current)
            throw ApiError_1.ApiError.notFound('Guarantor not found');
        const payload = { ...data };
        const forceDuplicate = payload.forceDuplicate === true;
        delete payload.forceDuplicate;
        await this.assertNoDuplicate({ fullName: payload.fullName ?? current.fullName, phone: payload.phone ?? current.phone }, id, forceDuplicate);
        const guarantor = await Guarantor_1.Guarantor.findByIdAndUpdate(id, payload, { new: true, runValidators: true });
        if (!guarantor)
            throw ApiError_1.ApiError.notFound('Guarantor not found');
        if (auditCtx) {
            AuditService_1.AuditService.log({
                userId: auditCtx.userId,
                action: 'GUARANTOR_UPDATE',
                entity: 'Guarantor',
                entityId: id,
                newValues: data,
                ipAddress: auditCtx.ip,
                userAgent: auditCtx.userAgent,
            });
        }
        return guarantor;
    }
    static async verify(id, verifiedById, auditCtx) {
        const guarantor = await Guarantor_1.Guarantor.findByIdAndUpdate(id, {
            verificationStatus: Guarantor_1.GuarantorVerificationStatus.VERIFIED,
            verifiedById,
            verifiedAt: new Date(),
            rejectionReason: undefined,
        }, { new: true });
        if (!guarantor)
            throw ApiError_1.ApiError.notFound('Guarantor not found');
        if (auditCtx) {
            AuditService_1.AuditService.log({
                userId: auditCtx.userId,
                action: 'GUARANTOR_VERIFY',
                entity: 'Guarantor',
                entityId: id,
                ipAddress: auditCtx.ip,
                userAgent: auditCtx.userAgent,
            });
        }
        await (0, activation_1.activateEmployeeIfEligible)(guarantor.employeeId.toString());
        EventBus_1.eventBus.emit('hr.guarantor.verified', { guarantorId: guarantor._id, employeeId: guarantor.employeeId });
        return guarantor;
    }
    static async reject(id, rejectionReason, auditCtx) {
        const guarantor = await Guarantor_1.Guarantor.findByIdAndUpdate(id, {
            verificationStatus: Guarantor_1.GuarantorVerificationStatus.REJECTED,
            rejectionReason,
            verifiedById: auditCtx?.userId,
            verifiedAt: new Date(),
        }, { new: true });
        if (!guarantor)
            throw ApiError_1.ApiError.notFound('Guarantor not found');
        if (auditCtx) {
            AuditService_1.AuditService.log({
                userId: auditCtx.userId,
                action: 'GUARANTOR_REJECT',
                entity: 'Guarantor',
                entityId: id,
                reason: rejectionReason,
                ipAddress: auditCtx.ip,
                userAgent: auditCtx.userAgent,
            });
        }
        return guarantor;
    }
    static async delete(id, auditCtx) {
        const guarantor = await Guarantor_1.Guarantor.findById(id);
        if (!guarantor)
            throw ApiError_1.ApiError.notFound('Guarantor not found');
        await Guarantor_1.Guarantor.findByIdAndDelete(id);
        if (auditCtx) {
            AuditService_1.AuditService.log({
                userId: auditCtx.userId,
                action: 'GUARANTOR_DELETE',
                entity: 'Guarantor',
                entityId: id,
                ipAddress: auditCtx.ip,
                userAgent: auditCtx.userAgent,
            });
        }
    }
}
exports.GuarantorService = GuarantorService;
//# sourceMappingURL=guarantor.service.js.map