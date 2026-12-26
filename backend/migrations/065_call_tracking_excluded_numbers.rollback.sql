-- ============================================================================
-- Rollback SQL for Migration 065 (Call Tracking Excluded Numbers)
--
-- Removes ONLY public.call_excluded_numbers and the '065' migration marker.
-- ZERO impact on call_logs, call_recordings, or any existing tables.
-- ============================================================================

BEGIN;

DROP TABLE IF EXISTS public.call_excluded_numbers;

DO $$
BEGIN
  IF to_regclass('public.schema_migrations') IS NOT NULL THEN
    DELETE FROM public.schema_migrations WHERE version = '065';
  END IF;
END $$;

COMMIT;
