import mongoose from 'mongoose';
import { ApiError } from '../../common/ApiError';
import { computeEffectivePermissions } from '../../middleware/rbac';
import { ASSISTANT_TOPICS } from '../../core/access/catalog';
import { PERMISSIONS as P, UserRole } from '../../types';

/**
 * READ-ONLY QUERY GUARD
 *
 * The AI assistant may only read the ERP database. Nothing in this file can
 * write: the only driver call it makes is `collection.aggregate(...)`, and
 * every pipeline is validated first against an allowlist of read stages. A
 * pipeline containing `$out`, `$merge`, `$where`, `$function`, `$accumulator`
 * or `$eval` is rejected before MongoDB ever sees it.
 *
 * Two independent limits apply on top of the stage allowlist:
 *   1. the caller's role decides which collections may be touched at all, and
 *   2. the result is capped (rows, characters, execution time) so an innocent
 *      but expensive question cannot slow the live payroll API down.
 */

export const QUERY_LIMITS = {
  maxStages: 12,
  maxLimit: 200,
  maxRows: 50,
  maxArrayItems: 10,
  maxStringChars: 200,
  maxResultChars: 8000,
  maxTimeMs: 5000,
} as const;

const ALLOWED_STAGES = new Set([
  '$match',
  '$project',
  '$addFields',
  '$set',
  '$unset',
  '$group',
  '$sort',
  '$limit',
  '$skip',
  '$count',
  '$unwind',
  '$lookup',
  '$facet',
  '$replaceRoot',
  '$replaceWith',
  '$sortByCount',
  '$sample',
]);

const FORBIDDEN_OPERATORS = new Set([
  '$out',
  '$merge',
  '$where',
  '$function',
  '$accumulator',
  '$eval',
  '$currentOp',
  '$listSessions',
  '$listLocalSessions',
  '$killCursors',
]);

/** Keys removed from every row before the model or the browser sees them. */
const SENSITIVE_FIELD_NAMES = new Set([
  'password',
  'passwordhash',
  'bankaccount',
  'bankaccountnumber',
  'accountnumber',
  'iban',
  'swiftcode',
]);

// ── Collection groups (real collection names, as stored in MongoDB) ──────────
const HR_COLLECTIONS = [
  'employees',
  'contracts',
  'guarantors',
  'guardprofiles',
  'primarysiteassignments',
  'salary_history',
  'positions',
  'departments',
  'paygrades',
  'performances',
  'candidates',
  'rotations',
  'rotationassignments',
  'employeedeductions',
  'staff_attendance_v2',
] as const;

const ORG_COLLECTIONS = [
  'companies',
  'sites',
  'sitenotes',
  'site_price_history',
  'serviceroles',
] as const;

const OPS_COLLECTIONS = [
  'guardattendancerecords',
  'guardshifts',
  'guardpatrolscans',
  'guardmonthlyhours',
  'guardsitecompensations',
  'shiftassignments',
  'shifttemplates',
  'sosalerts',
] as const;

const PAYROLL_COLLECTIONS = [
  'guardpayrollrecords',
  'guardpayrollruns',
  'guardpayrollconfigs',
  'staffpayrollrecords',
  'staffpayrollruns',
  'staffbonus',
  'staffovertimeentries',
  'taxbrackets',
  'pensionrules',
] as const;

const PURCHASING_COLLECTIONS = [
  'products',
  'rfqs',
  'purchaseorders',
  'goodsreceipts',
  'contacts',
  'purchasesettings',
  'supplierinvoices',
  'journalentries',
] as const;

const FLEET_COLLECTIONS = [
  'vehicles',
  'drivers',
  'vehicleassignments',
  'vehicledocuments',
  'vehiclemaintenances',
  'fuellogs',
] as const;

const MARKETING_COLLECTIONS = [
  'proformacompanies',
  'proformasites',
  'proformasequences',
  'proformas',
] as const;

const ADMIN_COLLECTIONS = [
  'users',
  'auditlogs',
  'organizations',
  'fileattachments',
  'notifications',
] as const;

const ALL_COLLECTIONS = [
  ...HR_COLLECTIONS,
  ...ORG_COLLECTIONS,
  ...OPS_COLLECTIONS,
  ...PAYROLL_COLLECTIONS,
  ...PURCHASING_COLLECTIONS,
  ...FLEET_COLLECTIONS,
  ...MARKETING_COLLECTIONS,
  ...ADMIN_COLLECTIONS,
] as const;

/**
 * Role → collections. Mirrors the report scopes in
 * `src/modules/reports2/reportScopes.ts`: nobody gets more than their role can
 * already read elsewhere in the app, and GUARD gets nothing.
 */
const ROLE_SCOPE: Record<UserRole, 'all' | readonly string[]> = {
  [UserRole.SUPER_ADMIN]: 'all',
  [UserRole.SYSTEM_ADMIN]: 'all',
  [UserRole.CEO]: [
    ...HR_COLLECTIONS,
    ...ORG_COLLECTIONS,
    ...OPS_COLLECTIONS,
    ...PAYROLL_COLLECTIONS,
    ...PURCHASING_COLLECTIONS,
    ...FLEET_COLLECTIONS,
    ...MARKETING_COLLECTIONS,
    'users',
    'organizations',
    'notifications',
  ],
  [UserRole.HR_ADMIN]: [
    ...HR_COLLECTIONS,
    ...ORG_COLLECTIONS,
    ...OPS_COLLECTIONS,
    'users',
    'organizations',
    'fileattachments',
    'notifications',
  ],
  [UserRole.FINANCE_OFFICER]: [
    ...PAYROLL_COLLECTIONS,
    ...ORG_COLLECTIONS,
    ...PURCHASING_COLLECTIONS,
    'employees',
    'contracts',
    'salary_history',
    'employeedeductions',
    'users',
    'auditlogs',
    'notifications',
  ],
  [UserRole.OPERATIONS]: [
    ...ORG_COLLECTIONS,
    ...OPS_COLLECTIONS,
    ...FLEET_COLLECTIONS,
    'employees',
    'guardprofiles',
    'primarysiteassignments',
    'rotations',
    'rotationassignments',
    'notifications',
  ],
  [UserRole.HEAD]: [
    ...PAYROLL_COLLECTIONS,
    ...HR_COLLECTIONS,
    ...ORG_COLLECTIONS,
    ...OPS_COLLECTIONS,
    'users',
    'auditlogs',
    'notifications',
  ],
  [UserRole.GUARD]: [],
};

export function allowedCollectionsFor(role: UserRole, permissions?: readonly string[]): string[] {
  // Set up on the Account Management page: exactly the topics that were granted.
  if (permissions?.includes(P.ACCESS_CUSTOM)) {
    return [...new Set(Object.entries(ASSISTANT_TOPICS).flatMap(([topic, names]) => (permissions.includes(topic) ? names! : [])))];
  }
  const scope = ROLE_SCOPE[role];
  if (scope === 'all') return [...ALL_COLLECTIONS];
  return [...scope];
}

/** The permission that opens the same data elsewhere in the app. */
const READ_PERMISSION: Record<string, string> = {
  employees: P.EMPLOYEE_READ, guardprofiles: P.EMPLOYEE_READ, primarysiteassignments: P.EMPLOYEE_READ,
  contracts: P.CONTRACT_READ, salary_history: P.CONTRACT_READ, guarantors: P.GUARANTOR_READ,
  sites: P.SITE_READ, companies: P.COMPANY_READ, candidates: P.CANDIDATE_READ, performances: P.PERFORMANCE_READ,
  rotations: P.ROTATION_READ, rotationassignments: P.ROTATION_READ,
  guardattendancerecords: P.GUARD_ATTENDANCE_READ, guardmonthlyhours: P.GUARD_ATTENDANCE_READ, guardshifts: P.GUARD_ATTENDANCE_READ,
  staff_attendance_v2: P.STAFF_ATTENDANCE_MANAGE, sosalerts: P.SOS_READ,
  guardpayrollrecords: P.GUARD_PAYROLL_READ, guardpayrollruns: P.GUARD_PAYROLL_READ, guardsitecompensations: P.GUARD_PAYROLL_READ,
  staffpayrollrecords: P.OFFICE_PAYROLL_READ, staffpayrollruns: P.OFFICE_PAYROLL_READ, staffbonus: P.OFFICE_PAYROLL_READ, staffovertimeentries: P.OFFICE_PAYROLL_READ,
  products: P.PRODUCT_READ, contacts: P.CONTACT_READ, rfqs: P.PURCHASE_READ, purchaseorders: P.PURCHASE_READ, goodsreceipts: P.PURCHASE_READ, supplierinvoices: P.PURCHASE_READ,
  vehicles: P.FLEET_READ, drivers: P.FLEET_READ, vehicleassignments: P.FLEET_READ, vehicledocuments: P.FLEET_READ, vehiclemaintenances: P.FLEET_READ, fuellogs: P.FLEET_READ,
  proformas: P.SERVICE_READ, users: P.USER_READ, auditlogs: P.AUDIT_READ,
};

/**
 * `permissions` are the user's effective ones. When an administrator denied a
 * module to this user, the assistant must not be a way around it: a permission
 * the role normally has but this user does not closes the collection.
 */
export function isCollectionAllowed(role: UserRole, collection: string, permissions?: readonly string[]): boolean {
  if (!allowedCollectionsFor(role, permissions).includes(collection)) return false;
  if (permissions?.includes(P.ACCESS_CUSTOM)) return true;
  const needed = READ_PERMISSION[collection];
  if (!needed || !permissions || permissions.includes(needed)) return true;
  return !(computeEffectivePermissions({ role } as any) as readonly string[]).includes(needed);
}

/** Names used to recognise a person, site or client in a question. Read-only, same access rules. */
export async function readNames(role: UserRole, permissions: readonly string[] | undefined, collection: string, fields: string[]): Promise<Record<string, any>[]> {
  if (!isCollectionAllowed(role, collection, permissions) || !mongoose.connection.db) return [];
  return mongoose.connection.db.collection(collection).find({}, { projection: Object.fromEntries(fields.map((f) => [f, 1])), maxTimeMS: QUERY_LIMITS.maxTimeMs }).limit(5000).toArray();
}

function assertCollectionAllowed(role: UserRole, collection: unknown, permissions?: readonly string[]): string {
  if (typeof collection !== 'string' || !collection.trim()) {
    throw ApiError.badRequest('A collection name is required');
  }
  const name = collection.trim();
  if (!/^[a-z0-9_]+$/i.test(name)) {
    throw ApiError.badRequest(`Invalid collection name '${name}'`);
  }
  if (!isCollectionAllowed(role, name, permissions)) {
    throw ApiError.forbidden(
      `Your account is not allowed to read '${name}' with the assistant`,
    );
  }
  return name;
}

/** Rejects write operators anywhere in the pipeline document tree. */
function assertNoForbiddenOperators(node: unknown): void {
  if (Array.isArray(node)) {
    node.forEach(assertNoForbiddenOperators);
    return;
  }
  if (node && typeof node === 'object') {
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      if (FORBIDDEN_OPERATORS.has(key)) {
        throw ApiError.badRequest(`Query operator ${key} is not allowed (read-only assistant)`);
      }
      assertNoForbiddenOperators(value);
    }
  }
}

function assertStage(stage: unknown, role: UserRole, permissions?: readonly string[]): Record<string, unknown> {
  if (!stage || typeof stage !== 'object' || Array.isArray(stage)) {
    throw ApiError.badRequest('Every pipeline stage must be an object');
  }
  const record = stage as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== 1) {
    throw ApiError.badRequest('Every pipeline stage must contain exactly one operator');
  }
  const operator = keys[0];
  if (!ALLOWED_STAGES.has(operator)) {
    throw ApiError.badRequest(`Stage ${operator} is not allowed (read-only assistant)`);
  }
  assertNoForbiddenOperators(record[operator]);

  if (operator === '$lookup') {
    const lookup = record.$lookup as Record<string, unknown> | undefined;
    if (!lookup || typeof lookup !== 'object') {
      throw ApiError.badRequest('$lookup requires an object value');
    }
    if (lookup.from !== undefined) assertCollectionAllowed(role, lookup.from, permissions);
    if (Array.isArray(lookup.pipeline)) validatePipelineStages(lookup.pipeline, role, permissions);
  }

  if (operator === '$facet') {
    const facet = record.$facet as Record<string, unknown> | undefined;
    if (!facet || typeof facet !== 'object') {
      throw ApiError.badRequest('$facet requires an object value');
    }
    for (const sub of Object.values(facet)) validatePipelineStages(sub, role, permissions);
  }

  return record;
}

function validatePipelineStages(raw: unknown, role: UserRole, permissions?: readonly string[]): Record<string, unknown>[] {
  if (raw === null || raw === undefined) return [];
  if (!Array.isArray(raw)) {
    throw ApiError.badRequest('`pipeline` must be an array of aggregation stages');
  }
  if (raw.length > QUERY_LIMITS.maxStages) {
    throw ApiError.badRequest(
      `The query is too long (${raw.length} stages); at most ${QUERY_LIMITS.maxStages} are allowed`,
    );
  }
  return raw.map((stage) => assertStage(stage, role, permissions));
}

/**
 * Validates a pipeline and returns the exact stages that will be executed.
 * Any `$limit` is clamped and, when no bound exists, a safety `$limit` is
 * appended so a group/sort can never scan and return the whole database.
 */
export function validatePipeline(
  role: UserRole,
  collection: string,
  rawPipeline: unknown,
  permissions?: readonly string[],
): Record<string, unknown>[] {
  const name = assertCollectionAllowed(role, collection, permissions);
  const stages = validatePipelineStages(rawPipeline, role, permissions).map((stage) => {
    if (Object.prototype.hasOwnProperty.call(stage, '$limit')) {
      const requested = Number((stage.$limit as Record<string, unknown>) ?? 0);
      const safe = Number.isFinite(requested) && requested > 0
        ? Math.min(Math.floor(requested), QUERY_LIMITS.maxLimit)
        : QUERY_LIMITS.maxLimit;
      return { $limit: safe };
    }
    return stage;
  });

  void name;
  const hasBound = stages.some(
    (stage) => Object.prototype.hasOwnProperty.call(stage, '$limit')
      || Object.prototype.hasOwnProperty.call(stage, '$count'),
  );
  if (!hasBound) stages.push({ $limit: QUERY_LIMITS.maxLimit });
  return stages;
}

const isObjectId = (value: unknown): value is mongoose.Types.ObjectId =>
  value instanceof mongoose.Types.ObjectId;

function serializeValue(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return null;
  if (isObjectId(value)) return value.toHexString();
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') {
    return value.length > QUERY_LIMITS.maxStringChars
      ? `${value.slice(0, QUERY_LIMITS.maxStringChars)}…`
      : value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'bigint') return value.toString();
  if (Buffer.isBuffer(value)) return '[binary]';
  if (Array.isArray(value)) {
    if (depth >= 2) return `[${value.length} items]`;
    const head = value.slice(0, QUERY_LIMITS.maxArrayItems).map((item) => serializeValue(item, depth + 1));
    return value.length > QUERY_LIMITS.maxArrayItems ? [...head, `…${value.length - QUERY_LIMITS.maxArrayItems} more`] : head;
  }
  if (typeof value === 'object') {
    if (depth >= 3) return '[object]';
    const out: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      const lower = key.toLowerCase();
      if (lower === '__v' || lower === '_bsontype') continue;
      if (SENSITIVE_FIELD_NAMES.has(lower)) continue;
      out[key] = serializeValue(nested, depth + 1);
    }
    return out;
  }
  return String(value);
}

export interface QueryResult {
  collection: string;
  rows: Record<string, unknown>[];
  rowCount: number;
  truncated: boolean;
}

/** Runs the validated pipeline and returns a small, serializable result. */
export async function runReadOnlyQuery(
  role: UserRole,
  collection: string,
  rawPipeline: unknown,
  options: { permissions?: readonly string[]; maxResultChars?: number } = {},
): Promise<QueryResult> {
  const stages = validatePipeline(role, collection, rawPipeline, options.permissions);
  // A salary also sits on the employee record itself; it needs the contracts topic.
  const noSalary = !!options.permissions?.includes(P.ACCESS_CUSTOM) && !options.permissions.includes(P.ASSISTANT_CONTRACTS);
  if (noSalary && /\bsalary\b/i.test(JSON.stringify(stages)) && !options.permissions!.includes(P.ASSISTANT_PAYROLL)) {
    throw ApiError.forbidden('Your account is not allowed to read salaries with the assistant');
  }
  const maxChars = options.maxResultChars ?? QUERY_LIMITS.maxResultChars;
  const db = mongoose.connection.db;
  if (!db) throw ApiError.internal('Database connection is not ready');

  const raw = (await db
    .collection(collection)
    .aggregate(stages, { maxTimeMS: QUERY_LIMITS.maxTimeMs, allowDiskUse: false })
    .toArray()) as Record<string, unknown>[];

  let rows = raw
    .slice(0, QUERY_LIMITS.maxRows)
    .map((row) => serializeValue(row) as Record<string, unknown>)
    .map((row) => { if (noSalary && collection === 'employees') delete row.salary; return row; });
  let truncated = raw.length > QUERY_LIMITS.maxRows;

  // Hard character budget: drop rows until the payload fits the prompt.
  while (rows.length > 1 && JSON.stringify(rows).length > maxChars) {
    rows = rows.slice(0, Math.max(1, Math.floor(rows.length / 2)));
    truncated = true;
  }

  return { collection, rows, rowCount: raw.length, truncated };
}
