import { fieldAllowanceRepository } from '../repositories/fieldAllowanceRepository.js';
import { fieldAllowanceInitialExpenseSchema } from '../validators/fieldAllowanceValidators.js';
const managementRoles = new Set([
    'CEO',
    'Super Admin',
    'Admin',
    'HR',
    'HR Manager',
    'HR Admin',
    'Management',
    'ERP Administrator',
]);
const accountsRoles = new Set([
    'finance manager',
    'finance',
    'accountant',
    'accounts',
    'accounts manager',
    'accounts executive',
]);
const makeServiceError = (message, statusCode = 400, code = 'BAD_REQUEST') => {
    const err = new Error(message);
    err.statusCode = statusCode;
    err.code = code;
    return err;
};
const employeeKey = (actor) => actor.employeeId || actor.id;
const isSamePerson = (actor, targetEmployeeId) => {
    const target = (targetEmployeeId || '').trim().toLowerCase();
    if (!target)
        return false;
    const keys = [actor.employeeId, actor.id]
        .filter((v) => Boolean(v && v.trim()))
        .map((v) => v.trim().toLowerCase());
    return keys.includes(target);
};
const looksLikeHrIdentity = (fields) => {
    const role = (fields.role || '').trim().toLowerCase();
    const dept = (fields.department || '').trim().toLowerCase();
    const desig = (fields.designation || '').trim().toLowerCase();
    const name = (fields.name || '').trim().toLowerCase();
    return (role.includes('hr') ||
        role.includes('human') ||
        dept.includes('hr') ||
        dept.includes('human') ||
        desig.includes('hr') ||
        desig.includes('human') ||
        name.includes('(hr)'));
};
const formatActorWithRole = (actor) => {
    const rawName = (actor.name || actor.email || '').trim();
    if (rawName.includes('('))
        return rawName;
    const roleLower = (actor.role || '').trim().toLowerCase();
    const explicit = Boolean(actor.roleExplicitlySet);
    const desigLower = explicit ? '' : (actor.designation || '').trim().toLowerCase();
    const deptLower = explicit ? '' : (actor.department || '').trim().toLowerCase();
    let roleTag = actor.role || 'Approver';
    if (roleLower === 'ceo' ||
        roleLower === 'super admin' ||
        desigLower.includes('ceo') ||
        desigLower.includes('managing director')) {
        roleTag = 'CEO';
    }
    else if (roleLower.includes('hr') || desigLower.includes('hr') || deptLower.includes('hr')) {
        roleTag = 'HR';
    }
    else if (accountsRoles.has(roleLower) || deptLower.includes('account') || deptLower.includes('finance')) {
        roleTag = 'Accounts';
    }
    return `${rawName} (${roleTag})`;
};
export class FieldAllowanceService {
    isManagement(actor) {
        return managementRoles.has(actor.role);
    }
    isCeo(actor) {
        const role = (actor.role || '').trim().toLowerCase();
        const explicit = Boolean(actor.roleExplicitlySet);
        const designation = explicit ? '' : (actor.designation || '').trim().toLowerCase();
        return (role === 'ceo' ||
            role === 'super admin' ||
            (!explicit && (designation.includes('ceo') || designation.includes('managing director'))));
    }
    isHr(actor) {
        if (actor.roleExplicitlySet) {
            const role = (actor.role || '').trim().toLowerCase();
            return role === 'hr' || role === 'hr manager' || role === 'hr admin';
        }
        return looksLikeHrIdentity({
            role: actor.role,
            department: actor.department,
            designation: actor.designation,
        });
    }
    isAccounts(actor) {
        const role = (actor.role || '').trim().toLowerCase();
        if (actor.roleExplicitlySet) {
            return accountsRoles.has(role);
        }
        const department = (actor.department || '').trim().toLowerCase();
        const designation = (actor.designation || '').trim().toLowerCase();
        return (accountsRoles.has(role) ||
            department.includes('accounts') ||
            department.includes('finance') ||
            designation.includes('account') ||
            designation.includes('finance'));
    }
    company(actor) {
        return actor.company_id || actor.companyId || 'company-a';
    }
    async create(actor, payload) {
        if (this.isCeo(actor)) {
            throw makeServiceError('CEO accounts cannot create personal Finance and Claims requests', 403, 'FORBIDDEN');
        }
        const isAdvance = Boolean(payload.advanceRequired);
        const shouldSubmit = payload.submit !== false;
        const rawInitialExpense = payload.initialExpense;
        if (isAdvance && rawInitialExpense != null) {
            throw makeServiceError('Initial expense claim is only allowed when Advance Required is No', 400, 'VALIDATION_ERROR');
        }
        let validatedInitialExpense = null;
        if (!isAdvance && rawInitialExpense != null) {
            const parsed = fieldAllowanceInitialExpenseSchema.safeParse(rawInitialExpense);
            if (!parsed.success) {
                const firstMsg = parsed.error.issues[0]?.message || 'Invalid initial expense claim';
                throw makeServiceError(firstMsg, 400, 'VALIDATION_ERROR');
            }
            const expenseDate = parsed.data.expenseDate || payload.startDate;
            if (expenseDate < payload.startDate || expenseDate > payload.endDate) {
                throw makeServiceError('Initial expense date must fall within the visit start and end dates', 400, 'VALIDATION_ERROR');
            }
            validatedInitialExpense = {
                expense_date: expenseDate,
                category: parsed.data.category,
                amount: parsed.data.amount,
                description: parsed.data.description,
                attachment_path: parsed.data.attachmentPath,
            };
        }
        const hasInitialClaim = Boolean(!isAdvance && validatedInitialExpense);
        const initialStatus = !shouldSubmit
            ? 'DRAFT'
            : isAdvance
                ? 'PENDING_ADVANCE_APPROVAL'
                : hasInitialClaim
                    ? 'CLAIM_SUBMITTED'
                    : 'ACTIVE_VISIT';
        const cleanIdempotencyKey = typeof payload.idempotencyKey === 'string' && payload.idempotencyKey.trim().length >= 4
            ? payload.idempotencyKey.trim().slice(0, 128)
            : null;
        return fieldAllowanceRepository.create({
            company_id: this.company(actor),
            employee_id: employeeKey(actor),
            employee_name: actor.name || actor.email,
            requester_role: actor.role,
            department_id: null,
            department_name: actor.department || '',
            purpose: payload.purpose,
            customer_site_name: payload.customerSiteName || null,
            destination: payload.destination,
            start_date: payload.startDate,
            end_date: payload.endDate,
            travel_mode: payload.travelMode || null,
            description: payload.description || null,
            advance_required: isAdvance,
            requested_amount: isAdvance ? payload.requestedAmount : 0,
            status: initialStatus,
            trip_status: !shouldSubmit
                ? 'DRAFT'
                : isAdvance
                    ? 'DRAFT'
                    : hasInitialClaim
                        ? 'COMPLETED'
                        : 'ACTIVE',
            advance_approval_status: isAdvance ? 'PENDING' : 'NOT_REQUIRED',
            advance_distribution_status: isAdvance ? 'PENDING' : 'NOT_REQUIRED',
            expense_claim_status: hasInitialClaim && shouldSubmit ? 'SUBMITTED' : 'NOT_SUBMITTED',
            settlement_status: hasInitialClaim && shouldSubmit ? 'PENDING_VERIFICATION' : 'NOT_STARTED',
            idempotency_key: cleanIdempotencyKey,
            initial_expense: validatedInitialExpense,
            actor_id: actor.id,
            actor_name: formatActorWithRole(actor),
            actor_role: actor.role,
        });
    }
    async update(actor, id, payload) {
        if (this.isCeo(actor)) {
            throw makeServiceError('CEO accounts cannot modify personal Finance and Claims requests', 403, 'FORBIDDEN');
        }
        const existing = await fieldAllowanceRepository.getById(this.company(actor), id);
        if (!existing)
            return null;
        if (!isSamePerson(actor, existing.employee_id)) {
            throw makeServiceError('Access denied: you cannot edit another employee\'s claim', 403, 'FORBIDDEN');
        }
        const isAdvance = Boolean(payload.advanceRequired);
        return fieldAllowanceRepository.updateDraft(this.company(actor), id, existing.employee_id, {
            purpose: payload.purpose,
            customer_site_name: payload.customerSiteName || null,
            destination: payload.destination,
            start_date: payload.startDate,
            end_date: payload.endDate,
            travel_mode: payload.travelMode || null,
            description: payload.description || null,
            advance_required: isAdvance,
            requested_amount: isAdvance ? payload.requestedAmount : 0,
        }, Boolean(payload.submit), { id: actor.id, name: formatActorWithRole(actor), role: actor.role });
    }
    async cancel(actor, id, reason) {
        const existing = await fieldAllowanceRepository.getById(this.company(actor), id);
        if (!existing)
            return null;
        if (!isSamePerson(actor, existing.employee_id)) {
            throw makeServiceError('Access denied: you cannot cancel another employee\'s claim', 403, 'FORBIDDEN');
        }
        return fieldAllowanceRepository.cancel({
            companyId: this.company(actor),
            requestId: id,
            employeeId: existing.employee_id,
            reason,
            actorId: actor.id,
            actorName: formatActorWithRole(actor),
            actorRole: actor.role,
        });
    }
    async list(actor, filters) {
        const { scope, ...repositoryFilters } = filters;
        return fieldAllowanceRepository.list(this.company(actor), {
            ...repositoryFilters,
            employeeId: scope === 'mine' || (!this.isManagement(actor) && !this.isAccounts(actor))
                ? employeeKey(actor)
                : undefined,
        });
    }
    async detail(actor, id) {
        const detail = await fieldAllowanceRepository.getDetail(this.company(actor), id);
        if (!detail)
            return null;
        if (!this.isManagement(actor) && !this.isAccounts(actor) && !isSamePerson(actor, detail.employee_id)) {
            throw makeServiceError('Access denied: you do not have permission to view this claim', 403, 'FORBIDDEN');
        }
        return detail;
    }
    async decide(actor, requestId, payload) {
        if (!this.isManagement(actor)) {
            throw makeServiceError('Only HR or CEO can review Finance and Claims requests', 403, 'FORBIDDEN');
        }
        if (this.isAccounts(actor) && !this.isManagement(actor)) {
            throw makeServiceError('Accounts personnel cannot approve or reject claims', 403, 'FORBIDDEN');
        }
        const request = await fieldAllowanceRepository.getById(this.company(actor), requestId);
        if (!request) {
            throw makeServiceError('Finance and Claims request was not found', 404, 'NOT_FOUND');
        }
        // Strict self-approval prohibition
        if (isSamePerson(actor, request.employee_id)) {
            throw makeServiceError('You cannot review your own Finance and Claims request', 403, 'SELF_APPROVAL_FORBIDDEN');
        }
        // Strict HR-to-CEO routing: check stored requester_role, department_name, AND live employees directory
        let isTargetHr = looksLikeHrIdentity({
            role: request.requester_role,
            department: request.department_name,
            name: request.employee_name,
        });
        if (!isTargetHr && typeof fieldAllowanceRepository.lookupEmployeeRole === 'function') {
            const empMeta = await fieldAllowanceRepository.lookupEmployeeRole(this.company(actor), request.employee_id);
            if (empMeta) {
                isTargetHr = looksLikeHrIdentity(empMeta);
            }
        }
        if (isTargetHr && !this.isCeo(actor)) {
            throw makeServiceError('HR staff claims and advance requests must be approved by the CEO only', 403, 'CEO_ONLY_APPROVAL');
        }
        return fieldAllowanceRepository.decide({
            companyId: this.company(actor),
            requestId,
            approvedBy: actor.id,
            approverName: formatActorWithRole(actor),
            approverRole: actor.role,
            decision: payload.decision,
            approvedAmount: payload.approvedAmount,
            remarks: payload.remarks,
            itemDecisions: payload.itemDecisions,
        });
    }
    async distribute(actor, requestId, payload) {
        if (!this.isAccounts(actor) && !this.isManagement(actor)) {
            throw makeServiceError('Only Accounts or authorized Management can disburse funds', 403, 'FORBIDDEN');
        }
        if (payload.distributedAmount <= 0) {
            throw makeServiceError('Disbursed amount must be greater than zero', 400, 'VALIDATION_ERROR');
        }
        const result = await fieldAllowanceRepository.distribute({
            companyId: this.company(actor),
            requestId,
            distributedBy: actor.id,
            distributorName: formatActorWithRole(actor),
            distributorRole: actor.role,
            distributedAmount: payload.distributedAmount,
            distributionDate: payload.distributionDate,
            paymentMethod: payload.paymentMethod,
            referenceNumber: payload.referenceNumber,
            paymentProofPath: payload.paymentProofPath,
            remarks: payload.remarks,
            idempotencyKey: payload.idempotencyKey,
            transactionType: payload.transactionType,
        });
        if (!result)
            return null;
        // Support both raw distribution mock returns and new { distribution, duplicate } return
        return 'distribution' in result ? result : { distribution: result, duplicate: false };
    }
    async addDailyReport(actor, requestId, payload) {
        const request = await fieldAllowanceRepository.getById(this.company(actor), requestId);
        if (!request) {
            throw makeServiceError('Field trip was not found', 404, 'NOT_FOUND');
        }
        if (!isSamePerson(actor, request.employee_id)) {
            throw makeServiceError('Access denied: you cannot add expenses to another employee\'s claim', 403, 'FORBIDDEN');
        }
        const attachmentPath = String(payload.attachmentPath || '').trim();
        if (!attachmentPath || attachmentPath.length < 5) {
            throw makeServiceError('Proof / receipt attachment is mandatory for every daily expense', 400, 'PROOF_REQUIRED');
        }
        const canReport = request.advance_required
            ? (request.allocated_amount > 0 && ['AMOUNT_DISTRIBUTED', 'IN_PROGRESS', 'CORRECTION_REQUESTED'].includes(request.status))
            : ['ACTIVE_VISIT', 'IN_PROGRESS', 'CLAIM_SUBMITTED', 'CORRECTION_REQUESTED'].includes(request.status);
        if (!canReport) {
            throw makeServiceError(request.advance_required
                ? 'Daily expenses can only be added after confirmed advance distribution by Accounts'
                : `Daily expenses cannot be recorded while trip status is ${request.status}`, 400, 'INVALID_STATE');
        }
        if (payload.expenseDate < request.start_date || payload.expenseDate > request.end_date) {
            throw makeServiceError('Expense date must fall within the trip dates', 400, 'VALIDATION_ERROR');
        }
        return fieldAllowanceRepository.addDailyReport({
            company_id: this.company(actor),
            request_id: requestId,
            employee_id: request.employee_id,
            expense_date: payload.expenseDate,
            category: payload.category,
            amount: payload.amount,
            description: payload.description,
            attachment_path: attachmentPath,
            actor_name: formatActorWithRole(actor),
        });
    }
    async updateDailyReport(actor, requestId, reportId, payload) {
        const request = await fieldAllowanceRepository.getById(this.company(actor), requestId);
        if (!request)
            throw makeServiceError('Field trip was not found', 404, 'NOT_FOUND');
        if (!isSamePerson(actor, request.employee_id)) {
            throw makeServiceError('Access denied: you cannot edit another employee\'s daily expense', 403, 'FORBIDDEN');
        }
        const attachmentPath = String(payload.attachmentPath || '').trim();
        if (!attachmentPath || attachmentPath.length < 5) {
            throw makeServiceError('Proof / receipt attachment is mandatory for every daily expense', 400, 'PROOF_REQUIRED');
        }
        return fieldAllowanceRepository.updateDailyReport({
            companyId: this.company(actor),
            requestId,
            reportId,
            employeeId: request.employee_id,
            expenseDate: payload.expenseDate,
            category: payload.category,
            amount: payload.amount,
            description: payload.description,
            attachmentPath,
            actorName: formatActorWithRole(actor),
        });
    }
    async deleteDailyReport(actor, requestId, reportId) {
        const request = await fieldAllowanceRepository.getById(this.company(actor), requestId);
        if (!request)
            throw makeServiceError('Field trip was not found', 404, 'NOT_FOUND');
        if (!isSamePerson(actor, request.employee_id)) {
            throw makeServiceError('Access denied: you cannot delete another employee\'s daily expense', 403, 'FORBIDDEN');
        }
        return fieldAllowanceRepository.deleteDailyReport({
            companyId: this.company(actor),
            requestId,
            reportId,
            employeeId: request.employee_id,
            actorName: formatActorWithRole(actor),
        });
    }
    async complete(actor, requestId) {
        const request = await fieldAllowanceRepository.getById(this.company(actor), requestId);
        if (!request) {
            throw makeServiceError('Field trip was not found', 404, 'NOT_FOUND');
        }
        if (!isSamePerson(actor, request.employee_id)) {
            throw makeServiceError('Access denied: you cannot complete another employee\'s field visit', 403, 'FORBIDDEN');
        }
        if (request.advance_required) {
            if (request.allocated_amount <= 0 || !['AMOUNT_DISTRIBUTED', 'IN_PROGRESS', 'CORRECTION_REQUESTED'].includes(request.status)) {
                throw makeServiceError('This field visit cannot be completed before the approved advance is distributed', 400, 'INVALID_STATE');
            }
        }
        else {
            if (!['ACTIVE_VISIT', 'IN_PROGRESS', 'CORRECTION_REQUESTED'].includes(request.status)) {
                throw makeServiceError(`This field visit cannot be completed while in status ${request.status}`, 400, 'INVALID_STATE');
            }
            if (Number(request.total_spent || 0) <= 0) {
                throw makeServiceError('No daily expenses recorded. Add daily expenses with receipt proof before submitting a claim, or use "Complete Without Claim" for a zero-expense visit.', 400, 'ZERO_EXPENSES_CANNOT_CLAIM');
            }
        }
        return fieldAllowanceRepository.complete(this.company(actor), requestId, request.employee_id, { id: actor.id, name: formatActorWithRole(actor), role: actor.role });
    }
    async completeWithoutClaim(actor, requestId, payload) {
        const request = await fieldAllowanceRepository.getById(this.company(actor), requestId);
        if (!request) {
            throw makeServiceError('Field trip was not found', 404, 'NOT_FOUND');
        }
        if (!isSamePerson(actor, request.employee_id)) {
            throw makeServiceError('Access denied: you cannot complete another employee\'s field visit', 403, 'FORBIDDEN');
        }
        return fieldAllowanceRepository.completeWithoutClaim({
            companyId: this.company(actor),
            requestId,
            employeeId: request.employee_id,
            reason: payload.reason,
            actorId: actor.id,
            actorName: formatActorWithRole(actor),
            actorRole: actor.role,
        });
    }
    async submitBalance(actor, requestId, payload) {
        const request = await fieldAllowanceRepository.getById(this.company(actor), requestId);
        if (!request)
            throw makeServiceError('Field trip was not found', 404, 'NOT_FOUND');
        if (!this.isManagement(actor) && !this.isAccounts(actor) && !isSamePerson(actor, request.employee_id)) {
            throw makeServiceError('Access denied: you are not authorized to submit balance return for this field trip', 403, 'FORBIDDEN');
        }
        if (!['PENDING_RETURN', 'COMPLETED'].includes(request.status)) {
            throw makeServiceError('Balance return can only be initiated after settlement verification confirms a positive unspent balance', 400, 'INVALID_STATE');
        }
        return fieldAllowanceRepository.submitBalanceToAccounts({
            companyId: this.company(actor),
            requestId,
            actorId: actor.id,
            actorName: formatActorWithRole(actor),
            actorRole: actor.role,
            amount: payload.amount,
            paymentMethod: payload.paymentMethod,
            referenceNumber: payload.referenceNumber,
            paymentProofPath: payload.paymentProofPath,
            remarks: payload.remarks,
        });
    }
    async confirmBalance(actor, requestId, payload) {
        if (!this.isAccounts(actor) && !this.isManagement(actor)) {
            throw makeServiceError('Only Accounts, HR, or CEO can confirm balance return receipt', 403, 'FORBIDDEN');
        }
        return fieldAllowanceRepository.confirmBalanceReceived({
            companyId: this.company(actor),
            requestId,
            receivedBy: actor.id,
            receivedByName: formatActorWithRole(actor),
            receivedByRole: actor.role,
            amountReceived: payload.amountReceived,
            receiptDate: payload.receiptDate,
            paymentMethod: payload.paymentMethod,
            referenceNumber: payload.referenceNumber,
            paymentProofPath: payload.paymentProofPath,
            remarks: payload.remarks,
            idempotencyKey: payload.idempotencyKey,
        });
    }
    async history(actor, filters) {
        if (!this.isAccounts(actor) && !this.isManagement(actor)) {
            throw makeServiceError('Only Accounts, HR, or CEO can view completed transaction history', 403, 'FORBIDDEN');
        }
        return fieldAllowanceRepository.distributionHistory(this.company(actor), filters.search, filters.startDate, filters.endDate, filters.transactionType);
    }
    async summary(actor) {
        if (!this.isManagement(actor) && !this.isAccounts(actor)) {
            throw makeServiceError('Only Accounts, HR, or CEO can view the Finance and Claims summary', 403, 'FORBIDDEN');
        }
        return fieldAllowanceRepository.summary(this.company(actor));
    }
}
export const fieldAllowanceService = new FieldAllowanceService();
//# sourceMappingURL=fieldAllowanceService.js.map