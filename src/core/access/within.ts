import { NextFunction, Request, Response } from 'express';
import { isValidObjectId, Model } from 'mongoose';
import { ApiError } from '../../common/ApiError';
import { can } from '../../middleware/rbac';
import { User } from '../../models/User';
import { Permission, PERMISSIONS as P } from '../../types';

/** What `hideEmployeePay` leaves out of a staff record. */
export const PAY_FIELDS = ['salary', 'transportAllowance', 'bankName', 'bankBranch', 'accountNumber'];

/** Saving a person must not change, or empty, the pay and bank details the account was not shown. */
export function keepSalary(req: Request, _res: Response, next: NextFunction) {
  if (req.body && !can(req.user, P.CONTRACT_READ)) for (const f of PAY_FIELDS) delete req.body[f];
  next();
}

/**
 * A status that has its own button (close, verify…) cannot be changed through
 * the plain edit form by an account that was not given that button.
 */
export const statusNeeds = (model: Model<any>, permission: Permission, field = 'status') => async (req: Request, _res: Response, next: NextFunction) => {
  try {
    const wanted = req.body?.[field];
    if (wanted === undefined || can(req.user, permission)) return next();
    const now = isValidObjectId(req.params.id) ? (await model.findById(req.params.id).select(field).lean() as any)?.[field] : undefined;
    if (req.params.id ? wanted !== now : wanted !== model.schema.path(field)?.options?.default) {
      throw ApiError.forbidden('You do not have permission to change the status here');
    }
    next();
  } catch (error) { next(error); }
};

/** A guard login may open one staff record: its own. */
export const ownRecord = (param: string) => async (req: Request, _res: Response, next: NextFunction) => {
  try {
    if (can(req.user, P.EMPLOYEE_READ, P.GUARD_READ)) return next();
    const me = await User.findById(req.user?.userId).select('employeeId').lean();
    if (!me?.employeeId || String(me.employeeId) !== req.params[param]) throw ApiError.forbidden('You can only open your own record');
    next();
  } catch (error) { next(error); }
};
