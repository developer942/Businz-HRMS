-- Migration 044: Two-Sided Business Card Scanner (Front + Back)
-- BUSINZ Enterprise HRMS
-- Strictly additive & idempotent:
--   * Preserves existing visiting_card_url (Front side) and all existing customer_contacts data.
--   * Adds optional visiting_card_back_url (Back side), additional_contact_details JSONB
--     (for extra valid phones/emails/addresses), and scan_idempotency_key for duplicate-tap safety.

BEGIN;

CREATE TABLE IF NOT EXISTS public.schema_migrations (
  version TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  applied_by TEXT NOT NULL DEFAULT current_user
);

ALTER TABLE public.customer_contacts
  ADD COLUMN IF NOT EXISTS visiting_card_back_url TEXT,
  ADD COLUMN IF NOT EXISTS additional_contact_details JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS scan_idempotency_key TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS uq_customer_contacts_scan_idem
  ON public.customer_contacts (company_id, scan_idempotency_key)
  WHERE scan_idempotency_key IS NOT NULL;

INSERT INTO public.schema_migrations (version, name)
VALUES ('044', '044_two_sided_visiting_card_scanner')
ON CONFLICT (version) DO NOTHING;

COMMIT;

NOTIFY pgrst, 'reload schema';
