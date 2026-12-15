import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import bcrypt from 'bcrypt';
import pg from 'pg';
import { PGlite } from '@electric-sql/pglite';
import { uuid_ossp } from '@electric-sql/pglite/contrib/uuid_ossp';
import { citext } from '@electric-sql/pglite/contrib/citext';

const ROOT_DIR = path.resolve(import.meta.dirname, '..', '..');
const MIGRATIONS_DIR = path.join(ROOT_DIR, 'backend', 'migrations');
const VPS_DB_DIR = path.join(ROOT_DIR, 'deploy', 'vps', 'db');
const HASH_DROP_FILE = path.join(os.tmpdir(), 'businz-hrms-local-preview-admin.bcrypt');
const PLATFORM_ADMIN_EMAIL = 'platform.admin@businz.local';

async function runSqlFile(db: PGlite, filePath: string) {
  let sql = fs.readFileSync(filePath, 'utf8');
  sql = sql.replace(/CREATE EXTENSION IF NOT EXISTS "pgcrypto";/gi, '');
  sql = sql.replace(/CREATE EXTENSION IF NOT EXISTS pgcrypto;/gi, '');
  await db.exec(sql);
}

async function main() {
  // Strictly isolated in-memory PGlite database (never connects to production or VPS)
  process.env.NODE_ENV = 'development';
  process.env.DATABASE_URL = 'postgres://isolated-local-pglite/hrms_local_preview';
  process.env.DATABASE_SSL = 'false';
  process.env.PORT = '8000';
  process.env.CORS_ORIGINS = 'http://localhost:5173,http://127.0.0.1:5173';
  process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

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

  // Route all pg.Pool queries to isolated in-memory PGlite before importing app.ts
  const PoolProto = pg.Pool.prototype as any;
  PoolProto.query = function (textOrConfig: any, values?: any[]) {
    if (typeof textOrConfig === 'string') return db.query(textOrConfig, values || []);
    if (textOrConfig && typeof textOrConfig.text === 'string') return db.query(textOrConfig.text, textOrConfig.values || []);
    return Promise.resolve({ rows: [], rowCount: 0 });
  };
  PoolProto.connect = async function () {
    return {
      query: (textOrConfig: any, values?: any[]) => {
        if (typeof textOrConfig === 'string') return db.query(textOrConfig, values || []);
        if (textOrConfig && typeof textOrConfig.text === 'string') return db.query(textOrConfig.text, textOrConfig.values || []);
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

  // Random unprinted hashes for seeded accounts (no hardcoded static passwords)
  const initialAdminHash = await bcrypt.hash(
    process.env.LOCAL_PREVIEW_ADMIN_PASSWORD || crypto.randomBytes(24).toString('base64url'),
    10
  );
  const tenantDummyHash = await bcrypt.hash(crypto.randomBytes(24).toString('base64url'), 10);

  // Seed grandfathered VRM (company-a) sample records BEFORE 050/051 backfill (VRM CEO is NEVER Platform Super Admin)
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
       ('22222222-2222-4222-8222-000000000001'::uuid, 'VRM-001', 'VRM', 'Executive', 'vrm.ceo@local.preview', '11111111-1111-4111-8111-000000000001'::uuid, 'CEO', 'Active', $1, FALSE, 'ACTIVE', '42a8b0c3-22e5-40a0-bf78-2dd14475c6d6'::uuid, TRUE),
       ('22222222-2222-4222-8222-000000000002'::uuid, 'VRM-002', 'Arun', 'Kumar', 'vrm.eng@local.preview', '11111111-1111-4111-8111-000000000002'::uuid, 'Site Engineer', 'Active', $1, FALSE, 'ACTIVE', '965e3410-4ab8-4930-9740-89aa34216ac3'::uuid, TRUE)
     ON CONFLICT DO NOTHING`,
    [tenantDummyHash]
  );

  await runSqlFile(db, path.join(MIGRATIONS_DIR, '050_saas_multi_company_foundation.sql'));
  await runSqlFile(db, path.join(MIGRATIONS_DIR, '051_saas_tenant_columns_and_backfill.sql'));
  await runSqlFile(db, path.join(MIGRATIONS_DIR, '052_saas_staged_rls_policies.sql'));
  await runSqlFile(db, path.join(MIGRATIONS_DIR, '053_saas_child_tenant_isolation_and_rls.sql'));
  await runSqlFile(db, path.join(MIGRATIONS_DIR, '054_saas_phase4_subscription_engine.sql'));
  await runSqlFile(db, path.join(MIGRATIONS_DIR, '055_saas_canonical_hrms_modules_and_integrations.sql'));

  // Provision dedicated isolated Platform Super Admin (completely separate from VRM CEO / employees)
  await db.query(
    `INSERT INTO public.users (id, email, full_name, password_hash, is_platform_super_admin, platform_role, account_status, must_change_password)
     VALUES ('99999999-9999-4999-8999-000000000001'::uuid, $1, 'BUSINZ Platform Super Admin', $2, TRUE, 'PLATFORM_SUPER_ADMIN', 'ACTIVE', FALSE)
     ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email, password_hash = EXCLUDED.password_hash`,
    [PLATFORM_ADMIN_EMAIL, initialAdminHash]
  );

  // Seed sample multi-tenant companies (Active Standard + Expired Trial with pending UTR payment)
  await db.query(
    `INSERT INTO public.companies (id, company_code, name, legal_name, display_name, status, is_grandfathered)
     VALUES
       ('company-b', 'ABC', 'ABC Industries', 'ABC Industries Pvt Ltd', 'ABC Industries', 'ACTIVE', FALSE),
       ('company-c', 'EXP', 'Expired Corp', 'Expired Corp Pvt Ltd', 'Expired Corp', 'SUSPENDED', FALSE)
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
  await db.query(
    `INSERT INTO public.departments (id, company_id, name, code, budget) VALUES
       ('11111111-1111-4111-8111-0000000000b1'::uuid, 'company-b', 'Operations', 'OPS-B', 0),
       ('11111111-1111-4111-8111-0000000000c1'::uuid, 'company-c', 'Admin', 'ADM-C', 0)
     ON CONFLICT DO NOTHING`
  );
  await db.query(
    `INSERT INTO public.employees (
       id, company_id, employee_id, first_name, last_name, email, department_id, designation, status,
       password, must_change_password, account_status, role_id, payroll_eligible
     ) VALUES
       ('22222222-2222-4222-8222-0000000000b1'::uuid, 'company-b', 'ABC-001', 'Meera', 'Operations', 'abc.ceo@local.preview', '11111111-1111-4111-8111-0000000000b1'::uuid, 'CEO', 'Active', $1, FALSE, 'ACTIVE', '42a8b0c3-22e5-40a0-bf78-2dd14475c6d6'::uuid, TRUE),
       ('22222222-2222-4222-8222-0000000000c1'::uuid, 'company-c', 'EXP-001', 'Rohan', 'Admin', 'exp.ceo@local.preview', '11111111-1111-4111-8111-0000000000c1'::uuid, 'CEO', 'Active', $1, FALSE, 'ACTIVE', '42a8b0c3-22e5-40a0-bf78-2dd14475c6d6'::uuid, TRUE)
     ON CONFLICT DO NOTHING`,
    [tenantDummyHash]
  );
  await db.query(
    `INSERT INTO public.users (id, email, full_name, password_hash, is_platform_super_admin, account_status, must_change_password)
     VALUES
       ('88888888-8888-4888-8888-0000000000b1'::uuid, 'abc.ceo@local.preview', 'Meera Operations', $1, FALSE, 'ACTIVE', FALSE),
       ('88888888-8888-4888-8888-0000000000c1'::uuid, 'exp.ceo@local.preview', 'Rohan Admin', $1, FALSE, 'ACTIVE', FALSE)
     ON CONFLICT (id) DO NOTHING`,
    [tenantDummyHash]
  );
  await db.query(
    `INSERT INTO public.company_memberships (user_id, company_id, employee_record_id, employee_code, role_key, role_label, department_access, status, is_billing_admin, is_default)
     VALUES
       ('88888888-8888-4888-8888-0000000000b1'::uuid, 'company-b', '22222222-2222-4222-8222-0000000000b1'::uuid, 'ABC-001', 'ceo', 'CEO', 'Operations', 'ACTIVE', TRUE, TRUE),
       ('88888888-8888-4888-8888-0000000000c1'::uuid, 'company-c', '22222222-2222-4222-8222-0000000000c1'::uuid, 'EXP-001', 'ceo', 'CEO', 'Admin', 'ACTIVE', TRUE, TRUE)
     ON CONFLICT (user_id, company_id) DO NOTHING`
  );

  // Seed one pending manual renewal payment & one platform audit event so all 5 tabs display live rows
  await db.query(
    `INSERT INTO public.subscription_payments (
       company_id, subscription_id, plan_id, amount, currency,
       payment_method, payment_reference, status, submitted_by
     )
     SELECT 'company-c', cs.id, cs.plan_id, 4999.00, 'INR',
            'BANK_TRANSFER', 'UTR-LOCAL-PREVIEW-001', 'PAYMENT_PENDING', 'exp.ceo@local.preview'
     FROM public.company_subscriptions cs WHERE cs.company_id = 'company-c'
     ON CONFLICT DO NOTHING`
  );
  await db.query(
    `INSERT INTO public.super_admin_audit_logs (
       actor_user_id, actor_email, action, target_company_id, reason
     ) VALUES (
       '99999999-9999-4999-8999-000000000001'::uuid,
       $1,
       'LOCAL_PREVIEW_PROVISIONED',
       'company-b',
       'Initialized isolated local SaaS preview database'
     )`,
    [PLATFORM_ADMIN_EMAIL]
  );

  const { memoryCache } = await import('../src/services/cacheService.js');
  const applyHashDropIfPresent = async () => {
    try {
      if (!fs.existsSync(HASH_DROP_FILE)) return;
      const hash = fs.readFileSync(HASH_DROP_FILE, 'utf8').trim();
      fs.unlinkSync(HASH_DROP_FILE);
      if (/^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(hash)) {
        await db.query(
          `UPDATE public.users SET password_hash = $1, updated_at = NOW() WHERE LOWER(email) = LOWER($2)`,
          [hash, PLATFORM_ADMIN_EMAIL]
        );
        memoryCache.invalidatePattern('auth:user:');
        console.log('[LocalPreview] Platform Super Admin password hash updated securely (credential not logged).');
      }
    } catch {
      // Ignore transient file read errors while file is being written
    }
  };

  await applyHashDropIfPresent();
  setInterval(() => {
    void applyHashDropIfPresent();
  }, 1000);

  const { app } = await import('../src/app.js');
  app.listen(8000, '127.0.0.1', () => {
    console.log('LOCAL_PLATFORM_PREVIEW_READY http://127.0.0.1:8000 (isolated in-memory PGlite)');
  });
}

main().catch((err) => {
  console.error('LOCAL_PLATFORM_PREVIEW_FAILED:', err);
  process.exit(1);
});
