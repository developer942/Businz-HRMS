-- ============================================================================
-- Rollback SQL for Migration 063 (Call Tracking Part D — Call Recording Sync)
--
-- Removes ONLY the 4 recording tables created by migration 063 and the '063'
-- migration marker.
-- ZERO impact on call_logs, call_devices, call_consents, call_notes,
-- call_settings, daily reports, ranking, CRM leads, employees, attendance,
-- leave, or payroll tables.
-- ============================================================================

BEGIN;

DROP TABLE IF EXISTS public.call_recording_access_logs;
DROP TABLE IF EXISTS public.call_recordings;
DROP TABLE IF EXISTS public.call_recording_consents;
DROP TABLE IF EXISTS public.call_recording_settings;

DO $$
BEGIN
  IF to_regclass('public.schema_migrations') IS NOT NULL THEN
    DELETE FROM public.schema_migrations WHERE version = '063';
  END IF;
END $$;

COMMIT;
