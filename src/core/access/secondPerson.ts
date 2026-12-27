import { NextFunction, Request, Response } from 'express';
import { isValidObjectId, Types } from 'mongoose';
import { ApiError } from '../../common/ApiError';
import { AuditLog } from '../../models/AuditLog';
import { GuardPayrollRun } from '../../models/GuardPayrollRun';
import { Rotation } from '../../models/Rotation';
import { StaffPayrollRun } from '../../models/StaffPayrollRun';
import { twoPersonRuleOn } from '../../models/AccessPolicy';
import { FuelLog } from '../../modules/fleet/fleet.models';

/**
 * THE TWO-PERSON RULE: whoever prepared or submitted a record cannot be the
 * one who checks or approves it, even when the account holds both permissions.
 * It runs on the approve routes, before the approval itself.
 */
type Who = (req: Request) => Promise<unknown[]>;

/** The person behind the latest of these steps, from the activity log. */
const fromLog = (entity: string, ...steps: string[]): Who => async (req) => Promise.all(
  steps.map(async (action) => (await AuditLog.findOne({ entity, entityId: new Types.ObjectId(req.params.id), action }).sort({ createdAt: -1 }).select('userId').lean())?.userId),
);

const PREPARED_BY = {
  'staff payroll': (async (req) => {
    const run = await StaffPayrollRun.findById(req.params.id).select('calculatedBy submittedBy').lean();
    return [run?.calculatedBy, run?.submittedBy];
  }) as Who,
  'guard payroll': (async (req) => {
    const run = await GuardPayrollRun.findById(req.params.id).select('calculatedBy submittedBy siteWorkflows').lean();
    const siteId = String(req.body?.siteId || req.query?.siteId || '');
    const site = siteId && siteId !== 'ALL' ? (run?.siteWorkflows ?? []).find((w: any) => String(w.siteId) === siteId) : null;
    return site ? [site.calculatedBy, site.submittedBy] : [run?.calculatedBy, run?.submittedBy];
  }) as Who,
  order: fromLog('PurchaseOrder', 'PO_CREATE', 'PO_SUBMIT'),
  'quotation request': fromLog('RFQ', 'RFQ_CREATE', 'RFQ_SUBMIT'),
  'fuel entry': (async (req) => {
    const log = await FuelLog.findById(req.params.id).select('createdBy submittedBy').lean();
    return [log?.createdBy, log?.submittedBy];
  }) as Who,
  schedule: (async (req) => {
    const rotation = await Rotation.findById(req.params.id).select('createdBy changeLog').lean() as any;
    const generated = [...(rotation?.changeLog ?? [])].reverse().find((c: any) => c.action === 'GENERATE');
    return [rotation?.createdBy, generated?.changedBy ?? generated?.by ?? generated?.userId];
  }) as Who,
};

export const secondPerson = (what: keyof typeof PREPARED_BY) => async (req: Request, _res: Response, next: NextFunction) => {
  try {
    if (!req.user || !isValidObjectId(req.params.id) || !(await twoPersonRuleOn())) return next();
    const me = String(req.user.userId);
    if ((await PREPARED_BY[what](req)).some((id) => id && String(id) === me)) {
      throw ApiError.forbidden(`You prepared this ${what}, so you cannot approve it. Another account with the right to approve must do this step.`);
    }
    next();
  } catch (error) { next(error); }
};
