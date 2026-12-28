-- ============================================================================
-- Migration 066: eSSL eTimeTrackLite Biometric Sync & Mobile Coexistence
-- BUSINZ Enterprise HRMS
--
-- Strictly additive migration:
-- - Adds 5 tenant-isolated tables with ENABLE + FORCE ROW LEVEL SECURITY:
--     1. public.biometric_sync_keys          (1 active >=32-byte key hash/company)
--     2. public.biometric_sync_settings      (sync start date, double-tap gap, status)
--     3. public.biometric_employee_mappings  (biometric code <-> employee + source policy)
--     4. public.biometric_raw_punches        (deduped raw punches with audit status)
--     5. public.attendance_source_reviews    (HR review queue for disallowed/non-working punches)
-- - Adds 1 narrow SECURITY DEFINER function with fixed search_path and execute
--   restricted strictly to app role(s) (revoked from PUBLIC):
--     public.lookup_biometric_sync_key_company(p_key_hash TEXT)
-- - Adds nullable/defaulted source columns to attendance_records and
--   attendance_punch_events without modifying or deleting any existing rows.
-- ============================================================================

BEGIN;
SET LOCAL lock_timeout = '5s';

-- ----------------------------------------------------------------------------
-- 1. public.biometric_sync_keys
--    Stores SHA-256 hash only (never plaintext). Enforces 1 active key/company.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.biometric_sync_keys (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  TEXT NOT NULL,
  key_hash    TEXT NOT NULL UNIQUE,
  key_prefix  TEXT NOT NULL,
  label       TEXT NOT NULL DEFAULT 'eTimeTrackLite Office Sync',
  is_active   BOOLEAN NOT NULL DEFAULT TRUE,
  created_by  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_used_at TIMESTAMPTZ,
  revoked_at  TIMESTAMPTZ,
  revoked_by  TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_biometric_sync_keys_active_company
  ON public.biometric_sync_keys (company_id)
  WHERE is_active = TRUE AND revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_biometric_sync_keys_company_created
  ON public.biometric_sync_keys (company_id, created_at DESC);

-- ----------------------------------------------------------------------------
-- 2. public.biometric_sync_settings
--    Per-company sync start date, double-tap gap, and latest sync telemetry.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.biometric_sync_settings (
  company_id            TEXT PRIMARY KEY,
  sync_start_date       DATE NOT NULL DEFAULT ((NOW() AT TIME ZONE 'Asia/Kolkata')::date),
  double_tap_gap_minutes INTEGER NOT NULL DEFAULT 2
                        CHECK (double_tap_gap_minutes >= 0 AND double_tap_gap_minutes <= 60),
  is_enabled            BOOLEAN NOT NULL DEFAULT TRUE,
  last_sync_at          TIMESTAMPTZ,
  last_success_at       TIMESTAMPTZ,
  last_source_type      TEXT,
  last_batch_received   INTEGER NOT NULL DEFAULT 0 CHECK (last_batch_received >= 0),
  last_batch_inserted   INTEGER NOT NULL DEFAULT 0 CHECK (last_batch_inserted >= 0),
  last_batch_duplicates INTEGER NOT NULL DEFAULT 0 CHECK (last_batch_duplicates >= 0),
  last_batch_unmatched  INTEGER NOT NULL DEFAULT 0 CHECK (last_batch_unmatched >= 0),
  last_batch_review     INTEGER NOT NULL DEFAULT 0 CHECK (last_batch_review >= 0),
  last_batch_protected  INTEGER NOT NULL DEFAULT 0 CHECK (last_batch_protected >= 0),
  last_error            TEXT,
  last_error_at         TIMESTAMPTZ,
  updated_by            TEXT,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ----------------------------------------------------------------------------
-- 3. public.biometric_employee_mappings
--    Maps biometric employee code <-> HRMS employee AND stores per-employee
--    allowed punch source (BOTH [default], MOBILE_ONLY, BIOMETRIC_ONLY).
--    Keeps employees.attendance_method completely unchanged.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.biometric_employee_mappings (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id           TEXT NOT NULL,
  employee_id          UUID NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  biometric_code       TEXT,
  allowed_punch_source TEXT NOT NULL DEFAULT 'BOTH'
                       CHECK (allowed_punch_source IN ('BOTH', 'MOBILE_ONLY', 'BIOMETRIC_ONLY')),
  is_active            BOOLEAN NOT NULL DEFAULT TRUE,
  updated_by           TEXT,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_biometric_emp_mapping_company_employee UNIQUE (company_id, employee_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_biometric_emp_mapping_company_code
  ON public.biometric_employee_mappings (company_id, LOWER(TRIM(biometric_code)))
  WHERE biometric_code IS NOT NULL AND TRIM(biometric_code) <> '' AND is_active = TRUE;

CREATE INDEX IF NOT EXISTS idx_biometric_emp_mapping_company
  ON public.biometric_employee_mappings (company_id, updated_at DESC);

-- ----------------------------------------------------------------------------
-- 4. public.biometric_raw_punches
--    Immutable raw punch audit table. Log IDs can repeat across monthly tables
--    (e.g. DeviceLogs_12_2026 vs DeviceLogs_01_2027), so deduplication keys on
--    (company_id, source, source_table, source_log_id).
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.biometric_raw_punches (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id           TEXT NOT NULL,
  source               TEXT NOT NULL DEFAULT 'etimetracklite',
  source_table         TEXT NOT NULL,
  source_log_id        TEXT NOT NULL,
  biometric_code       TEXT NOT NULL,
  punch_time           TIMESTAMPTZ NOT NULL,
  punch_local_date     DATE NOT NULL,
  shift_date           DATE,
  direction            TEXT,
  device_id            TEXT,
  employee_id          UUID REFERENCES public.employees(id) ON DELETE SET NULL,
  attendance_record_id UUID REFERENCES public.attendance_records(id) ON DELETE SET NULL,
  processing_status    TEXT NOT NULL DEFAULT 'PENDING'
                       CHECK (processing_status IN (
                         'PENDING',
                         'PROCESSED',
                         'UNMATCHED',
                         'REVIEW_REQUIRED',
                         'SKIPPED_PROTECTED',
                         'SKIPPED_BEFORE_START_DATE',
                         'SKIPPED_DOUBLE_TAP',
                         'SKIPPED_EXEMPT',
                         'APPROVED',
                         'DISMISSED',
                         'ERROR'
                       )),
  status_reason        TEXT,
  raw_payload          JSONB NOT NULL DEFAULT '{}'::jsonb,
  reviewed_by          TEXT,
  reviewed_at          TIMESTAMPTZ,
  review_note          TEXT,
  received_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  processed_at         TIMESTAMPTZ,
  CONSTRAINT uq_biometric_raw_punches_dedupe
    UNIQUE (company_id, source, source_table, source_log_id)
);

CREATE INDEX IF NOT EXISTS idx_biometric_raw_punches_company_status_time
  ON public.biometric_raw_punches (company_id, processing_status, punch_time DESC);

CREATE INDEX IF NOT EXISTS idx_biometric_raw_punches_company_code_unmatched
  ON public.biometric_raw_punches (company_id, LOWER(TRIM(biometric_code)))
  WHERE processing_status = 'UNMATCHED';

CREATE INDEX IF NOT EXISTS idx_biometric_raw_punches_emp_shift_date
  ON public.biometric_raw_punches (company_id, employee_id, shift_date, punch_time ASC);

-- ----------------------------------------------------------------------------
-- 5. public.attendance_source_reviews
--    HR review queue for disallowed-source punches (Biometric on Mobile-only
--    or Mobile on Biometric-only) and non-working-day biometric punches
--    (On Leave, Holiday, Week Off) so work is never silently lost.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.attendance_source_reviews (
  id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id             TEXT NOT NULL,
  employee_id            UUID NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  punch_source           TEXT NOT NULL CHECK (punch_source IN ('Mobile', 'Biometric')),
  punch_type             TEXT,
  punch_time             TIMESTAMPTZ NOT NULL,
  shift_date             DATE NOT NULL,
  review_reason_code     TEXT NOT NULL
                         CHECK (review_reason_code IN (
                           'SOURCE_NOT_ALLOWED',
                           'NON_WORKING_DAY_LEAVE',
                           'NON_WORKING_DAY_HOLIDAY',
                           'NON_WORKING_DAY_WEEK_OFF'
                         )),
  review_reason          TEXT NOT NULL,
  biometric_raw_punch_id UUID REFERENCES public.biometric_raw_punches(id) ON DELETE CASCADE,
  metadata               JSONB NOT NULL DEFAULT '{}'::jsonb,
  status                 TEXT NOT NULL DEFAULT 'PENDING'
                         CHECK (status IN ('PENDING', 'APPROVED', 'DISMISSED')),
  attendance_record_id   UUID REFERENCES public.attendance_records(id) ON DELETE SET NULL,
  reviewed_by            TEXT,
  reviewed_at            TIMESTAMPTZ,
  review_note            TEXT,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_att_source_reviews_raw_punch
  ON public.attendance_source_reviews (company_id, biometric_raw_punch_id)
  WHERE biometric_raw_punch_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_att_source_reviews_company_status_time
  ON public.attendance_source_reviews (company_id, status, created_at DESC);

-- ----------------------------------------------------------------------------
-- 6. Additive columns on attendance_records and attendance_punch_events
--    Existing rows stay untouched.
-- ----------------------------------------------------------------------------
ALTER TABLE public.attendance_records
  ADD COLUMN IF NOT EXISTS check_in_source TEXT,
  ADD COLUMN IF NOT EXISTS check_out_source TEXT,
  ADD COLUMN IF NOT EXISTS check_out_provisional BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE public.attendance_punch_events
  ADD COLUMN IF NOT EXISTS punch_source TEXT NOT NULL DEFAULT 'Mobile';

-- ----------------------------------------------------------------------------
-- 7. Enforce ENABLE + FORCE ROW LEVEL SECURITY + app role grants on new tables
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_tbl TEXT;
  v_tables TEXT[] := ARRAY[
    'biometric_sync_keys',
    'biometric_sync_settings',
    'biometric_employee_mappings',
    'biometric_raw_punches',
    'attendance_source_reviews'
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
END $$;

-- ----------------------------------------------------------------------------
-- 8. Narrow SECURITY DEFINER key lookup function
--    Fixed search_path, returns ONLY (key_id, company_id) for an active key
--    matching SHA-256 hash. Revoked from PUBLIC; executable ONLY by app role(s).
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.lookup_biometric_sync_key_company(p_key_hash TEXT)
RETURNS TABLE (key_id UUID, company_id TEXT)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT k.id AS key_id, k.company_id
  FROM public.biometric_sync_keys k
  WHERE k.key_hash = p_key_hash
    AND k.is_active = TRUE
    AND k.revoked_at IS NULL
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.lookup_biometric_sync_key_company(TEXT) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hrms_app_user') THEN
    GRANT EXECUTE ON FUNCTION public.lookup_biometric_sync_key_company(TEXT) TO hrms_app_user;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hrms_staging_app') THEN
    GRANT EXECUTE ON FUNCTION public.lookup_biometric_sync_key_company(TEXT) TO hrms_staging_app;
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('public.schema_migrations') IS NOT NULL THEN
    INSERT INTO public.schema_migrations (version, name)
    VALUES ('066', '066_biometric_essl_sync.sql')
    ON CONFLICT (version) DO NOTHING;
  END IF;
END $$;

COMMIT;
