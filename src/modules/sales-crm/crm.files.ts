import mongoose, { Types } from 'mongoose';
import multer from 'multer';
import path from 'path';
import { FileAttachment, IFileAttachment } from '../../core/files/FileAttachment';

import { CrmContract, CrmSurvey, CrmTender } from '../../models/CrmSales';
import { ApiError } from '../../common/ApiError';
import { PERMISSIONS, Permission } from '../../types';
import { Ctx, assertChange, assertSee, audit, liveAccount, liveDeal, need, oid, str } from './crm.core';
import { liveContract } from './crm.contracts';
import { liveIssue } from './crm.care';
import { surveyView } from './crm.surveys';
import { liveTender } from './crm.tenders';

/**
 * CRM ATTACHMENTS. The list entry is the ERP's own FileAttachment. The bytes are
 * in the database, not in the public uploads folder: they survive a restart of the
 * server, and they are only given to somebody who may open the record.
 */
const TYPES: Record<string, string> = { '.pdf': 'application/pdf', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.doc': 'application/msword', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.xls': 'application/vnd.ms-excel', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
const SIGNS: [string[], (b: Buffer) => boolean][] = [
  [['.pdf'], (b) => b.subarray(0, 1024).includes('%PDF-')], [['.jpg', '.jpeg'], (b) => b[0] === 0xff && b[1] === 0xd8], [['.png'], (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))],
  [['.docx', '.xlsx'], (b) => b[0] === 0x50 && b[1] === 0x4b], [['.doc', '.xls'], (b) => b.subarray(0, 4).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0]))],
];
export const MAX_FILE = 15 * 1024 * 1024;
export const receive = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_FILE, files: 1 } }).single('file');
const bucket = () => new mongoose.mongo.GridFSBucket(mongoose.connection.db as any, { bucketName: 'crm_files' });
export const KINDS = ['crm-account', 'crm-deal', 'crm-survey', 'crm-tender', 'crm-contract', 'crm-issue'] as const;
type Kind = (typeof KINDS)[number];
const WORK: Record<Kind, Permission> = { 'crm-account': PERMISSIONS.CRM_WRITE, 'crm-deal': PERMISSIONS.CRM_DEAL, 'crm-survey': PERMISSIONS.CRM_SURVEY, 'crm-tender': PERMISSIONS.CRM_TENDER, 'crm-contract': PERMISSIONS.CRM_CONTRACT, 'crm-issue': PERMISSIONS.CRM_WRITE };
const kindOf = (v: unknown): Kind => { if (!KINDS.includes(v as Kind)) throw ApiError.badRequest('Unknown kind of record'); return v as Kind; };

/** Opening a record opens its files; changing it is needed to add or remove one. */
async function open(kind: Kind, id: unknown, ctx: Ctx, change: boolean) {
  if (change) need(ctx, 'attach files here', WORK[kind]);
  if (kind === 'crm-account') return void (await liveAccount(id));
  if (kind === 'crm-deal') { const d = await liveDeal(id); return change ? assertChange(d, ctx) : assertSee(d, ctx); }
  if (kind === 'crm-tender') return void (await liveTender(id, ctx));
  if (kind === 'crm-contract') { need(ctx, 'open agreements', PERMISSIONS.CRM_CONTRACT_READ, PERMISSIONS.CRM_CONTRACT, PERMISSIONS.CRM_CONTRACT_APPROVE); return void (await liveContract(id)); }
  if (kind === 'crm-issue') return void (await liveIssue(id, ctx));
  // Photos of a site show its weak points, so they follow the same rule as the written security details.
  const v = await surveyView(id, ctx); if (!v.can.secret) throw ApiError.forbidden('You do not have permission to see the security details of this site'); if (change && !v.can.change) throw ApiError.forbidden('This survey belongs to somebody else');
}
const show = (f: any) => ({ _id: f._id, name: f.originalName, size: f.size, type: f.mimeType, note: f.description ?? '', tags: f.tags ?? [], at: f.createdAt, by: f.uploadedBy?.firstName ? `${f.uploadedBy.firstName} ${f.uploadedBy.lastName}`.trim() : '' });
export async function listFiles(kindRaw: unknown, id: unknown, ctx: Ctx) {
  const kind = kindOf(kindRaw); await open(kind, id, ctx, false);
  return (await FileAttachment.find({ entityType: kind, entityId: oid(id) }).sort({ createdAt: -1 }).populate('uploadedBy', 'firstName lastName').lean()).map(show);
}
export async function addFile(kindRaw: unknown, id: unknown, file: { originalname: string; buffer: Buffer; size: number } | undefined, input: Record<string, any>, ctx: Ctx) {
  const kind = kindOf(kindRaw); await open(kind, id, ctx, true); if (!file?.size) throw ApiError.badRequest('Choose a file');
  const name = path.basename(Buffer.from(file.originalname, 'latin1').toString('utf8')).replace(/[\u0000-\u001f"\\/]/g, '').slice(0, 180) || 'file'; const ext = path.extname(name).toLowerCase();
  if (!TYPES[ext]) throw ApiError.badRequest('Only PDF, Word, Excel, JPG and PNG files can be attached'); if (!SIGNS.find(([e]) => e.includes(ext))![1](file.buffer)) throw ApiError.badRequest('This file is not what its name says');
  if ((await FileAttachment.countDocuments({ entityType: kind, entityId: oid(id) })) >= 60) throw ApiError.badRequest('At most 60 files on one record');
  const gridId = new Types.ObjectId(); await new Promise<void>((ok, no) => { const up = bucket().openUploadStreamWithId(gridId as any, name); up.on('finish', () => ok()); up.on('error', no); up.end(file.buffer); });
  const f = await FileAttachment.create({ filename: String(gridId), originalName: name, mimeType: TYPES[ext], size: file.size, path: `crm:${gridId}`, uploadedBy: oid(ctx.userId), entityType: kind, entityId: oid(id), description: str(input.note, 300), tags: input.share === true || input.share === 'true' ? ['handover'] : [] });
  audit(ctx, 'CRM_FILE_ADD', 'FileAttachment', f._id, { name, on: kind, record: String(id) }); return show(f);
}
async function find(id: unknown) { const f = await FileAttachment.findOne({ _id: oid(id, 'file'), entityType: { $in: KINDS } }); if (!f) throw ApiError.notFound('File not found'); return f; }
export async function tagFile(id: unknown, share: boolean, ctx: Ctx) { const f = await find(id); await open(f.entityType as Kind, f.entityId, ctx, true); f.tags = share ? ['handover'] : []; await f.save(); audit(ctx, 'CRM_FILE_SHARE', 'FileAttachment', f._id, { share }); return show(f); }
export async function removeFile(id: unknown, ctx: Ctx) {
  const f = await find(id); await open(f.entityType as Kind, f.entityId, ctx, true);
  if (f.entityType === 'crm-tender' && (await CrmTender.exists({ _id: f.entityId, 'versions.fileIds': f._id }))) throw ApiError.badRequest('This file was part of a bid that was handed in, so it stays on record');
  if (f.entityType === 'crm-contract' && (await CrmContract.exists({ _id: f.entityId, status: { $ne: 'DRAFT' } }))) throw ApiError.badRequest('This agreement is no longer a draft, so its documents stay on record');
  await FileAttachment.deleteOne({ _id: f._id }); await bucket().delete(new Types.ObjectId(f.filename) as any).catch(() => undefined); audit(ctx, 'CRM_FILE_REMOVE', 'FileAttachment', f._id, { name: f.originalName, on: f.entityType, record: String(f.entityId) });
}
export async function bytes(f: Pick<IFileAttachment, 'filename'>): Promise<Buffer> {
  const parts: Buffer[] = []; return new Promise((ok, no) => { bucket().openDownloadStream(new Types.ObjectId(f.filename) as any).on('data', (c: Buffer) => parts.push(c)).on('end', () => ok(Buffer.concat(parts))).on('error', () => no(ApiError.notFound('The file itself is missing'))); });
}
export async function readFile(id: unknown, ctx: Ctx) { const f = await find(id); await open(f.entityType as Kind, f.entityId, ctx, false); return f; }
/** What Sales chose to share with Operations, only while the deal is really handed over. */
export async function handoverFiles(dealId: unknown) {
  const d = await liveDeal(dealId); if (!d.handoff) return [];
  const ids = [d._id, d.accountId, ...(await CrmContract.distinct('_id', { dealId: d._id })), ...(await CrmSurvey.distinct('_id', { dealId: d._id }))];
  return FileAttachment.find({ entityType: { $in: KINDS }, entityId: { $in: ids }, tags: 'handover' }).sort({ createdAt: -1 });
}
export async function handoverFile(dealId: unknown, fileId: unknown) { const f = (await handoverFiles(dealId)).find((x) => String(x._id) === String(fileId)); if (!f) throw ApiError.notFound('File not found'); return f; }
export { show as showFile };
