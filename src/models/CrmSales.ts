import mongoose, { Schema, Document, Types } from 'mongoose';
import type { ICrmNeed } from './Crm';

/**
 * SALES & CRM, second half: surveys, tenders, agreements, client care, email,
 * saved views and reminders. Accounts, contacts, deals and activities are in Crm.ts.
 */
const user = { type: Schema.Types.ObjectId, ref: 'User', default: null };
const text = (max: number) => ({ type: String, default: '', trim: true, maxlength: max });
const money = { type: Number, min: 0, default: 0 };
const needs = [{ _id: false, roleId: { type: Schema.Types.ObjectId, ref: 'ServiceRole', default: null }, roleName: String, posts: Number, multiplier: Number, monthlyRate: Number, headcount: Number, manpower: { type: Boolean, default: true } }];
export interface ILogLine { state: string; at: Date; by?: Types.ObjectId | null; note: string }
const log = [{ _id: false, state: String, at: Date, by: user, note: { type: String, default: '' } }];

// ── Site survey ────────────────────────────────────────────────────────────
export const SURVEY_STATUSES = ['DRAFT', 'SCHEDULED', 'COMPLETED', 'CANCELLED'] as const;
export const REPORT_STATES = ['NONE', 'PENDING', 'APPROVED', 'RETURNED'] as const;
export interface ICrmSurvey extends Document {
  code: string; accountId: Types.ObjectId; dealId?: Types.ObjectId | null; unit: string; siteName: string; siteAddress: string; siteType: string; purpose: string; needs: ICrmNeed[]; shift: string; qualifications: string;
  entryExit: string; risks: string; startWanted?: Date | null; visitAt?: Date | null; officerId?: Types.ObjectId | null; estimatedGuards: number; assumptions: string; feedback: string; nextAction: string; report: string;
  status: (typeof SURVEY_STATUSES)[number]; approval: (typeof REPORT_STATES)[number]; approvedBy?: Types.ObjectId | null; approvedAt?: Date | null; appliedAt?: Date | null; log: ILogLine[]; createdBy?: Types.ObjectId | null; createdAt: Date; updatedAt: Date;
}
const surveySchema = new Schema<ICrmSurvey>({
  code: { type: String, required: true, unique: true },
  accountId: { type: Schema.Types.ObjectId, ref: 'CrmAccount', required: true, index: true },
  dealId: { type: Schema.Types.ObjectId, ref: 'CrmDeal', default: null, index: true },
  unit: { type: String, default: 'security' }, siteName: { ...text(200), required: true }, siteAddress: text(400), siteType: text(60), purpose: text(500), needs,
  shift: text(200), qualifications: text(1000), entryExit: text(2000), risks: text(4000), startWanted: { type: Date, default: null }, visitAt: { type: Date, default: null }, officerId: user,
  estimatedGuards: { type: Number, min: 0, default: 0 }, assumptions: text(2000), feedback: text(2000), nextAction: text(300), report: text(6000),
  status: { type: String, enum: SURVEY_STATUSES, default: 'DRAFT' }, approval: { type: String, enum: REPORT_STATES, default: 'NONE' }, approvedBy: user, approvedAt: { type: Date, default: null },
  /** When the approved posts were copied onto the deal. */
  appliedAt: { type: Date, default: null }, log, createdBy: user,
}, { timestamps: true, collection: 'crm_surveys' });
surveySchema.index({ status: 1, visitAt: 1 });

// ── Tender ─────────────────────────────────────────────────────────────────
export const TENDER_STATUSES = ['NEW', 'ELIGIBILITY', 'DECISION', 'PREPARATION', 'REVIEW', 'APPROVED', 'SUBMITTED', 'EVALUATION', 'WON', 'LOST', 'CANCELLED', 'NO_GO'] as const;
export type TenderStatus = (typeof TENDER_STATUSES)[number];
export const DOC_STATES = ['MISSING', 'RECEIVED', 'DRAFTED', 'REVIEWED', 'APPROVED', 'SUBMITTED'] as const;
export interface ITenderDoc { key: string; name: string; required: boolean; state: (typeof DOC_STATES)[number]; fileId?: Types.ObjectId | null; note: string; at?: Date | null; by?: Types.ObjectId | null }
export interface ICrmTender extends Document {
  code: string; title: string; reference: string; accountId: Types.ObjectId; dealId?: Types.ObjectId | null; unit: string; category: string; source: string; url: string; publishedAt?: Date | null; discoveredAt: Date; deadline: Date; timeZone: string;
  eligibility: string; registrations: string; bidSecurity: { amount: number; type: string; expiresAt?: Date | null }; inspectionAt?: Date | null; clarifyBy?: Date | null; clarifications: { _id?: Types.ObjectId; question: string; answer: string; askedAt: Date; answeredAt?: Date | null }[];
  technical: string; financial: string; officerId?: Types.ObjectId | null; reviewerIds: Types.ObjectId[]; bidAmount: number; estimatedCost?: number | null; months: number; status: TenderStatus; go?: { yes: boolean; why: string; at: Date; by?: Types.ObjectId | null } | null;
  approval?: { state: 'PENDING' | 'APPROVED' | 'RETURNED'; at: Date; by?: Types.ObjectId | null; note: string; amount: number; exception: boolean } | null; submission?: { at: Date; by?: Types.ObjectId | null; method: string; receipt: string; late: boolean; exception: string } | null;
  versions: { no: number; at: Date; by?: Types.ObjectId | null; bidAmount: number; technical: string; financial: string; docs: ITenderDoc[]; fileIds: Types.ObjectId[]; receipt: string }[];
  outcome?: { result: 'WON' | 'LOST' | 'CANCELLED'; at: Date; awardedAt?: Date | null; value: number; reason: string; winner: string } | null; checklist: ITenderDoc[]; notes: string; log: ILogLine[]; createdBy?: Types.ObjectId | null; archivedAt?: Date | null; createdAt: Date; updatedAt: Date;
}
const docSchema = { _id: false, key: String, name: String, required: { type: Boolean, default: true }, state: { type: String, enum: DOC_STATES, default: 'MISSING' }, fileId: { type: Schema.Types.ObjectId, ref: 'FileAttachment', default: null }, note: { type: String, default: '' }, at: { type: Date, default: null }, by: user };
const tenderSchema = new Schema<ICrmTender>({
  code: { type: String, required: true, unique: true }, title: { ...text(300), required: true }, reference: text(120),
  accountId: { type: Schema.Types.ObjectId, ref: 'CrmAccount', required: true, index: true }, dealId: { type: Schema.Types.ObjectId, ref: 'CrmDeal', default: null },
  unit: { type: String, default: 'security' }, category: text(80), source: text(200), url: text(500), publishedAt: { type: Date, default: null }, discoveredAt: { type: Date, default: Date.now }, deadline: { type: Date, required: true }, timeZone: { type: String, default: 'Africa/Addis_Ababa', maxlength: 60 },
  eligibility: text(4000), registrations: text(2000), bidSecurity: { amount: money, type: text(80), expiresAt: { type: Date, default: null } }, inspectionAt: { type: Date, default: null }, clarifyBy: { type: Date, default: null },
  clarifications: [{ question: text(2000), answer: text(4000), askedAt: { type: Date, default: Date.now }, answeredAt: { type: Date, default: null } }], technical: text(6000), financial: text(6000),
  officerId: user, reviewerIds: [{ type: Schema.Types.ObjectId, ref: 'User' }], bidAmount: money, estimatedCost: { type: Number, min: 0, default: null }, months: { type: Number, min: 0, max: 120, default: 0 },
  status: { type: String, enum: TENDER_STATUSES, default: 'NEW' }, go: { type: Schema.Types.Mixed, default: null }, approval: { type: Schema.Types.Mixed, default: null }, submission: { type: Schema.Types.Mixed, default: null },
  /** What was really handed in. Never changed afterwards. */
  versions: { type: [Schema.Types.Mixed] as any, default: [] }, outcome: { type: Schema.Types.Mixed, default: null }, checklist: [docSchema], notes: text(4000), log, createdBy: user, archivedAt: { type: Date, default: null },
}, { timestamps: true, collection: 'crm_tenders' });
tenderSchema.index({ status: 1, deadline: 1 });
tenderSchema.index({ dealId: 1 }, { unique: true, partialFilterExpression: { dealId: { $type: 'objectId' }, archivedAt: null } });

// ── Agreement with a client ────────────────────────────────────────────────
export const CONTRACT_STATUSES = ['DRAFT', 'PENDING_APPROVAL', 'PENDING_SIGNATURE', 'ACTIVE', 'RENEWED', 'TERMINATED'] as const;
/** Expiring and expired are worked out from the end date, so they are never out of date. */
export type ContractState = (typeof CONTRACT_STATUSES)[number] | 'EXPIRING' | 'EXPIRED';
export interface ICrmContract extends Document {
  number: string; title: string; accountId: Types.ObjectId; dealId?: Types.ObjectId | null; unit: string; start: Date; end: Date; status: (typeof CONTRACT_STATUSES)[number]; live: boolean; monthlyValue: number; oneTimeValue: number; value: number; billing: string; paymentTerms: string;
  scope: string; needs: ICrmNeed[]; siteIds: Types.ObjectId[]; properties: string[]; noticeDays: number; renewalOwnerId?: Types.ObjectId | null; approvedBy?: Types.ObjectId | null; approvedAt?: Date | null; submittedBy?: Types.ObjectId | null; signedAt?: Date | null; signedBy: string; signatureNote: string;
  terminatedAt?: Date | null; terminationReason: string; previousId?: Types.ObjectId | null; nextId?: Types.ObjectId | null; renewalDealId?: Types.ObjectId | null; versions: { no: number; at: Date; by?: Types.ObjectId | null; why: string; before: Record<string, unknown> }[]; notes: string; log: ILogLine[];
  createdBy?: Types.ObjectId | null; createdAt: Date; updatedAt: Date;
}
const contractSchema = new Schema<ICrmContract>({
  number: { type: String, required: true, unique: true, trim: true, maxlength: 60 }, title: text(200), accountId: { type: Schema.Types.ObjectId, ref: 'CrmAccount', required: true, index: true },
  dealId: { type: Schema.Types.ObjectId, ref: 'CrmDeal', default: null }, unit: { type: String, default: 'security' }, start: { type: Date, required: true }, end: { type: Date, required: true },
  status: { type: String, enum: CONTRACT_STATUSES, default: 'DRAFT' },
  /** False once terminated: only one live agreement per deal and per renewed agreement. */
  live: { type: Boolean, default: true }, monthlyValue: money, oneTimeValue: money, value: money, billing: { type: String, default: 'MONTHLY' }, paymentTerms: text(500), scope: text(6000), needs,
  siteIds: [{ type: Schema.Types.ObjectId, ref: 'Site' }], properties: { type: [String], default: [] }, noticeDays: { type: Number, min: 0, max: 365, default: 90 }, renewalOwnerId: user, approvedBy: user, approvedAt: { type: Date, default: null }, submittedBy: user,
  signedAt: { type: Date, default: null }, signedBy: text(160), signatureNote: text(500), terminatedAt: { type: Date, default: null }, terminationReason: text(500), previousId: { type: Schema.Types.ObjectId, ref: 'CrmContract', default: null }, nextId: { type: Schema.Types.ObjectId, ref: 'CrmContract', default: null },
  renewalDealId: { type: Schema.Types.ObjectId, ref: 'CrmDeal', default: null }, versions: { type: [Schema.Types.Mixed] as any, default: [] }, notes: text(4000), log, createdBy: user,
}, { timestamps: true, collection: 'crm_contracts' });
contractSchema.index({ status: 1, end: 1 });
contractSchema.index({ siteIds: 1 });
contractSchema.index({ dealId: 1 }, { unique: true, partialFilterExpression: { dealId: { $type: 'objectId' }, live: true } });
contractSchema.index({ previousId: 1 }, { unique: true, partialFilterExpression: { previousId: { $type: 'objectId' }, live: true } });

// ── Client care: feedback, complaints, reviews and growth ideas ────────────
export const ISSUE_TYPES = ['COMPLAINT', 'FEEDBACK', 'REVIEW', 'GROWTH'] as const;
export const ISSUE_STATUSES = ['OPEN', 'IN_PROGRESS', 'RESOLVED'] as const;
export interface ICrmIssue extends Document {
  code: string; type: (typeof ISSUE_TYPES)[number]; accountId: Types.ObjectId; siteId?: Types.ObjectId | null; contactId?: Types.ObjectId | null; title: string; detail: string; severity: 'LOW' | 'MEDIUM' | 'HIGH'; status: (typeof ISSUE_STATUSES)[number]; confidential: boolean; ownerId?: Types.ObjectId | null; dueAt?: Date | null;
  resolution: string; resolvedAt?: Date | null; score?: number | null; dealId?: Types.ObjectId | null; log: ILogLine[]; createdBy?: Types.ObjectId | null; createdAt: Date; updatedAt: Date;
}
const issueSchema = new Schema<ICrmIssue>({
  code: { type: String, required: true, unique: true }, type: { type: String, enum: ISSUE_TYPES, required: true }, accountId: { type: Schema.Types.ObjectId, ref: 'CrmAccount', required: true, index: true }, siteId: { type: Schema.Types.ObjectId, ref: 'Site', default: null }, contactId: { type: Schema.Types.ObjectId, ref: 'CrmContact', default: null },
  title: { ...text(200), required: true }, detail: text(4000), severity: { type: String, enum: ['LOW', 'MEDIUM', 'HIGH'], default: 'MEDIUM' }, status: { type: String, enum: ISSUE_STATUSES, default: 'OPEN' }, confidential: { type: Boolean, default: false }, ownerId: user, dueAt: { type: Date, default: null },
  resolution: text(2000), resolvedAt: { type: Date, default: null }, score: { type: Number, min: 1, max: 5, default: null }, dealId: { type: Schema.Types.ObjectId, ref: 'CrmDeal', default: null }, log, createdBy: user,
}, { timestamps: true, collection: 'crm_issues' });
issueSchema.index({ status: 1, dueAt: 1 });

// ── Email ──────────────────────────────────────────────────────────────────
export interface ICrmTemplate extends Document { name: string; purpose: 'PERSONAL' | 'CAMPAIGN'; subject: { en: string; am: string }; body: { en: string; am: string }; archivedAt?: Date | null; updatedAt: Date }
const templateSchema = new Schema<ICrmTemplate>({
  name: { ...text(120), required: true }, purpose: { type: String, enum: ['PERSONAL', 'CAMPAIGN'], default: 'PERSONAL' },
  subject: { en: text(200), am: text(200) }, body: { en: text(10000), am: text(10000) }, archivedAt: { type: Date, default: null },
}, { timestamps: true, collection: 'crm_email_templates' });

export interface IAudience { orgTypes: string[]; industries: string[]; cities: string[]; statuses: string[]; ownerIds: string[]; tags: string[]; onlyConsent: boolean }
export interface ICrmSegment extends Document { name: string; audience: IAudience; createdBy?: Types.ObjectId | null }
const audience = { orgTypes: [String], industries: [String], cities: [String], statuses: [String], ownerIds: [String], tags: [String], onlyConsent: { type: Boolean, default: false } };
const segmentSchema = new Schema<ICrmSegment>({ name: { ...text(120), required: true }, audience, createdBy: user }, { timestamps: true, collection: 'crm_segments' });

export const CAMPAIGN_STATUSES = ['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'SCHEDULED', 'SENDING', 'PAUSED', 'DONE', 'CANCELLED'] as const;
export interface ICrmCampaign extends Document {
  name: string; purpose: string; unit: string; audience: IAudience; basis: string; subject: { en: string; am: string }; body: { en: string; am: string }; language: 'CLIENT' | 'en' | 'am'; fromName: string; replyTo: string; status: (typeof CAMPAIGN_STATUSES)[number]; scheduledAt?: Date | null;
  submittedBy?: Types.ObjectId | null; approvedBy?: Types.ObjectId | null; approvedAt?: Date | null; startedAt?: Date | null; finishedAt?: Date | null; pausedWhy: string; lockedAt?: Date | null; log: ILogLine[]; createdBy?: Types.ObjectId | null; createdAt: Date; updatedAt: Date;
}
const campaignSchema = new Schema<ICrmCampaign>({
  name: { ...text(160), required: true }, purpose: text(500), unit: { type: String, default: 'security' }, audience,
  /** Why we may write to people who never said yes, for example "active clients of the guard service". */
  basis: text(300), subject: { en: text(200), am: text(200) }, body: { en: text(10000), am: text(10000) }, language: { type: String, enum: ['CLIENT', 'en', 'am'], default: 'CLIENT' },
  fromName: text(120), replyTo: text(200), status: { type: String, enum: CAMPAIGN_STATUSES, default: 'DRAFT' }, scheduledAt: { type: Date, default: null }, submittedBy: user, approvedBy: user, approvedAt: { type: Date, default: null }, startedAt: { type: Date, default: null }, finishedAt: { type: Date, default: null },
  pausedWhy: text(300), lockedAt: { type: Date, default: null }, log, createdBy: user,
}, { timestamps: true, collection: 'crm_campaigns' });
campaignSchema.index({ status: 1, scheduledAt: 1 });

/** QUEUED → SENDING → SENT means the provider accepted it. DELIVERED, BOUNCED and COMPLAINED only ever come from the provider. */
export const EMAIL_STATUSES = ['QUEUED', 'SENDING', 'SENT', 'DELIVERED', 'BOUNCED', 'COMPLAINED', 'FAILED', 'SKIPPED'] as const;
export interface ICrmEmail extends Document {
  kind: 'PERSONAL' | 'CAMPAIGN' | 'TEST'; campaignId?: Types.ObjectId | null; accountId?: Types.ObjectId | null; contactId?: Types.ObjectId | null; dealId?: Types.ObjectId | null; proformaId?: Types.ObjectId | null; to: string; toName: string; subject: string; body: string; fileIds: Types.ObjectId[];
  status: (typeof EMAIL_STATUSES)[number]; provider: string; providerId: string; error: string; attempts: number; sentAt?: Date | null; openedAt?: Date | null; clickedAt?: Date | null; repliedAt?: Date | null; token: string; requestKey?: string; createdBy?: Types.ObjectId | null; createdAt: Date; updatedAt: Date;
}
const emailSchema = new Schema<ICrmEmail>({
  kind: { type: String, enum: ['PERSONAL', 'CAMPAIGN', 'TEST'], required: true }, campaignId: { type: Schema.Types.ObjectId, ref: 'CrmCampaign', default: null }, accountId: { type: Schema.Types.ObjectId, ref: 'CrmAccount', default: null, index: true },
  contactId: { type: Schema.Types.ObjectId, ref: 'CrmContact', default: null }, dealId: { type: Schema.Types.ObjectId, ref: 'CrmDeal', default: null }, proformaId: { type: Schema.Types.ObjectId, ref: 'Proforma', default: null }, to: { type: String, required: true, lowercase: true, trim: true }, toName: text(200),
  subject: text(300), body: text(20000), fileIds: [{ type: Schema.Types.ObjectId, ref: 'FileAttachment' }], status: { type: String, enum: EMAIL_STATUSES, default: 'QUEUED' }, provider: { type: String, default: '' }, providerId: { type: String, default: '' }, error: text(500), attempts: { type: Number, default: 0 },
  sentAt: { type: Date, default: null }, openedAt: { type: Date, default: null }, clickedAt: { type: Date, default: null }, repliedAt: { type: Date, default: null }, token: { type: String, default: '' },
  /** Made by the page for one press of "Send", so pressing twice sends once. */
  requestKey: { type: String }, createdBy: user,
}, { timestamps: true, collection: 'crm_emails' });
emailSchema.index({ requestKey: 1 }, { unique: true, partialFilterExpression: { requestKey: { $type: 'string' } } });
emailSchema.index({ createdAt: -1 });
// The same address can be in one campaign only once, however often it is prepared.
emailSchema.index({ campaignId: 1, to: 1 }, { unique: true, partialFilterExpression: { campaignId: { $type: 'objectId' } } });
emailSchema.index({ campaignId: 1, status: 1 });
emailSchema.index({ token: 1 });
emailSchema.index({ providerId: 1 });

/** Addresses that asked for no more campaigns. Kept by address, so a new contact with the same address stays out too. */
export interface ICrmOptOut extends Document { email: string; why: string; at: Date }
const optOutSchema = new Schema<ICrmOptOut>({ email: { type: String, required: true, unique: true, lowercase: true, trim: true }, why: { type: String, default: '' }, at: { type: Date, default: Date.now } }, { collection: 'crm_opt_outs' });

// ── Saved views and reminders ──────────────────────────────────────────────
export interface ICrmView extends Document { userId: Types.ObjectId; page: string; name: string; filters: Record<string, string> }
const viewSchema = new Schema<ICrmView>({ userId: { type: Schema.Types.ObjectId, ref: 'User', required: true }, page: { type: String, required: true, maxlength: 40 }, name: { ...text(60), required: true }, filters: { type: Schema.Types.Mixed, default: {} } }, { timestamps: true, collection: 'crm_views', minimize: false });
viewSchema.index({ userId: 1, page: 1, name: 1 }, { unique: true });

/** One row per person and reason, so the same reminder is never sent twice. */
export interface ICrmReminder extends Document { key: string; userId: Types.ObjectId; at: Date }
const reminderSchema = new Schema<ICrmReminder>({ key: { type: String, required: true }, userId: { type: Schema.Types.ObjectId, ref: 'User', required: true }, at: { type: Date, default: Date.now, expires: 400 * 86_400 } }, { collection: 'crm_reminders' });
reminderSchema.index({ userId: 1, key: 1 }, { unique: true });

export const CrmSurvey = mongoose.model<ICrmSurvey>('CrmSurvey', surveySchema);
export const CrmTender = mongoose.model<ICrmTender>('CrmTender', tenderSchema);
export const CrmContract = mongoose.model<ICrmContract>('CrmContract', contractSchema);
export const CrmIssue = mongoose.model<ICrmIssue>('CrmIssue', issueSchema);
export const CrmTemplate = mongoose.model<ICrmTemplate>('CrmTemplate', templateSchema);
export const CrmSegment = mongoose.model<ICrmSegment>('CrmSegment', segmentSchema);
export const CrmCampaign = mongoose.model<ICrmCampaign>('CrmCampaign', campaignSchema);
export const CrmEmail = mongoose.model<ICrmEmail>('CrmEmail', emailSchema);
export const CrmOptOut = mongoose.model<ICrmOptOut>('CrmOptOut', optOutSchema);
export const CrmView = mongoose.model<ICrmView>('CrmView', viewSchema);
export const CrmReminder = mongoose.model<ICrmReminder>('CrmReminder', reminderSchema);
