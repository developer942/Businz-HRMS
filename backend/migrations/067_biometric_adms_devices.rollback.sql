-- ============================================================================
-- Rollback for Migration 067: eSSL / ZKTeco ADMS Direct Push Receiver
-- Safe rollback: removes only objects introduced by Migration 067.
-- Preserves all Migration 066 tables and existing attendance records.
-- ============================================================================

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION IF EXISTS public.record_biometric_adms_security_alert(TEXT, TEXT, TEXT, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.lookup_biometric_adms_device(TEXT);

DROP INDEX IF EXISTS public.uq_biometric_raw_punches_adms_dedupe;

DROP TABLE IF EXISTS public.biometric_adms_security_alerts;
DROP TABLE IF EXISTS public.biometric_adms_parse_errors;
DROP TABLE IF EXISTS public.biometric_adms_devices;

DO $$
DECLARE
  v_conname TEXT;
BEGIN
  IF to_regclass('public.attendance_source_reviews') IS NOT NULL THEN
    SELECT conname INTO v_conname
    FROM pg_constraint
    WHERE conrelid = 'public.attendance_source_reviews'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%review_reason_code%'
    LIMIT 1;
    IF v_conname IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.attendance_source_reviews DROP CONSTRAINT %I', v_conname);
    END IF;
    -- Restore original 066 check constraint only if no CHECK_MACHINE_CLOCK rows remain
    IF NOT EXISTS (
      SELECT 1 FROM public.attendance_source_reviews WHERE review_reason_code = 'CHECK_MACHINE_CLOCK'
    ) THEN
      ALTER TABLE public.attendance_source_reviews
        ADD CONSTRAINT chk_attendance_source_reviews_reason_code
        CHECK (review_reason_code IN (
          'SOURCE_NOT_ALLOWED',
          'NON_WORKING_DAY_LEAVE',
          'NON_WORKING_DAY_HOLIDAY',
          'NON_WORKING_DAY_WEEK_OFF'
        ));
    END IF;
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('public.schema_migrations') IS NOT NULL THEN
    DELETE FROM public.schema_migrations WHERE version = '067';
  END IF;
END $$;

COMMIT;
