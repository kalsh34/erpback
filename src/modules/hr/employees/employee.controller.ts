import { Request, Response, NextFunction } from 'express';
import { EmployeeService } from './employee.service';
import { DuplicateService } from './duplicate.service';
import { AuthUser } from '../../../middleware/auth';
import { Employee } from '../../../models/Employee';
import { Contract } from '../../../models/Contract';

interface AuthenticatedRequest extends Request {
  user?: AuthUser;
}

export class EmployeeController {
  static async getAll(req: QueryRequest, res: Response, next: NextFunction) {
    try {
      const { page, limit, category, status, search } = req.query;
      const result = await EmployeeService.getAll({
        page: parseInt(page as string) || 1,
        limit: parseInt(limit as string) || 20,
        category: category as any,
        status: status as any,
        search: search as string,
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

  static async exportCsv(_req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      const employees = await Employee.find({}).sort({ employeeCode: 1 }).lean();
      const employeeIds = employees.map((e: any) => e._id);
      const contracts = await Contract.find({ employeeId: { $in: employeeIds } }).lean();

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
        'Phone', 'Email', 'Gender',
        'Wage/Salary', 'Bank Name', 'Account Number',
        'Contract Start', 'Contract Type',        'Pension Enrolled',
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
          // Prefer the ACTIVE contract wage; legacy Employee.salary is a fallback only.
          contract ? contract.wage : (e.salary ?? ''),
          e.bankName || '',
          e.accountNumber || '',
          contract?.contractStartDate ? new Date(contract.contractStartDate).toISOString().split('T')[0] : '',
          contract?.contractType || '',
          contract?.pensionEnrolled !== undefined ? (contract.pensionEnrolled ? 'Yes' : 'No') : '',
        ];
      });

      const csv = [headers, ...rows].map(row =>
        row.map((cell: any) => `"${String(cell).replace(/"/g, '""')}"`).join(',')
      ).join('\n');

      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', `attachment; filename=employees-${new Date().toISOString().split('T')[0]}.csv`);
      res.send(csv);
    } catch (error) { next(error); }
  }
}

interface QueryRequest extends Request {
  query: Record<string, string>;
}
