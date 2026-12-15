import { Router } from 'express';
import { authenticateToken } from '../middleware/authMiddleware.js';
import { requireActiveSubscription, requireModuleEntitlement } from '../middleware/tenantContext.js';
import { advanceSalaryController } from '../controllers/advanceSalaryController.js';
export const advanceSalaryRouter = Router();
advanceSalaryRouter.use(authenticateToken);
advanceSalaryRouter.use(requireActiveSubscription());
advanceSalaryRouter.use(requireModuleEntitlement('advance_salary'));
advanceSalaryRouter.get('/', (req, res) => advanceSalaryController.list(req, res));
advanceSalaryRouter.get('/:id', (req, res) => advanceSalaryController.getById(req, res));
advanceSalaryRouter.post('/', (req, res) => advanceSalaryController.create(req, res));
advanceSalaryRouter.post('/:id/review', (req, res) => advanceSalaryController.review(req, res));
advanceSalaryRouter.post('/:id/disburse', (req, res) => advanceSalaryController.disburse(req, res));
advanceSalaryRouter.post('/:id/repayments', (req, res) => advanceSalaryController.addRepayment(req, res));
//# sourceMappingURL=advanceSalaryRoutes.js.map