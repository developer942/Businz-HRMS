-- ============================================================================
-- Migration 068: Biometric (ADMS) Multi-Company SaaS Module & Super Admin
--                Serial Release Audit
-- BUSINZ Enterprise HRMS
--
-- Strictly additive migration (single transaction with 5s lock timeout):
-- 1. Registers opt-in module 'biometric_adms' ('Biometric (ADMS)') in
--    public.modules_catalog (OFF by default for ALL plans & ALL companies,
--    including existing/grandfathered tenants, until Super Admin enables it).
-- 2. Adds nullable serial-release audit columns (released_at, released_by,
--    release_reason) to public.biometric_adms_devices and converts the serial
--    unique index to a partial unique index WHERE released_at IS NULL so
--    Super Admin can release/move a machine while keeping all historical
--    punches strictly with the previous company.
-- 3. Adds public.biometric_adms_serial_releases (Super Admin-only RLS audit
--    table logging who released each serial number, when, from which company,
--    and why).
-- 4. Updates public.lookup_biometric_adms_device(TEXT) to ignore released
--    devices (released_at IS NULL), preserving fixed search_path & restricted
--    app-role execution.
-- 5. Extends public.biometric_adms_security_alerts.alert_type to allow
--    'MODULE_DISABLED' when a machine pushes while its company's module is OFF.
-- ============================================================================

BEGIN;
SET LOCAL lock_timeout = '5s';

-- ----------------------------------------------------------------------------
-- 1. Add serial-release audit columns to public.biometric_adms_devices
-- ----------------------------------------------------------------------------
ALTER TABLE public.biometric_adms_devices
  ADD COLUMN IF NOT EXISTS released_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS released_by TEXT,
  ADD COLUMN IF NOT EXISTS release_reason TEXT;

-- Replace full unique serial index with active-only partial unique index so
-- released serials keep historical company ownership intact while allowing
-- re-registration by another company after Super Admin releases the serial.
DROP INDEX IF EXISTS public.uq_biometric_adms_devices_serial_upper;

CREATE UNIQUE INDEX IF NOT EXISTS uq_biometric_adms_devices_active_serial_upper
  ON public.biometric_adms_devices (UPPER(TRIM(serial_number)))
  WHERE released_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_biometric_adms_devices_released_at
  ON public.biometric_adms_devices (released_at)
  WHERE released_at IS NULL;

-- ----------------------------------------------------------------------------
-- 2. Extend public.biometric_adms_security_alerts.alert_type with MODULE_DISABLED
-- ----------------------------------------------------------------------------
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
    CHECK (alert_type IN (
      'UNKNOWN_SERIAL',
      'DISABLED_DEVICE',
      'IP_NOT_ALLOWED',
      'MODULE_DISABLED'
    ));
END $$;

-- ----------------------------------------------------------------------------
-- 3. Super Admin Serial Release Audit Log Table
--    Strictly restricted to Platform Super Admin via FORCE RLS.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.biometric_adms_serial_releases (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  device_id           UUID REFERENCES public.biometric_adms_devices(id) ON DELETE SET NULL,
  serial_number       TEXT NOT NULL,
  device_name         TEXT NOT NULL,
  previous_company_id TEXT NOT NULL,
  released_by         TEXT NOT NULL,
  released_by_user_id TEXT,
  release_reason      TEXT NOT NULL,
  released_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_biometric_adms_serial_releases_time
  ON public.biometric_adms_serial_releases (released_at DESC);

CREATE INDEX IF NOT EXISTS idx_biometric_adms_serial_releases_serial
  ON public.biometric_adms_serial_releases (UPPER(TRIM(serial_number)), released_at DESC);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'is_platform_super_admin_tx') THEN
    ALTER TABLE public.biometric_adms_serial_releases ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.biometric_adms_serial_releases FORCE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS saas_platform_super_admin_only ON public.biometric_adms_serial_releases;
    CREATE POLICY saas_platform_super_admin_only ON public.biometric_adms_serial_releases
      AS PERMISSIVE FOR ALL
      USING (public.is_platform_super_admin_tx())
      WITH CHECK (public.is_platform_super_admin_tx());
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hrms_app_user') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.biometric_adms_serial_releases TO hrms_app_user;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hrms_staging_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.biometric_adms_serial_releases TO hrms_staging_app;
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 4. Update narrow SECURITY DEFINER device lookup to exclude released devices
-- ----------------------------------------------------------------------------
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
    AND d.released_at IS NULL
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

-- ----------------------------------------------------------------------------
-- 5. Register 'biometric_adms' in public.modules_catalog (OFF by default!)
--    Intentionally NOT enabled in plan_module_mappings or
--    company_module_entitlements so ALL companies (Basic, Standard, Advanced,
--    Custom, and Legacy/VRM) start with Biometric (ADMS) OFF until Super Admin
--    explicitly enables it.
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.modules_catalog') IS NOT NULL THEN
    INSERT INTO public.modules_catalog (
      module_key,
      display_name,
      category,
      description,
      is_core,
      depends_on,
      sort_order,
      is_active
    )
    VALUES (
      'biometric_adms',
      'Biometric (ADMS)',
      'Time & Attendance',
      'Direct eSSL/ZKTeco ADMS cloud push biometric attendance integration, employee mapping, and HR punch review',
      FALSE,
      ARRAY['employees', 'attendance'],
      33,
      TRUE
    )
    ON CONFLICT (module_key) DO UPDATE SET
      display_name = EXCLUDED.display_name,
      category     = EXCLUDED.category,
      description  = EXCLUDED.description,
      is_core      = FALSE,
      depends_on   = EXCLUDED.depends_on,
      sort_order   = EXCLUDED.sort_order,
      is_active    = TRUE;
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('public.schema_migrations') IS NOT NULL THEN
    INSERT INTO public.schema_migrations (version, name)
    VALUES ('068', '068_biometric_adms_saas_and_serial_release.sql')
    ON CONFLICT (version) DO NOTHING;
  END IF;
END $$;

COMMIT;
