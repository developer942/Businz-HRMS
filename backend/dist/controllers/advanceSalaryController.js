import { AdvanceSalaryError, advanceSalaryService, } from '../services/advanceSalaryService.js';
import { employeeRepository } from '../repositories/employeeRepository.js';
import { normalizeCompanyId } from '../repositories/advanceSalaryRepository.js';
async function resolveActor(req) {
    const u = req.user || {};
    let employeeId = String(u.employeeId || '').trim();
    let department = String(u.department || '').trim();
    let designation = String(u.designation || '').trim();
    let name = String(u.name || '').trim();
    let companyId = String(u.companyId || u.company_id || '').trim();
    if (!employeeId || !department || !designation) {
        try {
            const lookupKey = employeeId || String(u.id || u.email || '').trim();
            if (lookupKey) {
                const emp = await employeeRepository.getEmployeeById(lookupKey).catch(() => null);
                if (emp) {
                    employeeId = employeeId || String(emp.employeeId || emp.employee_id || '').trim();
                    department = department || String(emp.department || '').trim();
                    designation = designation || String(emp.designation || '').trim();
                    name = name || `${emp.firstName || emp.first_name || ''} ${emp.lastName || emp.last_name || ''}`.trim();
                    companyId = companyId || String(emp.companyId || emp.company_id || '').trim();
                }
            }
        }
        catch {
            // Non-fatal fallback to JWT claims
        }
    }
    // Respect explicit company header only when caller is Super Admin / CEO with multi-company access
    const headerCompany = String(req.headers['x-company-id'] || req.query?.companyId || '').trim();
    const roleLower = String(u.role || '').trim().toLowerCase();
    const isSuper = roleLower === 'super admin' || roleLower === 'super_admin' || roleLower === 'ceo';
    const resolvedCompany = normalizeCompanyId((isSuper && headerCompany) ? headerCompany : (companyId || 'company-a'));
    return {
        id: String(u.id || ''),
        employeeId: employeeId || String(u.id || ''),
        name: name || String(u.email || employeeId || 'User'),
        email: String(u.email || ''),
        role: String(u.role || 'Employee'),
        department: department || 'General',
        designation: designation || String(u.role || 'Staff'),
        companyId: resolvedCompany,
        roleExplicitlySet: Boolean(u.roleExplicitlySet),
    };
}
function handleError(res, err) {
    if (err instanceof AdvanceSalaryError) {
        res.status(err.statusCode).json({
            success: false,
            error: { code: err.code, message: err.message },
        });
        return;
    }
    console.error('[AdvanceSalaryController] Unexpected error:', err);
    res.status(500).json({
        success: false,
        error: {
            code: 'ADVANCE_SALARY_ERROR',
            message: err?.message || 'Unable to process advance salary request.',
        },
    });
}
export class AdvanceSalaryController {
    async list(req, res) {
        try {
            const actor = await resolveActor(req);
            const result = await advanceSalaryService.list(actor, {
                companyId: actor.companyId,
                employeeId: typeof req.query.employeeId === 'string' ? req.query.employeeId : undefined,
                status: typeof req.query.status === 'string' ? req.query.status : undefined,
                department: typeof req.query.department === 'string' ? req.query.department : undefined,
                requestType: typeof req.query.requestType === 'string' ? req.query.requestType : undefined,
                search: typeof req.query.search === 'string' ? req.query.search : undefined,
                dateFrom: typeof req.query.dateFrom === 'string' ? req.query.dateFrom : undefined,
                dateTo: typeof req.query.dateTo === 'string' ? req.query.dateTo : undefined,
                page: req.query.page ? Number(req.query.page) : undefined,
                pageSize: req.query.pageSize ? Number(req.query.pageSize) : undefined,
            });
            res.status(200).json({
                success: true,
                data: result,
            });
        }
        catch (err) {
            handleError(res, err);
        }
    }
    async getById(req, res) {
        try {
            const actor = await resolveActor(req);
            const record = await advanceSalaryService.getById(actor, String(req.params.id));
            res.status(200).json({ success: true, data: record });
        }
        catch (err) {
            handleError(res, err);
        }
    }
    async create(req, res) {
        try {
            const actor = await resolveActor(req);
            const body = req.body || {};
            const idempotencyKey = String(req.headers['idempotency-key'] || body.idempotencyKey || '').trim() || undefined;
            const result = await advanceSalaryService.submitRequest(actor, {
                ...body,
                idempotencyKey,
            });
            res.status(result.alreadyExists ? 200 : 201).json({
                success: true,
                alreadyExists: result.alreadyExists,
                data: result.record,
            });
        }
        catch (err) {
            handleError(res, err);
        }
    }
    async review(req, res) {
        try {
            const actor = await resolveActor(req);
            const body = req.body || {};
            const rawAction = String(body.action || body.status || '').trim().toLowerCase();
            const action = rawAction === 'reject' || rawAction === 'rejected' ? 'Reject' : 'Approve';
            const result = await advanceSalaryService.reviewRequest(actor, String(req.params.id), {
                action,
                approvedAmount: body.approvedAmount,
                approvedMonths: body.approvedMonths,
                monthlyDeduction: body.monthlyDeduction,
                deductionStartMonth: body.deductionStartMonth,
                internalHrNotes: body.internalHrNotes,
                employeeVisibleNotes: body.employeeVisibleNotes,
                rejectionReason: body.rejectionReason,
            });
            res.status(200).json({
                success: true,
                alreadyProcessed: result.alreadyProcessed,
                data: result.record,
            });
        }
        catch (err) {
            handleError(res, err);
        }
    }
    async disburse(req, res) {
        try {
            const actor = await resolveActor(req);
            const body = req.body || {};
            const idempotencyKey = String(req.headers['idempotency-key'] || body.idempotencyKey || '').trim() || undefined;
            const result = await advanceSalaryService.disburseRequest(actor, String(req.params.id), {
                disbursedAmount: body.disbursedAmount ?? body.amount,
                disbursedDate: body.disbursedDate,
                paymentMode: body.paymentMode,
                transactionRef: body.transactionRef,
                notes: body.notes,
                paymentProofUrl: body.paymentProofUrl,
                idempotencyKey,
            });
            res.status(200).json({
                success: true,
                alreadyDisbursed: result.alreadyDisbursed,
                data: result.record,
            });
        }
        catch (err) {
            handleError(res, err);
        }
    }
    async addRepayment(req, res) {
        try {
            const actor = await resolveActor(req);
            const body = req.body || {};
            const idempotencyKey = String(req.headers['idempotency-key'] || body.idempotencyKey || '').trim() || undefined;
            const result = await advanceSalaryService.recordManualRepayment(actor, String(req.params.id), {
                amount: body.amount,
                repaymentDate: body.repaymentDate,
                paymentMode: body.paymentMode,
                referenceNumber: body.referenceNumber,
                notes: body.notes,
                idempotencyKey,
            });
            res.status(result.alreadyRecorded ? 200 : 201).json({
                success: true,
                alreadyRecorded: result.alreadyRecorded,
                data: result.record,
            });
        }
        catch (err) {
            handleError(res, err);
        }
    }
}
export const advanceSalaryController = new AdvanceSalaryController();
//# sourceMappingURL=advanceSalaryController.js.map