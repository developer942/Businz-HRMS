-- ============================================================================
-- Migration 067: eSSL / ZKTeco ADMS Direct Push Receiver
-- BUSINZ Enterprise HRMS
--
-- Strictly additive migration (reuses Migration 066 tables & rules):
-- - Adds 3 tables:
--     1. public.biometric_adms_devices          (tenant-isolated with FORCE RLS)
--     2. public.biometric_adms_parse_errors     (tenant-isolated with FORCE RLS;
--                                                stores damaged ATTLOG lines for HR
--                                                without blocking good punches)
--     3. public.biometric_adms_security_alerts  (unknown/disabled/IP-blocked hits;
--                                                never stores templates/photos)
-- - Adds ADMS dedupe unique partial index on public.biometric_raw_punches:
--     (company_id, device_id, LOWER(TRIM(biometric_code)), punch_time)
--     WHERE source = 'adms'
-- - Extends public.attendance_source_reviews.review_reason_code check constraint
--   additively to support CHECK_MACHINE_CLOCK (future or > 30 days old punches).
-- - Adds 1 narrow SECURITY DEFINER device lookup function with fixed search_path
--   and execute restricted strictly to app role(s) (revoked from PUBLIC):
--     public.lookup_biometric_adms_device(p_serial TEXT)
-- ============================================================================

BEGIN;
SET LOCAL lock_timeout = '5s';

-- ----------------------------------------------------------------------------
-- 1. public.biometric_adms_devices
--    Each device serial belongs globally to strictly ONE company.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.biometric_adms_devices (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id            TEXT NOT NULL,
  serial_number         TEXT NOT NULL,
  device_name           TEXT NOT NULL,
  device_model          TEXT NOT NULL DEFAULT 'eSSL AiFace Uranus',
  is_enabled            BOOLEAN NOT NULL DEFAULT TRUE,
  allowed_ips           TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  last_contact_at       TIMESTAMPTZ,
  last_punch_at         TIMESTAMPTZ,
  last_ip               TEXT,
  last_stamp            TEXT,
  last_error            TEXT,
  last_error_at         TIMESTAMPTZ,
  clock_warning_message TEXT,
  clock_warning_at      TIMESTAMPTZ,
  last_alert_sent_at    TIMESTAMPTZ,
  created_by            TEXT,
  updated_by            TEXT,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Global case-insensitive uniqueness on serial_number (1 serial -> strictly 1 company)
CREATE UNIQUE INDEX IF NOT EXISTS uq_biometric_adms_devices_serial_upper
  ON public.biometric_adms_devices (UPPER(TRIM(serial_number)));

CREATE INDEX IF NOT EXISTS idx_biometric_adms_devices_company_created
  ON public.biometric_adms_devices (company_id, created_at DESC);

-- ----------------------------------------------------------------------------
-- 2. public.biometric_adms_parse_errors
--    Records damaged ATTLOG punch lines for HR visibility while allowing good
--    lines in the same upload to succeed and preventing the machine from stalling.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.biometric_adms_parse_errors (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id     TEXT NOT NULL,
  device_id      UUID REFERENCES public.biometric_adms_devices(id) ON DELETE CASCADE,
  serial_number  TEXT NOT NULL,
  line_number    INTEGER NOT NULL DEFAULT 1,
  error_reason   TEXT NOT NULL,
  line_snippet   TEXT NOT NULL, -- Sanitized printable snippet capped at 200 chars (never templates/photos)
  received_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_biometric_adms_parse_errors_company_time
  ON public.biometric_adms_parse_errors (company_id, received_at DESC);

-- ----------------------------------------------------------------------------
-- 3. public.biometric_adms_security_alerts
--    Tracks unknown-serial, disabled-device, and IP-blocked ADMS attempts.
--    NEVER stores payload bodies, biometric templates, or photos.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.biometric_adms_security_alerts (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id     TEXT, -- NULL when serial is unknown to all companies
  serial_number  TEXT NOT NULL,
  alert_type     TEXT NOT NULL
                 CHECK (alert_type IN ('UNKNOWN_SERIAL', 'DISABLED_DEVICE', 'IP_NOT_ALLOWED')),
  source_ip      TEXT NOT NULL,
  endpoint       TEXT NOT NULL,
  hit_count      INTEGER NOT NULL DEFAULT 1 CHECK (hit_count >= 1),
  first_seen_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_biometric_adms_sec_alert UNIQUE (serial_number, alert_type, source_ip)
);

CREATE INDEX IF NOT EXISTS idx_biometric_adms_sec_alerts_company_time
  ON public.biometric_adms_security_alerts (company_id, last_seen_at DESC);

-- ----------------------------------------------------------------------------
-- 4. ADMS Deduplication Index on public.biometric_raw_punches
--    ADMS punches may not include a device log ID, so deduplicate strictly by
--    (company_id, device_id, LOWER(TRIM(biometric_code)), punch_time) for ADMS.
-- ----------------------------------------------------------------------------
CREATE UNIQUE INDEX IF NOT EXISTS uq_biometric_raw_punches_adms_dedupe
  ON public.biometric_raw_punches (company_id, device_id, LOWER(TRIM(biometric_code)), punch_time)
  WHERE source = 'adms';

-- ----------------------------------------------------------------------------
-- 5. Extend public.attendance_source_reviews.review_reason_code additively
--    to include CHECK_MACHINE_CLOCK (future or > 30 days old punches).
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_conname TEXT;
BEGIN
  SELECT conname INTO v_conname
  FROM pg_constraint
  WHERE conrelid = 'public.attendance_source_reviews'::regclass
    AND contype = 'c'
    AND pg_get_constraintdef(oid) LIKE '%review_reason_code%'
  LIMIT 1;

  IF v_conname IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.attendance_source_reviews DROP CONSTRAINT %I', v_conname);
  END IF;

  ALTER TABLE public.attendance_source_reviews
    ADD CONSTRAINT chk_attendance_source_reviews_reason_code
    CHECK (review_reason_code IN (
      'SOURCE_NOT_ALLOWED',
      'NON_WORKING_DAY_LEAVE',
      'NON_WORKING_DAY_HOLIDAY',
      'NON_WORKING_DAY_WEEK_OFF',
      'CHECK_MACHINE_CLOCK'
    ));
END $$;

-- ----------------------------------------------------------------------------
-- 6. Enforce ENABLE + FORCE ROW LEVEL SECURITY + app grants on tenant tables
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_tbl TEXT;
  v_tables TEXT[] := ARRAY[
    'biometric_adms_devices',
    'biometric_adms_parse_errors'
  ];
BEGIN
  FOREACH v_tbl IN ARRAY v_tables LOOP
    IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'saas_rls_company_check') THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', v_tbl);
      EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', v_tbl);
      EXECUTE format('DROP POLICY IF EXISTS saas_tenant_isolation ON public.%I', v_tbl);
      EXECUTE format(
        'CREATE POLICY saas_tenant_isolation ON public.%I AS PERMISSIVE FOR ALL '
        'USING (public.saas_rls_company_check(company_id)) '
        'WITH CHECK (public.saas_rls_company_check(company_id))',
        v_tbl
      );
    END IF;

    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hrms_app_user') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO hrms_app_user', v_tbl);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hrms_staging_app') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO hrms_staging_app', v_tbl);
    END IF;
  END LOOP;

  -- Security alerts table: RLS scoped to matching company_id OR super admin
  IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'saas_rls_company_check') THEN
    ALTER TABLE public.biometric_adms_security_alerts ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.biometric_adms_security_alerts FORCE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS saas_tenant_isolation ON public.biometric_adms_security_alerts;
    CREATE POLICY saas_tenant_isolation ON public.biometric_adms_security_alerts
      AS PERMISSIVE FOR ALL
      USING (
        public.is_platform_super_admin_tx()
        OR (
          company_id IS NOT NULL
          AND public.saas_rls_company_check(company_id)
        )
      )
      WITH CHECK (
        public.is_platform_super_admin_tx()
        OR (
          company_id IS NOT NULL
          AND public.saas_rls_company_check(company_id)
        )
      );
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hrms_app_user') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.biometric_adms_security_alerts TO hrms_app_user;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hrms_staging_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.biometric_adms_security_alerts TO hrms_staging_app;
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 7. Narrow SECURITY DEFINER Functions (fixed search_path, app role only!)
--    a) lookup_biometric_adms_device(p_serial): resolves registered device ->
--       company_id without exposing any other company data.
--    b) record_biometric_adms_security_alert(...): records unknown/disabled/
--       IP-blocked attempt cleanly without letting callers read other tenants.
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
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.record_biometric_adms_security_alert(
  p_company_id    TEXT,
  p_serial_number TEXT,
  p_alert_type    TEXT,
  p_source_ip     TEXT,
  p_endpoint      TEXT
)
RETURNS VOID
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  INSERT INTO public.biometric_adms_security_alerts (
    company_id, serial_number, alert_type, source_ip, endpoint, hit_count, first_seen_at, last_seen_at
  ) VALUES (
    p_company_id,
    UPPER(TRIM(COALESCE(p_serial_number, 'UNKNOWN'))),
    p_alert_type,
    LEFT(COALESCE(p_source_ip, 'unknown'), 64),
    LEFT(COALESCE(p_endpoint, '/iclock'), 64),
    1,
    NOW(),
    NOW()
  )
  ON CONFLICT (serial_number, alert_type, source_ip)
  DO UPDATE SET
    company_id   = COALESCE(EXCLUDED.company_id, public.biometric_adms_security_alerts.company_id),
    endpoint     = EXCLUDED.endpoint,
    hit_count    = public.biometric_adms_security_alerts.hit_count + 1,
    last_seen_at = NOW();
$$;

REVOKE ALL ON FUNCTION public.lookup_biometric_adms_device(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.record_biometric_adms_security_alert(TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hrms_app_user') THEN
    GRANT EXECUTE ON FUNCTION public.lookup_biometric_adms_device(TEXT) TO hrms_app_user;
    GRANT EXECUTE ON FUNCTION public.record_biometric_adms_security_alert(TEXT, TEXT, TEXT, TEXT, TEXT) TO hrms_app_user;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hrms_staging_app') THEN
    GRANT EXECUTE ON FUNCTION public.lookup_biometric_adms_device(TEXT) TO hrms_staging_app;
    GRANT EXECUTE ON FUNCTION public.record_biometric_adms_security_alert(TEXT, TEXT, TEXT, TEXT, TEXT) TO hrms_staging_app;
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('public.schema_migrations') IS NOT NULL THEN
    INSERT INTO public.schema_migrations (version, name)
    VALUES ('067', '067_biometric_adms_devices.sql')
    ON CONFLICT (version) DO NOTHING;
  END IF;
END $$;

COMMIT;
