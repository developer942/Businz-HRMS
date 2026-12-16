import { Router } from 'express';
import {
  getEmployees,
  getAssignableEmployeeDirectory,
  getEmployeeById,
  createEmployee,
  bulkImportEmployees,
  updateEmployee,
  syncEmployeeProfile,
  deleteEmployee,
  getEmployeeAuditHistory,
  getEmployeeIntegritySummary,
  resetEmployeeLogin,
  resendEmployeeInvite,
  updateEmployeeLoginStatus,
  getEmployeeLoginAccount,
  sendEmployeeCredentials,
  sendEmployeeOfferLetter,
} from '../controllers/employeeController.js';
import { authenticateToken } from '../middleware/authMiddleware.js';
import { requireActiveSubscription, requireModuleEntitlement } from '../middleware/tenantContext.js';
import { requireRoles, requirePermission, scopeDataAccess } from '../middleware/rbacMiddleware.js';
import { credentialDispatchRateLimiter } from '../middleware/rateLimiter.js';

export const employeeRouter = Router();

employeeRouter.use(authenticateToken);
employeeRouter.use(requireActiveSubscription());
employeeRouter.use(requireModuleEntitlement('employees'));

// Automated Credential Email Dispatch (Strictly authorized HR/Admin roles with rate limiting)
employeeRouter.post(
  '/send-credentials',
  credentialDispatchRateLimiter,
  requireRoles(['Super Admin', 'CEO', 'HR Manager', 'HR Admin', 'Admin', 'ERP Administrator']),
  sendEmployeeCredentials
);

employeeRouter.get('/', scopeDataAccess, requirePermission('employees', 'view'), getEmployees);
employeeRouter.get('/assignable-directory', requirePermission(['tasks', 'employees'], 'view'), getAssignableEmployeeDirectory);
employeeRouter.get('/integrity/summary', requireRoles(['Super Admin', 'CEO', 'HR Manager', 'HR Admin', 'Admin', 'ERP Administrator']), getEmployeeIntegritySummary);
employeeRouter.post('/send-offer-letter', requireRoles(['Super Admin', 'CEO', 'HR Manager', 'HR Admin']), sendEmployeeOfferLetter);
employeeRouter.get('/:id/audit-history', requireRoles(['Super Admin', 'CEO', 'HR Manager', 'HR Admin', 'Admin', 'ERP Administrator']), getEmployeeAuditHistory);
employeeRouter.get('/:id', scopeDataAccess, requirePermission('employees', 'view'), getEmployeeById);
employeeRouter.post('/bulk-import', requirePermission('employees', 'create'), bulkImportEmployees);
employeeRouter.post('/', requirePermission('employees', 'create'), createEmployee);
employeeRouter.put('/:id', requirePermission('employees', 'edit'), updateEmployee);
employeeRouter.put('/:id/profile-sync', requirePermission('employees', 'edit'), syncEmployeeProfile);
employeeRouter.delete('/:id', requirePermission('employees', 'delete'), deleteEmployee);

// Login Account Management (HR Admin / CEO / Super Admin / Admin)
employeeRouter.post('/:id/reset-login', requireRoles(['Super Admin', 'CEO', 'HR Manager', 'HR Admin', 'Admin', 'ERP Administrator']), resetEmployeeLogin);
employeeRouter.post('/:id/resend-invite', requireRoles(['Super Admin', 'CEO', 'HR Manager', 'HR Admin', 'Admin', 'ERP Administrator']), resendEmployeeInvite);
employeeRouter.put('/:id/login-status', requireRoles(['Super Admin', 'CEO', 'HR Manager', 'HR Admin', 'Admin', 'ERP Administrator']), updateEmployeeLoginStatus);
employeeRouter.get('/:id/login-account', requireRoles(['Super Admin', 'CEO', 'HR Manager', 'HR Admin', 'Admin', 'ERP Administrator']), getEmployeeLoginAccount);
