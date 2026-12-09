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
exports.StaffBonus = exports.StaffOvertimeEntry = void 0;
const mongoose_1 = __importStar(require("mongoose"));
const types_1 = require("../types");
const entryBase = {
    employeeId: { type: mongoose_1.Schema.Types.ObjectId, ref: 'Employee', required: true },
    periodKey: { type: String, required: true, match: /^\d{4}-\d{2}$/ },
    status: { type: String, enum: Object.values(types_1.DeductionStatus), default: types_1.DeductionStatus.ACTIVE },
    createdBy: { type: mongoose_1.Schema.Types.ObjectId, ref: 'User' },
};
const staffOvertimeEntrySchema = new mongoose_1.Schema({
    ...entryBase,
    type: { type: String, default: 'MANUAL' },
    hours: { type: Number, default: null, min: 0 },
    hourlyRate: { type: Number, default: null, min: 0 },
    multiplier: { type: Number, default: null, min: 0 },
    amountOverride: { type: Number, default: null, min: 0 },
    amount: { type: Number, required: true, min: 0 },
    notes: { type: String, trim: true },
}, { timestamps: true });
staffOvertimeEntrySchema.index({ employeeId: 1, periodKey: 1, type: 1, status: 1 });
const staffBonusSchema = new mongoose_1.Schema({
    ...entryBase,
    amount: { type: Number, required: true, min: 0 },
    label: { type: String, required: true, trim: true },
}, { timestamps: true });
staffBonusSchema.index({ employeeId: 1, periodKey: 1, status: 1 });
exports.StaffOvertimeEntry = mongoose_1.default.model('StaffOvertimeEntry', staffOvertimeEntrySchema);
exports.StaffBonus = mongoose_1.default.model('StaffBonus', staffBonusSchema);
//# sourceMappingURL=StaffPayrollEntries.js.map