-- ============================================================================
-- Migration 064: Call Tracking OFF Periods & Manager Alert Audit (Additive Only)
--
-- STRICT SAFETY GUARANTEES:
-- - Creates ONLY 1 new table: public.call_tracking_off_periods
-- - ZERO drops, ZERO renames, ZERO ALTER TABLE on any existing table.
-- - Records ONLY when an employee stopped and restarted Call Tracking so
--   Managers are notified and OFF periods appear in Dashboard & Daily Report.
-- - Calls made during any OFF period are NEVER collected or shown.
-- - Enforces company_id + ENABLE/FORCE ROW LEVEL SECURITY + app role grants.
-- ============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.call_tracking_off_periods (
  id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id              TEXT NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  employee_id             UUID NOT NULL REFERENCES public.employees(id) ON DELETE RESTRICT,
  stopped_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  restarted_at            TIMESTAMPTZ,
  reason                  TEXT,
  stop_notification_id    UUID,
  restart_notification_id UUID,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_call_off_periods_window CHECK (restarted_at IS NULL OR restarted_at >= stopped_at)
);

-- At most one open (currently OFF) period per employee per company
CREATE UNIQUE INDEX IF NOT EXISTS uq_call_off_periods_one_open
  ON public.call_tracking_off_periods (company_id, employee_id)
  WHERE restarted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_call_off_periods_company_stopped
  ON public.call_tracking_off_periods (company_id, stopped_at DESC);

CREATE INDEX IF NOT EXISTS idx_call_off_periods_company_emp_stopped
  ON public.call_tracking_off_periods (company_id, employee_id, stopped_at DESC);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'saas_rls_company_check') THEN
    ALTER TABLE public.call_tracking_off_periods ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.call_tracking_off_periods FORCE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS saas_tenant_isolation ON public.call_tracking_off_periods;
    CREATE POLICY saas_tenant_isolation ON public.call_tracking_off_periods
      AS PERMISSIVE FOR ALL
      USING (public.saas_rls_company_check(company_id))
      WITH CHECK (public.saas_rls_company_check(company_id));
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hrms_app_user') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.call_tracking_off_periods TO hrms_app_user;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hrms_staging_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.call_tracking_off_periods TO hrms_staging_app;
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('public.schema_migrations') IS NOT NULL THEN
    INSERT INTO public.schema_migrations (version, name)
    VALUES ('064', '064_call_tracking_off_periods.sql')
    ON CONFLICT (version) DO NOTHING;
  END IF;
END $$;

COMMIT;
