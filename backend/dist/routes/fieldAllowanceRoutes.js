import { Router } from 'express';
import { fieldAllowanceController } from '../controllers/fieldAllowanceController.js';
import { authenticateToken } from '../middleware/authMiddleware.js';
import { requireActiveSubscription, requireModuleEntitlement } from '../middleware/tenantContext.js';
import { requireRoles } from '../middleware/rbacMiddleware.js';
export const fieldAllowanceRouter = Router();
fieldAllowanceRouter.use(authenticateToken);
fieldAllowanceRouter.use(requireActiveSubscription());
fieldAllowanceRouter.use(requireModuleEntitlement('finance_claims'));
// Summary & completed transaction history authorize Management and department-based Accounts users inside the service.
fieldAllowanceRouter.get('/summary', (req, res, next) => fieldAllowanceController.summary(req, res, next));
fieldAllowanceRouter.get('/distributions', (req, res, next) => fieldAllowanceController.history(req, res, next));
// Visits & Claims CRUD + Lifecycle
fieldAllowanceRouter.get('/requests', (req, res, next) => fieldAllowanceController.list(req, res, next));
fieldAllowanceRouter.post('/requests', (req, res, next) => fieldAllowanceController.create(req, res, next));
fieldAllowanceRouter.get('/requests/:id', (req, res, next) => fieldAllowanceController.detail(req, res, next));
fieldAllowanceRouter.patch('/requests/:id', (req, res, next) => fieldAllowanceController.update(req, res, next));
fieldAllowanceRouter.post('/requests/:id/cancel', (req, res, next) => fieldAllowanceController.cancel(req, res, next));
// CEO / HR Approval & Expense Verification
fieldAllowanceRouter.post('/requests/:id/decision', requireRoles(['CEO', 'Super Admin', 'Admin', 'HR', 'HR Manager', 'HR Admin', 'Management', 'ERP Administrator']), (req, res, next) => fieldAllowanceController.decide(req, res, next));
// Accounts Actions: Distribute Advance, Pay Reimbursement, Confirm Balance Return
fieldAllowanceRouter.post('/requests/:id/distributions', (req, res, next) => fieldAllowanceController.distribute(req, res, next));
fieldAllowanceRouter.post('/requests/:id/reimbursements', (req, res, next) => fieldAllowanceController.reimburse(req, res, next));
fieldAllowanceRouter.post('/requests/:id/submit-balance', (req, res, next) => fieldAllowanceController.submitBalance(req, res, next));
fieldAllowanceRouter.post('/requests/:id/confirm-balance', (req, res, next) => fieldAllowanceController.confirmBalance(req, res, next));
// Daily Expenses (Add, Edit, Delete) & Visit Completion
fieldAllowanceRouter.post('/requests/:id/daily-reports', (req, res, next) => fieldAllowanceController.addDailyReport(req, res, next));
fieldAllowanceRouter.patch('/requests/:id/daily-reports/:reportId', (req, res, next) => fieldAllowanceController.updateDailyReport(req, res, next));
fieldAllowanceRouter.delete('/requests/:id/daily-reports/:reportId', (req, res, next) => fieldAllowanceController.deleteDailyReport(req, res, next));
fieldAllowanceRouter.post('/requests/:id/complete', (req, res, next) => fieldAllowanceController.complete(req, res, next));
fieldAllowanceRouter.post('/requests/:id/complete-without-claim', (req, res, next) => fieldAllowanceController.completeWithoutClaim(req, res, next));
//# sourceMappingURL=fieldAllowanceRoutes.js.map