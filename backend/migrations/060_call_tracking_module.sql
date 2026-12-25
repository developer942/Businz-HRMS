-- ============================================================================
-- Migration 060: Call Tracking Module (Additive Only)
--
-- STRICT SAFETY GUARANTEES:
-- - Creates ONLY new Call Tracking tables (call_devices, call_consents,
--   call_logs, call_notes, call_settings, call_export_logs).
-- - ZERO drops, ZERO renames, ZERO modifications to any existing tables,
--   columns, roles, permissions, or live tenant data.
-- - Adds 'call_tracking' to public.modules_catalog as an active optional
--   module, kept OFF by default for ALL companies (including existing and
--   legacy/VRM companies) until explicitly enabled by Super Admin.
-- - Enforces company_id + ENABLE/FORCE ROW LEVEL SECURITY on all 6 tables.
-- - Uses phone-reset-safe deduplication combining company_id, device_id,
--   device_call_id, started_at (UTC), and phone_normalized.
-- - Stores all timestamps in UTC (formatted to IST at display/report layer).
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. call_devices: Registered Android phones & selected office SIM
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.call_devices (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id          TEXT NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  employee_id         UUID NOT NULL REFERENCES public.employees(id) ON DELETE RESTRICT,
  device_identifier   TEXT NOT NULL CHECK (LENGTH(TRIM(device_identifier)) > 0),
  phone_model         TEXT NOT NULL DEFAULT '',
  android_version     TEXT NOT NULL DEFAULT '',
  app_version         TEXT NOT NULL DEFAULT '',
  selected_office_sim TEXT,
  selected_sim_slot   SMALLINT CHECK (selected_sim_slot IS NULL OR selected_sim_slot IN (1, 2)),
  selected_sim_label  TEXT,
  last_sync_at        TIMESTAMPTZ,
  is_active           BOOLEAN NOT NULL DEFAULT TRUE,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_call_devices_company_emp_identifier UNIQUE (company_id, employee_id, device_identifier)
);

CREATE INDEX IF NOT EXISTS idx_call_devices_company_emp
  ON public.call_devices (company_id, employee_id, is_active);

CREATE INDEX IF NOT EXISTS idx_call_devices_company_last_sync
  ON public.call_devices (company_id, is_active, last_sync_at DESC NULLS LAST);

-- ----------------------------------------------------------------------------
-- 2. call_consents: Append-only employee consent session history
--    Each accept/withdraw cycle is stored as its own row so calls made during
--    a withdrawn gap between Stop Tracking and Re-enable can NEVER be uploaded.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.call_consents (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id      TEXT NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  employee_id     UUID NOT NULL REFERENCES public.employees(id) ON DELETE RESTRICT,
  consent_version TEXT NOT NULL DEFAULT '1.0' CHECK (LENGTH(TRIM(consent_version)) > 0),
  accepted_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  withdrawn_at    TIMESTAMPTZ,
  device_id       UUID REFERENCES public.call_devices(id) ON DELETE SET NULL,
  ip_address      TEXT,
  user_agent      TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_call_consents_window CHECK (withdrawn_at IS NULL OR withdrawn_at >= accepted_at)
);

-- At most one active (un-withdrawn) consent session per employee per company
CREATE UNIQUE INDEX IF NOT EXISTS uq_call_consents_one_active
  ON public.call_consents (company_id, employee_id)
  WHERE withdrawn_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_call_consents_company_emp_accepted
  ON public.call_consents (company_id, employee_id, accepted_at DESC);

-- ----------------------------------------------------------------------------
-- 3. call_logs: Tracked SIM call metadata (UTC timestamps, NO audio recording)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.call_logs (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id       TEXT NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  employee_id      UUID NOT NULL REFERENCES public.employees(id) ON DELETE RESTRICT,
  device_id        UUID NOT NULL REFERENCES public.call_devices(id) ON DELETE RESTRICT,
  device_call_id   TEXT NOT NULL CHECK (LENGTH(TRIM(device_call_id)) > 0),
  phone_number     TEXT NOT NULL CHECK (LENGTH(TRIM(phone_number)) > 0),
  phone_normalized TEXT NOT NULL CHECK (LENGTH(TRIM(phone_normalized)) > 0),
  phone_last10     TEXT NOT NULL CHECK (LENGTH(TRIM(phone_last10)) > 0),
  contact_name     TEXT,
  call_type        TEXT NOT NULL CHECK (call_type IN ('incoming', 'outgoing', 'missed', 'rejected')),
  started_at       TIMESTAMPTZ NOT NULL,
  duration_seconds INTEGER NOT NULL DEFAULT 0 CHECK (duration_seconds >= 0),
  sim_slot         TEXT NOT NULL CHECK (LENGTH(TRIM(sim_slot)) > 0),
  lead_id          UUID,
  consent_id       UUID REFERENCES public.call_consents(id) ON DELETE SET NULL,
  synced_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- Phone-reset-safe duplicate block: includes call timestamp & normalized number so a
  -- reset CallLog _ID (restarting from 1) never skips a genuine new call.
  CONSTRAINT uq_call_logs_device_call_time_phone
    UNIQUE (company_id, device_id, device_call_id, started_at, phone_normalized),
  -- Reinstall-safe exact call guard: same employee + number + type + timestamp + duration
  CONSTRAINT uq_call_logs_employee_exact_call
    UNIQUE (company_id, employee_id, phone_normalized, call_type, started_at, duration_seconds)
);

-- Conditionally attach FK to crm_contacts when WhatsApp CRM table exists
DO $$
BEGIN
  IF to_regclass('public.crm_contacts') IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM pg_constraint
       WHERE conname = 'fk_call_logs_lead_crm_contact'
         AND conrelid = 'public.call_logs'::regclass
     ) THEN
    ALTER TABLE public.call_logs
      ADD CONSTRAINT fk_call_logs_lead_crm_contact
      FOREIGN KEY (lead_id) REFERENCES public.crm_contacts(id) ON DELETE SET NULL;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_call_logs_company_started
  ON public.call_logs (company_id, started_at DESC);

CREATE INDEX IF NOT EXISTS idx_call_logs_company_emp_started
  ON public.call_logs (company_id, employee_id, started_at DESC);

CREATE INDEX IF NOT EXISTS idx_call_logs_company_phone_last10
  ON public.call_logs (company_id, phone_last10, started_at DESC);

CREATE INDEX IF NOT EXISTS idx_call_logs_company_lead
  ON public.call_logs (company_id, lead_id, started_at DESC)
  WHERE lead_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_call_logs_company_type_started
  ON public.call_logs (company_id, call_type, started_at DESC);

-- ----------------------------------------------------------------------------
-- 4. call_notes: Call outcomes, notes, and follow-up reminders
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.call_notes (
  id                       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id               TEXT NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  call_log_id              UUID NOT NULL REFERENCES public.call_logs(id) ON DELETE CASCADE,
  employee_id              UUID NOT NULL REFERENCES public.employees(id) ON DELETE RESTRICT,
  note                     TEXT NOT NULL DEFAULT '',
  call_result              TEXT CHECK (
    call_result IS NULL OR call_result IN ('interested', 'not_interested', 'call_back', 'wrong_number')
  ),
  follow_up_date           TIMESTAMPTZ,
  reminder_notification_id UUID,
  reminder_task_id         TEXT,
  created_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at               TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_call_notes_company_call
  ON public.call_notes (company_id, call_log_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_call_notes_company_result
  ON public.call_notes (company_id, call_result)
  WHERE call_result IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_call_notes_company_followup
  ON public.call_notes (company_id, follow_up_date)
  WHERE follow_up_date IS NOT NULL;

-- ----------------------------------------------------------------------------
-- 5. call_settings: Per-company working hours, daily call target, retention
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.call_settings (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id         TEXT NOT NULL UNIQUE REFERENCES public.companies(id) ON DELETE RESTRICT,
  working_hours_start TEXT NOT NULL DEFAULT '09:00' CHECK (working_hours_start ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  working_hours_end   TEXT NOT NULL DEFAULT '18:00' CHECK (working_hours_end ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  working_days       TEXT[] NOT NULL DEFAULT ARRAY['Mon','Tue','Wed','Thu','Fri','Sat']::text[],
  daily_call_target  INTEGER NOT NULL DEFAULT 30 CHECK (daily_call_target >= 0 AND daily_call_target <= 2000),
  retention_days     INTEGER NOT NULL DEFAULT 180 CHECK (retention_days >= 7 AND retention_days <= 3650),
  updated_by_user_id UUID,
  updated_by_name    TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ----------------------------------------------------------------------------
-- 6. call_export_logs: Privacy audit trail for every call data export
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.call_export_logs (
  id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id             TEXT NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  exported_by_user_id    UUID,
  exported_by_employee_id UUID,
  exported_by_name       TEXT NOT NULL,
  exported_by_email      TEXT,
  exported_by_role       TEXT,
  report_type            TEXT NOT NULL,
  format                 TEXT NOT NULL CHECK (format IN ('xlsx', 'pdf', 'csv')),
  filters_json           JSONB NOT NULL DEFAULT '{}'::jsonb,
  row_count              INTEGER NOT NULL DEFAULT 0 CHECK (row_count >= 0),
  ip_address             TEXT,
  exported_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_call_export_logs_company_exported
  ON public.call_export_logs (company_id, exported_at DESC);

-- ----------------------------------------------------------------------------
-- 7. Enforce ENABLE + FORCE ROW LEVEL SECURITY + app grants on all 6 tables
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_tbl TEXT;
  v_tables TEXT[] := ARRAY[
    'call_devices',
    'call_consents',
    'call_logs',
    'call_notes',
    'call_settings',
    'call_export_logs'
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
-- 8. Register 'call_tracking' in public.modules_catalog (OFF by default!)
--    We intentionally do NOT enable it in plan_module_mappings or
--    company_module_entitlements so ALL companies (Basic, Standard, Advanced,
--    Custom, and Legacy/VRM) start with Call Tracking OFF until Super Admin
--    explicitly turns it ON.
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
      'call_tracking',
      'Call Tracking',
      'Workflow & Ops',
      'Consent-based SIM call logging, analytics, missed call tracking, and CRM lead history',
      FALSE,
      ARRAY['employees'],
      57,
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
    VALUES ('060', '060_call_tracking_module.sql')
    ON CONFLICT (version) DO NOTHING;
  END IF;
END $$;

COMMIT;
