-- ============================================================================
-- Migration 062: Call Tracking Part C — Top Caller Ranking (Additive Only)
--
-- STRICT SAFETY GUARANTEES:
-- - Creates ONLY 1 new table: public.call_ranking_settings
-- - ZERO drops, ZERO renames, ZERO ALTER TABLE on any existing table.
-- - Ranking feature starts OFF (enabled = FALSE) by default for every company.
-- - Default min_duration_seconds = 10 (editable by CEO).
-- - Default exclude_repeat_same_day = TRUE (ignore repeated calls to the same
--   number on the same IST day).
-- - Default employee_visibility = 'own_only' (CEO can switch to 'full_ranking').
-- - Enforces company_id + ENABLE/FORCE ROW LEVEL SECURITY + app grants.
-- ============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.call_ranking_settings (
  company_id              TEXT PRIMARY KEY REFERENCES public.companies(id) ON DELETE RESTRICT,
  enabled                 BOOLEAN NOT NULL DEFAULT FALSE,
  min_duration_seconds    INTEGER NOT NULL DEFAULT 10
                          CHECK (min_duration_seconds >= 0 AND min_duration_seconds <= 3600),
  exclude_repeat_same_day BOOLEAN NOT NULL DEFAULT TRUE,
  employee_visibility     TEXT NOT NULL DEFAULT 'own_only'
                          CHECK (employee_visibility IN ('full_ranking', 'own_only')),
  updated_by_user_id      UUID,
  updated_by_name         TEXT,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'saas_rls_company_check') THEN
    ALTER TABLE public.call_ranking_settings ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.call_ranking_settings FORCE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS saas_tenant_isolation ON public.call_ranking_settings;
    CREATE POLICY saas_tenant_isolation ON public.call_ranking_settings
      AS PERMISSIVE FOR ALL
      USING (public.saas_rls_company_check(company_id))
      WITH CHECK (public.saas_rls_company_check(company_id));
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hrms_app_user') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.call_ranking_settings TO hrms_app_user;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hrms_staging_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.call_ranking_settings TO hrms_staging_app;
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('public.schema_migrations') IS NOT NULL THEN
    INSERT INTO public.schema_migrations (version, name)
    VALUES ('062', '062_call_tracking_top_caller_ranking.sql')
    ON CONFLICT (version) DO NOTHING;
  END IF;
END $$;

COMMIT;
