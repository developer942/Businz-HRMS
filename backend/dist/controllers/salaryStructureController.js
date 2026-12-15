import { salaryStructureService } from '../services/salaryStructureService.js';
import { salaryStructureSchema } from '../validators/payrollValidators.js';
const PRIVILEGED_SALARY_ROLES = new Set([
    'Super Admin',
    'CEO',
    'HR Manager',
    'HR Admin',
    'HR',
    'Finance Manager',
    'Finance',
    'Accountant',
    'Admin',
]);
export class SalaryStructureController {
    async getStructure(req, res, next) {
        try {
            const requestedId = String(req.params.employeeId || '').trim();
            const user = req.user;
            if (!user) {
                res.status(401).json({
                    success: false,
                    error: { code: 'UNAUTHORIZED', message: 'Authentication required' },
                });
                return;
            }
            const isPrivileged = PRIVILEGED_SALARY_ROLES.has(user.role);
            const isSelf = Boolean(requestedId &&
                ((user.id && user.id.toLowerCase() === requestedId.toLowerCase()) ||
                    (user.employeeId && user.employeeId.toLowerCase() === requestedId.toLowerCase())));
            if (!isPrivileged && !isSelf) {
                res.status(403).json({
                    success: false,
                    error: {
                        code: 'FORBIDDEN',
                        message: 'Access denied: You are only authorized to view your own salary structure.',
                        details: [],
                    },
                });
                return;
            }
            const companyId = req.tenant?.companyId || user.company_id || 'company-a';
            const structure = await salaryStructureService.getStructure(requestedId, companyId);
            res.json({ success: true, data: structure });
        }
        catch (err) {
            next(err);
        }
    }
    async saveStructure(req, res, next) {
        try {
            const validated = salaryStructureSchema.parse(req.body);
            const companyId = req.tenant?.companyId || req.user?.company_id || 'company-a';
            const saved = await salaryStructureService.saveStructure(req.params.employeeId, validated, companyId);
            res.status(201).json({ success: true, data: saved });
        }
        catch (err) {
            next(err);
        }
    }
}
export const salaryStructureController = new SalaryStructureController();
//# sourceMappingURL=salaryStructureController.js.map