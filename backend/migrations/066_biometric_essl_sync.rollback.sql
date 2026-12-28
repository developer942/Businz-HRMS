-- ============================================================================
-- Rollback for Migration 066: eSSL eTimeTrackLite Biometric Sync
-- Safe rollback: removes only the objects introduced by Migration 066.
-- Does NOT modify or delete any pre-existing attendance_records rows.
-- ============================================================================

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION IF EXISTS public.lookup_biometric_sync_key_company(TEXT);

DROP TABLE IF EXISTS public.attendance_source_reviews;
DROP TABLE IF EXISTS public.biometric_raw_punches;
DROP TABLE IF EXISTS public.biometric_employee_mappings;
DROP TABLE IF EXISTS public.biometric_sync_settings;
DROP TABLE IF EXISTS public.biometric_sync_keys;

ALTER TABLE public.attendance_punch_events
  DROP COLUMN IF EXISTS punch_source;

ALTER TABLE public.attendance_records
  DROP COLUMN IF EXISTS check_out_provisional,
  DROP COLUMN IF EXISTS check_out_source,
  DROP COLUMN IF EXISTS check_in_source;

DO $$
BEGIN
  IF to_regclass('public.schema_migrations') IS NOT NULL THEN
    DELETE FROM public.schema_migrations WHERE version = '066';
  END IF;
END $$;

COMMIT;
