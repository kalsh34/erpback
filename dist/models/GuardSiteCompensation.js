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
exports.GuardSiteCompensation = exports.DEFAULT_TRANSPORT_MODE = exports.TRANSPORT_MODES = exports.DEFAULT_RATE_MODE = exports.RATE_MODES = exports.STORED_COMPENSATION_ROLES = exports.LEGACY_GUARD_ROLE = exports.DEFAULT_COMPENSATION_ROLE = exports.COMPENSATION_ROLES = void 0;
const mongoose_1 = __importStar(require("mongoose"));
exports.COMPENSATION_ROLES = ['GUARD_MALE', 'GUARD_FEMALE', 'SITE_LEADER', 'SHIFT_LEADER', 'SUPERVISOR'];
exports.DEFAULT_COMPENSATION_ROLE = 'GUARD_MALE';
/** Rows written before the five tiers existed carry 'GUARD' and price the male-guard post. */
exports.LEGACY_GUARD_ROLE = 'GUARD';
exports.STORED_COMPENSATION_ROLES = [...exports.COMPENSATION_ROLES, exports.LEGACY_GUARD_ROLE];
exports.RATE_MODES = ['FORMULA', 'MANUAL'];
exports.DEFAULT_RATE_MODE = 'FORMULA';
exports.TRANSPORT_MODES = ['CALCULATED', 'FIXED'];
exports.DEFAULT_TRANSPORT_MODE = 'CALCULATED';
const guardSiteCompensationSchema = new mongoose_1.Schema({
    siteId: { type: mongoose_1.Schema.Types.ObjectId, ref: 'Site', required: true },
    role: { type: String, enum: exports.STORED_COMPENSATION_ROLES, default: exports.DEFAULT_COMPENSATION_ROLE, required: true },
    compensationAmount: {
        type: Number,
        required: true,
        min: [0, 'Compensation cannot be negative'],
        validate: {
            validator: (v) => Math.round(v * 100) / 100 === v,
            message: 'Compensation supports at most 2 decimal places',
        },
    },
    rateMode: { type: String, enum: exports.RATE_MODES, default: exports.DEFAULT_RATE_MODE, required: true },
    rates: {
        type: {
            basicHourlyRate: { type: Number, min: 0 },
            otRate: { type: Number, min: 0 },
            transportAmount: { type: Number, min: 0 },
        },
        default: null,
    },
    transportMode: { type: String, enum: exports.TRANSPORT_MODES, default: exports.DEFAULT_TRANSPORT_MODE, required: true },
    transportFixedAmount: { type: Number, min: 0, default: null },
    effectiveFrom: { type: Date, required: true },
    effectiveTo: { type: Date, default: null },
    isCurrent: { type: Boolean, default: true },
    formula: {
        type: {
            transportMultiplier: { type: Number, min: 0, max: 10 },
            transportPercent: { type: Number, min: 0, max: 100 },
            standardMonthlyHours: { type: Number, min: 1, max: 744 },
            sundayStructuralHours: { type: Number, min: 0, max: 200 },
            basicHourlyDivisor: { type: Number, min: 1, max: 744 },
        },
        default: null,
    },
    notes: { type: String, trim: true },
    createdBy: { type: mongoose_1.Schema.Types.ObjectId, ref: 'User' },
    updatedBy: { type: mongoose_1.Schema.Types.ObjectId, ref: 'User' },
    changeHistory: [{
            previousAmount: { type: Number, required: true },
            newAmount: { type: Number, required: true },
            previousFormula: { type: mongoose_1.Schema.Types.Mixed, default: null },
            newFormula: { type: mongoose_1.Schema.Types.Mixed, default: null },
            previousRates: { type: mongoose_1.Schema.Types.Mixed, default: null },
            newRates: { type: mongoose_1.Schema.Types.Mixed, default: null },
            previousRateMode: { type: String, enum: exports.RATE_MODES, default: null },
            newRateMode: { type: String, enum: exports.RATE_MODES, default: null },
            previousTransportMode: { type: String, enum: exports.TRANSPORT_MODES, default: null },
            newTransportMode: { type: String, enum: exports.TRANSPORT_MODES, default: null },
            previousTransportFixedAmount: { type: Number, default: null },
            newTransportFixedAmount: { type: Number, default: null },
            previousEffectiveFrom: { type: Date, default: null },
            newEffectiveFrom: { type: Date, default: null },
            reason: { type: String, trim: true },
            changedBy: { type: mongoose_1.Schema.Types.ObjectId, ref: 'User' },
            changedAt: { type: Date, default: Date.now },
        }],
}, { timestamps: true });
guardSiteCompensationSchema.index({ siteId: 1, role: 1, effectiveFrom: -1 });
guardSiteCompensationSchema.index({ siteId: 1, role: 1, isCurrent: 1 });
// Hard rule: ONE current compensation per (site, role). A site may hold a guard
// tier and a site-leader tier at once, but never two current rows for one post
// (DB-enforced).
guardSiteCompensationSchema.index({ siteId: 1, role: 1 }, { unique: true, partialFilterExpression: { isCurrent: true } });
exports.GuardSiteCompensation = mongoose_1.default.model('GuardSiteCompensation', guardSiteCompensationSchema);
//# sourceMappingURL=GuardSiteCompensation.js.map