-- Migration 069: Add nullable payroll_run_id and salary_structure_id links to public.payroll_records
-- Additive only: preserves existing payroll_month (DATE), unique_employee_payroll_month,
-- hr_payroll_status enum, and all existing salary records without modification.

BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE public.payroll_records
  ADD COLUMN IF NOT EXISTS payroll_run_id TEXT
    REFERENCES public.payroll_runs(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS salary_structure_id UUID
    REFERENCES public.salary_structures(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_payroll_records_run_company
  ON public.payroll_records (company_id, payroll_run_id)
  WHERE payroll_run_id IS NOT NULL;

COMMIT;
