import { UserRole } from '../../types';
/**
 * ASK VITAL — the data assistant.
 *
 * The model never sees the database directly. It sees a catalog (collection
 * names, meanings, key fields) and two tools: a read-only aggregation call and
 * a "finish" call. Numbers in the answer therefore come from executed queries,
 * which are returned to the UI so the user can verify them.
 */
export declare const ASSISTANT_SUGGESTIONS: string[];
export interface AssistantQueryTrace {
    collection: string;
    purpose?: string;
    pipeline: unknown;
    rowCount: number;
    truncated: boolean;
    error?: string;
    /** Columns and (capped) rows, so the UI can show the evidence table. */
    columns?: string[];
    rows?: Record<string, unknown>[];
}
export interface AssistantAnswer {
    answer: string;
    queries: AssistantQueryTrace[];
    followUps: string[];
    model: string;
    steps: number;
    usage: {
        promptTokens: number;
        completionTokens: number;
    };
}
export declare function askAssistant(input: {
    question: string;
    role: UserRole;
    userId: string;
    language?: string;
    onStep?: (label: string) => void;
}): Promise<AssistantAnswer>;
//# sourceMappingURL=assistant.service.d.ts.map