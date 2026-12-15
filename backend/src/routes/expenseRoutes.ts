import { Router } from 'express';
import { 
  createExpense, 
  listExpenses, 
  getExpenseReceipt,
  approveExpenseClaim, 
  rejectExpenseClaim, 
  disburseExpenseClaim 
} from '../controllers/expenseController.js';
import { authenticateToken } from '../middleware/authMiddleware.js';
import { requireActiveSubscription, requireModuleEntitlement } from '../middleware/tenantContext.js';
import { requireRoles } from '../middleware/rbacMiddleware.js';

export const expenseRouter = Router();
expenseRouter.use(authenticateToken);
expenseRouter.use(requireActiveSubscription());
expenseRouter.use(requireModuleEntitlement(['expenses', 'finance_claims']));

expenseRouter.get('/', listExpenses);
expenseRouter.get('/:id/receipt', getExpenseReceipt);
expenseRouter.post('/', createExpense);

// HR and CEO can approve or reject expense claims
expenseRouter.post(
  '/:id/approve', 
  requireRoles(['CEO', 'Super Admin', 'HR Manager', 'HR Admin', 'HR', 'Admin']), 
  approveExpenseClaim
);
expenseRouter.post(
  '/:id/reject', 
  requireRoles(['CEO', 'Super Admin', 'HR Manager', 'HR Admin', 'HR', 'Admin']), 
  rejectExpenseClaim
);

// Accounts distributes payment for CEO-approved claims
expenseRouter.post(
  '/:id/disburse', 
  requireRoles(['Finance Manager', 'Finance', 'Accountant', 'Admin', 'Super Admin', 'CEO']), 
  disburseExpenseClaim
);

