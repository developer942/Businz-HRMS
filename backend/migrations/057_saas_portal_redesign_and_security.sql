-- ============================================================================
-- Migration 057: BUSINZ SaaS Portal Redesign, Plan Snapshots, Invites,
-- Automated System Jobs & Super Admin 2FA / Session Timeout Security
-- Strictly additive & idempotent. Never drops or modifies existing VRM data.
-- ============================================================================

BEGIN;

-- 1. Snapshot locked plan terms on company_subscriptions so editing a plan
--    NEVER silently changes existing customers' prices or employee seat caps.
DO $$
BEGIN
  IF to_regclass('public.company_subscriptions') IS NOT NULL THEN
    ALTER TABLE public.company_subscriptions
      ADD COLUMN IF NOT EXISTS locked_max_employees INTEGER CHECK (locked_max_employees IS NULL OR locked_max_employees > 0),
      ADD COLUMN IF NOT EXISTS locked_monthly_price NUMERIC(12, 2),
      ADD COLUMN IF NOT EXISTS locked_annual_price NUMERIC(12, 2);

    -- Backfill existing non-grandfathered subscriptions once from their current plan
    UPDATE public.company_subscriptions cs
    SET
      locked_max_employees = COALESCE(cs.locked_max_employees, cs.max_employees_override, sp.max_employees),
      locked_monthly_price = COALESCE(cs.locked_monthly_price, cs.custom_price, sp.monthly_price),
      locked_annual_price = COALESCE(cs.locked_annual_price, sp.annual_price)
    FROM public.subscription_plans sp
    WHERE cs.plan_id = sp.id
      AND cs.is_grandfathered = FALSE
      AND cs.locked_monthly_price IS NULL;
  END IF;
END $$;

-- 2. Extend subscription_payments with proof & billing period dates
DO $$
BEGIN
  IF to_regclass('public.subscription_payments') IS NOT NULL THEN
    ALTER TABLE public.subscription_payments
      ADD COLUMN IF NOT EXISTS proof_url TEXT,
      ADD COLUMN IF NOT EXISTS proof_filename TEXT,
      ADD COLUMN IF NOT EXISTS period_start TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS period_end TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS due_date TIMESTAMPTZ;
  END IF;
END $$;

-- 3. Ensure super_admin_audit_logs supports IP address, old/new diffs, and entity metadata
DO $$
BEGIN
  IF to_regclass('public.super_admin_audit_logs') IS NOT NULL THEN
    ALTER TABLE public.super_admin_audit_logs
      ADD COLUMN IF NOT EXISTS ip_address TEXT,
      ADD COLUMN IF NOT EXISTS old_values JSONB,
      ADD COLUMN IF NOT EXISTS new_values JSONB,
      ADD COLUMN IF NOT EXISTS reason TEXT,
      ADD COLUMN IF NOT EXISTS target_entity_type TEXT,
      ADD COLUMN IF NOT EXISTS target_entity_id TEXT;

    CREATE INDEX IF NOT EXISTS idx_super_admin_audit_created
      ON public.super_admin_audit_logs (created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_super_admin_audit_company
      ON public.super_admin_audit_logs (target_company_id, created_at DESC);
  END IF;
END $$;

-- 4. Super Admin 2FA (TOTP) and configurable session timeout columns on public.users
DO $$
BEGIN
  IF to_regclass('public.users') IS NOT NULL THEN
    ALTER TABLE public.users
      ADD COLUMN IF NOT EXISTS totp_secret_encrypted TEXT,
      ADD COLUMN IF NOT EXISTS totp_enabled BOOLEAN NOT NULL DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS totp_verified_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS totp_backup_codes_hash JSONB NOT NULL DEFAULT '[]'::jsonb,
      ADD COLUMN IF NOT EXISTS session_timeout_minutes INTEGER NOT NULL DEFAULT 30
        CHECK (session_timeout_minutes >= 5 AND session_timeout_minutes <= 480);
  END IF;
END $$;

-- 5. Secure one-time Company Admin Invite Links (SHA-256 token hash only; never plain passwords)
CREATE TABLE IF NOT EXISTS public.company_admin_invites (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id TEXT NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_by_email TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_company_admin_invites_company
  ON public.company_admin_invites (company_id, created_at DESC);

-- 6. Automated Platform System Job Runs (Settings -> System Jobs)
CREATE TABLE IF NOT EXISTS public.saas_system_job_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job_key TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('RUNNING', 'SUCCESS', 'FAILED')),
  triggered_by TEXT NOT NULL DEFAULT 'SCHEDULER',
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ,
  summary_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  error_message TEXT
);

CREATE INDEX IF NOT EXISTS idx_saas_system_job_runs_lookup
  ON public.saas_system_job_runs (job_key, started_at DESC);

-- 7. Pre-create crm_deleted_templates with company_id so NOBYPASSRLS app role never needs runtime DDL
CREATE TABLE IF NOT EXISTS public.crm_deleted_templates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id TEXT NOT NULL DEFAULT 'company-a',
  template_name TEXT NOT NULL,
  deleted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (company_id, template_name)
);

-- 8. Apply RLS & FORCE RLS + least-privilege grants to new tables
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'saas_rls_company_check') THEN
    ALTER TABLE public.company_admin_invites ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.company_admin_invites FORCE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS saas_tenant_isolation ON public.company_admin_invites;
    CREATE POLICY saas_tenant_isolation ON public.company_admin_invites
      FOR ALL
      USING (public.saas_rls_company_check(company_id))
      WITH CHECK (public.saas_rls_company_check(company_id));

    ALTER TABLE public.crm_deleted_templates ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.crm_deleted_templates FORCE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS saas_tenant_isolation ON public.crm_deleted_templates;
    CREATE POLICY saas_tenant_isolation ON public.crm_deleted_templates
      FOR ALL
      USING (public.saas_rls_company_check(company_id))
      WITH CHECK (public.saas_rls_company_check(company_id));

    -- Enforce tenant isolation RLS on company_memberships so unscoped queries return 0 rows
    ALTER TABLE public.company_memberships ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.company_memberships FORCE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS saas_tenant_isolation ON public.company_memberships;
    CREATE POLICY saas_tenant_isolation ON public.company_memberships
      FOR ALL
      USING (public.saas_rls_company_check(company_id))
      WITH CHECK (public.saas_rls_company_check(company_id));
  END IF;

  -- Backfill any legacy NULL company_id audit / password reset rows safely to founding VRM tenant
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='auth_audit_logs' AND column_name='company_id') THEN
    UPDATE public.auth_audit_logs SET company_id = 'company-a' WHERE company_id IS NULL;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='password_resets' AND column_name='company_id') THEN
    UPDATE public.password_resets SET company_id = 'company-a' WHERE company_id IS NULL;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'is_platform_super_admin_tx') THEN
    ALTER TABLE public.saas_system_job_runs ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.saas_system_job_runs FORCE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS saas_platform_admin_only ON public.saas_system_job_runs;
    CREATE POLICY saas_platform_admin_only ON public.saas_system_job_runs
      FOR ALL
      USING (public.is_platform_super_admin_tx())
      WITH CHECK (public.is_platform_super_admin_tx());
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hrms_app_user') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.company_admin_invites TO hrms_app_user;
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.saas_system_job_runs TO hrms_app_user;
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.crm_deleted_templates TO hrms_app_user;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hrms_staging_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.company_admin_invites TO hrms_staging_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.saas_system_job_runs TO hrms_staging_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.crm_deleted_templates TO hrms_staging_app;
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('public.schema_migrations') IS NOT NULL THEN
    INSERT INTO public.schema_migrations (version, name)
    VALUES ('057', '057_saas_portal_redesign_and_security')
    ON CONFLICT (version) DO NOTHING;
  END IF;
END $$;

COMMIT;
