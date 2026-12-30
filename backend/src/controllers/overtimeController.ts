import { Request, Response, NextFunction } from 'express';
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
  private resolveCompanyId(req: Request): string {
    return req.tenant?.companyId || req.user?.company_id || 'company-a';
  }

  async getAllOvertime(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const user = req.user;
      const companyId = this.resolveCompanyId(req);
      const records = await overtimeService.getAllOvertime(companyId);
      if (user && !PRIVILEGED_OT_ROLES.has(user.role)) {
        const ownCode = String(user.employeeId || '').trim().toLowerCase();
        const ownId = String(user.id || '').trim().toLowerCase();
        const scoped = records.filter((r: any) => {
          const rEmp = String(r.employeeId || r.employee_id || '').trim().toLowerCase();
          return Boolean(rEmp && (rEmp === ownCode || rEmp === ownId));
        });
        res.json({ success: true, data: scoped });
        return;
      }
      res.json({ success: true, data: records });
    } catch (err) {
      next(err);
    }
  }

  async createOvertime(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const validated = overtimeCreateSchema.parse(req.body);
      const user = req.user;
      const companyId = this.resolveCompanyId(req);
      const isPrivileged = Boolean(user && PRIVILEGED_OT_ROLES.has(user.role));
      if (user && !isPrivileged) {
        const requestedEmp = String((validated as any).employee_id || (validated as any).employeeId || '').trim().toLowerCase();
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
          (validated as any).employee_id = user.employeeId;
        }
        // Standard employees can never supply their own hourly overtime rate
        delete (validated as any).hourly_rate;
        delete (validated as any).hourlyRate;
      }
      const record = await overtimeService.createOvertime(validated, companyId, {
        allowCustomHourlyRate: isPrivileged,
      });
      res.status(201).json({ success: true, data: record });
    } catch (err) {
      next(err);
    }
  }

  async approveOvertime(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const approver = req.user?.name || 'Authorized Manager';
      const companyId = this.resolveCompanyId(req);
      const approved = await overtimeService.approveOvertime(req.params.id as string, approver, companyId);
      res.json({ success: true, data: approved });
    } catch (err) {
      next(err);
    }
  }
}

export const overtimeController = new OvertimeController();
