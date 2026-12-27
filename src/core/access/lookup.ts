import { NextFunction, Request, RequestHandler, Response } from 'express';
import { Permission, PERMISSIONS as P } from '../../types';
import { authorize, can } from '../../middleware/rbac';
import { PAY_FIELDS } from './within';

type Row = Record<string, any>;
const only = (fields: string[]) => (row: Row): Row => {
  const plain: Row = typeof row?.toObject === 'function' ? row.toObject() : row;
  return Object.fromEntries(fields.filter((f) => plain?.[f] !== undefined).map((f) => [f, plain[f]]));
};
const employee = only(['_id', 'firstName', 'middleName', 'lastName', 'employeeCode', 'category', 'status', 'department', 'position', 'gender']);
const site = only(['_id', 'siteName', 'siteCode', 'status', 'siteType', 'location', 'companyId', 'agreedManpower', 'actualManpower', 'maleCount', 'femaleCount']);

/**
 * A page often needs a pick list from another register (payroll needs site
 * names, a contract needs employee names). `full` opens the whole register;
 * an account holding only `lookup` gets the names and nothing else.
 */
function openOrNames(full: Permission[], lookup: Permission | Permission[], trim: (row: Row) => Row): RequestHandler[] {
  return [
    authorize(...full, ...[lookup].flat()),
    (req: Request, res: Response, next: NextFunction) => {
      if (can(req.user, ...full)) return next();
      const send = res.json.bind(res);
      res.json = (body: any) => send(body?.success && body.data && typeof body.data === 'object'
        ? { ...body, data: Array.isArray(body.data) ? body.data.map(trim) : trim(body.data) }
        : body);
      next();
    },
  ];
}

export const employeesOrNames = openOrNames([P.EMPLOYEE_READ], P.LOOKUP_EMPLOYEES, employee);
export const sitesOrNames = openOrNames([P.SITE_READ], P.LOOKUP_SITES, site);
export const companiesOrNames = openOrNames([P.COMPANY_READ], P.LOOKUP_COMPANIES, only(['_id', 'name', 'code', 'status', 'isActive']));
export const guardsOrNames = openOrNames([P.EMPLOYEE_READ, P.GUARD_READ], P.LOOKUP_GUARDS, (row) => ({
  employee: row.employee && employee(row.employee),
  profile: row.profile && only(['position', 'guardRole', 'role'])(row.profile),
  currentAssignments: (row.currentAssignments ?? []).map(only(['_id', 'siteId', 'isPrimary', 'isCurrent', 'role', 'position', 'calendar', 'effectiveFrom'])),
}));

// An order, a quotation request and a product each name a supplier; orders also price products.
export const suppliersOrNames = openOrNames([P.CONTACT_READ], [P.PURCHASE_READ, P.PRODUCT_READ], only(['_id', 'name', 'code', 'supplierCategory', 'isSupplier', 'isActive']));
export const productsOrNames = openOrNames([P.PRODUCT_READ], P.PURCHASE_READ, only(['_id', 'name', 'sku', 'type', 'category', 'uom', 'purchasePrice', 'taxRate', 'isActive']));

/** Pay and bank details inside an employee record follow the contracts permission. */
export function hideEmployeePay(req: Request, res: Response, next: NextFunction) {
  const pay = can(req.user, P.CONTRACT_READ), guarantor = can(req.user, P.GUARANTOR_READ);
  if (pay && guarantor) return next();
  const send = res.json.bind(res);
  const clean = (row: any): any => {
    const plain = typeof row?.toObject === 'function' ? row.toObject() : row;
    if (!plain || typeof plain !== 'object') return plain;
    const out = { ...plain };
    if (!pay) for (const f of [...PAY_FIELDS, 'contract', 'contractHistory']) if (f in out) out[f] = f === 'contractHistory' ? [] : f === 'contract' ? null : undefined;
    if (!guarantor && 'guarantors' in out) out.guarantors = [];
    if (out.employee) out.employee = clean(out.employee);
    return out;
  };
  res.json = (body: any) => send(body?.success && body.data && typeof body.data === 'object'
    ? { ...body, data: Array.isArray(body.data) ? body.data.map(clean) : clean(body.data) }
    : body);
  next();
}
