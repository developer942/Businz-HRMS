-- ============================================================================
-- Rollback SQL for Migration 061 (Call Tracking Part B — Daily Summary Report)
--
-- Removes ONLY the 2 new tables created by Migration 061 and the '061'
-- migration marker. ZERO impact on call_logs, call_settings, CRM leads,
-- notifications, tasks, employees, attendance, leave, or payroll tables.
-- ============================================================================

BEGIN;

DROP TABLE IF EXISTS public.call_daily_report_runs;
DROP TABLE IF EXISTS public.call_daily_report_settings;

DO $$
BEGIN
  IF to_regclass('public.schema_migrations') IS NOT NULL THEN
    DELETE FROM public.schema_migrations WHERE version = '061';
  END IF;
END $$;

COMMIT;
