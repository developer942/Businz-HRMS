-- ============================================================================
-- Migration 061: Call Tracking Part B — Daily Summary Report (Additive Only)
--
-- STRICT SAFETY GUARANTEES:
-- - Creates ONLY 2 new tables:
--     1. public.call_daily_report_settings
--     2. public.call_daily_report_runs
-- - ZERO drops, ZERO renames, ZERO ALTER TABLE on any existing table.
-- - Both Notification and Email switches default to FALSE (OFF) for every
--   company until the Company CEO explicitly turns them ON.
-- - Default send time is 19:00 (7:00 PM IST), editable by CEO.
-- - Enforces UNIQUE (company_id, report_date, recipient_employee_id, channel)
--   so the same daily report can NEVER be sent twice even after a server
--   restart or concurrent instances.
-- - Enforces company_id + ENABLE/FORCE ROW LEVEL SECURITY + app grants.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. call_daily_report_settings: Per-company Daily Call Report configuration
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.call_daily_report_settings (
  company_id         TEXT PRIMARY KEY REFERENCES public.companies(id) ON DELETE RESTRICT,
  notify_enabled     BOOLEAN NOT NULL DEFAULT FALSE,
  email_enabled      BOOLEAN NOT NULL DEFAULT FALSE,
  send_time_ist      TEXT NOT NULL DEFAULT '19:00'
                     CHECK (send_time_ist ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  updated_by_user_id UUID,
  updated_by_name    TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ----------------------------------------------------------------------------
-- 2. call_daily_report_runs: Idempotent delivery lock & audit history
--    summary_json stores aggregate counts & employee names ONLY — NEVER phone numbers.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.call_daily_report_runs (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id            TEXT NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  report_date           DATE NOT NULL,
  recipient_employee_id UUID NOT NULL REFERENCES public.employees(id) ON DELETE RESTRICT,
  recipient_role        TEXT NOT NULL CHECK (recipient_role IN ('CEO', 'Manager')),
  recipient_name        TEXT NOT NULL DEFAULT '',
  recipient_email       TEXT,
  scope_type            TEXT NOT NULL CHECK (scope_type IN ('company', 'team')),
  channel               TEXT NOT NULL CHECK (channel IN ('notification', 'email')),
  status                TEXT NOT NULL DEFAULT 'pending'
                        CHECK (status IN ('pending', 'sent', 'captured_local', 'skipped_outbound_disabled', 'failed')),
  triggered_by          TEXT NOT NULL DEFAULT 'scheduler',
  summary_json          JSONB NOT NULL DEFAULT '{}'::jsonb,
  error_message         TEXT,
  sent_at               TIMESTAMPTZ,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- Hard idempotency lock: prevents duplicate sends even across restarts
  CONSTRAINT uq_call_daily_report_once
    UNIQUE (company_id, report_date, recipient_employee_id, channel)
);

CREATE INDEX IF NOT EXISTS idx_call_daily_report_runs_company_date
  ON public.call_daily_report_runs (company_id, report_date DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_call_daily_report_runs_company_status
  ON public.call_daily_report_runs (company_id, status, created_at DESC);

-- ----------------------------------------------------------------------------
-- 3. Enforce ENABLE + FORCE ROW LEVEL SECURITY + app grants on both tables
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_tbl TEXT;
  v_tables TEXT[] := ARRAY[
    'call_daily_report_settings',
    'call_daily_report_runs'
  ];
BEGIN
  FOREACH v_tbl IN ARRAY v_tables LOOP
    IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'saas_rls_company_check') THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', v_tbl);
      EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', v_tbl);
      EXECUTE format('DROP POLICY IF EXISTS saas_tenant_isolation ON public.%I', v_tbl);
      EXECUTE format(
        'CREATE POLICY saas_tenant_isolation ON public.%I AS PERMISSIVE FOR ALL '
        'USING (public.saas_rls_company_check(company_id)) '
        'WITH CHECK (public.saas_rls_company_check(company_id))',
        v_tbl
      );
    END IF;

    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hrms_app_user') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO hrms_app_user', v_tbl);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hrms_staging_app') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO hrms_staging_app', v_tbl);
    END IF;
  END LOOP;
END $$;

DO $$
BEGIN
  IF to_regclass('public.schema_migrations') IS NOT NULL THEN
    INSERT INTO public.schema_migrations (version, name)
    VALUES ('061', '061_call_tracking_daily_report.sql')
    ON CONFLICT (version) DO NOTHING;
  END IF;
END $$;

COMMIT;
