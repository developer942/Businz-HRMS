import { Router } from 'express';
import { authenticateToken } from '../middleware/authMiddleware.js';
import {
  requireActiveSubscription,
  requirePlatformSuperAdmin,
  requireTenantContext,
} from '../middleware/tenantContext.js';
import { saasController } from '../controllers/saasController.js';

export const saasRouter = Router();

// All SaaS endpoints require authentication
saasRouter.use(authenticateToken);

// Company-scoped authoritative entitlement & renewal endpoints (allowed even when expired/suspended)
saasRouter.get(
  '/workspace/entitlements',
  requireTenantContext,
  requireActiveSubscription({ allowRenewalRoutes: true }),
  (req, res, next) => saasController.getWorkspaceEntitlements(req, res, next)
);
saasRouter.get(
  '/billing/status',
  requireTenantContext,
  requireActiveSubscription({ allowRenewalRoutes: true }),
  (req, res, next) => saasController.getBillingStatus(req, res, next)
);
saasRouter.post(
  '/billing/payments',
  requireTenantContext,
  requireActiveSubscription({ allowRenewalRoutes: true }),
  (req, res, next) => saasController.submitBillingPayment(req, res, next)
);

// Strictly protected BUSINZ Platform Super Admin endpoints (company CEO/HR rejected with 403)
saasRouter.get('/overview', requirePlatformSuperAdmin, (req, res, next) => saasController.getOverview(req, res, next));
saasRouter.get('/dashboard', requirePlatformSuperAdmin, (req, res, next) => saasController.getDashboard(req, res, next));
saasRouter.get('/audit-logs', requirePlatformSuperAdmin, (req, res, next) => saasController.listAuditLogs(req, res, next));
saasRouter.get('/companies', requirePlatformSuperAdmin, (req, res, next) => saasController.listCompanies(req, res, next));
saasRouter.post('/companies', requirePlatformSuperAdmin, (req, res, next) => saasController.registerCompany(req, res, next));
saasRouter.get('/companies/:companyId', requirePlatformSuperAdmin, (req, res, next) => saasController.getCompanyDetail(req, res, next));
saasRouter.put('/companies/:companyId', requirePlatformSuperAdmin, (req, res, next) => saasController.updateCompanyDetails(req, res, next));

saasRouter.get('/plans', requirePlatformSuperAdmin, (req, res, next) => saasController.listPlans(req, res, next));
saasRouter.post('/plans/:planCode/impact-preview', requirePlatformSuperAdmin, (req, res, next) => saasController.previewPlanImpact(req, res, next));
saasRouter.post('/plans', requirePlatformSuperAdmin, (req, res, next) => saasController.upsertPlan(req, res, next));
saasRouter.put('/plans', requirePlatformSuperAdmin, (req, res, next) => saasController.upsertPlan(req, res, next));

saasRouter.get('/modules', requirePlatformSuperAdmin, (req, res, next) => saasController.getModuleCatalog(req, res, next));
saasRouter.get('/companies/:companyId/modules', requirePlatformSuperAdmin, (req, res, next) => saasController.getCompanyModules(req, res, next));
saasRouter.put('/companies/:companyId/modules', requirePlatformSuperAdmin, (req, res, next) => saasController.setCompanyModule(req, res, next));
saasRouter.post('/companies/:companyId/modules/restore-defaults', requirePlatformSuperAdmin, (req, res, next) => saasController.restoreCompanyModuleDefaults(req, res, next));

saasRouter.post('/companies/:companyId/plan', requirePlatformSuperAdmin, (req, res, next) => saasController.changeCompanyPlan(req, res, next));
saasRouter.post('/companies/:companyId/employee-limit-override', requirePlatformSuperAdmin, (req, res, next) => saasController.setEmployeeLimitOverride(req, res, next));

saasRouter.post('/companies/:companyId/trial', requirePlatformSuperAdmin, (req, res, next) => saasController.startCompanyTrial(req, res, next));
saasRouter.post('/companies/:companyId/trial/extend', requirePlatformSuperAdmin, (req, res, next) => saasController.extendCompanyTrial(req, res, next));
saasRouter.post('/companies/:companyId/suspend', requirePlatformSuperAdmin, (req, res, next) => saasController.suspendOrReactivateCompany(req, res, next));
saasRouter.post('/companies/:companyId/reactivate', requirePlatformSuperAdmin, (req, res, next) => saasController.suspendOrReactivateCompany(req, res, next));
saasRouter.post('/companies/:companyId/archive', requirePlatformSuperAdmin, (req, res, next) => saasController.archiveOrRestoreCompany(req, res, next));
saasRouter.post('/companies/:companyId/restore', requirePlatformSuperAdmin, (req, res, next) => saasController.archiveOrRestoreCompany(req, res, next));
saasRouter.get('/companies/:companyId/renew-preview', requirePlatformSuperAdmin, (req, res, next) => saasController.previewCompanyRenewal(req, res, next));
saasRouter.post('/companies/:companyId/renew', requirePlatformSuperAdmin, (req, res, next) => saasController.renewCompanySubscription(req, res, next));
saasRouter.post('/companies/:companyId/invites/resend', requirePlatformSuperAdmin, (req, res, next) => saasController.resendCompanyAdminInvite(req, res, next));

saasRouter.get('/alert-rules', requirePlatformSuperAdmin, (req, res, next) => saasController.listAlertRules(req, res, next));
saasRouter.put('/alert-rules', requirePlatformSuperAdmin, (req, res, next) => saasController.updateAlertRules(req, res, next));
saasRouter.post('/lifecycle/run-sweep', requirePlatformSuperAdmin, (req, res, next) => saasController.runLifecycleSweep(req, res, next));
saasRouter.post('/alerts/run-sweep', requirePlatformSuperAdmin, (req, res, next) => saasController.runRenewalAlertsSweep(req, res, next));

saasRouter.get('/system-jobs', requirePlatformSuperAdmin, (req, res, next) => saasController.listSystemJobs(req, res, next));
saasRouter.post('/system-jobs/:jobKey/run', requirePlatformSuperAdmin, (req, res, next) => saasController.runSystemJob(req, res, next));

saasRouter.get('/security', requirePlatformSuperAdmin, (req, res, next) => saasController.getSecuritySettings(req, res, next));
saasRouter.post('/security/2fa/setup', requirePlatformSuperAdmin, (req, res, next) => saasController.initiate2faSetup(req, res, next));
saasRouter.post('/security/2fa/confirm', requirePlatformSuperAdmin, (req, res, next) => saasController.confirm2faSetup(req, res, next));
saasRouter.post('/security/2fa/disable', requirePlatformSuperAdmin, (req, res, next) => saasController.disable2fa(req, res, next));
saasRouter.put('/security/session-timeout', requirePlatformSuperAdmin, (req, res, next) => saasController.updateSessionTimeout(req, res, next));

saasRouter.get('/payments', requirePlatformSuperAdmin, (req, res, next) => saasController.listPayments(req, res, next));
saasRouter.post('/payments/record', requirePlatformSuperAdmin, (req, res, next) => saasController.recordPayment(req, res, next));
saasRouter.post('/payments/:paymentId/verify', requirePlatformSuperAdmin, (req, res, next) => saasController.verifyPayment(req, res, next));

// Platform-wide effective-dated statutory payroll settings (Super Admin write, append-only history)
saasRouter.get('/statutory-settings', requirePlatformSuperAdmin, (req, res, next) => saasController.getStatutorySettings(req, res, next));
saasRouter.post('/statutory-settings', requirePlatformSuperAdmin, (req, res, next) => saasController.createStatutorySetting(req, res, next));

// Super Admin Call Tracking usage counts only (NEVER exposes phone numbers or call details)
saasRouter.get('/companies/:companyId/call-tracking-usage', requirePlatformSuperAdmin, (req, res, next) =>
  saasController.getCompanyCallTrackingUsage(req, res, next)
);
saasRouter.get('/call-tracking/retention-preview', requirePlatformSuperAdmin, (req, res, next) =>
  saasController.getCallTrackingRetentionPreview(req, res, next)
);

// Super Admin Biometric (ADMS) Machine Inventory (status & last contact only; NO employee punches)
// and audited Super Admin-only Serial Number Release
saasRouter.get('/biometric-devices', requirePlatformSuperAdmin, (req, res, next) =>
  saasController.listBiometricDevices(req, res, next)
);
saasRouter.post('/biometric-devices/:deviceId/release', requirePlatformSuperAdmin, (req, res, next) =>
  saasController.releaseBiometricDeviceSerial(req, res, next)
);
