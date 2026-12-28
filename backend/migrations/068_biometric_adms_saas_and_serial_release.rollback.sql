-- ============================================================================
-- Rollback for Migration 068: Biometric (ADMS) Multi-Company SaaS Module &
--                             Serial Release Audit
--
-- WARNING:
-- - Run ONLY AFTER switching application code back and confirming HRMS works.
-- - Permanently deletes serial release audit history and removes the
--   'biometric_adms' module catalog & entitlement rows.
-- - Does NOT touch existing HRMS employees, attendance records, or mobile punches.
-- ============================================================================

BEGIN;
SET LOCAL lock_timeout = '5s';

-- 1. Remove serial release audit table
DROP TABLE IF EXISTS public.biometric_adms_serial_releases CASCADE;

-- 2. Remove released device archive rows (if any) before restoring full unique index
DELETE FROM public.biometric_adms_devices WHERE released_at IS NOT NULL;

DROP INDEX IF EXISTS public.uq_biometric_adms_devices_active_serial_upper;
DROP INDEX IF EXISTS public.idx_biometric_adms_devices_released_at;

ALTER TABLE public.biometric_adms_devices
  DROP COLUMN IF EXISTS released_at,
  DROP COLUMN IF EXISTS released_by,
  DROP COLUMN IF EXISTS release_reason;

CREATE UNIQUE INDEX IF NOT EXISTS uq_biometric_adms_devices_serial_upper
  ON public.biometric_adms_devices (UPPER(TRIM(serial_number)));

-- 3. Restore lookup_biometric_adms_device to Migration 067 definition
CREATE OR REPLACE FUNCTION public.lookup_biometric_adms_device(p_serial TEXT)
RETURNS TABLE (
  device_id     UUID,
  company_id    TEXT,
  serial_number TEXT,
  device_name   TEXT,
  is_enabled    BOOLEAN,
  allowed_ips   TEXT[]
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT
    d.id AS device_id,
    d.company_id,
    d.serial_number,
    d.device_name,
    d.is_enabled,
    d.allowed_ips
  FROM public.biometric_adms_devices d
  WHERE UPPER(TRIM(d.serial_number)) = UPPER(TRIM(p_serial))
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.lookup_biometric_adms_device(TEXT) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hrms_app_user') THEN
    GRANT EXECUTE ON FUNCTION public.lookup_biometric_adms_device(TEXT) TO hrms_app_user;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hrms_staging_app') THEN
    GRANT EXECUTE ON FUNCTION public.lookup_biometric_adms_device(TEXT) TO hrms_staging_app;
  END IF;
END $$;

-- 4. Restore security alerts alert_type check constraint
DELETE FROM public.biometric_adms_security_alerts WHERE alert_type = 'MODULE_DISABLED';

DO $$
DECLARE
  v_conname TEXT;
BEGIN
  SELECT conname INTO v_conname
  FROM pg_constraint
  WHERE conrelid = 'public.biometric_adms_security_alerts'::regclass
    AND contype = 'c'
    AND pg_get_constraintdef(oid) LIKE '%alert_type%'
  LIMIT 1;

  IF v_conname IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.biometric_adms_security_alerts DROP CONSTRAINT %I', v_conname);
  END IF;

  ALTER TABLE public.biometric_adms_security_alerts
    ADD CONSTRAINT chk_biometric_adms_security_alerts_type
    CHECK (alert_type IN ('UNKNOWN_SERIAL', 'DISABLED_DEVICE', 'IP_NOT_ALLOWED'));
END $$;

-- 5. Remove 'biometric_adms' entitlements, plan mappings, and catalog row
DO $$
BEGIN
  IF to_regclass('public.company_module_entitlements') IS NOT NULL THEN
    DELETE FROM public.company_module_entitlements WHERE module_key = 'biometric_adms';
  END IF;
  IF to_regclass('public.plan_module_mappings') IS NOT NULL THEN
    DELETE FROM public.plan_module_mappings WHERE module_key = 'biometric_adms';
  END IF;
  IF to_regclass('public.modules_catalog') IS NOT NULL THEN
    DELETE FROM public.modules_catalog WHERE module_key = 'biometric_adms';
  END IF;
  IF to_regclass('public.schema_migrations') IS NOT NULL THEN
    DELETE FROM public.schema_migrations WHERE version = '068';
  END IF;
END $$;

COMMIT;
