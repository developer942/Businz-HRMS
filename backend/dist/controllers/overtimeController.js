import { overtimeService } from '../services/overtimeService.js';
import { overtimeCreateSchema } from '../validators/payrollValidators.js';
const PRIVILEGED_OT_ROLES = new Set([
    'Super Admin',
    'CEO',
    'HR Manager',
    'HR Admin',
    'HR',
    'Department Manager',
    'Department Head',
    'Finance Manager',
    'Finance',
    'Accountant',
    'Admin',
]);
export class OvertimeController {
    resolveCompanyId(req) {
        return req.tenant?.companyId || req.user?.company_id || 'company-a';
    }
    async getAllOvertime(req, res, next) {
        try {
            const user = req.user;
            const companyId = this.resolveCompanyId(req);
            const records = await overtimeService.getAllOvertime(companyId);
            if (user && !PRIVILEGED_OT_ROLES.has(user.role)) {
                const ownCode = String(user.employeeId || '').trim().toLowerCase();
                const ownId = String(user.id || '').trim().toLowerCase();
                const scoped = records.filter((r) => {
                    const rEmp = String(r.employeeId || r.employee_id || '').trim().toLowerCase();
                    return Boolean(rEmp && (rEmp === ownCode || rEmp === ownId));
                });
                res.json({ success: true, data: scoped });
                return;
            }
            res.json({ success: true, data: records });
        }
        catch (err) {
            next(err);
        }
    }
    async createOvertime(req, res, next) {
        try {
            const validated = overtimeCreateSchema.parse(req.body);
            const user = req.user;
            const companyId = this.resolveCompanyId(req);
            if (user && !PRIVILEGED_OT_ROLES.has(user.role)) {
                const requestedEmp = String(validated.employee_id || validated.employeeId || '').trim().toLowerCase();
                const ownCode = String(user.employeeId || '').trim().toLowerCase();
                const ownId = String(user.id || '').trim().toLowerCase();
                if (requestedEmp && requestedEmp !== ownCode && requestedEmp !== ownId) {
                    res.status(403).json({
                        success: false,
                        error: {
                            code: 'FORBIDDEN',
                            message: 'Access denied: Employees can only submit overtime records for themselves.',
                            details: [],
                        },
                    });
                    return;
                }
                if (user.employeeId) {
                    validated.employee_id = user.employeeId;
                }
            }
            const record = await overtimeService.createOvertime(validated, companyId);
            res.status(201).json({ success: true, data: record });
        }
        catch (err) {
            next(err);
        }
    }
    async approveOvertime(req, res, next) {
        try {
            const approver = req.user?.name || 'Authorized Manager';
            const companyId = this.resolveCompanyId(req);
            const approved = await overtimeService.approveOvertime(req.params.id, approver, companyId);
            res.json({ success: true, data: approved });
        }
        catch (err) {
            next(err);
        }
    }
}
export const overtimeController = new OvertimeController();
//# sourceMappingURL=overtimeController.js.map