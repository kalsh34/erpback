import mongoose, { Schema, Document, Types } from 'mongoose';

/**
 * SALES & CRM collections. See docs/CRM_DESIGN.md.
 * An account may be linked to a ProformaCompany (quoting) and to an operations
 * Company (delivery); the CRM never copies their data, it reads it live.
 */

/** Text stored in both app languages. */
export interface BiText { en: string; am: string }
const biText = { en: { type: String, default: '' }, am: { type: String, default: '' } };

export const ACCOUNT_STATUSES = ['PROSPECT', 'CUSTOMER', 'FORMER'] as const;
export const CONTACT_ROLES = ['DECISION_MAKER', 'CHAMPION', 'INFLUENCER', 'FINANCE', 'USER', 'BLOCKER', 'UNKNOWN'] as const;
export const ACTIVITY_TYPES = ['NOTE', 'CALL', 'EMAIL', 'MEETING', 'SITE_VISIT', 'MESSAGE', 'TASK', 'DRAFT', 'SYSTEM'] as const;
export const DEAL_STATUSES = ['OPEN', 'WON', 'LOST'] as const;
export const DEAL_KINDS = ['NEW', 'RENEWAL', 'EXPANSION'] as const;
export const STAGE_REQUIREMENTS = ['amount', 'decisionMaker', 'nextStep', 'closeDate', 'proforma'] as const;
export const AGENTS = ['QUALIFIER', 'DATA_STEWARD', 'FOLLOW_UP', 'DEAL_RISK', 'QUOTE', 'RENEWAL'] as const;
export const AUTONOMY = ['OFF', 'SUGGEST', 'AUTO'] as const;
export const ACTION_KINDS = [
  'CREATE_TASK', 'DRAFT_MESSAGE', 'ASSIGN_OWNER', 'LINK_ERP', 'CREATE_RENEWAL_DEAL', 'MOVE_STAGE', 'MERGE_ACCOUNTS', 'CREATE_PROFORMA_DRAFT',
] as const;
export const TRIGGERS = [
  'DEAL_CREATED', 'LEAD_INBOUND', 'STAGE_CHANGED', 'DEAL_IDLE', 'PROFORMA_ISSUED', 'PROFORMA_ACCEPTED', 'DEAL_WON', 'DEAL_LOST',
] as const;

export type AgentKey = (typeof AGENTS)[number];
export type Autonomy = (typeof AUTONOMY)[number];
export type ActionKind = (typeof ACTION_KINDS)[number];
export type Trigger = (typeof TRIGGERS)[number];
export type StageRequirement = (typeof STAGE_REQUIREMENTS)[number];

// ── Account ────────────────────────────────────────────────────────────────
export interface ICrmAccount extends Document {
  name: string; nameAm: string; nameKey: string; industry: string; city: string; address: string;
  phone: string; phoneKey: string; email: string; website: string; tin: string;
  status: (typeof ACCOUNT_STATUSES)[number]; source: string; language: 'en' | 'am'; tags: string[];
  ownerId?: Types.ObjectId | null; proformaCompanyId?: Types.ObjectId | null; companyId?: Types.ObjectId | null;
  custom: Record<string, unknown>; mergedInto?: Types.ObjectId | null; archivedAt?: Date | null;
  lastActivityAt?: Date | null; createdAt: Date; updatedAt: Date;
}
const accountSchema = new Schema<ICrmAccount>({
  name: { type: String, required: true, trim: true, maxlength: 200 },
  nameAm: { type: String, default: '', trim: true, maxlength: 200 },
  nameKey: { type: String, default: '', index: true },
  industry: { type: String, default: '', trim: true, maxlength: 120 },
  city: { type: String, default: '', trim: true, maxlength: 120 },
  address: { type: String, default: '', trim: true, maxlength: 400 },
  phone: { type: String, default: '', trim: true, maxlength: 40 },
  phoneKey: { type: String, default: '', index: true },
  email: { type: String, default: '', trim: true, lowercase: true, maxlength: 200 },
  website: { type: String, default: '', trim: true, maxlength: 200 },
  tin: { type: String, default: '', trim: true, uppercase: true, maxlength: 40 },
  status: { type: String, enum: ACCOUNT_STATUSES, default: 'PROSPECT' },
  source: { type: String, default: '', trim: true, maxlength: 80 },
  language: { type: String, enum: ['en', 'am'], default: 'en' },
  tags: { type: [String], default: [] },
  ownerId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  proformaCompanyId: { type: Schema.Types.ObjectId, ref: 'ProformaCompany', default: null },
  companyId: { type: Schema.Types.ObjectId, ref: 'Company', default: null },
  custom: { type: Schema.Types.Mixed, default: {} },
  mergedInto: { type: Schema.Types.ObjectId, ref: 'CrmAccount', default: null },
  archivedAt: { type: Date, default: null },
  lastActivityAt: { type: Date, default: null },
}, { timestamps: true, collection: 'crm_accounts', minimize: false });
accountSchema.index({ archivedAt: 1, name: 1 });
// One live CRM account per ERP record, so two clicks on Import can never double a client.
for (const key of ['proformaCompanyId', 'companyId']) {
  accountSchema.index({ [key]: 1 }, { unique: true, partialFilterExpression: { [key]: { $type: 'objectId' }, archivedAt: null } });
}

// ── Contact ────────────────────────────────────────────────────────────────
export interface ICrmContact extends Document {
  accountId: Types.ObjectId; name: string; position: string; phone: string; phoneKey: string; email: string;
  role: (typeof CONTACT_ROLES)[number]; doNotContact: boolean; notes: string; archivedAt?: Date | null;
  createdAt: Date; updatedAt: Date;
}
const contactSchema = new Schema<ICrmContact>({
  accountId: { type: Schema.Types.ObjectId, ref: 'CrmAccount', required: true, index: true },
  name: { type: String, required: true, trim: true, maxlength: 160 },
  position: { type: String, default: '', trim: true, maxlength: 160 },
  phone: { type: String, default: '', trim: true, maxlength: 40 },
  phoneKey: { type: String, default: '', index: true },
  email: { type: String, default: '', trim: true, lowercase: true, maxlength: 200 },
  role: { type: String, enum: CONTACT_ROLES, default: 'UNKNOWN' },
  doNotContact: { type: Boolean, default: false },
  notes: { type: String, default: '', trim: true, maxlength: 2000 },
  archivedAt: { type: Date, default: null },
}, { timestamps: true, collection: 'crm_contacts' });

// ── Pipeline ───────────────────────────────────────────────────────────────
export interface ICrmStage {
  key: string; name: BiText; probability: number; slaDays: number; color: string; requires: StageRequirement[];
}
export interface ICrmPipeline extends Document { name: BiText; isDefault: boolean; stages: ICrmStage[]; proposalStage: string }
const pipelineSchema = new Schema<ICrmPipeline>({
  name: biText,
  isDefault: { type: Boolean, default: false },
  /** A deal moves here by itself when its proforma is issued. */
  proposalStage: { type: String, default: '' },
  stages: [{
    _id: false,
    key: { type: String, required: true }, name: biText,
    probability: { type: Number, min: 0, max: 100, required: true },
    slaDays: { type: Number, min: 1, max: 365, default: 14 },
    color: { type: String, default: '#3b82f6' },
    requires: { type: [String], enum: STAGE_REQUIREMENTS, default: [] },
  }],
}, { timestamps: true, collection: 'crm_pipelines' });
// Two first requests at once must not create two default pipelines.
pipelineSchema.index({ isDefault: 1 }, { unique: true, partialFilterExpression: { isDefault: true } });

// ── Deal ───────────────────────────────────────────────────────────────────
export interface ICrmNeed { roleId?: Types.ObjectId | null; roleName: string; posts: number; multiplier: number; monthlyRate: number; headcount: number; manpower: boolean }
export interface ICrmDeal extends Document {
  code: string; title: string; kind: (typeof DEAL_KINDS)[number]; accountId: Types.ObjectId; pipelineId: Types.ObjectId;
  stage: string; stageEnteredAt: Date; stageHistory: { stage: string; at: Date; by?: Types.ObjectId | null }[];
  status: (typeof DEAL_STATUSES)[number]; ownerId?: Types.ObjectId | null; needs: ICrmNeed[];
  monthlyValue: number; contractMonths: number; value: number; siteName: string; siteAddress: string;
  expectedCloseDate?: Date | null; nextStep: string; nextStepAt?: Date | null; source: string; competitor: string;
  proformaIds: Types.ObjectId[]; closedAt?: Date | null; lostReason: string; lostNote: string;
  handoff?: { state: 'RUNNING' | 'DONE'; startedAt?: Date; companyId?: Types.ObjectId; siteId?: Types.ObjectId; at?: Date; by?: Types.ObjectId } | null;
  custom: Record<string, unknown>; lastActivityAt?: Date | null; archivedAt?: Date | null; createdAt: Date; updatedAt: Date;
}
const dealSchema = new Schema<ICrmDeal>({
  code: { type: String, required: true, unique: true },
  title: { type: String, required: true, trim: true, maxlength: 200 },
  kind: { type: String, enum: DEAL_KINDS, default: 'NEW' },
  accountId: { type: Schema.Types.ObjectId, ref: 'CrmAccount', required: true, index: true },
  pipelineId: { type: Schema.Types.ObjectId, ref: 'CrmPipeline', required: true },
  stage: { type: String, required: true },
  stageEnteredAt: { type: Date, default: Date.now },
  stageHistory: [{ _id: false, stage: String, at: Date, by: { type: Schema.Types.ObjectId, ref: 'User', default: null } }],
  status: { type: String, enum: DEAL_STATUSES, default: 'OPEN' },
  ownerId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  needs: [{
    _id: false, roleId: { type: Schema.Types.ObjectId, ref: 'ServiceRole', default: null }, roleName: { type: String, default: '' },
    posts: { type: Number, min: 0, default: 0 }, multiplier: { type: Number, min: 0, default: 1 },
    monthlyRate: { type: Number, min: 0, default: 0 }, headcount: { type: Number, min: 0, default: 0 }, manpower: { type: Boolean, default: true },
  }],
  monthlyValue: { type: Number, min: 0, default: 0 },
  contractMonths: { type: Number, min: 1, max: 120, default: 12 },
  value: { type: Number, min: 0, default: 0 },
  siteName: { type: String, default: '', trim: true, maxlength: 200 },
  siteAddress: { type: String, default: '', trim: true, maxlength: 400 },
  expectedCloseDate: { type: Date, default: null },
  nextStep: { type: String, default: '', trim: true, maxlength: 300 },
  nextStepAt: { type: Date, default: null },
  source: { type: String, default: '', trim: true, maxlength: 80 },
  competitor: { type: String, default: '', trim: true, maxlength: 160 },
  proformaIds: [{ type: Schema.Types.ObjectId, ref: 'Proforma' }],
  closedAt: { type: Date, default: null },
  lostReason: { type: String, default: '', trim: true, maxlength: 120 },
  lostNote: { type: String, default: '', trim: true, maxlength: 1000 },
  handoff: { type: Schema.Types.Mixed, default: null },
  custom: { type: Schema.Types.Mixed, default: {} },
  lastActivityAt: { type: Date, default: null },
  archivedAt: { type: Date, default: null },
}, { timestamps: true, collection: 'crm_deals', minimize: false });
dealSchema.index({ status: 1, stage: 1 });
dealSchema.index({ proformaIds: 1 });
dealSchema.index({ updatedAt: -1 });

// ── Activity ───────────────────────────────────────────────────────────────
export interface ICrmActivity extends Document {
  type: (typeof ACTIVITY_TYPES)[number]; accountId: Types.ObjectId; dealId?: Types.ObjectId | null; contactId?: Types.ObjectId | null;
  subject: string; body: string; direction: 'IN' | 'OUT' | ''; channel: string; at: Date; dueAt?: Date | null; doneAt?: Date | null;
  ownerId?: Types.ObjectId | null; createdBy?: Types.ObjectId | null; by: string; createdAt: Date; updatedAt: Date;
}
const activitySchema = new Schema<ICrmActivity>({
  type: { type: String, enum: ACTIVITY_TYPES, required: true },
  accountId: { type: Schema.Types.ObjectId, ref: 'CrmAccount', required: true, index: true },
  dealId: { type: Schema.Types.ObjectId, ref: 'CrmDeal', default: null, index: true },
  contactId: { type: Schema.Types.ObjectId, ref: 'CrmContact', default: null },
  subject: { type: String, default: '', trim: true, maxlength: 300 },
  body: { type: String, default: '', trim: true, maxlength: 10000 },
  direction: { type: String, enum: ['IN', 'OUT', ''], default: '' },
  channel: { type: String, default: '', maxlength: 20 },
  at: { type: Date, default: Date.now },
  dueAt: { type: Date, default: null },
  doneAt: { type: Date, default: null },
  ownerId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  /** 'USER', an agent key, 'AUTOMATION', 'WEB' or 'ERP'. */
  by: { type: String, default: 'USER' },
}, { timestamps: true, collection: 'crm_activities' });
activitySchema.index({ at: -1 });
activitySchema.index({ type: 1, doneAt: 1, dueAt: 1 });

// ── Agent action: approval queue and permanent record ─────────────────────
export interface ICrmAgentAction extends Document {
  agent: string; kind: ActionKind; risk: 'LOW' | 'MEDIUM' | 'HIGH'; status: 'PROPOSED' | 'EXECUTED' | 'DISMISSED' | 'FAILED' | 'EXPIRED';
  auto: boolean; title: BiText; why: BiText; priority: number; payload: Record<string, unknown>; dedupeKey: string;
  accountId?: Types.ObjectId | null; dealId?: Types.ObjectId | null; decidedBy?: Types.ObjectId | null; decidedAt?: Date | null;
  result: string; createdAt: Date; updatedAt: Date;
}
const actionSchema = new Schema<ICrmAgentAction>({
  agent: { type: String, required: true },
  kind: { type: String, enum: ACTION_KINDS, required: true },
  risk: { type: String, enum: ['LOW', 'MEDIUM', 'HIGH'], required: true },
  status: { type: String, enum: ['PROPOSED', 'EXECUTED', 'DISMISSED', 'FAILED', 'EXPIRED'], default: 'PROPOSED' },
  auto: { type: Boolean, default: false },
  title: biText, why: biText,
  priority: { type: Number, default: 50 },
  payload: { type: Schema.Types.Mixed, default: {} },
  dedupeKey: { type: String, required: true },
  accountId: { type: Schema.Types.ObjectId, ref: 'CrmAccount', default: null },
  dealId: { type: Schema.Types.ObjectId, ref: 'CrmDeal', default: null },
  decidedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  decidedAt: { type: Date, default: null },
  result: { type: String, default: '' },
}, { timestamps: true, collection: 'crm_agent_actions' });
actionSchema.index({ status: 1, priority: -1 });
actionSchema.index({ dedupeKey: 1 }, { unique: true, partialFilterExpression: { status: 'PROPOSED' } });

// ── Automation rule ────────────────────────────────────────────────────────
export interface ICrmAutomation extends Document {
  name: string; enabled: boolean; trigger: Trigger; stage: string; minValue: number; idleDays: number;
  action: 'CREATE_TASK' | 'NOTIFY_OWNER' | 'NOTIFY_OPERATIONS' | 'ASSIGN_OWNER'; text: string; dueInDays: number; ownerId?: Types.ObjectId | null; runs: number;
}
const automationSchema = new Schema<ICrmAutomation>({
  name: { type: String, required: true, trim: true, maxlength: 120 },
  enabled: { type: Boolean, default: true },
  trigger: { type: String, enum: TRIGGERS, required: true },
  stage: { type: String, default: '' },
  minValue: { type: Number, default: 0, min: 0 },
  idleDays: { type: Number, default: 7, min: 1, max: 365 },
  action: { type: String, enum: ['CREATE_TASK', 'NOTIFY_OWNER', 'NOTIFY_OPERATIONS', 'ASSIGN_OWNER'], required: true },
  text: { type: String, default: '', trim: true, maxlength: 300 },
  dueInDays: { type: Number, default: 1, min: 0, max: 365 },
  ownerId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  runs: { type: Number, default: 0 },
}, { timestamps: true, collection: 'crm_automations' });

// ── Settings (one document) ────────────────────────────────────────────────
export interface ICrmField { key: string; label: string; entity: 'deal' | 'account'; type: 'text' | 'number' | 'date' | 'select' | 'yesno'; options: string[] }
export interface ICrmSettings extends Document {
  key: string; dealSeq: number; autonomy: Record<string, Autonomy>; followUpDays: number; renewalDays: number; monthlyTarget: number;
  aiWriting: boolean; fields: ICrmField[]; inboundKeyHash: string; inboundKeyHint: string; lastAgentRunAt?: Date | null;
}
const settingsSchema = new Schema<ICrmSettings>({
  key: { type: String, default: 'main', unique: true },
  dealSeq: { type: Number, default: 0 },
  autonomy: { type: Schema.Types.Mixed, default: () => Object.fromEntries(AGENTS.map((a) => [a, 'SUGGEST'])) },
  followUpDays: { type: Number, default: 7, min: 1, max: 90 },
  renewalDays: { type: Number, default: 90, min: 7, max: 365 },
  /** Contract value to win per month; 0 = no target set. */
  monthlyTarget: { type: Number, default: 0, min: 0 },
  aiWriting: { type: Boolean, default: false },
  fields: [{
    _id: false, key: String, label: String, entity: { type: String, enum: ['deal', 'account'] },
    type: { type: String, enum: ['text', 'number', 'date', 'select', 'yesno'] }, options: { type: [String], default: [] },
  }],
  inboundKeyHash: { type: String, default: '', select: false },
  inboundKeyHint: { type: String, default: '' },
  lastAgentRunAt: { type: Date, default: null },
}, { timestamps: true, collection: 'crm_settings' });

export const CrmAccount = mongoose.model<ICrmAccount>('CrmAccount', accountSchema);
export const CrmContact = mongoose.model<ICrmContact>('CrmContact', contactSchema);
export const CrmPipeline = mongoose.model<ICrmPipeline>('CrmPipeline', pipelineSchema);
export const CrmDeal = mongoose.model<ICrmDeal>('CrmDeal', dealSchema);
export const CrmActivity = mongoose.model<ICrmActivity>('CrmActivity', activitySchema);
export const CrmAgentAction = mongoose.model<ICrmAgentAction>('CrmAgentAction', actionSchema);
export const CrmAutomation = mongoose.model<ICrmAutomation>('CrmAutomation', automationSchema);
export const CrmSettings = mongoose.model<ICrmSettings>('CrmSettings', settingsSchema);
