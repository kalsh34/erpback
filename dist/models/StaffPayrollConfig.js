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
exports.StaffPayrollConfig = exports.DEFAULT_STAFF_OT_MULTIPLIERS = exports.STAFF_OVERTIME_LABELS = exports.STAFF_OVERTIME_TYPES = exports.StaffOvertimeType = void 0;
const mongoose_1 = __importStar(require("mongoose"));
/**
 * STAFF OVERTIME TYPE — the kinds of overtime a staff employee can work.
 * Each type carries its own multiplier; the pay is hours × hourly rate × multiplier.
 */
var StaffOvertimeType;
(function (StaffOvertimeType) {
    StaffOvertimeType["NORMAL"] = "NORMAL";
    StaffOvertimeType["REST_DAY"] = "REST_DAY";
    StaffOvertimeType["PUBLIC_HOLIDAY"] = "PUBLIC_HOLIDAY";
    StaffOvertimeType["NIGHT"] = "NIGHT";
    StaffOvertimeType["REST_DAY_NIGHT"] = "REST_DAY_NIGHT";
    StaffOvertimeType["PUBLIC_HOLIDAY_NIGHT"] = "PUBLIC_HOLIDAY_NIGHT";
    /** A typed amount with no hours — used for exceptions and old rows. */
    StaffOvertimeType["MANUAL"] = "MANUAL";
})(StaffOvertimeType || (exports.StaffOvertimeType = StaffOvertimeType = {}));
exports.STAFF_OVERTIME_TYPES = [
    StaffOvertimeType.NORMAL,
    StaffOvertimeType.REST_DAY,
    StaffOvertimeType.PUBLIC_HOLIDAY,
    StaffOvertimeType.NIGHT,
    StaffOvertimeType.REST_DAY_NIGHT,
    StaffOvertimeType.PUBLIC_HOLIDAY_NIGHT,
    StaffOvertimeType.MANUAL,
];
exports.STAFF_OVERTIME_LABELS = {
    [StaffOvertimeType.NORMAL]: 'Normal overtime',
    [StaffOvertimeType.REST_DAY]: 'Rest-day overtime',
    [StaffOvertimeType.PUBLIC_HOLIDAY]: 'Public-holiday overtime',
    [StaffOvertimeType.NIGHT]: 'Night overtime',
    [StaffOvertimeType.REST_DAY_NIGHT]: 'Rest-day night overtime',
    [StaffOvertimeType.PUBLIC_HOLIDAY_NIGHT]: 'Public-holiday night overtime',
    [StaffOvertimeType.MANUAL]: 'Entered amount',
};
exports.DEFAULT_STAFF_OT_MULTIPLIERS = {
    [StaffOvertimeType.NORMAL]: 1.25,
    [StaffOvertimeType.REST_DAY]: 1.5,
    [StaffOvertimeType.PUBLIC_HOLIDAY]: 2,
    [StaffOvertimeType.NIGHT]: 1.5,
    [StaffOvertimeType.REST_DAY_NIGHT]: 2.25,
    [StaffOvertimeType.PUBLIC_HOLIDAY_NIGHT]: 2.5,
    [StaffOvertimeType.MANUAL]: 1,
};
const staffPayrollConfigSchema = new mongoose_1.Schema({
    key: { type: String, required: true, unique: true, default: 'default' },
    standardMonthlyHours: { type: Number, default: 208, min: 1, max: 744 },
    overtimeMultipliers: { type: mongoose_1.Schema.Types.Mixed, default: () => ({ ...exports.DEFAULT_STAFF_OT_MULTIPLIERS }) },
    updatedBy: { type: mongoose_1.Schema.Types.ObjectId, ref: 'User' },
}, { timestamps: true });
exports.StaffPayrollConfig = mongoose_1.default.model('StaffPayrollConfig', staffPayrollConfigSchema);
//# sourceMappingURL=StaffPayrollConfig.js.map