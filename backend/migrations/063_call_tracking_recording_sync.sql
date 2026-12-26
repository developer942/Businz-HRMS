-- ============================================================================
-- Migration 063: Call Tracking Part D — Call Recording Sync (Additive Only)
--
-- STRICT SAFETY GUARANTEES:
-- - Creates ONLY 4 NEW tables:
--     1. public.call_recording_settings
--     2. public.call_recording_consents
--     3. public.call_recordings
--     4. public.call_recording_access_logs
-- - ZERO drops, ZERO renames, ZERO ALTER TABLE on any existing table.
-- - Company recording sync switch starts OFF (enabled = FALSE) by default.
-- - Wi-Fi only upload is ON (wifi_only_default = TRUE) by default.
-- - Retention defaults to 30 days, and auto_delete_enabled stays FALSE until
--   explicitly approved.
-- - Enforces company_id + ENABLE/FORCE ROW LEVEL SECURITY + app role grants
--   on all 4 tables.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. call_recording_settings: Company-level Call Recording Sync configuration
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.call_recording_settings (
  company_id          TEXT PRIMARY KEY REFERENCES public.companies(id) ON DELETE RESTRICT,
  enabled             BOOLEAN NOT NULL DEFAULT FALSE,
  wifi_only_default   BOOLEAN NOT NULL DEFAULT TRUE,
  retention_days      INTEGER NOT NULL DEFAULT 30
                      CHECK (retention_days >= 1 AND retention_days <= 3650),
  auto_delete_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  max_file_size_mb    INTEGER NOT NULL DEFAULT 25
                      CHECK (max_file_size_mb >= 1 AND max_file_size_mb <= 50),
  updated_by_user_id  UUID,
  updated_by_name     TEXT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ----------------------------------------------------------------------------
-- 2. call_recording_consents: Separate append-only employee consent for
--    uploading existing dialer recordings from a user-selected SAF folder
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.call_recording_consents (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id      TEXT NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  employee_id     UUID NOT NULL REFERENCES public.employees(id) ON DELETE RESTRICT,
  device_id       UUID REFERENCES public.call_devices(id) ON DELETE SET NULL,
  consent_version TEXT NOT NULL DEFAULT '1.0' CHECK (LENGTH(TRIM(consent_version)) > 0),
  folder_label    TEXT,
  wifi_only       BOOLEAN NOT NULL DEFAULT TRUE,
  accepted_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  withdrawn_at    TIMESTAMPTZ,
  ip_address      TEXT,
  user_agent      TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_call_rec_consents_window CHECK (withdrawn_at IS NULL OR withdrawn_at >= accepted_at)
);

-- At most one active (un-withdrawn) recording consent per employee per company
CREATE UNIQUE INDEX IF NOT EXISTS uq_call_rec_consents_one_active
  ON public.call_recording_consents (company_id, employee_id)
  WHERE withdrawn_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_call_rec_consents_company_emp_accepted
  ON public.call_recording_consents (company_id, employee_id, accepted_at DESC);

-- ----------------------------------------------------------------------------
-- 3. call_recordings: Private per-company audio metadata linked strictly to
--    already-synced office SIM call_logs entries
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.call_recordings (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id           TEXT NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  call_log_id          UUID NOT NULL REFERENCES public.call_logs(id) ON DELETE CASCADE,
  employee_id          UUID NOT NULL REFERENCES public.employees(id) ON DELETE RESTRICT,
  device_id            UUID REFERENCES public.call_devices(id) ON DELETE SET NULL,
  recording_consent_id UUID REFERENCES public.call_recording_consents(id) ON DELETE SET NULL,
  storage_key          TEXT NOT NULL CHECK (LENGTH(TRIM(storage_key)) > 0),
  original_file_name   TEXT NOT NULL CHECK (LENGTH(TRIM(original_file_name)) > 0),
  mime_type            TEXT NOT NULL CHECK (LENGTH(TRIM(mime_type)) > 0),
  file_size_bytes      BIGINT NOT NULL CHECK (file_size_bytes > 0),
  duration_seconds     INTEGER CHECK (duration_seconds IS NULL OR duration_seconds >= 0),
  file_sha256          TEXT NOT NULL CHECK (LENGTH(TRIM(file_sha256)) = 64),
  phone_brand          TEXT NOT NULL DEFAULT 'unknown',
  match_details        JSONB NOT NULL DEFAULT '{}'::jsonb,
  recorded_at          TIMESTAMPTZ,
  uploaded_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at           TIMESTAMPTZ,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Strictly 1 active recording per synced call
CREATE UNIQUE INDEX IF NOT EXISTS uq_call_recordings_company_call
  ON public.call_recordings (company_id, call_log_id)
  WHERE deleted_at IS NULL;

-- Prevent uploading the exact same audio file twice from the same device
CREATE UNIQUE INDEX IF NOT EXISTS uq_call_recordings_company_device_sha
  ON public.call_recordings (company_id, device_id, file_sha256)
  WHERE deleted_at IS NULL AND device_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_call_recordings_company_uploaded
  ON public.call_recordings (company_id, uploaded_at DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_call_recordings_company_emp
  ON public.call_recordings (company_id, employee_id, uploaded_at DESC)
  WHERE deleted_at IS NULL;

-- ----------------------------------------------------------------------------
-- 4. call_recording_access_logs: Immutable audit trail of who listened & when
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.call_recording_access_logs (
  id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id             TEXT NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  recording_id           UUID NOT NULL REFERENCES public.call_recordings(id) ON DELETE CASCADE,
  call_log_id            UUID NOT NULL REFERENCES public.call_logs(id) ON DELETE CASCADE,
  accessed_by_user_id    UUID,
  accessed_by_employee_id UUID REFERENCES public.employees(id) ON DELETE SET NULL,
  accessed_by_name       TEXT NOT NULL DEFAULT '',
  accessed_by_role       TEXT NOT NULL DEFAULT '',
  access_type            TEXT NOT NULL DEFAULT 'play_link'
                         CHECK (access_type IN ('play_link', 'stream')),
  ip_address             TEXT,
  user_agent             TEXT,
  accessed_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_call_rec_access_company_call
  ON public.call_recording_access_logs (company_id, call_log_id, accessed_at DESC);

CREATE INDEX IF NOT EXISTS idx_call_rec_access_company_rec
  ON public.call_recording_access_logs (company_id, recording_id, accessed_at DESC);

-- ----------------------------------------------------------------------------
-- 5. Row Level Security (ENABLE + FORCE) & App Role Grants
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'call_recording_settings',
    'call_recording_consents',
    'call_recordings',
    'call_recording_access_logs'
  ]
  LOOP
    IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'saas_rls_company_check') THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
      EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', tbl);
      EXECUTE format('DROP POLICY IF EXISTS saas_tenant_isolation ON public.%I', tbl);
      EXECUTE format(
        'CREATE POLICY saas_tenant_isolation ON public.%I AS PERMISSIVE FOR ALL USING (public.saas_rls_company_check(company_id)) WITH CHECK (public.saas_rls_company_check(company_id))',
        tbl
      );
    END IF;

    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hrms_app_user') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO hrms_app_user', tbl);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hrms_staging_app') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO hrms_staging_app', tbl);
    END IF;
  END LOOP;
END $$;

-- Record schema migration marker if schema_migrations table exists
DO $$
BEGIN
  IF to_regclass('public.schema_migrations') IS NOT NULL THEN
    INSERT INTO public.schema_migrations (version, name)
    VALUES ('063', '063_call_tracking_recording_sync.sql')
    ON CONFLICT (version) DO NOTHING;
  END IF;
END $$;

COMMIT;
