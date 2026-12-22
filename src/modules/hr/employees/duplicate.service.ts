import { Employee } from '../../../models/Employee';
import { Guarantor } from '../../../models/Guarantor';

export type DuplicateReason =
  | 'name'
  | 'phone'
  | 'accountNumber'
  | 'email'
  | 'guarantorPhone'
  | 'guarantorName';

export interface DuplicateEmployeeSummary {
  _id: string;
  employeeCode: string;
  fullName: string;
  phone?: string;
  email?: string;
  accountNumber?: string;
  bankName?: string;
  category: string;
  status: string;
}

export interface DuplicateGroup {
  key: string;
  reason: DuplicateReason;
  value: string;
  employees: DuplicateEmployeeSummary[];
}

export interface DuplicateMatch {
  employee: DuplicateEmployeeSummary;
  reasons: DuplicateReason[];
}

export interface EmployeeCandidate {
  firstName?: string;
  middleName?: string;
  lastName?: string;
  phone?: string;
  email?: string;
  accountNumber?: string;
  guarantorName?: string;
  guarantorPhone?: string;
  excludeId?: string;
}

export interface GuarantorCandidate {
  fullName?: string;
  phone?: string;
  excludeGuarantorId?: string;
}

export function normalizeText(value: any): string {
  return String(value ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeName(value: any): string {
  return normalizeText(value)
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Name key independent of word order and spacing. Requires at least two words
 * so a single common name does not flag every person with that name.
 */
export function nameKey(value: any): string {
  const tokens = normalizeName(value).split(' ').filter(Boolean);
  if (tokens.length < 2) return '';
  return Array.from(new Set(tokens)).sort().join(' ');
}

export function employeeNameKey(emp: { firstName?: string; middleName?: string; lastName?: string }): string {
  return nameKey([emp.firstName, emp.middleName, emp.lastName].filter(Boolean).join(' '));
}

/** Ethiopian mobile numbers keep their 9 digits after removing 0 / +251. */
export function normalizePhone(value: any): string {
  let digits = String(value ?? '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('251') && digits.length >= 12) digits = digits.slice(3);
  digits = digits.replace(/^0+/, '');
  if (digits.length > 9) digits = digits.slice(-9);
  return digits;
}

export function normalizeAccount(value: any): string {
  const digits = String(value ?? '').replace(/\D/g, '').replace(/^0+/, '');
  return digits.length >= 4 ? digits : '';
}

export function normalizeEmail(value: any): string {
  const text = normalizeText(value);
  return text.includes('@') ? text : '';
}

function employeeSummary(emp: any): DuplicateEmployeeSummary {
  return {
    _id: String(emp._id),
    employeeCode: emp.employeeCode || '',
    fullName: [emp.firstName, emp.middleName, emp.lastName].filter(Boolean).join(' ').trim(),
    phone: emp.phone || undefined,
    email: emp.email || undefined,
    accountNumber: emp.accountNumber || undefined,
    bankName: emp.bankName || undefined,
    category: emp.category || '',
    status: emp.status || '',
  };
}

const EMPLOYEE_FIELDS = {
  employeeCode: 1,
  firstName: 1,
  middleName: 1,
  lastName: 1,
  phone: 1,
  email: 1,
  accountNumber: 1,
  bankName: 1,
  category: 1,
  status: 1,
};

const REASON_ORDER: DuplicateReason[] = [
  'phone',
  'accountNumber',
  'email',
  'name',
  'guarantorPhone',
  'guarantorName',
];

export class DuplicateService {
  /** Check one employee form against all existing employees and guarantors. */
  static async checkEmployee(candidate: EmployeeCandidate): Promise<{ duplicates: DuplicateMatch[] }> {
    const filter: any = {};
    if (candidate.excludeId) filter._id = { $ne: candidate.excludeId };
    const employees = await Employee.find(filter, EMPLOYEE_FIELDS).lean();

    const candName = employeeNameKey(candidate);
    const candPhone = normalizePhone(candidate.phone);
    const candAccount = normalizeAccount(candidate.accountNumber);
    const candEmail = normalizeEmail(candidate.email);

    const matches = new Map<string, { employee: any; reasons: Set<DuplicateReason> }>();
    const addMatch = (emp: any, reason: DuplicateReason) => {
      const id = String(emp._id);
      if (candidate.excludeId && id === String(candidate.excludeId)) return;
      if (!matches.has(id)) matches.set(id, { employee: emp, reasons: new Set() });
      matches.get(id)!.reasons.add(reason);
    };

    for (const emp of employees) {
      const empName = employeeNameKey(emp);
      if (candName && empName && candName === empName) addMatch(emp, 'name');
      const empPhone = normalizePhone(emp.phone);
      if (candPhone && empPhone && candPhone === empPhone) addMatch(emp, 'phone');
      const empAccount = normalizeAccount(emp.accountNumber);
      if (candAccount && empAccount && candAccount === empAccount) addMatch(emp, 'accountNumber');
      const empEmail = normalizeEmail(emp.email);
      if (candEmail && empEmail && candEmail === empEmail) addMatch(emp, 'email');
    }

    const candGuarantorName = nameKey(candidate.guarantorName);
    const candGuarantorPhone = normalizePhone(candidate.guarantorPhone);
    if (candGuarantorName || candGuarantorPhone) {
      const guarantors = await Guarantor.find({}, { employeeId: 1, fullName: 1, phone: 1 }).lean();
      const byId = new Map(employees.map((e: any) => [String(e._id), e]));
      for (const g of guarantors as any[]) {
        const ownerId = String(g.employeeId);
        if (candidate.excludeId && ownerId === String(candidate.excludeId)) continue;
        const owner = byId.get(ownerId);
        if (!owner) continue;
        if (candGuarantorPhone && normalizePhone(g.phone) === candGuarantorPhone) {
          addMatch(owner, 'guarantorPhone');
        }
        const gName = nameKey(g.fullName);
        if (candGuarantorName && gName && gName === candGuarantorName) {
          addMatch(owner, 'guarantorName');
        }
      }
    }

    const duplicates = Array.from(matches.values()).map((m) => ({
      employee: employeeSummary(m.employee),
      reasons: REASON_ORDER.filter((r) => m.reasons.has(r)),
    }));
    return { duplicates };
  }

  /** Check one guarantor form against all other guarantors on file. */
  static async checkGuarantor(candidate: GuarantorCandidate): Promise<{ duplicates: DuplicateMatch[] }> {
    const guarantorQuery: any = {};
    if (candidate.excludeGuarantorId) guarantorQuery._id = { $ne: candidate.excludeGuarantorId };
    const guarantors = await Guarantor.find(guarantorQuery, { employeeId: 1, fullName: 1, phone: 1 }).lean();
    const candPhone = normalizePhone(candidate.phone);
    const candName = nameKey(candidate.fullName);
    if (!candPhone && !candName) return { duplicates: [] };

    const matches = new Map<string, { employeeId: string; reasons: Set<DuplicateReason> }>();
    for (const g of guarantors as any[]) {
      const reasons: DuplicateReason[] = [];
      if (candPhone && normalizePhone(g.phone) === candPhone) reasons.push('guarantorPhone');
      const gName = nameKey(g.fullName);
      if (candName && gName && candName === gName) reasons.push('guarantorName');
      if (!reasons.length) continue;
      const ownerId = String(g.employeeId);
      if (!matches.has(ownerId)) matches.set(ownerId, { employeeId: ownerId, reasons: new Set() });
      reasons.forEach((r) => matches.get(ownerId)!.reasons.add(r));
    }

    const ownerIds = Array.from(matches.keys());
    const owners = await Employee.find({ _id: { $in: ownerIds } }, EMPLOYEE_FIELDS).lean();
    const ownerById = new Map(owners.map((e: any) => [String(e._id), e]));
    const duplicates: DuplicateMatch[] = [];
    for (const m of matches.values()) {
      const owner = ownerById.get(m.employeeId);
      if (!owner) continue;
      duplicates.push({
        employee: employeeSummary(owner),
        reasons: REASON_ORDER.filter((r) => m.reasons.has(r)),
      });
    }
    return { duplicates };
  }

  /** Find all duplicate clusters across guards and staff. */
  static async scan(options: { reason?: string; category?: string; search?: string } = {}) {
    const employees = await Employee.find({}, EMPLOYEE_FIELDS).lean();
    const guarantors = await Guarantor.find({}, { employeeId: 1, fullName: 1, phone: 1 }).lean();
    const byId = new Map(employees.map((e: any) => [String(e._id), e]));

    const buckets: Record<DuplicateReason, Map<string, { value: string; ids: Set<string> }>> = {
      name: new Map(),
      phone: new Map(),
      accountNumber: new Map(),
      email: new Map(),
      guarantorPhone: new Map(),
      guarantorName: new Map(),
    };
    const add = (reason: DuplicateReason, key: string, value: string, employeeId: string) => {
      if (!key) return;
      if (!buckets[reason].has(key)) buckets[reason].set(key, { value, ids: new Set() });
      buckets[reason].get(key)!.ids.add(employeeId);
    };

    for (const emp of employees as any[]) {
      const id = String(emp._id);
      const full = [emp.firstName, emp.middleName, emp.lastName].filter(Boolean).join(' ').trim();
      add('name', employeeNameKey(emp), full, id);
      add('phone', normalizePhone(emp.phone), String(emp.phone || ''), id);
      add('accountNumber', normalizeAccount(emp.accountNumber), String(emp.accountNumber || ''), id);
      add('email', normalizeEmail(emp.email), String(emp.email || ''), id);
    }

    for (const g of guarantors as any[]) {
      const ownerId = String(g.employeeId);
      if (!byId.has(ownerId)) continue;
      add('guarantorPhone', normalizePhone(g.phone), String(g.phone || ''), ownerId);
      add('guarantorName', nameKey(g.fullName), String(g.fullName || ''), ownerId);
    }

    const search = normalizeText(options.search);
    let groups: DuplicateGroup[] = [];
    for (const reason of REASON_ORDER) {
      if (options.reason && options.reason !== reason) continue;
      for (const [key, bucket] of buckets[reason].entries()) {
        if (bucket.ids.size < 2) continue;
        const members = Array.from(bucket.ids)
          .map((id) => byId.get(id))
          .filter(Boolean)
          .map((e: any) => employeeSummary(e))
          .sort((a, b) => a.employeeCode.localeCompare(b.employeeCode));
        if (options.category && !members.some((m) => m.category === options.category)) continue;
        if (search) {
          const haystack = [
            bucket.value,
            ...members.flatMap((m) => [m.fullName, m.employeeCode, m.phone || '', m.email || '', m.accountNumber || '']),
          ].join(' ').toLowerCase();
          if (!haystack.includes(search)) continue;
        }
        groups.push({ key: `${reason}:${key}`, reason, value: bucket.value, employees: members });
      }
    }
    groups.sort((a, b) => {
      const r = REASON_ORDER.indexOf(a.reason) - REASON_ORDER.indexOf(b.reason);
      if (r !== 0) return r;
      return (a.employees[0]?.employeeCode || '').localeCompare(b.employees[0]?.employeeCode || '');
    });

    const flagged = new Set<string>();
    groups.forEach((g) => g.employees.forEach((e) => flagged.add(e._id)));
    return {
      groups,
      totalGroups: groups.length,
      flaggedEmployees: flagged.size,
      scannedEmployees: employees.length,
    };
  }
}
