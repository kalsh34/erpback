"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.getCatalog = getCatalog;
exports.catalogPromptFor = catalogPromptFor;
exports.catalogEntry = catalogEntry;
exports.catalogCollections = catalogCollections;
const mongoose_1 = __importDefault(require("mongoose"));
const queryGuard_1 = require("./queryGuard");
const DESCRIPTIONS = {
    employees: 'Master record for every person on the payroll — guards and office staff. `category`: GUARD | OFFICE_STAFF; `status`: ACTIVE | INACTIVE | TERMINATED | ON_LEAVE | CONTRACTED. Keyed by employeeCode.',
    contracts: 'Employment contracts, one or more per employee. `status`: ACTIVE | EXPIRED | TERMINATED. Holds salary/position and start/end dates; `employeeId` refs employees.',
    guarantors: 'Guarantor records attached to an employee (contact details, relationship, documents).',
    guardprofiles: 'Extra profile data for employees whose category is GUARD (rank/tier, issued equipment, guard-specific fields). `employeeId` refs employees.',
    primarysiteassignments: 'Which site each guard is primarily assigned to. `employeeId` refs employees, `siteId` refs sites, `isActive` marks the current assignment.',
    salary_history: 'Historical salary figures per employee (append-only trail used for retro pay and audits). `employeeId` refs employees.',
    positions: 'Job positions/titles catalog.',
    departments: 'Departments catalog.',
    paygrades: 'Pay grade / salary scale catalog.',
    performances: 'Employee performance reviews and scores.',
    candidates: 'Recruitment candidates (pre-hire pipeline).',
    rotations: 'Shift rotation plans for guard sites (generated schedules, approval state).',
    rotationassignments: 'Individual guard placements inside a rotation. Refs rotations, employees, sites.',
    employeedeductions: 'Per-employee recurring deductions (loans, advances, penalties) applied during payroll.',
    staff_attendance_v2: 'Office staff daily attendance entries (check-in/out, hours worked).',
    companies: 'Clients / companies the security service is provided to. `status`: ACTIVE | INACTIVE.',
    sites: 'Client sites (posts) where guards work. `status`: ACTIVE | INACTIVE | SUSPENDED. `companyId` refs companies; `siteCode` is the short code (e.g. VSP-T10).',
    sitenotes: 'Operational notes recorded against a site.',
    site_price_history: 'Historical service prices per site (what the client is charged).',
    serviceroles: 'Service-role catalog used in proformas (e.g. Guard, Site Leader) with monthly rates.',
    guardattendancerecords: 'Guard attendance per guard per site per day: hours worked, shift, source, approval state. `employeeId` refs employees, `siteId` refs sites.',
    guardshifts: 'Scheduled guard shifts (planned start/end, site, guard).',
    guardpatrolscans: 'QR patrol scan events recorded by guards at site checkpoints.',
    guardmonthlyhours: 'Monthly hour totals per guard (normal hours, holiday/Sunday hours, absences). Computed from attendance; the payroll engine reads it.',
    guardsitecompensations: 'Five pay tiers per site for guards: GUARD_MALE, GUARD_FEMALE, SITE_LEADER, SHIFT_LEADER, SUPERVISOR. Holds the agreed monthly amount, the structural-hour divisors and (with `rateMode: "MANUAL"`) the entered normal/OT hourly rates. Transport is not stored: it is normal hours × basic hourly rate × `transportMultiplier` (0.25).',
    shiftassignments: 'Assignments of staff/guards to shift templates on given dates.',
    shifttemplates: 'Reusable shift definitions (name, start time, duration).',
    sosalerts: 'Emergency SOS alerts raised by guards. `status` shows open/acknowledged/resolved; `siteId` refs sites.',
    guardpayrollrecords: 'One payroll line per guard per payroll run: hours, normal/Sunday/OT pay, transport, gross, pension, tax, netPay, status. `runId` refs guardpayrollruns, `employeeId` refs employees.',
    guardpayrollruns: 'Guard payroll runs, one per month. `periodKey` is "YYYY-MM" (e.g. "2026-12"); `status`: DRAFT | CALCULATED | SUBMITTED | CHECKED | APPROVED | PAID. Totals are stored on the run.',
    guardpayrollconfigs: 'Guard payroll settings (tax/pension bases, standard hours, Sunday structural hours, transport percentage).',
    staffpayrollrecords: 'One payroll line per office staff member per run: basic, allowances, deductions, gross, tax, pension, netPay, status. `runId` refs staffpayrollruns.',
    staffpayrollruns: 'Office staff payroll runs, one per month (`periodKey` "YYYY-MM").',
    staffbonus: 'Bonus payments for office staff (per employee, per period).',
    staffovertimeentries: 'Approved overtime entries for office staff (hours and rate applied).',
    taxbrackets: 'Income tax brackets (effective-date ranges, rates, thresholds) used by payroll.',
    pensionrules: 'Pension contribution rules (employee/employer rates, base, effective dates).',
    products: 'Products / materials catalog for purchasing.',
    rfqs: 'Requests for quotation sent to suppliers.',
    purchaseorders: 'Purchase orders sent to suppliers, with line items and status.',
    goodsreceipts: 'Goods receipt notes (delivered items against a purchase order).',
    contacts: 'Suppliers and other business contacts.',
    purchasesettings: 'Purchasing module settings.',
    supplierinvoices: 'Supplier bills / invoices and their payment status.',
    journalentries: 'Accounting journal entries (debits, credits, account codes).',
    vehicles: 'Fleet vehicle register (plate, type, status, odometer).',
    drivers: 'Fleet drivers.',
    vehicleassignments: 'Vehicle-to-driver/site assignments over time.',
    vehicledocuments: 'Vehicle documents (insurance, registration, inspection) with expiry dates.',
    vehiclemaintenances: 'Vehicle maintenance/service records and costs.',
    proformacompanies: 'Client companies registered specifically for issuing proformas.',
    proformasites: 'Sites belonging to a proforma company.',
    proformasequences: 'Numbering sequences for proforma documents.',
    proformas: 'Issued proforma / quotation documents with line items and totals.',
    users: 'Application login accounts (not the same as employees). `isActive` marks an enabled account, `role` is the system role, `lastLogin` the last sign-in. `employeeId` links to employees when the account belongs to a staff member.',
    auditlogs: 'Audit trail: `action`, `entity`, `userId`, `createdAt` and old/new values for every tracked change.',
    organizations: 'Organization-level settings (single row for the company).',
    fileattachments: 'Uploaded file metadata linked to entities.',
    notifications: 'In-app notifications per user (`userId`, `read`, `createdAt`).',
};
let cache = null;
function fieldInfo(path, schemaType) {
    const type = schemaType?.instance ? String(schemaType.instance) : 'Mixed';
    const enumValues = Array.isArray(schemaType?.enumValues) && schemaType.enumValues.length
        ? schemaType.enumValues.map(String)
        : undefined;
    return enumValues ? { path, type, values: enumValues } : { path, type };
}
function buildCatalog() {
    const catalog = new Map();
    for (const [collection, description] of Object.entries(DESCRIPTIONS)) {
        catalog.set(collection, { collection, description, fields: [] });
    }
    for (const modelName of mongoose_1.default.modelNames()) {
        const model = mongoose_1.default.model(modelName);
        const collection = model.collection.collectionName;
        const fields = [];
        model.schema.eachPath((path, schemaType) => {
            if (path === '__v' || path === 'updatedAt')
                return;
            fields.push(fieldInfo(path, schemaType));
        });
        const existing = catalog.get(collection);
        catalog.set(collection, {
            collection,
            description: existing?.description ?? `Documents stored by the ${modelName} model.`,
            model: modelName,
            fields,
        });
    }
    return catalog;
}
function getCatalog() {
    if (!cache)
        cache = buildCatalog();
    return cache;
}
/**
 * Field lists are the expensive part of the prompt, and providers on free tiers
 * cap tokens per minute (Groq: 8k TPM). So only the collections that plausibly
 * match the question get their fields inlined; every other allowed collection is
 * still named, so the model knows it exists and can query it if needed.
 */
const CORE_COLLECTIONS = [
    'users',
    'employees',
    'sites',
    'companies',
    'guardpayrollrecords',
    'guardpayrollruns',
];
const MAX_DETAILED_COLLECTIONS = 8;
const MAX_FIELDS_PER_COLLECTION = 10;
const STOP_WORDS = new Set([
    'the', 'and', 'for', 'how', 'many', 'much', 'what', 'which', 'who', 'are', 'was', 'were',
    'has', 'have', 'had', 'does', 'did', 'can', 'you', 'our', 'their', 'his', 'her', 'its',
    'there', 'this', 'that', 'these', 'those', 'from', 'with', 'into', 'per', 'all', 'any',
    'total', 'count', 'number', 'show', 'list', 'give', 'tell', 'about', 'currently', 'current',
    'please', 'want', 'know', 'get', 'top', 'most', 'least', 'latest', 'last', 'recent', 'now',
    'month', 'year', 'day', 'today', 'yesterday', 'between', 'than', 'over', 'under', 'each',
]);
function searchWords(text) {
    return String(text ?? '')
        .toLowerCase()
        .split(/[^a-z0-9_]+/)
        .filter((word) => word.length > 2 && !STOP_WORDS.has(word));
}
const stem = (word) => word.replace(/s$/, '');
function relevanceScore(entry, questionWords) {
    const nameWords = new Set(searchWords(entry.collection).map(stem));
    const descriptionWords = new Set(searchWords(entry.description).map(stem));
    let score = 0;
    for (const word of questionWords) {
        const target = stem(word);
        for (const nameWord of nameWords) {
            if (nameWord === target)
                score += 4;
            else if (nameWord.length > 3 && target.length > 3 && (nameWord.includes(target) || target.includes(nameWord)))
                score += 2;
        }
        if (descriptionWords.has(target))
            score += 1;
    }
    return score;
}
function renderEntry(entry) {
    const fields = entry.fields
        .filter((field) => field.path !== 'createdAt')
        .slice(0, MAX_FIELDS_PER_COLLECTION)
        .map((field) => (field.values?.length ? `${field.path}(${field.values.join('|')})` : field.path));
    const fieldLine = fields.length ? `\n    fields: ${fields.join(', ')}` : '';
    return `- ${entry.collection}: ${entry.description}${fieldLine}`;
}
/** Question-relevant, role-scoped catalog used in the system prompt. */
function catalogPromptFor(role, question) {
    const catalog = getCatalog();
    const allowed = (0, queryGuard_1.allowedCollectionsFor)(role).filter((name) => catalog.has(name)).sort();
    const questionWords = searchWords(question);
    const ranked = allowed
        .map((name) => ({ name, score: relevanceScore(catalog.get(name), questionWords) }))
        .sort((a, b) => b.score - a.score);
    const detailed = new Set(ranked.filter((item) => item.score > 0).slice(0, MAX_DETAILED_COLLECTIONS).map((item) => item.name));
    for (const core of CORE_COLLECTIONS) {
        if (allowed.includes(core))
            detailed.add(core);
    }
    const detailedLines = [...detailed].sort().map((name) => renderEntry(catalog.get(name))).join('\n');
    const remaining = allowed.filter((name) => !detailed.has(name));
    const remainingLine = remaining.length
        ? `\n\nOTHER COLLECTIONS YOU MAY ALSO QUERY (names only; query them only if the question is about them):\n${remaining.join(', ')}`
        : '';
    return `${detailedLines}${remainingLine}`;
}
function catalogEntry(collection) {
    return getCatalog().get(collection);
}
function catalogCollections() {
    return [...getCatalog().keys()].sort();
}
//# sourceMappingURL=dataCatalog.js.map