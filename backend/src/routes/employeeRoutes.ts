import { Router, Request, Response, NextFunction } from 'express';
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
import { rbacRepository } from '../repositories/rbacRepository.js';
import { credentialDispatchRateLimiter } from '../middleware/rateLimiter.js';

export const employeeRouter = Router();

/**
 * Allows every authenticated employee to read ONLY their own employee profile record
 * (needed for self-service OT salary rate, shift, joining date, and profile screens)
 * while still enforcing full `employees.view` RBAC for reading colleagues/directory.
 */
const allowSelfEmployeeReadOrDirectoryView = (req: Request, res: Response, next: NextFunction): void => {
  if (!req.user) {
    res.status(401).json({
      success: false,
      error: {
        code: 'HRMS_UNAUTHENTICATED',
        message: 'Authentication required to verify permissions',
        details: [],
      },
    });
    return;
  }

  const userRole = req.user.role;
  if (userRole === 'Super Admin' || userRole === 'CEO') {
    next();
    return;
  }

  const companyId = req.tenant?.companyId || req.user.company_id || req.user.companyId || 'company-a';
  const roleConfig = rbacRepository.getRolePermissions(userRole, companyId);
  const hasDirectoryView = Boolean(
    roleConfig
      ? (roleConfig.modulePermissions['employees'] || []).includes('view')
      : ['Admin', 'HR', 'HR Manager', 'HR Admin'].includes(userRole)
  );

  if (!hasDirectoryView) {
    req.dataAccessScope = {
      level: 'own',
      employeeId: req.user.employeeId,
      department: req.user.department,
      companyId,
    };
  }

  next();
};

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

employeeRouter.get('/', scopeDataAccess, allowSelfEmployeeReadOrDirectoryView, getEmployees);
employeeRouter.get('/assignable-directory', requirePermission(['tasks', 'employees'], 'view'), getAssignableEmployeeDirectory);
employeeRouter.get('/integrity/summary', requireRoles(['Super Admin', 'CEO', 'HR Manager', 'HR Admin', 'Admin', 'ERP Administrator']), getEmployeeIntegritySummary);
employeeRouter.post('/send-offer-letter', requireRoles(['Super Admin', 'CEO', 'HR Manager', 'HR Admin']), sendEmployeeOfferLetter);
employeeRouter.get('/:id/audit-history', requireRoles(['Super Admin', 'CEO', 'HR Manager', 'HR Admin', 'Admin', 'ERP Administrator']), getEmployeeAuditHistory);
employeeRouter.get('/:id', scopeDataAccess, allowSelfEmployeeReadOrDirectoryView, getEmployeeById);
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
