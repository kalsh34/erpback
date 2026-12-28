import { Request, Response, NextFunction } from 'express';
import mongoose from 'mongoose';
import { GuardPayrollRunService } from './guardPayrollRun.service';
import { GuardPayrollConfigService } from './guardPayrollConfig.service';
import { SiteCompensationService } from './siteCompensation.service';
import { GuardPayrollRun } from '../../models/GuardPayrollRun';
import { GuardPayrollRecord } from '../../models/GuardPayrollRecord';
import { ApiError } from '../../common/ApiError';

const auditCtx = (req: Request) => ({ ip: req.ip, ua: req.get('user-agent') });
const userId = (req: Request) => req.user?.userId || '';

/** GUARD PAYROLL v2 — runs, records, site compensation, config, locks. */
export class GuardPayrollController {
  // ── Status (kept from the skeleton) ────────────────────────────────
  static async status(_req: Request, res: Response, next: NextFunction) {
    try {
      res.json({
        success: true,
        data: {
          system: 'GUARD_PAYROLL',
          version: 2,
          state: 'ACTIVE',
          message: 'Guard payroll v2 is active: attendance-driven, site-by-site, snapshot-based.',
        },
      });
    } catch (error) { next(error); }
  }

  static async readiness(req: Request, res: Response, next: NextFunction) {
    try {
      const raw = req.query.siteIds;
      const siteIds = (Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(',') : [])
        .map((s: any) => String(s).trim()).filter(Boolean);
      res.json({ success: true, data: await GuardPayrollRunService.readiness(String(req.query.periodKey || ''), { siteIds }) });
    } catch (error) { next(error); }
  }

  // ── Config ─────────────────────────────────────────────────────────
  static async getConfig(_req: Request, res: Response, next: NextFunction) {
    try {
      res.json({ success: true, data: await GuardPayrollConfigService.get() });
    } catch (error) { next(error); }
  }

  static async updateConfig(req: Request, res: Response, next: NextFunction) {
    try {
      res.json({ success: true, data: await GuardPayrollConfigService.update({ ...req.body, userId: userId(req) }) });
    } catch (error) { next(error); }
  }

  // ── Site compensation ──────────────────────────────────────────────
  static async listCompensations(req: Request, res: Response, next: NextFunction) {
    try {
      const { siteId, currentOnly } = req.query;
      res.json({
        success: true,
        data: await SiteCompensationService.listAll({
          siteId: siteId as string | undefined,
          currentOnly: currentOnly === 'true',
        }),
      });
    } catch (error) { next(error); }
  }

  static async createCompensation(req: Request, res: Response, next: NextFunction) {
    try {
      const doc = await SiteCompensationService.create({ ...req.body, userId: userId(req) });
      res.status(201).json({ success: true, data: doc });
    } catch (error) { next(error); }
  }

  /** Correct an existing rate row in place (amount, date, notes, formula). */
  static async updateCompensation(req: Request, res: Response, next: NextFunction) {
    try {
      const { compensationAmount, rateMode, rates, transportMode, transportFixedAmount, effectiveFrom, notes, formula, reason } = req.body || {};
      const doc = await SiteCompensationService.update(req.params.id, {
        compensationAmount,
        rateMode,
        rates,
        transportMode,
        transportFixedAmount,
        effectiveFrom,
        notes,
        formula,
        reason,
        userId: userId(req),
      });
      res.json({ success: true, data: doc });
    } catch (error) { next(error); }
  }

  static async deleteCompensation(req: Request, res: Response, next: NextFunction) {
    try {
      res.json({ success: true, data: await SiteCompensationService.remove(req.params.id) });
    } catch (error) { next(error); }
  }

  /** Create every missing rate tier (five per site) for all active sites. */
  static async seedCompensationTiers(req: Request, res: Response, next: NextFunction) {
    try {
      res.status(201).json({ success: true, data: await SiteCompensationService.seedTiers(userId(req)) });
    } catch (error) { next(error); }
  }

  // ── Runs & records ─────────────────────────────────────────────────
  static async list(req: Request, res: Response, next: NextFunction) {
    try {
      const { periodKey, payrollPeriodId, runId } = req.query;
      let run: any = null;
      if (runId) {
        if (mongoose.Types.ObjectId.isValid(runId as string)) {
          run = await GuardPayrollRun.findById(runId);
        }
      } else if (periodKey) {
        run = await GuardPayrollRun.findOne({ periodKey: periodKey as string });
      } else if (payrollPeriodId) {
        if (mongoose.Types.ObjectId.isValid(payrollPeriodId as string)) {
          run = await GuardPayrollRun.findById(payrollPeriodId as string);
        }
        if (!run) {
          run = await GuardPayrollRun.findOne({ periodKey: payrollPeriodId as string });
        }
      }
      if (!run) {
        run = await GuardPayrollRun.findOne().sort({ periodKey: -1 });
      }

      if (!run) {
        return res.json({ success: true, data: [], run: null });
      }

      const records = await GuardPayrollRecord.find({ runId: run._id })
        .populate('primarySite.siteId', 'siteName siteCode')
        .sort({ 'snapshot.employeeCode': 1 });

      // Optional site filter: filter by primary-site _id (ObjectId or string form).
      const { siteId } = req.query;
      const filtered = siteId && siteId !== 'ALL'
        ? records.filter((r) => {
            const psid = (r.primarySite as any)?.siteId;
            const resolved = psid?._id ? String(psid._id) : String(psid || '');
            return resolved === String(siteId);
          })
        : records;
      const mapped = filtered.map((r) => ({
        ...r.toObject(),
        guardId: {
          _id: r.employeeId,
          firstName: r.snapshot.fullName.split(' ')[0] || '',
          lastName: r.snapshot.fullName.split(' ').slice(1).join(' ') || '',
          employeeCode: r.snapshot.employeeCode,
        },
        guardName: r.snapshot.fullName,
        period: r.periodKey,
        primarySiteId: {
          _id: r.primarySite.siteId,
          siteName: r.primarySite.siteName,
        },
        normalHours: r.primarySite.normalHours,
        otHours: r.primarySite.sundayHours + (r.primarySite.otHours || 0),
        regularOtHours: r.primarySite.sundayHours,

        grossPay: r.grossEarnings,
        secondaryShiftPay: r.primarySite.transportPaid,
        status: run.status,
      }));

      res.json({ success: true, data: mapped, run });
    } catch (error) { next(error); }
  }

  static async createRun(req: Request, res: Response, next: NextFunction) {
    try {
      const periodKey = req.body?.periodKey || req.params?.periodKey;
      if (!periodKey) throw ApiError.badRequest('periodKey (YYYY-MM) is required');
      // Optional scope: one site, several sites, or all sites; plus 'remaining' mode.
      const siteId = (req.body?.siteId as string | undefined) || null;
      const rawSiteIds = req.body?.siteIds;
      const siteIds = Array.isArray(rawSiteIds) ? rawSiteIds.map((s: any) => String(s)) : null;
      const mode = req.body?.mode === 'remaining' ? 'remaining' : 'full';
      res.status(201).json({ success: true, data: await GuardPayrollRunService.calculate(periodKey, userId(req), auditCtx(req), { siteId, siteIds, mode }) });
    } catch (error) { next(error); }
  }

  static async recalculateRun(req: Request, res: Response, next: NextFunction) {
    try {
      const siteId = (req.body?.siteId || req.query?.siteId) as string | undefined;
      res.json({ success: true, data: await GuardPayrollRunService.recalculate(req.params.id, userId(req), auditCtx(req), siteId) });
    } catch (error) { next(error); }
  }

  /** Delete a wrongly calculated editable run (DRAFT/CALCULATED/RETURNED). */
  static async deleteRun(req: Request, res: Response, next: NextFunction) {
    try {
      const siteId = (req.body?.siteId || req.query?.siteId) as string | undefined;
      res.json({ success: true, data: await GuardPayrollRunService.deleteRun(req.params.id, userId(req), auditCtx(req), req.body?.reason, siteId) });
    } catch (error) { next(error); }
  }

  static async listRuns(req: Request, res: Response, next: NextFunction) {
    try {
      res.json({
        success: true,
        data: await GuardPayrollRunService.listRuns({
          periodKey: req.query.periodKey as string | undefined,
          status: req.query.status as string | undefined,
        }),
      });
    } catch (error) { next(error); }
  }

  static async getRun(req: Request, res: Response, next: NextFunction) {
    try {
      res.json({ success: true, data: await GuardPayrollRunService.getRun(req.params.id, req.query.siteId as string | undefined) });
    } catch (error) { next(error); }
  }

  static async getRecord(req: Request, res: Response, next: NextFunction) {
    try {
      res.json({ success: true, data: await GuardPayrollRunService.getRecord(req.params.id) });
    } catch (error) { next(error); }
  }

  static async myPayroll(req: Request, res: Response, next: NextFunction) {
    try {
      res.json({
        success: true,
        data: await GuardPayrollRunService.myPayroll(userId(req), req.query.periodKey as string | undefined),
      });
    } catch (error) { next(error); }
  }

  // ── Lifecycle ──────────────────────────────────────────────────────
  static async submitRun(req: Request, res: Response, next: NextFunction) {
    try {
      const siteId = (req.body?.siteId || req.query?.siteId) as string | undefined;
      res.json({ success: true, data: await GuardPayrollRunService.submit(req.params.id, userId(req), auditCtx(req), siteId) });
    } catch (error) { next(error); }
  }

  static async checkRun(req: Request, res: Response, next: NextFunction) {
    try {
      const siteId = (req.body?.siteId || req.query?.siteId) as string | undefined;
      res.json({ success: true, data: await GuardPayrollRunService.check(req.params.id, userId(req), auditCtx(req), siteId) });
    } catch (error) { next(error); }
  }

  static async approveRun(req: Request, res: Response, next: NextFunction) {
    try {
      const siteId = (req.body?.siteId || req.query?.siteId) as string | undefined;
      res.json({ success: true, data: await GuardPayrollRunService.approve(req.params.id, userId(req), auditCtx(req), siteId) });
    } catch (error) { next(error); }
  }

  static async returnRun(req: Request, res: Response, next: NextFunction) {
    try {
      const siteId = (req.body?.siteId || req.query?.siteId) as string | undefined;
      res.json({
        success: true,
        data: await GuardPayrollRunService.returnForCorrection(req.params.id, req.body?.reason, userId(req), auditCtx(req), siteId),
      });
    } catch (error) { next(error); }
  }

  static async payRun(req: Request, res: Response, next: NextFunction) {
    try {
      const siteId = (req.body?.siteId || req.query?.siteId) as string | undefined;
      res.json({
        success: true,
        data: await GuardPayrollRunService.markPaid(req.params.id, req.body?.paymentRef, userId(req), auditCtx(req), siteId),
      });
    } catch (error) { next(error); }
  }

  // ── Attendance lock (consumed by the attendance pages) ─────────────
  static async attendanceLock(req: Request, res: Response, next: NextFunction) {
    try {
      const { periodKey, siteId } = req.query;
      if (!periodKey) throw ApiError.badRequest('periodKey (YYYY-MM) is required');
      res.json({ success: true, data: await GuardPayrollRunService.getAttendanceLock(periodKey as string, siteId ? String(siteId) : undefined) });
    } catch (error) { next(error); }
  }

  // ── Exports & Payslip ──────────────────────────────────────────────
  /** Banks actually in use for a payroll month (staff + guard combined). */
  static async banksInUse(req: Request, res: Response, next: NextFunction) {
    try {
      const { periodKey, siteId } = req.query;
      res.json({ success: true, data: await GuardPayrollRunService.listBanksInUse(periodKey as string | undefined, siteId as string | undefined) });
    } catch (error) { next(error); }
  }

  static async exportBank(req: Request, res: Response, next: NextFunction) {
    try {
      const { bank, siteId } = req.query;
      const file = await GuardPayrollRunService.exportBankDisbursement(req.params.id, bank as string | undefined, siteId as string | undefined);
      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
      res.send(file.csv);
    } catch (error) { next(error); }
  }

  static async exportTax(req: Request, res: Response, next: NextFunction) {
    try {
      const file = await GuardPayrollRunService.exportTaxReport(req.params.id, req.query.taxBranch as string | undefined, req.query.siteId as string | undefined);
      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
      res.send(file.csv);
    } catch (error) { next(error); }
  }

  static async exportPension(req: Request, res: Response, next: NextFunction) {
    try {
      const file = await GuardPayrollRunService.exportPensionReport(req.params.id, req.query.pensionCenter as string | undefined, req.query.siteId as string | undefined);
      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
      res.send(file.csv);
    } catch (error) { next(error); }
  }

  static async getPayslip(req: Request, res: Response, next: NextFunction) {
    try {
      res.json({ success: true, data: await GuardPayrollRunService.getPayslip(req.params.id) });
    } catch (error) { next(error); }
  }
}
