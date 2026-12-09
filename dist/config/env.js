"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.config = void 0;
const dotenv_1 = __importDefault(require("dotenv"));
// Some shell environments export a meaningless PORT (e.g. 0). The app's own
// .env must always win over such noise, so load it with override:true.
dotenv_1.default.config({ override: true });
exports.config = {
    port: parseInt(process.env.PORT || '5000', 10),
    mongoUri: process.env.MONGODB_URI || 'mongodb://localhost:27017/vitalpayroll',
    jwtSecret: process.env.JWT_SECRET || 'fallback-secret-change-me',
    jwtExpiresIn: process.env.JWT_EXPIRES_IN || '24h',
    nodeEnv: process.env.NODE_ENV || 'development',
    // Comma separated list of browser origins allowed to call this API, e.g.
    // CORS_ORIGIN=https://my-frontend.onrender.com,http://localhost:3000
    // "*" (the default) allows any origin so deployments keep working out of the box.
    corsOrigin: process.env.CORS_ORIGIN || '*',
    // Guard attendance limits.
    //  - attendanceMaxDailyHours: HARD cap per calendar day across all sites (default 24).
    //  - attendanceExpectedDailyHours: soft warning threshold only (never rejects).
    attendanceMaxDailyHours: (() => {
        const v = parseFloat(process.env.ATTENDANCE_MAX_DAILY_HOURS || '');
        return Number.isFinite(v) && v > 0 ? v : 24;
    })(),
    attendanceExpectedDailyHours: (() => {
        const v = parseFloat(process.env.ATTENDANCE_EXPECTED_DAILY_HOURS || '');
        return Number.isFinite(v) && v > 0 ? v : 12;
    })(),
    // AI assistant ("Ask Vital"). Optional: without an API key the assistant
    // reports itself as not configured and the rest of the app runs unchanged.
    // Any OpenAI-compatible endpoint works — set AI_BASE_URL to its /v1 URL.
    ai: {
        apiKey: process.env.AI_API_KEY || process.env.ZAI_API_KEY || '',
        baseUrl: (process.env.AI_BASE_URL || process.env.ZAI_API_BASE || 'https://api.openai.com/v1').replace(/\/+$/, ''),
        model: process.env.AI_MODEL || 'gpt-4o-mini',
        maxSteps: (() => {
            const v = parseInt(process.env.AI_MAX_STEPS || '', 10);
            return Number.isFinite(v) && v > 0 ? Math.min(v, 6) : 4;
        })(),
    },
};
//# sourceMappingURL=env.js.map