-- Migration 041: Employee Directory Permanent Data Integrity, Soft-Deactivation & Immutable Audit Trail
-- BUSINZ Enterprise HRMS
-- Strictly additive & non-destructive:
--   * Never deletes employees, never truncates tables, never resets passwords, never alters employee IDs/codes.
--   * Creates schema_migrations tracking table.
--   * Adds soft-deactivation / archival metadata columns to public.employees.
--   * Formalizes and hardens public.employee_profile_audit_logs with immutability protection and ON DELETE SET NULL.
--   * Creates a read-only integrity monitoring view (v_employee_directory_integrity) with zero PII/secrets.

BEGIN;

-- 1. Migration tracking table (idempotent)
CREATE TABLE IF NOT EXISTS public.schema_migrations (
  version TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  applied_by TEXT NOT NULL DEFAULT current_user
);

-- 2. Soft-deactivation & concurrency columns on public.employees (strictly additive)
ALTER TABLE public.employees
  ADD COLUMN IF NOT EXISTS company_id TEXT NOT NULL DEFAULT 'company-a',
  ADD COLUMN IF NOT EXISTS profile_data JSONB DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS row_version INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS payroll_eligible BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS is_archived BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS deactivated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS deactivated_by TEXT;

-- Ensure Inactive status value exists in hr_employee_status enum if enum is used
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_type WHERE typname = 'hr_employee_status') THEN
    ALTER TYPE public.hr_employee_status ADD VALUE IF NOT EXISTS 'Inactive';
  END IF;
END $$;

-- 3. Formalize public.employee_profile_audit_logs with full forensic fields & ON DELETE SET NULL
CREATE TABLE IF NOT EXISTS public.employee_profile_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id TEXT NOT NULL DEFAULT 'company-a',
  employee_id UUID REFERENCES public.employees(id) ON DELETE SET NULL,
  employee_code TEXT,
  action TEXT NOT NULL DEFAULT 'UPDATE',
  actor_user_id TEXT,
  performed_by TEXT NOT NULL,
  changed_fields TEXT[] NOT NULL DEFAULT '{}',
  old_values JSONB,
  new_values JSONB,
  effective_dates JSONB,
  operation_result TEXT NOT NULL DEFAULT 'SUCCESS',
  request_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.employee_profile_audit_logs
  ADD COLUMN IF NOT EXISTS employee_code TEXT,
  ADD COLUMN IF NOT EXISTS action TEXT NOT NULL DEFAULT 'UPDATE',
  ADD COLUMN IF NOT EXISTS actor_user_id TEXT,
  ADD COLUMN IF NOT EXISTS operation_result TEXT NOT NULL DEFAULT 'SUCCESS',
  ADD COLUMN IF NOT EXISTS request_id TEXT;

-- Preserve audit trail even if an employee row were ever removed at DB level
ALTER TABLE public.employee_profile_audit_logs
  ALTER COLUMN employee_id DROP NOT NULL;

ALTER TABLE public.employee_profile_audit_logs
  DROP CONSTRAINT IF EXISTS employee_profile_audit_logs_employee_id_fkey;

ALTER TABLE public.employee_profile_audit_logs
  ADD CONSTRAINT employee_profile_audit_logs_employee_id_fkey
  FOREIGN KEY (employee_id) REFERENCES public.employees(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_emp_profile_audit_employee_created
  ON public.employee_profile_audit_logs (employee_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_emp_profile_audit_code_created
  ON public.employee_profile_audit_logs (employee_code, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_emp_profile_audit_company_created
  ON public.employee_profile_audit_logs (company_id, created_at DESC);

-- 4. Immutability trigger protecting employee_profile_audit_logs from unauthorized modification
CREATE OR REPLACE FUNCTION public.prevent_employee_audit_log_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'employee_profile_audit_logs records are append-only and cannot be modified or deleted.'
    USING ERRCODE = '42501';
END;
$$;

DROP TRIGGER IF EXISTS trg_employee_profile_audit_logs_immutable ON public.employee_profile_audit_logs;
CREATE TRIGGER trg_employee_profile_audit_logs_immutable
  BEFORE UPDATE OR DELETE ON public.employee_profile_audit_logs
  FOR EACH ROW EXECUTE FUNCTION public.prevent_employee_audit_log_mutation();

-- 5. Read-only integrity monitoring view (zero PII or secrets)
CREATE OR REPLACE VIEW public.v_employee_directory_integrity AS
SELECT
  COUNT(*)::BIGINT AS total_employees,
  COUNT(*) FILTER (WHERE status::TEXT = 'Active' AND COALESCE(is_archived, FALSE) = FALSE)::BIGINT AS active_employees,
  COUNT(*) FILTER (WHERE status::TEXT = 'Inactive' OR COALESCE(account_status, 'ACTIVE') IN ('DEACTIVATED', 'DISABLED'))::BIGINT AS inactive_employees,
  COUNT(*) FILTER (WHERE status::TEXT = 'On Leave')::BIGINT AS on_leave_employees,
  COUNT(*) FILTER (WHERE status::TEXT = 'Terminated')::BIGINT AS terminated_employees,
  COUNT(*) FILTER (WHERE COALESCE(is_archived, FALSE) = TRUE)::BIGINT AS archived_employees,
  COUNT(*) FILTER (WHERE department_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.departments d WHERE d.id = e.department_id))::BIGINT AS orphaned_department_refs,
  COUNT(*) FILTER (WHERE reporting_manager_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.employees m WHERE m.id = e.reporting_manager_id))::BIGINT AS orphaned_manager_refs,
  (SELECT COUNT(*)::BIGINT FROM (SELECT LOWER(TRIM(employee_id)) FROM public.employees GROUP BY 1 HAVING COUNT(*) > 1) dup_codes) AS duplicate_employee_codes,
  (SELECT COUNT(*)::BIGINT FROM (SELECT LOWER(TRIM(email::TEXT)) FROM public.employees WHERE email IS NOT NULL AND TRIM(email::TEXT) <> '' GROUP BY 1 HAVING COUNT(*) > 1) dup_emails) AS duplicate_emails
FROM public.employees e;

-- Record migration version
INSERT INTO public.schema_migrations (version, name)
VALUES ('041', '041_employee_directory_permanent_integrity')
ON CONFLICT (version) DO NOTHING;

COMMIT;
