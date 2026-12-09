/**
 * Minimal OpenAI-compatible chat-completions client.
 *
 * Uses the runtime's global `fetch` (Node 18+), so the backend gains no new
 * dependency and the lockfile does not change. Any provider that speaks the
 * OpenAI chat-completions protocol works: only `AI_BASE_URL` and `AI_MODEL`
 * change.
 */
export interface ChatToolCall {
    id: string;
    type: 'function';
    function: {
        name: string;
        arguments: string;
    };
}
export interface ChatMessage {
    role: 'system' | 'user' | 'assistant' | 'tool';
    content: string | null;
    tool_calls?: ChatToolCall[];
    tool_call_id?: string;
    name?: string;
}
export interface ChatTool {
    type: 'function';
    function: {
        name: string;
        description: string;
        parameters: Record<string, unknown>;
    };
}
export interface ChatUsage {
    promptTokens: number;
    completionTokens: number;
}
export interface ChatResult {
    message: ChatMessage;
    model: string;
    usage: ChatUsage;
}
export declare function isAssistantConfigured(): boolean;
export declare function chatCompletion(options: {
    messages: ChatMessage[];
    tools?: ChatTool[];
    toolChoice?: 'auto' | 'none';
    temperature?: number;
    maxTokens?: number;
    timeoutMs?: number;
}): Promise<ChatResult>;
//# sourceMappingURL=llmClient.d.ts.map