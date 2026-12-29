import express from 'express';
import cors from 'cors';
import morgan from 'morgan';
import path from 'path';
import { config } from './config/env';
import { errorHandler } from './middleware/errorHandler';
import { requestLogger } from './middleware/requestLogger';

import authRoutes from './modules/auth/auth.routes';
import userRoutes from './modules/hr/employees/user.routes';
import employeeRoutes from './modules/hr/employees/employee.routes';
import siteRoutes from './modules/hr/sites/site.routes';
import companyRoutes from './modules/hr/companies/company.routes';
import guardRoutes from './modules/hr/guards/guard.routes';
import auditRoutes from './modules/audit/audit.routes';
import reportsRoutes from './modules/reports/reports.routes';
import reports2Routes from './modules/reports2/reports2.routes';
import staffAttendanceRoutes from './modules/hr/staffAttendance/staffAttendance.routes';
import guardShiftRoutes from './modules/hr/guardAttendance/guardShift.routes';
import guardAttendanceRoutes from './modules/hr/guardAttendance/guardAttendance.routes';
import notificationRoutes from './modules/notifications/notification.routes';
import sosRoutes from './modules/sos/sos.routes';
import contractRoutes from './modules/hr/contracts/contract.routes';
import siteNotesRoutes from './modules/hr/sites/siteNotes.routes';
import shiftRoutes from './modules/hr/shifts/shift.routes';
import candidateRoutes from './modules/hr/onboarding/candidate.routes';
import performanceRoutes from './modules/hr/performance/performance.routes';
import guarantorRoutes from './modules/hr/guarantor/guarantor.routes';
import rotationRoutes from './modules/hr/rotation/rotation.routes';
import departmentRoutes from './modules/hr/organization/department.routes';
import positionRoutes from './modules/hr/organization/position.routes';
import payGradeRoutes from './modules/hr/organization/payGrade.routes';
import fileRoutes from './modules/hr/files/file.routes';
import importRoutes from './modules/hr/import/import.routes';

import staffPayrollRoutes from './modules/staffPayroll/staffPayroll.routes';
import guardPayrollRoutes from './modules/guardPayroll/guardPayroll.routes';
import payrollCommonRoutes from './modules/payrollCommon/payrollCommon.routes';
import inventoryStub from './modules/inventory/index';
import crmRoutes from './modules/sales-crm/index';
import procurementStub from './modules/procurement/index';
import manufacturingStub from './modules/manufacturing/index';
import projectsStub from './modules/projects/index';
import fleetRoutes from './modules/fleet/fleet.routes';
import proformaCompanyRoutes from './modules/marketing/company.routes';
import proformaSiteRoutes from './modules/marketing/site.routes';
import serviceRoleRoutes from './modules/marketing/serviceRole.routes';
import proformaRoutes from './modules/marketing/proforma.routes';
import assistantRoutes from './modules/assistant/assistant.routes';

const app = express();

// CORS_ORIGIN accepts a comma separated list of the frontend origins allowed to
// call this API, e.g. CORS_ORIGIN=https://my-frontend.onrender.com,http://localhost:3000
// Defaults to "*" (any origin) so the deployed API keeps working out of the box.
const corsOrigins = config.corsOrigin
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);
const allowAnyOrigin = corsOrigins.length === 0 || corsOrigins.includes('*');

app.use(cors(allowAnyOrigin ? {} : { origin: corsOrigins }));
// The mail provider signs the exact bytes it sends, so those are kept for that one address.
app.use(express.json({ limit: '10mb', verify: (req, _res, buf) => { if ((req as express.Request).originalUrl?.startsWith('/api/crm/mail/events')) (req as any).rawBody = buf; } }));
app.use(morgan('dev'));
app.use(requestLogger);

app.use('/uploads', express.static(path.join(process.cwd(), 'uploads')));

app.get('/api/health', (_req, res) => {
  res.json({ success: true, message: 'Vital Security API is running', timestamp: new Date().toISOString() });
});

app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/employees', employeeRoutes);
app.use('/api/sites', siteRoutes);
app.use('/api/companies', companyRoutes);
app.use('/api/guards', guardRoutes);
app.use('/api/audit-logs', auditRoutes);
app.use('/api/reports', reportsRoutes);
app.use('/api/module-reports', reports2Routes);
app.use('/api/staff-attendance', staffAttendanceRoutes);
app.use('/api/attendance/shifts', guardShiftRoutes); // before /api/attendance so /shifts/* wins over /:id/*
app.use('/api/attendance', guardAttendanceRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/sos', sosRoutes);
app.use('/api/contracts', contractRoutes);
app.use('/api/site-notes', siteNotesRoutes);
app.use('/api/shifts', shiftRoutes);
app.use('/api/candidates', candidateRoutes);
app.use('/api/performance', performanceRoutes);
app.use('/api/guarantors', guarantorRoutes);
app.use('/api/rotations', rotationRoutes);
app.use('/api/departments', departmentRoutes);
app.use('/api/positions', positionRoutes);
app.use('/api/pay-grades', payGradeRoutes);
app.use('/api/files', fileRoutes);
app.use('/api/imports', importRoutes);

// Payroll v2 — separate systems. Logic to be defined by the owner.
app.use('/api/staff-payroll', staffPayrollRoutes);
app.use('/api/office-payroll', staffPayrollRoutes);
app.use('/api/guard-payroll', guardPayrollRoutes);
app.use('/api/payroll-common', payrollCommonRoutes);

app.use('/api/v2/inventory', inventoryStub);
app.use('/api/v2/procurement', procurementStub);
app.use('/api/v2/manufacturing', manufacturingStub);
app.use('/api/v2/projects', projectsStub);
app.use('/api/v2/fleet', fleetRoutes);

// Marketing — Proforma module: registered client companies, their sites, the
// service / guard role catalog and the proforma documents themselves.
app.use('/api/marketing/companies', proformaCompanyRoutes);
app.use('/api/marketing/sites', proformaSiteRoutes);
app.use('/api/marketing/service-roles', serviceRoleRoutes);
app.use('/api/marketing/proformas', proformaRoutes);

// Sales & CRM — pipeline, clients, agents and the handoff to Operations.
app.use('/api/crm', crmRoutes);

// AI assistant — read-only natural-language questions over the ERP data.
// Additive: removing this line (and the module folder) fully disables it.
app.use('/api/assistant', assistantRoutes);

app.use((_req, res) => {
  res.status(404).json({ success: false, message: 'Route not found' });
});

app.use(errorHandler);

export default app;
