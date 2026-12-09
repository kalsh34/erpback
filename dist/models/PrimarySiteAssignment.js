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
exports.PrimarySiteAssignment = void 0;
const mongoose_1 = __importStar(require("mongoose"));
const primarySiteAssignmentSchema = new mongoose_1.Schema({
    guardId: { type: mongoose_1.Schema.Types.ObjectId, ref: 'Employee', required: true },
    siteId: { type: mongoose_1.Schema.Types.ObjectId, ref: 'Site', required: true },
    role: { type: String, enum: ['GUARD', 'SITE_LEADER', 'SHIFT_LEADER', 'SUPERVISOR'], default: 'GUARD' },
    isPrimary: { type: Boolean, default: false },
    standardMonthlyHours: { type: Number, required: true },
    hourlyRate: { type: Number, required: true },
    transportAllowance: { type: Number, default: 0 },
    effectiveFrom: { type: Date, required: true },
    effectiveTo: { type: Date },
    isCurrent: { type: Boolean, default: true },
}, { timestamps: true });
primarySiteAssignmentSchema.index({ guardId: 1, isCurrent: 1 });
primarySiteAssignmentSchema.index({ guardId: 1, isPrimary: 1 });
primarySiteAssignmentSchema.index({ siteId: 1 });
exports.PrimarySiteAssignment = mongoose_1.default.model('PrimarySiteAssignment', primarySiteAssignmentSchema);
//# sourceMappingURL=PrimarySiteAssignment.js.map