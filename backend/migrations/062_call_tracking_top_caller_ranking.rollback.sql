-- ============================================================================
-- Rollback SQL for Migration 062 (Call Tracking Part C — Top Caller Ranking)
--
-- Removes ONLY public.call_ranking_settings and the '062' migration marker.
-- ZERO impact on call_logs, call_settings, daily reports, CRM leads,
-- employees, attendance, leave, or payroll tables.
-- ============================================================================

BEGIN;

DROP TABLE IF EXISTS public.call_ranking_settings;

DO $$
BEGIN
  IF to_regclass('public.schema_migrations') IS NOT NULL THEN
    DELETE FROM public.schema_migrations WHERE version = '062';
  END IF;
END $$;

COMMIT;
