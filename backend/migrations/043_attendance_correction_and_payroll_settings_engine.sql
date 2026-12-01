-- Migration 043: Authoritative Attendance Correction, Raw Punch Audit & Payroll Settings Engine
-- BUSINZ Enterprise HRMS
-- Strictly additive & idempotent:
--   * Preserves original raw check-in/check-out punches & status alongside authorized corrections.
--   * Adds append-only attendance_correction_audit_logs for deterministic correction revision tracking.
--   * Hardens trg_attendance_hours so manual HR corrections preserve explicit working_hours and do not
--     fabricate unapproved OT for ineligible departments.
--   * Adds payroll_records / payroll_runs recalculation, late-deduction, OT, and calculation_snapshot columns.

BEGIN;

CREATE TABLE IF NOT EXISTS public.schema_migrations (
  version TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  applied_by TEXT NOT NULL DEFAULT current_user
);

-- 1. Raw punch preservation & correction version columns on public.attendance_records
ALTER TABLE public.attendance_records
  ADD COLUMN IF NOT EXISTS original_check_in TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS original_check_out TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS original_status TEXT,
  ADD COLUMN IF NOT EXISTS is_corrected BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS correction_version INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS corrected_by TEXT,
  ADD COLUMN IF NOT EXISTS corrected_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS correction_reason TEXT,
  ADD COLUMN IF NOT EXISTS late_duration_minutes INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS early_checkout_minutes INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS is_finalized BOOLEAN NOT NULL DEFAULT FALSE;

CREATE INDEX IF NOT EXISTS idx_attendance_records_emp_shift_date
  ON public.attendance_records (employee_id, shift_date);

CREATE INDEX IF NOT EXISTS idx_attendance_records_corrected
  ON public.attendance_records (employee_id, date)
  WHERE is_corrected = TRUE;

-- 2. Dedicated Attendance Correction Audit Log (append-only history)
CREATE TABLE IF NOT EXISTS public.attendance_correction_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  attendance_record_id UUID REFERENCES public.attendance_records(id) ON DELETE SET NULL,
  employee_id UUID NOT NULL REFERENCES public.employees(id) ON DELETE RESTRICT,
  employee_code TEXT NOT NULL,
  attendance_date DATE NOT NULL,
  revision_number INTEGER NOT NULL DEFAULT 1,
  actor_email TEXT NOT NULL,
  actor_role TEXT,
  reason TEXT NOT NULL,
  old_values JSONB NOT NULL DEFAULT '{}'::jsonb,
  new_values JSONB NOT NULL DEFAULT '{}'::jsonb,
  payroll_impact JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_att_corr_audit_emp_date
  ON public.attendance_correction_audit_logs (employee_id, attendance_date DESC, revision_number DESC);

-- 3. Ensure payroll_runs & payroll_records have recalculation, late-deduction, OT & snapshot columns
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'payroll_runs') THEN
    ALTER TABLE public.payroll_runs
      ADD COLUMN IF NOT EXISTS needs_recalculation BOOLEAN NOT NULL DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS revision_number INTEGER NOT NULL DEFAULT 1,
      ADD COLUMN IF NOT EXISTS recalculation_reason TEXT,
      ADD COLUMN IF NOT EXISTS processed_by_name TEXT,
      ADD COLUMN IF NOT EXISTS approved_by_name TEXT;
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'payroll_records') THEN
    ALTER TABLE public.payroll_records
      ADD COLUMN IF NOT EXISTS late_attendance_deduction NUMERIC(12, 2) NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS late_count INTEGER NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS late_policy_details TEXT,
      ADD COLUMN IF NOT EXISTS overtime_hours NUMERIC(8, 2) NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS overtime_rate NUMERIC(12, 4) NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS ot_variable_amount NUMERIC(12, 2) NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS needs_recalculation BOOLEAN NOT NULL DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS recalculation_reason TEXT,
      ADD COLUMN IF NOT EXISTS calculation_version INTEGER NOT NULL DEFAULT 1,
      ADD COLUMN IF NOT EXISTS settings_version INTEGER DEFAULT 1,
      ADD COLUMN IF NOT EXISTS attendance_revision_hash TEXT,
      ADD COLUMN IF NOT EXISTS calculation_snapshot JSONB;
  END IF;
END $$;

-- 4. Harden calculate_attendance_hours() trigger so authorized corrections preserve explicit
--    break-adjusted working_hours and never fabricate OT hours for ineligible departments.
CREATE OR REPLACE FUNCTION public.calculate_attendance_hours()
RETURNS TRIGGER AS $$
DECLARE
    raw_hours NUMERIC;
    effective_out TIMESTAMPTZ;
BEGIN
    IF NEW.check_in IS NOT NULL AND NEW.check_out IS NOT NULL THEN
        effective_out := NEW.check_out;
        IF effective_out < NEW.check_in THEN
            IF (EXTRACT(EPOCH FROM ((effective_out + INTERVAL '1 day') - NEW.check_in)) / 3600.0) <= 18.0 THEN
                effective_out := effective_out + INTERVAL '1 day';
                NEW.check_out := effective_out;
            END IF;
        END IF;

        raw_hours := EXTRACT(EPOCH FROM (effective_out - NEW.check_in)) / 3600.0;

        IF raw_hours >= 0 AND raw_hours <= 24.0 THEN
            -- Preserve explicit working_hours on authorized manual corrections
            IF NOT COALESCE(NEW.is_corrected, FALSE) OR COALESCE(NEW.working_hours, 0) <= 0 THEN
                NEW.working_hours := ROUND(raw_hours, 2);
            END IF;

            -- Do not blindly fabricate OT hours on authorized manual corrections
            IF NOT COALESCE(NEW.is_corrected, FALSE) THEN
                IF COALESCE(NEW.calculated_ot_hours, 0) <= 0 AND raw_hours > 9.0 THEN
                    NEW.calculated_ot_hours := ROUND(raw_hours - 9.0, 2);
                END IF;
            END IF;
        ELSE
            IF NOT COALESCE(NEW.is_corrected, FALSE) THEN
                NEW.working_hours := 0;
                NEW.calculated_ot_hours := 0;
            END IF;
        END IF;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- 5. Persistent, Auditable, Idempotent PAID Payroll Adjustments (linked to immutable Paid payroll_records)
CREATE TABLE IF NOT EXISTS public.payroll_adjustments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id TEXT NOT NULL DEFAULT 'company-a',
  original_payroll_record_id UUID REFERENCES public.payroll_records(id) ON DELETE RESTRICT,
  employee_id UUID NOT NULL REFERENCES public.employees(id) ON DELETE RESTRICT,
  employee_code TEXT NOT NULL,
  employee_name TEXT,
  payroll_month INTEGER NOT NULL CHECK (payroll_month >= 1 AND payroll_month <= 12),
  payroll_year INTEGER NOT NULL CHECK (payroll_year >= 2020),
  source_event_type TEXT NOT NULL DEFAULT 'ATTENDANCE_CORRECTION',
  source_event_id TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  old_net_salary NUMERIC(12, 2) NOT NULL DEFAULT 0,
  new_net_salary NUMERIC(12, 2) NOT NULL DEFAULT 0,
  adjustment_amount NUMERIC(12, 2) NOT NULL DEFAULT 0,
  old_late_deduction NUMERIC(12, 2) NOT NULL DEFAULT 0,
  new_late_deduction NUMERIC(12, 2) NOT NULL DEFAULT 0,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING_APPROVAL'
    CHECK (status IN ('PENDING_APPROVAL', 'APPROVED', 'DISBURSED', 'CANCELLED')),
  created_by TEXT NOT NULL,
  approved_by TEXT,
  approved_at TIMESTAMPTZ,
  disbursed_by TEXT,
  disbursed_at TIMESTAMPTZ,
  payment_reference TEXT,
  payment_mode TEXT,
  calculation_diff JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_payroll_adjustments_period
  ON public.payroll_adjustments (company_id, payroll_year, payroll_month, status);

CREATE INDEX IF NOT EXISTS idx_payroll_adjustments_emp
  ON public.payroll_adjustments (employee_id, payroll_year DESC, payroll_month DESC);

-- 6. Payroll Revision Audit Trail (for Processed/Approved revisions)
CREATE TABLE IF NOT EXISTS public.payroll_revision_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payroll_run_id TEXT,
  company_id TEXT NOT NULL DEFAULT 'company-a',
  payroll_month INTEGER NOT NULL,
  payroll_year INTEGER NOT NULL,
  revision_number INTEGER NOT NULL DEFAULT 1,
  performed_by TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT 'Authorized payroll revision',
  previous_totals JSONB NOT NULL DEFAULT '{}'::jsonb,
  new_totals JSONB NOT NULL DEFAULT '{}'::jsonb,
  employee_diffs JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO public.schema_migrations (version, name)
VALUES ('043', '043_attendance_correction_and_payroll_settings_engine')
ON CONFLICT (version) DO NOTHING;

COMMIT;
