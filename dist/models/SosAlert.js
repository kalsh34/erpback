"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.SosAlert = exports.SOS_ACTIVE_STATUSES = exports.SOS_REASONS = void 0;
const mongoose_1 = __importStar(require("mongoose"));
exports.SOS_REASONS = ['MEDICAL', 'INTRUDER', 'FIRE', 'ASSAULT', 'OTHER'];
/** Alerts Operations still needs to act on. */
exports.SOS_ACTIVE_STATUSES = ['OPEN', 'ACKNOWLEDGED'];
const sosAlertSchema = new mongoose_1.Schema({
    guardUserId: { type: mongoose_1.Schema.Types.ObjectId, ref: 'User', required: true },
    employeeId: { type: mongoose_1.Schema.Types.ObjectId, ref: 'Employee', required: true },
    siteId: { type: mongoose_1.Schema.Types.ObjectId, ref: 'Site', default: null },
    shiftId: { type: mongoose_1.Schema.Types.ObjectId, ref: 'GuardShift', default: null },
    date: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
    raisedAt: { type: Date, required: true, default: Date.now },
    reason: { type: String, enum: exports.SOS_REASONS, default: 'OTHER' },
    note: { type: String, trim: true, maxlength: 500 },
    status: { type: String, enum: ['OPEN', 'ACKNOWLEDGED', 'RESOLVED', 'CANCELLED'], default: 'OPEN' },
    acknowledgedAt: { type: Date },
    acknowledgedBy: { type: mongoose_1.Schema.Types.ObjectId, ref: 'User' },
    resolvedAt: { type: Date },
    resolvedBy: { type: mongoose_1.Schema.Types.ObjectId, ref: 'User' },
    resolutionNote: { type: String, trim: true, maxlength: 1000 },
}, { timestamps: true });
// Operations console: active alerts first, then history.
sosAlertSchema.index({ status: 1, raisedAt: -1 });
// Site detail banner.
sosAlertSchema.index({ siteId: 1, status: 1, raisedAt: -1 });
// One active alert per guard (enforced in the service so a duplicate press is idempotent).
sosAlertSchema.index({ guardUserId: 1, status: 1 });
exports.SosAlert = mongoose_1.default.model('SosAlert', sosAlertSchema);
//# sourceMappingURL=SosAlert.js.map