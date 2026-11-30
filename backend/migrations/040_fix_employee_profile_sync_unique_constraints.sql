-- Migration 040: Fix Employee Profile Sync Unique Constraint Conflicts
-- BUSINZ Enterprise HRMS
--
-- Root cause addressed:
-- 1. Pre-existing duplicate (employee_id, effective_from) rows in public.shift_assignments
--    caused `CREATE UNIQUE INDEX IF NOT EXISTS uq_shift_assignment_employee_effective` inside
--    employeeProfileSyncService to fail with PostgreSQL 23505 on every Employee Directory save.
-- 2. Legacy `unique_shift_employee UNIQUE (shift_id, employee_id)` constraint prevented
--    re-assigning an employee to a previously held shift on a new effective date.
-- 3. Ensures employee_weekly_off_assignments has a deduplicated unique index on
--    (employee_id, effective_from) so ON CONFLICT upserts never fail.

BEGIN;

-- 1. Ensure required columns exist on public.shift_assignments
ALTER TABLE public.shift_assignments
  ADD COLUMN IF NOT EXISTS company_id TEXT NOT NULL DEFAULT 'company-a',
  ADD COLUMN IF NOT EXISTS effective_from DATE NOT NULL DEFAULT CURRENT_DATE,
  ADD COLUMN IF NOT EXISTS effective_to DATE,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- 2. Drop legacy (shift_id, employee_id) unique constraint if still present
ALTER TABLE public.shift_assignments
  DROP CONSTRAINT IF EXISTS unique_shift_employee;

-- 3. Deduplicate any duplicate (employee_id, effective_from) rows while keeping the active/latest row
WITH ranked_shift_assignments AS (
  SELECT id,
         ROW_NUMBER() OVER (
           PARTITION BY employee_id, effective_from
           ORDER BY
             CASE WHEN effective_to IS NULL THEN 0 ELSE 1 END,
             updated_at DESC NULLS LAST,
             created_at DESC NULLS LAST,
             id DESC
         ) AS rn
    FROM public.shift_assignments
)
DELETE FROM public.shift_assignments sa
 USING ranked_shift_assignments r
 WHERE sa.id = r.id
   AND r.rn > 1;

-- 4. Ensure canonical unique index exists
CREATE UNIQUE INDEX IF NOT EXISTS uq_shift_assignment_employee_effective
  ON public.shift_assignments (employee_id, effective_from);

-- 5. Deduplicate employee_weekly_off_assignments and guarantee unique index if table exists
DO $$
BEGIN
  IF to_regclass('public.employee_weekly_off_assignments') IS NOT NULL THEN
    WITH ranked_weekly_off AS (
      SELECT id,
             ROW_NUMBER() OVER (
               PARTITION BY employee_id, effective_from
               ORDER BY
                 CASE WHEN effective_to IS NULL THEN 0 ELSE 1 END,
                 updated_at DESC NULLS LAST,
                 created_at DESC NULLS LAST,
                 id DESC
             ) AS rn
        FROM public.employee_weekly_off_assignments
    )
    DELETE FROM public.employee_weekly_off_assignments wo
     USING ranked_weekly_off r
     WHERE wo.id = r.id
       AND r.rn > 1;

    IF NOT EXISTS (
      SELECT 1
        FROM pg_indexes
       WHERE schemaname = 'public'
         AND tablename = 'employee_weekly_off_assignments'
         AND indexdef ILIKE '%UNIQUE%'
         AND indexdef ILIKE '%employee_id%'
         AND indexdef ILIKE '%effective_from%'
    ) THEN
      CREATE UNIQUE INDEX IF NOT EXISTS uq_emp_weekly_off_effective_idx
        ON public.employee_weekly_off_assignments (employee_id, effective_from);
    END IF;
  END IF;
END $$;

COMMIT;
