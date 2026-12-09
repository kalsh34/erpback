"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.isAssistantConfigured = isAssistantConfigured;
exports.chatCompletion = chatCompletion;
const ApiError_1 = require("../../common/ApiError");
const env_1 = require("../../config/env");
function isAssistantConfigured() {
    return Boolean(env_1.config.ai.apiKey && env_1.config.ai.baseUrl && env_1.config.ai.model);
}
const RATE_LIMIT_MESSAGE = 'The AI provider is rate-limiting this key (free-tier tokens per minute). Wait about a minute and ask again, or use a paid tier.';
/** How long the provider asks us to wait before retrying, capped so a single
 * question can never hang for long. Returns 0 when it gives no hint. */
function retryDelayMs(response, body) {
    const header = Number(response?.headers?.get?.('retry-after'));
    if (Number.isFinite(header) && header > 0)
        return Math.min(Math.ceil(header * 1000), 15000);
    const match = /try again in ([\d.]+)\s*s/i.exec(body || '');
    if (match)
        return Math.min(Math.ceil(Number(match[1]) * 1000) + 250, 15000);
    return 0;
}
async function chatCompletion(options) {
    if (!isAssistantConfigured()) {
        throw new ApiError_1.ApiError(503, 'The AI assistant is not configured yet. Ask an administrator to set AI_API_KEY on the server.');
    }
    const fetchImpl = globalThis.fetch;
    if (typeof fetchImpl !== 'function') {
        throw new ApiError_1.ApiError(500, 'This Node runtime has no fetch() — Node 18 or newer is required');
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 45000);
    const send = () => fetchImpl(`${env_1.config.ai.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${env_1.config.ai.apiKey}`,
        },
        body: JSON.stringify({
            model: env_1.config.ai.model,
            messages: options.messages,
            ...(options.tools?.length ? { tools: options.tools } : {}),
            ...(options.toolChoice ? { tool_choice: options.toolChoice } : {}),
            temperature: options.temperature ?? 0.1,
            max_tokens: options.maxTokens ?? 1200,
        }),
        signal: controller.signal,
    });
    try {
        let response = await send();
        // A free tier caps tokens per minute, so a multi-step answer can hit 429 on
        // its second call. Wait out the window once rather than failing the answer.
        if (response.status === 429) {
            const firstBody = await response.text().catch(() => '');
            const waitMs = retryDelayMs(response, firstBody);
            if (waitMs <= 0)
                throw new ApiError_1.ApiError(429, RATE_LIMIT_MESSAGE);
            await new Promise((resolve) => setTimeout(resolve, waitMs));
            response = await send();
            if (response.status === 429)
                throw new ApiError_1.ApiError(429, RATE_LIMIT_MESSAGE);
        }
        // Some models occasionally emit a malformed or misnamed tool call (gpt-oss
        // uses harmony channels and can answer "commentary" instead of a function).
        // A single clean retry normally returns a valid call.
        if (response.status === 400) {
            const body = await response.text().catch(() => '');
            if (/tool_use_failed|Failed to parse tool call arguments|json_validate_failed/i.test(body)) {
                response = await send();
            }
            else {
                throw new ApiError_1.ApiError(502, `The AI provider returned 400${body ? `: ${body.slice(0, 300)}` : ''}`);
            }
        }
        if (!response.ok) {
            const body = await response.text().catch(() => '');
            throw new ApiError_1.ApiError(502, `The AI provider returned ${response.status}${body ? `: ${body.slice(0, 300)}` : ''}`);
        }
        const data = await response.json();
        const choice = data?.choices?.[0]?.message;
        if (!choice)
            throw new ApiError_1.ApiError(502, 'The AI provider returned no message');
        return {
            message: {
                role: 'assistant',
                content: typeof choice.content === 'string' ? choice.content : null,
                ...(Array.isArray(choice.tool_calls) ? { tool_calls: choice.tool_calls } : {}),
            },
            model: typeof data?.model === 'string' ? data.model : env_1.config.ai.model,
            usage: {
                promptTokens: Number(data?.usage?.prompt_tokens) || 0,
                completionTokens: Number(data?.usage?.completion_tokens) || 0,
            },
        };
    }
    catch (error) {
        if (error instanceof ApiError_1.ApiError)
            throw error;
        const err = error;
        if (err?.name === 'AbortError') {
            throw new ApiError_1.ApiError(504, 'The AI provider took too long to answer — try a narrower question');
        }
        throw new ApiError_1.ApiError(502, `Could not reach the AI provider: ${err?.message ?? 'unknown error'}`);
    }
    finally {
        clearTimeout(timer);
    }
}
//# sourceMappingURL=llmClient.js.map