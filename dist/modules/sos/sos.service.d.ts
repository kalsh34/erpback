import { ISosAlert } from '../../models/SosAlert';
export interface SosActorContext {
    ip?: string;
    userAgent?: string;
}
export declare class SosService {
    /** Guard portal login → guard employee record. */
    private static resolveGuard;
    /** Site of the SOS: the guard's open shift, else their current primary assignment. */
    private static resolveSite;
    private static notifyOps;
    private static notifyGuard;
    private static audit;
    /**
     * RAISE — the guard presses SOS. Repeated presses while an alert is still
     * active return that same alert instead of flooding the operations console.
     */
    static raise(userId: string, input: {
        reason?: string;
        note?: string;
    }, ctx: SosActorContext): Promise<{
        alert: (import("mongoose").Document<unknown, {}, ISosAlert, {}, {}> & ISosAlert & Required<{
            _id: import("mongoose").Types.ObjectId;
        }> & {
            __v: number;
        }) | null;
        created: boolean;
    }>;
    /** Guard portal: own active alert + recent closed history. */
    static getMine(userId: string): Promise<{
        active: (import("mongoose").Document<unknown, {}, ISosAlert, {}, {}> & ISosAlert & Required<{
            _id: import("mongoose").Types.ObjectId;
        }> & {
            __v: number;
        }) | null;
        recent: (import("mongoose").Document<unknown, {}, ISosAlert, {}, {}> & ISosAlert & Required<{
            _id: import("mongoose").Types.ObjectId;
        }> & {
            __v: number;
        })[];
    }>;
    /** Guard calls it off (false alarm) before Operations acknowledges it. */
    static cancel(userId: string, alertId: string, ctx: SosActorContext): Promise<(import("mongoose").Document<unknown, {}, ISosAlert, {}, {}> & ISosAlert & Required<{
        _id: import("mongoose").Types.ObjectId;
    }> & {
        __v: number;
    }) | null>;
    /** Operations console list: 'active', 'history' or one explicit status. */
    static list(query: {
        status?: string;
        siteId?: string;
        from?: string;
        to?: string;
        page?: number;
        limit?: number;
    }): Promise<{
        items: (import("mongoose").Document<unknown, {}, ISosAlert, {}, {}> & ISosAlert & Required<{
            _id: import("mongoose").Types.ObjectId;
        }> & {
            __v: number;
        })[];
        page: number;
        limit: number;
        total: number;
        totalPages: number;
    }>;
    /** Badge/banner numbers for the Operations module. */
    static summary(): Promise<{
        open: number;
        acknowledged: number;
        active: number;
        resolvedToday: number;
        avgAckSeconds: number | null;
        oldestOpenAt: Date | null;
    }>;
    static acknowledge(alertId: string, userId: string, ctx: SosActorContext): Promise<(import("mongoose").Document<unknown, {}, ISosAlert, {}, {}> & ISosAlert & Required<{
        _id: import("mongoose").Types.ObjectId;
    }> & {
        __v: number;
    }) | null>;
    static resolve(alertId: string, userId: string, note: string | undefined, ctx: SosActorContext): Promise<(import("mongoose").Document<unknown, {}, ISosAlert, {}, {}> & ISosAlert & Required<{
        _id: import("mongoose").Types.ObjectId;
    }> & {
        __v: number;
    }) | null>;
}
//# sourceMappingURL=sos.service.d.ts.map