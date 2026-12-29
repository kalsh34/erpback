import { Request, Response, NextFunction } from 'express';
import { PERMISSIONS } from '../../types';
import { ProformaService } from './proforma.service';
import type { MarketingCtx } from './company.service';
import { CrmDeal } from '../../models/Crm';
import { has, visible } from '../sales-crm/crm.core';
import { ctxOf } from '../sales-crm/crm.http';

function ctx(req: Request): MarketingCtx {
  return { userId: req.user?.userId, ip: req.ip, ua: req.get('user-agent') };
}


const step = (fn: (req: Request) => Promise<unknown>, status = 200) => async (req: Request, res: Response, next: NextFunction) => {
  try { res.status(status).json({ success: true, data: await fn(req) }); } catch (error) { next(error); }
};

export class ProformaController {
  static submit = step((req) => ProformaService.submit(req.params.id, ctx(req)));
  static approve = step((req) => ProformaService.approve(req.params.id, ctx(req), !!req.user?.permissions?.includes(PERMISSIONS.PROFORMA_DISCOUNT)));
  static sendBack = step((req) => ProformaService.sendBack(req.params.id, req.body?.note, ctx(req)));
  static revise = step((req) => ProformaService.revise(req.params.id, ctx(req)), 201);
  static deliver = step((req) => ProformaService.deliver(req.params.id, req.body ?? {}, ctx(req)));
  static async getAll(req: Request, res: Response, next: NextFunction) {
    try {
      const result = await ProformaService.getAll({
        page: req.query.page ? parseInt(req.query.page as string, 10) : undefined,
        limit: req.query.limit ? parseInt(req.query.limit as string, 10) : undefined,
        search: req.query.search as string,
        status: req.query.status as string,
        companyId: req.query.companyId as string,
        from: req.query.from as string,
        to: req.query.to as string,
        follow: typeof req.query.follow === 'string' ? req.query.follow : undefined,
        sort: typeof req.query.sort === 'string' ? req.query.sort : undefined,
        dir: typeof req.query.dir === 'string' ? req.query.dir : undefined,
      });
      res.json({ success: true, ...result });
    } catch (error) {
      next(error);
    }
  }

  static async getById(req: Request, res: Response, next: NextFunction) {
    try {
      const result = await ProformaService.view(req.params.id);
      // The deal it was made for, but only for people who may see that deal.
      const who = ctxOf(req);
      const deal = has(who, PERMISSIONS.CRM_READ)
        ? await CrmDeal.findOne({ proformaIds: result._id, archivedAt: null, $and: [visible(who)] }).select('code title accountId contactId status').lean()
        : null;
      res.json({ success: true, data: { ...result, deal } });
    } catch (error) {
      next(error);
    }
  }

  static async create(req: Request, res: Response, next: NextFunction) {
    try {
      const result = await ProformaService.create(req.body, ctx(req));
      res.status(201).json({ success: true, data: result });
    } catch (error) {
      next(error);
    }
  }

  static async update(req: Request, res: Response, next: NextFunction) {
    try {
      const result = await ProformaService.update(req.params.id, req.body, ctx(req));
      res.json({ success: true, data: result });
    } catch (error) {
      next(error);
    }
  }

  static async issue(req: Request, res: Response, next: NextFunction) {
    try {
      const result = await ProformaService.issue(req.params.id, ctx(req));
      res.json({ success: true, data: result });
    } catch (error) {
      next(error);
    }
  }

  static async setStatus(req: Request, res: Response, next: NextFunction) {
    try {
      const result = await ProformaService.setStatus(req.params.id, req.body?.status, ctx(req), req.body?.note);
      res.json({ success: true, data: result });
    } catch (error) {
      next(error);
    }
  }
}
