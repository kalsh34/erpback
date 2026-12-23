import { Employee, IEmployee } from '../../../models/Employee';
import { ApiError } from '../../../common/ApiError';
import { EmployeeCategory, EmployeeStatus } from '../../../types';
import { AuditService } from '../../../core/audit/AuditService';
import { eventBus } from '../../../core/events/EventBus';
import { getActivationRequirements, describeMissingRequirements } from './activation';
import { Contract } from '../../../models/Contract';
import { SalaryHistory } from '../../../models/SalaryHistory';
import { Guarantor } from '../../../models/Guarantor';
import { FileAttachment } from '../../../core/files/FileAttachment';
import { DuplicateService, normalizePhone } from './duplicate.service';

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export class EmployeeService {
  static async getAll(query: { page?: number; limit?: number; category?: EmployeeCategory; status?: EmployeeStatus; search?: string }) {
    const { page = 1, limit = 20, category, status, search } = query;
    const skip = (page - 1) * limit;

    const filter: any = {};
    if (category) filter.category = category;
    if (status) filter.status = status;
    if (search && search.trim()) {
      const term = search.trim();
      const rx = new RegExp(escapeRegex(term), 'i');
      const phoneDigits = normalizePhone(term);
      const or: any[] = [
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
    const [agg] = await Employee.aggregate<any>([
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
    const total: number = agg?.total?.[0]?.count ?? 0;

    return { data: employees, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } };
  }

  static async getById(id: string): Promise<IEmployee> {
    const employee = await Employee.findById(id);
    if (!employee) throw ApiError.notFound('Employee not found');
    return employee;
  }

  /**
   * Full employee profile for the detail sidebar: employee + their active
   * contract (wage/allowance history), the contract salary history, guarantors
   * on file and any documents/uploads.
   */
  static async getDetail(id: string) {
    const employee = await this.getById(id);
    const [activeContract, contractHistory, guarantors, files] = await Promise.all([
      Contract.findOne({ employeeId: id, status: 'ACTIVE' }).sort({ contractStartDate: -1, createdAt: -1 }),
      SalaryHistory.find({ employeeId: id }).sort({ effectiveFrom: -1 }).lean(),
      Guarantor.find({ employeeId: id }).sort({ createdAt: -1 }),
      FileAttachment.find({ entityType: 'employee', entityId: id }).sort({ createdAt: -1 }).lean(),
    ]);
    // Prefer the ACTIVE contract; fall back to the newest contract only when no
    // ACTIVE contract exists.
    const contract = activeContract || await Contract.findOne({ employeeId: id }).sort({ contractStartDate: -1, createdAt: -1 });
    return { employee, contract, contractHistory, guarantors, documents: employee.documents || [], files };
  }

  private static async assertNoDuplicate(data: any, excludeId?: string, forceDuplicate?: boolean) {
    if (forceDuplicate) return;
    const check = await DuplicateService.checkEmployee({ ...data, excludeId });
    if (check.duplicates.length > 0) {
      const first = check.duplicates[0];
      const reasons = first.reasons.join(', ');
      throw ApiError.conflict(
        `Possible duplicate of ${first.employee.fullName} (${first.employee.employeeCode}) on ${reasons}. Confirm this is a different person to save anyway.`
      );
    }
  }

  static async create(data: Partial<IEmployee>, auditCtx?: { userId: string; ip?: string; ua?: string }): Promise<IEmployee> {
    if (!data || typeof data !== 'object') throw ApiError.badRequest('A request body is required');
    if (!data.employeeCode || !String(data.employeeCode).trim()) throw ApiError.badRequest('employeeCode is required');
    const payload = { ...data } as any;
    const forceDuplicate = payload.forceDuplicate === true;
    delete payload.forceDuplicate;
    const existing = await Employee.findOne({ employeeCode: payload.employeeCode });
    if (existing) throw ApiError.conflict('Employee code already exists');
    await this.assertNoDuplicate(payload, undefined, forceDuplicate);

    // A freshly added employee has neither a contract nor a guarantor yet, so it
    // must not start life as ACTIVE. It is promoted automatically once both are
    // in place (see activateEmployeeIfEligible).
    const status = payload.status && payload.status !== EmployeeStatus.ACTIVE
      ? payload.status
      : EmployeeStatus.INACTIVE;

    const employee = await Employee.create({ ...payload, status });

    if (auditCtx) {
      AuditService.log({
        userId: auditCtx.userId,
        action: 'EMPLOYEE_CREATE',
        entity: 'Employee',
        entityId: (employee._id as any).toString(),
        newValues: data as Record<string, unknown>,
        ipAddress: auditCtx.ip,
        userAgent: auditCtx.ua,
      });
    }
    eventBus.emit('hr.employee.created', { employeeId: employee._id, employeeCode: employee.employeeCode });

    return employee;
  }

  static async update(id: string, data: Partial<IEmployee>, auditCtx?: { userId: string; ip?: string; ua?: string }): Promise<IEmployee> {
    const old = await Employee.findById(id);
    if (!old) throw ApiError.notFound('Employee not found');
    const oldValues = old.toObject();

    const payload: any = { ...data };
    const forceDuplicate = payload.forceDuplicate === true;
    delete payload.forceDuplicate;
    if (payload.status !== undefined && payload.status !== old.status) {
      throw ApiError.badRequest(
        'Employee status cannot be changed here. Use the status change action (contract + verified guarantor are required for ACTIVE).'
      );
    }
    delete payload.status;
    await this.assertNoDuplicate(payload, id, forceDuplicate);

    const employee = await Employee.findByIdAndUpdate(id, payload, { new: true, runValidators: true });
    if (!employee) throw ApiError.notFound('Employee not found');

    if (auditCtx) {
      AuditService.log({
        userId: auditCtx.userId,
        action: 'EMPLOYEE_UPDATE',
        entity: 'Employee',
        entityId: id,
        oldValues: { firstName: oldValues.firstName, lastName: oldValues.lastName, email: oldValues.email, status: oldValues.status },
        newValues: data as Record<string, unknown>,
        ipAddress: auditCtx.ip,
        userAgent: auditCtx.ua,
      });
    }
    eventBus.emit('hr.employee.updated', { employeeId: id });

    return employee;
  }

  static async delete(id: string, auditCtx?: { userId: string; ip?: string; ua?: string }): Promise<void> {
    const employee = await Employee.findById(id);
    if (!employee) throw ApiError.notFound('Employee not found');
    const snapshot = employee.toObject();

    await Employee.findByIdAndDelete(id);

    if (auditCtx) {
      AuditService.log({
        userId: auditCtx.userId,
        action: 'EMPLOYEE_DELETE',
        entity: 'Employee',
        entityId: id,
        oldValues: { employeeCode: snapshot.employeeCode, firstName: snapshot.firstName, lastName: snapshot.lastName },
        ipAddress: auditCtx.ip,
        userAgent: auditCtx.ua,
      });
    }
    eventBus.emit('hr.employee.deleted', { employeeId: id, employeeCode: snapshot.employeeCode });
  }

  static async getGuards(query: { page?: number; limit?: number; search?: string }) {
    return this.getAll({ ...query, category: EmployeeCategory.GUARD });
  }

  static async getOfficeStaff(query: { page?: number; limit?: number; search?: string }) {
    return this.getAll({ ...query, category: EmployeeCategory.OFFICE_STAFF });
  }

  static async changeStatus(
    id: string,
    data: { status: EmployeeStatus; reason: string },
    auditCtx?: { userId: string; ip?: string; ua?: string }
  ): Promise<IEmployee> {
    const employee = await Employee.findById(id);
    if (!employee) throw ApiError.notFound('Employee not found');

    const to = data.status;
    if (!Object.values(EmployeeStatus).includes(to)) {
      throw ApiError.badRequest(`Invalid status. Allowed: ${Object.values(EmployeeStatus).join(', ')}`);
    }
    const reason = (data.reason || '').trim();
    if (!reason || reason.length < 3) {
      throw ApiError.badRequest('A reason (minimum 3 characters) is required to change employee status');
    }

    // Both the contract and the guarantor are pre-requisites for ACTIVE.
    if (to === EmployeeStatus.ACTIVE) {
      const requirements = await getActivationRequirements(id);
      if (!requirements.hasActiveContract || !requirements.hasVerifiedGuarantor) {
        throw ApiError.badRequest(
          `Employee cannot be activated yet: ${describeMissingRequirements(requirements)} is required first.`
        );
      }
    }

    if (employee.status === to) {
      throw ApiError.badRequest(`Employee is already ${to}`);
    }

    const from = employee.status;
    employee.status = to;
    employee.statusHistory = [
      ...(employee.statusHistory || []),
      {
        from,
        to,
        reason,
        changedBy: (auditCtx?.userId as any) || null,
        changedAt: new Date(),
      },
    ];

    // A termination is a fact to register, not just a status flip: stamp when
    // and why it happened (and clear the stamps if the employee comes back).
    if (to === EmployeeStatus.TERMINATED) {
      employee.terminationDate = new Date();
      employee.terminationReason = reason;
    } else if (from === EmployeeStatus.TERMINATED) {
      employee.terminationDate = undefined;
      employee.terminationReason = undefined;
    }
    await employee.save();

    if (auditCtx) {
      AuditService.log({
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
    eventBus.emit('hr.employee.statusChanged', { employeeId: id, from, to, reason });

    return employee;
  }

  private static statusAtMonthEnd(emp: any, monthEnd: Date): EmployeeStatus {
    const history = (emp.statusHistory || [])
      .filter((h: any) => h.changedAt && new Date(h.changedAt) <= monthEnd)
      .sort((a: any, b: any) => new Date(a.changedAt).getTime() - new Date(b.changedAt).getTime());
    if (history.length > 0) return history[history.length - 1].to as EmployeeStatus;
    return emp.status as EmployeeStatus;
  }

  static async getAnalytics(months = 6) {
    const count = Math.min(Math.max(parseInt(String(months)) || 6, 1), 24);
    const employees = await Employee.find({}).lean();

    const byStatus: Record<string, number> = {};
    for (const s of Object.values(EmployeeStatus)) byStatus[s] = 0;
    const byCategory: Record<string, { total: number; active: number; inactive: number }> = {
      [EmployeeCategory.GUARD]: { total: 0, active: 0, inactive: 0 },
      [EmployeeCategory.OFFICE_STAFF]: { total: 0, active: 0, inactive: 0 },
    };
    const isActive = (s: string) => s === EmployeeStatus.ACTIVE || s === EmployeeStatus.CONTRACTED;
    const isInactive = (s: string) => s === EmployeeStatus.INACTIVE || s === EmployeeStatus.TERMINATED;

    for (const emp of employees) {
      const st = (emp as any).status as string;
      if (byStatus[st] !== undefined) byStatus[st] += 1;
      const cat = byCategory[(emp as any).category];
      if (cat) {
        cat.total += 1;
        if (isActive(st)) cat.active += 1;
        if (isInactive(st)) cat.inactive += 1;
      }
    }

    const monthNames = ['January','February','March','April','May','June','July','August','September','October','November','December'];
    const now = new Date();
    const trend: { year: number; month: number; monthName: string; active: number; inactive: number; onLeave: number; newHires: number; deactivated: number }[] = [];

    for (let i = count - 1; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const y = d.getFullYear();
      const m = d.getMonth() + 1;
      const monthStart = new Date(y, m - 1, 1);
      const monthEnd = new Date(y, m, 0, 23, 59, 59, 999);

      let active = 0, inactive = 0, onLeave = 0, newHires = 0, deactivated = 0;
      for (const emp of employees) {
        const start = (emp as any).hireDate ? new Date((emp as any).hireDate) : (emp as any).createdAt ? new Date((emp as any).createdAt) : null;
        if (!start || start > monthEnd) continue;
        if (start >= monthStart && start <= monthEnd) newHires += 1;
        const st = this.statusAtMonthEnd(emp, monthEnd);
        if (isActive(st)) active += 1;
        else if (isInactive(st)) inactive += 1;
        else if (st === EmployeeStatus.ON_LEAVE) onLeave += 1;
        for (const h of ((emp as any).statusHistory || [])) {
          const when = h.changedAt ? new Date(h.changedAt) : null;
          if (when && when >= monthStart && when <= monthEnd && (h.to === EmployeeStatus.INACTIVE || h.to === EmployeeStatus.TERMINATED)) {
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
      activeTotal: (byStatus[EmployeeStatus.ACTIVE] || 0) + (byStatus[EmployeeStatus.CONTRACTED] || 0),
      inactiveTotal: (byStatus[EmployeeStatus.INACTIVE] || 0) + (byStatus[EmployeeStatus.TERMINATED] || 0),
      trend,
      generatedAt: new Date().toISOString(),
    };
  }
}
