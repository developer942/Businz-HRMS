import { payrollService } from '../services/payrollService.js';
import { isComponentEligible } from '../services/componentEligibilityEngine.js';
import { payrollPreviewSchema, payrollRunCreateSchema, payrollSettingsUpdateSchema, } from '../validators/payrollValidators.js';
export class PayrollController {
    resolveCompanyId(req) {
        return req.tenant?.companyId || req.user?.company_id || 'company-a';
    }
    async getSettings(req, res, next) {
        try {
            const settings = await payrollService.getSettings(this.resolveCompanyId(req));
            res.json({ success: true, data: settings });
        }
        catch (err) {
            next(err);
        }
    }
    async updateSettings(req, res, next) {
        try {
            const validated = payrollSettingsUpdateSchema.parse(req.body);
            const updated = await payrollService.updateSettings(validated, this.resolveCompanyId(req));
            res.json({ success: true, data: updated });
        }
        catch (err) {
            next(err);
        }
    }
    async getComponents(req, res, next) {
        try {
            const companyId = this.resolveCompanyId(req);
            const components = await payrollService.getSalaryComponents(companyId);
            res.json({ success: true, data: components });
        }
        catch (err) {
            next(err);
        }
    }
    async updateComponents(req, res, next) {
        try {
            const components = req.body?.components;
            if (!Array.isArray(components)) {
                res.status(400).json({ success: false, message: 'Invalid payload: components array expected' });
                return;
            }
            const companyId = this.resolveCompanyId(req);
            const updated = await payrollService.updateSalaryComponents(components, companyId);
            res.json({ success: true, data: updated });
        }
        catch (err) {
            res.status(400).json({ success: false, message: err.message });
        }
    }
    async previewFormula(req, res, next) {
        try {
            const { formula, context, component } = req.body || {};
            const companyId = this.resolveCompanyId(req);
            const result = await payrollService.previewSettingsFormula({
                formula: String(formula || ''),
                context: context || {},
                component,
                companyId,
            });
            res.json({ success: true, data: result });
        }
        catch (err) {
            res.status(400).json({
                success: false,
                error: { code: err?.code || 'FORMULA_VALIDATION_ERROR', message: err?.message || 'Formula evaluation failed' },
            });
        }
    }
    async getDiagnostics(req, res, next) {
        try {
            const user = req.user;
            const privileged = Boolean(user &&
                ['Super Admin', 'CEO', 'HR Manager', 'HR Admin', 'Finance Manager', 'Finance', 'Accountant', 'Admin', 'HR'].includes(user.role));
            if (!privileged) {
                res.status(403).json({
                    success: false,
                    error: { code: 'FORBIDDEN', message: 'Access denied: Only HR, CEO, or Finance/Accounts roles can inspect payroll diagnostics.' },
                });
                return;
            }
            const employeeId = String(req.params.employeeId || '').trim();
            const month = Number(req.query.month) || (new Date().getMonth() + 1);
            const year = Number(req.query.year) || new Date().getFullYear();
            const companyId = this.resolveCompanyId(req);
            const diagnostic = await payrollService.getCalculationDiagnostics(employeeId, month, year, companyId);
            res.json({ success: true, data: diagnostic });
        }
        catch (err) {
            next(err);
        }
    }
    async evaluateEligibility(req, res, next) {
        try {
            const { employee_id, monthly_ctc, basic_salary, gross_salary, with_pf, is_continuation } = req.body;
            const components = await payrollService.getSalaryComponents(this.resolveCompanyId(req));
            const ctx = {
                id: employee_id,
                employeeId: employee_id,
                monthlyCtc: Number(monthly_ctc) || 0,
                basicSalary: Number(basic_salary) || 0,
                grossSalary: Number(gross_salary) || Number(monthly_ctc) || 0,
                withPf: with_pf !== false,
                isContributionPeriodContinuation: Boolean(is_continuation),
            };
            const evaluations = {};
            const eligibleList = [];
            for (const comp of components) {
                const eligible = isComponentEligible(comp, ctx);
                evaluations[comp.code] = {
                    eligible,
                    component: {
                        id: comp.id,
                        name: comp.name,
                        code: comp.code,
                        type: comp.type,
                        eligibilityType: comp.eligibilityType || 'ALL',
                        eligibilityLimit: comp.eligibilityLimit,
                        eligibilityOperator: comp.eligibilityOperator,
                    }
                };
                if (eligible)
                    eligibleList.push(comp);
            }
            res.json({
                success: true,
                data: {
                    employee_id,
                    monthly_ctc: ctx.monthlyCtc,
                    eligible_components: eligibleList,
                    evaluations,
                }
            });
        }
        catch (err) {
            next(err);
        }
    }
    /**
     * Authoritative Preview API matching exact specification:
     * POST /api/v1/payroll/preview
     */
    async previewPayroll(req, res, next) {
        try {
            const validated = payrollPreviewSchema.parse(req.body);
            const user = req.user;
            const privileged = Boolean(user &&
                ['Super Admin', 'CEO', 'HR Manager', 'HR Admin', 'Finance Manager', 'Finance', 'Accountant', 'Admin', 'HR'].includes(user.role));
            if (user && !privileged) {
                const targetEmp = String(validated.employee_id || '').trim().toLowerCase();
                const isSelf = Boolean(targetEmp &&
                    ((user.employeeId && targetEmp === user.employeeId.toLowerCase()) ||
                        (user.id && targetEmp === user.id.toLowerCase())));
                if (!isSelf) {
                    res.status(403).json({
                        success: false,
                        error: {
                            code: 'FORBIDDEN',
                            message: 'Access denied: You are only authorized to preview your own payroll.',
                            details: [],
                        },
                    });
                    return;
                }
            }
            const companyId = this.resolveCompanyId(req);
            const result = await payrollService.previewPayroll({ ...validated, company_id: companyId });
            res.json({
                success: true,
                data: {
                    employee_id: result.employeeId,
                    payroll_month: result.payrollMonth,
                    payroll_year: result.payrollYear,
                    calendar_days: result.calendarDays ?? result.calendarDaysInMonth,
                    eligible_days: result.eligibleDays,
                    working_days: result.workingDays,
                    present_days: result.presentDays,
                    paid_week_off: result.paidWeekOffDays ?? 0,
                    paid_holiday: result.paidHolidayDays ?? 0,
                    paid_leave: result.paidLeaveDays ?? 0,
                    lop_days: result.lopDays,
                    total_paid_days: result.paidDays ?? result.totalPaidDays,
                    gross_salary: result.grossSalary,
                    total_deductions: result.totalDeductions,
                    net_pay: result.netSalary,
                    attendance_summary: {
                        calendarDays: result.calendarDays ?? result.calendarDaysInMonth,
                        eligibleDays: result.eligibleDays,
                        workingDays: result.workingDays,
                        presentDays: result.presentDays,
                        paidWeekOff: result.paidWeekOffDays ?? 0,
                        paidHoliday: result.paidHolidayDays ?? 0,
                        paidLeave: result.paidLeaveDays ?? 0,
                        lopDays: result.lopDays,
                        totalPaidDays: result.paidDays ?? result.totalPaidDays,
                    },
                    salary: {
                        monthly_gross: result.monthlySalary,
                        basic: result.basicSalary,
                        da: result.da,
                        conveyance: result.conveyance,
                        hra: result.hra,
                        fixed_gross: result.fixedGross,
                    },
                    earnings: {
                        attendance_bonus: result.attendanceBonus,
                        overtime: result.overtimeAmount,
                        overtime_hours: result.overtimeHours,
                        overtime_rate: result.overtimeRate,
                        bonus: result.bonus,
                        incentive: result.incentive,
                        commission: result.commission,
                        others: result.otherEarnings,
                        gross: result.grossSalary,
                    },
                    deductions: {
                        pf_base: result.pfBase,
                        pf_rate: result.pfRate,
                        pf: result.pfAmount,
                        esic_base: result.esicBase,
                        esic_rate: result.esicRate,
                        esic: result.esicAmount,
                        professional_tax: result.professionalTax,
                        lop: result.lopAmount,
                        late_attendance_deduction: result.lateAttendanceDeduction ?? 0,
                        late_count: result.lateCount ?? 0,
                        late_policy_details: result.latePolicyDetails ?? 'No deduction',
                        advance_recovery: result.advanceRecovery,
                        loan_recovery: result.loanRecovery,
                        other: result.otherDeductions,
                        total: result.totalDeductions,
                    },
                    net_salary: result.netSalary,
                    amount_in_words: result.amountInWords,
                    settings_version: result.settingsVersion ?? 1,
                    breakdown: {
                        earnings: result.earningsBreakdown,
                        deductions: result.deductionsBreakdown,
                    },
                    ...(privileged ? { calculation_audit: result.calculationAudit } : {}),
                },
            });
        }
        catch (err) {
            next(err);
        }
    }
    async createRun(req, res, next) {
        try {
            const validated = payrollRunCreateSchema.parse(req.body);
            const run = await payrollService.createPayrollRun(validated.payroll_month, validated.payroll_year, this.resolveCompanyId(req));
            res.status(201).json({ success: true, data: run });
        }
        catch (err) {
            next(err);
        }
    }
    async getAllRuns(req, res, next) {
        try {
            const user = req.user;
            const privileged = Boolean(user &&
                ['Super Admin', 'CEO', 'HR Manager', 'HR Admin', 'Finance Manager', 'Finance', 'Accountant', 'Admin', 'HR'].includes(user.role));
            if (!privileged) {
                res.status(403).json({
                    success: false,
                    error: {
                        code: 'FORBIDDEN',
                        message: 'Access denied: Only HR, Finance, Accounts, or Executive roles can view company payroll runs.',
                        details: [],
                    },
                });
                return;
            }
            const runs = await payrollService.getAllRuns(this.resolveCompanyId(req));
            res.json({ success: true, data: runs });
        }
        catch (err) {
            next(err);
        }
    }
    async getRunById(req, res, next) {
        try {
            const user = req.user;
            const privileged = Boolean(user &&
                ['Super Admin', 'CEO', 'HR Manager', 'HR Admin', 'Finance Manager', 'Finance', 'Accountant', 'Admin', 'HR'].includes(user.role));
            if (!privileged) {
                res.status(403).json({
                    success: false,
                    error: {
                        code: 'FORBIDDEN',
                        message: 'Access denied: Only HR, Finance, Accounts, or Executive roles can view payroll run details.',
                        details: [],
                    },
                });
                return;
            }
            const run = await payrollService.getRunById(req.params.id, this.resolveCompanyId(req));
            if (!run) {
                res.status(404).json({
                    success: false,
                    error: { code: 'NOT_FOUND', message: `Payroll run ${req.params.id} not found`, details: [] },
                });
                return;
            }
            res.json({ success: true, data: run });
        }
        catch (err) {
            next(err);
        }
    }
    async processRun(req, res, next) {
        try {
            const processor = req.user?.name || 'Finance Admin';
            const run = await payrollService.processPayrollRun(req.params.id, processor, {
                companyId: this.resolveCompanyId(req),
            });
            res.json({ success: true, data: run });
        }
        catch (err) {
            next(err);
        }
    }
    async recalculateRun(req, res, next) {
        try {
            const processor = req.user?.name || 'HR / Payroll Admin';
            const forceApproved = Boolean(req.body?.forceApproved);
            const run = await payrollService.recalculatePayrollRun(req.params.id, processor, forceApproved, this.resolveCompanyId(req));
            res.json({ success: true, data: run });
        }
        catch (err) {
            next(err);
        }
    }
    async approveRun(req, res, next) {
        try {
            const approver = req.user?.name || 'Authorized Signatory';
            const run = await payrollService.approvePayrollRun(req.params.id, approver, this.resolveCompanyId(req));
            res.json({ success: true, data: run });
        }
        catch (err) {
            next(err);
        }
    }
    async payRun(req, res, next) {
        try {
            const run = await payrollService.payPayrollRun(req.params.id, this.resolveCompanyId(req));
            res.json({ success: true, data: run });
        }
        catch (err) {
            next(err);
        }
    }
    async getRecords(req, res, next) {
        try {
            const user = req.user;
            if (!user) {
                res.status(401).json({
                    success: false,
                    error: { code: 'UNAUTHORIZED', message: 'Authentication required' },
                });
                return;
            }
            const isPrivilegedPayrollRole = ['Super Admin', 'CEO', 'HR Manager', 'HR Admin', 'Finance Manager', 'Finance', 'Accountant', 'Admin', 'HR'].includes(user.role);
            const month = req.query.month ? Number(req.query.month) : undefined;
            const year = req.query.year ? Number(req.query.year) : undefined;
            let requestedEmployeeId = req.query.employeeId;
            if (!isPrivilegedPayrollRole) {
                // IDOR / BOLA Prevention: Non-admin employees can never query other employees' records
                if (requestedEmployeeId && user.employeeId && requestedEmployeeId.toLowerCase() !== user.employeeId.toLowerCase()) {
                    res.status(403).json({
                        success: false,
                        error: {
                            code: 'FORBIDDEN',
                            message: 'Access denied: You are not authorized to view payroll records for other employees.',
                            details: [`Requested employee ID: ${requestedEmployeeId}`],
                        },
                    });
                    return;
                }
                // Strictly force scope to authenticated employee's own identity
                requestedEmployeeId = user.employeeId;
            }
            const records = await payrollService.getRecords({
                month,
                year,
                employeeId: requestedEmployeeId,
                companyId: this.resolveCompanyId(req),
            });
            res.json({ success: true, data: records, total: records.length });
        }
        catch (err) {
            next(err);
        }
    }
    async getPayslip(req, res, next) {
        try {
            const user = req.user;
            if (!user) {
                res.status(401).json({
                    success: false,
                    error: { code: 'UNAUTHORIZED', message: 'Authentication required' },
                });
                return;
            }
            const requestedEmpId = (req.params.employeeId || req.params.id);
            const isPrivilegedPayrollRole = ['Super Admin', 'CEO', 'HR Manager', 'HR Admin', 'Finance Manager', 'Finance', 'Accountant', 'Admin', 'HR'].includes(user.role);
            const isOwnEmployee = Boolean((user.employeeId && requestedEmpId && user.employeeId.toLowerCase() === requestedEmpId.toLowerCase()) ||
                (user.id && requestedEmpId && user.id.toLowerCase() === requestedEmpId.toLowerCase()));
            // IDOR / BOLA Prevention: Non-privileged users must only access their own payslip
            if (!isPrivilegedPayrollRole && !isOwnEmployee) {
                res.status(403).json({
                    success: false,
                    error: {
                        code: 'FORBIDDEN',
                        message: 'Access denied: You are only authorized to view your own payslips.',
                        details: [`Requested employee ID: ${requestedEmpId}`],
                    },
                });
                return;
            }
            const effectiveEmpId = isPrivilegedPayrollRole ? requestedEmpId : (user.employeeId || requestedEmpId);
            const month = req.query.month ? Number(req.query.month) : 8;
            const year = req.query.year ? Number(req.query.year) : 2026;
            const companyId = this.resolveCompanyId(req);
            const payslip = await payrollService.getPayslip(effectiveEmpId, month, year, companyId);
            res.json({ success: true, data: payslip });
        }
        catch (err) {
            next(err);
        }
    }
    async getAdjustments(req, res, next) {
        try {
            const user = req.user;
            if (!user) {
                res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Authentication required' } });
                return;
            }
            const privileged = ['Super Admin', 'CEO', 'HR Manager', 'HR Admin', 'Finance Manager', 'Finance', 'Accountant', 'Admin', 'HR'].includes(user.role);
            const requestedEmp = req.query.employeeId || undefined;
            if (!privileged && requestedEmp && requestedEmp.toLowerCase() !== String(user.employeeId || '').toLowerCase()) {
                res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message: 'You can only view your own payroll adjustments.' } });
                return;
            }
            const adjustments = await payrollService.getPayrollAdjustments({
                companyId: this.resolveCompanyId(req),
                employeeId: privileged ? requestedEmp : user.employeeId,
                month: req.query.month ? Number(req.query.month) : undefined,
                year: req.query.year ? Number(req.query.year) : undefined,
                status: req.query.status || undefined,
            });
            res.json({ success: true, data: adjustments, total: adjustments.length });
        }
        catch (err) {
            next(err);
        }
    }
    async approveAdjustment(req, res, next) {
        try {
            const id = String(req.params.id || '');
            const actor = req.user?.email || req.user?.name || 'CEO';
            const updated = await payrollService.approvePayrollAdjustment(id, actor, this.resolveCompanyId(req));
            res.json({ success: true, data: updated });
        }
        catch (err) {
            if (err?.statusCode) {
                res.status(err.statusCode).json({ success: false, error: { code: err.code || 'ADJUSTMENT_ERROR', message: err.message } });
                return;
            }
            next(err);
        }
    }
    async disburseAdjustment(req, res, next) {
        try {
            const id = String(req.params.id || '');
            const actor = req.user?.email || req.user?.name || 'Accounts';
            const updated = await payrollService.disbursePayrollAdjustment(id, actor, {
                paymentReference: req.body?.paymentReference || req.body?.payment_reference,
                paymentMode: req.body?.paymentMode || req.body?.payment_mode,
            }, this.resolveCompanyId(req));
            res.json({ success: true, data: updated });
        }
        catch (err) {
            if (err?.statusCode) {
                res.status(err.statusCode).json({ success: false, error: { code: err.code || 'ADJUSTMENT_ERROR', message: err.message } });
                return;
            }
            next(err);
        }
    }
}
export const payrollController = new PayrollController();
//# sourceMappingURL=payrollController.js.map