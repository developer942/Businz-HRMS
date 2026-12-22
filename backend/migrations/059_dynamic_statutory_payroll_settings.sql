-- ============================================================================
-- Migration 059: Dynamic Effective-Dated Statutory Payroll Settings
--
-- Strictly ADDITIVE & IDEMPOTENT:
-- - Creates append-only table public.statutory_settings for platform-managed
--   statutory payroll rates & limits (WAGE_PERCENT, EPF_RATE, EPF_LIMIT,
--   ESIC_RATE, ESIC_LIMIT).
-- - Allows multiple rows for the same (setting_key, effective_from) so a wrong
--   entry can be corrected by inserting a newer row (latest created row wins,
--   full audit history preserved).
-- - ZERO drops, ZERO deletes, ZERO updates of existing payroll/employee data.
-- - Does NOT modify any existing live EPF/ESIC formulas or old payslips.
--
-- Safe Rollback (if ever needed):
--   DROP TABLE IF EXISTS public.statutory_settings;
-- ============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.statutory_settings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sequence_no BIGSERIAL NOT NULL,
  setting_key TEXT NOT NULL CHECK (setting_key ~ '^[A-Z][A-Z0-9_]{1,63}$'),
  label TEXT NOT NULL,
  value NUMERIC(14, 4) NOT NULL CHECK (value >= 0),
  unit TEXT NOT NULL DEFAULT 'INR' CHECK (unit IN ('PERCENT', 'INR', 'NUMBER')),
  effective_from DATE NOT NULL,
  notes TEXT,
  changed_by_user_id UUID,
  changed_by_name TEXT NOT NULL DEFAULT 'System',
  changed_by_email TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_statutory_settings_effective_lookup
  ON public.statutory_settings (setting_key, effective_from DESC, created_at DESC, sequence_no DESC);

CREATE INDEX IF NOT EXISTS idx_statutory_settings_created_at
  ON public.statutory_settings (created_at DESC, sequence_no DESC);

-- Idempotent initial seed rows (only inserted if no row exists yet for that key + effective_from)
INSERT INTO public.statutory_settings (
  setting_key, label, value, unit, effective_from, notes, changed_by_name
)
SELECT v.setting_key, v.label, v.value, v.unit, v.effective_from::date, v.notes, 'System Seed (Migration 059)'
FROM (
  VALUES
    ('WAGE_PERCENT', 'Statutory Wage Floor Percentage', 50.0000,    'PERCENT', '2000-01-01', 'Code on Wages 50% statutory wage floor'),
    ('EPF_RATE',     'EPF Employee Contribution Rate',  12.0000,    'PERCENT', '2000-01-01', 'Standard EPF employee contribution percentage'),
    ('EPF_LIMIT',    'EPF Statutory Wage Ceiling',      15000.0000, 'INR',     '2000-01-01', 'EPF statutory monthly wage ceiling up to 2026-09-16'),
    ('EPF_LIMIT',    'EPF Statutory Wage Ceiling',      25000.0000, 'INR',     '2026-09-17', 'Revised EPF statutory monthly wage ceiling effective 2026-09-17'),
    ('ESIC_RATE',    'ESIC Employee Contribution Rate', 0.7500,     'PERCENT', '2000-01-01', 'Standard ESIC employee contribution percentage'),
    ('ESIC_LIMIT',   'ESIC Statutory Wage Ceiling',     21000.0000, 'INR',     '2000-01-01', 'Standard ESIC statutory monthly wage ceiling')
) AS v(setting_key, label, value, unit, effective_from, notes)
WHERE NOT EXISTS (
  SELECT 1
  FROM public.statutory_settings s
  WHERE s.setting_key = v.setting_key
    AND s.effective_from = v.effective_from::date
);

-- Grant append-only privileges (SELECT + INSERT only; no UPDATE/DELETE) to app role when present
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hrms_app_user') THEN
    GRANT SELECT, INSERT ON public.statutory_settings TO hrms_app_user;
    GRANT USAGE, SELECT ON SEQUENCE public.statutory_settings_sequence_no_seq TO hrms_app_user;
  END IF;
END $$;

COMMIT;
