import { Candidate, ICandidate } from '../../../models/Candidate';
import { ApiError } from '../../../common/ApiError';
import { AuditService } from '../../../core/audit/AuditService';
import { eventBus } from '../../../core/events/EventBus';

export class CandidateService {
  static async getAll(query: { stage?: string; search?: string; appliedFrom?: string; appliedTo?: string; page?: number; limit?: number }) {
    const { stage, page = 1, limit = 50 } = query;
    if (!Number.isInteger(page) || page < 1 || !Number.isInteger(limit) || limit < 1 || limit > 1000) throw ApiError.badRequest('Page must be at least 1 and limit must be between 1 and 1000.');
    if (query.search && query.search.length > 100) throw ApiError.badRequest('Search must be 100 characters or fewer.');
    const validStage = ['APPLICATION', 'SCREENING', 'INTERVIEW', 'EXAM', 'OFFER', 'HIRED', 'REJECTED'];
    if (stage && !validStage.includes(stage)) throw ApiError.badRequest('Select a valid recruitment stage.');
    const parseDate = (value?: string, end = false) => {
      if (!value) return undefined;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw ApiError.badRequest('Applied dates must use YYYY-MM-DD.');
      const d = new Date(`${value}T${end ? '23:59:59.999' : '00:00:00.000'}Z`);
      if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) throw ApiError.badRequest('Select a valid applied date.');
      return d;
    };
    const from = parseDate(query.appliedFrom), to = parseDate(query.appliedTo, true);
    if (from && to && from > to) throw ApiError.badRequest('Applied date range is invalid.');
    const filter: any = {};
    if (stage) filter.stage = stage;
    if (query.search?.trim()) {
      const safe = query.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      filter.$or = [{ firstName: { $regex: safe, $options: 'i' } }, { lastName: { $regex: safe, $options: 'i' } }, { email: { $regex: safe, $options: 'i' } }, { phone: { $regex: safe, $options: 'i' } }, { position: { $regex: safe, $options: 'i' } }, { department: { $regex: safe, $options: 'i' } }];
    }
    if (from || to) filter.appliedDate = { ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) };
    const [candidates, total] = await Promise.all([
      Candidate.find(filter).sort({ appliedDate: -1, createdAt: -1 }).skip((page - 1) * limit).limit(limit),
      Candidate.countDocuments(filter),
    ]);
    return { data: candidates, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } };
  }

  static async getById(id: string): Promise<ICandidate> {
    const candidate = await Candidate.findById(id);
    if (!candidate) throw ApiError.notFound('Candidate not found');
    return candidate;
  }

  static async create(data: Partial<ICandidate>, auditCtx?: { userId: string; ip?: string; ua?: string }): Promise<ICandidate> {
    const candidate = await Candidate.create({
      ...data,
      stageHistory: [{ stage: data.stage || 'APPLICATION', date: new Date() }],
    });

    if (auditCtx) {
      AuditService.log({
        userId: auditCtx.userId,
        action: 'CANDIDATE_CREATE',
        entity: 'Candidate',
        entityId: (candidate._id as any).toString(),
        newValues: data as Record<string, unknown>,
        ipAddress: auditCtx.ip,
        userAgent: auditCtx.ua,
      });
    }
    eventBus.emit('hr.candidate.created', { candidateId: candidate._id });

    return candidate;
  }

  static async updateStage(id: string, stage: string, notes?: string, auditCtx?: { userId: string; ip?: string; ua?: string }): Promise<ICandidate> {
    const candidate = await Candidate.findById(id);
    if (!candidate) throw ApiError.notFound('Candidate not found');

    const validStages = ['APPLICATION', 'SCREENING', 'INTERVIEW', 'EXAM', 'OFFER', 'HIRED', 'REJECTED'];
    if (!validStages.includes(stage)) throw ApiError.badRequest('Invalid stage');

    candidate.stage = stage as any;
    candidate.stageHistory.push({ stage, date: new Date(), notes });
    if (notes) candidate.notes = notes;

    await candidate.save();

    if (auditCtx) {
      AuditService.log({
        userId: auditCtx.userId,
        action: 'CANDIDATE_STAGE_UPDATE',
        entity: 'Candidate',
        entityId: id,
        newValues: { stage, notes },
        ipAddress: auditCtx.ip,
        userAgent: auditCtx.ua,
      });
    }
    eventBus.emit('hr.candidate.stage-updated', { candidateId: id, stage });

    return candidate;
  }

  static async reject(id: string, reason: string, auditCtx?: { userId: string; ip?: string; ua?: string }): Promise<ICandidate> {
    const candidate = await Candidate.findById(id);
    if (!candidate) throw ApiError.notFound('Candidate not found');

    candidate.stage = 'REJECTED' as any;
    candidate.rejectionReason = reason;
    candidate.stageHistory.push({ stage: 'REJECTED', date: new Date(), notes: reason });

    await candidate.save();

    if (auditCtx) {
      AuditService.log({
        userId: auditCtx.userId,
        action: 'CANDIDATE_REJECT',
        entity: 'Candidate',
        entityId: id,
        newValues: { rejectionReason: reason },
        ipAddress: auditCtx.ip,
        userAgent: auditCtx.ua,
      });
    }
    eventBus.emit('hr.candidate.rejected', { candidateId: id, reason });

    return candidate;
  }

  static async getStats() {
    const stats = await Candidate.aggregate([
      { $group: { _id: '$stage', count: { $sum: 1 } } },
    ]);
    const result: Record<string, number> = {};
    for (const s of stats) {
      result[s._id] = s.count;
    }
    return result;
  }
}
