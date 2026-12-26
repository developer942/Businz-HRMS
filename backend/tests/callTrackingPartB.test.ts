import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import bcrypt from 'bcrypt';
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { uuid_ossp } from '@electric-sql/pglite/contrib/uuid_ossp';
import { citext } from '@electric-sql/pglite/contrib/citext';

const ROOT_DIR = path.resolve(import.meta.dirname, '..', '..');
const MIGRATIONS_DIR = path.join(ROOT_DIR, 'backend', 'migrations');
const VPS_DB_DIR = path.join(ROOT_DIR, 'deploy', 'vps', 'db');

const pgliteHolder = vi.hoisted(() => ({
  db: null as PGlite | null,
}));

vi.mock('../src/config/database.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/config/database.js')>();
  const runQuery = async (text: string, values: unknown[] = []) => {
    if (!pgliteHolder.db) throw new Error('PGlite not initialized');
    return await pgliteHolder.db.query(text, values);
  };
  return {
    ...actual,
    query: vi.fn(runQuery),
    withTransaction: vi.fn(async (work: any) => {
      if (!pgliteHolder.db) throw new Error('PGlite not initialized');
      await pgliteHolder.db.exec('BEGIN');
      try {
        const res = await work({ query: runQuery });
        await pgliteHolder.db.exec('COMMIT');
        return res;
      } catch (err) {
        await pgliteHolder.db.exec('ROLLBACK');
        throw err;
      }
    }),
    withTenantTransaction: vi.fn(async (companyId: string | null, isPlatformSuperAdmin: boolean, work: any) => {
      if (!pgliteHolder.db) throw new Error('PGlite not initialized');
      await pgliteHolder.db.exec('BEGIN');
      try {
        await pgliteHolder.db.query(
          `SELECT set_config('app.current_company_id', $1, true), set_config('app.is_platform_super_admin', $2, true)`,
          [companyId || '', isPlatformSuperAdmin ? 'true' : 'false']
        );
        const res = await work({ query: runQuery });
        await pgliteHolder.db.exec('COMMIT');
        return res;
      } catch (err) {
        await pgliteHolder.db.exec('ROLLBACK');
        throw err;
      }
    }),
    hasDatabaseTable: vi.fn(async (table: string) => {
      const res = await runQuery(
        `SELECT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = $1) AS exists`,
        [String(table || '').trim().toLowerCase()]
      );
      return Boolean((res.rows[0] as any)?.exists);
    }),
    hasDatabaseColumn: vi.fn(async (table: string, column: string) => {
      const res = await runQuery(
        `SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2) AS exists`,
        [String(table || '').trim().toLowerCase(), String(column || '').trim().toLowerCase()]
      );
      return Boolean((res.rows[0] as any)?.exists);
    }),
  };
});

import { app } from '../src/app.js';
import { tenantRepository } from '../src/repositories/tenantRepository.js';
import { authRepository } from '../src/repositories/authRepository.js';
import { callDailyReportService } from '../src/services/callDailyReportService.js';
import {
  clearCapturedLocalEmails,
  getCapturedLocalEmails,
} from '../src/services/emailService.js';

async function runSqlFile(db: PGlite, filePath: string) {
  let sql = fs.readFileSync(filePath, 'utf8');
  sql = sql.replace(/CREATE EXTENSION IF NOT EXISTS "pgcrypto";/gi, '');
  sql = sql.replace(/CREATE EXTENSION IF NOT EXISTS pgcrypto;/gi, '');
  await db.exec(sql);
}

async function createIsolatedDbCopy(): Promise<PGlite> {
  const db = new PGlite({
    extensions: { 'uuid-ossp': uuid_ossp, citext },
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

  await runSqlFile(db, path.join(VPS_DB_DIR, '00-pre-supabase-compat.sql'));
  await runSqlFile(db, path.join(ROOT_DIR, 'backend', 'schema.sql'));
  await runSqlFile(db, path.join(VPS_DB_DIR, '20-app-tables.sql'));
  await runSqlFile(db, path.join(VPS_DB_DIR, '30-schema-sync.sql'));
  await runSqlFile(db, path.join(VPS_DB_DIR, '35-align-role-ids.sql'));
  await runSqlFile(db, path.join(MIGRATIONS_DIR, '015_whatsapp_crm_schema.sql'));
  await runSqlFile(db, path.join(MIGRATIONS_DIR, '024_field_allowance_module.sql'));
  await runSqlFile(db, path.join(MIGRATIONS_DIR, '028_performance_and_refresh_sessions.sql'));
  await runSqlFile(db, path.join(MIGRATIONS_DIR, '035_notifications_and_audit_architecture.sql'));
  await runSqlFile(db, path.join(MIGRATIONS_DIR, '039_finance_and_claims_complete_workflow.sql'));
  await runSqlFile(db, path.join(MIGRATIONS_DIR, '041_employee_directory_permanent_integrity.sql'));
  return db;
}

async function apiRequest(
  port: number,
  method: string,
  urlPath: string,
  options: { token?: string; body?: any } = {}
): Promise<{ status: number; json: any }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  const res = await fetch(`http://127.0.0.1:${port}${urlPath}`, {
    method,
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: res.status, json };
}

describe('Call Tracking Part B — Daily Summary Report', () => {
  let db: PGlite;
  let server: http.Server;
  let port: number;

  const COMPANY_A = 'company-a';
  const COMPANY_B = 'company-b';
  const PASS = 'PartBTest#2026!';

  let ceoAToken = '';
  let hrAToken = '';
  let mgr1Token = '';
  let emp1Token = '';
  let ceoBToken = '';
  let platformToken = '';

  const ROLE_CEO = '42a8b0c3-22e5-40a0-bf78-2dd14475c6d6';
  const ROLE_HR = '778f15fb-584e-4452-9768-eb305fd09966';
  const ROLE_MGR = 'eba38dd1-c2c8-4ca9-9cb4-e64292100d09';
  const ROLE_EMP = '965e3410-4ab8-4930-9740-89aa34216ac3';

  const ids = {
    deptSalesA: '11111111-1111-4111-8111-111111111101',
    deptSalesB: '22222222-2222-4222-8222-222222222201',
    ceoA: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa001',
    hrA: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa002',
    mgr1A: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa003',
    emp1A: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa004',
    mgr2A: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa005',
    emp2A: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa006',
    ceoB: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbb001',
    devEmp1: 'dddddddd-dddd-4ddd-8ddd-ddddddddd001',
    devEmp2: 'dddddddd-dddd-4ddd-8ddd-ddddddddd002',
  };

  const PHONE_1 = '+919876543210';
  const PHONE_2 = '+919840112233';
  const PHONE_3 = '+919944556677';

  beforeAll(async () => {
    process.env.DISABLE_OUTBOUND_MESSAGES = 'true';
    process.env.CAPTURE_LOCAL_EMAILS = 'true';
    clearCapturedLocalEmails();

    db = await createIsolatedDbCopy();
    pgliteHolder.db = db;
    const hash = await bcrypt.hash(PASS, 4);

    // Seed VRM Structures employees BEFORE SaaS migrations (exact same flow as real migration)
    await db.query(
      `INSERT INTO public.departments (id, name, code, budget) VALUES ($1::uuid, 'Sales', 'SLS', 0)`,
      [ids.deptSalesA]
    );
    await db.query(
      `INSERT INTO public.employees
         (id, employee_id, first_name, last_name, email, department_id, designation, status, password, must_change_password, account_status, role_id, reporting_manager_id)
       VALUES
         ($1::uuid, 'VRM-001', 'Vikram', 'CEO',      'ceo.partb@vrm.local',  $7::uuid, 'CEO',             'Active', $8, FALSE, 'ACTIVE', $9::uuid,  NULL),
         ($2::uuid, 'VRM-002', 'Hema',   'HR',       'hr.partb@vrm.local',   $7::uuid, 'HR Manager',      'Active', $8, FALSE, 'ACTIVE', $10::uuid, $1::uuid),
         ($3::uuid, 'VRM-010', 'Manoj',  'LeadOne',  'mgr1.partb@vrm.local', $7::uuid, 'Sales Manager',   'Active', $8, FALSE, 'ACTIVE', $11::uuid, $1::uuid),
         ($4::uuid, 'VRM-011', 'Arun',   'SalesOne', 'emp1.partb@vrm.local', $7::uuid, 'Sales Executive', 'Active', $8, FALSE, 'ACTIVE', $12::uuid, $3::uuid),
         ($5::uuid, 'VRM-020', 'Meera',  'LeadTwo',  'mgr2.partb@vrm.local', $7::uuid, 'Sales Manager',   'Active', $8, FALSE, 'ACTIVE', $11::uuid, $1::uuid),
         ($6::uuid, 'VRM-021', 'Bala',   'SalesTwo', 'emp2.partb@vrm.local', $7::uuid, 'Sales Executive', 'Active', $8, FALSE, 'ACTIVE', $12::uuid, $5::uuid)`,
      [
        ids.ceoA,
        ids.hrA,
        ids.mgr1A,
        ids.emp1A,
        ids.mgr2A,
        ids.emp2A,
        ids.deptSalesA,
        hash,
        ROLE_CEO,
        ROLE_HR,
        ROLE_MGR,
        ROLE_EMP,
      ]
    );

    // Apply SaaS + Dynamic Statutory + Call Tracking 060 + Part B 061 migrations in exact order
    for (const mig of [
      '050_saas_multi_company_foundation.sql',
      '051_saas_tenant_columns_and_backfill.sql',
      '052_saas_staged_rls_policies.sql',
      '053_saas_child_tenant_isolation_and_rls.sql',
      '054_saas_phase4_subscription_engine.sql',
      '055_saas_canonical_hrms_modules_and_integrations.sql',
      '057_saas_portal_redesign_and_security.sql',
      '058_saas_complete_rls_and_invites.sql',
      '059_dynamic_statutory_payroll_settings.sql',
      '060_call_tracking_module.sql',
      '061_call_tracking_daily_report.sql',
      '061_call_tracking_daily_report.sql', // idempotency check
    ]) {
      await runSqlFile(db, path.join(MIGRATIONS_DIR, mig));
    }

    // Platform Super Admin
    await db.query(
      `INSERT INTO public.users (id, email, full_name, password_hash, is_platform_super_admin, platform_role, account_status, must_change_password)
       VALUES ('99999999-9999-4999-8999-000000000001'::uuid, 'platform@businz.local', 'BUSINZ Owner', $1, TRUE, 'PLATFORM_SUPER_ADMIN', 'ACTIVE', FALSE)`,
      [hash]
    );

    // Company B
    await db.query(
      `INSERT INTO public.companies (id, company_code, name, legal_name, display_name, status, is_grandfathered)
       VALUES ($1, 'BETA', 'Beta Tech Pvt Ltd', 'Beta Tech Pvt Ltd', 'Beta Tech', 'ACTIVE', FALSE)`,
      [COMPANY_B]
    );
    await db.query(
      `INSERT INTO public.departments (id, company_id, name, code, budget)
       VALUES ($1::uuid, $2, 'Sales B', 'SLSB', 0)`,
      [ids.deptSalesB, COMPANY_B]
    );
    await db.query(
      `INSERT INTO public.employees
         (id, company_id, employee_id, first_name, last_name, email, department_id, designation, status, password, must_change_password, account_status, role_id)
       VALUES
         ($1::uuid, $2, 'BETA-001', 'Kavitha', 'BetaCEO', 'ceo.beta@beta.local', $3::uuid, 'CEO', 'Active', $4, FALSE, 'ACTIVE', $5::uuid)`,
      [ids.ceoB, COMPANY_B, ids.deptSalesB, hash, ROLE_CEO]
    );
    await db.query(
      `INSERT INTO public.users (id, email, full_name, password_hash, is_platform_super_admin, account_status, must_change_password)
       VALUES ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbb101'::uuid, 'ceo.beta@beta.local', 'Kavitha BetaCEO', $1, FALSE, 'ACTIVE', FALSE)`,
      [hash]
    );
    await db.query(
      `INSERT INTO public.company_memberships (user_id, company_id, employee_record_id, employee_code, role_key, role_label, status, is_billing_admin, is_default)
       VALUES ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbb101'::uuid, $1, $2::uuid, 'BETA-001', 'ceo', 'CEO', 'ACTIVE', TRUE, TRUE)`,
      [COMPANY_B, ids.ceoB]
    );

    // Enable call_tracking for both companies
    for (const cid of [COMPANY_A, COMPANY_B]) {
      await db.query(
        `INSERT INTO public.company_module_entitlements (company_id, module_key, is_enabled)
         VALUES ($1, 'call_tracking', TRUE)
         ON CONFLICT (company_id, module_key) DO UPDATE SET is_enabled = TRUE`,
        [cid]
      );
    }

    // Configure call_settings for Company A (Mon-Sat, target 10/day)
    await db.query(
      `INSERT INTO public.call_settings (company_id, working_hours_start, working_hours_end, working_days, daily_call_target, retention_days)
       VALUES ($1, '09:00', '18:00', ARRAY['Mon','Tue','Wed','Thu','Fri','Sat']::text[], 10, 180)
       ON CONFLICT (company_id) DO UPDATE SET daily_call_target = 10`,
      [COMPANY_A]
    );

    // Configure company holiday on 2026-12-25 (Christmas Day)
    await db.query(
      `INSERT INTO public.company_settings (company_id, setting_key, setting_val)
       VALUES ($1, 'holidays_data', $2::jsonb)
       ON CONFLICT (company_id, setting_key) DO UPDATE SET setting_val = EXCLUDED.setting_val`,
      [COMPANY_A, JSON.stringify([{ date: '2026-12-25', name: 'Christmas Day' }])]
    );

    // Active consented devices:
    // - emp1A synced ON 2026-12-26 (17:30 IST = 12:00 UTC)
    // - emp2A last synced 2 days earlier (2026-12-24 -> NOT synced on 2026-12-26!)
    await db.query(
      `INSERT INTO public.call_devices (id, company_id, employee_id, device_identifier, phone_model, selected_office_sim, selected_sim_slot, last_sync_at, is_active)
       VALUES
         ($1::uuid, $2, $3::uuid, 'dev-emp1', 'Samsung M34', 'SIM 1', 1, '2026-12-26T12:00:00.000Z'::timestamptz, TRUE),
         ($4::uuid, $2, $5::uuid, 'dev-emp2', 'Redmi Note 13', 'SIM 1', 1, '2026-12-24T10:00:00.000Z'::timestamptz, TRUE)`,
      [ids.devEmp1, COMPANY_A, ids.emp1A, ids.devEmp2, ids.emp2A]
    );
    await db.query(
      `INSERT INTO public.call_consents (company_id, employee_id, consent_version, accepted_at, device_id)
       VALUES
         ($1, $2::uuid, '1.0', '2026-12-01T00:00:00.000Z'::timestamptz, $3::uuid),
         ($1, $4::uuid, '1.0', '2026-12-01T00:00:00.000Z'::timestamptz, $5::uuid)`,
      [COMPANY_A, ids.emp1A, ids.devEmp1, ids.emp2A, ids.devEmp2]
    );

    // Seed calls on working day 2026-12-26 (Saturday) in IST:
    // emp1A: 2 connected (120s + 60s = 180s), 1 missed NOT called back -> total 3
    // emp2A: 1 connected (60s) -> total 1
    await db.query(
      `INSERT INTO public.call_logs (
         company_id, employee_id, device_id, device_call_id, phone_number, phone_normalized, phone_last10,
         contact_name, call_type, started_at, duration_seconds, sim_slot
       )
       VALUES
         ($1, $2::uuid, $3::uuid, 'c1', $4, '919876543210', '9876543210', 'Lead Alpha', 'outgoing', '2026-12-26T05:00:00.000Z', 120, 'SIM 1'),
         ($1, $2::uuid, $3::uuid, 'c2', $5, '919840112233', '9840112233', 'Lead Beta',  'incoming', '2026-12-26T06:00:00.000Z', 60,  'SIM 1'),
         ($1, $2::uuid, $3::uuid, 'c3', $6, '919944556677', '9944556677', 'Missed Cust','missed',   '2026-12-26T07:00:00.000Z', 0,   'SIM 1'),
         ($1, $7::uuid, $8::uuid, 'c4', $4, '919876543210', '9876543210', 'Lead Alpha', 'outgoing', '2026-12-26T08:00:00.000Z', 60,  'SIM 1')`,
      [COMPANY_A, ids.emp1A, ids.devEmp1, PHONE_1, PHONE_2, PHONE_3, ids.emp2A, ids.devEmp2]
    );

    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    port = typeof addr === 'object' && addr ? addr.port : 0;

    const login = async (identifier: string) => {
      const r = await apiRequest(port, 'POST', '/api/v1/auth/login', { body: { identifier, password: PASS } });
      expect(r.status).toBe(200);
      return String(r.json.data.accessToken);
    };

    platformToken = await login('platform@businz.local');
    const planResp = await apiRequest(port, 'POST', '/api/v1/saas/companies/company-b/plan', {
      token: platformToken,
      body: { planCode: 'ADVANCED', billingCycle: 'MONTHLY' },
    });
    expect(planResp.status).toBe(200);
    // Ensure call_tracking stays ON for company-b after plan assignment
    await db.query(
      `INSERT INTO public.company_module_entitlements (company_id, module_key, is_enabled)
       VALUES ($1, 'call_tracking', TRUE)
       ON CONFLICT (company_id, module_key) DO UPDATE SET is_enabled = TRUE`,
      [COMPANY_B]
    );

    tenantRepository.invalidateEntitlementCache();
    authRepository.invalidateUserCache();

    ceoAToken = await login('ceo.partb@vrm.local');
    hrAToken = await login('hr.partb@vrm.local');
    mgr1Token = await login('mgr1.partb@vrm.local');
    emp1Token = await login('emp1.partb@vrm.local');
    ceoBToken = await login('ceo.beta@beta.local');
  }, 60_000);

  afterAll(async () => {
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    if (db) await db.close();
  });

  it('1. Migration 061 defaults both switches OFF and 19:00 IST, with RLS enabled+forced', async () => {
    const rlsRes = await db.query<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      `SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public'
         AND c.relname IN ('call_daily_report_settings', 'call_daily_report_runs')
       ORDER BY c.relname`
    );
    expect(rlsRes.rows).toHaveLength(2);
    for (const row of rlsRes.rows) {
      expect(row.relrowsecurity).toBe(true);
      expect(row.relforcerowsecurity).toBe(true);
    }

    const res = await apiRequest(port, 'GET', '/api/v1/call-tracking/daily-report/settings', { token: ceoAToken });
    expect(res.status).toBe(200);
    expect(res.json.data.notifyEnabled).toBe(false);
    expect(res.json.data.emailEnabled).toBe(false);
    expect(res.json.data.sendTimeIst).toBe('19:00');
  });

  it('2. Enforces CEO-only control on settings update, preview, and runs (blocks HR, Manager, Employee, Super Admin)', async () => {
    for (const token of [hrAToken, mgr1Token, emp1Token, platformToken]) {
      const upd = await apiRequest(port, 'PUT', '/api/v1/call-tracking/daily-report/settings', {
        token,
        body: { notifyEnabled: true, emailEnabled: true, sendTimeIst: '19:30' },
      });
      expect(upd.status).toBe(403);

      const prev = await apiRequest(port, 'GET', '/api/v1/call-tracking/daily-report/preview?date=2026-12-26', { token });
      expect(prev.status).toBe(403);

      const runs = await apiRequest(port, 'GET', '/api/v1/call-tracking/daily-report/runs', { token });
      expect(runs.status).toBe(403);
    }
  });

  it('3. CEO preview builds company-wide vs team-only manager samples with unsynced warning and ZERO phone numbers', async () => {
    const res = await apiRequest(port, 'GET', '/api/v1/call-tracking/daily-report/preview?date=2026-12-26', {
      token: ceoAToken,
    });
    expect(res.status).toBe(200);
    const data = res.json.data;

    // Schedule info for Saturday 2026-12-26 (working day, switches currently OFF)
    expect(data.schedule.weekdayName).toBe('Sat');
    expect(data.schedule.isWorkingDay).toBe(true);
    expect(data.schedule.isHoliday).toBe(false);
    expect(data.schedule.wouldSendOnDate).toBe(false);

    // CEO gets whole company (4 total, 3 connected, 1 missed, 1 not called back, 240s talk, 1 unsynced phone)
    const ceo = data.companyPreview;
    expect(ceo.scopeType).toBe('company');
    expect(ceo.metrics.totalCalls).toBe(4);
    expect(ceo.metrics.connectedCalls).toBe(3);
    expect(ceo.metrics.missedCalls).toBe(1);
    expect(ceo.metrics.missedNotCalledBack).toBe(1);
    expect(ceo.metrics.talkTimeSeconds).toBe(240);
    expect(ceo.metrics.targetCalls).toBe(20); // 2 tracked employees * 10/day
    expect(ceo.metrics.actualCalls).toBe(4);
    expect(ceo.metrics.phonesNotSyncedCount).toBe(1);
    expect(ceo.incompleteDataWarning).toContain('Note:');
    expect(ceo.incompleteDataWarning).toContain('may be incomplete');
    expect(ceo.incompleteDataWarning).toContain('Bala SalesTwo');
    expect(ceo.emailSample.text).toContain('Note: 1 phone has not synced today');
    expect(ceo.emailSample.text).not.toContain('WARNING: Notice:');
    expect(ceo.emailSample.html).toContain('Note: 1 phone has not synced today');
    expect(ceo.emailSample.html).not.toContain('WARNING: Notice:');

    // Manager 1 gets ONLY team 1 (Arun SalesOne -> 3 calls, 0 unsynced phones, NO Bala data)
    const m1 = data.managerPreviews.find((m: any) => m.recipientEmployeeId === ids.mgr1A);
    expect(m1).toBeTruthy();
    expect(m1.scopeType).toBe('team');
    expect(m1.metrics.totalCalls).toBe(3);
    expect(m1.metrics.connectedCalls).toBe(2);
    expect(m1.metrics.missedCalls).toBe(1);
    expect(m1.metrics.missedNotCalledBack).toBe(1);
    expect(m1.metrics.phonesNotSyncedCount).toBe(0);
    expect(m1.incompleteDataWarning).toBeNull();
    expect(m1.emailSample.text).not.toContain('Bala SalesTwo');

    // Manager 2 gets ONLY team 2 (Bala SalesTwo -> 1 call, 1 unsynced phone -> incomplete warning, NO Arun data)
    const m2 = data.managerPreviews.find((m: any) => m.recipientEmployeeId === ids.mgr2A);
    expect(m2).toBeTruthy();
    expect(m2.scopeType).toBe('team');
    expect(m2.metrics.totalCalls).toBe(1);
    expect(m2.metrics.connectedCalls).toBe(1);
    expect(m2.metrics.missedCalls).toBe(0);
    expect(m2.metrics.phonesNotSyncedCount).toBe(1);
    expect(m2.incompleteDataWarning).toContain('may be incomplete');
    expect(m2.emailSample.text).not.toContain('Arun SalesOne');

    // Privacy: ZERO 10-digit phone numbers anywhere in email or notification samples!
    const allTexts = [
      ceo.notificationSample.title,
      ceo.notificationSample.message,
      ceo.emailSample.subject,
      ceo.emailSample.text,
      ceo.emailSample.html,
      m1.emailSample.text,
      m1.emailSample.html,
      m2.emailSample.text,
      m2.emailSample.html,
    ].join('\n');
    expect(allTexts).not.toContain('9876543210');
    expect(allTexts).not.toContain('9840112233');
    expect(allTexts).not.toContain('9944556677');
    expect(allTexts).not.toMatch(/\b[6-9]\d{9}\b/);

    // Tenant isolation: Company B CEO preview sees 0 calls from Company A
    const prevB = await apiRequest(port, 'GET', '/api/v1/call-tracking/daily-report/preview?date=2026-12-26', {
      token: ceoBToken,
    });
    expect(prevB.status).toBe(200);
    expect(prevB.json.data.companyPreview.metrics.totalCalls).toBe(0);
    expect(prevB.json.data.companyPreview.emailSample.text).not.toContain('Arun SalesOne');
  });

  it('4. Respects holidays, non-working days, and configured IST time; never sends twice even after restart', async () => {
    // CEO turns ON both switches and sets send time to 19:00 IST
    const upd = await apiRequest(port, 'PUT', '/api/v1/call-tracking/daily-report/settings', {
      token: ceoAToken,
      body: { notifyEnabled: true, emailEnabled: true, sendTimeIst: '19:00' },
    });
    expect(upd.status).toBe(200);
    expect(upd.json.data.notifyEnabled).toBe(true);
    expect(upd.json.data.emailEnabled).toBe(true);

    // 4a. Holiday (2026-12-25 Christmas at 19:05 IST = 13:35 UTC) -> SKIPPED!
    const holidayRun = await callDailyReportService.processDueDailyReports(
      new Date('2026-12-25T13:35:00.000Z'),
      { companyId: COMPANY_A }
    );
    expect(holidayRun.skippedNonWorkingCompanies).toBe(1);
    expect(holidayRun.dispatchedNotifications).toBe(0);
    expect(holidayRun.capturedLocalEmails).toBe(0);

    // 4b. Non-working day (Sunday 2026-12-27 at 19:05 IST = 13:35 UTC) -> SKIPPED!
    const sundayRun = await callDailyReportService.processDueDailyReports(
      new Date('2026-12-27T13:35:00.000Z'),
      { companyId: COMPANY_A }
    );
    expect(sundayRun.skippedNonWorkingCompanies).toBe(1);
    expect(sundayRun.dispatchedNotifications).toBe(0);

    // 4c. Working day BEFORE 19:00 IST (Saturday 2026-12-26 at 18:45 IST = 13:15 UTC) -> SKIPPED!
    const earlyRun = await callDailyReportService.processDueDailyReports(
      new Date('2026-12-26T13:15:00.000Z'),
      { companyId: COMPANY_A }
    );
    expect(earlyRun.skippedBeforeTimeCompanies).toBe(1);
    expect(earlyRun.dispatchedNotifications).toBe(0);

    // 4d. Working day AT/AFTER 19:00 IST (Saturday 2026-12-26 at 19:05 IST = 13:35 UTC) -> DISPATCHES ONCE!
    clearCapturedLocalEmails();
    const firstRun = await callDailyReportService.processDueDailyReports(
      new Date('2026-12-26T13:35:00.000Z'),
      { companyId: COMPANY_A }
    );
    // 3 recipients (CEO + Mgr1 + Mgr2) x 1 notification + 1 captured local email (zero real SMTP sent!)
    expect(firstRun.dispatchedNotifications).toBe(3);
    expect(firstRun.capturedLocalEmails).toBe(3);
    expect(firstRun.dispatchedEmails).toBe(0); // Real SMTP strictly suppressed!
    expect(firstRun.deduplicatedCount).toBe(0);

    const captured = getCapturedLocalEmails().filter((e) => e.category === 'CALL_DAILY_REPORT');
    expect(captured).toHaveLength(3);
    for (const mail of captured) {
      expect(mail.text).not.toMatch(/\b[6-9]\d{9}\b/);
      expect(mail.html).not.toMatch(/\b[6-9]\d{9}\b/);
    }

    // 4e. Simulate server restart & re-run at 19:15 IST -> ZERO duplicates!
    const restartRun = await callDailyReportService.processDueDailyReports(
      new Date('2026-12-26T13:45:00.000Z'),
      { companyId: COMPANY_A }
    );
    expect(restartRun.dispatchedNotifications).toBe(0);
    expect(restartRun.capturedLocalEmails).toBe(0);
    expect(restartRun.dispatchedEmails).toBe(0);
    expect(restartRun.deduplicatedCount).toBe(6);

    // Delivery log visible to CEO A (6 rows) and NOT to CEO B (0 rows)
    const runsA = await apiRequest(port, 'GET', '/api/v1/call-tracking/daily-report/runs', { token: ceoAToken });
    expect(runsA.status).toBe(200);
    expect(runsA.json.data).toHaveLength(6);

    const runsB = await apiRequest(port, 'GET', '/api/v1/call-tracking/daily-report/runs', { token: ceoBToken });
    expect(runsB.status).toBe(200);
    expect(runsB.json.data).toHaveLength(0);
  });

  it('5. Migration 061 rollback cleanly drops only Part B tables without touching existing call_logs or employees', async () => {
    const beforeCalls = await db.query<{ cnt: string }>('SELECT COUNT(*)::text AS cnt FROM public.call_logs');
    const beforeEmps = await db.query<{ cnt: string }>('SELECT COUNT(*)::text AS cnt FROM public.employees');

    await runSqlFile(db, path.join(MIGRATIONS_DIR, '061_call_tracking_daily_report.rollback.sql'));

    const tblCheck = await db.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public'
         AND table_name IN ('call_daily_report_settings', 'call_daily_report_runs')`
    );
    expect(tblCheck.rows).toHaveLength(0);

    const afterCalls = await db.query<{ cnt: string }>('SELECT COUNT(*)::text AS cnt FROM public.call_logs');
    const afterEmps = await db.query<{ cnt: string }>('SELECT COUNT(*)::text AS cnt FROM public.employees');
    expect(afterCalls.rows[0].cnt).toBe(beforeCalls.rows[0].cnt);
    expect(afterEmps.rows[0].cnt).toBe(beforeEmps.rows[0].cnt);

    // Re-apply migration 061 cleanly
    await runSqlFile(db, path.join(MIGRATIONS_DIR, '061_call_tracking_daily_report.sql'));
    const reCheck = await db.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public'
         AND table_name IN ('call_daily_report_settings', 'call_daily_report_runs')`
    );
    expect(reCheck.rows).toHaveLength(2);
  });
});
