// ============================================================
// Vital Security PLC — Payroll System — Shared Types
// ============================================================

export enum UserRole {
  SUPER_ADMIN = 'SUPER_ADMIN',
  SYSTEM_ADMIN = 'SYSTEM_ADMIN',
  HR_ADMIN = 'HR_ADMIN',
  FINANCE_OFFICER = 'FINANCE_OFFICER',
  OPERATIONS = 'OPERATIONS',
  GUARD = 'GUARD',
  HEAD = 'HEAD',
  CEO = 'CEO',
}

export enum EmployeeCategory {
  GUARD = 'GUARD',
  OFFICE_STAFF = 'OFFICE_STAFF',
}

export enum EmployeeStatus {
  ACTIVE = 'ACTIVE',
  INACTIVE = 'INACTIVE',
  TERMINATED = 'TERMINATED',
  ON_LEAVE = 'ON_LEAVE',
  CONTRACTED = 'CONTRACTED',
}

export enum Gender {
  MALE = 'MALE',
  FEMALE = 'FEMALE',
}

export enum GuardPosition {
  GUARD = 'GUARD',
  SITE_LEADER = 'SITE_LEADER',
  SHIFT_LEADER = 'SHIFT_LEADER',
  SUPERVISOR = 'SUPERVISOR',
}

export enum EmploymentType {
  PERMANENT = 'PERMANENT',
  CONTRACT = 'CONTRACT',
  TEMPORARY = 'TEMPORARY',
}

export enum SiteType {
  COMMERCIAL = 'COMMERCIAL',
  RESIDENTIAL = 'RESIDENTIAL',
  INDUSTRIAL = 'INDUSTRIAL',
  GOVERNMENT = 'GOVERNMENT',
}

export enum SiteStatus {
  ACTIVE = 'ACTIVE',
  INACTIVE = 'INACTIVE',
  SUSPENDED = 'SUSPENDED',
}

export enum CompanyStatus {
  ACTIVE = 'ACTIVE',
  INACTIVE = 'INACTIVE',
}

export enum PayrollRecordStatus {
  DRAFT = 'DRAFT',
  CALCULATED = 'CALCULATED',
  SUBMITTED = 'SUBMITTED',
  CHECKED = 'CHECKED',
  APPROVED = 'APPROVED',
  PAYMENT_PROCESSING = 'PAYMENT_PROCESSING',
  PAID = 'PAID',
  RETURNED = 'RETURNED',
  CANCELLED = 'CANCELLED',
}

export enum AttendanceSource {
  SYSTEM = 'SYSTEM',
  SELF_CLOCK = 'SELF_CLOCK',
  OPERATIONS_EDIT = 'OPERATIONS_EDIT',
  HR_MANUAL = 'HR_MANUAL',
  MANUAL_ENTRY = 'MANUAL_ENTRY',
  ROTATION = 'ROTATION',
}

/** Lifecycle of a guard attendance row: VOID is a controlled correction, never a hard delete. */
export enum GuardAttendanceStatus {
  ACTIVE = 'ACTIVE',
  VOID = 'VOID',
}

export enum ShiftAssignmentSource {
  MANUAL = 'MANUAL',
  ROTATION = 'ROTATION',
}

export enum RotationStatus {
  DRAFT = 'DRAFT',
  ACTIVE = 'ACTIVE',
  PAUSED = 'PAUSED',
  ARCHIVED = 'ARCHIVED',
}

// --- Guard Rotation & Scheduling lifecycle (constraint engine) ---
export enum RotationLifecycle {
  DRAFT = 'DRAFT',
  GENERATING = 'GENERATING',
  GENERATED = 'GENERATED',
  REVIEW = 'REVIEW',
  APPROVED = 'APPROVED',
  PUBLISHED = 'PUBLISHED',
  ACTIVE = 'ACTIVE',
  COMPLETED = 'COMPLETED',
  CANCELLED = 'CANCELLED',
  ARCHIVED = 'ARCHIVED',
}

export enum RotationGuardStatus {
  ACTIVE = 'ACTIVE',
  PAUSED = 'PAUSED',
  REMOVED = 'REMOVED',
}

export enum StaffAttendanceStatus {
  PRESENT = 'PRESENT',
  ABSENT = 'ABSENT',
  PAID_LEAVE = 'PAID_LEAVE',
  UNPAID_LEAVE = 'UNPAID_LEAVE',
  SICK_LEAVE = 'SICK_LEAVE',
  HALF_DAY = 'HALF_DAY',
  HOLIDAY = 'HOLIDAY',
  WEEKEND = 'WEEKEND',
}

export enum PaymentMethod {
  BANK_TRANSFER = 'BANK_TRANSFER',
  CASH = 'CASH',
}

export enum EmployeeDeductionType {
  LOAN = 'LOAN',
  ADVANCE = 'ADVANCE',
  PENALTY = 'PENALTY',
  OTHER = 'OTHER',
}

export enum DeductionStatus {
  ACTIVE = 'ACTIVE',
  COMPLETED = 'COMPLETED',
  CANCELLED = 'CANCELLED',
}

export enum PensionTaxBase {
  NORMAL_SALARY_ONLY = 'NORMAL_SALARY_ONLY',
  GROSS_PAY = 'GROSS_PAY',
}

// --- Procurement & Purchasing Enums ---
export enum RFQStatus {
  DRAFT = 'DRAFT',
  SUBMITTED = 'SUBMITTED',
  SENT_TO_VENDOR = 'SENT_TO_VENDOR',
  QUOTATION_RECEIVED = 'QUOTATION_RECEIVED',
  UNDER_EVALUATION = 'UNDER_EVALUATION',
  APPROVED = 'APPROVED',
  REJECTED = 'REJECTED',
  CANCELLED = 'CANCELLED',
  PO_CREATED = 'PO_CREATED',
}

export enum POStatus {
  DRAFT = 'DRAFT',
  SUBMITTED = 'SUBMITTED',
  APPROVED = 'APPROVED',
  SENT_TO_VENDOR = 'SENT_TO_VENDOR',
  PARTIALLY_RECEIVED = 'PARTIALLY_RECEIVED',
  FULLY_RECEIVED = 'FULLY_RECEIVED',
  CLOSED = 'CLOSED',
  CANCELLED = 'CANCELLED',
  REJECTED = 'REJECTED',
}

export enum GRNStatus {
  DRAFT = 'DRAFT',
  CONFIRMED = 'CONFIRMED',
  CANCELLED = 'CANCELLED',
}

export enum BillStatus {
  DRAFT = 'DRAFT',
  POSTED = 'POSTED',
  PARTIALLY_PAID = 'PARTIALLY_PAID',
  PAID = 'PAID',
  CANCELLED = 'CANCELLED',
}

export enum ContactType {
  COMPANY = 'COMPANY',
  INDIVIDUAL = 'INDIVIDUAL',
}

export enum ProductType {
  STOCKABLE = 'STOCKABLE',
  CONSUMABLE = 'CONSUMABLE',
  SERVICE = 'SERVICE',
}

// --- Permission Map (for RBAC) ---

export const PERMISSIONS = {
  USER_CREATE: 'user.create',
  USER_READ: 'user.read',
  USER_UPDATE: 'user.update',
  USER_DELETE: 'user.delete',
  EMPLOYEE_CREATE: 'employee.create',
  EMPLOYEE_READ: 'employee.read',
  EMPLOYEE_UPDATE: 'employee.update',
  EMPLOYEE_DELETE: 'employee.delete',
  SITE_CREATE: 'site.create',
  SITE_READ: 'site.read',
  SITE_UPDATE: 'site.update',
  COMPANY_CREATE: 'company.create',
  COMPANY_READ: 'company.read',
  COMPANY_UPDATE: 'company.update',
  GUARD_REGISTER: 'guard.register',
  GUARD_ASSIGN_SITE: 'guard.assign-site',
  GUARD_MODIFY_HOURS: 'guard.modify-hours',
  GUARD_ATTENDANCE_READ: 'guard-attendance.read',
  GUARD_ATTENDANCE_MANAGE: 'guard-attendance.manage',
  GUARD_ATTENDANCE_FUTURE: 'guard-attendance.future',
  GUARD_ATTENDANCE_SELF: 'guard-attendance.self',
  SOS_RAISE: 'sos.raise',
  SOS_READ: 'sos.read',
  SOS_MANAGE: 'sos.manage',
  STAFF_ATTENDANCE_MANAGE: 'staff-attendance.manage',
  GUARD_PAYROLL_READ: 'guard-payroll.read',
  GUARD_PAYROLL_RATES: 'guard-payroll.rates',
  GUARD_PAYROLL_CALCULATE: 'guard-payroll.calculate',
  GUARD_PAYROLL_CHECK: 'guard-payroll.check',
  GUARD_PAYROLL_APPROVE: 'guard-payroll.approve',
  GUARD_PAYROLL_PAY: 'guard-payroll.pay',
  GUARD_PAYROLL_RETURN: 'guard-payroll.return',
  OFFICE_PAYROLL_READ: 'office-payroll.read',
  OFFICE_PAYROLL_CREATE: 'office-payroll.create',
  OFFICE_PAYROLL_CALCULATE: 'office-payroll.calculate',
  OFFICE_PAYROLL_SUBMIT: 'office-payroll.submit',
  OFFICE_PAYROLL_CHECK: 'office-payroll.check',
  OFFICE_PAYROLL_ENTER_OT: 'office-payroll.enter-ot',
  OFFICE_PAYROLL_RETURN: 'office-payroll.return',
  OFFICE_PAYROLL_RATES: 'office-payroll.rates',
  OFFICE_PAYROLL_APPROVE: 'office-payroll.approve',
  OFFICE_PAYROLL_PAY: 'office-payroll.pay',
  REPORT_READ: 'report.read',
  AUDIT_READ: 'audit.read',
  SETTINGS_READ: 'settings.read',
  SETTINGS_UPDATE: 'settings.update',
  PAYROLL_PERIOD_READ: 'payroll-period.read',
  PAYROLL_CONFIG_MANAGE: 'payroll-config.manage',
  ORGANIZATION_READ: 'organization.read',
  ORGANIZATION_MANAGE: 'organization.manage',

  CANDIDATE_READ: 'candidate.read',
  CANDIDATE_MANAGE: 'candidate.manage',
  PERFORMANCE_READ: 'performance.read',
  PERFORMANCE_MANAGE: 'performance.manage',
  ROTATION_READ: 'rotation.read',
  ROTATION_MANAGE: 'rotation.manage',
  ROTATION_GENERATE: 'rotation.generate',
  ROTATION_APPROVE: 'rotation.approve',
  ROTATION_PUBLISH: 'rotation.publish',
  ROTATION_OVERRIDE: 'rotation.override',

  CONTRACT_READ: 'contract.read',
  CONTRACT_CREATE: 'contract.create',
  CONTRACT_UPDATE: 'contract.update',
  GUARANTOR_READ: 'guarantor.read',
  GUARANTOR_MANAGE: 'guarantor.manage',

  FLEET_READ: 'fleet.read',
  FLEET_MANAGE: 'fleet.manage',
  FLEET_ASSIGN: 'fleet.assign',
  FLEET_REPORT: 'fleet.report',
  FLEET_FUEL_MANAGE: 'fleet.fuel.manage',
  FLEET_FUEL_APPROVE: 'fleet.fuel.approve',
  FLEET_FUEL_OVERRIDE: 'fleet.fuel.override',
  FLEET_SETTINGS_MANAGE: 'fleet.settings.manage',

  // Procurement & Purchasing module
  PURCHASE_READ: 'purchase.read',
  PURCHASE_CREATE: 'purchase.create',
  PURCHASE_UPDATE: 'purchase.update',
  PURCHASE_DELETE: 'purchase.delete',
  PURCHASE_APPROVE: 'purchase.approve',
  BILL_MANAGE: 'bill.manage',
  CONTACT_READ: 'contact.read',
  CONTACT_MANAGE: 'contact.manage',
  PRODUCT_READ: 'product.read',
  PRODUCT_MANAGE: 'product.manage',
  GRN_MANAGE: 'grn.manage',

  // Marketing (Proposal & Proforma Management) — Phase A: reusable service library.
  SERVICE_READ: 'service.read',
  SERVICE_MANAGE: 'service.manage',
  // Phase C policy: approving/issuing a proforma and approving line discounts
  // are manager-only actions. They are deliberately NOT part of the `marketing`
  // module bundle, so a module grant can never confer them — they exist only
  // as explicit role defaults (see ROLE_PERMISSIONS).
  PROFORMA_ISSUE: 'proforma.issue',
  PROFORMA_DISCOUNT: 'proforma.discount',

  // AI assistant — read-only natural-language questions over the ERP data.
  // No existing route checks this value, so adding it cannot widen access.
  ASSISTANT_USE: 'assistant.use',

  // Sales & CRM. crm.manage (settings, merge, archive) is a role default only:
  // it is deliberately NOT part of the `crm` module bundle.
  CRM_READ: 'crm.read',
  CRM_WRITE: 'crm.write',
  CRM_MANAGE: 'crm.manage',

  // One permission per button. Each of these used to be hidden inside a wider
  // permission; ACCESS_SPLIT in core/access/catalog.ts says which one, so an
  // account that has not been set up action by action keeps what it had.
  EMPLOYEE_EXPORT: 'employee.export',
  EMPLOYEE_IMPORT: 'employee.import',
  EMPLOYEE_STATUS: 'employee.status',
  CONTRACT_EXPORT: 'contract.export',
  CONTRACT_DELETE: 'contract.delete',
  GUARANTOR_VERIFY: 'guarantor.verify',
  GUARANTOR_REJECT: 'guarantor.reject',
  GUARANTOR_DELETE: 'guarantor.delete',
  STAFF_ATTENDANCE_READ: 'staff-attendance.read',
  ORGANIZATION_DELETE: 'organization.delete',
  COMPANY_DELETE: 'company.delete',
  SITE_DELETE: 'site.delete',
  SITE_ERASE: 'site.erase',
  SITE_NOTE: 'site.note',
  GUARD_READ: 'guard.read',
  GUARD_ATTENDANCE_MONTHLY: 'guard-attendance.monthly',
  GUARD_ATTENDANCE_VOID: 'guard-attendance.void',
  ROTATION_DELETE: 'rotation.delete',
  ROTATION_MOVE: 'rotation.move',
  ROTATION_RUN: 'rotation.run',
  GUARD_PAYROLL_SUBMIT: 'guard-payroll.submit',
  GUARD_PAYROLL_DELETE: 'guard-payroll.delete',
  GUARD_PAYROLL_EXPORT: 'guard-payroll.export',
  GUARD_PAYROLL_SITE_RATES: 'guard-payroll.site-rates',
  OFFICE_PAYROLL_EXPORT: 'office-payroll.export',
  OFFICE_PAYROLL_BONUS: 'office-payroll.bonus',
  PAYROLL_TAX: 'payroll.tax',
  PAYROLL_DEDUCTION: 'payroll.deduction',
  PURCHASE_SUBMIT: 'purchase.submit',
  PURCHASE_SEND: 'purchase.send',
  PURCHASE_QUOTE: 'purchase.quote',
  PURCHASE_REVISE: 'purchase.revise',
  PURCHASE_CONVERT: 'purchase.convert',
  PURCHASE_SETTINGS: 'purchase.settings',
  BILL_CREATE: 'bill.create',
  BILL_POST: 'bill.post',
  BILL_PAY: 'bill.pay',
  CONTACT_DELETE: 'contact.delete',
  PRODUCT_DELETE: 'product.delete',
  FLEET_DRIVER: 'fleet.driver',
  FLEET_MAINTENANCE: 'fleet.maintenance',
  FLEET_DOCUMENT: 'fleet.document',
  FLEET_FUEL_DELETE: 'fleet.fuel.delete',
  PROFORMA_CLIENT: 'proforma.client',
  PROFORMA_ROLE: 'proforma.role',
  PROFORMA_WRITE: 'proforma.write',
  PROFORMA_STATUS: 'proforma.status',
  CRM_DEAL: 'crm.deal',
  CRM_CLOSE: 'crm.close',
  CRM_HANDOFF: 'crm.handoff',
  CRM_AGENT: 'crm.agent',
  CRM_ARCHIVE: 'crm.archive',
  CRM_SETTINGS: 'crm.settings',
  CRM_TEAM: 'crm.team',
  CRM_MARGIN: 'crm.margin',
  CRM_REPORT: 'crm.report',
  CRM_CONFIDENTIAL: 'crm.confidential',
  CRM_CONTRACT_READ: 'crm.contract.read',
  CRM_ASSIGN: 'crm.assign',
  CRM_EXPORT: 'crm.export',
  CRM_SURVEY: 'crm.survey',
  CRM_SURVEY_APPROVE: 'crm.survey.approve',
  CRM_TENDER: 'crm.tender',
  CRM_TENDER_APPROVE: 'crm.tender.approve',
  CRM_EMAIL: 'crm.email',
  CRM_CAMPAIGN: 'crm.campaign',
  CRM_CAMPAIGN_APPROVE: 'crm.campaign.approve',
  CRM_CONTRACT: 'crm.contract',
  CRM_CONTRACT_APPROVE: 'crm.contract.approve',
  /** Operations' side of a handover: accept it, send it back, finish it. */
  CRM_HANDOVER: 'crm.handover',
  REPORT_HR: 'report.hr',
  REPORT_SITES: 'report.sites',
  REPORT_GUARDS: 'report.guards',
  REPORT_GUARD_ATTENDANCE: 'report.guard-attendance',
  REPORT_STAFF_ATTENDANCE: 'report.staff-attendance',
  REPORT_PAYROLL: 'report.payroll',
  ASSISTANT_PEOPLE: 'assistant.people',
  ASSISTANT_CONTRACTS: 'assistant.contracts',
  ASSISTANT_SITES: 'assistant.sites',
  ASSISTANT_ATTENDANCE: 'assistant.attendance',
  ASSISTANT_PAYROLL: 'assistant.payroll',
  ASSISTANT_PURCHASING: 'assistant.purchasing',
  ASSISTANT_FLEET: 'assistant.fleet',
  ASSISTANT_SALES: 'assistant.sales',
  ASSISTANT_ADMIN: 'assistant.admin',
  USER_ACCESS: 'user.access',
  USER_STATUS: 'user.status',
  USER_PASSWORD: 'user.password',
  PORTAL_VIEW: 'portal.view',
  PORTAL_PAY: 'portal.pay',

  // Never granted by hand: names only, to fill the pick lists of a page the
  // account may use without opening the register behind them.
  LOOKUP_EMPLOYEES: 'lookup.employees',
  LOOKUP_GUARDS: 'lookup.guards',
  LOOKUP_SITES: 'lookup.sites',
  LOOKUP_COMPANIES: 'lookup.companies',
  LOOKUP_ORGANIZATION: 'lookup.organization',
  /** Marks an account whose access was set action by action. */
  ACCESS_CUSTOM: 'access.custom',
} as const;

export type Permission = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

/**
 * MODULE ACCESS REGISTRY — the modules an admin can grant or deny per user.
 * Each module groups the permissions that belong to it; effective user
 * permissions = role defaults + granted modules − denied modules.
 */
export const MODULE_ACCESS: { key: string; label: string; permissions: Permission[] }[] = [
  {
    key: 'procurement',
    label: 'Procurement & Purchasing',
    permissions: [
      PERMISSIONS.PURCHASE_READ,
      PERMISSIONS.PURCHASE_CREATE,
      PERMISSIONS.PURCHASE_UPDATE,
      PERMISSIONS.PURCHASE_APPROVE,
      PERMISSIONS.PURCHASE_DELETE,
      PERMISSIONS.CONTACT_READ,
      PERMISSIONS.CONTACT_MANAGE,
      PERMISSIONS.PRODUCT_READ,
      PERMISSIONS.PRODUCT_MANAGE,
      PERMISSIONS.GRN_MANAGE,
      PERMISSIONS.BILL_MANAGE,
    ],
  },
  {
    key: 'hr',
    label: 'HR & People',
    permissions: [
      PERMISSIONS.EMPLOYEE_READ,
      PERMISSIONS.EMPLOYEE_CREATE,
      PERMISSIONS.EMPLOYEE_UPDATE,
      PERMISSIONS.EMPLOYEE_DELETE,
      PERMISSIONS.GUARANTOR_READ,
      PERMISSIONS.GUARANTOR_MANAGE,
      PERMISSIONS.CONTRACT_READ,
      PERMISSIONS.CONTRACT_CREATE,
      PERMISSIONS.STAFF_ATTENDANCE_MANAGE,
      PERMISSIONS.GUARD_REGISTER,
    ],
  },
  {
    key: 'company',
    label: 'Companies & Sites',
    permissions: [PERMISSIONS.COMPANY_READ, PERMISSIONS.COMPANY_CREATE, PERMISSIONS.COMPANY_UPDATE, PERMISSIONS.SITE_READ, PERMISSIONS.SITE_CREATE, PERMISSIONS.SITE_UPDATE],
  },
  {
    key: 'operations',
    label: 'Operations & Attendance',
    permissions: [
      PERMISSIONS.GUARD_ASSIGN_SITE,
      PERMISSIONS.GUARD_MODIFY_HOURS,
      PERMISSIONS.GUARD_ATTENDANCE_READ,
      PERMISSIONS.GUARD_ATTENDANCE_MANAGE,
      PERMISSIONS.GUARD_ATTENDANCE_FUTURE,
      PERMISSIONS.GUARD_ATTENDANCE_SELF,
      PERMISSIONS.SOS_RAISE,
      PERMISSIONS.SOS_READ,
      PERMISSIONS.SOS_MANAGE,
      PERMISSIONS.ROTATION_READ,
      PERMISSIONS.ROTATION_MANAGE,
      PERMISSIONS.ROTATION_GENERATE,
      PERMISSIONS.ROTATION_APPROVE,
      PERMISSIONS.ROTATION_PUBLISH,
      PERMISSIONS.ROTATION_OVERRIDE,
    ],
  },
  {
    key: 'payroll',
    label: 'Payroll',
    permissions: [
      PERMISSIONS.GUARD_PAYROLL_READ,
      PERMISSIONS.GUARD_PAYROLL_RATES,
      PERMISSIONS.GUARD_PAYROLL_CALCULATE,
      PERMISSIONS.GUARD_PAYROLL_CHECK,
      PERMISSIONS.GUARD_PAYROLL_APPROVE,
      PERMISSIONS.GUARD_PAYROLL_PAY,
      PERMISSIONS.GUARD_PAYROLL_RETURN,
      PERMISSIONS.OFFICE_PAYROLL_READ,
      PERMISSIONS.OFFICE_PAYROLL_CREATE,
      PERMISSIONS.OFFICE_PAYROLL_CALCULATE,
      PERMISSIONS.OFFICE_PAYROLL_SUBMIT,
      PERMISSIONS.OFFICE_PAYROLL_CHECK,
      PERMISSIONS.OFFICE_PAYROLL_ENTER_OT,
      PERMISSIONS.OFFICE_PAYROLL_RETURN,
      PERMISSIONS.OFFICE_PAYROLL_RATES,
      PERMISSIONS.OFFICE_PAYROLL_APPROVE,
      PERMISSIONS.OFFICE_PAYROLL_PAY,
      PERMISSIONS.PAYROLL_PERIOD_READ,
      PERMISSIONS.PAYROLL_CONFIG_MANAGE,
    ],
  },
  { key: 'reports', label: 'Reports', permissions: [PERMISSIONS.REPORT_READ] },
  {
    key: 'administration',
    label: 'Administration',
    permissions: [
      PERMISSIONS.USER_READ,
      PERMISSIONS.USER_CREATE,
      PERMISSIONS.USER_UPDATE,
      PERMISSIONS.USER_DELETE,
      PERMISSIONS.AUDIT_READ,
      PERMISSIONS.SETTINGS_READ,
      PERMISSIONS.SETTINGS_UPDATE,
      PERMISSIONS.ORGANIZATION_READ,
      PERMISSIONS.ORGANIZATION_MANAGE,
    ],
  },
  { key: 'recruitment', label: 'Recruitment', permissions: [PERMISSIONS.CANDIDATE_READ, PERMISSIONS.CANDIDATE_MANAGE] },
  { key: 'performance', label: 'Performance', permissions: [PERMISSIONS.PERFORMANCE_READ, PERMISSIONS.PERFORMANCE_MANAGE] },
  {
    key: 'fleet',
    label: 'Fleet Management',
    permissions: [
      PERMISSIONS.FLEET_READ,
      PERMISSIONS.FLEET_MANAGE,
      PERMISSIONS.FLEET_ASSIGN,
      PERMISSIONS.FLEET_REPORT,
      PERMISSIONS.FLEET_FUEL_MANAGE,
      PERMISSIONS.FLEET_FUEL_APPROVE,
      PERMISSIONS.FLEET_FUEL_OVERRIDE,
      PERMISSIONS.FLEET_SETTINGS_MANAGE,
    ],
  },
  {
    key: 'marketing',
    label: 'Marketing & Proposals',
    permissions: [
      PERMISSIONS.SERVICE_READ,
      PERMISSIONS.SERVICE_MANAGE,
    ],
  },
  {
    key: 'crm',
    label: 'Sales & CRM',
    permissions: [PERMISSIONS.CRM_READ, PERMISSIONS.CRM_WRITE],
  },
  {
    key: 'assistant',
    label: 'AI Assistant',
    permissions: [PERMISSIONS.ASSISTANT_USE],
  },
];

export const MODULE_ACCESS_KEYS = MODULE_ACCESS.map((m) => m.key);

// --- Role -> Permission Mapping ---
// SUPER_ADMIN: can view everything, cannot modify
// HR_ADMIN: register employees (staff + guards), manage staff attendance, view everything
// FINANCE_OFFICER: full access, payroll inputs + calculations
// OPERATIONS: assign sites to guards, manage rotations
// GUARD: view own site/payroll info

export const ROLE_PERMISSIONS: Record<UserRole, Permission[]> = {
  [UserRole.SUPER_ADMIN]: [
    PERMISSIONS.ASSISTANT_USE,
    PERMISSIONS.USER_READ,
    PERMISSIONS.USER_CREATE,
    PERMISSIONS.USER_UPDATE,
    PERMISSIONS.USER_DELETE,
    PERMISSIONS.EMPLOYEE_CREATE,
    PERMISSIONS.CONTRACT_CREATE,
    PERMISSIONS.EMPLOYEE_READ,
    PERMISSIONS.EMPLOYEE_UPDATE,
    PERMISSIONS.EMPLOYEE_DELETE,
    PERMISSIONS.SITE_CREATE,
    PERMISSIONS.SITE_READ,
    PERMISSIONS.SITE_UPDATE,
    PERMISSIONS.COMPANY_CREATE,
    PERMISSIONS.COMPANY_READ,
    PERMISSIONS.COMPANY_UPDATE,
    PERMISSIONS.GUARD_REGISTER,
    PERMISSIONS.GUARD_ASSIGN_SITE,
    PERMISSIONS.GUARD_MODIFY_HOURS,
    PERMISSIONS.GUARD_ATTENDANCE_READ,
    PERMISSIONS.GUARD_ATTENDANCE_MANAGE,
    PERMISSIONS.GUARD_ATTENDANCE_FUTURE,
    PERMISSIONS.STAFF_ATTENDANCE_MANAGE,
    PERMISSIONS.GUARD_PAYROLL_READ,
    PERMISSIONS.GUARD_PAYROLL_RATES,
    PERMISSIONS.GUARD_PAYROLL_CALCULATE,
    PERMISSIONS.GUARD_PAYROLL_CHECK,
    PERMISSIONS.GUARD_PAYROLL_APPROVE,
    PERMISSIONS.GUARD_PAYROLL_PAY,
    PERMISSIONS.GUARD_PAYROLL_RETURN,
    PERMISSIONS.OFFICE_PAYROLL_READ,
    PERMISSIONS.OFFICE_PAYROLL_CREATE,
    PERMISSIONS.OFFICE_PAYROLL_CALCULATE,
    PERMISSIONS.OFFICE_PAYROLL_SUBMIT,
    PERMISSIONS.OFFICE_PAYROLL_CHECK,
    PERMISSIONS.OFFICE_PAYROLL_ENTER_OT,
    PERMISSIONS.OFFICE_PAYROLL_RETURN,
    PERMISSIONS.OFFICE_PAYROLL_RATES,
    PERMISSIONS.OFFICE_PAYROLL_APPROVE,
    PERMISSIONS.OFFICE_PAYROLL_PAY,
    PERMISSIONS.REPORT_READ,
    PERMISSIONS.AUDIT_READ,
    PERMISSIONS.SETTINGS_READ,
    PERMISSIONS.SETTINGS_UPDATE,
    PERMISSIONS.PAYROLL_PERIOD_READ,
    PERMISSIONS.PAYROLL_CONFIG_MANAGE,
    PERMISSIONS.ORGANIZATION_READ,
    PERMISSIONS.ORGANIZATION_MANAGE,

    PERMISSIONS.CANDIDATE_READ,
    PERMISSIONS.CANDIDATE_MANAGE,
    PERMISSIONS.PERFORMANCE_READ,
    PERMISSIONS.PERFORMANCE_MANAGE,
    PERMISSIONS.ROTATION_READ,
    PERMISSIONS.ROTATION_MANAGE,
    PERMISSIONS.ROTATION_GENERATE,
    PERMISSIONS.ROTATION_APPROVE,
    PERMISSIONS.ROTATION_PUBLISH,
        PERMISSIONS.CONTRACT_READ,
    PERMISSIONS.CONTRACT_UPDATE,
    PERMISSIONS.GUARANTOR_READ,
    PERMISSIONS.GUARANTOR_MANAGE,
    PERMISSIONS.ROTATION_OVERRIDE,
    PERMISSIONS.PURCHASE_READ,
    PERMISSIONS.PURCHASE_CREATE,
    PERMISSIONS.PURCHASE_UPDATE,
    PERMISSIONS.PURCHASE_APPROVE,
    PERMISSIONS.PURCHASE_DELETE,
    PERMISSIONS.CONTACT_READ,
    PERMISSIONS.CONTACT_MANAGE,
    PERMISSIONS.PRODUCT_READ,
    PERMISSIONS.PRODUCT_MANAGE,
    PERMISSIONS.GRN_MANAGE,
    PERMISSIONS.BILL_MANAGE,
    PERMISSIONS.SERVICE_READ,
    // Phase C policy: site admin is an explicitly authorized manager for
    // proforma approval/issuing and discount approval (see PROFORMA_* comment).
    PERMISSIONS.PROFORMA_ISSUE,
    PERMISSIONS.PROFORMA_DISCOUNT,
    PERMISSIONS.SOS_RAISE,
    PERMISSIONS.SOS_READ,
    PERMISSIONS.SOS_MANAGE,
  ],
  [UserRole.SYSTEM_ADMIN]: [
    PERMISSIONS.ASSISTANT_USE,
    PERMISSIONS.USER_CREATE,
    PERMISSIONS.USER_UPDATE,
    PERMISSIONS.USER_READ,
    PERMISSIONS.COMPANY_CREATE,
    PERMISSIONS.COMPANY_READ,
    PERMISSIONS.COMPANY_UPDATE,
    PERMISSIONS.EMPLOYEE_CREATE,
    PERMISSIONS.EMPLOYEE_READ,
    PERMISSIONS.EMPLOYEE_UPDATE,
    PERMISSIONS.EMPLOYEE_DELETE,
    PERMISSIONS.SETTINGS_READ,
    PERMISSIONS.SETTINGS_UPDATE,
    PERMISSIONS.ORGANIZATION_READ,
    PERMISSIONS.ORGANIZATION_MANAGE,
    PERMISSIONS.GUARD_ATTENDANCE_READ,

    PERMISSIONS.CONTRACT_READ,
    PERMISSIONS.CONTRACT_CREATE,
    PERMISSIONS.CONTRACT_UPDATE,
    PERMISSIONS.GUARANTOR_READ,
    PERMISSIONS.GUARANTOR_MANAGE,
    PERMISSIONS.AUDIT_READ,
    PERMISSIONS.PURCHASE_READ,
    PERMISSIONS.PURCHASE_CREATE,
    PERMISSIONS.PURCHASE_UPDATE,
    PERMISSIONS.PURCHASE_APPROVE,
    PERMISSIONS.PURCHASE_DELETE,
    PERMISSIONS.CONTACT_READ,
    PERMISSIONS.CONTACT_MANAGE,
    PERMISSIONS.PRODUCT_READ,
    PERMISSIONS.PRODUCT_MANAGE,
    PERMISSIONS.GRN_MANAGE,
    PERMISSIONS.BILL_MANAGE,
    PERMISSIONS.SOS_READ,
  ],
  [UserRole.HR_ADMIN]: [
    PERMISSIONS.ASSISTANT_USE,
    PERMISSIONS.USER_READ,
    PERMISSIONS.EMPLOYEE_CREATE,
    PERMISSIONS.EMPLOYEE_READ,
    PERMISSIONS.EMPLOYEE_UPDATE,
    PERMISSIONS.EMPLOYEE_DELETE,
    PERMISSIONS.SITE_CREATE,
    PERMISSIONS.SITE_READ,
    PERMISSIONS.SITE_UPDATE,
    // COMPANY_CREATE / COMPANY_UPDATE intentionally NOT granted: companies are
    // administered by admins only (HR manages employees/sites, not companies).
    PERMISSIONS.COMPANY_READ,
    PERMISSIONS.GUARD_REGISTER,
    PERMISSIONS.GUARD_ASSIGN_SITE,
    PERMISSIONS.GUARD_ATTENDANCE_READ,
    PERMISSIONS.GUARD_ATTENDANCE_MANAGE,
    PERMISSIONS.GUARD_ATTENDANCE_FUTURE,
    PERMISSIONS.STAFF_ATTENDANCE_MANAGE,
    PERMISSIONS.GUARD_PAYROLL_READ,
    PERMISSIONS.OFFICE_PAYROLL_READ,
    PERMISSIONS.OFFICE_PAYROLL_CREATE,
    PERMISSIONS.REPORT_READ,
    PERMISSIONS.SETTINGS_READ,
    PERMISSIONS.ORGANIZATION_READ,
    PERMISSIONS.ORGANIZATION_MANAGE,

    PERMISSIONS.CANDIDATE_READ,
    PERMISSIONS.CANDIDATE_MANAGE,
    PERMISSIONS.PERFORMANCE_READ,
    PERMISSIONS.PERFORMANCE_MANAGE,
    PERMISSIONS.ROTATION_READ,
    PERMISSIONS.ROTATION_MANAGE,
    PERMISSIONS.ROTATION_GENERATE,
    PERMISSIONS.ROTATION_APPROVE,
    PERMISSIONS.ROTATION_PUBLISH,
    PERMISSIONS.CONTRACT_READ,
    PERMISSIONS.CONTRACT_CREATE,
    PERMISSIONS.CONTRACT_UPDATE,
    PERMISSIONS.GUARANTOR_READ,
    PERMISSIONS.GUARANTOR_MANAGE,
    PERMISSIONS.ROTATION_OVERRIDE,
    PERMISSIONS.PURCHASE_READ,
    PERMISSIONS.CONTACT_READ,
    PERMISSIONS.PRODUCT_READ,
    PERMISSIONS.SOS_READ,
    PERMISSIONS.SOS_MANAGE,
  ],
  [UserRole.FINANCE_OFFICER]: [
    PERMISSIONS.ASSISTANT_USE,
    PERMISSIONS.USER_READ,
    PERMISSIONS.EMPLOYEE_READ,
    PERMISSIONS.SITE_READ,
    // COMPANY_UPDATE intentionally NOT granted: Finance must not administer or
    // delete companies (company administration belongs to admins).
    PERMISSIONS.COMPANY_READ,
    PERMISSIONS.GUARD_ATTENDANCE_READ,
    PERMISSIONS.GUARD_PAYROLL_READ,
    PERMISSIONS.GUARD_PAYROLL_RATES,
    PERMISSIONS.GUARD_PAYROLL_CALCULATE,
    PERMISSIONS.GUARD_PAYROLL_CHECK,
    PERMISSIONS.GUARD_PAYROLL_PAY,
    PERMISSIONS.GUARD_PAYROLL_RETURN,
    PERMISSIONS.OFFICE_PAYROLL_READ,
    PERMISSIONS.OFFICE_PAYROLL_CREATE,
    PERMISSIONS.OFFICE_PAYROLL_CALCULATE,
    PERMISSIONS.OFFICE_PAYROLL_SUBMIT,
    PERMISSIONS.OFFICE_PAYROLL_CHECK,
    PERMISSIONS.OFFICE_PAYROLL_ENTER_OT,
    PERMISSIONS.OFFICE_PAYROLL_RETURN,
    PERMISSIONS.OFFICE_PAYROLL_RATES,
    PERMISSIONS.OFFICE_PAYROLL_PAY,
    PERMISSIONS.REPORT_READ,
    PERMISSIONS.AUDIT_READ,
    PERMISSIONS.SETTINGS_READ,
    PERMISSIONS.SETTINGS_UPDATE,
    PERMISSIONS.PAYROLL_PERIOD_READ,
    PERMISSIONS.CONTRACT_READ,
    PERMISSIONS.CONTRACT_CREATE,
    PERMISSIONS.CONTRACT_UPDATE,
    PERMISSIONS.GUARANTOR_READ,
    PERMISSIONS.GUARANTOR_MANAGE,
    PERMISSIONS.PURCHASE_READ,
    PERMISSIONS.PURCHASE_APPROVE,
    PERMISSIONS.CONTACT_READ,
    PERMISSIONS.PRODUCT_READ,
    PERMISSIONS.BILL_MANAGE,
  ],
  [UserRole.OPERATIONS]: [
    PERMISSIONS.ASSISTANT_USE,
    PERMISSIONS.EMPLOYEE_READ,
    PERMISSIONS.CONTRACT_READ,
    PERMISSIONS.GUARANTOR_READ,
    PERMISSIONS.SITE_CREATE,
    PERMISSIONS.SITE_READ,
    PERMISSIONS.SITE_UPDATE,
    PERMISSIONS.COMPANY_READ,
    PERMISSIONS.GUARD_ASSIGN_SITE,
    PERMISSIONS.GUARD_MODIFY_HOURS,
    PERMISSIONS.GUARD_ATTENDANCE_READ,
    PERMISSIONS.GUARD_ATTENDANCE_MANAGE,
    PERMISSIONS.GUARD_PAYROLL_READ,
    PERMISSIONS.OFFICE_PAYROLL_READ,
    PERMISSIONS.PAYROLL_PERIOD_READ,
    PERMISSIONS.REPORT_READ,
    PERMISSIONS.CANDIDATE_READ,
    PERMISSIONS.ROTATION_READ,
    PERMISSIONS.ROTATION_MANAGE,
    PERMISSIONS.ROTATION_GENERATE,
    PERMISSIONS.ROTATION_OVERRIDE,
    PERMISSIONS.PURCHASE_READ,
    PERMISSIONS.PURCHASE_CREATE,
    PERMISSIONS.PURCHASE_UPDATE,
    PERMISSIONS.CONTACT_READ,
    PERMISSIONS.PRODUCT_READ,
    PERMISSIONS.GRN_MANAGE,
    PERMISSIONS.SOS_READ,
    PERMISSIONS.SOS_MANAGE,
  ],
  [UserRole.GUARD]: [
    PERMISSIONS.EMPLOYEE_READ,
    PERMISSIONS.SITE_READ,
    PERMISSIONS.GUARD_PAYROLL_READ,
    PERMISSIONS.GUARD_ATTENDANCE_SELF,
    PERMISSIONS.SOS_RAISE,
  ],
  [UserRole.HEAD]: [
    PERMISSIONS.ASSISTANT_USE,
    PERMISSIONS.USER_READ,
    PERMISSIONS.EMPLOYEE_READ,
    PERMISSIONS.SITE_READ,
    PERMISSIONS.GUARD_PAYROLL_READ,
    PERMISSIONS.OFFICE_PAYROLL_READ,
    PERMISSIONS.GUARD_PAYROLL_APPROVE,
    PERMISSIONS.GUARD_PAYROLL_RETURN,
    PERMISSIONS.OFFICE_PAYROLL_APPROVE,
    PERMISSIONS.OFFICE_PAYROLL_RETURN,
    PERMISSIONS.REPORT_READ,
    PERMISSIONS.AUDIT_READ,
    PERMISSIONS.SETTINGS_READ,
    PERMISSIONS.ROTATION_READ,
    PERMISSIONS.CONTRACT_READ,
    PERMISSIONS.CONTRACT_UPDATE,
    PERMISSIONS.GUARANTOR_READ,
    PERMISSIONS.GUARANTOR_MANAGE,
    PERMISSIONS.ROTATION_APPROVE,
    PERMISSIONS.PURCHASE_READ,
    PERMISSIONS.PURCHASE_APPROVE,
    PERMISSIONS.CONTACT_READ,
    PERMISSIONS.PRODUCT_READ,
    PERMISSIONS.SOS_READ,
    // Phase C policy: HEAD is the site's manager-approval role (purchases,
    // rotations, payroll) — it is the authorized proforma approver/issuer and
    // discount approver. Deliberately NOT granted via the marketing bundle.
    PERMISSIONS.PROFORMA_ISSUE,
    PERMISSIONS.PROFORMA_DISCOUNT,
  ],
  [UserRole.CEO]: [
    PERMISSIONS.ASSISTANT_USE,
    PERMISSIONS.USER_READ,
    PERMISSIONS.EMPLOYEE_READ,
    PERMISSIONS.SITE_READ,
    PERMISSIONS.COMPANY_READ,
    PERMISSIONS.GUARD_ATTENDANCE_READ,
    // Reads the sheet only; the role is read-only, so not STAFF_ATTENDANCE_MANAGE.
    PERMISSIONS.STAFF_ATTENDANCE_READ,
    PERMISSIONS.GUARD_PAYROLL_READ,
    PERMISSIONS.OFFICE_PAYROLL_READ,
    PERMISSIONS.REPORT_READ,
    PERMISSIONS.AUDIT_READ,
    PERMISSIONS.SETTINGS_READ,
    PERMISSIONS.PAYROLL_PERIOD_READ,
    PERMISSIONS.CANDIDATE_READ,
    PERMISSIONS.PERFORMANCE_READ,
    PERMISSIONS.ROTATION_READ,
    PERMISSIONS.CONTRACT_READ,
    PERMISSIONS.GUARANTOR_READ,
    PERMISSIONS.SOS_READ,
    // ROTATION_APPROVE intentionally NOT granted: the CEO role is strictly
    // read-only (no business mutations of any kind, rotations included).
  ],
};

/**
 * Permissions that are MANDATORY exclusions for a role: the role map omits
 * them intentionally (see the COMPANY_* comments above) and per-user module
 * grants must never be able to restore them. computeEffectivePermissions
 * applies these as a final filter — whole-module grant bundles (e.g. the
 * `company` bundle, which legitimately hands COMPANY_CREATE/UPDATE to
 * Operations) cannot punch through role-level restrictions.
 */
export const ROLE_MANDATORY_DENIES: Partial<Record<UserRole, Permission[]>> = {
  // HR manages employees/sites; companies are administered by admins only.
  [UserRole.HR_ADMIN]: [PERMISSIONS.COMPANY_CREATE, PERMISSIONS.COMPANY_UPDATE],
  // Finance must not administer or delete companies.
  [UserRole.FINANCE_OFFICER]: [PERMISSIONS.COMPANY_CREATE, PERMISSIONS.COMPANY_UPDATE],
  // The CEO role is strictly read-only for every business mutation; a whole-module
  // marketing grant must never restore service-library write access (nor proforma
  // approval, issuing, or discount approval).
  [UserRole.CEO]: [
    PERMISSIONS.SERVICE_MANAGE,
    PERMISSIONS.PROFORMA_ISSUE,
    PERMISSIONS.PROFORMA_DISCOUNT,
    PERMISSIONS.CRM_WRITE,
    PERMISSIONS.CRM_MANAGE,
  ],
};

// --- Payroll Calculation Types ---

export interface TaxBracketEntry {
  min: number;
  max: number | null;
  rate: number;
  deduction: number;
}

export interface GuardPayrollCalculation {
  normalSalary: number;
  workedSalary: number;
  otPay: number;
  holidayPay: number;
  secondaryShiftPay: number;
  grossPay: number;
  baseComponent: number;
  employeePension: number;
  employerPension: number;
  incomeTax: number;
  totalDeductions: number;
  netPay: number;
}

export interface StaffPayrollCalculation {
  grossSalary: number;
  taxableSalary: number;
  employeePension: number;
  employerPension: number;
  incomeTax: number;
  totalDeductions: number;
  netPay: number;
}

// --- API Response Types ---

export interface ApiResponse<T = unknown> {
  success: boolean;
  message: string;
  data?: T;
  error?: string;
}

export interface PaginatedResponse<T> {
  success: boolean;
  data: T[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}
