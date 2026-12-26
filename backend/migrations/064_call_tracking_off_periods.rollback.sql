-- ============================================================================
-- Rollback SQL for Migration 064 (Call Tracking OFF Periods)
--
-- Removes ONLY public.call_tracking_off_periods and the '064' migration marker.
-- ZERO impact on call_logs, call_consents, call_recordings, or existing tables.
-- ============================================================================

BEGIN;

DROP TABLE IF EXISTS public.call_tracking_off_periods;

DO $$
BEGIN
  IF to_regclass('public.schema_migrations') IS NOT NULL THEN
    DELETE FROM public.schema_migrations WHERE version = '064';
  END IF;
END $$;

COMMIT;
