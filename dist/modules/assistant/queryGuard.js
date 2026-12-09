"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.QUERY_LIMITS = void 0;
exports.allowedCollectionsFor = allowedCollectionsFor;
exports.isCollectionAllowed = isCollectionAllowed;
exports.validatePipeline = validatePipeline;
exports.runReadOnlyQuery = runReadOnlyQuery;
const mongoose_1 = __importDefault(require("mongoose"));
const ApiError_1 = require("../../common/ApiError");
const types_1 = require("../../types");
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
exports.QUERY_LIMITS = {
    maxStages: 12,
    maxLimit: 200,
    maxRows: 50,
    maxArrayItems: 10,
    maxStringChars: 200,
    maxResultChars: 8000,
    maxTimeMs: 5000,
};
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
];
const ORG_COLLECTIONS = [
    'companies',
    'sites',
    'sitenotes',
    'site_price_history',
    'serviceroles',
];
const OPS_COLLECTIONS = [
    'guardattendancerecords',
    'guardshifts',
    'guardpatrolscans',
    'guardmonthlyhours',
    'guardsitecompensations',
    'shiftassignments',
    'shifttemplates',
    'sosalerts',
];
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
];
const PURCHASING_COLLECTIONS = [
    'products',
    'rfqs',
    'purchaseorders',
    'goodsreceipts',
    'contacts',
    'purchasesettings',
    'supplierinvoices',
    'journalentries',
];
const FLEET_COLLECTIONS = [
    'vehicles',
    'drivers',
    'vehicleassignments',
    'vehicledocuments',
    'vehiclemaintenances',
];
const MARKETING_COLLECTIONS = [
    'proformacompanies',
    'proformasites',
    'proformasequences',
    'proformas',
];
const ADMIN_COLLECTIONS = [
    'users',
    'auditlogs',
    'organizations',
    'fileattachments',
    'notifications',
];
const ALL_COLLECTIONS = [
    ...HR_COLLECTIONS,
    ...ORG_COLLECTIONS,
    ...OPS_COLLECTIONS,
    ...PAYROLL_COLLECTIONS,
    ...PURCHASING_COLLECTIONS,
    ...FLEET_COLLECTIONS,
    ...MARKETING_COLLECTIONS,
    ...ADMIN_COLLECTIONS,
];
/**
 * Role → collections. Mirrors the report scopes in
 * `src/modules/reports2/reportScopes.ts`: nobody gets more than their role can
 * already read elsewhere in the app, and GUARD gets nothing.
 */
const ROLE_SCOPE = {
    [types_1.UserRole.SUPER_ADMIN]: 'all',
    [types_1.UserRole.SYSTEM_ADMIN]: 'all',
    [types_1.UserRole.CEO]: [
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
    [types_1.UserRole.HR_ADMIN]: [
        ...HR_COLLECTIONS,
        ...ORG_COLLECTIONS,
        ...OPS_COLLECTIONS,
        'users',
        'organizations',
        'fileattachments',
        'notifications',
    ],
    [types_1.UserRole.FINANCE_OFFICER]: [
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
    [types_1.UserRole.OPERATIONS]: [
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
    [types_1.UserRole.HEAD]: [
        ...PAYROLL_COLLECTIONS,
        ...HR_COLLECTIONS,
        ...ORG_COLLECTIONS,
        ...OPS_COLLECTIONS,
        'users',
        'auditlogs',
        'notifications',
    ],
    [types_1.UserRole.GUARD]: [],
};
function allowedCollectionsFor(role) {
    const scope = ROLE_SCOPE[role];
    if (scope === 'all')
        return [...ALL_COLLECTIONS];
    return [...scope];
}
function isCollectionAllowed(role, collection) {
    return allowedCollectionsFor(role).includes(collection);
}
function assertCollectionAllowed(role, collection) {
    if (typeof collection !== 'string' || !collection.trim()) {
        throw ApiError_1.ApiError.badRequest('A collection name is required');
    }
    const name = collection.trim();
    if (!/^[a-z0-9_]+$/i.test(name)) {
        throw ApiError_1.ApiError.badRequest(`Invalid collection name '${name}'`);
    }
    if (!isCollectionAllowed(role, name)) {
        throw ApiError_1.ApiError.forbidden(`Your role is not allowed to read '${name}' with the assistant`);
    }
    return name;
}
/** Rejects write operators anywhere in the pipeline document tree. */
function assertNoForbiddenOperators(node) {
    if (Array.isArray(node)) {
        node.forEach(assertNoForbiddenOperators);
        return;
    }
    if (node && typeof node === 'object') {
        for (const [key, value] of Object.entries(node)) {
            if (FORBIDDEN_OPERATORS.has(key)) {
                throw ApiError_1.ApiError.badRequest(`Query operator ${key} is not allowed (read-only assistant)`);
            }
            assertNoForbiddenOperators(value);
        }
    }
}
function assertStage(stage, role) {
    if (!stage || typeof stage !== 'object' || Array.isArray(stage)) {
        throw ApiError_1.ApiError.badRequest('Every pipeline stage must be an object');
    }
    const record = stage;
    const keys = Object.keys(record);
    if (keys.length !== 1) {
        throw ApiError_1.ApiError.badRequest('Every pipeline stage must contain exactly one operator');
    }
    const operator = keys[0];
    if (!ALLOWED_STAGES.has(operator)) {
        throw ApiError_1.ApiError.badRequest(`Stage ${operator} is not allowed (read-only assistant)`);
    }
    assertNoForbiddenOperators(record[operator]);
    if (operator === '$lookup') {
        const lookup = record.$lookup;
        if (!lookup || typeof lookup !== 'object') {
            throw ApiError_1.ApiError.badRequest('$lookup requires an object value');
        }
        if (lookup.from !== undefined)
            assertCollectionAllowed(role, lookup.from);
        if (Array.isArray(lookup.pipeline))
            validatePipelineStages(lookup.pipeline, role);
    }
    if (operator === '$facet') {
        const facet = record.$facet;
        if (!facet || typeof facet !== 'object') {
            throw ApiError_1.ApiError.badRequest('$facet requires an object value');
        }
        for (const sub of Object.values(facet))
            validatePipelineStages(sub, role);
    }
    return record;
}
function validatePipelineStages(raw, role) {
    if (raw === null || raw === undefined)
        return [];
    if (!Array.isArray(raw)) {
        throw ApiError_1.ApiError.badRequest('`pipeline` must be an array of aggregation stages');
    }
    if (raw.length > exports.QUERY_LIMITS.maxStages) {
        throw ApiError_1.ApiError.badRequest(`The query is too long (${raw.length} stages); at most ${exports.QUERY_LIMITS.maxStages} are allowed`);
    }
    return raw.map((stage) => assertStage(stage, role));
}
/**
 * Validates a pipeline and returns the exact stages that will be executed.
 * Any `$limit` is clamped and, when no bound exists, a safety `$limit` is
 * appended so a group/sort can never scan and return the whole database.
 */
function validatePipeline(role, collection, rawPipeline) {
    const name = assertCollectionAllowed(role, collection);
    const stages = validatePipelineStages(rawPipeline, role).map((stage) => {
        if (Object.prototype.hasOwnProperty.call(stage, '$limit')) {
            const requested = Number(stage.$limit ?? 0);
            const safe = Number.isFinite(requested) && requested > 0
                ? Math.min(Math.floor(requested), exports.QUERY_LIMITS.maxLimit)
                : exports.QUERY_LIMITS.maxLimit;
            return { $limit: safe };
        }
        return stage;
    });
    void name;
    const hasBound = stages.some((stage) => Object.prototype.hasOwnProperty.call(stage, '$limit')
        || Object.prototype.hasOwnProperty.call(stage, '$count'));
    if (!hasBound)
        stages.push({ $limit: exports.QUERY_LIMITS.maxLimit });
    return stages;
}
const isObjectId = (value) => value instanceof mongoose_1.default.Types.ObjectId;
function serializeValue(value, depth = 0) {
    if (value === null || value === undefined)
        return null;
    if (isObjectId(value))
        return value.toHexString();
    if (value instanceof Date)
        return value.toISOString();
    if (typeof value === 'string') {
        return value.length > exports.QUERY_LIMITS.maxStringChars
            ? `${value.slice(0, exports.QUERY_LIMITS.maxStringChars)}…`
            : value;
    }
    if (typeof value === 'number' || typeof value === 'boolean')
        return value;
    if (typeof value === 'bigint')
        return value.toString();
    if (Buffer.isBuffer(value))
        return '[binary]';
    if (Array.isArray(value)) {
        if (depth >= 2)
            return `[${value.length} items]`;
        const head = value.slice(0, exports.QUERY_LIMITS.maxArrayItems).map((item) => serializeValue(item, depth + 1));
        return value.length > exports.QUERY_LIMITS.maxArrayItems ? [...head, `…${value.length - exports.QUERY_LIMITS.maxArrayItems} more`] : head;
    }
    if (typeof value === 'object') {
        if (depth >= 3)
            return '[object]';
        const out = {};
        for (const [key, nested] of Object.entries(value)) {
            const lower = key.toLowerCase();
            if (lower === '__v' || lower === '_bsontype')
                continue;
            if (SENSITIVE_FIELD_NAMES.has(lower))
                continue;
            out[key] = serializeValue(nested, depth + 1);
        }
        return out;
    }
    return String(value);
}
/** Runs the validated pipeline and returns a small, serializable result. */
async function runReadOnlyQuery(role, collection, rawPipeline) {
    const stages = validatePipeline(role, collection, rawPipeline);
    const db = mongoose_1.default.connection.db;
    if (!db)
        throw ApiError_1.ApiError.internal('Database connection is not ready');
    const raw = (await db
        .collection(collection)
        .aggregate(stages, { maxTimeMS: exports.QUERY_LIMITS.maxTimeMs, allowDiskUse: false })
        .toArray());
    let rows = raw
        .slice(0, exports.QUERY_LIMITS.maxRows)
        .map((row) => serializeValue(row));
    let truncated = raw.length > exports.QUERY_LIMITS.maxRows;
    // Hard character budget: drop rows until the payload fits the prompt.
    while (rows.length > 1 && JSON.stringify(rows).length > exports.QUERY_LIMITS.maxResultChars) {
        rows = rows.slice(0, Math.max(1, Math.floor(rows.length / 2)));
        truncated = true;
    }
    return { collection, rows, rowCount: raw.length, truncated };
}
//# sourceMappingURL=queryGuard.js.map