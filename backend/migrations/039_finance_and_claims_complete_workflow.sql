-- Migration 039: Finance and Claims Complete Workflow & Financial Integrity Fix
-- 1. Separates Trip, Advance Approval, Advance Distribution, Expense Claim, and Financial Settlement statuses
-- 2. Separates Approved Advance Amount vs Approved Expense Total
-- 3. Adds transaction_type + idempotency_key on field_allowance_distributions so reimbursements/returns never inflate Allocated Amount
-- 4. Adds item-level expense approval columns on field_allowance_daily_reports and expands categories (including TAXI)
-- 5. Adds field_allowance_audit_logs for immutable workflow & financial history
-- 6. Safely reconciles legacy zero-expense No-Advance trips wrongly marked SETTLED/COMPLETED back to ACTIVE_VISIT

BEGIN;

-- 1. Expand public.field_allowance_requests with explicit multi-dimensional workflow columns
ALTER TABLE public.field_allowance_requests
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
  ADD COLUMN IF NOT EXISTS cancellation_reason TEXT;

-- 2. Update status check constraint on public.field_allowance_requests
ALTER TABLE public.field_allowance_requests
  DROP CONSTRAINT IF EXISTS field_allowance_requests_status_check;

ALTER TABLE public.field_allowance_requests
  ADD CONSTRAINT field_allowance_requests_status_check CHECK (status IN (
    'DRAFT',
    'PENDING_APPROVAL',
    'PENDING_ADVANCE_APPROVAL',
    'APPROVED',
    'PENDING_DISTRIBUTION',
    'AMOUNT_DISTRIBUTED',
    'ACTIVE_VISIT',
    'IN_PROGRESS',
    'CLAIM_SUBMITTED',
    'PENDING_SETTLEMENT_VERIFICATION',
    'PENDING_REIMBURSEMENT',
    'PENDING_RETURN',
    'COMPLETED',
    'COMPLETED_NO_CLAIM',
    'SETTLED',
    'CORRECTION_REQUESTED',
    'REJECTED',
    'CANCELLED'
  ));

-- 3. Add item-level approval columns & expanded category constraint on public.field_allowance_daily_reports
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
    'TRAVEL',
    'BUS',
    'TRAIN',
    'TAXI',
    'TAXI_AUTO',
    'FUEL',
    'FOOD',
    'ROOM',
    'PARKING',
    'TOLL',
    'OTHER'
  ));

ALTER TABLE public.field_allowance_daily_reports
  DROP CONSTRAINT IF EXISTS field_allowance_daily_reports_approval_status_check;

ALTER TABLE public.field_allowance_daily_reports
  ADD CONSTRAINT field_allowance_daily_reports_approval_status_check CHECK (
    approval_status IN ('PENDING', 'APPROVED', 'REJECTED', 'CORRECTION_REQUESTED')
  );

-- 4. Separate financial transaction types & enforce idempotency on public.field_allowance_distributions
ALTER TABLE public.field_allowance_distributions
  ADD COLUMN IF NOT EXISTS transaction_type TEXT NOT NULL DEFAULT 'ADVANCE_DISTRIBUTION',
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT,
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'CONFIRMED';

ALTER TABLE public.field_allowance_distributions
  DROP CONSTRAINT IF EXISTS field_allowance_distributions_tx_type_check;

ALTER TABLE public.field_allowance_distributions
  ADD CONSTRAINT field_allowance_distributions_tx_type_check CHECK (
    transaction_type IN ('ADVANCE_DISTRIBUTION', 'REIMBURSEMENT_PAYMENT', 'BALANCE_RETURN_RECEIPT')
  );

ALTER TABLE public.field_allowance_distributions
  DROP CONSTRAINT IF EXISTS field_allowance_distributions_status_check;

ALTER TABLE public.field_allowance_distributions
  ADD CONSTRAINT field_allowance_distributions_status_check CHECK (
    status IN ('CONFIRMED', 'REVERSED')
  );

CREATE UNIQUE INDEX IF NOT EXISTS uq_field_allowance_distributions_idempotency
  ON public.field_allowance_distributions(request_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- 5. Track approval stage on public.field_allowance_approvals
ALTER TABLE public.field_allowance_approvals
  ADD COLUMN IF NOT EXISTS approval_stage TEXT NOT NULL DEFAULT 'ADVANCE';

ALTER TABLE public.field_allowance_approvals
  DROP CONSTRAINT IF EXISTS field_allowance_approvals_stage_check;

ALTER TABLE public.field_allowance_approvals
  ADD CONSTRAINT field_allowance_approvals_stage_check CHECK (
    approval_stage IN ('ADVANCE', 'EXPENSE_CLAIM', 'SETTLEMENT_VERIFICATION')
  );

-- 6. Immutable Finance & Claims Audit Log Table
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

CREATE INDEX IF NOT EXISTS idx_field_allowance_audit_logs_request
  ON public.field_allowance_audit_logs(request_id, created_at DESC);

-- 7. Safely tag any historical distribution row attached to a No-Advance trip as REIMBURSEMENT_PAYMENT
-- (No-Advance trips never have Advance Distributions)
UPDATE public.field_allowance_distributions d
SET transaction_type = 'REIMBURSEMENT_PAYMENT'
FROM public.field_allowance_requests r
WHERE d.request_id = r.id
  AND r.advance_required = FALSE
  AND d.transaction_type = 'ADVANCE_DISTRIBUTION';

-- 8. Safely reconcile legacy invalid SETTLED / COMPLETED statuses on zero-expense No-Advance visits
-- Never deletes any row and never invents a ₹0 payment; simply restores visits with 0 expenses & 0 payments to ACTIVE_VISIT
INSERT INTO public.field_allowance_audit_logs (
  request_id, company_id, actor_id, actor_name, actor_role, action, previous_status, next_status, metadata
)
SELECT
  r.id,
  r.company_id,
  'SYSTEM_MIGRATION_039',
  'System Reconciliation',
  'System',
  'RECONCILE_INVALID_ZERO_EXPENSE_SETTLED',
  r.status,
  'ACTIVE_VISIT',
  jsonb_build_object(
    'reason', 'Legacy No-Advance visit had 0 daily expenses, 0 confirmed payments, and no explicit Complete Without Claim record'
  )
FROM public.field_allowance_requests r
WHERE r.advance_required = FALSE
  AND r.status IN ('SETTLED', 'COMPLETED', 'APPROVED')
  AND r.closed_without_claim_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM public.field_allowance_daily_reports e WHERE e.request_id = r.id)
  AND NOT EXISTS (SELECT 1 FROM public.field_allowance_distributions d WHERE d.request_id = r.id);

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

-- 9. Backfill explicit multi-dimensional status columns & approved_expense_amount from historical evidence
UPDATE public.field_allowance_requests r
SET
  approved_expense_amount = CASE
    WHEN r.approved_expense_amount > 0 THEN r.approved_expense_amount
    WHEN r.status IN ('PENDING_REIMBURSEMENT', 'PENDING_RETURN', 'SETTLED') THEN
      COALESCE((SELECT SUM(e.amount) FROM public.field_allowance_daily_reports e WHERE e.request_id = r.id), 0)
    ELSE 0
  END,
  trip_status = CASE
    WHEN r.status = 'CANCELLED' THEN 'CANCELLED'
    WHEN r.status = 'COMPLETED_NO_CLAIM' THEN 'COMPLETED_NO_CLAIM'
    WHEN r.status IN ('CLAIM_SUBMITTED', 'PENDING_SETTLEMENT_VERIFICATION', 'PENDING_REIMBURSEMENT', 'PENDING_RETURN', 'COMPLETED', 'SETTLED') THEN 'COMPLETED'
    WHEN r.status IN ('ACTIVE_VISIT', 'AMOUNT_DISTRIBUTED', 'IN_PROGRESS') THEN 'ACTIVE'
    ELSE 'DRAFT'
  END,
  advance_approval_status = CASE
    WHEN r.advance_required = FALSE THEN 'NOT_REQUIRED'
    WHEN r.status = 'REJECTED' THEN 'REJECTED'
    WHEN r.status = 'CORRECTION_REQUESTED' AND NOT EXISTS (SELECT 1 FROM public.field_allowance_distributions d WHERE d.request_id = r.id AND d.transaction_type = 'ADVANCE_DISTRIBUTION') THEN 'CORRECTION_REQUESTED'
    WHEN r.status IN ('DRAFT', 'PENDING_APPROVAL', 'PENDING_ADVANCE_APPROVAL') THEN 'PENDING'
    ELSE 'APPROVED'
  END,
  advance_distribution_status = CASE
    WHEN r.advance_required = FALSE THEN 'NOT_REQUIRED'
    WHEN COALESCE((SELECT SUM(d.distributed_amount) FROM public.field_allowance_distributions d WHERE d.request_id = r.id AND d.transaction_type = 'ADVANCE_DISTRIBUTION' AND d.status = 'CONFIRMED'), 0) >= GREATEST(r.approved_amount, 0.01) AND r.approved_amount > 0 THEN 'DISTRIBUTED'
    WHEN COALESCE((SELECT SUM(d.distributed_amount) FROM public.field_allowance_distributions d WHERE d.request_id = r.id AND d.transaction_type = 'ADVANCE_DISTRIBUTION' AND d.status = 'CONFIRMED'), 0) > 0 THEN 'PARTIALLY_DISTRIBUTED'
    ELSE 'PENDING'
  END,
  expense_claim_status = CASE
    WHEN r.status = 'COMPLETED_NO_CLAIM' THEN 'NO_CLAIM'
    WHEN r.status IN ('CLAIM_SUBMITTED', 'PENDING_SETTLEMENT_VERIFICATION') THEN 'SUBMITTED'
    WHEN r.status IN ('PENDING_REIMBURSEMENT', 'PENDING_RETURN', 'SETTLED') THEN 'APPROVED'
    WHEN r.status = 'CORRECTION_REQUESTED' AND EXISTS (SELECT 1 FROM public.field_allowance_daily_reports e WHERE e.request_id = r.id) THEN 'CORRECTION_REQUESTED'
    WHEN r.status = 'REJECTED' AND EXISTS (SELECT 1 FROM public.field_allowance_daily_reports e WHERE e.request_id = r.id) THEN 'REJECTED'
    ELSE 'NOT_SUBMITTED'
  END,
  settlement_status = CASE
    WHEN r.status = 'COMPLETED_NO_CLAIM' THEN 'CLOSED_NO_CLAIM'
    WHEN r.status = 'SETTLED' THEN 'SETTLED'
    WHEN r.status = 'PENDING_REIMBURSEMENT' THEN 'PENDING_REIMBURSEMENT'
    WHEN r.status = 'PENDING_RETURN' THEN 'PENDING_RETURN'
    WHEN r.status IN ('CLAIM_SUBMITTED', 'PENDING_SETTLEMENT_VERIFICATION') THEN 'PENDING_VERIFICATION'
    WHEN r.status IN ('REJECTED', 'CANCELLED') THEN 'NOT_APPLICABLE'
    ELSE 'NOT_STARTED'
  END;

COMMIT;
