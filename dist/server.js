"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const app_1 = __importDefault(require("./app"));
const env_1 = require("./config/env");
const database_1 = require("./config/database");
const ensureDefaultAdmin_1 = require("./bootstrap/ensureDefaultAdmin");
const ensureCompensationIndexes_1 = require("./bootstrap/ensureCompensationIndexes");
const hr_permissions_1 = require("./modules/hr/permissions/hr.permissions");
const payroll_permissions_1 = require("./modules/hr/permissions/payroll.permissions");
const core_permissions_1 = require("./core/permissions/core.permissions");
const fleet_permissions_1 = require("./modules/fleet/fleet.permissions");
const registerAllPermissions = () => {
    (0, core_permissions_1.registerCorePermissions)();
    (0, hr_permissions_1.registerHRPermissions)();
    (0, payroll_permissions_1.registerPayrollPermissions)();
    (0, fleet_permissions_1.registerFleetPermissions)();
    console.log('[PERMISSIONS] All module permissions registered');
};
const start = async () => {
    try {
        await (0, database_1.connectDatabase)();
        await (0, ensureDefaultAdmin_1.ensureDefaultAdmin)();
        await (0, ensureCompensationIndexes_1.ensureCompensationIndexes)();
        registerAllPermissions();
        app_1.default.listen(env_1.config.port, () => {
            console.log(`[SERVER] Running on port ${env_1.config.port} in ${env_1.config.nodeEnv} mode`);
        });
    }
    catch (error) {
        console.error('[SERVER] Failed to start:', error);
        process.exit(1);
    }
};
start();
//# sourceMappingURL=server.js.map