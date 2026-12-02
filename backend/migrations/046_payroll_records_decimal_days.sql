-- ============================================================================
-- Migration 046: Allow Decimal Half-Day Values in public.payroll_records
--
-- Root cause fixed:
--   `working_days`, `present_days`, `paid_leaves`, and `unpaid_leaves` on
--   `public.payroll_records` were defined as `INTEGER`, causing PostgreSQL to
--   reject any payroll upsert containing half-day counts (e.g. `present_days =
--   22.5`, `unpaid_leaves = 0.5` for VRM-045 Mumtazsulthana A and 6 other
--   half-day employees) with `22P02: invalid input syntax for type integer`.
--
--   Employees who joined after the initial integer payroll batch (like VRM-045
--   who joined 2026-11-03) ended up with ZERO rows in `public.payroll_records`,
--   causing them to disappear from November 2026 Payroll Management even though
--   their computed payroll record existed in `company_settings.payroll_records_data`.
--
-- Additive, lossless & idempotent:
--   1. Widens `working_days`, `present_days`, `paid_leaves`, and `unpaid_leaves`
--      from `integer` to `NUMERIC(6, 2)`.
--   2. Backfills missing active-employee rows (such as VRM-045) and refreshes
--      unpaid/unlocked half-day rows in `public.payroll_records` directly from
--      authoritative `company_settings.payroll_records_data` without touching
--      any `Paid` or `is_locked = true` records.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.schema_migrations (
    version TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    applied_by TEXT NOT NULL DEFAULT current_user
);

DO $$
DECLARE
    col_name TEXT;
    col_type TEXT;
BEGIN
    FOREACH col_name IN ARRAY ARRAY['working_days', 'present_days', 'paid_leaves', 'unpaid_leaves'] LOOP
        SELECT data_type INTO col_type
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'payroll_records'
          AND column_name = col_name;

        IF col_type IS NOT NULL AND col_type <> 'numeric' THEN
            EXECUTE format(
                'ALTER TABLE public.payroll_records ALTER COLUMN %I TYPE NUMERIC(6, 2) USING COALESCE(%I, 0)::numeric(6, 2)',
                col_name,
                col_name
            );
        END IF;
    END LOOP;
END $$;

-- Safely backfill any missing active-employee payroll rows (e.g. VRM-045) and
-- refresh unpaid/unlocked fractional-day rows whose previous upsert failed
-- because of integer day columns. Never overwrites Paid or locked records.
DO $$
DECLARE
    has_date_payroll_month BOOLEAN := FALSE;
BEGIN
    SELECT (data_type = 'date') INTO has_date_payroll_month
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'payroll_records'
      AND column_name = 'payroll_month';

    IF has_date_payroll_month THEN
        WITH settings_rows AS (
            SELECT
                UPPER(TRIM(COALESCE(elem->>'employeeId', elem->>'employee_id', ''))) AS emp_code,
                CASE LOWER(TRIM(COALESCE(elem->>'month', '')))
                    WHEN 'january' THEN 1
                    WHEN 'february' THEN 2
                    WHEN 'march' THEN 3
                    WHEN 'april' THEN 4
                    WHEN 'may' THEN 5
                    WHEN 'june' THEN 6
                    WHEN 'july' THEN 7
                    WHEN 'august' THEN 8
                    WHEN 'september' THEN 9
                    WHEN 'october' THEN 10
                    WHEN 'november' THEN 11
                    WHEN 'december' THEN 12
                    ELSE NULL
                END AS month_num,
                NULLIF(REGEXP_REPLACE(COALESCE(elem->>'year', ''), '[^0-9]', '', 'g'), '')::int AS year_num,
                COALESCE(NULLIF(elem->>'basicSalary', '')::double precision, 0) AS basic_salary,
                COALESCE(NULLIF(elem->>'allowances', '')::double precision, 0) AS allowances,
                COALESCE(NULLIF(elem->>'bonus', '')::double precision, 0) AS bonus,
                COALESCE(NULLIF(elem->>'taxDeduction', '')::double precision, 0) AS tax_deduction,
                COALESCE(NULLIF(elem->>'leaveDeduction', '')::double precision, 0) AS leave_deduction,
                COALESCE(NULLIF(elem->>'workingDays', '')::numeric(6,2), 0) AS working_days,
                COALESCE(NULLIF(elem->>'presentDays', '')::numeric(6,2), 0) AS present_days,
                COALESCE(NULLIF(elem->>'paidLeaves', '')::numeric(6,2), 0) AS paid_leaves,
                COALESCE(NULLIF(elem->>'unpaidLeaves', '')::numeric(6,2), 0) AS unpaid_leaves,
                COALESCE(NULLIF(elem->>'netSalary', '')::double precision, 0) AS net_salary,
                COALESCE(NULLIF(elem->>'lateAttendanceDeduction', '')::numeric(12,2), 0) AS late_attendance_deduction,
                CASE
                    WHEN LOWER(COALESCE(elem->>'status', '')) LIKE '%paid%' THEN 'Paid'::hr_payroll_status
                    WHEN LOWER(COALESCE(elem->>'status', '')) LIKE '%verif%' THEN 'Verified'::hr_payroll_status
                    WHEN LOWER(COALESCE(elem->>'status', '')) LIKE '%pend%'
                      OR LOWER(COALESCE(elem->>'status', '')) LIKE '%draft%' THEN 'Pending'::hr_payroll_status
                    ELSE 'Processed'::hr_payroll_status
                END AS norm_status
            FROM public.company_settings cs,
                 LATERAL jsonb_array_elements(
                     CASE WHEN jsonb_typeof(cs.setting_val) = 'array' THEN cs.setting_val ELSE '[]'::jsonb END
                 ) elem
            WHERE cs.setting_key = 'payroll_records_data'
        ),
        deduped_settings AS (
            SELECT DISTINCT ON (sr.emp_code, sr.year_num, sr.month_num)
                e.id AS employee_uuid,
                make_date(sr.year_num, sr.month_num, 1) AS payroll_month,
                sr.*
            FROM settings_rows sr
            JOIN public.employees e
              ON UPPER(TRIM(e.employee_id)) = sr.emp_code
            WHERE sr.month_num IS NOT NULL
              AND sr.year_num BETWEEN 2020 AND 2100
              AND e.status::text = 'Active'
              AND UPPER(TRIM(e.employee_id)) NOT IN ('VRM-001', 'EMP-000')
              AND UPPER(COALESCE(e.designation, '')) <> 'CEO'
            ORDER BY sr.emp_code, sr.year_num, sr.month_num, sr.net_salary DESC
        )
        INSERT INTO public.payroll_records (
            employee_id,
            payroll_month,
            basic_salary,
            allowances,
            bonus,
            tax_deduction,
            leave_deduction,
            working_days,
            present_days,
            paid_leaves,
            unpaid_leaves,
            net_salary,
            late_attendance_deduction,
            status
        )
        SELECT
            ds.employee_uuid,
            ds.payroll_month,
            ds.basic_salary,
            ds.allowances,
            ds.bonus,
            ds.tax_deduction,
            ds.leave_deduction,
            ds.working_days,
            ds.present_days,
            ds.paid_leaves,
            ds.unpaid_leaves,
            ds.net_salary,
            ds.late_attendance_deduction,
            ds.norm_status
        FROM deduped_settings ds
        ON CONFLICT (employee_id, payroll_month) DO UPDATE SET
            basic_salary = EXCLUDED.basic_salary,
            allowances = EXCLUDED.allowances,
            bonus = EXCLUDED.bonus,
            tax_deduction = EXCLUDED.tax_deduction,
            leave_deduction = EXCLUDED.leave_deduction,
            working_days = EXCLUDED.working_days,
            present_days = EXCLUDED.present_days,
            paid_leaves = EXCLUDED.paid_leaves,
            unpaid_leaves = EXCLUDED.unpaid_leaves,
            net_salary = EXCLUDED.net_salary,
            late_attendance_deduction = EXCLUDED.late_attendance_deduction,
            updated_at = NOW()
        WHERE public.payroll_records.status::text NOT IN ('Paid', 'PAID')
          AND COALESCE(public.payroll_records.is_locked, FALSE) = FALSE
          AND (
              EXCLUDED.present_days <> TRUNC(EXCLUDED.present_days)
              OR EXCLUDED.unpaid_leaves <> TRUNC(EXCLUDED.unpaid_leaves)
              OR EXCLUDED.paid_leaves <> TRUNC(EXCLUDED.paid_leaves)
          );
    END IF;
END $$;

INSERT INTO public.schema_migrations (version, name)
VALUES ('046', '046_payroll_records_decimal_days.sql')
ON CONFLICT (version) DO NOTHING;

-- Refresh PostgREST schema cache so decimal day columns take effect immediately without container restart
NOTIFY pgrst, 'reload schema';
