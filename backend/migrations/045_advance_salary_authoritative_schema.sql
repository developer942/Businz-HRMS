-- ============================================================================
-- Migration 045: Authoritative Advance Salary & Employee Loan Schema
-- Additive & idempotent. Preserves all legacy company_settings.loan_records_data
-- entries without deleting, resetting, or duplicating existing records.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.schema_migrations (
    version TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    applied_by TEXT NOT NULL DEFAULT current_user
);

CREATE TABLE IF NOT EXISTS public.advance_salary_requests (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL DEFAULT 'company-a',
    employee_id TEXT NOT NULL,
    employee_uuid UUID,
    employee_name TEXT NOT NULL,
    department TEXT NOT NULL DEFAULT 'General',
    designation TEXT NOT NULL DEFAULT 'Staff',
    policy_id TEXT DEFAULT 'POL-LOAN-001',
    policy_name TEXT DEFAULT 'Advance Salary',
    request_type TEXT NOT NULL DEFAULT 'Advance Salary',

    basic_salary NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
    monthly_ctc NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
    eligible_limit_amount NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
    requested_amount NUMERIC(12, 2) NOT NULL CHECK (requested_amount > 0),
    approved_amount NUMERIC(12, 2),
    disbursed_amount NUMERIC(12, 2) NOT NULL DEFAULT 0.00 CHECK (disbursed_amount >= 0),
    repaid_amount NUMERIC(12, 2) NOT NULL DEFAULT 0.00 CHECK (repaid_amount >= 0),
    outstanding_balance NUMERIC(12, 2) NOT NULL DEFAULT 0.00 CHECK (outstanding_balance >= 0),

    installment_months INT NOT NULL DEFAULT 1 CHECK (installment_months >= 1),
    approved_months INT,
    monthly_deduction NUMERIC(12, 2) NOT NULL DEFAULT 0.00 CHECK (monthly_deduction >= 0),
    deduction_start_month TEXT NOT NULL DEFAULT '',

    purpose TEXT NOT NULL DEFAULT '',
    reason_details TEXT NOT NULL DEFAULT '',
    internal_hr_notes TEXT,
    employee_visible_notes TEXT,
    rejection_reason TEXT,
    supporting_document_url TEXT,

    requested_date DATE NOT NULL DEFAULT CURRENT_DATE,
    needed_by_date DATE,
    status TEXT NOT NULL DEFAULT 'Pending' CHECK (
        status IN ('Draft', 'Pending', 'Under Review', 'Approved', 'Rejected', 'Disbursed', 'Active', 'Closed')
    ),

    hr_approval JSONB,
    ceo_approval JSONB,
    disbursement_details JSONB,
    repayment_schedule JSONB NOT NULL DEFAULT '[]'::jsonb,

    idempotency_key TEXT,
    legacy_source TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_advance_salary_req_company_status
    ON public.advance_salary_requests(company_id, status);
CREATE INDEX IF NOT EXISTS idx_advance_salary_req_company_emp
    ON public.advance_salary_requests(company_id, LOWER(employee_id));
CREATE INDEX IF NOT EXISTS idx_advance_salary_req_date
    ON public.advance_salary_requests(requested_date DESC, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS uq_advance_salary_req_idem
    ON public.advance_salary_requests(company_id, idempotency_key)
    WHERE idempotency_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.advance_salary_disbursements (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id TEXT NOT NULL DEFAULT 'company-a',
    advance_id TEXT NOT NULL REFERENCES public.advance_salary_requests(id) ON DELETE CASCADE,
    disbursed_amount NUMERIC(12, 2) NOT NULL CHECK (disbursed_amount > 0),
    disbursed_date DATE NOT NULL DEFAULT CURRENT_DATE,
    payment_mode TEXT NOT NULL DEFAULT 'Bank Transfer',
    transaction_ref TEXT,
    payment_proof_url TEXT,
    notes TEXT,
    disbursed_by TEXT NOT NULL,
    idempotency_key TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_advance_disbursement_advance
    ON public.advance_salary_disbursements(advance_id);
CREATE INDEX IF NOT EXISTS idx_advance_disbursement_company
    ON public.advance_salary_disbursements(company_id, disbursed_date DESC);

CREATE TABLE IF NOT EXISTS public.advance_salary_repayments (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL DEFAULT 'company-a',
    advance_id TEXT NOT NULL REFERENCES public.advance_salary_requests(id) ON DELETE CASCADE,
    repayment_type TEXT NOT NULL DEFAULT 'MANUAL' CHECK (repayment_type IN ('PAYROLL', 'MANUAL', 'ADJUSTMENT')),
    amount NUMERIC(12, 2) NOT NULL CHECK (amount > 0),
    repayment_date DATE NOT NULL DEFAULT CURRENT_DATE,
    payroll_period TEXT,
    payroll_batch_id TEXT,
    installment_number INT,
    payment_mode TEXT,
    reference_number TEXT,
    recorded_by TEXT NOT NULL,
    notes TEXT,
    idempotency_key TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_advance_repay_advance
    ON public.advance_salary_repayments(advance_id, repayment_date DESC);
CREATE UNIQUE INDEX IF NOT EXISTS uq_advance_repay_payroll_period
    ON public.advance_salary_repayments(advance_id, payroll_period)
    WHERE repayment_type = 'PAYROLL' AND payroll_period IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_advance_repay_idem
    ON public.advance_salary_repayments(advance_id, idempotency_key)
    WHERE idempotency_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.advance_salary_audit_logs (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL DEFAULT 'company-a',
    advance_id TEXT NOT NULL REFERENCES public.advance_salary_requests(id) ON DELETE CASCADE,
    action TEXT NOT NULL,
    performed_by TEXT NOT NULL,
    performed_by_role TEXT NOT NULL DEFAULT 'System',
    previous_value TEXT,
    new_value TEXT,
    notes TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_advance_audit_advance
    ON public.advance_salary_audit_logs(advance_id, created_at ASC);

-- Safe, idempotent backfill from legacy company_settings.loan_records_data (if any rows exist)
DO $$
DECLARE
    v_loans JSONB;
    v_elem JSONB;
    v_id TEXT;
    v_company TEXT;
    v_status TEXT;
    v_req_amt NUMERIC(12,2);
    v_app_amt NUMERIC(12,2);
    v_disb_amt NUMERIC(12,2);
    v_out_bal NUMERIC(12,2);
    v_repaid NUMERIC(12,2);
    v_disb_date DATE;
    v_req_date DATE;
    v_need_date DATE;
    v_rep JSONB;
    v_log JSONB;
BEGIN
    SELECT setting_val::jsonb INTO v_loans
    FROM public.company_settings
    WHERE setting_key = 'loan_records_data'
    LIMIT 1;

    IF v_loans IS NULL OR jsonb_typeof(v_loans) <> 'array' THEN
        RETURN;
    END IF;

    FOR v_elem IN SELECT jsonb_array_elements(v_loans)
    LOOP
        v_id := NULLIF(TRIM(COALESCE(v_elem->>'id', '')), '');
        IF v_id IS NULL THEN
            CONTINUE;
        END IF;

        v_company := COALESCE(NULLIF(TRIM(v_elem->>'companyId'), ''), NULLIF(TRIM(v_elem->>'company_id'), ''), 'company-a');
        v_status := COALESCE(NULLIF(TRIM(v_elem->>'status'), ''), 'Pending');
        IF v_status NOT IN ('Draft', 'Pending', 'Under Review', 'Approved', 'Rejected', 'Disbursed', 'Active', 'Closed') THEN
            v_status := 'Pending';
        END IF;

        v_req_amt := GREATEST(0.01, COALESCE(NULLIF(v_elem->>'requestedAmount', '')::numeric, 0.01));
        v_app_amt := NULLIF(v_elem->>'approvedAmount', '')::numeric;

        IF v_status IN ('Active', 'Disbursed', 'Closed') THEN
            v_disb_amt := GREATEST(0, COALESCE(NULLIF(v_elem->>'disbursedAmount', '')::numeric, v_app_amt, v_req_amt));
            v_out_bal := GREATEST(0, COALESCE(NULLIF(v_elem->>'outstandingBalance', '')::numeric, CASE WHEN v_status = 'Closed' THEN 0 ELSE v_disb_amt END));
            v_repaid := GREATEST(0, v_disb_amt - v_out_bal);
        ELSE
            v_disb_amt := 0;
            v_repaid := 0;
            v_out_bal := 0;
        END IF;

        BEGIN
            v_req_date := COALESCE(NULLIF(LEFT(COALESCE(v_elem->>'requestedDate', ''), 10), '')::date, CURRENT_DATE);
        EXCEPTION WHEN OTHERS THEN
            v_req_date := CURRENT_DATE;
        END;

        BEGIN
            v_need_date := NULLIF(LEFT(COALESCE(v_elem->>'neededByDate', ''), 10), '')::date;
        EXCEPTION WHEN OTHERS THEN
            v_need_date := NULL;
        END;

        INSERT INTO public.advance_salary_requests (
            id, company_id, employee_id, employee_name, department, designation,
            policy_id, policy_name, request_type,
            basic_salary, monthly_ctc, eligible_limit_amount,
            requested_amount, approved_amount, disbursed_amount, repaid_amount, outstanding_balance,
            installment_months, approved_months, monthly_deduction, deduction_start_month,
            purpose, reason_details, internal_hr_notes, employee_visible_notes, rejection_reason,
            requested_date, needed_by_date, status,
            hr_approval, ceo_approval, disbursement_details, repayment_schedule,
            legacy_source
        ) VALUES (
            v_id,
            v_company,
            COALESCE(NULLIF(TRIM(v_elem->>'employeeId'), ''), NULLIF(TRIM(v_elem->>'employee_id'), ''), 'UNKNOWN'),
            COALESCE(NULLIF(TRIM(v_elem->>'employeeName'), ''), 'Employee'),
            COALESCE(NULLIF(TRIM(v_elem->>'department'), ''), 'General'),
            COALESCE(NULLIF(TRIM(v_elem->>'designation'), ''), 'Staff'),
            COALESCE(NULLIF(TRIM(v_elem->>'policyId'), ''), 'POL-LOAN-001'),
            COALESCE(NULLIF(TRIM(v_elem->>'policyName'), ''), 'Advance Salary'),
            COALESCE(NULLIF(TRIM(v_elem->>'requestType'), ''), 'Advance Salary'),
            COALESCE(NULLIF(v_elem->>'basicSalary', '')::numeric, 0),
            COALESCE(NULLIF(v_elem->>'monthlyCtc', '')::numeric, 0),
            COALESCE(NULLIF(v_elem->>'eligibleLimitAmount', '')::numeric, 0),
            v_req_amt,
            v_app_amt,
            v_disb_amt,
            v_repaid,
            v_out_bal,
            GREATEST(1, COALESCE(NULLIF(v_elem->>'installmentMonths', '')::int, 1)),
            NULLIF(v_elem->>'approvedMonths', '')::int,
            GREATEST(0, COALESCE(NULLIF(v_elem->>'monthlyDeduction', '')::numeric, 0)),
            COALESCE(v_elem->>'deductionStartMonth', ''),
            COALESCE(v_elem->>'purpose', ''),
            COALESCE(v_elem->>'reasonDetails', ''),
            v_elem->>'internalHrNotes',
            v_elem->>'employeeVisibleNotes',
            v_elem->>'rejectionReason',
            v_req_date,
            v_need_date,
            v_status,
            v_elem->'hrApproval',
            v_elem->'ceoApproval',
            v_elem->'disbursementDetails',
            CASE WHEN jsonb_typeof(v_elem->'repaymentSchedule') = 'array' THEN v_elem->'repaymentSchedule' ELSE '[]'::jsonb END,
            'company_settings.loan_records_data'
        )
        ON CONFLICT (id) DO NOTHING;

        IF v_status IN ('Active', 'Disbursed', 'Closed') AND v_disb_amt > 0 THEN
            BEGIN
                v_disb_date := COALESCE(NULLIF(LEFT(COALESCE(v_elem->'disbursementDetails'->>'disbursedAt', ''), 10), '')::date, v_req_date);
            EXCEPTION WHEN OTHERS THEN
                v_disb_date := v_req_date;
            END;
            INSERT INTO public.advance_salary_disbursements (
                company_id, advance_id, disbursed_amount, disbursed_date,
                payment_mode, transaction_ref, payment_proof_url, notes, disbursed_by
            ) VALUES (
                v_company,
                v_id,
                v_disb_amt,
                v_disb_date,
                COALESCE(NULLIF(TRIM(v_elem->'disbursementDetails'->>'paymentMode'), ''), 'Bank Transfer'),
                v_elem->'disbursementDetails'->>'transactionRef',
                v_elem->'disbursementDetails'->>'paymentProofUrl',
                v_elem->'disbursementDetails'->>'notes',
                COALESCE(NULLIF(TRIM(v_elem->'disbursementDetails'->>'disbursedBy'), ''), 'Accounts')
            )
            ON CONFLICT (advance_id) DO NOTHING;
        END IF;

        IF jsonb_typeof(v_elem->'repaymentSchedule') = 'array' THEN
            FOR v_rep IN SELECT jsonb_array_elements(v_elem->'repaymentSchedule')
            LOOP
                IF LOWER(COALESCE(v_rep->>'status', '')) = 'deducted'
                   AND COALESCE(NULLIF(v_rep->>'actualDeducted', '')::numeric, 0) > 0 THEN
                    INSERT INTO public.advance_salary_repayments (
                        id, company_id, advance_id, repayment_type, amount, repayment_date,
                        payroll_period, payroll_batch_id, installment_number,
                        payment_mode, reference_number, recorded_by, notes
                    ) VALUES (
                        'PAY-MIG-' || v_id || '-' || COALESCE(NULLIF(TRIM(v_rep->>'installmentNumber'), ''), md5(v_rep::text)),
                        v_company,
                        v_id,
                        'PAYROLL',
                        GREATEST(0.01, COALESCE(NULLIF(v_rep->>'actualDeducted', '')::numeric, 0.01)),
                        COALESCE(NULLIF(LEFT(COALESCE(v_rep->>'deductedAt', ''), 10), '')::date, v_req_date),
                        NULLIF(TRIM(v_rep->>'periodMonth'), ''),
                        NULLIF(TRIM(v_rep->>'payrollBatchId'), ''),
                        NULLIF(v_rep->>'installmentNumber', '')::int,
                        'Payroll Deduction',
                        NULLIF(TRIM(v_rep->>'payrollBatchId'), ''),
                        'Payroll Engine',
                        'Migrated from legacy repayment schedule'
                    )
                    ON CONFLICT DO NOTHING;
                END IF;
            END LOOP;
        END IF;

        IF jsonb_typeof(v_elem->'manualRepayments') = 'array' THEN
            FOR v_rep IN SELECT jsonb_array_elements(v_elem->'manualRepayments')
            LOOP
                INSERT INTO public.advance_salary_repayments (
                    id, company_id, advance_id, repayment_type, amount, repayment_date,
                    payment_mode, reference_number, recorded_by, notes
                ) VALUES (
                    COALESCE(NULLIF(TRIM(v_rep->>'id'), ''), 'REP-' || v_id || '-' || md5(v_rep::text)),
                    v_company,
                    v_id,
                    'MANUAL',
                    GREATEST(0.01, COALESCE(NULLIF(v_rep->>'amount', '')::numeric, 0.01)),
                    COALESCE(NULLIF(LEFT(COALESCE(v_rep->>'repaymentDate', ''), 10), '')::date, CURRENT_DATE),
                    COALESCE(v_rep->>'paymentMode', 'Bank Transfer'),
                    v_rep->>'referenceNumber',
                    COALESCE(v_rep->>'recordedBy', 'Accounts'),
                    v_rep->>'notes'
                )
                ON CONFLICT (id) DO NOTHING;
            END LOOP;
        END IF;

        IF jsonb_typeof(v_elem->'auditLogs') = 'array' THEN
            FOR v_log IN SELECT jsonb_array_elements(v_elem->'auditLogs')
            LOOP
                INSERT INTO public.advance_salary_audit_logs (
                    id, company_id, advance_id, action, performed_by, performed_by_role,
                    previous_value, new_value, notes
                ) VALUES (
                    COALESCE(NULLIF(TRIM(v_log->>'id'), ''), 'LOG-' || v_id || '-' || md5(v_log::text)),
                    v_company,
                    v_id,
                    COALESCE(v_log->>'action', 'Updated'),
                    COALESCE(v_log->>'performedBy', 'System'),
                    COALESCE(v_log->>'performedByRole', 'System'),
                    v_log->>'previousValue',
                    v_log->>'newValue',
                    v_log->>'notes'
                )
                ON CONFLICT (id) DO NOTHING;
            END LOOP;
        END IF;
    END LOOP;
END $$;

INSERT INTO public.schema_migrations (version, name)
VALUES ('045', '045_advance_salary_authoritative_schema')
ON CONFLICT (version) DO NOTHING;

NOTIFY pgrst, 'reload schema';
