import { Types } from 'mongoose';
import {
  Proforma,
  IProforma,
  IProformaItem,
  ProformaStatus,
  PROFORMA_TRANSITIONS,
  PROFORMA_VAT_RATE,
  PROFORMA_DEFAULT_VALIDITY_DAYS,
  PROFORMA_BILLING,
  PROFORMA_CURRENCIES,
  DELIVERY_METHODS,
  computeItemValues,
  computeOneTimeTotals,
  computeProformaTotals,
  addDays,
  round2,
} from '../../models/Proforma';
import { twoPersonRuleOn } from '../../models/AccessPolicy';
import { CrmConfig, getConfig } from '../sales-crm/crm.config';
import { ProformaSequence } from '../../models/ProformaSequence';
import { ProformaCompany } from '../../models/ProformaCompany';
import { ProformaSite } from '../../models/ProformaSite';
import { RoleCategory, ServiceRole, describeShiftPattern } from '../../models/ServiceRole';
import { CompanyStatus } from '../../types';
import { ApiError } from '../../common/ApiError';
import { AuditLog } from '../../models/AuditLog';
import type { MarketingCtx } from './company.service';
import { eventBus } from '../../core/events/EventBus';

const MAX_ITEMS = 50;
const PROFORMA_SORT: Record<string, string> = { issued: 'issueDate', valid: 'validityDate', total: 'grandTotal', status: 'status', follow: 'followUpAt' };

function text(value: unknown, label: string, max = 300): string {
  if (value === undefined || value === null) return '';
  const s = String(value).trim();
  if (s.length > max) throw ApiError.badRequest(`${label} must be at most ${max} characters`);
  return s;
}

function requiredId(value: unknown, label: string): string {
  const s = text(value, label, 64);
  if (!s) throw ApiError.badRequest(`${label} is required`);
  if (!Types.ObjectId.isValid(s)) throw ApiError.badRequest(`${label} must be a valid id`);
  return s;
}

/** Local-midnight calendar date (avoids UTC off-by-one on issue/validity dates). */
function toCalendarDate(value: unknown, label: string): Date {
  if (value === undefined || value === null || value === '') {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), now.getDate());
  }
  const d = new Date(String(value));
  if (Number.isNaN(d.getTime())) throw ApiError.badRequest(`${label} must be a valid date`);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function normalizeValidityDays(value: unknown, fallback = PROFORMA_DEFAULT_VALIDITY_DAYS): number {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 365) {
    throw ApiError.badRequest('validityDays must be a whole number between 1 and 365');
  }
  return n;
}

/** Read-only totals recomputation safety: always derive from the items, the discount and the one-time charges. */
function applyTotals(p: IProforma) {
  const { subtotal } = computeProformaTotals(p.items as any, PROFORMA_VAT_RATE);
  const d = p.discount;
  if (d?.type === 'AMOUNT' && d.value > subtotal) throw ApiError.badRequest('The discount is larger than the monthly total');
  p.discountAmount = d?.type === 'PERCENT' ? round2((subtotal * d.value) / 100) : d?.type === 'AMOUNT' ? round2(d.value) : 0;
  Object.assign(p, computeProformaTotals(p.items as any, PROFORMA_VAT_RATE, p.discountAmount), computeOneTimeTotals(p.oneTimeCharges as any, PROFORMA_VAT_RATE));
}

/** Discount, one-time charges, currency and terms. Only what was sent is changed. */
function applyTerms(p: IProforma, input: Record<string, any>) {
  if (input.currency !== undefined || input.exchangeRate !== undefined) {
    const currency = String(input.currency ?? p.currency ?? 'ETB').toUpperCase();
    if (!PROFORMA_CURRENCIES.includes(currency as any)) throw ApiError.badRequest(`currency must be one of: ${PROFORMA_CURRENCIES.join(', ')}`);
    const rate = currency === 'ETB' ? 1 : Number(input.exchangeRate ?? p.exchangeRate);
    if (currency !== 'ETB' && (!Number.isFinite(rate) || rate <= 1 || rate > 100_000)) throw ApiError.badRequest(`Enter how many birr one ${currency} is worth`);
    p.currency = currency as any; p.exchangeRate = rate;
  }
  if (input.billing !== undefined) {
    if (!PROFORMA_BILLING.includes(input.billing)) throw ApiError.badRequest(`billing must be one of: ${PROFORMA_BILLING.join(', ')}`);
    p.billing = input.billing;
  }
  if (input.oneTimeCharges !== undefined) {
    if (!Array.isArray(input.oneTimeCharges) || input.oneTimeCharges.length > 20) throw ApiError.badRequest('At most 20 one-time charges');
    p.oneTimeCharges = input.oneTimeCharges.map((c: any, i: number) => {
      const name = text(c?.name, `Charge ${i + 1}`, 200); const amount = Number(c?.amount);
      if (!name) throw ApiError.badRequest(`Charge ${i + 1} needs a name`);
      if (c?.amount === '' || c?.amount === null || !Number.isFinite(amount) || amount < 0 || amount > 1e12) throw ApiError.badRequest(`The amount of "${name}" must be a number of 0 or more`);
      return { name, amount: round2(amount), vatApplicable: c?.vatApplicable !== false };
    });
  }
  if (input.discount !== undefined) {
    const type = String(input.discount?.type || 'NONE').toUpperCase(); const value = Number(input.discount?.value || 0); const reason = text(input.discount?.reason, 'Reason for the discount', 300);
    if (!['NONE', 'PERCENT', 'AMOUNT'].includes(type)) throw ApiError.badRequest('Choose a percentage or an amount for the discount');
    if (!Number.isFinite(value) || value < 0 || (type === 'PERCENT' && value > 100)) throw ApiError.badRequest('The discount is not valid');
    const on = type !== 'NONE' && value > 0;
    if (on && !reason) throw ApiError.badRequest('Write why this discount is given');
    p.discount = on ? { type: type as any, value, reason } : { type: 'NONE', value: 0, reason: '' };
  }
  if (input.paymentTerms !== undefined) p.paymentTerms = text(input.paymentTerms, 'Payment terms', 500);
  if (input.terms !== undefined) p.terms = text(input.terms, 'Terms', 4000);
  if (input.contractMonths !== undefined) {
    const n = input.contractMonths === '' || input.contractMonths === null ? null : Number(input.contractMonths);
    if (n !== null && (!Number.isInteger(n) || n < 1 || n > 120)) throw ApiError.badRequest('Length of the agreement must be between 1 and 120 months');
    p.contractMonths = n;
  }
  if (input.startDate !== undefined) p.startDate = input.startDate ? toCalendarDate(input.startDate, 'Start date') : null;
}

/** Issued, but its last valid day has passed. Worked out, so nobody has to press a button. */
export const isPastValidity = (p: { status: ProformaStatus; validityDate: Date }, now = new Date()) =>
  p.status === ProformaStatus.ISSUED && new Date(p.validityDate).getTime() < new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();

/** When Settings say somebody has to look at the price first. */
export function approvalNeeded(p: Pick<IProforma, 'discountAmount' | 'subtotal' | 'exchangeRate'>, cfg: CrmConfig): boolean {
  const { approval, approvalAmount } = cfg.proforma;
  if (approval === 'NEVER') return false;
  if (approval === 'ALWAYS' || p.discountAmount > 0) return true;
  return approval === 'AMOUNT' && p.subtotal * (p.exchangeRate || 1) >= approvalAmount;
}

/** Auto-generated shift note (Step 3 of the issuing page), editable afterwards. */
export function buildShiftNote(items: IProformaItem[]): string {
  const isManpower = (it: IProformaItem) => !it.category || it.category === RoleCategory.MANPOWER;
  const rows = items.map((it) => {
    if (!isManpower(it)) {
      // Technology / specialised services are supplied as units, not posts.
      return `${it.roleName} — ${Number(it.totalHeadcount.toFixed(2))} unit${it.totalHeadcount === 1 ? '' : 's'} per month.`;
    }
    const pattern = describeShiftPattern(it.shiftPattern);
    const rest = it.restDaysRule ? ` ${it.restDaysRule}` : '';
    return `${it.roleName} — ${it.postsPerDay} post${it.postsPerDay === 1 ? '' : 's'} per day; ${pattern}.${rest}`;
  });
  const headcount = items.reduce((s, i) => s + (isManpower(i) ? i.totalHeadcount : 0), 0);
  return [
    ...rows,
    `Total headcount: ${Number(headcount.toFixed(2))} guard(s)/staff per month (posts per day × role multiplier).`,
    'Rates quoted are monthly and exclusive of VAT where VAT applies.',
  ].join('\n');
}

export class ProformaService {
  static async getAll(options: {
    page?: number;
    limit?: number;
    search?: string;
    status?: string;
    companyId?: string;
    from?: string;
    to?: string;
    /** AWAITING an answer, EXPIRING soon, EXPIRED by date, or FOLLOW_UP due. */
    follow?: string;
    sort?: string;
    dir?: string;
  }, all = false) {
    const page = !all && options.page && options.page > 0 ? options.page : 1;
    const limit = all ? 20_000 : options.limit ? Math.max(1, Math.min(options.limit, 100)) : 20;
    const skip = (page - 1) * limit;

    const filter: Record<string, any> = {};
    if (options.status && options.status !== 'ALL') {
      if (!Object.values(ProformaStatus).includes(options.status as ProformaStatus)) {
        throw ApiError.badRequest(`status must be one of: ${Object.values(ProformaStatus).join(', ')}, ALL`);
      }
      filter.status = options.status;
    }
    if (options.companyId) {
      if (!Types.ObjectId.isValid(options.companyId)) throw ApiError.badRequest('companyId must be a valid company id');
      filter.companyId = new Types.ObjectId(options.companyId);
    }
    if (options.from || options.to) {
      filter.issueDate = {};
      if (options.from) {
        // Proforma dates are kept as local days, so a plain day starts at local midnight too.
        const from = new Date(/^\d{4}-\d{2}-\d{2}$/.test(options.from) ? `${options.from}T00:00:00` : options.from);
        if (Number.isNaN(from.getTime())) throw ApiError.badRequest('from must be a valid date');
        filter.issueDate.$gte = from;
      }
      if (options.to) {
        // A plain day means until the end of that day.
        const to = new Date(/^\d{4}-\d{2}-\d{2}$/.test(options.to) ? `${options.to}T23:59:59.999` : options.to);
        if (Number.isNaN(to.getTime())) throw ApiError.badRequest('to must be a valid date');
        filter.issueDate.$lte = to;
      }
    }
    if (options.search) {
      const rx = new RegExp(options.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      const companies = await ProformaCompany.find({ $or: [{ name: rx }, { nameAm: rx }, { tin: rx }] }).select('_id').limit(200).lean();
      filter.$or = [{ number: rx }, { 'items.roleName': rx }, { notes: rx }, { companyId: { $in: companies.map((c) => c._id) } }];
    }
    if (options.follow) {
      const now = new Date(); const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()); const cfg = await getConfig();
      filter.status = ProformaStatus.ISSUED;
      if (options.follow === 'AWAITING') filter.validityDate = { $gte: today };
      else if (options.follow === 'EXPIRING') filter.validityDate = { $gte: today, $lte: addDays(today, cfg.proforma.expiryWarnDays) };
      else if (options.follow === 'EXPIRED') filter.validityDate = { $lt: today };
      else if (options.follow === 'FOLLOW_UP') { filter.validityDate = { $gte: today }; filter.followUpAt = { $lte: now }; }
      else throw ApiError.badRequest('follow must be AWAITING, EXPIRING, EXPIRED or FOLLOW_UP');
    }

    const [docs, total] = await Promise.all([
      Proforma.find(filter)
        .populate('companyId', 'name nameAm tin city primaryPhone primaryEmail status')
        .populate('siteId', 'siteName city address status')
        .sort(PROFORMA_SORT[options.sort ?? ''] ? { [PROFORMA_SORT[options.sort!]]: options.dir === 'desc' ? -1 : 1, number: -1 } : { issueDate: -1, number: -1 })
        .skip(skip)
        .limit(limit),
      Proforma.countDocuments(filter),
    ]);

    return { data: docs, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) || 1 } };
  }

  static async getById(id: string) {
    if (!Types.ObjectId.isValid(id)) throw ApiError.badRequest('Invalid proforma id');
    const proforma = await Proforma.findById(id)
      .populate('companyId', 'name nameAm tin registrationNumber companyType industry address city region country primaryPhone secondaryPhone primaryEmail website status contacts')
      .populate('siteId', 'siteName address city region specialRequirements status')
      .populate('createdBy submittedBy approvedBy issuedBy deliveries.by', 'firstName lastName');
    if (!proforma) throw ApiError.notFound('Proforma not found');
    return proforma;
  }

  /** The document with what the page needs to know next: approval, expiry and its other versions. */
  static async view(id: string) {
    const p = await ProformaService.getById(id);
    const base = p.number.replace(/-R\d+$/, '');
    const versions = await Proforma.find({ number: new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(-R\\d+)?$`) }).select('number status revision grandTotal oneTimeTotal currency issuedAt createdAt supersededBy').sort({ revision: 1 }).lean();
    return { ...p.toObject(), approvalNeeded: approvalNeeded(p, await getConfig()), pastValidity: isPastValidity(p), versions };
  }

  /**
   * Validate + price the submitted lines. Headcount and line totals are always
   * recomputed here (rule 3): any client-supplied totalHeadcount/lineTotal is
   * ignored, and the rate may only differ from the catalog default when the
   * role allows overrides.
   */
  private static async resolveItems(rawItems: unknown, exchangeRate = 1): Promise<IProformaItem[]> {
    if (!Array.isArray(rawItems) || rawItems.length === 0) {
      throw ApiError.badRequest('A proforma must quote at least one service line (items is required)');
    }
    if (rawItems.length > MAX_ITEMS) {
      throw ApiError.badRequest(`A proforma may quote at most ${MAX_ITEMS} lines`);
    }

    const ids = rawItems.map((row: any, i: number) => requiredId(row?.roleId, `items[${i}].roleId`));
    const roles = await ServiceRole.find({ _id: { $in: ids } });
    const byId = new Map(roles.map((r) => [String(r._id), r]));

    return rawItems.map((row: any, i: number) => {
      const role = byId.get(String(row.roleId));
      if (!role) throw ApiError.badRequest(`items[${i}] references an unknown service role`);
      if (role.status !== CompanyStatus.ACTIVE) {
        throw ApiError.badRequest(`items[${i}] references an inactive service role (${role.roleCode})`);
      }

      const postsPerDay = Number(row.postsPerDay);
      if (!Number.isInteger(postsPerDay) || postsPerDay < 1 || postsPerDay > 1000) {
        throw ApiError.badRequest(`items[${i}].postsPerDay must be a whole number between 1 and 1000`);
      }
      if (!(role.multiplier > 0)) {
        throw ApiError.badRequest(`Service role ${role.roleCode} has no valid multiplier`);
      }

      // The catalog is in birr. In another currency the list price is converted at the rate on the document.
      const listRate = exchangeRate === 1 ? role.defaultMonthlyRate : round2(role.defaultMonthlyRate / exchangeRate);
      let unitRate = listRate;
      if (row.unitRate !== undefined && row.unitRate !== null && row.unitRate !== '') {
        const requested = Number(row.unitRate);
        if (!Number.isFinite(requested) || requested < 0) {
          throw ApiError.badRequest(`items[${i}].unitRate must be a non-negative number`);
        }
        if (requested !== listRate) {
          if (!role.allowRateOverride) {
            throw ApiError.badRequest(
              `items[${i}]: the rate for ${role.roleCode} is fixed at ${listRate} (overrides are disabled on this role)`
            );
          }
          unitRate = requested;
        }
      }

      const { totalHeadcount, lineTotal } = computeItemValues(postsPerDay, role.multiplier, unitRate);

      return {
        roleId: role._id,
        roleCode: role.roleCode,
        roleName: role.roleName,
        gender: role.gender,
        category: role.category,
        postsPerDay,
        multiplier: role.multiplier,
        totalHeadcount,
        unitRate,
        lineTotal,
        vatApplicable: role.vatApplicable,
        shiftPattern: role.shiftPattern,
        restDaysRule: role.restDaysRule ?? '',
      } as IProformaItem;
    });
  }

  /** Rules 1 + site ownership: only an ACTIVE company and its ACTIVE site. */
  private static async resolveRecipient(companyIdRaw: unknown, siteIdRaw: unknown) {
    const companyId = requiredId(companyIdRaw, 'companyId');
    const siteId = requiredId(siteIdRaw, 'siteId');

    const company = await ProformaCompany.findById(companyId);
    if (!company) throw ApiError.badRequest('The selected company is not registered');
    if (company.status !== CompanyStatus.ACTIVE) {
      throw ApiError.badRequest('A proforma can only be created for an active company');
    }

    const site = await ProformaSite.findById(siteId);
    if (!site) throw ApiError.badRequest('The selected site does not exist');
    if (String(site.companyId) !== String(company._id)) {
      throw ApiError.badRequest('The selected site does not belong to the selected company');
    }
    if (site.status !== CompanyStatus.ACTIVE) {
      throw ApiError.badRequest('The selected site is inactive');
    }
    return { company, site };
  }

  static async create(input: Record<string, any>, ctx: MarketingCtx) {
    const cfg = await getConfig();
    const { company, site } = await ProformaService.resolveRecipient(input.companyId, input.siteId);
    const proforma = new Proforma({ paymentTerms: cfg.proforma.paymentTerms, terms: cfg.proforma.terms });
    applyTerms(proforma, input);
    const items = await ProformaService.resolveItems(input.items, proforma.exchangeRate);
    const validityDays = normalizeValidityDays(input.validityDays, cfg.proforma.validityDays);
    const issueDate = toCalendarDate(input.issueDate, 'issueDate');
    const shiftNote = text(input.shiftNote, 'Shift note', 4000) || buildShiftNote(items);
    const notes = text(input.notes, 'Notes', 4000);
    const internalNotes = text(input.internalNotes, 'Internal notes', 4000);
    proforma.items = items as any;
    applyTotals(proforma);

    proforma.set({
      number: await ProformaService.nextNumber(cfg.proforma.prefix),
      companyId: company._id,
      siteId: site._id,
      issueDate,
      validityDays,
      validityDate: addDays(issueDate, validityDays),
      status: ProformaStatus.DRAFT,
      shiftNote,
      notes,
      internalNotes,
      deliveryEmailPdf: input.deliveryEmailPdf === true || input.deliveryEmailPdf === 'true',
      deliveryHardCopy: input.deliveryHardCopy === true || input.deliveryHardCopy === 'true',
      createdBy: (ctx.userId ?? null) as any,
      updatedBy: (ctx.userId ?? null) as any,
    });
    await proforma.save();

    await ProformaService.audit(ctx, 'PROFORMA_CREATE', proforma, { number: proforma.number });
    return proforma;
  }

  /**
   * A new version of a document that already left the house. The old one stays
   * exactly as it was sent; it is marked as replaced when the new one is issued.
   */
  static async revise(id: string, ctx: MarketingCtx) {
    const old = await Proforma.findById(id);
    if (!old) throw ApiError.notFound('Proforma not found');
    if (![ProformaStatus.ISSUED, ProformaStatus.EXPIRED, ProformaStatus.REJECTED, ProformaStatus.WITHDRAWN].includes(old.status)) {
      throw ApiError.badRequest(old.status === ProformaStatus.ACCEPTED || old.status === ProformaStatus.CONVERTED ? 'The client already accepted this proforma, so it cannot be revised' : 'Edit this proforma instead: it has not been issued yet');
    }
    const next = await Proforma.findOne({ previousId: old._id, status: { $ne: ProformaStatus.CANCELLED } }).select('number').lean();
    if (next) throw ApiError.conflict(`${next.number} already replaces this proforma. Continue with that one.`);
    const base = old.number.replace(/-R\d+$/, '');
    const last = await Proforma.findOne({ number: new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-R\\d+$`) }).sort({ revision: -1 }).select('revision').lean();
    const revision = (last?.revision ?? 0) + 1; const issueDate = toCalendarDate(undefined, 'issueDate');
    const { _id: _old, __v: _v, createdAt: _c, updatedAt: _u, ...copy } = old.toObject() as any;
    let made: IProforma;
    try {
      made = await Proforma.create({ ...copy, number: `${base}-R${revision}`, revision, previousId: old._id, supersededBy: null, status: ProformaStatus.DRAFT, issueDate, validityDate: addDays(issueDate, old.validityDays), issuedAt: null, issuedBy: null, cancelledAt: null, submittedAt: null, submittedBy: null, approvedAt: null, approvedBy: null, reviewNote: '', respondedAt: null, responseNote: '', deliveries: [], followUpAt: null, createdBy: ctx.userId ?? null, updatedBy: ctx.userId ?? null });
    } catch (e: any) { if (e?.code === 11000) throw ApiError.conflict('Somebody else just made a new version. Refresh the page.'); throw e; }
    await ProformaService.audit(ctx, 'PROFORMA_REVISE', made, { number: old.number, status: old.status });
    await eventBus.emit('marketing.proforma.revised', { proformaId: made._id, previousId: old._id }, ctx.userId);
    return made;
  }

  /** Send a draft to somebody who may approve prices. */
  static async submit(id: string, ctx: MarketingCtx) {
    const p = await ProformaService.move(id, [ProformaStatus.DRAFT], { status: ProformaStatus.REVIEW, submittedBy: ctx.userId ?? null, submittedAt: new Date(), reviewNote: '' }, 'Only a draft can be sent for approval');
    await ProformaService.audit(ctx, 'PROFORMA_SUBMIT', p, { status: ProformaStatus.DRAFT });
    void eventBus.emit('marketing.proforma.status', { proformaId: p._id, status: p.status }, ctx.userId);
    return p;
  }
  static async approve(id: string, ctx: MarketingCtx, mayDiscount: boolean) {
    const now = await Proforma.findById(id).select('discountAmount createdBy updatedBy submittedBy').lean();
    if (!now) throw ApiError.notFound('Proforma not found');
    if (now.discountAmount > 0 && !mayDiscount) throw ApiError.forbidden('This proforma has a discount, and you do not have permission to approve discounts');
    if (ctx.userId && (await twoPersonRuleOn()) && [now.createdBy, now.updatedBy, now.submittedBy].some((u) => u && String(u) === String(ctx.userId))) {
      throw ApiError.forbidden('You prepared this proforma, so you cannot approve it. Another account with the right to approve must do this step.');
    }
    const p = await ProformaService.move(id, [ProformaStatus.REVIEW], { status: ProformaStatus.APPROVED, approvedBy: ctx.userId ?? null, approvedAt: new Date(), reviewNote: '' }, 'This proforma is not waiting for approval');
    await ProformaService.audit(ctx, 'PROFORMA_APPROVE', p, { status: ProformaStatus.REVIEW });
    void eventBus.emit('marketing.proforma.status', { proformaId: p._id, status: p.status }, ctx.userId);
    return p;
  }
  static async sendBack(id: string, note: unknown, ctx: MarketingCtx) {
    const reviewNote = text(note, 'Reason', 1000); if (!reviewNote) throw ApiError.badRequest('Write what has to change');
    const p = await ProformaService.move(id, [ProformaStatus.REVIEW, ProformaStatus.APPROVED], { status: ProformaStatus.DRAFT, reviewNote, approvedBy: null, approvedAt: null }, 'Only a proforma that waits for approval can be sent back');
    await ProformaService.audit(ctx, 'PROFORMA_RETURN', p, { status: ProformaStatus.REVIEW });
    void eventBus.emit('marketing.proforma.status', { proformaId: p._id, status: 'RETURNED' }, ctx.userId);
    return p;
  }
  /** One atomic step, so two people cannot both move the same document. */
  private static async move(id: string, from: ProformaStatus[], set: Record<string, unknown>, refusal: string) {
    if (!Types.ObjectId.isValid(id)) throw ApiError.badRequest('Invalid proforma id');
    const p = await Proforma.findOneAndUpdate({ _id: id, status: { $in: from } }, { $set: set }, { new: true });
    if (p) return p;
    if (!(await Proforma.exists({ _id: id }))) throw ApiError.notFound('Proforma not found');
    throw ApiError.badRequest(refusal);
  }

  /** How and when the client got it, and when to ask for an answer. */
  static async deliver(id: string, input: Record<string, any>, ctx: MarketingCtx) {
    if (!DELIVERY_METHODS.includes(input.method)) throw ApiError.badRequest('Choose how the proforma was sent');
    const at = input.at ? new Date(String(input.at)) : new Date(); if (Number.isNaN(at.getTime()) || at.getTime() > Date.now() + 86_400_000) throw ApiError.badRequest('The sending date is not valid');
    const { followUpDays } = (await getConfig()).proforma;
    const followUpAt = input.followUpAt === null ? null : input.followUpAt ? toCalendarDate(input.followUpAt, 'Follow-up date') : addDays(at, followUpDays);
    const p = await Proforma.findOneAndUpdate({ _id: id, status: { $in: [ProformaStatus.ISSUED, ProformaStatus.ACCEPTED] } }, { $push: { deliveries: { at, by: ctx.userId ?? null, method: input.method, to: text(input.to, 'Recipient', 200), note: text(input.note, 'Note', 500), emailId: input.emailId ?? null } }, $set: { followUpAt } }, { new: true });
    if (!p) throw ApiError.badRequest('Issue the proforma before sending it to the client');
    await ProformaService.audit(ctx, 'PROFORMA_DELIVERED', p);
    void eventBus.emit('marketing.proforma.delivered', { proformaId: p._id, method: input.method }, ctx.userId);
    return p;
  }

  /** Rule 4: once issued the document is frozen — only DRAFTs can be edited. */
  static async update(id: string, input: Record<string, any>, ctx: MarketingCtx) {
    const proforma = await Proforma.findById(id);
    if (!proforma) throw ApiError.notFound('Proforma not found');
    if (proforma.status !== ProformaStatus.DRAFT) {
      throw ApiError.forbidden(`Only DRAFT proformas can be edited (current status: ${proforma.status})`);
    }
    const oldValues = proforma.toObject();

    if (input.companyId !== undefined || input.siteId !== undefined) {
      const { company, site } = await ProformaService.resolveRecipient(
        input.companyId ?? proforma.companyId,
        input.siteId ?? proforma.siteId
      );
      proforma.companyId = company._id;
      proforma.siteId = site._id;
    }
    const oldRate = proforma.exchangeRate || 1;
    applyTerms(proforma, input);
    if (proforma.exchangeRate !== oldRate && input.items === undefined) throw ApiError.badRequest('Send the service lines again when the currency changes');
    if (input.items !== undefined) {
      proforma.items = (await ProformaService.resolveItems(input.items, proforma.exchangeRate)) as any;
      if (input.shiftNote === undefined) proforma.shiftNote = buildShiftNote(proforma.items as any);
    }
    applyTotals(proforma);
    if (input.validityDays !== undefined) {
      proforma.validityDays = normalizeValidityDays(input.validityDays);
      proforma.validityDate = addDays(proforma.issueDate, proforma.validityDays);
    }
    if (input.issueDate !== undefined) {
      proforma.issueDate = toCalendarDate(input.issueDate, 'issueDate');
      proforma.validityDate = addDays(proforma.issueDate, proforma.validityDays);
    }
    if (input.shiftNote !== undefined) proforma.shiftNote = text(input.shiftNote, 'Shift note', 4000);
    if (input.notes !== undefined) proforma.notes = text(input.notes, 'Notes', 4000);
    if (input.internalNotes !== undefined) proforma.internalNotes = text(input.internalNotes, 'Internal notes', 4000);
    if (input.deliveryEmailPdf !== undefined) {
      proforma.deliveryEmailPdf = input.deliveryEmailPdf === true || input.deliveryEmailPdf === 'true';
    }
    if (input.deliveryHardCopy !== undefined) {
      proforma.deliveryHardCopy = input.deliveryHardCopy === true || input.deliveryHardCopy === 'true';
    }
    proforma.updatedBy = (ctx.userId ?? null) as any;
    await proforma.save();

    await ProformaService.audit(ctx, 'PROFORMA_UPDATE', proforma, oldValues);
    await eventBus.emit('marketing.proforma.updated', { proformaId: proforma._id }, ctx.userId);
    return proforma;
  }

  static async issue(id: string, ctx: MarketingCtx) {
    const proforma = await Proforma.findById(id);
    if (!proforma) throw ApiError.notFound('Proforma not found');
    const from = proforma.status;
    if (from !== ProformaStatus.DRAFT && from !== ProformaStatus.APPROVED) {
      throw ApiError.badRequest(from === ProformaStatus.REVIEW ? 'This proforma is waiting for approval' : `Only a DRAFT proforma can be issued (current status: ${from})`);
    }
    if (from === ProformaStatus.DRAFT && approvalNeeded(proforma, await getConfig())) throw ApiError.badRequest('This proforma needs approval before it can be issued. Send it for approval first.');
    // Re-check the commercial preconditions at issue time: companies/sites/roles
    // may have been deactivated while the draft was being prepared.
    await ProformaService.resolveRecipient(proforma.companyId, proforma.siteId);

    // Nothing on the page may have changed since it was read, or somebody would issue a price nobody saw.
    const issued = await Proforma.findOneAndUpdate({ _id: proforma._id, status: from, updatedAt: proforma.updatedAt }, { $set: { status: ProformaStatus.ISSUED, issuedAt: new Date(), issuedBy: ctx.userId ?? null } }, { new: true });
    if (!issued) throw ApiError.conflict('Somebody just changed this proforma. Check it again before issuing.');
    if (issued.previousId) {
      const old = await Proforma.findOneAndUpdate({ _id: issued.previousId, status: { $in: [ProformaStatus.ISSUED, ProformaStatus.EXPIRED] } }, { $set: { status: ProformaStatus.WITHDRAWN, supersededBy: issued._id } }, { new: true });
      if (old) await ProformaService.audit(ctx, 'PROFORMA_WITHDRAWN', old, { status: ProformaStatus.ISSUED });
      else await Proforma.updateOne({ _id: issued.previousId }, { $set: { supersededBy: issued._id } });
    }

    await ProformaService.audit(ctx, 'PROFORMA_ISSUE', issued, { status: from });
    void eventBus.emit('marketing.proforma.status', { proformaId: issued._id, status: issued.status }, ctx.userId);
    return issued;
  }

  /** Lifecycle move (accept / expire / convert / cancel) per the transition map. */
  static async setStatus(id: string, nextStatusRaw: unknown, ctx: MarketingCtx, noteRaw?: unknown) {
    const next = String(nextStatusRaw ?? '').toUpperCase() as ProformaStatus;
    if (!Object.values(ProformaStatus).includes(next)) {
      throw ApiError.badRequest(`status must be one of: ${Object.values(ProformaStatus).join(', ')}`);
    }
    // These have their own routes and their own rights: review, approve, send back and issue.
    if ([ProformaStatus.DRAFT, ProformaStatus.REVIEW, ProformaStatus.APPROVED, ProformaStatus.ISSUED].includes(next)) throw ApiError.badRequest('Use the approve or issue step for this');
    const note = text(noteRaw, 'Note', 1000);
    const proforma = await Proforma.findById(id);
    if (!proforma) throw ApiError.notFound('Proforma not found');

    const allowed = PROFORMA_TRANSITIONS[proforma.status] ?? [];
    if (!allowed.includes(next)) {
      throw ApiError.badRequest(
        `A ${proforma.status} proforma cannot move to ${next} (allowed: ${allowed.join(', ') || 'none'})`
      );
    }
    const oldStatus = proforma.status;
    proforma.status = next;
    if (next === ProformaStatus.CANCELLED) proforma.cancelledAt = new Date();
    if (next === ProformaStatus.ACCEPTED || next === ProformaStatus.REJECTED) { proforma.respondedAt = new Date(); proforma.followUpAt = null; }
    if (note) proforma.responseNote = note;
    await proforma.save();

    await ProformaService.audit(ctx, `PROFORMA_${next}`, proforma, { status: oldStatus });
    void eventBus.emit('marketing.proforma.status', { proformaId: proforma._id, status: next }, ctx.userId);
    return proforma;
  }

  /**
   * Atomic per-year allocation: 'PF/VGT/<YEAR>/<NNNN>'. Numbers are never
   * reused, even when a draft is cancelled (rule 7).
   */
  private static async nextNumber(prefix = 'PF/VGT'): Promise<string> {
    const year = new Date().getFullYear();
    const counter = await ProformaSequence.findOneAndUpdate(
      { key: `PROFORMA-VGT-${year}` },
      { $inc: { seq: 1 } },
      { new: true, upsert: true, setDefaultsOnInsert: true }
    );
    return `${prefix}/${year}/${String(counter!.seq).padStart(4, '0')}`;
  }

  private static async audit(
    ctx: MarketingCtx,
    action: string,
    doc: IProforma,
    oldValues?: unknown
  ) {
    if (!ctx.userId || !doc) return;
    await AuditLog.create({
      userId: ctx.userId,
      action,
      entity: 'Proforma',
      entityId: doc._id,
      oldValues: oldValues ?? undefined,
      newValues: doc.toObject(),
      ipAddress: ctx.ip,
      userAgent: ctx.ua,
    });
  }
}
