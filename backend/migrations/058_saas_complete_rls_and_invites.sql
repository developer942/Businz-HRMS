-- ============================================================================
-- Migration 058: Complete Tenant RLS for Reports & Field Visits, Revoke App
-- Role Access to Phase-1 Backup Tables, Calendar Billing Anchor Day, and
-- Generalized Employee/HR One-Time Onboarding Invites
--
-- Strictly additive & idempotent. ZERO test data, ZERO data deletion, ZERO
-- drops of backup tables. Preserves all existing VRM Structures ('company-a')
-- data, logins, password hashes, attendance, leave, and payroll records.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Billing anchor day on company_subscriptions for exact calendar renewals
--    (e.g. 31 Jan -> 28/29 Feb -> 31 Mar)
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.company_subscriptions') IS NOT NULL THEN
    ALTER TABLE public.company_subscriptions
      ADD COLUMN IF NOT EXISTS billing_anchor_day SMALLINT
      CHECK (billing_anchor_day IS NULL OR (billing_anchor_day >= 1 AND billing_anchor_day <= 31));

    UPDATE public.company_subscriptions
    SET billing_anchor_day = EXTRACT(DAY FROM COALESCE(current_period_start, created_at) AT TIME ZONE 'UTC')::smallint
    WHERE billing_anchor_day IS NULL;
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 2. Extend company_admin_invites for HR, Manager, and Employee one-time invites
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.company_admin_invites') IS NOT NULL THEN
    ALTER TABLE public.company_admin_invites
      ADD COLUMN IF NOT EXISTS employee_record_id UUID,
      ADD COLUMN IF NOT EXISTS invite_role TEXT NOT NULL DEFAULT 'CEO';

    CREATE INDEX IF NOT EXISTS idx_company_admin_invites_company_email
      ON public.company_admin_invites (company_id, LOWER(TRIM(email)), created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_company_admin_invites_employee
      ON public.company_admin_invites (company_id, employee_record_id)
      WHERE employee_record_id IS NOT NULL;
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 3. Backfill company_id & enforce FORCE RLS on all 7 remaining field_visit_*
--    tables (and verify all 10 field_visit_* tables)
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_adv_child TEXT;
  v_adv_children TEXT[] := ARRAY[
    'field_visit_advance_approvals',
    'field_visit_advance_disbursements',
    'field_visit_balance_returns',
    'field_visit_expenses',
    'field_visit_reimbursements',
    'field_visit_settlements'
  ];
  v_all_fv TEXT[] := ARRAY[
    'field_visit_advances',
    'field_visit_advance_approvals',
    'field_visit_advance_disbursements',
    'field_visit_audit_logs',
    'field_visit_balance_returns',
    'field_visit_distance_segments',
    'field_visit_expenses',
    'field_visit_reimbursements',
    'field_visit_settlements',
    'field_visit_stops'
  ];
  v_tbl TEXT;
BEGIN
  -- 3a. Parent table field_visit_advances: ensure NOT NULL company_id
  IF to_regclass('public.field_visit_advances') IS NOT NULL THEN
    ALTER TABLE public.field_visit_advances ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    UPDATE public.field_visit_advances SET company_id = 'company-a' WHERE company_id IS NULL OR TRIM(company_id) = '';
    ALTER TABLE public.field_visit_advances ALTER COLUMN company_id SET DEFAULT 'company-a';
    ALTER TABLE public.field_visit_advances ALTER COLUMN company_id SET NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_field_visit_advances_company ON public.field_visit_advances (company_id, created_at DESC);
  END IF;

  -- 3b. Six advance_id-linked child tables
  FOREACH v_adv_child IN ARRAY v_adv_children LOOP
    IF to_regclass('public.' || v_adv_child) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT ''company-a''', v_adv_child);
      IF to_regclass('public.field_visit_advances') IS NOT NULL
         AND EXISTS (
           SELECT 1 FROM information_schema.columns
           WHERE table_schema = 'public' AND table_name = v_adv_child AND column_name = 'advance_id'
         ) THEN
        EXECUTE format(
          'UPDATE public.%I ch SET company_id = p.company_id FROM public.field_visit_advances p '
          'WHERE ch.advance_id = p.id AND (ch.company_id IS NULL OR ch.company_id IS DISTINCT FROM p.company_id)',
          v_adv_child
        );
      END IF;
      EXECUTE format('UPDATE public.%I SET company_id = ''company-a'' WHERE company_id IS NULL OR TRIM(company_id) = ''''', v_adv_child);
      EXECUTE format('ALTER TABLE public.%I ALTER COLUMN company_id SET DEFAULT ''company-a''', v_adv_child);
      EXECUTE format('ALTER TABLE public.%I ALTER COLUMN company_id SET NOT NULL', v_adv_child);
      EXECUTE format('CREATE INDEX IF NOT EXISTS idx_%s_company ON public.%I (company_id)', v_adv_child, v_adv_child);
    END IF;
  END LOOP;

  -- 3c. field_visit_audit_logs (linked via entity_id -> field_visit_advances / field_visit_expenses / field_visit_settlements)
  IF to_regclass('public.field_visit_audit_logs') IS NOT NULL THEN
    ALTER TABLE public.field_visit_audit_logs ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    IF to_regclass('public.field_visit_advances') IS NOT NULL THEN
      UPDATE public.field_visit_audit_logs l
         SET company_id = a.company_id
        FROM public.field_visit_advances a
       WHERE l.entity_id = a.id
         AND (l.company_id IS NULL OR l.company_id IS DISTINCT FROM a.company_id);
    END IF;
    IF to_regclass('public.field_visit_expenses') IS NOT NULL THEN
      UPDATE public.field_visit_audit_logs l
         SET company_id = e.company_id
        FROM public.field_visit_expenses e
       WHERE l.entity_id = e.id
         AND (l.company_id IS NULL OR l.company_id IS DISTINCT FROM e.company_id);
    END IF;
    IF to_regclass('public.field_visit_settlements') IS NOT NULL THEN
      UPDATE public.field_visit_audit_logs l
         SET company_id = s.company_id
        FROM public.field_visit_settlements s
       WHERE l.entity_id = s.id
         AND (l.company_id IS NULL OR l.company_id IS DISTINCT FROM s.company_id);
    END IF;
    UPDATE public.field_visit_audit_logs SET company_id = 'company-a' WHERE company_id IS NULL OR TRIM(company_id) = '';
    ALTER TABLE public.field_visit_audit_logs ALTER COLUMN company_id SET DEFAULT 'company-a';
    ALTER TABLE public.field_visit_audit_logs ALTER COLUMN company_id SET NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_field_visit_audit_logs_company ON public.field_visit_audit_logs (company_id, created_at DESC);
  END IF;

  -- 3d. Enforce ENABLE + FORCE RLS + tenant policy + app grants across all existing field_visit_* tables
  IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'saas_rls_company_check') THEN
    FOREACH v_tbl IN ARRAY v_all_fv LOOP
      IF to_regclass('public.' || v_tbl) IS NOT NULL THEN
        EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', v_tbl);
        EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', v_tbl);
        EXECUTE format('DROP POLICY IF EXISTS saas_tenant_isolation ON public.%I', v_tbl);
        EXECUTE format(
          'CREATE POLICY saas_tenant_isolation ON public.%I AS PERMISSIVE FOR ALL '
          'USING (public.saas_rls_company_check(company_id)) '
          'WITH CHECK (public.saas_rls_company_check(company_id))',
          v_tbl
        );
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hrms_app_user') THEN
          EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO hrms_app_user', v_tbl);
        END IF;
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hrms_staging_app') THEN
          EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO hrms_staging_app', v_tbl);
        END IF;
      END IF;
    END LOOP;
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 4. Enforce FORCE RLS on all 5 report_* tables (IF EXISTS guarded so this
--    migration succeeds whether or not Reports Center 056 is applied yet)
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_rep_tbl TEXT;
  v_rep_tables TEXT[] := ARRAY[
    'report_user_preferences',
    'report_saved_views',
    'report_export_templates',
    'report_schedules',
    'report_export_logs'
  ];
BEGIN
  IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'saas_rls_company_check') THEN
    FOREACH v_rep_tbl IN ARRAY v_rep_tables LOOP
      IF to_regclass('public.' || v_rep_tbl) IS NOT NULL THEN
        EXECUTE format('ALTER TABLE public.%I ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT ''company-a''', v_rep_tbl);
        EXECUTE format('UPDATE public.%I SET company_id = ''company-a'' WHERE company_id IS NULL OR TRIM(company_id) = ''''', v_rep_tbl);
        EXECUTE format('ALTER TABLE public.%I ALTER COLUMN company_id SET DEFAULT ''company-a''', v_rep_tbl);
        EXECUTE format('ALTER TABLE public.%I ALTER COLUMN company_id SET NOT NULL', v_rep_tbl);
        EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', v_rep_tbl);
        EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', v_rep_tbl);
        EXECUTE format('DROP POLICY IF EXISTS saas_tenant_isolation ON public.%I', v_rep_tbl);
        EXECUTE format(
          'CREATE POLICY saas_tenant_isolation ON public.%I AS PERMISSIVE FOR ALL '
          'USING (public.saas_rls_company_check(company_id)) '
          'WITH CHECK (public.saas_rls_company_check(company_id))',
          v_rep_tbl
        );
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hrms_app_user') THEN
          EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO hrms_app_user', v_rep_tbl);
        END IF;
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hrms_staging_app') THEN
          EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO hrms_staging_app', v_rep_tbl);
        END IF;
      END IF;
    END LOOP;
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 5. Revoke application & public access to the 3 Phase-1 backup tables
--    (DO NOT DROP these backup tables — preserve archival data for DBA only!)
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_bkp TEXT;
  v_backups TEXT[] := ARRAY[
    'backup_field_duty_assignments_phase1',
    'backup_field_location_points_phase1',
    'backup_field_trip_sessions_phase1'
  ];
BEGIN
  FOREACH v_bkp IN ARRAY v_backups LOOP
    IF to_regclass('public.' || v_bkp) IS NOT NULL THEN
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC', v_bkp);
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hrms_app_user') THEN
        EXECUTE format('REVOKE ALL ON TABLE public.%I FROM hrms_app_user', v_bkp);
      END IF;
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hrms_staging_app') THEN
        EXECUTE format('REVOKE ALL ON TABLE public.%I FROM hrms_staging_app', v_bkp);
      END IF;
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
        EXECUTE format('REVOKE ALL ON TABLE public.%I FROM anon', v_bkp);
      END IF;
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        EXECUTE format('REVOKE ALL ON TABLE public.%I FROM authenticated', v_bkp);
      END IF;
    END IF;
  END LOOP;
END $$;

-- ----------------------------------------------------------------------------
-- 6. Reconcile company_memberships roles with existing employee profile_data /
--    designation / department rules so VRM HR & Accounts users preserve their
--    exact pre-SaaS roles (honoring roleExplicitlySet = true)
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.company_memberships') IS NOT NULL
     AND to_regclass('public.employees') IS NOT NULL THEN
    WITH resolved AS (
      SELECT
        e.id AS emp_id,
        e.company_id,
        CASE
          WHEN LOWER(COALESCE(r.key, '')) = 'ceo'
            OR LOWER(COALESCE(e.profile_data->'systemAccess'->>'role', e.profile_data->>'role', '')) = 'ceo'
            THEN 'ceo'
          WHEN LOWER(COALESCE(r.key, '')) = 'hr_admin'
            OR LOWER(COALESCE(e.profile_data->'systemAccess'->>'role', e.profile_data->>'role', '')) IN ('hr manager', 'hr admin', 'hr')
            THEN 'hr_admin'
          WHEN LOWER(COALESCE(r.key, '')) = 'finance_manager'
            OR LOWER(COALESCE(e.profile_data->'systemAccess'->>'role', e.profile_data->>'role', '')) IN ('finance manager', 'accounts', 'accountant', 'finance')
            THEN 'finance_manager'
          WHEN LOWER(COALESCE(r.key, '')) = 'dept_manager'
            OR LOWER(COALESCE(e.profile_data->'systemAccess'->>'role', e.profile_data->>'role', '')) IN ('department manager', 'dept manager')
            THEN 'dept_manager'
          WHEN COALESCE((e.profile_data->'systemAccess'->>'roleExplicitlySet')::boolean, FALSE) = TRUE
            THEN 'employee'
          WHEN LOWER(COALESCE(e.designation, '')) ~ '(hr manager|hr admin|\bhr\b|human resource)'
            OR LOWER(COALESCE(d.name, '')) IN ('hr', 'human resources')
            THEN 'hr_admin'
          WHEN LOWER(COALESCE(e.designation, '')) ~ '(finance|account)'
            OR LOWER(COALESCE(d.name, '')) IN ('accounts', 'finance')
            THEN 'finance_manager'
          WHEN LOWER(COALESCE(e.designation, '')) ~ '(department manager|dept manager)'
            THEN 'dept_manager'
          ELSE 'employee'
        END AS resolved_key
      FROM public.employees e
      LEFT JOIN public.roles r ON r.id = e.role_id
      LEFT JOIN public.departments d ON d.id = e.department_id
    )
    UPDATE public.company_memberships cm
    SET
      role_key = res.resolved_key,
      role_label = CASE res.resolved_key
        WHEN 'ceo' THEN 'CEO'
        WHEN 'hr_admin' THEN 'HR Manager'
        WHEN 'finance_manager' THEN 'Finance Manager'
        WHEN 'dept_manager' THEN 'Department Manager'
        ELSE 'Employee'
      END,
      is_billing_admin = CASE WHEN res.resolved_key IN ('ceo', 'hr_admin') THEN TRUE ELSE cm.is_billing_admin END,
      updated_at = NOW()
    FROM resolved res
    WHERE cm.employee_record_id = res.emp_id
      AND cm.company_id = res.company_id
      AND cm.role_key = 'employee'
      AND res.resolved_key <> 'employee';
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 7. Ensure hrms_app_user / hrms_staging_app have sequence grants on public
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hrms_app_user') THEN
    GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO hrms_app_user;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hrms_staging_app') THEN
    GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO hrms_staging_app;
  END IF;
END $$;

INSERT INTO public.schema_migrations (version, name)
VALUES ('058', '058_saas_complete_rls_and_invites')
ON CONFLICT (version) DO NOTHING;

COMMIT;
