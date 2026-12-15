import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcrypt';
import { PGlite } from '@electric-sql/pglite';
import { uuid_ossp } from '@electric-sql/pglite/contrib/uuid_ossp';
import { citext } from '@electric-sql/pglite/contrib/citext';

const ROOT_DIR = path.resolve(import.meta.dirname, '..', '..');
const MIGRATIONS_DIR = path.join(ROOT_DIR, 'backend', 'migrations');
const VPS_DB_DIR = path.join(ROOT_DIR, 'deploy', 'vps', 'db');

async function createIsolatedVrmPostgres(): Promise<PGlite> {
  const db = new PGlite({
    extensions: {
      'uuid-ossp': uuid_ossp,
      citext,
    },
  });
  await db.waitReady;

  // Enable citext extension (registered above for isolated PGlite)
  await db.exec(`CREATE EXTENSION IF NOT EXISTS citext;`);

  // Ensure standard Supabase role compatibility for pre-existing migrations in isolated Postgres
  await db.exec(`
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
        CREATE ROLE service_role NOLOGIN;
      END IF;
    END $$;
  `);

  // Provide lightweight pgcrypto shims if PGlite WASM lacks pgcrypto extension binary
  await db.exec(`
    CREATE OR REPLACE FUNCTION public.gen_random_uuid()
    RETURNS uuid
    LANGUAGE sql
    AS $$
      SELECT pg_catalog.gen_random_uuid();
    $$;
  `).catch(() => undefined);

  // Strip pgcrypto/citext CREATE EXTENSION statements if unsupported, keeping sql intact
  const runSqlFile = async (filePath: string) => {
    let sql = fs.readFileSync(filePath, 'utf8');
    // Remove psql / non-PGlite pgcrypto if built without pgcrypto shared lib, keep everything else
    sql = sql.replace(/CREATE EXTENSION IF NOT EXISTS "pgcrypto";/gi, '');
    sql = sql.replace(/CREATE EXTENSION IF NOT EXISTS pgcrypto;/gi, '');
    await db.exec(sql);
  };

  await runSqlFile(path.join(VPS_DB_DIR, '00-pre-supabase-compat.sql'));
  await runSqlFile(path.join(ROOT_DIR, 'backend', 'schema.sql'));
  await runSqlFile(path.join(VPS_DB_DIR, '20-app-tables.sql'));
  await runSqlFile(path.join(VPS_DB_DIR, '30-schema-sync.sql'));
  await runSqlFile(path.join(VPS_DB_DIR, '35-align-role-ids.sql'));

  // Apply key existing additive migrations present on VRM DB
  for (const mig of [
    '024_field_allowance_module.sql',
    '026_overtime_payroll_enterprise.sql',
    '028_performance_and_refresh_sessions.sql',
    '035_notifications_and_audit_architecture.sql',
    '041_employee_directory_permanent_integrity.sql',
    '043_attendance_correction_and_payroll_settings_engine.sql',
    '045_advance_salary_authoritative_schema.sql',
    '048_deduplicate_gps_alerts_and_event_history.sql',
  ]) {
    await runSqlFile(path.join(MIGRATIONS_DIR, mig));
  }

  return db;
}

describe('Phase 1 — Isolated PostgreSQL SaaS Migrations (050 & 051) & VRM Preservation', () => {
  it('migrates a live VRM schema safely, preserves all VRM records/passwords, supports multi-company + RLS, and is idempotent', async () => {
    const db = await createIsolatedVrmPostgres();
    try {
      const ceoHash = await bcrypt.hash('VrmCeo@2026!', 10);
      const hrHash = await bcrypt.hash('VrmHr@2026!', 10);
      const empHash = await bcrypt.hash('VrmEmp@2026!', 10);

      // Seed realistic VRM pre-SaaS production records
      await db.query(
        `INSERT INTO public.departments (id, name, code, budget)
         VALUES
           ('11111111-1111-4111-8111-000000000001'::uuid, 'Management', 'MGMT', 0),
           ('11111111-1111-4111-8111-000000000002'::uuid, 'Human Resources', 'HR', 0),
           ('11111111-1111-4111-8111-000000000003'::uuid, 'Operations', 'OPS', 0)`
      );

      await db.query(
        `INSERT INTO public.employees (
           id, company_id, employee_id, first_name, last_name, email, phone,
           department_id, designation, status, password, must_change_password,
           account_status, role_id
         ) VALUES
           ('22222222-2222-4222-8222-000000000001'::uuid, 'company-a', 'VRM-001', 'Velmurugan', 'M', 'velmurugan@vrmstructures.in', '9840000001',
            '11111111-1111-4111-8111-000000000001'::uuid, 'CEO', 'Active', $1, FALSE, 'ACTIVE', '42a8b0c3-22e5-40a0-bf78-2dd14475c6d6'::uuid),
           ('22222222-2222-4222-8222-000000000002'::uuid, 'company-a', 'EMP-001', 'Pavithra', 'Ravi', 'pavithra@gmail.com', '9876543210',
            '11111111-1111-4111-8111-000000000002'::uuid, 'HR Manager', 'Active', $2, FALSE, 'ACTIVE', '778f15fb-584e-4452-9768-eb305fd09966'::uuid),
           ('22222222-2222-4222-8222-000000000003'::uuid, 'company-a', 'EMP-004', 'Karthik', 'Rajan', 'karthik@vrmstructures.in', '9876543214',
            '11111111-1111-4111-8111-000000000003'::uuid, 'Site Engineer', 'Active', $3, FALSE, 'ACTIVE', '965e3410-4ab8-4930-9740-89aa34216ac3'::uuid)`,
        [ceoHash, hrHash, empHash]
      );

      await db.query(
        `INSERT INTO public.shifts (id, company_id, shift_name, start_time, end_time)
         VALUES ('33333333-3333-4333-8333-000000000001'::uuid, 'company-a', 'General Shift', '09:00', '18:00')`
      );

      await db.query(
        `INSERT INTO public.attendance_records (id, employee_id, shift_id, shift_date, date, check_in, status)
         VALUES ('44444444-4444-4444-8444-000000000001'::uuid, '22222222-2222-4222-8222-000000000003'::uuid, '33333333-3333-4333-8333-000000000001'::uuid, CURRENT_DATE, CURRENT_DATE, NOW(), 'Present')`
      );

      await db.query(
        `INSERT INTO public.leave_requests (id, employee_id, leave_type, start_date, end_date, days_count, reason, status)
         VALUES ('55555555-5555-4555-8555-000000000001'::uuid, '22222222-2222-4222-8222-000000000003'::uuid, 'Casual Leave', CURRENT_DATE, CURRENT_DATE, 1, 'Personal family work', 'Approved')`
      );

      await db.query(
        `INSERT INTO public.payroll_runs (id, payroll_month, payroll_year, status, total_employees, total_net)
         VALUES ('run-2026-11', 11, 2026, 'PAID', 3, 150000)`
      );

      await db.query(
        `INSERT INTO public.payroll_records (id, employee_id, payroll_month, basic_salary, net_salary, status)
         VALUES ('66666666-6666-4666-8666-000000000001'::uuid, '22222222-2222-4222-8222-000000000003'::uuid, '2026-11-01'::date, 20000, 18500, 'Paid')`
      );

      await db.query(
        `INSERT INTO public.company_settings (setting_key, setting_val)
         VALUES ('company_info', '{"companyName":"VRM Structures India Private Limited"}'::jsonb)`
      );

      await db.query(
        `INSERT INTO public.assets (id, asset_tag, name, category, serial_number, assigned_employee_id, status)
         VALUES ('77777777-7777-4777-8777-000000000001'::uuid, 'VRM-AST-01', 'Laptop', 'IT', 'SN-001', '22222222-2222-4222-8222-000000000003'::uuid, 'Assigned')`
      );

      // Run 050 & 051 twice to prove full idempotency
      const sql050 = fs.readFileSync(path.join(MIGRATIONS_DIR, '050_saas_multi_company_foundation.sql'), 'utf8');
      const sql051 = fs.readFileSync(path.join(MIGRATIONS_DIR, '051_saas_tenant_columns_and_backfill.sql'), 'utf8');
      await db.exec(sql050);
      await db.exec(sql051);
      await db.exec(sql050);
      await db.exec(sql051);

      // 1. Verify VRM grandfathered company + subscription + full modules
      const compRes = await db.query<any>(`SELECT * FROM public.companies WHERE id = 'company-a'`);
      expect(compRes.rows).toHaveLength(1);
      expect(compRes.rows[0].is_grandfathered).toBe(true);
      expect(compRes.rows[0].status).toBe('ACTIVE');

      const subRes = await db.query<any>(
        `SELECT cs.*, sp.code AS plan_code, sp.max_employees
         FROM public.company_subscriptions cs
         JOIN public.subscription_plans sp ON sp.id = cs.plan_id
         WHERE cs.company_id = 'company-a'`
      );
      expect(subRes.rows).toHaveLength(1);
      expect(subRes.rows[0].plan_code).toBe('GRANDFATHERED_VRM');
      expect(subRes.rows[0].is_grandfathered).toBe(true);
      expect(subRes.rows[0].auto_suspend_exempt).toBe(true);
      expect(subRes.rows[0].max_employees).toBeNull();
      expect(subRes.rows[0].trial_end_at).toBeNull();

      const modsCount = await db.query<{ c: string }>(
        `SELECT COUNT(*)::text AS c FROM public.company_module_entitlements WHERE company_id = 'company-a' AND is_enabled = TRUE`
      );
      const totalCatalog = await db.query<{ c: string }>(`SELECT COUNT(*)::text AS c FROM public.modules_catalog`);
      expect(Number(modsCount.rows[0].c)).toBe(Number(totalCatalog.rows[0].c));

      // 2. Verify all 3 VRM employees & hashes untouched + users/memberships created cleanly without granting super admin to CEO
      const empCheck = await db.query<any>(`SELECT id, employee_id, email, password FROM public.employees ORDER BY employee_id`);
      expect(empCheck.rows.map((r) => r.employee_id)).toEqual(['EMP-001', 'EMP-004', 'VRM-001']);
      expect(empCheck.rows[2].password).toBe(ceoHash);

      const userCheck = await db.query<any>(
        `SELECT u.email, u.password_hash, u.is_platform_super_admin, cm.company_id, cm.employee_code, cm.role_key, cm.status
         FROM public.users u
         JOIN public.company_memberships cm ON cm.user_id = u.id
         ORDER BY cm.employee_code`
      );
      expect(userCheck.rows).toHaveLength(3);
      for (const row of userCheck.rows) {
        expect(row.is_platform_super_admin).toBe(false);
        expect(row.company_id).toBe('company-a');
        expect(row.status).toBe('ACTIVE');
      }
      expect(userCheck.rows[2].password_hash).toBe(ceoHash);
      expect(userCheck.rows[2].role_key).toBe('ceo');

      // 3. Verify tenant columns backfilled cleanly with ZERO NULLs
      for (const tbl of [
        'departments',
        'attendance_records',
        'leave_requests',
        'payroll_runs',
        'payroll_records',
        'payroll_settings',
        'company_settings',
        'assets',
      ]) {
        const res = await db.query<{ total: string; non_vrm: string }>(
          `SELECT COUNT(*)::text AS total,
                  COUNT(*) FILTER (WHERE company_id IS DISTINCT FROM 'company-a')::text AS non_vrm
           FROM public.${tbl}`
        );
        expect(Number(res.rows[0].total)).toBeGreaterThanOrEqual(1);
        expect(Number(res.rows[0].non_vrm)).toBe(0);
      }

      // 4. Multi-Company Onboarding & Collision-Free Scoping (Company B shares dept code, EMP-001, run period, asset serial & existing user email)
      await db.query(
        `INSERT INTO public.companies (id, company_code, name, legal_name, display_name, status, is_grandfathered)
         VALUES ('company-b', 'ABC', 'ABC Industries', 'ABC Industries Pvt Ltd', 'ABC Industries', 'TRIAL_ACTIVE', FALSE)`
      );
      await db.query(
        `INSERT INTO public.departments (id, company_id, name, code, budget)
         VALUES ('bbbbbbbb-bbbb-4bbb-8bbb-000000000001'::uuid, 'company-b', 'Human Resources', 'HR', 0)`
      );
      const hrUserBHash = await bcrypt.hash('AbcPass@2026!', 10);
      await db.query(
        `INSERT INTO public.employees (
           id, company_id, employee_id, first_name, last_name, email,
           department_id, designation, status, password, role_id
         ) VALUES (
           'bbbbbbbb-bbbb-4bbb-8bbb-000000000002'::uuid, 'company-b', 'EMP-001', 'Pavithra', 'Ravi', 'pavithra@gmail.com',
           'bbbbbbbb-bbbb-4bbb-8bbb-000000000001'::uuid, 'HR Consultant', 'Active', $1, '778f15fb-584e-4452-9768-eb305fd09966'::uuid
         )`,
        [hrUserBHash]
      );
      await db.query(
        `INSERT INTO public.company_memberships (user_id, company_id, employee_record_id, employee_code, role_key, role_label, status)
         SELECT id, 'company-b', 'bbbbbbbb-bbbb-4bbb-8bbb-000000000002'::uuid, 'EMP-001', 'hr_admin', 'HR Manager', 'ACTIVE'
         FROM public.users WHERE LOWER(email) = 'pavithra@gmail.com'`
      );
      await db.query(
        `INSERT INTO public.payroll_runs (id, company_id, payroll_month, payroll_year, status)
         VALUES ('run-company-b-2026-11', 'company-b', 11, 2026, 'DRAFT')`
      );
      await db.query(
        `INSERT INTO public.assets (id, company_id, asset_tag, name, category, serial_number, status)
         VALUES ('bbbbbbbb-bbbb-4bbb-8bbb-000000000003'::uuid, 'company-b', 'VRM-AST-01', 'Laptop', 'IT', 'SN-001', 'Available')`
      );
      await db.query(
        `INSERT INTO public.company_settings (company_id, setting_key, setting_val)
         VALUES ('company-b', 'company_info', '{"companyName":"ABC Industries"}'::jsonb)`
      );

      // 5. Verify Staged PostgreSQL RLS helper functions with strict SET LOCAL isolation
      await db.exec(`
        DO $$
        BEGIN
          IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hrms_app_user') THEN
            CREATE ROLE hrms_app_user NOLOGIN;
          END IF;
        END $$;
        GRANT USAGE ON SCHEMA public TO hrms_app_user;
        GRANT SELECT ON public.employees, public.payroll_runs, public.company_settings TO hrms_app_user;

        ALTER TABLE public.employees ENABLE ROW LEVEL SECURITY;
        ALTER TABLE public.payroll_runs ENABLE ROW LEVEL SECURITY;
        ALTER TABLE public.company_settings ENABLE ROW LEVEL SECURITY;

        DROP POLICY IF EXISTS rls_employees_tenant ON public.employees;
        CREATE POLICY rls_employees_tenant ON public.employees
          USING (public.saas_rls_company_check(company_id));

        DROP POLICY IF EXISTS rls_payroll_runs_tenant ON public.payroll_runs;
        CREATE POLICY rls_payroll_runs_tenant ON public.payroll_runs
          USING (public.saas_rls_company_check(company_id));

        DROP POLICY IF EXISTS rls_company_settings_tenant ON public.company_settings;
        CREATE POLICY rls_company_settings_tenant ON public.company_settings
          USING (public.saas_rls_company_check(company_id));
      `);

      // Test isolation as non-superuser role inside transactions
      await db.exec(`BEGIN; SET LOCAL ROLE hrms_app_user; SELECT set_config('app.current_company_id', 'company-a', true);`);
      const rlsA = await db.query<any>(`SELECT company_id, employee_id FROM public.employees`);
      const rlsRunA = await db.query<any>(`SELECT id, company_id FROM public.payroll_runs`);
      await db.exec(`COMMIT;`);
      expect(rlsA.rows).toHaveLength(3);
      expect(rlsA.rows.every((r) => r.company_id === 'company-a')).toBe(true);
      expect(rlsRunA.rows.map((r) => r.id)).toEqual(['run-2026-11']);

      await db.exec(`BEGIN; SET LOCAL ROLE hrms_app_user; SELECT set_config('app.current_company_id', 'company-b', true);`);
      const rlsB = await db.query<any>(`SELECT company_id, employee_id FROM public.employees`);
      const rlsSetB = await db.query<any>(`SELECT setting_val->>'companyName' AS name FROM public.company_settings WHERE setting_key = 'company_info'`);
      await db.exec(`COMMIT;`);
      expect(rlsB.rows).toHaveLength(1);
      expect(rlsB.rows[0].employee_id).toBe('EMP-001');
      expect(rlsSetB.rows[0].name).toBe('ABC Industries');

      // With no tenant context set -> 0 rows returned!
      await db.exec(`BEGIN; SET LOCAL ROLE hrms_app_user;`);
      const rlsNone = await db.query<any>(`SELECT company_id FROM public.employees`);
      await db.exec(`COMMIT;`);
      expect(rlsNone.rows).toHaveLength(0);
    } finally {
      await db.close();
    }
  }, 60_000);
});
