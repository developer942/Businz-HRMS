-- ============================================================================
-- Migration 051: Tenant Ownership Columns, Safe Backfill & Staged RLS Helpers
-- Strictly additive & idempotent.
-- * Backfills company_id on all existing company-owned tables from verified
--   parent / employee FKs with 'company-a' fallback for legacy VRM singletons.
-- * Replaces global unique constraints with (company_id, ...) scoped uniqueness
--   so new tenants never collide with VRM data.
-- * Creates staged PostgreSQL RLS helper functions WITHOUT activating RLS in
--   production yet (RLS activation occurs in Phase 3 after API/job hardening).
-- ============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.schema_migrations (
  version TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  applied_by TEXT NOT NULL DEFAULT current_user
);

-- ----------------------------------------------------------------------------
-- 1. Core Identity, Department, Designation & Employee Unique Constraint Scoping
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  rec RECORD;
BEGIN
  -- departments
  IF to_regclass('public.departments') IS NOT NULL THEN
    ALTER TABLE public.departments ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    UPDATE public.departments SET company_id = 'company-a' WHERE company_id IS NULL OR TRIM(company_id) = '';
    ALTER TABLE public.departments ALTER COLUMN company_id SET DEFAULT 'company-a';
    ALTER TABLE public.departments ALTER COLUMN company_id SET NOT NULL;

    -- Drop global unique constraints on code alone
    FOR rec IN
      SELECT conname FROM pg_constraint
      WHERE conrelid = 'public.departments'::regclass AND contype = 'u' AND conname LIKE '%code%'
    LOOP
      EXECUTE format('ALTER TABLE public.departments DROP CONSTRAINT IF EXISTS %I', rec.conname);
    END LOOP;
    CREATE UNIQUE INDEX IF NOT EXISTS uq_departments_company_code
      ON public.departments (company_id, UPPER(TRIM(code)));
    CREATE INDEX IF NOT EXISTS idx_departments_company
      ON public.departments (company_id, name);
  END IF;

  -- designations (backfill from departments)
  IF to_regclass('public.designations') IS NOT NULL THEN
    ALTER TABLE public.designations ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    IF to_regclass('public.departments') IS NOT NULL THEN
      UPDATE public.designations dg
      SET company_id = d.company_id
      FROM public.departments d
      WHERE dg.department_id = d.id
        AND (dg.company_id IS NULL OR dg.company_id IS DISTINCT FROM d.company_id);
    END IF;
    UPDATE public.designations SET company_id = 'company-a' WHERE company_id IS NULL OR TRIM(company_id) = '';
    ALTER TABLE public.designations ALTER COLUMN company_id SET DEFAULT 'company-a';
    ALTER TABLE public.designations ALTER COLUMN company_id SET NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_designations_company ON public.designations (company_id, department_id);
  END IF;

  -- employees: scope email / employee_id / auth_id uniqueness by company_id while keeping VRM untouched
  IF to_regclass('public.employees') IS NOT NULL THEN
    ALTER TABLE public.employees ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    UPDATE public.employees SET company_id = 'company-a' WHERE company_id IS NULL OR TRIM(company_id) = '';
    ALTER TABLE public.employees ALTER COLUMN company_id SET DEFAULT 'company-a';
    ALTER TABLE public.employees ALTER COLUMN company_id SET NOT NULL;

    -- Drop global single-column unique constraints on employee_id, email, auth_id
    FOR rec IN
      SELECT c.conname
      FROM pg_constraint c
      WHERE c.conrelid = 'public.employees'::regclass
        AND c.contype = 'u'
        AND array_length(c.conkey, 1) = 1
        AND EXISTS (
          SELECT 1 FROM pg_attribute a
          WHERE a.attrelid = c.conrelid
            AND a.attnum = c.conkey[1]
            AND a.attname IN ('employee_id', 'email', 'auth_id')
        )
    LOOP
      EXECUTE format('ALTER TABLE public.employees DROP CONSTRAINT IF EXISTS %I CASCADE', rec.conname);
    END LOOP;

    FOR rec IN
      SELECT i.relname AS index_name
      FROM pg_index x
      JOIN pg_class i ON i.oid = x.indexrelid
      WHERE x.indrelid = 'public.employees'::regclass
        AND x.indisunique = TRUE
        AND NOT x.indisprimary
        AND x.indnatts = 1
        AND EXISTS (
          SELECT 1 FROM pg_attribute a
          WHERE a.attrelid = x.indrelid
            AND a.attnum = ANY(x.indkey::int2[])
            AND a.attname IN ('employee_id', 'email', 'auth_id')
        )
    LOOP
      EXECUTE format('DROP INDEX IF EXISTS public.%I', rec.index_name);
    END LOOP;

    CREATE UNIQUE INDEX IF NOT EXISTS uq_employees_company_employee_id
      ON public.employees (company_id, LOWER(TRIM(employee_id)));
    CREATE UNIQUE INDEX IF NOT EXISTS uq_employees_company_email
      ON public.employees (company_id, LOWER(TRIM(email::text)));
    CREATE UNIQUE INDEX IF NOT EXISTS uq_employees_company_auth_id
      ON public.employees (company_id, auth_id)
      WHERE auth_id IS NOT NULL;
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 2. Attendance, Leaves, Shifts, Documents & Field Tracking Backfill
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  -- Helper pattern: backfill company_id from employees(id) -> employee_id
  IF to_regclass('public.employee_documents') IS NOT NULL THEN
    ALTER TABLE public.employee_documents ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    UPDATE public.employee_documents t SET company_id = e.company_id
    FROM public.employees e WHERE t.employee_id = e.id AND (t.company_id IS NULL OR t.company_id IS DISTINCT FROM e.company_id);
    UPDATE public.employee_documents SET company_id = 'company-a' WHERE company_id IS NULL;
    ALTER TABLE public.employee_documents ALTER COLUMN company_id SET NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_employee_documents_company ON public.employee_documents (company_id, employee_id);
  END IF;

  IF to_regclass('public.attendance_records') IS NOT NULL THEN
    ALTER TABLE public.attendance_records ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    UPDATE public.attendance_records t SET company_id = e.company_id
    FROM public.employees e WHERE t.employee_id = e.id AND (t.company_id IS NULL OR t.company_id IS DISTINCT FROM e.company_id);
    UPDATE public.attendance_records SET company_id = 'company-a' WHERE company_id IS NULL;
    ALTER TABLE public.attendance_records ALTER COLUMN company_id SET NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_attendance_records_company_date ON public.attendance_records (company_id, date DESC, shift_date DESC);
  END IF;

  IF to_regclass('public.attendance_punch_events') IS NOT NULL THEN
    ALTER TABLE public.attendance_punch_events ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    UPDATE public.attendance_punch_events t SET company_id = e.company_id
    FROM public.employees e WHERE t.employee_id = e.id AND (t.company_id IS NULL OR t.company_id IS DISTINCT FROM e.company_id);
    UPDATE public.attendance_punch_events SET company_id = 'company-a' WHERE company_id IS NULL;
    ALTER TABLE public.attendance_punch_events ALTER COLUMN company_id SET NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_att_punch_events_company ON public.attendance_punch_events (company_id, employee_id, punched_at DESC);
  END IF;

  IF to_regclass('public.attendance_correction_audit_logs') IS NOT NULL THEN
    ALTER TABLE public.attendance_correction_audit_logs ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    UPDATE public.attendance_correction_audit_logs t SET company_id = e.company_id
    FROM public.employees e WHERE t.employee_id = e.id AND (t.company_id IS NULL OR t.company_id IS DISTINCT FROM e.company_id);
    UPDATE public.attendance_correction_audit_logs SET company_id = 'company-a' WHERE company_id IS NULL;
    ALTER TABLE public.attendance_correction_audit_logs ALTER COLUMN company_id SET NOT NULL;
  END IF;

  IF to_regclass('public.face_logs') IS NOT NULL THEN
    ALTER TABLE public.face_logs ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    UPDATE public.face_logs t SET company_id = e.company_id
    FROM public.employees e WHERE t.employee_id = e.id AND (t.company_id IS NULL OR t.company_id IS DISTINCT FROM e.company_id);
    UPDATE public.face_logs SET company_id = 'company-a' WHERE company_id IS NULL;
    ALTER TABLE public.face_logs ALTER COLUMN company_id SET NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_face_logs_company_ts ON public.face_logs (company_id, timestamp DESC);
  END IF;

  IF to_regclass('public.leave_requests') IS NOT NULL THEN
    ALTER TABLE public.leave_requests ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    UPDATE public.leave_requests t SET company_id = e.company_id
    FROM public.employees e WHERE t.employee_id = e.id AND (t.company_id IS NULL OR t.company_id IS DISTINCT FROM e.company_id);
    UPDATE public.leave_requests SET company_id = 'company-a' WHERE company_id IS NULL;
    ALTER TABLE public.leave_requests ALTER COLUMN company_id SET NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_leave_requests_company_status ON public.leave_requests (company_id, status, created_at DESC);
  END IF;

  IF to_regclass('public.shift_requests') IS NOT NULL THEN
    ALTER TABLE public.shift_requests ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    UPDATE public.shift_requests t SET company_id = e.company_id
    FROM public.employees e WHERE t.employee_id = e.id AND (t.company_id IS NULL OR t.company_id IS DISTINCT FROM e.company_id);
    UPDATE public.shift_requests SET company_id = 'company-a' WHERE company_id IS NULL;
    ALTER TABLE public.shift_requests ALTER COLUMN company_id SET NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_shift_requests_company ON public.shift_requests (company_id, status);
  END IF;

  IF to_regclass('public.field_duty_assignments') IS NOT NULL THEN
    ALTER TABLE public.field_duty_assignments ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    UPDATE public.field_duty_assignments t SET company_id = e.company_id
    FROM public.employees e WHERE t.employee_id = e.id AND (t.company_id IS NULL OR t.company_id IS DISTINCT FROM e.company_id);
    UPDATE public.field_duty_assignments SET company_id = 'company-a' WHERE company_id IS NULL;
    ALTER TABLE public.field_duty_assignments ALTER COLUMN company_id SET NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_field_duty_company ON public.field_duty_assignments (company_id, start_date DESC);
  END IF;

  IF to_regclass('public.field_trip_sessions') IS NOT NULL THEN
    ALTER TABLE public.field_trip_sessions ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    UPDATE public.field_trip_sessions t SET company_id = e.company_id
    FROM public.employees e WHERE t.employee_id = e.id AND (t.company_id IS NULL OR t.company_id IS DISTINCT FROM e.company_id);
    UPDATE public.field_trip_sessions SET company_id = 'company-a' WHERE company_id IS NULL;
    ALTER TABLE public.field_trip_sessions ALTER COLUMN company_id SET NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_field_trips_company_status ON public.field_trip_sessions (company_id, status, trip_start_time DESC);
  END IF;

  IF to_regclass('public.field_location_points') IS NOT NULL THEN
    ALTER TABLE public.field_location_points ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    UPDATE public.field_location_points t SET company_id = e.company_id
    FROM public.employees e WHERE t.employee_id = e.id AND (t.company_id IS NULL OR t.company_id IS DISTINCT FROM e.company_id);
    UPDATE public.field_location_points SET company_id = 'company-a' WHERE company_id IS NULL;
    ALTER TABLE public.field_location_points ALTER COLUMN company_id SET NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_field_points_company_trip ON public.field_location_points (company_id, trip_id, recorded_at DESC);
  END IF;

  IF to_regclass('public.field_tracking_alerts') IS NOT NULL THEN
    ALTER TABLE public.field_tracking_alerts ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    UPDATE public.field_tracking_alerts t SET company_id = e.company_id
    FROM public.employees e WHERE t.employee_id = e.id AND (t.company_id IS NULL OR t.company_id IS DISTINCT FROM e.company_id);
    UPDATE public.field_tracking_alerts SET company_id = 'company-a' WHERE company_id IS NULL;
    ALTER TABLE public.field_tracking_alerts ALTER COLUMN company_id SET NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_field_alerts_company_status ON public.field_tracking_alerts (company_id, status);
  END IF;

  IF to_regclass('public.field_tracking_alert_events') IS NOT NULL THEN
    ALTER TABLE public.field_tracking_alert_events ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    UPDATE public.field_tracking_alert_events t SET company_id = e.company_id
    FROM public.employees e WHERE t.employee_id = e.id AND (t.company_id IS NULL OR t.company_id IS DISTINCT FROM e.company_id);
    UPDATE public.field_tracking_alert_events SET company_id = 'company-a' WHERE company_id IS NULL;
    ALTER TABLE public.field_tracking_alert_events ALTER COLUMN company_id SET NOT NULL;
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 3. Payroll, Overtime, Expenses, Finance & Claims Backfill
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  rec RECORD;
BEGIN
  -- payroll_settings: move from global singleton to per-company row
  IF to_regclass('public.payroll_settings') IS NOT NULL THEN
    ALTER TABLE public.payroll_settings ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    UPDATE public.payroll_settings SET company_id = 'company-a' WHERE company_id IS NULL OR TRIM(company_id) = '';
    ALTER TABLE public.payroll_settings ALTER COLUMN company_id SET NOT NULL;
    FOR rec IN
      SELECT conname FROM pg_constraint
      WHERE conrelid = 'public.payroll_settings'::regclass AND contype = 'u' AND conname LIKE '%org_key%'
    LOOP
      EXECUTE format('ALTER TABLE public.payroll_settings DROP CONSTRAINT IF EXISTS %I', rec.conname);
    END LOOP;
    CREATE UNIQUE INDEX IF NOT EXISTS uq_payroll_settings_company ON public.payroll_settings (company_id);
  END IF;

  IF to_regclass('public.salary_structures') IS NOT NULL THEN
    ALTER TABLE public.salary_structures ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    UPDATE public.salary_structures t SET company_id = e.company_id
    FROM public.employees e WHERE t.employee_id = e.id AND (t.company_id IS NULL OR t.company_id IS DISTINCT FROM e.company_id);
    UPDATE public.salary_structures SET company_id = 'company-a' WHERE company_id IS NULL;
    ALTER TABLE public.salary_structures ALTER COLUMN company_id SET NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_salary_structures_company ON public.salary_structures (company_id, employee_id);
  END IF;

  IF to_regclass('public.overtime_records') IS NOT NULL THEN
    ALTER TABLE public.overtime_records ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    UPDATE public.overtime_records t SET company_id = e.company_id
    FROM public.employees e WHERE t.employee_id = e.id AND (t.company_id IS NULL OR t.company_id IS DISTINCT FROM e.company_id);
    UPDATE public.overtime_records SET company_id = 'company-a' WHERE company_id IS NULL;
    ALTER TABLE public.overtime_records ALTER COLUMN company_id SET NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_overtime_records_company ON public.overtime_records (company_id, date DESC);
  END IF;

  IF to_regclass('public.department_ot_policies') IS NOT NULL THEN
    ALTER TABLE public.department_ot_policies ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    UPDATE public.department_ot_policies SET company_id = 'company-a' WHERE company_id IS NULL;
    ALTER TABLE public.department_ot_policies ALTER COLUMN company_id SET NOT NULL;
    FOR rec IN
      SELECT conname FROM pg_constraint
      WHERE conrelid = 'public.department_ot_policies'::regclass AND contype = 'u' AND conname LIKE '%department_name%'
    LOOP
      EXECUTE format('ALTER TABLE public.department_ot_policies DROP CONSTRAINT IF EXISTS %I', rec.conname);
    END LOOP;
    CREATE UNIQUE INDEX IF NOT EXISTS uq_dept_ot_policies_company_name
      ON public.department_ot_policies (company_id, LOWER(TRIM(department_name)));
  END IF;

  IF to_regclass('public.employee_ot_policies') IS NOT NULL THEN
    ALTER TABLE public.employee_ot_policies ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    UPDATE public.employee_ot_policies t SET company_id = e.company_id
    FROM public.employees e WHERE LOWER(TRIM(t.employee_id)) = LOWER(TRIM(e.employee_id))
      AND (t.company_id IS NULL OR t.company_id = 'company-a');
    UPDATE public.employee_ot_policies SET company_id = 'company-a' WHERE company_id IS NULL;
    ALTER TABLE public.employee_ot_policies ALTER COLUMN company_id SET NOT NULL;
    FOR rec IN
      SELECT conname FROM pg_constraint
      WHERE conrelid = 'public.employee_ot_policies'::regclass AND contype = 'u' AND conname LIKE '%employee_id%'
    LOOP
      EXECUTE format('ALTER TABLE public.employee_ot_policies DROP CONSTRAINT IF EXISTS %I', rec.conname);
    END LOOP;
    CREATE UNIQUE INDEX IF NOT EXISTS uq_emp_ot_policies_company_emp
      ON public.employee_ot_policies (company_id, LOWER(TRIM(employee_id)));
  END IF;

  IF to_regclass('public.employee_department_history') IS NOT NULL THEN
    ALTER TABLE public.employee_department_history ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    UPDATE public.employee_department_history SET company_id = 'company-a' WHERE company_id IS NULL;
    ALTER TABLE public.employee_department_history ALTER COLUMN company_id SET NOT NULL;
  END IF;

  IF to_regclass('public.payroll_runs') IS NOT NULL THEN
    ALTER TABLE public.payroll_runs ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    UPDATE public.payroll_runs SET company_id = 'company-a' WHERE company_id IS NULL;
    ALTER TABLE public.payroll_runs ALTER COLUMN company_id SET NOT NULL;
    FOR rec IN
      SELECT conname FROM pg_constraint
      WHERE conrelid = 'public.payroll_runs'::regclass AND contype = 'u'
    LOOP
      EXECUTE format('ALTER TABLE public.payroll_runs DROP CONSTRAINT IF EXISTS %I', rec.conname);
    END LOOP;
    CREATE UNIQUE INDEX IF NOT EXISTS uq_payroll_runs_company_period
      ON public.payroll_runs (company_id, payroll_year, payroll_month);
  END IF;

  IF to_regclass('public.payroll_records') IS NOT NULL THEN
    ALTER TABLE public.payroll_records ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    UPDATE public.payroll_records t SET company_id = e.company_id
    FROM public.employees e WHERE t.employee_id = e.id AND (t.company_id IS NULL OR t.company_id IS DISTINCT FROM e.company_id);
    UPDATE public.payroll_records SET company_id = 'company-a' WHERE company_id IS NULL;
    ALTER TABLE public.payroll_records ALTER COLUMN company_id SET NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_payroll_records_company ON public.payroll_records (company_id, employee_id);
  END IF;

  IF to_regclass('public.payroll_earnings') IS NOT NULL THEN
    ALTER TABLE public.payroll_earnings ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    UPDATE public.payroll_earnings SET company_id = 'company-a' WHERE company_id IS NULL;
    ALTER TABLE public.payroll_earnings ALTER COLUMN company_id SET NOT NULL;
  END IF;

  IF to_regclass('public.payroll_deductions') IS NOT NULL THEN
    ALTER TABLE public.payroll_deductions ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    UPDATE public.payroll_deductions SET company_id = 'company-a' WHERE company_id IS NULL;
    ALTER TABLE public.payroll_deductions ALTER COLUMN company_id SET NOT NULL;
  END IF;

  IF to_regclass('public.payroll_attendance') IS NOT NULL THEN
    ALTER TABLE public.payroll_attendance ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    UPDATE public.payroll_attendance SET company_id = 'company-a' WHERE company_id IS NULL;
    ALTER TABLE public.payroll_attendance ALTER COLUMN company_id SET NOT NULL;
  END IF;

  IF to_regclass('public.payslips') IS NOT NULL THEN
    ALTER TABLE public.payslips ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    UPDATE public.payslips t SET company_id = e.company_id
    FROM public.employees e WHERE t.employee_id = e.id AND (t.company_id IS NULL OR t.company_id IS DISTINCT FROM e.company_id);
    UPDATE public.payslips SET company_id = 'company-a' WHERE company_id IS NULL;
    ALTER TABLE public.payslips ALTER COLUMN company_id SET NOT NULL;
    FOR rec IN
      SELECT conname FROM pg_constraint
      WHERE conrelid = 'public.payslips'::regclass AND contype = 'u' AND conname LIKE '%payslip_number%'
    LOOP
      EXECUTE format('ALTER TABLE public.payslips DROP CONSTRAINT IF EXISTS %I', rec.conname);
    END LOOP;
    CREATE UNIQUE INDEX IF NOT EXISTS uq_payslips_company_number
      ON public.payslips (company_id, payslip_number);
  END IF;

  IF to_regclass('public.payroll_audit_logs') IS NOT NULL THEN
    ALTER TABLE public.payroll_audit_logs ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    UPDATE public.payroll_audit_logs SET company_id = 'company-a' WHERE company_id IS NULL;
    ALTER TABLE public.payroll_audit_logs ALTER COLUMN company_id SET NOT NULL;
  END IF;

  IF to_regclass('public.advance_salary_records') IS NOT NULL THEN
    ALTER TABLE public.advance_salary_records ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    UPDATE public.advance_salary_records t SET company_id = e.company_id
    FROM public.employees e WHERE t.employee_id = e.id AND (t.company_id IS NULL OR t.company_id IS DISTINCT FROM e.company_id);
    UPDATE public.advance_salary_records SET company_id = 'company-a' WHERE company_id IS NULL;
    ALTER TABLE public.advance_salary_records ALTER COLUMN company_id SET NOT NULL;
  END IF;

  IF to_regclass('public.expenses') IS NOT NULL THEN
    ALTER TABLE public.expenses ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    UPDATE public.expenses t SET company_id = e.company_id
    FROM public.employees e WHERE t.employee_id = e.id AND (t.company_id IS NULL OR t.company_id IS DISTINCT FROM e.company_id);
    UPDATE public.expenses SET company_id = 'company-a' WHERE company_id IS NULL;
    ALTER TABLE public.expenses ALTER COLUMN company_id SET NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_expenses_company_date ON public.expenses (company_id, date DESC);
  END IF;

  IF to_regclass('public.field_allowance_approvals') IS NOT NULL THEN
    ALTER TABLE public.field_allowance_approvals ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    UPDATE public.field_allowance_approvals t SET company_id = r.company_id
    FROM public.field_allowance_requests r WHERE t.request_id = r.id;
    UPDATE public.field_allowance_approvals SET company_id = 'company-a' WHERE company_id IS NULL;
    ALTER TABLE public.field_allowance_approvals ALTER COLUMN company_id SET NOT NULL;
  END IF;

  IF to_regclass('public.field_allowance_distributions') IS NOT NULL THEN
    ALTER TABLE public.field_allowance_distributions ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    UPDATE public.field_allowance_distributions t SET company_id = r.company_id
    FROM public.field_allowance_requests r WHERE t.request_id = r.id;
    UPDATE public.field_allowance_distributions SET company_id = 'company-a' WHERE company_id IS NULL;
    ALTER TABLE public.field_allowance_distributions ALTER COLUMN company_id SET NOT NULL;
  END IF;

  IF to_regclass('public.field_allowance_daily_reports') IS NOT NULL THEN
    ALTER TABLE public.field_allowance_daily_reports ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    UPDATE public.field_allowance_daily_reports t SET company_id = r.company_id
    FROM public.field_allowance_requests r WHERE t.request_id = r.id;
    UPDATE public.field_allowance_daily_reports SET company_id = 'company-a' WHERE company_id IS NULL;
    ALTER TABLE public.field_allowance_daily_reports ALTER COLUMN company_id SET NOT NULL;
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 4. Tasks, Performance, Recruitment, Assets, Config, Notifications, RBAC
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  rec RECORD;
  v_tbl TEXT;
BEGIN
  IF to_regclass('public.enterprise_tasks') IS NOT NULL THEN
    ALTER TABLE public.enterprise_tasks ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    UPDATE public.enterprise_tasks SET company_id = 'company-a' WHERE company_id IS NULL;
    ALTER TABLE public.enterprise_tasks ALTER COLUMN company_id SET NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_enterprise_tasks_company ON public.enterprise_tasks (company_id, created_at DESC);
  END IF;

  IF to_regclass('public.tasks') IS NOT NULL THEN
    ALTER TABLE public.tasks ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    UPDATE public.tasks SET company_id = 'company-a' WHERE company_id IS NULL;
    ALTER TABLE public.tasks ALTER COLUMN company_id SET NOT NULL;
    FOR rec IN
      SELECT conname FROM pg_constraint
      WHERE conrelid = 'public.tasks'::regclass AND contype = 'u' AND conname LIKE '%task_number%'
    LOOP
      EXECUTE format('ALTER TABLE public.tasks DROP CONSTRAINT IF EXISTS %I', rec.conname);
    END LOOP;
    CREATE UNIQUE INDEX IF NOT EXISTS uq_tasks_company_number ON public.tasks (company_id, task_number);
  END IF;

  IF to_regclass('public.mom_meetings') IS NOT NULL THEN
    ALTER TABLE public.mom_meetings ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    UPDATE public.mom_meetings SET company_id = 'company-a' WHERE company_id IS NULL;
    ALTER TABLE public.mom_meetings ALTER COLUMN company_id SET NOT NULL;
    FOR rec IN
      SELECT conname FROM pg_constraint
      WHERE conrelid = 'public.mom_meetings'::regclass AND contype = 'u' AND conname LIKE '%meeting_number%'
    LOOP
      EXECUTE format('ALTER TABLE public.mom_meetings DROP CONSTRAINT IF EXISTS %I', rec.conname);
    END LOOP;
    CREATE UNIQUE INDEX IF NOT EXISTS uq_mom_meetings_company_number ON public.mom_meetings (company_id, meeting_number);
  END IF;

  FOREACH v_tbl IN ARRAY ARRAY[
    'task_assignees', 'task_updates', 'task_comments', 'task_attachments',
    'task_timeline', 'task_audit_logs', 'task_dependencies',
    'mom_action_items', 'task_escalations', 'task_masters',
    'performance_scores', 'performance_history'
  ] LOOP
    IF to_regclass('public.' || v_tbl) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT ''company-a''', v_tbl);
      EXECUTE format('UPDATE public.%I SET company_id = ''company-a'' WHERE company_id IS NULL', v_tbl);
      EXECUTE format('ALTER TABLE public.%I ALTER COLUMN company_id SET NOT NULL', v_tbl);
    END IF;
  END LOOP;

  IF to_regclass('public.job_openings') IS NOT NULL THEN
    ALTER TABLE public.job_openings ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    IF to_regclass('public.departments') IS NOT NULL THEN
      UPDATE public.job_openings j SET company_id = d.company_id FROM public.departments d WHERE j.department_id = d.id;
    END IF;
    UPDATE public.job_openings SET company_id = 'company-a' WHERE company_id IS NULL;
    ALTER TABLE public.job_openings ALTER COLUMN company_id SET NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_job_openings_company ON public.job_openings (company_id, status);
  END IF;

  IF to_regclass('public.candidates') IS NOT NULL THEN
    ALTER TABLE public.candidates ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    IF to_regclass('public.job_openings') IS NOT NULL THEN
      UPDATE public.candidates c SET company_id = j.company_id FROM public.job_openings j WHERE c.job_id = j.id;
    END IF;
    UPDATE public.candidates SET company_id = 'company-a' WHERE company_id IS NULL;
    ALTER TABLE public.candidates ALTER COLUMN company_id SET NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_candidates_company ON public.candidates (company_id, stage);
  END IF;

  IF to_regclass('public.assets') IS NOT NULL THEN
    ALTER TABLE public.assets ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    UPDATE public.assets SET company_id = 'company-a' WHERE company_id IS NULL;
    ALTER TABLE public.assets ALTER COLUMN company_id SET NOT NULL;
    FOR rec IN
      SELECT conname FROM pg_constraint
      WHERE conrelid = 'public.assets'::regclass AND contype = 'u'
    LOOP
      EXECUTE format('ALTER TABLE public.assets DROP CONSTRAINT IF EXISTS %I', rec.conname);
    END LOOP;
    CREATE UNIQUE INDEX IF NOT EXISTS uq_assets_company_tag ON public.assets (company_id, asset_tag);
    CREATE UNIQUE INDEX IF NOT EXISTS uq_assets_company_serial
      ON public.assets (company_id, serial_number)
      WHERE serial_number IS NOT NULL AND TRIM(serial_number) <> '';
  END IF;

  IF to_regclass('public.asset_audit_logs') IS NOT NULL THEN
    ALTER TABLE public.asset_audit_logs ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    UPDATE public.asset_audit_logs SET company_id = 'company-a' WHERE company_id IS NULL;
    ALTER TABLE public.asset_audit_logs ALTER COLUMN company_id SET NOT NULL;
  END IF;

  IF to_regclass('public.geofence_config') IS NOT NULL THEN
    ALTER TABLE public.geofence_config ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    UPDATE public.geofence_config SET company_id = 'company-a' WHERE company_id IS NULL;
    ALTER TABLE public.geofence_config ALTER COLUMN company_id SET NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS uq_geofence_config_company ON public.geofence_config (company_id);
  END IF;

  IF to_regclass('public.workflow_config') IS NOT NULL THEN
    ALTER TABLE public.workflow_config ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    UPDATE public.workflow_config SET company_id = 'company-a' WHERE company_id IS NULL;
    ALTER TABLE public.workflow_config ALTER COLUMN company_id SET NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS uq_workflow_config_company ON public.workflow_config (company_id);
  END IF;

  IF to_regclass('public.company_settings') IS NOT NULL THEN
    ALTER TABLE public.company_settings ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    UPDATE public.company_settings SET company_id = 'company-a' WHERE company_id IS NULL;
    ALTER TABLE public.company_settings ALTER COLUMN company_id SET NOT NULL;
    FOR rec IN
      SELECT conname FROM pg_constraint
      WHERE conrelid = 'public.company_settings'::regclass AND contype = 'u' AND conname LIKE '%setting_key%'
    LOOP
      EXECUTE format('ALTER TABLE public.company_settings DROP CONSTRAINT IF EXISTS %I', rec.conname);
    END LOOP;
    CREATE UNIQUE INDEX IF NOT EXISTS uq_company_settings_company_key
      ON public.company_settings (company_id, setting_key);
  END IF;

  IF to_regclass('public.notifications') IS NOT NULL THEN
    ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    UPDATE public.notifications SET company_id = 'company-a' WHERE company_id IS NULL;
    ALTER TABLE public.notifications ALTER COLUMN company_id SET NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_notifications_company_created ON public.notifications (company_id, created_at DESC);
  END IF;

  IF to_regclass('public.notification_recipients') IS NOT NULL THEN
    ALTER TABLE public.notification_recipients ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'company-a';
    IF to_regclass('public.notifications') IS NOT NULL THEN
      UPDATE public.notification_recipients nr SET company_id = n.company_id
      FROM public.notifications n WHERE nr.notification_id = n.id;
    END IF;
    UPDATE public.notification_recipients SET company_id = 'company-a' WHERE company_id IS NULL;
    ALTER TABLE public.notification_recipients ALTER COLUMN company_id SET NOT NULL;
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 5. Auth Audit, Password Resets, Refresh Tokens & Per-Company RBAC Table
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.auth_audit_logs') IS NOT NULL THEN
    ALTER TABLE public.auth_audit_logs
      ADD COLUMN IF NOT EXISTS user_id UUID,
      ADD COLUMN IF NOT EXISTS company_id TEXT;
    UPDATE public.auth_audit_logs SET company_id = 'company-a' WHERE company_id IS NULL AND UPPER(COALESCE(employee_id, '')) <> 'EMP-000';
    CREATE INDEX IF NOT EXISTS idx_auth_audit_logs_company_time ON public.auth_audit_logs (company_id, performed_at DESC);
  END IF;

  IF to_regclass('public.password_resets') IS NOT NULL THEN
    ALTER TABLE public.password_resets
      ADD COLUMN IF NOT EXISTS user_id UUID,
      ADD COLUMN IF NOT EXISTS company_id TEXT;
    CREATE INDEX IF NOT EXISTS idx_password_resets_user ON public.password_resets (user_id, is_used, expires_at) WHERE user_id IS NOT NULL;
  END IF;

  IF to_regclass('public.auth_refresh_tokens') IS NOT NULL THEN
    ALTER TABLE public.auth_refresh_tokens
      ADD COLUMN IF NOT EXISTS platform_user_id UUID,
      ADD COLUMN IF NOT EXISTS active_company_id TEXT,
      ADD COLUMN IF NOT EXISTS membership_id UUID;
    UPDATE public.auth_refresh_tokens SET active_company_id = 'company-a' WHERE active_company_id IS NULL AND UPPER(COALESCE(employee_code, '')) <> 'EMP-000';
    CREATE INDEX IF NOT EXISTS idx_auth_refresh_tokens_company ON public.auth_refresh_tokens (active_company_id, revoked_at);
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.company_rbac_permissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id TEXT NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  role_key TEXT NOT NULL,
  role_name TEXT NOT NULL,
  data_access TEXT NOT NULL DEFAULT 'own',
  module_permissions JSONB NOT NULL DEFAULT '{}'::jsonb,
  special_permissions TEXT[] NOT NULL DEFAULT '{}'::text[],
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_company_rbac_role UNIQUE (company_id, role_key)
);

-- ----------------------------------------------------------------------------
-- 6. Staged PostgreSQL RLS Context Helpers (Not Activated in Production Yet)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.current_app_company_id()
RETURNS TEXT
LANGUAGE sql
STABLE
AS $$
  SELECT NULLIF(current_setting('app.current_company_id', true), '');
$$;

CREATE OR REPLACE FUNCTION public.is_platform_super_admin_tx()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
AS $$
  SELECT COALESCE(NULLIF(current_setting('app.is_platform_super_admin', true), ''), 'false')::boolean;
$$;

CREATE OR REPLACE FUNCTION public.saas_rls_company_check(row_company_id TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
AS $$
  SELECT
    public.is_platform_super_admin_tx()
    OR (
      public.current_app_company_id() IS NOT NULL
      AND row_company_id = public.current_app_company_id()
    );
$$;

INSERT INTO public.schema_migrations (version, name)
VALUES ('051', '051_saas_tenant_columns_and_backfill')
ON CONFLICT (version) DO NOTHING;

COMMIT;
