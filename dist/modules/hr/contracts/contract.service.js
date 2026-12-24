"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ContractService = void 0;
const Contract_1 = require("../../../models/Contract");
const Employee_1 = require("../../../models/Employee");
const SalaryHistory_1 = require("../../../models/SalaryHistory");
const types_1 = require("../../../types");
const activation_1 = require("../employees/activation");
const ApiError_1 = require("../../../common/ApiError");
const AuditService_1 = require("../../../core/audit/AuditService");
const EventBus_1 = require("../../../core/events/EventBus");
const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** The pay-package fields recorded in SalaryHistory on every change. */
const PAY_FIELDS = [
    'wage',
    'responsibilityAllowance',
    'teleAllowance',
    'taxableTransport',
    'nonTaxableAllowance',
    'transportAllowance',
];
const pickPay = (c) => Object.fromEntries(PAY_FIELDS.map((f) => [f, Number(c?.[f] ?? 0)]));
/**
 * DEF-L1: `transportAllowance` is a GUARD-domain field (guard profile / Guard
 * Payroll context). The staff payroll formula (frozen spreadsheet rule) is fed
 * ONLY from `taxableTransport` and `nonTaxableAllowance` — a staff contract
 * that stores a positive transportAllowance silently never affects pay. The
 * field is therefore explicitly rejected for staff contracts with a clear
 * message instead of being silently discarded. Guards keep it.
 */
const STAFF_TRANSPORT_MESSAGE = 'transportAllowance applies to guard contracts only and is unchanged by Staff Payroll. ' +
    'For staff contracts use taxableTransport (taxable part) and nonTaxableAllowance (non-taxable part); ' +
    'set transportAllowance to 0 or omit it.';
class ContractService {
    static async getByEmployeeId(employeeId) {
        // Prefer the ACTIVE contract; fall back to the newest contract only when no
        // ACTIVE contract exists.
        const active = await Contract_1.Contract.findOne({ employeeId, status: 'ACTIVE' }).sort({ contractStartDate: -1, createdAt: -1 });
        if (active)
            return active;
        return Contract_1.Contract.findOne({ employeeId }).sort({ contractStartDate: -1, createdAt: -1 });
    }
    /** Full salary-change history for one employee (newest first). */
    static async getSalaryHistory(employeeId) {
        return SalaryHistory_1.SalaryHistory.find({ employeeId }).sort({ effectiveFrom: -1, createdAt: -1 }).populate('changedBy', 'firstName middleName lastName');
    }
    static async getAll(query) {
        const { page = 1, limit = 20, status, search } = query;
        if (!Number.isInteger(page) || page < 1 || !Number.isInteger(limit) || limit < 1 || limit > 100)
            throw ApiError_1.ApiError.badRequest('Page must be at least 1 and limit must be between 1 and 100.');
        if (search && search.length > 100)
            throw ApiError_1.ApiError.badRequest('Search must be 100 characters or fewer.');
        const dateValue = (value) => {
            if (!value)
                return undefined;
            if (!/^\d{4}-\d{2}-\d{2}$/.test(value))
                throw ApiError_1.ApiError.badRequest('Contract dates must use YYYY-MM-DD.');
            const d = new Date(`${value}T00:00:00.000Z`);
            if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value)
                throw ApiError_1.ApiError.badRequest('Select a valid contract date.');
            return d;
        };
        const startFrom = dateValue(query.startFrom), startTo = dateValue(query.startTo);
        const endFrom = dateValue(query.endFrom), endTo = dateValue(query.endTo);
        if (startFrom && startTo && startFrom > startTo)
            throw ApiError_1.ApiError.badRequest('Start date range is invalid.');
        if (endFrom && endTo && endFrom > endTo)
            throw ApiError_1.ApiError.badRequest('End date range is invalid.');
        if (status && !['ACTIVE', 'EXPIRED', 'TERMINATED'].includes(status))
            throw ApiError_1.ApiError.badRequest('Select a valid contract status.');
        if (query.expiryWindow !== undefined && (!Number.isInteger(query.expiryWindow) || query.expiryWindow < 1 || query.expiryWindow > 365))
            throw ApiError_1.ApiError.badRequest('Expiry window must be between 1 and 365 days.');
        if (query.minSalary !== undefined && (!Number.isFinite(query.minSalary) || query.minSalary < 0))
            throw ApiError_1.ApiError.badRequest('Minimum salary must be zero or more.');
        if (query.maxSalary !== undefined && (!Number.isFinite(query.maxSalary) || query.maxSalary < 0))
            throw ApiError_1.ApiError.badRequest('Maximum salary must be zero or more.');
        if (query.minSalary !== undefined && query.maxSalary !== undefined && query.minSalary > query.maxSalary)
            throw ApiError_1.ApiError.badRequest('Salary range is invalid.');
        const match = {};
        if (status)
            match.status = status;
        if (query.contractType)
            match.contractType = new RegExp(escapeRegex(query.contractType), 'i');
        if (startFrom || startTo)
            match.contractStartDate = { ...(startFrom ? { $gte: startFrom } : {}), ...(startTo ? { $lte: new Date(`${query.startTo}T23:59:59.999Z`) } : {}) };
        if (endFrom || endTo)
            match.contractEndDate = { ...(endFrom ? { $gte: endFrom } : {}), ...(endTo ? { $lte: new Date(`${query.endTo}T23:59:59.999Z`) } : {}) };
        if (query.pensionEnrolled !== undefined)
            match.pensionEnrolled = query.pensionEnrolled;
        if (query.minSalary !== undefined || query.maxSalary !== undefined)
            match.wage = { ...(query.minSalary !== undefined ? { $gte: query.minSalary } : {}), ...(query.maxSalary !== undefined ? { $lte: query.maxSalary } : {}) };
        if (query.incomplete)
            match.$or = [{ contractEndDate: { $exists: false } }, { department: { $in: ['', null] } }, { jobPosition: { $in: ['', null] } }, { wage: { $lte: 0 } }];
        if (query.expiryWindow !== undefined) {
            const now = new Date();
            match.contractEndDate = { $gte: now, $lte: new Date(now.getTime() + query.expiryWindow * 86400000) };
            match.status = 'ACTIVE';
        }
        const skip = (page - 1) * limit;
        const pipeline = [
            { $match: match },
            { $lookup: { from: 'employees', localField: 'employeeId', foreignField: '_id', as: 'employee' } },
            { $unwind: '$employee' },
        ];
        if (query.department)
            pipeline.push({ $match: { 'employee.department': { $regex: escapeRegex(query.department), $options: 'i' } } });
        if (query.position)
            pipeline.push({ $match: { $or: [{ jobPosition: { $regex: escapeRegex(query.position), $options: 'i' } }, { 'employee.position': { $regex: escapeRegex(query.position), $options: 'i' } }] } });
        if (query.category)
            pipeline.push({ $match: { 'employee.category': query.category } });
        if (query.employeeStatus)
            pipeline.push({ $match: { 'employee.status': query.employeeStatus } });
        if (search) {
            const safe = escapeRegex(search);
            pipeline.push({ $match: { $or: [
                        { contractType: { $regex: safe, $options: 'i' } }, { 'employee.firstName': { $regex: safe, $options: 'i' } },
                        { 'employee.middleName': { $regex: safe, $options: 'i' } }, { 'employee.lastName': { $regex: safe, $options: 'i' } },
                        { 'employee.employeeCode': { $regex: safe, $options: 'i' } }, { 'employee.phone': { $regex: safe, $options: 'i' } },
                    ] } });
        }
        pipeline.push({ $facet: { data: [{ $sort: { contractStartDate: -1, createdAt: -1 } }, { $skip: skip }, { $limit: limit }, { $project: { 'employee.salary': 0, 'employee.transportAllowance': 0, 'employee.bankName': 0, 'employee.bankBranch': 0, 'employee.accountNumber': 0, 'employee.documents': 0 } }], total: [{ $count: 'count' }] } });
        const [result] = await Contract_1.Contract.aggregate(pipeline);
        const contracts = result?.data || [];
        const total = result?.total?.[0]?.count || 0;
        return { data: contracts.map((c) => ({ ...c, employeeId: c.employee })), pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } };
    }
    static async getOverview(query) {
        const { page = 1, limit = 20, search } = query;
        if (!Number.isInteger(page) || page < 1 || !Number.isInteger(limit) || limit < 1 || limit > 1000)
            throw ApiError_1.ApiError.badRequest('Page must be at least 1 and limit must be between 1 and 1000.');
        if (search && search.length > 100)
            throw ApiError_1.ApiError.badRequest('Search must be 100 characters or fewer.');
        const dateValue = (value) => {
            if (!value)
                return undefined;
            if (!/^\d{4}-\d{2}-\d{2}$/.test(value))
                throw ApiError_1.ApiError.badRequest('Contract dates must use YYYY-MM-DD.');
            const d = new Date(`${value}T00:00:00.000Z`);
            if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value)
                throw ApiError_1.ApiError.badRequest('Select a valid contract date.');
            return d;
        };
        const startFrom = dateValue(query.startFrom), startTo = dateValue(query.startTo);
        const endFrom = dateValue(query.endFrom), endTo = dateValue(query.endTo);
        if (startFrom && startTo && startFrom > startTo)
            throw ApiError_1.ApiError.badRequest('Start date range is invalid.');
        if (endFrom && endTo && endFrom > endTo)
            throw ApiError_1.ApiError.badRequest('End date range is invalid.');
        if (query.status && !['ACTIVE', 'EXPIRED', 'TERMINATED'].includes(query.status))
            throw ApiError_1.ApiError.badRequest('Select a valid contract status.');
        if (query.employeeStatus && !Object.values(types_1.EmployeeStatus).includes(query.employeeStatus))
            throw ApiError_1.ApiError.badRequest('Select a valid employee status.');
        if (query.category && !Object.values(types_1.EmployeeCategory).includes(query.category))
            throw ApiError_1.ApiError.badRequest('Select a valid employee category.');
        if (query.expiryWindow !== undefined && (!Number.isInteger(query.expiryWindow) || query.expiryWindow < 1 || query.expiryWindow > 365))
            throw ApiError_1.ApiError.badRequest('Expiry window must be between 1 and 365 days.');
        if (query.minSalary !== undefined && (!Number.isFinite(query.minSalary) || query.minSalary < 0))
            throw ApiError_1.ApiError.badRequest('Minimum salary must be zero or more.');
        if (query.maxSalary !== undefined && (!Number.isFinite(query.maxSalary) || query.maxSalary < 0))
            throw ApiError_1.ApiError.badRequest('Maximum salary must be zero or more.');
        if (query.minSalary !== undefined && query.maxSalary !== undefined && query.minSalary > query.maxSalary)
            throw ApiError_1.ApiError.badRequest('Salary range is invalid.');
        const employeeMatch = {};
        if (query.department)
            employeeMatch.department = { $regex: escapeRegex(query.department), $options: 'i' };
        if (query.employeeStatus)
            employeeMatch.status = query.employeeStatus;
        if (query.category)
            employeeMatch.category = query.category;
        const now = new Date();
        const contractConditions = (v) => {
            const f = (name) => `$$${v}.${name}`;
            const conds = [];
            if (query.contractType)
                conds.push({ $regexMatch: { input: { $ifNull: [f('contractType'), ''] }, regex: escapeRegex(query.contractType), options: 'i' } });
            if (query.status)
                conds.push({ $eq: [f('status'), query.status] });
            if (startFrom)
                conds.push({ $gte: [f('contractStartDate'), startFrom] });
            if (startTo)
                conds.push({ $lte: [f('contractStartDate'), new Date(`${query.startTo}T23:59:59.999Z`)] });
            if (endFrom)
                conds.push({ $gte: [f('contractEndDate'), endFrom] });
            if (endTo)
                conds.push({ $lte: [f('contractEndDate'), new Date(`${query.endTo}T23:59:59.999Z`)] });
            if (query.pensionEnrolled !== undefined)
                conds.push({ $eq: [f('pensionEnrolled'), query.pensionEnrolled] });
            if (query.minSalary !== undefined)
                conds.push({ $gte: [f('wage'), query.minSalary] });
            if (query.maxSalary !== undefined)
                conds.push({ $lte: [f('wage'), query.maxSalary] });
            if (query.expiryWindow !== undefined) {
                conds.push({ $eq: [f('status'), 'ACTIVE'] });
                conds.push({ $gte: [f('contractEndDate'), now] });
                conds.push({ $lte: [f('contractEndDate'), new Date(now.getTime() + query.expiryWindow * 86400000)] });
            }
            if (query.incomplete) {
                conds.push({ $or: [
                        { $eq: [{ $ifNull: [f('contractEndDate'), null] }, null] },
                        { $eq: [{ $ifNull: [f('department'), ''] }, ''] },
                        { $eq: [{ $ifNull: [f('jobPosition'), ''] }, ''] },
                        { $lte: [{ $ifNull: [f('wage'), 0] }, 0] },
                    ] });
            }
            return conds;
        };
        const hasContractFilter = contractConditions('c').length > 0;
        const pipeline = [
            { $match: employeeMatch },
            { $lookup: {
                    from: 'contracts', let: { eid: '$_id' },
                    pipeline: [
                        { $match: { $expr: { $eq: ['$employeeId', '$$eid'] } } },
                        { $addFields: { __activeFirst: { $cond: [{ $eq: ['$status', 'ACTIVE'] }, 0, 1] } } },
                        { $sort: { __activeFirst: 1, contractStartDate: -1, createdAt: -1 } },
                        { $project: { __activeFirst: 0 } },
                    ], as: 'contracts',
                } },
            { $addFields: { matchingContracts: hasContractFilter ? { $filter: { input: '$contracts', as: 'c', cond: { $and: contractConditions('c') } } } : '$contracts' } },
            ...(query.noContract ? [{ $match: { contracts: { $size: 0 } } }] : hasContractFilter ? [{ $match: { 'matchingContracts.0': { $exists: true } } }] : []),
            { $addFields: { contract: { $arrayElemAt: ['$matchingContracts', 0] } } },
        ];
        if (search) {
            const safe = escapeRegex(search.trim());
            pipeline.push({ $match: { $or: [
                        { firstName: { $regex: safe, $options: 'i' } }, { middleName: { $regex: safe, $options: 'i' } }, { lastName: { $regex: safe, $options: 'i' } },
                        { employeeCode: { $regex: safe, $options: 'i' } }, { phone: { $regex: safe, $options: 'i' } },
                        { 'contracts.contractType': { $regex: safe, $options: 'i' } },
                    ] } });
        }
        if (query.position) {
            const rx = { $regex: escapeRegex(query.position), $options: 'i' };
            pipeline.push({ $match: { $or: [{ position: rx }, { 'contract.jobPosition': rx }] } });
        }
        pipeline.push({ $project: {
                _id: 0,
                employee: {
                    _id: '$_id', employeeCode: '$employeeCode', firstName: '$firstName', middleName: '$middleName', lastName: '$lastName',
                    category: '$category', status: '$status', department: '$department', position: '$position', phone: '$phone', email: '$email',
                    hireDate: '$hireDate', homeSiteId: '$homeSiteId', companyId: '$companyId',
                },
                contract: 1,
            } });
        const order = query.sortOrder === 'asc' ? 1 : -1;
        const sorts = {
            employeeCode: { 'employee.employeeCode': order },
            employeeName: { 'employee.firstName': order, 'employee.lastName': order },
            contractStartDate: { 'contract.contractStartDate': order },
            contractEndDate: { 'contract.contractEndDate': order },
            status: { 'contract.status': order },
        };
        const sort = sorts[query.sortBy || ''] || { 'employee.employeeCode': 1 };
        pipeline.push({ $facet: {
                data: [{ $sort: sort }, { $skip: (page - 1) * limit }, { $limit: limit }],
                total: [{ $count: 'count' }],
                summary: [{ $group: {
                            _id: null, total: { $sum: 1 },
                            active: { $sum: { $cond: [{ $eq: ['$contract.status', 'ACTIVE'] }, 1, 0] } },
                            expired: { $sum: { $cond: [{ $eq: ['$contract.status', 'EXPIRED'] }, 1, 0] } },
                            terminated: { $sum: { $cond: [{ $eq: ['$contract.status', 'TERMINATED'] }, 1, 0] } },
                            noContract: { $sum: { $cond: [{ $eq: [{ $ifNull: ['$contract', null] }, null] }, 1, 0] } },
                        } }],
            } });
        const [result] = await Employee_1.Employee.aggregate(pipeline);
        const total = result?.total?.[0]?.count || 0;
        const s = result?.summary?.[0] || { total: 0, active: 0, expired: 0, terminated: 0, noContract: 0 };
        return {
            data: result?.data || [],
            summary: { total: s.total || 0, active: s.active || 0, expired: s.expired || 0, terminated: s.terminated || 0, noContract: s.noContract || 0 },
            pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
        };
    }
    static async assertStaffTransportField(employeeId, incoming) {
        const value = Number(incoming?.transportAllowance ?? 0);
        if (!(Number.isFinite(value) && value > 0))
            return; // 0/absent — nothing to police
        const emp = await Employee_1.Employee.findOne({ _id: employeeId }).select('category').lean();
        if (emp && emp.category === types_1.EmployeeCategory.GUARD)
            return; // guard contracts own the field
        throw ApiError_1.ApiError.badRequest(STAFF_TRANSPORT_MESSAGE);
    }
    static async create(data, auditCtx) {
        const existing = await Contract_1.Contract.findOne({ employeeId: data.employeeId, status: 'ACTIVE' });
        if (existing)
            throw ApiError_1.ApiError.conflict('Employee already has an active contract');
        await ContractService.assertStaffTransportField(data.employeeId, data);
        const contract = await Contract_1.Contract.create(data);
        // Baseline salary history row — the starting package of this contract.
        await SalaryHistory_1.SalaryHistory.create({
            employeeId: data.employeeId,
            contractId: contract._id,
            effectiveFrom: data.contractStartDate || new Date(),
            previous: undefined,
            current: pickPay(contract),
            reason: 'Contract created',
            changedBy: auditCtx?.userId,
        });
        await Employee_1.Employee.findByIdAndUpdate(data.employeeId, { status: types_1.EmployeeStatus.CONTRACTED });
        // With the contract in place the employee may now qualify for ACTIVE (when a
        // verified guarantor is already on file).
        await (0, activation_1.activateEmployeeIfEligible)(String(data.employeeId));
        if (auditCtx) {
            AuditService_1.AuditService.log({
                userId: auditCtx.userId,
                action: 'CONTRACT_CREATE',
                entity: 'Contract',
                entityId: contract._id.toString(),
                newValues: data,
                ipAddress: auditCtx.ip,
                userAgent: auditCtx.ua,
            });
        }
        EventBus_1.eventBus.emit('hr.contract.created', { contractId: contract._id, employeeId: data.employeeId });
        return contract;
    }
    static async update(id, data, auditCtx) {
        const old = await Contract_1.Contract.findById(id);
        if (!old)
            throw ApiError_1.ApiError.notFound('Contract not found');
        await ContractService.assertStaffTransportField(old.employeeId, data);
        const oldValues = old.toObject();
        const contract = await Contract_1.Contract.findByIdAndUpdate(id, data, { new: true, runValidators: true });
        if (!contract)
            throw ApiError_1.ApiError.notFound('Contract not found');
        // Pay package changed? Record the OLD package in the salary history so
        // previous salaries are never lost when a contract is updated.
        const oldPay = pickPay(oldValues);
        const newPay = pickPay(contract);
        const payChanged = PAY_FIELDS.some((f) => oldPay[f] !== newPay[f]);
        if (payChanged) {
            await SalaryHistory_1.SalaryHistory.create({
                employeeId: old.employeeId,
                contractId: id,
                effectiveFrom: data.contractStartDate || old.contractStartDate || new Date(),
                previous: oldPay,
                current: newPay,
                reason: 'Contract updated',
                changedBy: auditCtx?.userId,
            });
            EventBus_1.eventBus.emit('hr.contract.salaryChanged', {
                contractId: id,
                employeeId: old.employeeId,
                previousWage: oldPay.wage,
                newWage: newPay.wage,
            });
        }
        if (data.status === 'ACTIVE' && old.status !== 'ACTIVE') {
            await (0, activation_1.activateEmployeeIfEligible)(String(old.employeeId));
        }
        if (data.status === 'TERMINATED' && old.status !== 'TERMINATED') {
            const hasOtherActive = await Contract_1.Contract.countDocuments({ employeeId: old.employeeId, status: 'ACTIVE', _id: { $ne: id } });
            // An employee without an active contract cannot be ACTIVE any more.
            if (hasOtherActive === 0) {
                await Employee_1.Employee.findByIdAndUpdate(old.employeeId, { status: types_1.EmployeeStatus.INACTIVE });
            }
        }
        if (auditCtx) {
            AuditService_1.AuditService.log({
                userId: auditCtx.userId,
                action: 'CONTRACT_UPDATE',
                entity: 'Contract',
                entityId: id,
                oldValues: { contractType: oldValues.contractType, wage: oldValues.wage, status: oldValues.status },
                newValues: data,
                ipAddress: auditCtx.ip,
                userAgent: auditCtx.ua,
            });
        }
        EventBus_1.eventBus.emit('hr.contract.updated', { contractId: id });
        return contract;
    }
    static async delete(id, auditCtx) {
        const contract = await Contract_1.Contract.findById(id);
        if (!contract)
            throw ApiError_1.ApiError.notFound('Contract not found');
        const snapshot = contract.toObject();
        await Contract_1.Contract.findByIdAndDelete(id);
        if (snapshot.status === 'ACTIVE') {
            const hasOtherActive = await Contract_1.Contract.countDocuments({ employeeId: snapshot.employeeId, status: 'ACTIVE' });
            // No contract left -> the employee cannot stay ACTIVE.
            if (hasOtherActive === 0) {
                await Employee_1.Employee.findByIdAndUpdate(snapshot.employeeId, { status: types_1.EmployeeStatus.INACTIVE });
            }
        }
        if (auditCtx) {
            AuditService_1.AuditService.log({
                userId: auditCtx.userId,
                action: 'CONTRACT_DELETE',
                entity: 'Contract',
                entityId: id,
                oldValues: { contractType: snapshot.contractType, employeeId: snapshot.employeeId },
                ipAddress: auditCtx.ip,
                userAgent: auditCtx.ua,
            });
        }
        EventBus_1.eventBus.emit('hr.contract.deleted', { contractId: id });
    }
}
exports.ContractService = ContractService;
//# sourceMappingURL=contract.service.js.map