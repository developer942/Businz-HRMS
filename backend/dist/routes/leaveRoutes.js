import { Router } from 'express';
import { getLeaves, createLeave, reviewLeave, getLeaveBalances, } from '../controllers/leaveController.js';
import { authenticateToken } from '../middleware/authMiddleware.js';
import { requireActiveSubscription, requireModuleEntitlement } from '../middleware/tenantContext.js';
import { requireRoles } from '../middleware/rbacMiddleware.js';
export const leaveRouter = Router();
leaveRouter.use(authenticateToken);
leaveRouter.use(requireActiveSubscription());
leaveRouter.use(requireModuleEntitlement('leave'));
const LEAVE_APPROVER_ROLES = [
    'Super Admin',
    'CEO',
    'HR Manager',
    'HR Admin',
    'Admin',
    'HR',
    'Department Manager',
    'Department Head',
];
leaveRouter.get('/', getLeaves);
leaveRouter.post('/', createLeave);
leaveRouter.patch('/:id/decision', requireRoles([...LEAVE_APPROVER_ROLES]), reviewLeave);
leaveRouter.post('/:id/decision', requireRoles([...LEAVE_APPROVER_ROLES]), reviewLeave);
leaveRouter.get('/balances/:employeeId', getLeaveBalances);
//# sourceMappingURL=leaveRoutes.js.map