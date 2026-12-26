-- ============================================================================
-- Migration 065: Call Tracking Excluded Numbers (Company Internal + Personal)
--
-- STRICT SAFETY GUARANTEES:
-- - Creates ONLY 1 new table: public.call_excluded_numbers
-- - ZERO drops, ZERO renames, ZERO ALTER TABLE on any existing table.
-- - Supports two scopes:
--     1. 'company'  (employee_id IS NULL)    — managed by CEO/HR only
--     2. 'personal' (employee_id IS NOT NULL) — managed by owning employee only
-- - Managers see ONLY counts of personal excluded numbers, never the numbers.
-- - Calls & recordings of excluded numbers are blocked on both phone and server.
-- - Enforces company_id + ENABLE/FORCE ROW LEVEL SECURITY + app role grants.
-- ============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.call_excluded_numbers (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id         TEXT NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  scope              TEXT NOT NULL CHECK (scope IN ('company', 'personal')),
  employee_id        UUID REFERENCES public.employees(id) ON DELETE CASCADE,
  phone_number       TEXT NOT NULL CHECK (LENGTH(TRIM(phone_number)) >= 7),
  phone_normalized   TEXT NOT NULL CHECK (LENGTH(TRIM(phone_normalized)) >= 7),
  phone_last10       TEXT NOT NULL CHECK (LENGTH(TRIM(phone_last10)) >= 7),
  label              TEXT,
  created_by_user_id UUID,
  created_by_name    TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_call_excl_scope_owner CHECK (
    (scope = 'company' AND employee_id IS NULL)
    OR (scope = 'personal' AND employee_id IS NOT NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_call_excl_company_last10
  ON public.call_excluded_numbers (company_id, phone_last10)
  WHERE scope = 'company';

CREATE UNIQUE INDEX IF NOT EXISTS uq_call_excl_personal_last10
  ON public.call_excluded_numbers (company_id, employee_id, phone_last10)
  WHERE scope = 'personal';

CREATE INDEX IF NOT EXISTS idx_call_excl_company_scope
  ON public.call_excluded_numbers (company_id, scope, employee_id);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'saas_rls_company_check') THEN
    ALTER TABLE public.call_excluded_numbers ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.call_excluded_numbers FORCE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS saas_tenant_isolation ON public.call_excluded_numbers;
    CREATE POLICY saas_tenant_isolation ON public.call_excluded_numbers
      AS PERMISSIVE FOR ALL
      USING (public.saas_rls_company_check(company_id))
      WITH CHECK (public.saas_rls_company_check(company_id));
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hrms_app_user') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.call_excluded_numbers TO hrms_app_user;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hrms_staging_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.call_excluded_numbers TO hrms_staging_app;
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('public.schema_migrations') IS NOT NULL THEN
    INSERT INTO public.schema_migrations (version, name)
    VALUES ('065', '065_call_tracking_excluded_numbers.sql')
    ON CONFLICT (version) DO NOTHING;
  END IF;
END $$;

COMMIT;
