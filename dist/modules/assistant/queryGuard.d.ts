import { UserRole } from '../../types';
/**
 * READ-ONLY QUERY GUARD
 *
 * The AI assistant may only read the ERP database. Nothing in this file can
 * write: the only driver call it makes is `collection.aggregate(...)`, and
 * every pipeline is validated first against an allowlist of read stages. A
 * pipeline containing `$out`, `$merge`, `$where`, `$function`, `$accumulator`
 * or `$eval` is rejected before MongoDB ever sees it.
 *
 * Two independent limits apply on top of the stage allowlist:
 *   1. the caller's role decides which collections may be touched at all, and
 *   2. the result is capped (rows, characters, execution time) so an innocent
 *      but expensive question cannot slow the live payroll API down.
 */
export declare const QUERY_LIMITS: {
    readonly maxStages: 12;
    readonly maxLimit: 200;
    readonly maxRows: 50;
    readonly maxArrayItems: 10;
    readonly maxStringChars: 200;
    readonly maxResultChars: 8000;
    readonly maxTimeMs: 5000;
};
export declare function allowedCollectionsFor(role: UserRole): string[];
export declare function isCollectionAllowed(role: UserRole, collection: string): boolean;
/**
 * Validates a pipeline and returns the exact stages that will be executed.
 * Any `$limit` is clamped and, when no bound exists, a safety `$limit` is
 * appended so a group/sort can never scan and return the whole database.
 */
export declare function validatePipeline(role: UserRole, collection: string, rawPipeline: unknown): Record<string, unknown>[];
export interface QueryResult {
    collection: string;
    rows: Record<string, unknown>[];
    rowCount: number;
    truncated: boolean;
}
/** Runs the validated pipeline and returns a small, serializable result. */
export declare function runReadOnlyQuery(role: UserRole, collection: string, rawPipeline: unknown): Promise<QueryResult>;
//# sourceMappingURL=queryGuard.d.ts.map