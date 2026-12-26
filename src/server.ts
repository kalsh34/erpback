import app from './app';
import { config } from './config/env';
import { connectDatabase } from './config/database';
import { ensureDefaultAdmin } from './bootstrap/ensureDefaultAdmin';
import { ensureCompensationIndexes } from './bootstrap/ensureCompensationIndexes';
import { registerHRPermissions } from './modules/hr/permissions/hr.permissions';
import { registerPayrollPermissions } from './modules/hr/permissions/payroll.permissions';
import { registerCorePermissions } from './core/permissions/core.permissions';
import { registerFleetPermissions } from './modules/fleet/fleet.permissions';
import { registerCrmPermissions, startCrm } from './modules/sales-crm/crm.setup';

const registerAllPermissions = () => {
  registerCorePermissions();
  registerHRPermissions();
  registerPayrollPermissions();
  registerFleetPermissions();
  registerCrmPermissions();
  console.log('[PERMISSIONS] All module permissions registered');
};

const start = async () => {
  try {
    await connectDatabase();
    await ensureDefaultAdmin();
    await ensureCompensationIndexes();
    registerAllPermissions();
    startCrm();
    app.listen(config.port, () => {
      console.log(`[SERVER] Running on port ${config.port} in ${config.nodeEnv} mode`);
    });
  } catch (error) {
    console.error('[SERVER] Failed to start:', error);
    process.exit(1);
  }
};

start();
