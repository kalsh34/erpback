import { Request, Response, NextFunction } from 'express';
import { EmployeeService } from './employee.service';
import { DuplicateService } from './duplicate.service';
import { StaffImportService } from './staffImport.service';
import { staffTemplate } from './staffImportFile';
import { ApiError } from '../../../common/ApiError';
import { AuthUser } from '../../../middleware/auth';
import { can } from '../../../middleware/rbac';
import { PERMISSIONS as P } from '../../../types';
import { Employee } from '../../../models/Employee';
import { Contract } from '../../../models/Contract';

interface AuthenticatedRequest extends Request {
  user?: AuthUser;
}

const csvCell = (value: unknown) => {
  const text = String(value ?? '');
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return `"${safe.replace(/"/g, '""')}"`;
};

/** Each part of a staff list asks for the right that entering it by hand asks for. */
const importRights = (req: AuthenticatedRequest) => ({
  pay: can(req.user, P.CONTRACT_CREATE), bank: can(req.user, P.CONTRACT_READ),
  guarantor: can(req.user, P.GUARANTOR_MANAGE), lists: can(req.user, P.ORGANIZATION_MANAGE),
});
const importOptions = ({ body }: Request) => ({
  calendar: String(body.calendar ?? ''), startForEmpty: String(body.startForEmpty ?? ''),
  bankForEmpty: String(body.bankForEmpty ?? ''), transport: String(body.transport ?? ''),
});

export class EmployeeController {
  static async staffImportTemplate(_req: Request, res: Response, next: NextFunction) {
    try {
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', 'attachment; filename="staff-to-import.xlsx"');
      res.send(staffTemplate());
    } catch (error) { next(error); }
  }

  static async previewStaffImport(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      if (!req.file?.buffer?.length) throw ApiError.badRequest('Choose the file with the staff first.');
      res.json({ success: true, data: await StaffImportService.preview(req.file.buffer, importOptions(req), importRights(req)) });
    } catch (error) { next(error); }
  }

  static async saveStaffImport(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      if (!req.file?.buffer?.length) throw ApiError.badRequest('Choose the file with the staff first.');
      let rows: unknown;
      try { rows = JSON.parse(String(req.body.rows ?? '[]')); } catch { throw ApiError.badRequest('Tick at least one person to add.'); }
      const data = await StaffImportService.save(
        req.file.buffer,
        { options: importOptions(req), digest: String(req.body.digest ?? ''), rows: rows as number[], fileName: String(req.body.fileName ?? '') },
        importRights(req),
        { userId: req.user?.userId || '', ip: req.ip, ua: req.get('user-agent') }
      );
      res.status(201).json({ success: true, data });
    } catch (error) { next(error); }
  }

  static async getAll(req: QueryRequest, res: Response, next: NextFunction) {
    try {
      const { page, limit, category, status, search } = req.query;
      const result = await EmployeeService.getAll({
        page: parseInt(page as string, 10) || 1,
        limit: parseInt(limit as string, 10) || 20,
        category: category as any,
        status: status as any,
        search: search as string,
        department: typeof req.query.department === 'string' ? req.query.department : undefined,
        position: typeof req.query.position === 'string' ? req.query.position : undefined,
        joinedFrom: typeof req.query.joinedFrom === 'string' ? req.query.joinedFrom : undefined,
        joinedTo: typeof req.query.joinedTo === 'string' ? req.query.joinedTo : undefined,
        contractStatus: typeof req.query.contractStatus === 'string' ? req.query.contractStatus : undefined,
        guarantorStatus: typeof req.query.guarantorStatus === 'string' ? req.query.guarantorStatus : undefined,
        companyId: typeof req.query.companyId === 'string' ? req.query.companyId : undefined,
        siteId: typeof req.query.siteId === 'string' ? req.query.siteId : undefined,
        sortBy: typeof req.query.sortBy === 'string' ? req.query.sortBy : undefined,
        sortOrder: typeof req.query.sortOrder === 'string' ? req.query.sortOrder : undefined,
      });
      res.json({ success: true, ...result });
    } catch (error) { next(error); }
  }

  static async duplicateScan(req: QueryRequest, res: Response, next: NextFunction) {
    try {
      const data = await DuplicateService.scan({
        reason: typeof req.query.reason === 'string' ? req.query.reason : undefined,
        category: typeof req.query.category === 'string' ? req.query.category : undefined,
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
      });
      res.json({ success: true, data });
    } catch (error) { next(error); }
  }

  static async duplicateCheck(req: Request, res: Response, next: NextFunction) {
    try {
      const data = await DuplicateService.checkEmployee(req.body || {});
      res.json({ success: true, data });
    } catch (error) { next(error); }
  }

  static async guarantorDuplicateCheck(req: Request, res: Response, next: NextFunction) {
    try {
      const data = await DuplicateService.checkGuarantor(req.body || {});
      res.json({ success: true, data });
    } catch (error) { next(error); }
  }

  static async getById(req: Request, res: Response, next: NextFunction) {
    try {
      const employee = await EmployeeService.getById(req.params.id);
      res.json({ success: true, data: employee });
    } catch (error) { next(error); }
  }

  static async getDetail(req: Request, res: Response, next: NextFunction) {
    try {
      const detail = await EmployeeService.getDetail(req.params.id);
      res.json({ success: true, data: detail });
    } catch (error) { next(error); }
  }

  static async create(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      const employee = await EmployeeService.create(req.body, {
        userId: req.user?.userId || '',
        ip: req.ip,
        ua: req.get('user-agent'),
      });
      res.status(201).json({ success: true, data: employee });
    } catch (error) { next(error); }
  }

  static async update(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      const employee = await EmployeeService.update(req.params.id, req.body, {
        userId: req.user?.userId || '',
        ip: req.ip,
        ua: req.get('user-agent'),
      });
      res.json({ success: true, data: employee });
    } catch (error) { next(error); }
  }

  static async changeStatus(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      const employee = await EmployeeService.changeStatus(req.params.id, req.body, {
        userId: req.user?.userId || '',
        ip: req.ip,
        ua: req.get('user-agent'),
      });
      res.json({ success: true, data: employee });
    } catch (error) { next(error); }
  }

  static async analytics(req: QueryRequest, res: Response, next: NextFunction) {
    try {
      const months = parseInt(req.query.months as string) || 6;
      const result = await EmployeeService.getAnalytics(months);
      res.json({ success: true, data: result });
    } catch (error) { next(error); }
  }

  static async delete(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      await EmployeeService.delete(req.params.id, {
        userId: req.user?.userId || '',
        ip: req.ip,
        ua: req.get('user-agent'),
      });
      res.json({ success: true, message: 'Employee deleted' });
    } catch (error) { next(error); }
  }

  static async getGuards(req: QueryRequest, res: Response, next: NextFunction) {
    try {
      const { page, limit, search } = req.query;
      const result = await EmployeeService.getGuards({
        page: parseInt(page as string) || 1,
        limit: parseInt(limit as string) || 20,
        search: search as string,
      });
      res.json({ success: true, ...result });
    } catch (error) { next(error); }
  }

  static async getOfficeStaff(req: QueryRequest, res: Response, next: NextFunction) {
    try {
      const { page, limit, search } = req.query;
      const result = await EmployeeService.getOfficeStaff({
        page: parseInt(page as string) || 1,
        limit: parseInt(limit as string) || 20,
        search: search as string,
      });
      res.json({ success: true, ...result });
    } catch (error) { next(error); }
  }

  static async exportCsv(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      const query = req.query as Record<string, string | undefined>;
      const employees: any[] = [];
      const limit = 1000;
      for (let page = 1; ; page += 1) {
        const result = await EmployeeService.getAll({
          page, limit,
          category: query.category as any,
          status: query.status as any,
          search: query.search,
          department: query.department,
          position: query.position,
          joinedFrom: query.joinedFrom,
          joinedTo: query.joinedTo,
          contractStatus: query.contractStatus,
          guarantorStatus: query.guarantorStatus,
          companyId: query.companyId,
          siteId: query.siteId,
        });
        employees.push(...result.data);
        if (page >= result.pagination.totalPages) break;
      }
      const employeeIds = employees.map((e: any) => e._id);
      const contracts = await Contract.find({ employeeId: { $in: employeeIds } }).select('employeeId contractStartDate contractType pensionEnrolled status').lean();

      const contractTime = (c: any) => new Date(c.contractStartDate || c.createdAt || 0).getTime();
      const contractMap = new Map<string, any>();
      for (const c of contracts) {
        const eid = (c.employeeId as any)?._id?.toString() || (c.employeeId as any)?.toString();
        if (!eid) continue;
        const prev = contractMap.get(eid);
        // Prefer the ACTIVE contract; otherwise keep the newest contract.
        if (!prev) { contractMap.set(eid, c); continue; }
        if (c.status === 'ACTIVE' && prev.status !== 'ACTIVE') { contractMap.set(eid, c); continue; }
        if (c.status === 'ACTIVE' && prev.status === 'ACTIVE' && contractTime(c) > contractTime(prev)) {
          contractMap.set(eid, c);
          continue;
        }
        if (prev.status !== 'ACTIVE' && contractTime(c) > contractTime(prev)) contractMap.set(eid, c);
      }

      const headers = [
        'Code', 'First Name', 'Last Name', 'Category', 'Status', 'Department', 'Position',
        'Phone', 'Email', 'Gender', 'Hire Date', 'Contract Start', 'Contract Type', 'Pension Enrolled',
      ];

      const rows = employees.map((e: any) => {
        const contract = contractMap.get(e._id.toString());
        return [
          e.employeeCode,
          e.firstName,
          e.lastName,
          e.category,
          e.status,
          e.department || '',
          e.position || '',
          e.phone || '',
          e.email || '',
          e.gender || '',
          e.hireDate ? new Date(e.hireDate).toISOString().slice(0, 10) : '',
          contract?.contractStartDate ? new Date(contract.contractStartDate).toISOString().split('T')[0] : '',
          contract?.contractType || '',
          contract?.pensionEnrolled !== undefined ? (contract.pensionEnrolled ? 'Yes' : 'No') : '',
        ];
      });

      const appliedFilters = Object.fromEntries(Object.entries(query).filter(([, value]) => typeof value === 'string' && value.trim() !== ''));
      const activeCount = employees.filter((e: any) => e.status === 'ACTIVE' || e.status === 'CONTRACTED').length;
      const lines: unknown[][] = [
        ['Employee Master List'],
        ['Generated', new Date().toISOString()],
        ['Filters', JSON.stringify(appliedFilters)],
        ['Record Count', rows.length],
        ['Totals', `Total: ${rows.length}; Active/Contracted: ${activeCount}; Inactive/Terminated: ${rows.length - activeCount}`],
        [],
        headers,
        ...rows,
      ];
      const csv = lines.map(row => row.map(csvCell).join(',')).join('\n');

      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename=employees-${new Date().toISOString().split('T')[0]}.csv`);
      res.setHeader('X-Report-Count', String(rows.length));
      res.send(csv);
    } catch (error) { next(error); }
  }
}

interface QueryRequest extends Request {
  query: Record<string, string>;
}
