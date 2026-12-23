"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.EmployeeService = void 0;
const Employee_1 = require("../../../models/Employee");
const ApiError_1 = require("../../../common/ApiError");
const types_1 = require("../../../types");
const AuditService_1 = require("../../../core/audit/AuditService");
const EventBus_1 = require("../../../core/events/EventBus");
const activation_1 = require("./activation");
const Contract_1 = require("../../../models/Contract");
const SalaryHistory_1 = require("../../../models/SalaryHistory");
const Guarantor_1 = require("../../../models/Guarantor");
const FileAttachment_1 = require("../../../core/files/FileAttachment");
const duplicate_service_1 = require("./duplicate.service");
const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
class EmployeeService {
    static async getAll(query) {
        const { page = 1, limit = 20, category, status, search } = query;
        const skip = (page - 1) * limit;
        const filter = {};
        if (category)
            filter.category = category;
        if (status)
            filter.status = status;
        if (search && search.trim()) {
            const term = search.trim();
            const rx = new RegExp(escapeRegex(term), 'i');
            const phoneDigits = (0, duplicate_service_1.normalizePhone)(term);
            const or = [
                { firstName: rx },
                { middleName: rx },
                { lastName: rx },
                { employeeCode: rx },
                { email: rx },
            ];
            if (phoneDigits) {
                or.push({ $expr: { $regexMatch: { input: { $ifNull: ['$phone', ''] }, regex: phoneDigits } } });
            }
            filter.$or = or;
        }
        // Join day = the day entered on the employee's active CONTRACT
        // (contractStartDate); falls back to the employee hireDate only when no
        // active contract exists yet.
        // Guarantor counts and the active-contract flag are joined in one pass so
        // list pages do not call the API once per employee.
        const [agg] = await Employee_1.Employee.aggregate([
            { $match: filter },
            {
                $lookup: {
                    from: 'contracts',
                    let: { eid: '$_id' },
                    pipeline: [
                        { $match: { $expr: { $and: [{ $eq: ['$employeeId', '$$eid'] }, { $eq: ['$status', 'ACTIVE'] }] } } },
                        { $sort: { contractStartDate: -1 } },
                        { $limit: 1 },
                    ],
                    as: 'contract',
                },
            },
            {
                $lookup: {
                    from: 'guarantors',
                    let: { eid: '$_id' },
                    pipeline: [
                        { $match: { $expr: { $eq: ['$employeeId', '$$eid'] } } },
                        {
                            $group: {
                                _id: null,
                                count: { $sum: 1 },
                                verified: { $sum: { $cond: [{ $eq: ['$verificationStatus', 'VERIFIED'] }, 1, 0] } },
                            },
                        },
                    ],
                    as: 'guarantorAgg',
                },
            },
            {
                $addFields: {
                    joinDate: { $ifNull: [{ $arrayElemAt: ['$contract.contractStartDate', 0] }, '$hireDate'] },
                    guarantorCount: { $ifNull: [{ $arrayElemAt: ['$guarantorAgg.count', 0] }, 0] },
                    verifiedGuarantorCount: { $ifNull: [{ $arrayElemAt: ['$guarantorAgg.verified', 0] }, 0] },
                    hasVerifiedGuarantor: {
                        $gt: [{ $ifNull: [{ $arrayElemAt: ['$guarantorAgg.verified', 0] }, 0] }, 0],
                    },
                    hasActiveContract: { $gt: [{ $size: '$contract' }, 0] },
                },
            },
            { $project: { contract: 0, guarantorAgg: 0 } },
            {
                $facet: {
                    data: [{ $sort: { createdAt: -1 } }, { $skip: skip }, { $limit: limit }],
                    total: [{ $count: 'count' }],
                },
            },
        ]);
        const employees = agg?.data ?? [];
        const total = agg?.total?.[0]?.count ?? 0;
        return { data: employees, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } };
    }
    static async getById(id) {
        const employee = await Employee_1.Employee.findById(id);
        if (!employee)
            throw ApiError_1.ApiError.notFound('Employee not found');
        return employee;
    }
    /**
     * Full employee profile for the detail sidebar: employee + their active
     * contract (wage/allowance history), the contract salary history, guarantors
     * on file and any documents/uploads.
     */
    static async getDetail(id) {
        const employee = await this.getById(id);
        const [activeContract, contractHistory, guarantors, files] = await Promise.all([
            Contract_1.Contract.findOne({ employeeId: id, status: 'ACTIVE' }).sort({ contractStartDate: -1, createdAt: -1 }),
            SalaryHistory_1.SalaryHistory.find({ employeeId: id }).sort({ effectiveFrom: -1 }).lean(),
            Guarantor_1.Guarantor.find({ employeeId: id }).sort({ createdAt: -1 }),
            FileAttachment_1.FileAttachment.find({ entityType: 'employee', entityId: id }).sort({ createdAt: -1 }).lean(),
        ]);
        // Prefer the ACTIVE contract; fall back to the newest contract only when no
        // ACTIVE contract exists.
        const contract = activeContract || await Contract_1.Contract.findOne({ employeeId: id }).sort({ contractStartDate: -1, createdAt: -1 });
        return { employee, contract, contractHistory, guarantors, documents: employee.documents || [], files };
    }
    static async assertNoDuplicate(data, excludeId, forceDuplicate) {
        if (forceDuplicate)
            return;
        const check = await duplicate_service_1.DuplicateService.checkEmployee({ ...data, excludeId });
        if (check.duplicates.length > 0) {
            const first = check.duplicates[0];
            const reasons = first.reasons.join(', ');
            throw ApiError_1.ApiError.conflict(`Possible duplicate of ${first.employee.fullName} (${first.employee.employeeCode}) on ${reasons}. Confirm this is a different person to save anyway.`);
        }
    }
    static async create(data, auditCtx) {
        if (!data || typeof data !== 'object')
            throw ApiError_1.ApiError.badRequest('A request body is required');
        if (!data.employeeCode || !String(data.employeeCode).trim())
            throw ApiError_1.ApiError.badRequest('employeeCode is required');
        const payload = { ...data };
        const forceDuplicate = payload.forceDuplicate === true;
        delete payload.forceDuplicate;
        const existing = await Employee_1.Employee.findOne({ employeeCode: payload.employeeCode });
        if (existing)
            throw ApiError_1.ApiError.conflict('Employee code already exists');
        await this.assertNoDuplicate(payload, undefined, forceDuplicate);
        // A freshly added employee has neither a contract nor a guarantor yet, so it
        // must not start life as ACTIVE. It is promoted automatically once both are
        // in place (see activateEmployeeIfEligible).
        const status = payload.status && payload.status !== types_1.EmployeeStatus.ACTIVE
            ? payload.status
            : types_1.EmployeeStatus.INACTIVE;
        const employee = await Employee_1.Employee.create({ ...payload, status });
        if (auditCtx) {
            AuditService_1.AuditService.log({
                userId: auditCtx.userId,
                action: 'EMPLOYEE_CREATE',
                entity: 'Employee',
                entityId: employee._id.toString(),
                newValues: data,
                ipAddress: auditCtx.ip,
                userAgent: auditCtx.ua,
            });
        }
        EventBus_1.eventBus.emit('hr.employee.created', { employeeId: employee._id, employeeCode: employee.employeeCode });
        return employee;
    }
    static async update(id, data, auditCtx) {
        const old = await Employee_1.Employee.findById(id);
        if (!old)
            throw ApiError_1.ApiError.notFound('Employee not found');
        const oldValues = old.toObject();
        const payload = { ...data };
        const forceDuplicate = payload.forceDuplicate === true;
        delete payload.forceDuplicate;
        if (payload.status !== undefined && payload.status !== old.status) {
            throw ApiError_1.ApiError.badRequest('Employee status cannot be changed here. Use the status change action (contract + verified guarantor are required for ACTIVE).');
        }
        delete payload.status;
        await this.assertNoDuplicate(payload, id, forceDuplicate);
        const employee = await Employee_1.Employee.findByIdAndUpdate(id, payload, { new: true, runValidators: true });
        if (!employee)
            throw ApiError_1.ApiError.notFound('Employee not found');
        if (auditCtx) {
            AuditService_1.AuditService.log({
                userId: auditCtx.userId,
                action: 'EMPLOYEE_UPDATE',
                entity: 'Employee',
                entityId: id,
                oldValues: { firstName: oldValues.firstName, lastName: oldValues.lastName, email: oldValues.email, status: oldValues.status },
                newValues: data,
                ipAddress: auditCtx.ip,
                userAgent: auditCtx.ua,
            });
        }
        EventBus_1.eventBus.emit('hr.employee.updated', { employeeId: id });
        return employee;
    }
    static async delete(id, auditCtx) {
        const employee = await Employee_1.Employee.findById(id);
        if (!employee)
            throw ApiError_1.ApiError.notFound('Employee not found');
        const snapshot = employee.toObject();
        await Employee_1.Employee.findByIdAndDelete(id);
        if (auditCtx) {
            AuditService_1.AuditService.log({
                userId: auditCtx.userId,
                action: 'EMPLOYEE_DELETE',
                entity: 'Employee',
                entityId: id,
                oldValues: { employeeCode: snapshot.employeeCode, firstName: snapshot.firstName, lastName: snapshot.lastName },
                ipAddress: auditCtx.ip,
                userAgent: auditCtx.ua,
            });
        }
        EventBus_1.eventBus.emit('hr.employee.deleted', { employeeId: id, employeeCode: snapshot.employeeCode });
    }
    static async getGuards(query) {
        return this.getAll({ ...query, category: types_1.EmployeeCategory.GUARD });
    }
    static async getOfficeStaff(query) {
        return this.getAll({ ...query, category: types_1.EmployeeCategory.OFFICE_STAFF });
    }
    static async changeStatus(id, data, auditCtx) {
        const employee = await Employee_1.Employee.findById(id);
        if (!employee)
            throw ApiError_1.ApiError.notFound('Employee not found');
        const to = data.status;
        if (!Object.values(types_1.EmployeeStatus).includes(to)) {
            throw ApiError_1.ApiError.badRequest(`Invalid status. Allowed: ${Object.values(types_1.EmployeeStatus).join(', ')}`);
        }
        const reason = (data.reason || '').trim();
        if (!reason || reason.length < 3) {
            throw ApiError_1.ApiError.badRequest('A reason (minimum 3 characters) is required to change employee status');
        }
        // Both the contract and the guarantor are pre-requisites for ACTIVE.
        if (to === types_1.EmployeeStatus.ACTIVE) {
            const requirements = await (0, activation_1.getActivationRequirements)(id);
            if (!requirements.hasActiveContract || !requirements.hasVerifiedGuarantor) {
                throw ApiError_1.ApiError.badRequest(`Employee cannot be activated yet: ${(0, activation_1.describeMissingRequirements)(requirements)} is required first.`);
            }
        }
        if (employee.status === to) {
            throw ApiError_1.ApiError.badRequest(`Employee is already ${to}`);
        }
        const from = employee.status;
        employee.status = to;
        employee.statusHistory = [
            ...(employee.statusHistory || []),
            {
                from,
                to,
                reason,
                changedBy: auditCtx?.userId || null,
                changedAt: new Date(),
            },
        ];
        // A termination is a fact to register, not just a status flip: stamp when
        // and why it happened (and clear the stamps if the employee comes back).
        if (to === types_1.EmployeeStatus.TERMINATED) {
            employee.terminationDate = new Date();
            employee.terminationReason = reason;
        }
        else if (from === types_1.EmployeeStatus.TERMINATED) {
            employee.terminationDate = undefined;
            employee.terminationReason = undefined;
        }
        await employee.save();
        if (auditCtx) {
            AuditService_1.AuditService.log({
                userId: auditCtx.userId,
                action: 'EMPLOYEE_STATUS_CHANGE',
                entity: 'Employee',
                entityId: id,
                oldValues: { status: from },
                newValues: { status: to, reason },
                ipAddress: auditCtx.ip,
                userAgent: auditCtx.ua,
            });
        }
        EventBus_1.eventBus.emit('hr.employee.statusChanged', { employeeId: id, from, to, reason });
        return employee;
    }
    static statusAtMonthEnd(emp, monthEnd) {
        const history = (emp.statusHistory || [])
            .filter((h) => h.changedAt && new Date(h.changedAt) <= monthEnd)
            .sort((a, b) => new Date(a.changedAt).getTime() - new Date(b.changedAt).getTime());
        if (history.length > 0)
            return history[history.length - 1].to;
        return emp.status;
    }
    static async getAnalytics(months = 6) {
        const count = Math.min(Math.max(parseInt(String(months)) || 6, 1), 24);
        const employees = await Employee_1.Employee.find({}).lean();
        const byStatus = {};
        for (const s of Object.values(types_1.EmployeeStatus))
            byStatus[s] = 0;
        const byCategory = {
            [types_1.EmployeeCategory.GUARD]: { total: 0, active: 0, inactive: 0 },
            [types_1.EmployeeCategory.OFFICE_STAFF]: { total: 0, active: 0, inactive: 0 },
        };
        const isActive = (s) => s === types_1.EmployeeStatus.ACTIVE || s === types_1.EmployeeStatus.CONTRACTED;
        const isInactive = (s) => s === types_1.EmployeeStatus.INACTIVE || s === types_1.EmployeeStatus.TERMINATED;
        for (const emp of employees) {
            const st = emp.status;
            if (byStatus[st] !== undefined)
                byStatus[st] += 1;
            const cat = byCategory[emp.category];
            if (cat) {
                cat.total += 1;
                if (isActive(st))
                    cat.active += 1;
                if (isInactive(st))
                    cat.inactive += 1;
            }
        }
        const monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
        const now = new Date();
        const trend = [];
        for (let i = count - 1; i >= 0; i--) {
            const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
            const y = d.getFullYear();
            const m = d.getMonth() + 1;
            const monthStart = new Date(y, m - 1, 1);
            const monthEnd = new Date(y, m, 0, 23, 59, 59, 999);
            let active = 0, inactive = 0, onLeave = 0, newHires = 0, deactivated = 0;
            for (const emp of employees) {
                const start = emp.hireDate ? new Date(emp.hireDate) : emp.createdAt ? new Date(emp.createdAt) : null;
                if (!start || start > monthEnd)
                    continue;
                if (start >= monthStart && start <= monthEnd)
                    newHires += 1;
                const st = this.statusAtMonthEnd(emp, monthEnd);
                if (isActive(st))
                    active += 1;
                else if (isInactive(st))
                    inactive += 1;
                else if (st === types_1.EmployeeStatus.ON_LEAVE)
                    onLeave += 1;
                for (const h of (emp.statusHistory || [])) {
                    const when = h.changedAt ? new Date(h.changedAt) : null;
                    if (when && when >= monthStart && when <= monthEnd && (h.to === types_1.EmployeeStatus.INACTIVE || h.to === types_1.EmployeeStatus.TERMINATED)) {
                        deactivated += 1;
                    }
                }
            }
            trend.push({ year: y, month: m, monthName: monthNames[m - 1], active, inactive, onLeave, newHires, deactivated });
        }
        return {
            total: employees.length,
            byStatus,
            byCategory,
            activeTotal: (byStatus[types_1.EmployeeStatus.ACTIVE] || 0) + (byStatus[types_1.EmployeeStatus.CONTRACTED] || 0),
            inactiveTotal: (byStatus[types_1.EmployeeStatus.INACTIVE] || 0) + (byStatus[types_1.EmployeeStatus.TERMINATED] || 0),
            trend,
            generatedAt: new Date().toISOString(),
        };
    }
}
exports.EmployeeService = EmployeeService;
//# sourceMappingURL=employee.service.js.map