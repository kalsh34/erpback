import { Request, Response, NextFunction } from 'express';
import { GuardService } from './guard.service';
import { GuardImportService } from './guardImport.service';
import { AuthUser } from '../../../middleware/auth';

interface AuthenticatedRequest extends Request {
  user?: AuthUser;
}

export class GuardController {
  static async registerGuard(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      const result = await GuardService.registerGuard(req.body, {
        userId: req.user?.userId || '',
        ip: req.ip,
        ua: req.get('user-agent'),
      });
      res.status(201).json({ success: true, data: result });
    } catch (error) { next(error); }
  }

  static async assignSite(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      const assignment = await GuardService.assignSite(req.body, {
        userId: req.user?.userId || '',
        ip: req.ip,
        ua: req.get('user-agent'),
      });
      res.status(201).json({ success: true, data: assignment });
    } catch (error) { next(error); }
  }

  static async getGuardSites(req: Request, res: Response, next: NextFunction) {
    try {
      const sites = await GuardService.getGuardSites(req.params.guardId);
      res.json({ success: true, data: sites });
    } catch (error) { next(error); }
  }

  static async removeSiteAssignment(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      const assignment = await GuardService.removeSiteAssignment(req.params.assignmentId, {
        userId: req.user?.userId || '',
        ip: req.ip,
        ua: req.get('user-agent'),
      });
      res.json({ success: true, data: assignment });
    } catch (error) { next(error); }
  }

  static async getAllGuards(req: Request, res: Response, next: NextFunction) {
    try {
      const guards = await GuardService.getAllGuards({
        siteId: typeof req.query.siteId === 'string' ? req.query.siteId : undefined,
        assignment: typeof req.query.assignment === 'string' ? (req.query.assignment as 'assigned' | 'unassigned') : undefined,
        status: typeof req.query.status === 'string' ? req.query.status : undefined,
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
      });
      res.json({ success: true, data: guards });
    } catch (error) { next(error); }
  }

  static async getGuardDetail(req: Request, res: Response, next: NextFunction) {
    try {
      const detail = await GuardService.getGuardDetail(req.params.employeeId);
      res.json({ success: true, data: detail });
    } catch (error) { next(error); }
  }

  static async updateGuard(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      const guard = await GuardService.updateGuard(req.params.employeeId, req.body, {
        userId: req.user?.userId || '',
        ip: req.ip,
        ua: req.get('user-agent'),
      });
      res.json({ success: true, data: guard });
    } catch (error) { next(error); }
  }

  static async updatePayRate(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      const assignment = await GuardService.updateGuardPayRate(req.params.assignmentId, req.body.hourlyRate, {
        userId: req.user?.userId || '',
        ip: req.ip,
        ua: req.get('user-agent'),
      });
      res.json({ success: true, data: assignment });
    } catch (error) { next(error); }
  }

  static async setHomeSite(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      const employee = await GuardService.setHomeSite(req.params.employeeId, req.body.homeSiteId, {
        userId: req.user?.userId || '',
        ip: req.ip,
        ua: req.get('user-agent'),
      });
      res.json({ success: true, data: employee });
    } catch (error) { next(error); }
  }

  static async correctAssignment(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      const row = await GuardService.correctAssignment(req.params.assignmentId, req.body, {
        userId: req.user?.userId || '', ip: req.ip, ua: req.get('user-agent'),
      });
      res.json({ success: true, data: row });
    } catch (error) { next(error); }
  }

  static async changeAssignmentRole(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      const data = await GuardService.changeAssignmentRole(req.params.assignmentId, req.body, {
        userId: req.user?.userId || '', ip: req.ip, ua: req.get('user-agent'),
      });
      res.json({ success: true, data });
    } catch (error) { next(error); }
  }

  static async setPrimarySite(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      const assignment = await GuardService.setPrimarySite(req.params.guardId, req.body.siteId, {
        userId: req.user?.userId || '',
        ip: req.ip,
        ua: req.get('user-agent'),
      });
      res.json({ success: true, data: assignment });
    } catch (error) { next(error); }
  }

  static async previewImport(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      if (!req.file || !req.file.buffer) {
        res.status(400).json({ success: false, message: 'No spreadsheet file uploaded' });
        return;
      }
      const preview = await GuardImportService.previewSheet(req.file.buffer);
      res.json({ success: true, data: preview });
    } catch (error) { next(error); }
  }

  static async executeImport(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      let rows = req.body.rows;
      if (!rows && req.file && req.file.buffer) {
        const preview = await GuardImportService.previewSheet(req.file.buffer);
        rows = preview.rows;
      }

      if (!rows || !Array.isArray(rows) || rows.length === 0) {
        res.status(400).json({ success: false, message: 'No guard rows to import' });
        return;
      }

      const result = await GuardImportService.executeImport(rows, {
        userId: req.user?.userId || '',
        ip: req.ip,
        ua: req.get('user-agent'),
      });
      res.status(201).json({ success: true, data: result });
    } catch (error) { next(error); }
  }
}
