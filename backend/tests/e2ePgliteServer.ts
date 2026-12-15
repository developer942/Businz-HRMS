import pg from 'pg';
import bcrypt from 'bcrypt';
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { uuid_ossp } from '@electric-sql/pglite/contrib/uuid_ossp';
import { citext } from '@electric-sql/pglite/contrib/citext';

const ROOT_DIR = path.resolve(import.meta.dirname, '..', '..');
const MIGRATIONS_DIR = path.join(ROOT_DIR, 'backend', 'migrations');
const VPS_DB_DIR = path.join(ROOT_DIR, 'deploy', 'vps', 'db');

async function runSqlFile(db: PGlite, filePath: string) {
  let sql = fs.readFileSync(filePath, 'utf8');
  sql = sql.replace(/CREATE EXTENSION IF NOT EXISTS "pgcrypto";/gi, '');
  sql = sql.replace(/CREATE EXTENSION IF NOT EXISTS pgcrypto;/gi, '');
  await db.exec(sql);
}

async function main() {
  const db = new PGlite({
    extensions: {
      'uuid-ossp': uuid_ossp,
      citext,
    },
  });
  await db.waitReady;
  await db.exec('CREATE EXTENSION IF NOT EXISTS citext;');
  await db.exec(`
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
        CREATE ROLE service_role NOLOGIN;
      END IF;
    END $$;
  `);

  // Patch pg.Pool BEFORE importing database.ts/app.ts so all queries & transactions use PGlite
  const PoolProto = pg.Pool.prototype as any;
  PoolProto.query = function (textOrConfig: any, values?: any[]) {
    if (typeof textOrConfig === 'string') {
      return db.query(textOrConfig, values || []);
    }
    if (textOrConfig && typeof textOrConfig.text === 'string') {
      return db.query(textOrConfig.text, textOrConfig.values || []);
    }
    return Promise.resolve({ rows: [], rowCount: 0 });
  };
  PoolProto.connect = async function () {
    return {
      query: (textOrConfig: any, values?: any[]) => {
        if (typeof textOrConfig === 'string') {
          return db.query(textOrConfig, values || []);
        }
        if (textOrConfig && typeof textOrConfig.text === 'string') {
          return db.query(textOrConfig.text, textOrConfig.values || []);
        }
        return Promise.resolve({ rows: [], rowCount: 0 });
      },
      release: () => {},
    };
  };
  PoolProto.end = async function () {};

  await runSqlFile(db, path.join(VPS_DB_DIR, '00-pre-supabase-compat.sql'));
  await runSqlFile(db, path.join(ROOT_DIR, 'backend', 'schema.sql'));
  await runSqlFile(db, path.join(VPS_DB_DIR, '20-app-tables.sql'));
  await runSqlFile(db, path.join(VPS_DB_DIR, '30-schema-sync.sql'));
  await runSqlFile(db, path.join(VPS_DB_DIR, '35-align-role-ids.sql'));
  await runSqlFile(db, path.join(MIGRATIONS_DIR, '024_field_allowance_module.sql'));
  await runSqlFile(db, path.join(MIGRATIONS_DIR, '028_performance_and_refresh_sessions.sql'));
  await runSqlFile(db, path.join(MIGRATIONS_DIR, '039_finance_and_claims_complete_workflow.sql'));
  await runSqlFile(db, path.join(MIGRATIONS_DIR, '041_employee_directory_permanent_integrity.sql'));
  await runSqlFile(db, path.join(MIGRATIONS_DIR, '043_attendance_correction_and_payroll_settings_engine.sql'));

  const pwHash = await bcrypt.hash('TestPass@2026!', 10);

  // Seed VRM (company-a) departments & employees BEFORE 050/051 backfill
  await db.query(
    `INSERT INTO public.departments (id, name, code, budget) VALUES
       ('11111111-1111-4111-8111-000000000001'::uuid, 'Management', 'MGMT', 0),
       ('11111111-1111-4111-8111-000000000002'::uuid, 'Engineering', 'ENG', 0)
     ON CONFLICT DO NOTHING`
  );
  await db.query(
    `INSERT INTO public.employees (
       id, employee_id, first_name, last_name, email, department_id, designation, status,
       password, must_change_password, account_status, role_id, payroll_eligible
     ) VALUES
       ('22222222-2222-4222-8222-000000000001'::uuid, 'VRM-001', 'Velmurugan', 'M', 'vrm.ceo@test.local', '11111111-1111-4111-8111-000000000001'::uuid, 'CEO', 'Active', $1, FALSE, 'ACTIVE', '42a8b0c3-22e5-40a0-bf78-2dd14475c6d6'::uuid, TRUE),
       ('22222222-2222-4222-8222-000000000002'::uuid, 'EMP-VRM-002', 'Arun', 'VRM', 'arun.vrm@test.local', '11111111-1111-4111-8111-000000000002'::uuid, 'Site Engineer', 'Active', $1, FALSE, 'ACTIVE', '965e3410-4ab8-4930-9740-89aa34216ac3'::uuid, TRUE)`,
    [pwHash]
  );

  await runSqlFile(db, path.join(MIGRATIONS_DIR, '050_saas_multi_company_foundation.sql'));
  await runSqlFile(db, path.join(MIGRATIONS_DIR, '051_saas_tenant_columns_and_backfill.sql'));
  await runSqlFile(db, path.join(MIGRATIONS_DIR, '052_saas_staged_rls_policies.sql'));
  await runSqlFile(db, path.join(MIGRATIONS_DIR, '053_saas_child_tenant_isolation_and_rls.sql'));
  await runSqlFile(db, path.join(MIGRATIONS_DIR, '054_saas_phase4_subscription_engine.sql'));

  // Seed Platform Super Admin for Super Admin Portal E2E
  await db.query(
    `INSERT INTO public.users (id, email, full_name, password_hash, is_platform_super_admin, platform_role, account_status, must_change_password)
     VALUES ('99999999-9999-4999-8999-000000000001'::uuid, 'platform@businz.local', 'BUSINZ Owner', $1, TRUE, 'PLATFORM_SUPER_ADMIN', 'ACTIVE', FALSE)
     ON CONFLICT (id) DO NOTHING`,
    [pwHash]
  );

  // Seed Company B (ABC Industries) & Company C (Expired Corp)
  await db.query(
    `INSERT INTO public.companies (id, company_code, name, legal_name, display_name, status, is_grandfathered)
     VALUES
       ('company-b', 'ABC', 'ABC Industries', 'ABC Industries Pvt Ltd', 'ABC Industries', 'ACTIVE', FALSE),
       ('company-c', 'EXP', 'Expired Corp', 'Expired Corp Pvt Ltd', 'Expired Corp', 'ACTIVE', FALSE)
     ON CONFLICT (id) DO NOTHING`
  );

  await db.query(
    `INSERT INTO public.company_subscriptions (
       company_id, plan_id, status, is_grandfathered, auto_suspend_exempt, current_period_start, current_period_end, grace_period_days
     )
     SELECT 'company-b', id, 'ACTIVE', FALSE, FALSE, NOW() - INTERVAL '5 days', NOW() + INTERVAL '25 days', 7
     FROM public.subscription_plans WHERE code = 'STANDARD'
     ON CONFLICT DO NOTHING`
  );
  await db.query(
    `INSERT INTO public.company_subscriptions (
       company_id, plan_id, status, is_grandfathered, auto_suspend_exempt, current_period_start, current_period_end, grace_period_days
     )
     SELECT 'company-c', id, 'TRIAL_EXPIRED', FALSE, FALSE, NOW() - INTERVAL '40 days', NOW() - INTERVAL '10 days', 0
     FROM public.subscription_plans WHERE code = 'BASIC'
     ON CONFLICT DO NOTHING`
  );

  await db.query(
    `INSERT INTO public.company_module_entitlements (company_id, module_key, is_enabled, source)
     SELECT 'company-b', pmm.module_key, pmm.is_enabled, 'PLAN'
     FROM public.plan_module_mappings pmm
     JOIN public.subscription_plans sp ON sp.id = pmm.plan_id
     WHERE sp.code = 'STANDARD'
     ON CONFLICT (company_id, module_key) DO NOTHING`
  );

  // Disable finance_claims module on company-b to test MODULE_DISABLED denial
  await db.query(
    `INSERT INTO public.company_module_entitlements (company_id, module_key, is_enabled, source)
     VALUES ('company-b', 'finance_claims', FALSE, 'OVERRIDE')
     ON CONFLICT (company_id, module_key) DO UPDATE SET is_enabled = FALSE, source = 'OVERRIDE'`
  );

  await db.query(
    `INSERT INTO public.departments (id, company_id, name, code, budget) VALUES
       ('11111111-1111-4111-8111-0000000000b1'::uuid, 'company-b', 'Operations', 'OPS-B', 0),
       ('11111111-1111-4111-8111-0000000000c1'::uuid, 'company-c', 'Admin', 'ADM-C', 0)`
  );

  await db.query(
    `INSERT INTO public.employees (
       id, company_id, employee_id, first_name, last_name, email, department_id, designation, status,
       password, must_change_password, account_status, role_id, payroll_eligible
     ) VALUES
       ('22222222-2222-4222-8222-0000000000b1'::uuid, 'company-b', 'ABC-001', 'Meera', 'ABC', 'abc.ceo@test.local', '11111111-1111-4111-8111-0000000000b1'::uuid, 'CEO', 'Active', $1, FALSE, 'ACTIVE', '42a8b0c3-22e5-40a0-bf78-2dd14475c6d6'::uuid, TRUE),
       ('22222222-2222-4222-8222-0000000000b2'::uuid, 'company-b', 'EMP-ABC-002', 'Priya', 'ABC', 'priya.abc@test.local', '11111111-1111-4111-8111-0000000000b1'::uuid, 'Analyst', 'Active', $1, FALSE, 'ACTIVE', '965e3410-4ab8-4930-9740-89aa34216ac3'::uuid, TRUE),
       ('22222222-2222-4222-8222-0000000000c1'::uuid, 'company-c', 'EXP-001', 'Rohan', 'Expired', 'expired@test.local', '11111111-1111-4111-8111-0000000000c1'::uuid, 'CEO', 'Active', $1, FALSE, 'ACTIVE', '42a8b0c3-22e5-40a0-bf78-2dd14475c6d6'::uuid, TRUE),
       ('aaaaaaaa-aaaa-4aaa-8aaa-000000000010'::uuid, 'company-a', 'VRM-099', 'Multi', 'Switcher', 'multi@test.local', '11111111-1111-4111-8111-000000000001'::uuid, 'CEO', 'Active', $1, FALSE, 'ACTIVE', '42a8b0c3-22e5-40a0-bf78-2dd14475c6d6'::uuid, TRUE),
       ('bbbbbbbb-bbbb-4bbb-8bbb-000000000010'::uuid, 'company-b', 'ABC-099', 'Multi', 'Switcher', 'multi@test.local', '11111111-1111-4111-8111-0000000000b1'::uuid, 'CEO', 'Active', $1, FALSE, 'ACTIVE', '42a8b0c3-22e5-40a0-bf78-2dd14475c6d6'::uuid, TRUE)`,
    [pwHash]
  );

  // Sync unified users & add multi-company user (multi@test.local) for company switching
  await db.query(
    `INSERT INTO public.users (id, email, full_name, password_hash, is_platform_super_admin, account_status, must_change_password)
     VALUES
       ('44444444-4444-4444-8444-0000000000b1'::uuid, 'abc.ceo@test.local', 'Meera ABC', $1, FALSE, 'ACTIVE', FALSE),
       ('44444444-4444-4444-8444-0000000000c1'::uuid, 'expired@test.local', 'Rohan Expired', $1, FALSE, 'ACTIVE', FALSE),
       ('44444444-4444-4444-8444-0000000000d1'::uuid, 'multi@test.local', 'Multi Switcher', $1, FALSE, 'ACTIVE', FALSE)
     ON CONFLICT (id) DO NOTHING`,
    [pwHash]
  );

  await db.query(
    `INSERT INTO public.company_memberships (user_id, company_id, employee_record_id, employee_code, role_key, role_label, status, is_billing_admin, is_default)
     VALUES
       ('44444444-4444-4444-8444-0000000000b1'::uuid, 'company-b', '22222222-2222-4222-8222-0000000000b1'::uuid, 'ABC-001', 'ceo', 'CEO', 'ACTIVE', TRUE, TRUE),
       ('44444444-4444-4444-8444-0000000000c1'::uuid, 'company-c', '22222222-2222-4222-8222-0000000000c1'::uuid, 'EXP-001', 'ceo', 'CEO', 'ACTIVE', TRUE, TRUE),
       ('44444444-4444-4444-8444-0000000000d1'::uuid, 'company-a', 'aaaaaaaa-aaaa-4aaa-8aaa-000000000010'::uuid, 'VRM-099', 'ceo', 'CEO', 'ACTIVE', TRUE, TRUE),
       ('44444444-4444-4444-8444-0000000000d1'::uuid, 'company-b', 'bbbbbbbb-bbbb-4bbb-8bbb-000000000010'::uuid, 'ABC-099', 'ceo', 'CEO', 'ACTIVE', TRUE, FALSE)
     ON CONFLICT DO NOTHING`
  );

  // Seed tenant-scoped attendance, tracking, payroll & finance claim receipt
  const today = new Date().toISOString().slice(0, 10);
  await db.query(
    `INSERT INTO public.attendance_records (id, company_id, employee_id, date, shift_date, status, method)
     VALUES
       ('55555555-5555-4555-8555-0000000000a1'::uuid, 'company-a', '22222222-2222-4222-8222-000000000002'::uuid, $1::date, $1::date, 'Present', 'Manual Punch'),
       ('55555555-5555-4555-8555-0000000000b1'::uuid, 'company-b', '22222222-2222-4222-8222-0000000000b2'::uuid, $1::date, $1::date, 'Present', 'Manual Punch')`,
    [today]
  );

  await db.query(
    `INSERT INTO public.field_allowance_requests (id, company_id, trip_code, employee_id, employee_name, purpose, destination, start_date, end_date, advance_required, requested_amount, status)
     VALUES
       ('66666666-6666-4666-8666-0000000000b1'::uuid, 'company-b', 'FA-B-001', 'EMP-ABC-002', 'Priya ABC', 'Site Audit B', 'Chennai B', $1::date, $1::date, FALSE, 0, 'PENDING_APPROVAL')`,
    [today]
  );

  const expressMod = await import('express');
  const { app } = await import('../src/app.js');
  const { requireTenantContext, requireActiveSubscription, requireModuleEntitlement } = await import('../src/middleware/tenantContext.js');
  const { authenticateToken } = await import('../src/middleware/authMiddleware.js');

  // Wrap app so E2E probe routes are registered before app's catch-all notFoundHandler
  const rootApp = expressMod.default();
  rootApp.get('/api/v1/e2e/probe-finance', authenticateToken, requireTenantContext, requireActiveSubscription(), requireModuleEntitlement('finance_claims'), (req, res) => {
    res.json({ success: true, companyId: req.tenant?.companyId });
  });
  rootApp.use(app);

  rootApp.listen(8000, '127.0.0.1', () => {
    console.log('E2E_PGLITE_READY');
  });
}

main().catch((err) => {
  console.error('E2E_PGLITE_FAILED:', err);
  process.exit(1);
});
