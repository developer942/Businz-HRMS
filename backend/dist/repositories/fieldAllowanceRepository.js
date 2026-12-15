import { randomUUID } from 'node:crypto';
import { query, withTransaction } from '../config/database.js';
import { computeTripFinancials, deriveWorkflowDimensions, resolvePostVerificationTransition, roundMoney, } from '../services/fieldAllowanceCalculations.js';
const dateValue = (value) => {
    if (value instanceof Date)
        return value.toISOString().slice(0, 10);
    return String(value || '').slice(0, 10);
};
const dateTimeValue = (value) => value instanceof Date ? value.toISOString() : String(value || new Date().toISOString());
const makeRepoError = (message, statusCode = 400, code = 'BAD_REQUEST') => {
    const err = new Error(message);
    err.statusCode = statusCode;
    err.code = code;
    return err;
};
let schemaReady = false;
async function ensureFinanceClaimsSchema() {
    if (schemaReady)
        return;
    try {
        await query(`
      ALTER TABLE public.field_allowance_requests
        ADD COLUMN IF NOT EXISTS returned_amount NUMERIC(14,2) NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS balance_return_status TEXT NOT NULL DEFAULT 'NONE',
        ADD COLUMN IF NOT EXISTS balance_returned_at TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS balance_return_mode TEXT,
        ADD COLUMN IF NOT EXISTS balance_return_reference TEXT,
        ADD COLUMN IF NOT EXISTS balance_return_proof_path TEXT,
        ADD COLUMN IF NOT EXISTS balance_return_remarks TEXT,
        ADD COLUMN IF NOT EXISTS balance_received_by TEXT,
        ADD COLUMN IF NOT EXISTS balance_received_by_name TEXT,
        ADD COLUMN IF NOT EXISTS balance_received_at TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS requester_role TEXT,
        ADD COLUMN IF NOT EXISTS trip_status TEXT NOT NULL DEFAULT 'ACTIVE',
        ADD COLUMN IF NOT EXISTS advance_approval_status TEXT NOT NULL DEFAULT 'NOT_REQUIRED',
        ADD COLUMN IF NOT EXISTS advance_distribution_status TEXT NOT NULL DEFAULT 'NOT_REQUIRED',
        ADD COLUMN IF NOT EXISTS expense_claim_status TEXT NOT NULL DEFAULT 'NOT_SUBMITTED',
        ADD COLUMN IF NOT EXISTS settlement_status TEXT NOT NULL DEFAULT 'NOT_STARTED',
        ADD COLUMN IF NOT EXISTS approved_expense_amount NUMERIC(14,2) NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS closed_without_claim_at TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS closed_without_claim_reason TEXT,
        ADD COLUMN IF NOT EXISTS settled_at TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS cancellation_reason TEXT,
        ADD COLUMN IF NOT EXISTS idempotency_key TEXT;

      CREATE UNIQUE INDEX IF NOT EXISTS uq_field_allowance_requests_idempotency
        ON public.field_allowance_requests(company_id, employee_id, idempotency_key)
        WHERE idempotency_key IS NOT NULL;

      ALTER TABLE public.field_allowance_requests
        DROP CONSTRAINT IF EXISTS field_allowance_requests_status_check;

      ALTER TABLE public.field_allowance_requests
        ADD CONSTRAINT field_allowance_requests_status_check CHECK (status IN (
          'DRAFT','PENDING_APPROVAL','PENDING_ADVANCE_APPROVAL','APPROVED',
          'PENDING_DISTRIBUTION','AMOUNT_DISTRIBUTED','ACTIVE_VISIT','IN_PROGRESS',
          'CLAIM_SUBMITTED','PENDING_SETTLEMENT_VERIFICATION','PENDING_REIMBURSEMENT',
          'PENDING_RETURN','COMPLETED','COMPLETED_NO_CLAIM','SETTLED',
          'CORRECTION_REQUESTED','REJECTED','CANCELLED'
        ));

      ALTER TABLE public.field_allowance_daily_reports
        ADD COLUMN IF NOT EXISTS approval_status TEXT NOT NULL DEFAULT 'PENDING',
        ADD COLUMN IF NOT EXISTS approved_amount NUMERIC(14,2),
        ADD COLUMN IF NOT EXISTS reviewer_remarks TEXT,
        ADD COLUMN IF NOT EXISTS reviewed_by TEXT,
        ADD COLUMN IF NOT EXISTS reviewed_by_name TEXT,
        ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ;

      ALTER TABLE public.field_allowance_daily_reports
        DROP CONSTRAINT IF EXISTS field_allowance_daily_reports_category_check;

      ALTER TABLE public.field_allowance_daily_reports
        ADD CONSTRAINT field_allowance_daily_reports_category_check CHECK (category IN (
          'TRAVEL','BUS','TRAIN','TAXI','TAXI_AUTO','FUEL','FOOD','ROOM','PARKING','TOLL','OTHER'
        ));

      ALTER TABLE public.field_allowance_distributions
        ADD COLUMN IF NOT EXISTS transaction_type TEXT NOT NULL DEFAULT 'ADVANCE_DISTRIBUTION',
        ADD COLUMN IF NOT EXISTS idempotency_key TEXT,
        ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'CONFIRMED';

      CREATE UNIQUE INDEX IF NOT EXISTS uq_field_allowance_distributions_idempotency
        ON public.field_allowance_distributions(request_id, idempotency_key)
        WHERE idempotency_key IS NOT NULL;

      ALTER TABLE public.field_allowance_approvals
        ADD COLUMN IF NOT EXISTS approval_stage TEXT NOT NULL DEFAULT 'ADVANCE';

      CREATE TABLE IF NOT EXISTS public.field_allowance_audit_logs (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        request_id UUID NOT NULL REFERENCES public.field_allowance_requests(id) ON DELETE CASCADE,
        company_id TEXT NOT NULL DEFAULT 'company-a',
        actor_id TEXT NOT NULL,
        actor_name TEXT NOT NULL,
        actor_role TEXT NOT NULL DEFAULT '',
        action TEXT NOT NULL,
        previous_status TEXT,
        next_status TEXT,
        metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
        // Safely reconcile legacy No-Advance visits erroneously marked SETTLED/COMPLETED with 0 expenses and 0 payments
        await query(`
      UPDATE public.field_allowance_requests r
      SET
        status = 'ACTIVE_VISIT',
        trip_status = 'ACTIVE',
        advance_approval_status = 'NOT_REQUIRED',
        advance_distribution_status = 'NOT_REQUIRED',
        expense_claim_status = 'NOT_SUBMITTED',
        settlement_status = 'NOT_STARTED',
        settled_at = NULL,
        updated_at = NOW()
      WHERE r.advance_required = FALSE
        AND r.status IN ('SETTLED', 'COMPLETED', 'APPROVED')
        AND r.closed_without_claim_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM public.field_allowance_daily_reports e WHERE e.request_id = r.id)
        AND NOT EXISTS (SELECT 1 FROM public.field_allowance_distributions d WHERE d.request_id = r.id);
    `);
        schemaReady = true;
    }
    catch {
        // Ignore in isolated unit tests without live DB
    }
}
const mapDailyReport = (r, fallbackRequestId, fallbackEmployeeId) => ({
    id: r.id,
    request_id: r.request_id || fallbackRequestId || '',
    employee_id: r.employee_id || fallbackEmployeeId || '',
    expense_date: dateValue(r.expense_date),
    category: r.category,
    amount: Number(r.amount || 0),
    description: r.description || '',
    attachment_path: r.attachment_path || null,
    approval_status: (r.approval_status || 'PENDING'),
    approved_amount: r.approved_amount !== null && r.approved_amount !== undefined ? Number(r.approved_amount) : null,
    reviewer_remarks: r.reviewer_remarks || null,
    reviewed_by: r.reviewed_by || null,
    reviewed_by_name: r.reviewed_by_name || null,
    reviewed_at: r.reviewed_at ? dateTimeValue(r.reviewed_at) : null,
    created_at: dateTimeValue(r.created_at),
    updated_at: dateTimeValue(r.updated_at),
});
const mapDistribution = (r) => ({
    id: r.id,
    request_id: r.request_id,
    distributed_by: r.distributed_by,
    distributor_name: r.distributor_name,
    transaction_type: (r.transaction_type || 'ADVANCE_DISTRIBUTION'),
    distributed_amount: Number(r.distributed_amount || 0),
    distribution_date: dateValue(r.distribution_date),
    payment_method: r.payment_method,
    reference_number: r.reference_number || null,
    payment_proof_path: r.payment_proof_path || null,
    idempotency_key: r.idempotency_key || null,
    status: (r.status || 'CONFIRMED'),
    remarks: r.remarks || null,
    created_at: dateTimeValue(r.created_at),
    ...(r.trip_code ? { trip_code: r.trip_code } : {}),
    ...(r.employee_name ? { employee_name: r.employee_name } : {}),
    ...(r.employee_id ? { employee_id: r.employee_id } : {}),
    ...(r.request_status ? { request_status: r.request_status } : {}),
});
const mapRequest = (row) => {
    const advanceRequired = Boolean(row.advance_required);
    const confirmedAdvanceDisbursed = Number(row.allocated_amount || 0);
    const totalSpent = Number(row.total_spent || 0);
    const confirmedReimbursed = Number(row.reimbursed_amount || 0);
    const ledgerReturned = Number(row.confirmed_returned_amount || 0);
    const legacyReturned = Number(row.returned_amount || 0);
    const returnStatus = row.balance_return_status || (legacyReturned > 0 ? 'SUBMITTED_TO_ACCOUNTS' : 'NONE');
    const confirmedReturned = ledgerReturned > 0
        ? ledgerReturned
        : (returnStatus === 'RECEIVED_BY_ACCOUNTS' ? legacyReturned : 0);
    const dims = deriveWorkflowDimensions({
        advance_required: advanceRequired,
        status: row.status,
        approved_amount: Number(row.approved_amount || 0),
        allocated_amount: confirmedAdvanceDisbursed,
        total_spent: totalSpent,
        trip_status: row.trip_status,
        advance_approval_status: row.advance_approval_status,
        advance_distribution_status: row.advance_distribution_status,
        expense_claim_status: row.expense_claim_status,
        settlement_status: row.settlement_status,
        balance_return_status: returnStatus,
    });
    const approvedExpenseRaw = Number(row.approved_expense_amount || 0);
    const approvedExpenseAmount = approvedExpenseRaw > 0
        ? approvedExpenseRaw
        : (dims.expense_claim_status === 'APPROVED' ? totalSpent : 0);
    const financials = computeTripFinancials({
        advanceRequired,
        approvedAdvanceAmount: Number(row.approved_amount || 0),
        confirmedAdvanceDisbursed,
        totalSpent,
        approvedExpenseAmount,
        confirmedReimbursed,
        confirmedReturned,
        expenseClaimStatus: dims.expense_claim_status,
    });
    const rawReports = Array.isArray(row.daily_reports) ? row.daily_reports : [];
    const dailyReports = rawReports.map((r) => mapDailyReport(r, row.id, row.employee_id));
    return {
        id: row.id,
        company_id: row.company_id,
        trip_code: row.trip_code,
        employee_id: row.employee_id,
        employee_name: row.employee_name,
        requester_role: row.requester_role || null,
        department_id: row.department_id,
        department_name: row.department_name || '',
        purpose: row.purpose,
        customer_site_name: row.customer_site_name,
        destination: row.destination,
        start_date: dateValue(row.start_date),
        end_date: dateValue(row.end_date),
        travel_mode: row.travel_mode,
        description: row.description,
        advance_required: advanceRequired,
        requested_amount: Number(row.requested_amount || 0),
        approved_amount: Number(row.approved_amount || 0),
        approved_expense_amount: financials.approved_expense_amount,
        allocated_amount: financials.allocated_amount,
        total_spent: financials.total_spent,
        reimbursed_amount: financials.reimbursed_amount,
        returned_amount: legacyReturned,
        confirmed_returned_amount: financials.confirmed_returned_amount,
        balance: financials.balance,
        approved_settlement_balance: financials.approved_settlement_balance,
        reimbursement_due: financials.reimbursement_due,
        outstanding_reimbursement: financials.outstanding_reimbursement,
        return_due: financials.return_due,
        outstanding_return: financials.outstanding_return,
        advance_remaining_to_distribute: financials.advance_remaining_to_distribute,
        trip_status: dims.trip_status,
        advance_approval_status: dims.advance_approval_status,
        advance_distribution_status: dims.advance_distribution_status,
        expense_claim_status: dims.expense_claim_status,
        settlement_status: dims.settlement_status,
        balance_return_status: returnStatus,
        balance_returned_at: row.balance_returned_at ? dateTimeValue(row.balance_returned_at) : null,
        balance_return_mode: row.balance_return_mode || null,
        balance_return_reference: row.balance_return_reference || null,
        balance_return_proof_path: row.balance_return_proof_path || null,
        balance_return_remarks: row.balance_return_remarks || null,
        balance_received_by: row.balance_received_by || null,
        balance_received_by_name: row.balance_received_by_name || null,
        balance_received_at: row.balance_received_at ? dateTimeValue(row.balance_received_at) : null,
        completed_at: row.completed_at ? dateTimeValue(row.completed_at) : null,
        closed_without_claim_at: row.closed_without_claim_at ? dateTimeValue(row.closed_without_claim_at) : null,
        closed_without_claim_reason: row.closed_without_claim_reason || null,
        settled_at: row.settled_at ? dateTimeValue(row.settled_at) : null,
        cancelled_at: row.cancelled_at ? dateTimeValue(row.cancelled_at) : null,
        cancellation_reason: row.cancellation_reason || null,
        decision_remarks: row.decision_remarks || null,
        decided_by_name: row.decided_by_name || null,
        decided_at: row.decided_at ? dateTimeValue(row.decided_at) : null,
        daily_reports: dailyReports,
        status: row.status,
        created_at: dateTimeValue(row.created_at),
        updated_at: dateTimeValue(row.updated_at),
    };
};
const requestSelect = `
  SELECT r.*,
    COALESCE((
      SELECT SUM(d.distributed_amount)
      FROM public.field_allowance_distributions d
      WHERE d.request_id = r.id
        AND COALESCE(d.transaction_type, 'ADVANCE_DISTRIBUTION') = 'ADVANCE_DISTRIBUTION'
        AND COALESCE(d.status, 'CONFIRMED') = 'CONFIRMED'
    ), 0) AS allocated_amount,
    COALESCE((
      SELECT SUM(d.distributed_amount)
      FROM public.field_allowance_distributions d
      WHERE d.request_id = r.id
        AND d.transaction_type = 'REIMBURSEMENT_PAYMENT'
        AND COALESCE(d.status, 'CONFIRMED') = 'CONFIRMED'
    ), 0) AS reimbursed_amount,
    COALESCE((
      SELECT SUM(d.distributed_amount)
      FROM public.field_allowance_distributions d
      WHERE d.request_id = r.id
        AND d.transaction_type = 'BALANCE_RETURN_RECEIPT'
        AND COALESCE(d.status, 'CONFIRMED') = 'CONFIRMED'
    ), 0) AS confirmed_returned_amount,
    COALESCE((
      SELECT SUM(e.amount)
      FROM public.field_allowance_daily_reports e
      WHERE e.request_id = r.id
    ), 0) AS total_spent,
    (SELECT a.remarks FROM public.field_allowance_approvals a WHERE a.request_id = r.id ORDER BY a.decided_at DESC LIMIT 1) AS decision_remarks,
    (SELECT a.approver_name FROM public.field_allowance_approvals a WHERE a.request_id = r.id ORDER BY a.decided_at DESC LIMIT 1) AS decided_by_name,
    (SELECT a.decided_at FROM public.field_allowance_approvals a WHERE a.request_id = r.id ORDER BY a.decided_at DESC LIMIT 1) AS decided_at,
    COALESCE(
      (SELECT json_agg(json_build_object(
        'id', e.id,
        'request_id', e.request_id,
        'employee_id', e.employee_id,
        'expense_date', e.expense_date,
        'category', e.category,
        'amount', e.amount,
        'description', e.description,
        'attachment_path', e.attachment_path,
        'approval_status', COALESCE(e.approval_status, 'PENDING'),
        'approved_amount', e.approved_amount,
        'reviewer_remarks', e.reviewer_remarks,
        'reviewed_by', e.reviewed_by,
        'reviewed_by_name', e.reviewed_by_name,
        'reviewed_at', e.reviewed_at,
        'created_at', e.created_at,
        'updated_at', e.updated_at
      ) ORDER BY e.expense_date DESC, e.created_at DESC)
      FROM public.field_allowance_daily_reports e WHERE e.request_id = r.id),
      '[]'::json
    ) AS daily_reports
  FROM public.field_allowance_requests r`;
async function writeAuditLog(client, input) {
    try {
        await client.query(`INSERT INTO public.field_allowance_audit_logs
       (request_id, company_id, actor_id, actor_name, actor_role, action, previous_status, next_status, metadata)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)`, [
            input.requestId,
            input.companyId,
            input.actorId,
            input.actorName,
            input.actorRole,
            input.action,
            input.previousStatus || null,
            input.nextStatus || null,
            JSON.stringify(input.metadata || {}),
        ]);
    }
    catch {
        // Never abort primary workflow if audit table unavailable in isolated tests
    }
}
export class FieldAllowanceRepository {
    async lookupEmployeeRole(companyId, employeeId) {
        try {
            const result = await query(`SELECT COALESCE(r.name, e.profile_data->>'role') AS role,
                COALESCE(d.name, e.profile_data->>'department') AS department,
                e.designation
         FROM public.employees e
         LEFT JOIN public.roles r ON r.id = e.role_id
         LEFT JOIN public.departments d ON d.id = e.department_id
         WHERE (e.employee_id = $1 OR e.id::text = $1)
           AND e.company_id = $2
         LIMIT 1`, [employeeId, companyId]);
            if (!result.rows[0])
                return null;
            return {
                role: result.rows[0].role || undefined,
                department: result.rows[0].department || undefined,
                designation: result.rows[0].designation || undefined,
            };
        }
        catch {
            return null;
        }
    }
    async create(input) {
        await ensureFinanceClaimsSchema();
        const id = randomUUID();
        const tripCode = `FA-${new Date().getFullYear()}-${id.slice(0, 8).toUpperCase()}`;
        let resolvedId = id;
        try {
            resolvedId = await withTransaction(async (client) => {
                // Idempotency protection: duplicate submit or retry returns the existing visit + expense
                if (input.idempotency_key) {
                    const existing = await client.query(`SELECT id FROM public.field_allowance_requests
             WHERE company_id = $1 AND employee_id = $2 AND idempotency_key = $3
             LIMIT 1`, [input.company_id, input.employee_id, input.idempotency_key]);
                    if (existing.rows[0]?.id) {
                        return existing.rows[0].id;
                    }
                }
                const completedAt = input.status === 'CLAIM_SUBMITTED' ? new Date().toISOString() : null;
                await client.query(`INSERT INTO public.field_allowance_requests (
            id, company_id, trip_code, employee_id, employee_name, requester_role, department_id, department_name,
            purpose, customer_site_name, destination, start_date, end_date, travel_mode, description,
            advance_required, requested_amount, status,
            trip_status, advance_approval_status, advance_distribution_status, expense_claim_status, settlement_status,
            idempotency_key, completed_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25)`, [
                    id,
                    input.company_id,
                    tripCode,
                    input.employee_id,
                    input.employee_name,
                    input.requester_role || null,
                    input.department_id || null,
                    input.department_name,
                    input.purpose,
                    input.customer_site_name || null,
                    input.destination,
                    input.start_date,
                    input.end_date,
                    input.travel_mode || null,
                    input.description || null,
                    input.advance_required,
                    input.requested_amount,
                    input.status,
                    input.trip_status,
                    input.advance_approval_status,
                    input.advance_distribution_status,
                    input.expense_claim_status,
                    input.settlement_status,
                    input.idempotency_key || null,
                    completedAt,
                ]);
                let initialExpenseId = null;
                if (!input.advance_required && input.initial_expense) {
                    const expenseRes = await client.query(`INSERT INTO public.field_allowance_daily_reports
             (request_id, employee_id, expense_date, category, amount, description, attachment_path, approval_status, company_id)
             VALUES ($1,$2,$3,$4,$5,$6,$7,'PENDING',$8) RETURNING id`, [
                        id,
                        input.employee_id,
                        input.initial_expense.expense_date,
                        input.initial_expense.category,
                        roundMoney(input.initial_expense.amount),
                        input.initial_expense.description,
                        input.initial_expense.attachment_path,
                        input.company_id,
                    ]);
                    initialExpenseId = expenseRes.rows[0]?.id || null;
                }
                await writeAuditLog(client, {
                    requestId: id,
                    companyId: input.company_id,
                    actorId: input.actor_id || input.employee_id,
                    actorName: input.actor_name || input.employee_name,
                    actorRole: input.actor_role || input.requester_role || 'Employee',
                    action: input.advance_required
                        ? 'CREATE_ADVANCE_VISIT'
                        : input.initial_expense
                            ? 'CREATE_NO_ADVANCE_WITH_INITIAL_CLAIM'
                            : 'CREATE_NO_ADVANCE_VISIT',
                    previousStatus: null,
                    nextStatus: input.status,
                    metadata: {
                        advanceRequired: input.advance_required,
                        requestedAmount: input.requested_amount,
                        ...(input.initial_expense
                            ? {
                                initialExpenseId,
                                initialExpenseCategory: input.initial_expense.category,
                                initialExpenseAmount: roundMoney(input.initial_expense.amount),
                                initialExpenseDate: input.initial_expense.expense_date,
                            }
                            : {}),
                    },
                });
                return id;
            });
        }
        catch (err) {
            // Handle concurrent duplicate submit race hitting the unique idempotency index
            if (input.idempotency_key && err?.code === '23505') {
                const existing = await query(`SELECT id FROM public.field_allowance_requests
           WHERE company_id = $1 AND employee_id = $2 AND idempotency_key = $3
           LIMIT 1`, [input.company_id, input.employee_id, input.idempotency_key]);
                if (existing.rows[0]?.id) {
                    resolvedId = existing.rows[0].id;
                }
                else {
                    throw err;
                }
            }
            else {
                throw err;
            }
        }
        return (await this.getById(input.company_id, resolvedId));
    }
    async updateDraft(companyId, id, employeeId, input, submit, actor) {
        await ensureFinanceClaimsSchema();
        return withTransaction(async (client) => {
            const existingRes = await client.query(`${requestSelect} WHERE r.company_id=$1 AND r.id=$2 FOR UPDATE OF r`, [companyId, id]);
            if (!existingRes.rows[0])
                return null;
            const current = mapRequest(existingRes.rows[0]);
            if (current.employee_id !== employeeId) {
                throw makeRepoError('Access denied: you can only edit your own Finance and Claims request', 403, 'FORBIDDEN');
            }
            if (!['DRAFT', 'CORRECTION_REQUESTED'].includes(current.status)) {
                throw makeRepoError(`Request cannot be edited while in status ${current.status}`, 409, 'INVALID_STATE');
            }
            const isAdvance = Boolean(input.advance_required);
            const alreadyHasAdvance = current.allocated_amount > 0;
            const hasExpenses = current.total_spent > 0 || (current.daily_reports?.length || 0) > 0;
            let nextStatus;
            let tripStatus = current.trip_status;
            let advApprovalStatus = current.advance_approval_status;
            let advDistStatus = current.advance_distribution_status;
            let claimStatus = current.expense_claim_status;
            let settlementStatus = current.settlement_status;
            if (alreadyHasAdvance) {
                // Correction was on final expense report after advance distribution
                nextStatus = submit ? 'PENDING_SETTLEMENT_VERIFICATION' : 'IN_PROGRESS';
                tripStatus = submit ? 'COMPLETED' : 'ACTIVE';
                claimStatus = submit ? 'SUBMITTED' : 'CORRECTION_REQUESTED';
                settlementStatus = submit ? 'PENDING_VERIFICATION' : 'NOT_STARTED';
            }
            else if (!isAdvance) {
                if (submit && hasExpenses && current.status === 'CORRECTION_REQUESTED') {
                    nextStatus = 'CLAIM_SUBMITTED';
                    tripStatus = 'COMPLETED';
                    claimStatus = 'SUBMITTED';
                    settlementStatus = 'PENDING_VERIFICATION';
                }
                else {
                    nextStatus = submit ? 'ACTIVE_VISIT' : 'DRAFT';
                    tripStatus = submit ? 'ACTIVE' : 'DRAFT';
                    advApprovalStatus = 'NOT_REQUIRED';
                    advDistStatus = 'NOT_REQUIRED';
                    claimStatus = 'NOT_SUBMITTED';
                    settlementStatus = 'NOT_STARTED';
                }
            }
            else {
                nextStatus = submit ? 'PENDING_ADVANCE_APPROVAL' : 'DRAFT';
                tripStatus = 'DRAFT';
                advApprovalStatus = 'PENDING';
                advDistStatus = 'PENDING';
                claimStatus = 'NOT_SUBMITTED';
                settlementStatus = 'NOT_STARTED';
            }
            await client.query(`UPDATE public.field_allowance_requests SET
          purpose=$4, customer_site_name=$5, destination=$6, start_date=$7, end_date=$8,
          travel_mode=$9, description=$10, advance_required=$11, requested_amount=$12,
          status=$13, trip_status=$14, advance_approval_status=$15, advance_distribution_status=$16,
          expense_claim_status=$17, settlement_status=$18, updated_at=NOW()
         WHERE company_id=$1 AND id=$2 AND employee_id=$3`, [
                companyId,
                id,
                employeeId,
                input.purpose ?? current.purpose,
                input.customer_site_name ?? current.customer_site_name,
                input.destination ?? current.destination,
                input.start_date ?? current.start_date,
                input.end_date ?? current.end_date,
                input.travel_mode ?? current.travel_mode,
                input.description ?? current.description,
                alreadyHasAdvance ? current.advance_required : isAdvance,
                alreadyHasAdvance ? current.requested_amount : (isAdvance ? Number(input.requested_amount || 0) : 0),
                nextStatus,
                tripStatus,
                advApprovalStatus,
                advDistStatus,
                claimStatus,
                settlementStatus,
            ]);
            await writeAuditLog(client, {
                requestId: id,
                companyId,
                actorId: actor?.id || employeeId,
                actorName: actor?.name || current.employee_name,
                actorRole: actor?.role || 'Employee',
                action: submit ? 'UPDATE_AND_RESUBMIT' : 'UPDATE_DRAFT',
                previousStatus: current.status,
                nextStatus,
            });
            const refreshed = await client.query(`${requestSelect} WHERE r.company_id=$1 AND r.id=$2 LIMIT 1`, [companyId, id]);
            return refreshed.rows[0] ? mapRequest(refreshed.rows[0]) : null;
        });
    }
    async cancel(input) {
        await ensureFinanceClaimsSchema();
        return withTransaction(async (client) => {
            const existingRes = await client.query(`${requestSelect} WHERE r.company_id=$1 AND r.id=$2 FOR UPDATE OF r`, [input.companyId, input.requestId]);
            if (!existingRes.rows[0])
                return null;
            const current = mapRequest(existingRes.rows[0]);
            if (current.employee_id !== input.employeeId) {
                throw makeRepoError('Access denied: you can only cancel your own Finance and Claims visit', 403, 'FORBIDDEN');
            }
            if (current.allocated_amount > 0 || current.reimbursed_amount > 0) {
                throw makeRepoError('Cannot cancel a visit after funds have been disbursed', 409, 'INVALID_STATE');
            }
            if (['SETTLED', 'COMPLETED_NO_CLAIM', 'CANCELLED', 'REJECTED'].includes(current.status)) {
                throw makeRepoError(`Cannot cancel a visit already in status ${current.status}`, 409, 'INVALID_STATE');
            }
            await client.query(`UPDATE public.field_allowance_requests SET
          status = 'CANCELLED',
          trip_status = 'CANCELLED',
          settlement_status = 'NOT_APPLICABLE',
          cancelled_at = NOW(),
          cancellation_reason = $3,
          updated_at = NOW()
         WHERE company_id=$1 AND id=$2`, [input.companyId, input.requestId, input.reason]);
            await writeAuditLog(client, {
                requestId: input.requestId,
                companyId: input.companyId,
                actorId: input.actorId,
                actorName: input.actorName,
                actorRole: input.actorRole,
                action: 'CANCEL_VISIT',
                previousStatus: current.status,
                nextStatus: 'CANCELLED',
                metadata: { reason: input.reason },
            });
            const refreshed = await client.query(`${requestSelect} WHERE r.company_id=$1 AND r.id=$2 LIMIT 1`, [input.companyId, input.requestId]);
            return refreshed.rows[0] ? mapRequest(refreshed.rows[0]) : null;
        });
    }
    async list(companyId, filters = {}) {
        await ensureFinanceClaimsSchema();
        const values = [companyId];
        const clauses = ['r.company_id = $1'];
        if (filters.employeeId) {
            values.push(filters.employeeId);
            clauses.push(`r.employee_id = $${values.length}`);
        }
        if (filters.status) {
            values.push(filters.status);
            clauses.push(`r.status = $${values.length}`);
        }
        if (filters.department) {
            values.push(filters.department);
            clauses.push(`r.department_name = $${values.length}`);
        }
        if (filters.search) {
            values.push(`%${filters.search}%`);
            clauses.push(`(r.employee_name ILIKE $${values.length} OR r.employee_id ILIKE $${values.length} OR r.trip_code ILIKE $${values.length} OR r.purpose ILIKE $${values.length} OR r.destination ILIKE $${values.length})`);
        }
        const result = await query(`${requestSelect} WHERE ${clauses.join(' AND ')} ORDER BY r.created_at DESC`, values);
        return result.rows.map(mapRequest);
    }
    async getById(companyId, id) {
        await ensureFinanceClaimsSchema();
        const result = await query(`${requestSelect} WHERE r.company_id=$1 AND r.id=$2 LIMIT 1`, [companyId, id]);
        return result.rows[0] ? mapRequest(result.rows[0]) : null;
    }
    async getDetail(companyId, id) {
        const request = await this.getById(companyId, id);
        if (!request)
            return null;
        const [approvals, distributions, reports, auditLogs] = await Promise.all([
            query('SELECT * FROM public.field_allowance_approvals WHERE request_id=$1 ORDER BY decided_at DESC', [id]),
            query('SELECT * FROM public.field_allowance_distributions WHERE request_id=$1 ORDER BY distribution_date DESC, created_at DESC', [id]),
            query('SELECT * FROM public.field_allowance_daily_reports WHERE request_id=$1 ORDER BY expense_date DESC, created_at DESC', [id]),
            query('SELECT * FROM public.field_allowance_audit_logs WHERE request_id=$1 ORDER BY created_at DESC LIMIT 100', [id]).catch(() => ({ rows: [] })),
        ]);
        return {
            ...request,
            approvals: approvals.rows.map((r) => ({
                id: r.id,
                request_id: r.request_id,
                approved_by: r.approved_by,
                approver_name: r.approver_name,
                approval_stage: (r.approval_stage || 'ADVANCE'),
                decision: r.decision,
                approved_amount: Number(r.approved_amount || 0),
                remarks: r.remarks || null,
                decided_at: dateTimeValue(r.decided_at),
            })),
            distributions: distributions.rows.map(mapDistribution),
            daily_reports: reports.rows.map((r) => mapDailyReport(r, id, request.employee_id)),
            audit_logs: (auditLogs.rows || []).map((a) => ({
                id: a.id,
                request_id: a.request_id,
                company_id: a.company_id,
                actor_id: a.actor_id,
                actor_name: a.actor_name,
                actor_role: a.actor_role || '',
                action: a.action,
                previous_status: a.previous_status || null,
                next_status: a.next_status || null,
                metadata: (a.metadata && typeof a.metadata === 'object') ? a.metadata : {},
                created_at: dateTimeValue(a.created_at),
            })),
        };
    }
    async decide(input) {
        await ensureFinanceClaimsSchema();
        return withTransaction(async (client) => {
            const lockedRes = await client.query(`${requestSelect} WHERE r.company_id=$1 AND r.id=$2 FOR UPDATE OF r`, [input.companyId, input.requestId]);
            if (!lockedRes.rows[0])
                return null;
            const current = mapRequest(lockedRes.rows[0]);
            const isAdvanceStage = ['PENDING_APPROVAL', 'PENDING_ADVANCE_APPROVAL'].includes(current.status);
            const isClaimStage = current.status === 'CLAIM_SUBMITTED';
            const isSettlementStage = current.status === 'PENDING_SETTLEMENT_VERIFICATION';
            if (!isAdvanceStage && !isClaimStage && !isSettlementStage) {
                throw makeRepoError(`Request ${current.trip_code} is in status ${current.status} and is not awaiting approval`, 409, 'INVALID_STATE');
            }
            if (isAdvanceStage && !current.advance_required) {
                throw makeRepoError('No-advance field visits do not require initial advance approval. They start Active immediately.', 400, 'INVALID_STATE');
            }
            let nextStatus = current.status;
            let approvalStage = isAdvanceStage
                ? 'ADVANCE'
                : isClaimStage
                    ? 'EXPENSE_CLAIM'
                    : 'SETTLEMENT_VERIFICATION';
            let approvedAdvanceAmount = current.approved_amount;
            let approvedExpenseAmount = current.approved_expense_amount;
            let decisionLogAmount = 0;
            let tripStatus = current.trip_status;
            let advApprovalStatus = current.advance_approval_status;
            let advDistStatus = current.advance_distribution_status;
            let claimStatus = current.expense_claim_status;
            let settlementStatus = current.settlement_status;
            let markSettledAt = false;
            if (isAdvanceStage) {
                if (input.decision === 'REJECTED') {
                    nextStatus = 'REJECTED';
                    advApprovalStatus = 'REJECTED';
                    settlementStatus = 'NOT_APPLICABLE';
                    approvedAdvanceAmount = 0;
                    decisionLogAmount = 0;
                }
                else if (input.decision === 'CORRECTION_REQUESTED') {
                    nextStatus = 'CORRECTION_REQUESTED';
                    advApprovalStatus = 'CORRECTION_REQUESTED';
                    decisionLogAmount = 0;
                }
                else {
                    const requestedCap = roundMoney(current.requested_amount);
                    const approvedAdv = roundMoney(input.approvedAmount !== undefined ? Number(input.approvedAmount) : requestedCap);
                    if (approvedAdv <= 0) {
                        throw makeRepoError('Approved advance amount must be greater than ₹0', 400, 'VALIDATION_ERROR');
                    }
                    if (approvedAdv > requestedCap) {
                        throw makeRepoError(`Approved advance (₹${approvedAdv}) cannot exceed requested amount (₹${requestedCap})`, 400, 'VALIDATION_ERROR');
                    }
                    // Approved advance moves to PENDING_DISTRIBUTION; Allocated Amount stays ₹0 until Accounts pays!
                    nextStatus = 'PENDING_DISTRIBUTION';
                    advApprovalStatus = 'APPROVED';
                    advDistStatus = 'PENDING';
                    approvedAdvanceAmount = approvedAdv;
                    decisionLogAmount = approvedAdv;
                }
            }
            else {
                // Expense Claim Verification (Workflow A) OR Final Settlement Verification (Workflow B)
                const reports = current.daily_reports || [];
                if (input.decision === 'APPROVED') {
                    // Apply item-level decisions when provided; otherwise approve all recorded expenses
                    const decisionMap = new Map((input.itemDecisions || []).map((item) => [item.reportId, item]));
                    let computedApprovedExpenseTotal = 0;
                    if (reports.length > 0) {
                        for (const report of reports) {
                            const itemDecision = decisionMap.get(report.id);
                            if (itemDecision) {
                                const itemStatus = itemDecision.decision;
                                const itemApprovedAmt = itemStatus === 'APPROVED'
                                    ? roundMoney(Math.min(report.amount, itemDecision.approvedAmount !== undefined
                                        ? Number(itemDecision.approvedAmount)
                                        : report.amount))
                                    : 0;
                                await client.query(`UPDATE public.field_allowance_daily_reports
                   SET approval_status = $2, approved_amount = $3, reviewer_remarks = $4,
                       reviewed_by = $5, reviewed_by_name = $6, reviewed_at = NOW(), updated_at = NOW()
                   WHERE id = $1 AND request_id = $7`, [
                                    report.id,
                                    itemStatus,
                                    itemApprovedAmt,
                                    itemDecision.remarks || null,
                                    input.approvedBy,
                                    input.approverName,
                                    input.requestId,
                                ]);
                                computedApprovedExpenseTotal = roundMoney(computedApprovedExpenseTotal + itemApprovedAmt);
                            }
                            else {
                                await client.query(`UPDATE public.field_allowance_daily_reports
                   SET approval_status = 'APPROVED', approved_amount = amount,
                       reviewed_by = $2, reviewed_by_name = $3, reviewed_at = NOW(), updated_at = NOW()
                   WHERE id = $1 AND request_id = $4`, [report.id, input.approvedBy, input.approverName, input.requestId]);
                                computedApprovedExpenseTotal = roundMoney(computedApprovedExpenseTotal + report.amount);
                            }
                        }
                    }
                    if (input.itemDecisions && input.itemDecisions.length > 0) {
                        approvedExpenseAmount = computedApprovedExpenseTotal;
                    }
                    else if (input.approvedAmount !== undefined) {
                        const explicitApproved = roundMoney(Number(input.approvedAmount));
                        if (explicitApproved < 0 || explicitApproved > roundMoney(current.total_spent)) {
                            throw makeRepoError(`Approved expense total (₹${explicitApproved}) must be between ₹0 and total spent (₹${current.total_spent})`, 400, 'VALIDATION_ERROR');
                        }
                        approvedExpenseAmount = explicitApproved;
                    }
                    else {
                        approvedExpenseAmount = roundMoney(current.total_spent);
                    }
                    const transition = resolvePostVerificationTransition({
                        allocatedAmount: current.allocated_amount,
                        approvedExpenseTotal: approvedExpenseAmount,
                        confirmedReimbursed: current.reimbursed_amount,
                        confirmedReturned: current.confirmed_returned_amount,
                    });
                    nextStatus = transition.status;
                    claimStatus = 'APPROVED';
                    settlementStatus = transition.settlementStatus;
                    tripStatus = 'COMPLETED';
                    decisionLogAmount = approvedExpenseAmount;
                    markSettledAt = nextStatus === 'SETTLED';
                }
                else if (input.decision === 'CORRECTION_REQUESTED') {
                    if (input.itemDecisions && input.itemDecisions.length > 0) {
                        for (const itemDecision of input.itemDecisions) {
                            await client.query(`UPDATE public.field_allowance_daily_reports
                 SET approval_status = $2, reviewer_remarks = $3,
                     reviewed_by = $4, reviewed_by_name = $5, reviewed_at = NOW(), updated_at = NOW()
                 WHERE id = $1 AND request_id = $6`, [
                                itemDecision.reportId,
                                itemDecision.decision,
                                itemDecision.remarks || null,
                                input.approvedBy,
                                input.approverName,
                                input.requestId,
                            ]);
                        }
                    }
                    nextStatus = 'CORRECTION_REQUESTED';
                    tripStatus = 'ACTIVE';
                    claimStatus = 'CORRECTION_REQUESTED';
                    settlementStatus = 'NOT_STARTED';
                    decisionLogAmount = 0;
                }
                else {
                    // REJECTED
                    if (reports.length > 0) {
                        await client.query(`UPDATE public.field_allowance_daily_reports
               SET approval_status = 'REJECTED', approved_amount = 0,
                   reviewer_remarks = COALESCE(reviewer_remarks, $2),
                   reviewed_by = $3, reviewed_by_name = $4, reviewed_at = NOW(), updated_at = NOW()
               WHERE request_id = $1`, [input.requestId, input.remarks || 'Claim rejected', input.approvedBy, input.approverName]);
                    }
                    approvedExpenseAmount = 0;
                    claimStatus = 'REJECTED';
                    // If an advance was already distributed, rejecting expenses means full advance must be returned!
                    if (current.allocated_amount > 0) {
                        nextStatus = 'PENDING_RETURN';
                        settlementStatus = 'PENDING_RETURN';
                        tripStatus = 'COMPLETED';
                    }
                    else {
                        nextStatus = 'REJECTED';
                        settlementStatus = 'NOT_APPLICABLE';
                        tripStatus = 'COMPLETED';
                    }
                    decisionLogAmount = 0;
                }
            }
            await client.query(`UPDATE public.field_allowance_requests
         SET status = $3,
             approved_amount = $4,
             approved_expense_amount = $5,
             trip_status = $6,
             advance_approval_status = $7,
             advance_distribution_status = $8,
             expense_claim_status = $9,
             settlement_status = $10,
             settled_at = CASE WHEN $11::boolean THEN NOW() ELSE settled_at END,
             updated_at = NOW()
         WHERE company_id = $1 AND id = $2`, [
                input.companyId,
                input.requestId,
                nextStatus,
                approvedAdvanceAmount,
                approvedExpenseAmount,
                tripStatus,
                advApprovalStatus,
                advDistStatus,
                claimStatus,
                settlementStatus,
                markSettledAt,
            ]);
            await client.query(`INSERT INTO public.field_allowance_approvals
         (request_id, approved_by, approver_name, approval_stage, decision, approved_amount, remarks, company_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [
                input.requestId,
                input.approvedBy,
                input.approverName,
                approvalStage,
                input.decision,
                decisionLogAmount,
                input.remarks || null,
                input.companyId,
            ]);
            await writeAuditLog(client, {
                requestId: input.requestId,
                companyId: input.companyId,
                actorId: input.approvedBy,
                actorName: input.approverName,
                actorRole: input.approverRole,
                action: `${approvalStage}_${input.decision}`,
                previousStatus: current.status,
                nextStatus,
                metadata: {
                    approvedAdvanceAmount,
                    approvedExpenseAmount,
                    remarks: input.remarks || null,
                    itemDecisionCount: input.itemDecisions?.length || 0,
                },
            });
            const refreshed = await client.query(`${requestSelect} WHERE r.company_id=$1 AND r.id=$2 LIMIT 1`, [input.companyId, input.requestId]);
            return refreshed.rows[0] ? mapRequest(refreshed.rows[0]) : null;
        });
    }
    async distribute(input) {
        await ensureFinanceClaimsSchema();
        return withTransaction(async (client) => {
            const lockedRes = await client.query(`${requestSelect} WHERE r.company_id=$1 AND r.id=$2 FOR UPDATE OF r`, [input.companyId, input.requestId]);
            if (!lockedRes.rows[0])
                return null;
            const current = mapRequest(lockedRes.rows[0]);
            // Idempotency guard: if this exact payment confirmation key was already processed, return existing row!
            if (input.idempotencyKey) {
                const dup = await client.query(`SELECT * FROM public.field_allowance_distributions
           WHERE request_id = $1 AND idempotency_key = $2 LIMIT 1`, [input.requestId, input.idempotencyKey]);
                if (dup.rows[0]) {
                    return { distribution: mapDistribution(dup.rows[0]), duplicate: true };
                }
            }
            const amount = roundMoney(input.distributedAmount);
            if (amount <= 0) {
                throw makeRepoError('Payment amount must be greater than ₹0', 400, 'VALIDATION_ERROR');
            }
            // Determine transaction type cleanly from explicit intent or current workflow state
            const isReimbursement = input.transactionType === 'REIMBURSEMENT_PAYMENT' ||
                current.status === 'PENDING_REIMBURSEMENT';
            const txType = isReimbursement
                ? 'REIMBURSEMENT_PAYMENT'
                : 'ADVANCE_DISTRIBUTION';
            if (txType === 'ADVANCE_DISTRIBUTION') {
                if (!current.advance_required) {
                    throw makeRepoError('Cannot distribute an advance for a No-Advance field visit', 400, 'INVALID_STATE');
                }
                const canDisburseAdvance = ['PENDING_DISTRIBUTION', 'APPROVED'].includes(current.status) ||
                    (current.status === 'AMOUNT_DISTRIBUTED' && current.advance_remaining_to_distribute > 0);
                if (!canDisburseAdvance) {
                    throw makeRepoError(`Cannot distribute advance while visit is in status ${current.status}`, 409, 'INVALID_STATE');
                }
                if (current.advance_remaining_to_distribute <= 0) {
                    throw makeRepoError('Approved advance has already been fully distributed', 409, 'DUPLICATE_PAYMENT');
                }
                if (amount > current.advance_remaining_to_distribute) {
                    throw makeRepoError(`Disbursed amount (₹${amount}) exceeds remaining approved advance (₹${current.advance_remaining_to_distribute})`, 400, 'OVERPAYMENT_BLOCKED');
                }
                const created = await client.query(`INSERT INTO public.field_allowance_distributions
           (request_id, distributed_by, distributor_name, transaction_type, distributed_amount, distribution_date,
            payment_method, reference_number, payment_proof_path, idempotency_key, status, remarks, company_id)
           VALUES ($1,$2,$3,'ADVANCE_DISTRIBUTION',$4,$5,$6,$7,$8,$9,'CONFIRMED',$10,$11) RETURNING *`, [
                    input.requestId,
                    input.distributedBy,
                    input.distributorName,
                    amount,
                    input.distributionDate,
                    input.paymentMethod,
                    input.referenceNumber || null,
                    input.paymentProofPath || null,
                    input.idempotencyKey || null,
                    input.remarks || null,
                    input.companyId,
                ]);
                const newAllocated = roundMoney(current.allocated_amount + amount);
                const fullyDistributed = newAllocated >= roundMoney(current.approved_amount);
                const nextDistStatus = fullyDistributed ? 'DISTRIBUTED' : 'PARTIALLY_DISTRIBUTED';
                await client.query(`UPDATE public.field_allowance_requests
           SET status = 'AMOUNT_DISTRIBUTED',
               trip_status = 'ACTIVE',
               advance_distribution_status = $2,
               updated_at = NOW()
           WHERE id = $1`, [input.requestId, nextDistStatus]);
                await writeAuditLog(client, {
                    requestId: input.requestId,
                    companyId: input.companyId,
                    actorId: input.distributedBy,
                    actorName: input.distributorName,
                    actorRole: input.distributorRole,
                    action: 'ADVANCE_DISTRIBUTED',
                    previousStatus: current.status,
                    nextStatus: 'AMOUNT_DISTRIBUTED',
                    metadata: {
                        amount,
                        newAllocated,
                        paymentMethod: input.paymentMethod,
                        referenceNumber: input.referenceNumber || null,
                    },
                });
                return { distribution: mapDistribution(created.rows[0]), duplicate: false };
            }
            else {
                // REIMBURSEMENT_PAYMENT — does NOT modify Allocated Amount!
                if (current.status !== 'PENDING_REIMBURSEMENT') {
                    throw makeRepoError(`Cannot pay reimbursement while visit is in status ${current.status}`, 409, 'INVALID_STATE');
                }
                if (current.outstanding_reimbursement <= 0) {
                    throw makeRepoError('Reimbursement obligation has already been fully paid', 409, 'DUPLICATE_PAYMENT');
                }
                if (amount > current.outstanding_reimbursement) {
                    throw makeRepoError(`Reimbursement payment (₹${amount}) exceeds outstanding reimbursement due (₹${current.outstanding_reimbursement})`, 400, 'OVERPAYMENT_BLOCKED');
                }
                const created = await client.query(`INSERT INTO public.field_allowance_distributions
           (request_id, distributed_by, distributor_name, transaction_type, distributed_amount, distribution_date,
            payment_method, reference_number, payment_proof_path, idempotency_key, status, remarks, company_id)
           VALUES ($1,$2,$3,'REIMBURSEMENT_PAYMENT',$4,$5,$6,$7,$8,$9,'CONFIRMED',$10,$11) RETURNING *`, [
                    input.requestId,
                    input.distributedBy,
                    input.distributorName,
                    amount,
                    input.distributionDate,
                    input.paymentMethod,
                    input.referenceNumber || null,
                    input.paymentProofPath || null,
                    input.idempotencyKey || null,
                    input.remarks || null,
                    input.companyId,
                ]);
                const remainingAfter = roundMoney(Math.max(0, current.outstanding_reimbursement - amount));
                const nextStatus = remainingAfter <= 0 ? 'SETTLED' : 'PENDING_REIMBURSEMENT';
                const nextSettlementStatus = remainingAfter <= 0 ? 'SETTLED' : 'PARTIALLY_SETTLED';
                await client.query(`UPDATE public.field_allowance_requests
           SET status = $2,
               settlement_status = $3,
               settled_at = CASE WHEN $4::boolean THEN NOW() ELSE settled_at END,
               updated_at = NOW()
           WHERE id = $1`, [input.requestId, nextStatus, nextSettlementStatus, remainingAfter <= 0]);
                await writeAuditLog(client, {
                    requestId: input.requestId,
                    companyId: input.companyId,
                    actorId: input.distributedBy,
                    actorName: input.distributorName,
                    actorRole: input.distributorRole,
                    action: remainingAfter <= 0 ? 'REIMBURSEMENT_SETTLED' : 'REIMBURSEMENT_PARTIAL_PAYMENT',
                    previousStatus: current.status,
                    nextStatus,
                    metadata: {
                        amount,
                        remainingAfter,
                        paymentMethod: input.paymentMethod,
                        referenceNumber: input.referenceNumber || null,
                    },
                });
                return { distribution: mapDistribution(created.rows[0]), duplicate: false };
            }
        });
    }
    async addDailyReport(input) {
        await ensureFinanceClaimsSchema();
        return withTransaction(async (client) => {
            const result = await client.query(`INSERT INTO public.field_allowance_daily_reports
         (request_id, employee_id, expense_date, category, amount, description, attachment_path, approval_status, company_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'PENDING',$8) RETURNING *`, [
                input.request_id,
                input.employee_id,
                input.expense_date,
                input.category,
                roundMoney(input.amount),
                input.description,
                input.attachment_path,
                input.company_id,
            ]);
            await client.query(`UPDATE public.field_allowance_requests
         SET status = CASE WHEN status IN ('AMOUNT_DISTRIBUTED','ACTIVE_VISIT','APPROVED') THEN 'IN_PROGRESS' ELSE status END,
             trip_status = CASE WHEN status = 'CLAIM_SUBMITTED' THEN trip_status ELSE 'ACTIVE' END,
             updated_at = NOW()
         WHERE id = $1 AND company_id = $2`, [input.request_id, input.company_id]);
            await writeAuditLog(client, {
                requestId: input.request_id,
                companyId: input.company_id,
                actorId: input.employee_id,
                actorName: input.actor_name || input.employee_id,
                actorRole: 'Employee',
                action: 'ADD_DAILY_EXPENSE',
                metadata: {
                    reportId: result.rows[0].id,
                    category: input.category,
                    amount: roundMoney(input.amount),
                    expenseDate: input.expense_date,
                },
            });
            return mapDailyReport(result.rows[0]);
        });
    }
    async updateDailyReport(input) {
        await ensureFinanceClaimsSchema();
        return withTransaction(async (client) => {
            const reqRes = await client.query(`${requestSelect} WHERE r.company_id=$1 AND r.id=$2 FOR UPDATE OF r`, [input.companyId, input.requestId]);
            if (!reqRes.rows[0])
                return null;
            const current = mapRequest(reqRes.rows[0]);
            if (current.employee_id !== input.employeeId) {
                throw makeRepoError('Access denied: you cannot edit another employee\'s daily expense', 403, 'FORBIDDEN');
            }
            const editableStatuses = current.advance_required
                ? ['AMOUNT_DISTRIBUTED', 'IN_PROGRESS', 'CORRECTION_REQUESTED']
                : ['ACTIVE_VISIT', 'IN_PROGRESS', 'CORRECTION_REQUESTED'];
            if (!editableStatuses.includes(current.status)) {
                throw makeRepoError('Expenses are locked after submission for approval and cannot be edited', 409, 'EXPENSE_LOCKED');
            }
            if (input.expenseDate < current.start_date || input.expenseDate > current.end_date) {
                throw makeRepoError('Expense date must fall within the trip dates', 400, 'VALIDATION_ERROR');
            }
            const updated = await client.query(`UPDATE public.field_allowance_daily_reports
         SET expense_date = $3, category = $4, amount = $5, description = $6, attachment_path = $7,
             approval_status = 'PENDING', reviewer_remarks = NULL, updated_at = NOW()
         WHERE id = $1 AND request_id = $2
         RETURNING *`, [
                input.reportId,
                input.requestId,
                input.expenseDate,
                input.category,
                roundMoney(input.amount),
                input.description,
                input.attachmentPath,
            ]);
            if (!updated.rows[0])
                return null;
            await writeAuditLog(client, {
                requestId: input.requestId,
                companyId: input.companyId,
                actorId: input.employeeId,
                actorName: input.actorName,
                actorRole: 'Employee',
                action: 'UPDATE_DAILY_EXPENSE',
                metadata: { reportId: input.reportId, amount: roundMoney(input.amount), category: input.category },
            });
            return mapDailyReport(updated.rows[0]);
        });
    }
    async deleteDailyReport(input) {
        await ensureFinanceClaimsSchema();
        return withTransaction(async (client) => {
            const reqRes = await client.query(`${requestSelect} WHERE r.company_id=$1 AND r.id=$2 FOR UPDATE OF r`, [input.companyId, input.requestId]);
            if (!reqRes.rows[0])
                return false;
            const current = mapRequest(reqRes.rows[0]);
            if (current.employee_id !== input.employeeId) {
                throw makeRepoError('Access denied: you cannot delete another employee\'s daily expense', 403, 'FORBIDDEN');
            }
            const editableStatuses = current.advance_required
                ? ['AMOUNT_DISTRIBUTED', 'IN_PROGRESS', 'CORRECTION_REQUESTED']
                : ['ACTIVE_VISIT', 'IN_PROGRESS', 'CORRECTION_REQUESTED'];
            if (!editableStatuses.includes(current.status)) {
                throw makeRepoError('Expenses are locked after submission for approval and cannot be deleted', 409, 'EXPENSE_LOCKED');
            }
            const deleted = await client.query(`DELETE FROM public.field_allowance_daily_reports WHERE id = $1 AND request_id = $2 RETURNING id, amount, category`, [input.reportId, input.requestId]);
            if (!deleted.rowCount)
                return false;
            await writeAuditLog(client, {
                requestId: input.requestId,
                companyId: input.companyId,
                actorId: input.employeeId,
                actorName: input.actorName,
                actorRole: 'Employee',
                action: 'DELETE_DAILY_EXPENSE',
                metadata: {
                    reportId: input.reportId,
                    deletedAmount: Number(deleted.rows[0].amount || 0),
                    deletedCategory: deleted.rows[0].category,
                },
            });
            return true;
        });
    }
    async complete(companyId, id, employeeId, actor) {
        await ensureFinanceClaimsSchema();
        return withTransaction(async (client) => {
            const lockedRes = await client.query(`${requestSelect} WHERE r.company_id=$1 AND r.id=$2 FOR UPDATE OF r`, [companyId, id]);
            if (!lockedRes.rows[0])
                return null;
            const current = mapRequest(lockedRes.rows[0]);
            if (current.employee_id !== employeeId) {
                throw makeRepoError('Access denied: you can only complete your own field visit', 403, 'FORBIDDEN');
            }
            if (!current.advance_required) {
                // Workflow A: NEVER auto-settle on ₹0 expenses!
                if (!['ACTIVE_VISIT', 'IN_PROGRESS', 'CORRECTION_REQUESTED'].includes(current.status)) {
                    throw makeRepoError(`Cannot submit claim while visit is in status ${current.status}`, 409, 'INVALID_STATE');
                }
                if (current.total_spent <= 0 || (current.daily_reports?.length || 0) === 0) {
                    throw makeRepoError('No daily expenses recorded. Add at least one daily expense with receipt proof, or use "Complete Without Claim" to close a zero-expense visit.', 400, 'ZERO_EXPENSES_CANNOT_CLAIM');
                }
                await client.query(`UPDATE public.field_allowance_requests
           SET status = 'CLAIM_SUBMITTED',
               trip_status = 'COMPLETED',
               expense_claim_status = 'SUBMITTED',
               settlement_status = 'PENDING_VERIFICATION',
               completed_at = NOW(),
               updated_at = NOW()
           WHERE company_id = $1 AND id = $2`, [companyId, id]);
                await writeAuditLog(client, {
                    requestId: id,
                    companyId,
                    actorId: actor?.id || employeeId,
                    actorName: actor?.name || current.employee_name,
                    actorRole: actor?.role || 'Employee',
                    action: 'COMPLETE_AND_SUBMIT_CLAIM',
                    previousStatus: current.status,
                    nextStatus: 'CLAIM_SUBMITTED',
                    metadata: { totalSpent: current.total_spent, reportCount: current.daily_reports?.length || 0 },
                });
            }
            else {
                // Workflow B: Must have confirmed advance distribution first; always enters Settlement Verification!
                if (current.allocated_amount <= 0) {
                    throw makeRepoError('This field visit cannot be completed before the approved advance is distributed by Accounts', 400, 'ADVANCE_NOT_DISTRIBUTED');
                }
                if (!['AMOUNT_DISTRIBUTED', 'IN_PROGRESS', 'CORRECTION_REQUESTED'].includes(current.status)) {
                    throw makeRepoError(`Cannot complete visit while in status ${current.status}`, 409, 'INVALID_STATE');
                }
                await client.query(`UPDATE public.field_allowance_requests
           SET status = 'PENDING_SETTLEMENT_VERIFICATION',
               trip_status = 'COMPLETED',
               expense_claim_status = 'SUBMITTED',
               settlement_status = 'PENDING_VERIFICATION',
               completed_at = NOW(),
               updated_at = NOW()
           WHERE company_id = $1 AND id = $2`, [companyId, id]);
                await writeAuditLog(client, {
                    requestId: id,
                    companyId,
                    actorId: actor?.id || employeeId,
                    actorName: actor?.name || current.employee_name,
                    actorRole: actor?.role || 'Employee',
                    action: 'COMPLETE_AND_SUBMIT_SETTLEMENT',
                    previousStatus: current.status,
                    nextStatus: 'PENDING_SETTLEMENT_VERIFICATION',
                    metadata: {
                        allocatedAmount: current.allocated_amount,
                        totalSpent: current.total_spent,
                        reportCount: current.daily_reports?.length || 0,
                    },
                });
            }
            const refreshed = await client.query(`${requestSelect} WHERE r.company_id=$1 AND r.id=$2 LIMIT 1`, [companyId, id]);
            return refreshed.rows[0] ? mapRequest(refreshed.rows[0]) : null;
        });
    }
    async completeWithoutClaim(input) {
        await ensureFinanceClaimsSchema();
        return withTransaction(async (client) => {
            const lockedRes = await client.query(`${requestSelect} WHERE r.company_id=$1 AND r.id=$2 FOR UPDATE OF r`, [input.companyId, input.requestId]);
            if (!lockedRes.rows[0])
                return null;
            const current = mapRequest(lockedRes.rows[0]);
            if (current.employee_id !== input.employeeId) {
                throw makeRepoError('Access denied: you can only complete your own field visit', 403, 'FORBIDDEN');
            }
            if (current.advance_required || current.allocated_amount > 0) {
                throw makeRepoError('Visits with an advance must complete Settlement Verification so Accounts can reconcile the advance', 400, 'ADVANCE_VISIT_REQUIRES_SETTLEMENT');
            }
            if (current.total_spent > 0 || (current.daily_reports?.length || 0) > 0) {
                throw makeRepoError('This visit already has recorded daily expenses. Submit the claim or remove expenses before closing without claim.', 400, 'HAS_RECORDED_EXPENSES');
            }
            if (!['ACTIVE_VISIT', 'IN_PROGRESS', 'CORRECTION_REQUESTED'].includes(current.status)) {
                throw makeRepoError(`Cannot close visit without claim while in status ${current.status}`, 409, 'INVALID_STATE');
            }
            // Explicitly close as COMPLETED_NO_CLAIM (NEVER SETTLED, zero fake financial rows!)
            await client.query(`UPDATE public.field_allowance_requests
         SET status = 'COMPLETED_NO_CLAIM',
             trip_status = 'COMPLETED_NO_CLAIM',
             expense_claim_status = 'NO_CLAIM',
             settlement_status = 'CLOSED_NO_CLAIM',
             completed_at = NOW(),
             closed_without_claim_at = NOW(),
             closed_without_claim_reason = $3,
             updated_at = NOW()
         WHERE company_id = $1 AND id = $2`, [input.companyId, input.requestId, input.reason || 'Employee confirmed zero expenses for this visit']);
            await writeAuditLog(client, {
                requestId: input.requestId,
                companyId: input.companyId,
                actorId: input.actorId,
                actorName: input.actorName,
                actorRole: input.actorRole,
                action: 'COMPLETE_WITHOUT_CLAIM',
                previousStatus: current.status,
                nextStatus: 'COMPLETED_NO_CLAIM',
                metadata: { reason: input.reason || 'Zero expenses confirmed' },
            });
            const refreshed = await client.query(`${requestSelect} WHERE r.company_id=$1 AND r.id=$2 LIMIT 1`, [input.companyId, input.requestId]);
            return refreshed.rows[0] ? mapRequest(refreshed.rows[0]) : null;
        });
    }
    async submitBalanceToAccounts(input) {
        await ensureFinanceClaimsSchema();
        return withTransaction(async (client) => {
            const lockedRes = await client.query(`${requestSelect} WHERE r.company_id=$1 AND r.id=$2 FOR UPDATE OF r`, [input.companyId, input.requestId]);
            if (!lockedRes.rows[0])
                return null;
            const current = mapRequest(lockedRes.rows[0]);
            if (!['PENDING_RETURN', 'COMPLETED'].includes(current.status)) {
                throw makeRepoError('Balance return can only be initiated after CEO/HR settlement verification confirms an unspent advance balance', 400, 'INVALID_STATE');
            }
            const maxReturnable = current.outstanding_return > 0
                ? current.outstanding_return
                : roundMoney(Math.max(0, current.allocated_amount - current.total_spent));
            if (maxReturnable <= 0) {
                throw makeRepoError('No unspent advance balance is due to return to Accounts', 400, 'NO_RETURN_DUE');
            }
            const declaredAmount = input.amount !== undefined ? roundMoney(input.amount) : maxReturnable;
            if (declaredAmount <= 0 || declaredAmount > maxReturnable) {
                throw makeRepoError(`Return amount (₹${declaredAmount}) must be between ₹0.01 and outstanding returnable balance (₹${maxReturnable})`, 400, 'INVALID_RETURN_AMOUNT');
            }
            // Keep status in PENDING_RETURN until Accounts confirms receipt!
            await client.query(`UPDATE public.field_allowance_requests SET
          status = 'PENDING_RETURN',
          returned_amount = $3,
          balance_return_status = 'SUBMITTED_TO_ACCOUNTS',
          balance_returned_at = NOW(),
          balance_return_mode = $4,
          balance_return_reference = $5,
          balance_return_proof_path = COALESCE($6, balance_return_proof_path),
          balance_return_remarks = $7,
          updated_at = NOW()
         WHERE company_id = $1 AND id = $2`, [
                input.companyId,
                input.requestId,
                declaredAmount,
                input.paymentMethod || 'Cash',
                input.referenceNumber || null,
                input.paymentProofPath || null,
                input.remarks || 'Unspent advance balance return initiated by employee',
            ]);
            await writeAuditLog(client, {
                requestId: input.requestId,
                companyId: input.companyId,
                actorId: input.actorId,
                actorName: input.actorName,
                actorRole: input.actorRole,
                action: 'INITIATE_BALANCE_RETURN',
                previousStatus: current.status,
                nextStatus: 'PENDING_RETURN',
                metadata: {
                    declaredAmount,
                    paymentMethod: input.paymentMethod || 'Cash',
                    referenceNumber: input.referenceNumber || null,
                },
            });
            const refreshed = await client.query(`${requestSelect} WHERE r.company_id=$1 AND r.id=$2 LIMIT 1`, [input.companyId, input.requestId]);
            return refreshed.rows[0] ? mapRequest(refreshed.rows[0]) : null;
        });
    }
    async confirmBalanceReceived(input) {
        await ensureFinanceClaimsSchema();
        return withTransaction(async (client) => {
            const lockedRes = await client.query(`${requestSelect} WHERE r.company_id=$1 AND r.id=$2 FOR UPDATE OF r`, [input.companyId, input.requestId]);
            if (!lockedRes.rows[0])
                return null;
            const current = mapRequest(lockedRes.rows[0]);
            // Idempotency protection: duplicate confirm with same key returns current record with zero extra rows
            if (input.idempotencyKey) {
                const dup = await client.query(`SELECT id FROM public.field_allowance_distributions
           WHERE request_id = $1 AND idempotency_key = $2 LIMIT 1`, [input.requestId, input.idempotencyKey]);
                if (dup.rows[0]) {
                    return { request: current, duplicate: true };
                }
            }
            if (current.status === 'SETTLED') {
                throw makeRepoError('This visit is already settled; duplicate balance confirmation blocked', 409, 'DUPLICATE_CONFIRMATION');
            }
            const maxOutstanding = current.outstanding_return > 0
                ? current.outstanding_return
                : roundMoney(Math.max(0, current.returned_amount || (current.allocated_amount - current.total_spent)));
            if (maxOutstanding <= 0) {
                throw makeRepoError('No outstanding balance return remaining for this visit', 409, 'NO_RETURN_DUE');
            }
            const receivedAmount = input.amountReceived !== undefined
                ? roundMoney(input.amountReceived)
                : (current.returned_amount > 0 && current.returned_amount <= maxOutstanding
                    ? roundMoney(current.returned_amount)
                    : maxOutstanding);
            if (receivedAmount <= 0 || receivedAmount > maxOutstanding) {
                throw makeRepoError(`Received amount (₹${receivedAmount}) exceeds outstanding returnable balance (₹${maxOutstanding})`, 400, 'OVERPAYMENT_BLOCKED');
            }
            const receiptDate = input.receiptDate || new Date().toISOString().slice(0, 10);
            const effectiveMode = input.paymentMethod || current.balance_return_mode || 'Cash';
            const effectiveRef = input.referenceNumber || current.balance_return_reference || null;
            const effectiveProof = input.paymentProofPath || current.balance_return_proof_path || null;
            // Record immutable BALANCE_RETURN_RECEIPT transaction row
            await client.query(`INSERT INTO public.field_allowance_distributions
         (request_id, distributed_by, distributor_name, transaction_type, distributed_amount, distribution_date,
          payment_method, reference_number, payment_proof_path, idempotency_key, status, remarks, company_id)
         VALUES ($1,$2,$3,'BALANCE_RETURN_RECEIPT',$4,$5,$6,$7,$8,$9,'CONFIRMED',$10,$11)`, [
                input.requestId,
                input.receivedBy,
                input.receivedByName,
                receivedAmount,
                receiptDate,
                effectiveMode,
                effectiveRef,
                effectiveProof,
                input.idempotencyKey || null,
                input.remarks || 'Balance return received and confirmed by Accounts',
                input.companyId,
            ]);
            const remainingAfter = roundMoney(Math.max(0, maxOutstanding - receivedAmount));
            const fullyReturned = remainingAfter <= 0;
            const nextStatus = fullyReturned ? 'SETTLED' : 'PENDING_RETURN';
            const nextSettlementStatus = fullyReturned ? 'SETTLED' : 'PARTIALLY_SETTLED';
            const nextReturnStatus = fullyReturned ? 'RECEIVED_BY_ACCOUNTS' : 'NONE';
            const totalConfirmedReturned = roundMoney(current.confirmed_returned_amount + receivedAmount);
            await client.query(`UPDATE public.field_allowance_requests SET
          status = $3,
          settlement_status = $4,
          returned_amount = $5,
          balance_return_status = $6,
          balance_received_by = $7,
          balance_received_by_name = $8,
          balance_received_at = NOW(),
          balance_return_mode = $9,
          balance_return_reference = COALESCE($10, balance_return_reference),
          balance_return_proof_path = COALESCE($11, balance_return_proof_path),
          balance_return_remarks = COALESCE($12, balance_return_remarks),
          settled_at = CASE WHEN $13::boolean THEN NOW() ELSE settled_at END,
          updated_at = NOW()
         WHERE company_id = $1 AND id = $2`, [
                input.companyId,
                input.requestId,
                nextStatus,
                nextSettlementStatus,
                totalConfirmedReturned,
                nextReturnStatus,
                input.receivedBy,
                input.receivedByName,
                effectiveMode,
                effectiveRef,
                effectiveProof,
                input.remarks || null,
                fullyReturned,
            ]);
            await writeAuditLog(client, {
                requestId: input.requestId,
                companyId: input.companyId,
                actorId: input.receivedBy,
                actorName: input.receivedByName,
                actorRole: input.receivedByRole,
                action: fullyReturned ? 'BALANCE_RETURN_SETTLED' : 'BALANCE_RETURN_PARTIAL_RECEIPT',
                previousStatus: current.status,
                nextStatus,
                metadata: {
                    receivedAmount,
                    remainingAfter,
                    receiptDate,
                    paymentMethod: effectiveMode,
                    referenceNumber: effectiveRef,
                },
            });
            const refreshed = await client.query(`${requestSelect} WHERE r.company_id=$1 AND r.id=$2 LIMIT 1`, [input.companyId, input.requestId]);
            return refreshed.rows[0] ? { request: mapRequest(refreshed.rows[0]), duplicate: false } : null;
        });
    }
    async distributionHistory(companyId, search, startDate, endDate, transactionType) {
        await ensureFinanceClaimsSchema();
        const values = [companyId];
        const clauses = ['r.company_id=$1'];
        if (search) {
            values.push(`%${search}%`);
            clauses.push(`(r.trip_code ILIKE $${values.length} OR r.employee_name ILIKE $${values.length} OR d.reference_number ILIKE $${values.length})`);
        }
        if (startDate) {
            values.push(startDate);
            clauses.push(`d.distribution_date >= $${values.length}`);
        }
        if (endDate) {
            values.push(endDate);
            clauses.push(`d.distribution_date <= $${values.length}`);
        }
        if (transactionType) {
            values.push(transactionType);
            clauses.push(`COALESCE(d.transaction_type, 'ADVANCE_DISTRIBUTION') = $${values.length}`);
        }
        const result = await query(`SELECT d.*, r.trip_code, r.employee_name, r.employee_id, r.status AS request_status
       FROM public.field_allowance_distributions d
       JOIN public.field_allowance_requests r ON r.id = d.request_id
       WHERE ${clauses.join(' AND ')}
       ORDER BY d.distribution_date DESC, d.created_at DESC`, values);
        return result.rows.map(mapDistribution);
    }
    async summary(companyId) {
        await ensureFinanceClaimsSchema();
        const result = await query(`SELECT
        COUNT(*)::int AS total_requests,
        COUNT(DISTINCT CASE
          WHEN EXISTS (
            SELECT 1 FROM public.field_allowance_distributions d
            WHERE d.request_id = r.id
              AND COALESCE(d.transaction_type, 'ADVANCE_DISTRIBUTION') = 'ADVANCE_DISTRIBUTION'
              AND COALESCE(d.status, 'CONFIRMED') = 'CONFIRMED'
          ) THEN r.employee_id
          ELSE NULL
        END)::int AS total_allocated_members,
        COUNT(*) FILTER (WHERE r.status IN ('PENDING_APPROVAL','PENDING_ADVANCE_APPROVAL','CLAIM_SUBMITTED','PENDING_SETTLEMENT_VERIFICATION'))::int AS pending_approval,
        COUNT(*) FILTER (WHERE r.status IN ('APPROVED','PENDING_DISTRIBUTION','AMOUNT_DISTRIBUTED','ACTIVE_VISIT','IN_PROGRESS','PENDING_REIMBURSEMENT','PENDING_RETURN','COMPLETED','COMPLETED_NO_CLAIM','SETTLED'))::int AS approved_requests,
        COALESCE((
          SELECT SUM(d.distributed_amount)
          FROM public.field_allowance_distributions d
          JOIN public.field_allowance_requests x ON x.id = d.request_id
          WHERE x.company_id = $1
            AND COALESCE(d.transaction_type, 'ADVANCE_DISTRIBUTION') = 'ADVANCE_DISTRIBUTION'
            AND COALESCE(d.status, 'CONFIRMED') = 'CONFIRMED'
        ), 0) AS total_distributed_amount,
        COUNT(*) FILTER (WHERE r.status IN ('AMOUNT_DISTRIBUTED','ACTIVE_VISIT','IN_PROGRESS'))::int AS active_trips,
        COALESCE((
          SELECT SUM(e.amount)
          FROM public.field_allowance_daily_reports e
          JOIN public.field_allowance_requests x ON x.id = e.request_id
          WHERE x.company_id = $1
        ), 0) AS total_spent_amount,
        COALESCE((
          SELECT SUM(d.distributed_amount)
          FROM public.field_allowance_distributions d
          JOIN public.field_allowance_requests x ON x.id = d.request_id
          WHERE x.company_id = $1
            AND d.transaction_type = 'REIMBURSEMENT_PAYMENT'
            AND COALESCE(d.status, 'CONFIRMED') = 'CONFIRMED'
        ), 0) AS total_reimbursed_amount,
        COALESCE((
          SELECT SUM(d.distributed_amount)
          FROM public.field_allowance_distributions d
          JOIN public.field_allowance_requests x ON x.id = d.request_id
          WHERE x.company_id = $1
            AND d.transaction_type = 'BALANCE_RETURN_RECEIPT'
            AND COALESCE(d.status, 'CONFIRMED') = 'CONFIRMED'
        ), 0) AS total_returned_amount,
        COUNT(*) FILTER (WHERE r.advance_required = TRUE AND r.status IN ('APPROVED','PENDING_DISTRIBUTION'))::int AS pending_advances_to_distribute,
        COUNT(*) FILTER (WHERE r.status = 'PENDING_REIMBURSEMENT')::int AS pending_reimbursements,
        COUNT(*) FILTER (WHERE r.status = 'PENDING_RETURN' OR r.balance_return_status = 'SUBMITTED_TO_ACCOUNTS')::int AS pending_returns
       FROM public.field_allowance_requests r
       WHERE r.company_id = $1`, [companyId]);
        const r = result.rows[0] || {};
        return {
            total_requests: Number(r.total_requests || 0),
            total_allocated_members: Number(r.total_allocated_members || 0),
            pending_approval: Number(r.pending_approval || 0),
            approved_requests: Number(r.approved_requests || 0),
            total_distributed_amount: Number(r.total_distributed_amount || 0),
            active_trips: Number(r.active_trips || 0),
            total_spent_amount: Number(r.total_spent_amount || 0),
            total_reimbursed_amount: Number(r.total_reimbursed_amount || 0),
            total_returned_amount: Number(r.total_returned_amount || 0),
            pending_advances_to_distribute: Number(r.pending_advances_to_distribute || 0),
            pending_reimbursements: Number(r.pending_reimbursements || 0),
            pending_returns: Number(r.pending_returns || 0),
        };
    }
}
export const fieldAllowanceRepository = new FieldAllowanceRepository();
//# sourceMappingURL=fieldAllowanceRepository.js.map