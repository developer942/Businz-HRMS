-- Migration 049: Idempotency key support for Finance and Claims visit creation
-- Prevents duplicate visit + initial expense rows on double-clicks or network retries.

BEGIN;

ALTER TABLE public.field_allowance_requests
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS uq_field_allowance_requests_idempotency
  ON public.field_allowance_requests(company_id, employee_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

COMMIT;
