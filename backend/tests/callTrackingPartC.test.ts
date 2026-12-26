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

describe('Call Tracking Part C — Top Caller Ranking', () => {
  let db: PGlite;
  let server: http.Server;
  let port: number;

  const COMPANY_A = 'company-a';
  const COMPANY_B = 'company-b';
  const PASS = 'PartCTest#2026!';

  let ceoAToken = '';
  let hrAToken = '';
  let mgr1Token = '';
  let emp1Token = '';
  let emp2Token = '';
  let ceoBToken = '';
  let platformToken = '';

  const ROLE_CEO = '42a8b0c3-22e5-40a0-bf78-2dd14475c6d6';
  const ROLE_HR = '778f15fb-584e-4452-9768-eb305fd09966';
  const ROLE_MGR = 'eba38dd1-c2c8-4ca9-9cb4-e64292100d09';
  const ROLE_EMP = '965e3410-4ab8-4930-9740-89aa34216ac3';

  const ids = {
    deptSalesA: '11111111-1111-4111-8111-222222222101',
    deptSalesB: '22222222-2222-4222-8222-222222222201',
    ceoA: 'cccccccc-aaaa-4aaa-8aaa-aaaaaaaaa001',
    hrA: 'cccccccc-aaaa-4aaa-8aaa-aaaaaaaaa002',
    mgr1A: 'cccccccc-aaaa-4aaa-8aaa-aaaaaaaaa003',
    emp1A: 'cccccccc-aaaa-4aaa-8aaa-aaaaaaaaa004',
    emp2A: 'cccccccc-aaaa-4aaa-8aaa-aaaaaaaaa006',
    ceoB: 'cccccccc-bbbb-4bbb-8bbb-bbbbbbbbb001',
    devEmp1: 'dddddddd-cccc-4ddd-8ddd-ddddddddd001',
    devEmp2: 'dddddddd-cccc-4ddd-8ddd-ddddddddd002',
  };

  beforeAll(async () => {
    db = await createIsolatedDbCopy();
    pgliteHolder.db = db;
    const hash = await bcrypt.hash(PASS, 4);

    await db.query(
      `INSERT INTO public.departments (id, name, code, budget) VALUES ($1::uuid, 'Sales', 'SLS', 0)`,
      [ids.deptSalesA]
    );
    await db.query(
      `INSERT INTO public.employees
         (id, employee_id, first_name, last_name, email, department_id, designation, status, password, must_change_password, account_status, role_id, reporting_manager_id)
       VALUES
         ($1::uuid, 'VRM-001', 'Vikram', 'CEO',     'ceo.partc@vrm.local',  $6::uuid, 'CEO',             'Active', $7, FALSE, 'ACTIVE', $8::uuid,  NULL),
         ($2::uuid, 'VRM-002', 'Hema',   'HR',      'hr.partc@vrm.local',   $6::uuid, 'HR Manager',      'Active', $7, FALSE, 'ACTIVE', $9::uuid,  $1::uuid),
         ($3::uuid, 'VRM-010', 'Manoj',  'LeadOne', 'mgr1.partc@vrm.local', $6::uuid, 'Sales Manager',   'Active', $7, FALSE, 'ACTIVE', $10::uuid, $1::uuid),
         ($4::uuid, 'VRM-011', 'Arun',   'TopOne',  'emp1.partc@vrm.local', $6::uuid, 'Sales Executive', 'Active', $7, FALSE, 'ACTIVE', $11::uuid, $3::uuid),
         ($5::uuid, 'VRM-021', 'Bala',   'TopTwo',  'emp2.partc@vrm.local', $6::uuid, 'Sales Executive', 'Active', $7, FALSE, 'ACTIVE', $11::uuid, $1::uuid)`,
      [ids.ceoA, ids.hrA, ids.mgr1A, ids.emp1A, ids.emp2A, ids.deptSalesA, hash, ROLE_CEO, ROLE_HR, ROLE_MGR, ROLE_EMP]
    );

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
      '062_call_tracking_top_caller_ranking.sql',
      '062_call_tracking_top_caller_ranking.sql', // idempotency check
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
      `INSERT INTO public.departments (id, company_id, name, code, budget) VALUES ($1::uuid, $2, 'Sales B', 'SLSB', 0)`,
      [ids.deptSalesB, COMPANY_B]
    );
    await db.query(
      `INSERT INTO public.employees
         (id, company_id, employee_id, first_name, last_name, email, department_id, designation, status, password, must_change_password, account_status, role_id)
       VALUES
         ($1::uuid, $2, 'BETA-001', 'Kavitha', 'BetaCEO', 'ceo.beta.c@beta.local', $3::uuid, 'CEO', 'Active', $4, FALSE, 'ACTIVE', $5::uuid)`,
      [ids.ceoB, COMPANY_B, ids.deptSalesB, hash, ROLE_CEO]
    );
    await db.query(
      `INSERT INTO public.users (id, email, full_name, password_hash, is_platform_super_admin, account_status, must_change_password)
       VALUES ('cccccccc-bbbb-4bbb-8bbb-bbbbbbbbb101'::uuid, 'ceo.beta.c@beta.local', 'Kavitha BetaCEO', $1, FALSE, 'ACTIVE', FALSE)`,
      [hash]
    );
    await db.query(
      `INSERT INTO public.company_memberships (user_id, company_id, employee_record_id, employee_code, role_key, role_label, status, is_billing_admin, is_default)
       VALUES ('cccccccc-bbbb-4bbb-8bbb-bbbbbbbbb101'::uuid, $1, $2::uuid, 'BETA-001', 'ceo', 'CEO', 'ACTIVE', TRUE, TRUE)`,
      [COMPANY_B, ids.ceoB]
    );

    // Call settings for Company A (Mon-Sat, daily target = 10)
    await db.query(
      `INSERT INTO public.call_settings (company_id, working_hours_start, working_hours_end, working_days, daily_call_target, retention_days)
       VALUES ($1, '09:00', '18:00', ARRAY['Mon','Tue','Wed','Thu','Fri','Sat']::text[], 10, 180)
       ON CONFLICT (company_id) DO UPDATE SET daily_call_target = 10`,
      [COMPANY_A]
    );

    await db.query(
      `INSERT INTO public.call_devices (id, company_id, employee_id, device_identifier, phone_model, selected_office_sim, selected_sim_slot, last_sync_at, is_active)
       VALUES
         ($1::uuid, $2, $3::uuid, 'dev-c1', 'Samsung M34', 'SIM 1', 1, NOW(), TRUE),
         ($4::uuid, $2, $5::uuid, 'dev-c2', 'Redmi Note 13', 'SIM 1', 1, NOW(), TRUE)`,
      [ids.devEmp1, COMPANY_A, ids.emp1A, ids.devEmp2, ids.emp2A]
    );

    // Seed calls for anti-gaming + Today/Week/Month verification (reference date: Saturday 2026-12-26 IST):
    // Arun (emp1A):
    //   Today (2026-12-26):
    //     - 9s to 9876543210  -> EXCLUDED (short call < 10s)
    //     - 40s to 9876543210 -> COUNTED (1st qualifying call to 9876543210 today)
    //     - 120s to 9876543210 -> EXCLUDED (repeated call to SAME number on SAME day!)
    //     - 50s to 9840112233 -> COUNTED (distinct number today)
    //     - 0s missed         -> ignored (not connected)
    //     => Today qualified: 2 calls, 90s talk, 1 short excluded, 1 repeat excluded
    //   This week earlier (2026-12-25):
    //     - 60s to 9876543210 -> COUNTED in Week/Month (different day!)
    //   This month earlier (2026-12-10):
    //     - 75s to 9876543210 -> COUNTED in Month (different day!)
    // Bala (emp2A):
    //   Today (2026-12-26):
    //     - 300s to 9944556677 -> COUNTED (1 call, 300s talk — beats Arun on Talk Time!)
    await db.query(
      `INSERT INTO public.call_logs (
         company_id, employee_id, device_id, device_call_id, phone_number, phone_normalized, phone_last10,
         contact_name, call_type, started_at, duration_seconds, sim_slot
       )
       VALUES
         ($1, $2::uuid, $3::uuid, 'r1', '+919876543210', '919876543210', '9876543210', 'Cust A', 'outgoing', '2026-12-26T04:00:00.000Z', 9,   'SIM 1'),
         ($1, $2::uuid, $3::uuid, 'r2', '+919876543210', '919876543210', '9876543210', 'Cust A', 'outgoing', '2026-12-26T05:00:00.000Z', 40,  'SIM 1'),
         ($1, $2::uuid, $3::uuid, 'r3', '+919876543210', '919876543210', '9876543210', 'Cust A', 'incoming', '2026-12-26T06:00:00.000Z', 120, 'SIM 1'),
         ($1, $2::uuid, $3::uuid, 'r4', '+919840112233', '919840112233', '9840112233', 'Cust B', 'outgoing', '2026-12-26T07:00:00.000Z', 50,  'SIM 1'),
         ($1, $2::uuid, $3::uuid, 'r5', '+919111222333', '919111222333', '9111222333', 'Cust M', 'missed',   '2026-12-26T07:30:00.000Z', 0,   'SIM 1'),
         ($1, $2::uuid, $3::uuid, 'r6', '+919876543210', '919876543210', '9876543210', 'Cust A', 'outgoing', '2026-12-25T05:00:00.000Z', 60,  'SIM 1'),
         ($1, $2::uuid, $3::uuid, 'r7', '+919876543210', '919876543210', '9876543210', 'Cust A', 'outgoing', '2026-12-10T05:00:00.000Z', 75,  'SIM 1'),
         ($1, $4::uuid, $5::uuid, 'r8', '+919944556677', '919944556677', '9944556677', 'Cust C', 'outgoing', '2026-12-26T08:00:00.000Z', 300, 'SIM 1')`,
      [COMPANY_A, ids.emp1A, ids.devEmp1, ids.emp2A, ids.devEmp2]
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

    for (const cid of [COMPANY_A, COMPANY_B]) {
      await db.query(
        `INSERT INTO public.company_module_entitlements (company_id, module_key, is_enabled)
         VALUES ($1, 'call_tracking', TRUE)
         ON CONFLICT (company_id, module_key) DO UPDATE SET is_enabled = TRUE`,
        [cid]
      );
    }

    tenantRepository.invalidateEntitlementCache();
    authRepository.invalidateUserCache();

    ceoAToken = await login('ceo.partc@vrm.local');
    hrAToken = await login('hr.partc@vrm.local');
    mgr1Token = await login('mgr1.partc@vrm.local');
    emp1Token = await login('emp1.partc@vrm.local');
    emp2Token = await login('emp2.partc@vrm.local');
    ceoBToken = await login('ceo.beta.c@beta.local');
  }, 60_000);

  afterAll(async () => {
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    if (db) await db.close();
  });

  it('1. Migration 062 enforces RLS and starts OFF by default with 10s min duration, repeat exclusion ON, and own_only visibility', async () => {
    const rls = await db.query<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      `SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relname = 'call_ranking_settings'`
    );
    expect(rls.rows).toHaveLength(1);
    expect(rls.rows[0].relrowsecurity).toBe(true);
    expect(rls.rows[0].relforcerowsecurity).toBe(true);

    const cfg = await apiRequest(port, 'GET', '/api/v1/call-tracking/ranking/settings', { token: ceoAToken });
    expect(cfg.status).toBe(200);
    expect(cfg.json.data.enabled).toBe(false);
    expect(cfg.json.data.minDurationSeconds).toBe(10);
    expect(cfg.json.data.excludeRepeatSameDay).toBe(true);
    expect(cfg.json.data.employeeVisibility).toBe('own_only');

    // While OFF, ranking returns enabled:false and empty list
    const offRes = await apiRequest(port, 'GET', '/api/v1/call-tracking/ranking?period=today&referenceDate=2026-12-26', {
      token: ceoAToken,
    });
    expect(offRes.status).toBe(200);
    expect(offRes.json.data.enabled).toBe(false);
    expect(offRes.json.data.rankings).toEqual([]);
  });

  it('2. Blocks non-CEO roles and Platform Super Admin from modifying ranking settings', async () => {
    for (const token of [hrAToken, mgr1Token, emp1Token, platformToken]) {
      const r = await apiRequest(port, 'PUT', '/api/v1/call-tracking/ranking/settings', {
        token,
        body: { enabled: true, minDurationSeconds: 15, excludeRepeatSameDay: true, employeeVisibility: 'full_ranking' },
      });
      expect(r.status).toBe(403);
    }
    const platRead = await apiRequest(port, 'GET', '/api/v1/call-tracking/ranking?period=today', { token: platformToken });
    expect(platRead.status).toBe(403);
  });

  it('3. Filters short calls (<10s) and repeated same-day calls, and ranks accurately across Today/Week/Month and Connected/TalkTime/Target%', async () => {
    // CEO turns ON ranking (keep default 10s, excludeRepeatSameDay=true, own_only)
    const upd = await apiRequest(port, 'PUT', '/api/v1/call-tracking/ranking/settings', {
      token: ceoAToken,
      body: { enabled: true, minDurationSeconds: 10, excludeRepeatSameDay: true, employeeVisibility: 'own_only' },
    });
    expect(upd.status).toBe(200);

    // 3a. Today by connected_calls: Arun #1 (2 calls, 90s), Bala #2 (1 call, 300s)
    const todayConn = await apiRequest(
      port,
      'GET',
      '/api/v1/call-tracking/ranking?period=today&sortBy=connected_calls&referenceDate=2026-12-26',
      { token: ceoAToken }
    );
    expect(todayConn.status).toBe(200);
    const listConn = todayConn.json.data.rankings;
    expect(listConn).toHaveLength(2);
    expect(listConn[0].employeeId).toBe(ids.emp1A);
    expect(listConn[0].rank).toBe(1);
    expect(listConn[0].connectedCalls).toBe(2);
    expect(listConn[0].talkTimeSeconds).toBe(90); // 40 + 50 (9s short & 120s repeat excluded!)
    expect(listConn[0].excludedShortCalls).toBe(1);
    expect(listConn[0].excludedRepeatCalls).toBe(1);
    expect(listConn[0].targetAchievementPct).toBe(20); // 2 / 10

    expect(listConn[1].employeeId).toBe(ids.emp2A);
    expect(listConn[1].rank).toBe(2);
    expect(listConn[1].connectedCalls).toBe(1);
    expect(listConn[1].talkTimeSeconds).toBe(300);
    expect(listConn[1].targetAchievementPct).toBe(10); // 1 / 10

    // 3b. Today by talk_time: Bala #1 (300s), Arun #2 (90s)
    const todayTalk = await apiRequest(
      port,
      'GET',
      '/api/v1/call-tracking/ranking?period=today&sortBy=talk_time&referenceDate=2026-12-26',
      { token: ceoAToken }
    );
    expect(todayTalk.json.data.rankings[0].employeeId).toBe(ids.emp2A);
    expect(todayTalk.json.data.rankings[0].rank).toBe(1);
    expect(todayTalk.json.data.rankings[1].employeeId).toBe(ids.emp1A);
    expect(todayTalk.json.data.rankings[1].rank).toBe(2);

    // 3c. Today by target_pct: Arun #1 (20%), Bala #2 (10%)
    const todayTarget = await apiRequest(
      port,
      'GET',
      '/api/v1/call-tracking/ranking?period=today&sortBy=target_pct&referenceDate=2026-12-26',
      { token: ceoAToken }
    );
    expect(todayTarget.json.data.rankings[0].employeeId).toBe(ids.emp1A);

    // 3d. This Week (2026-12-21..26): Arun's call on 2026-12-25 to same number DOES count on a new day -> 3 calls
    const weekRes = await apiRequest(
      port,
      'GET',
      '/api/v1/call-tracking/ranking?period=week&sortBy=connected_calls&referenceDate=2026-12-26',
      { token: ceoAToken }
    );
    expect(weekRes.json.data.rankings[0].employeeId).toBe(ids.emp1A);
    expect(weekRes.json.data.rankings[0].connectedCalls).toBe(3);
    expect(weekRes.json.data.rankings[0].talkTimeSeconds).toBe(150); // 40 + 50 + 60

    // 3e. This Month (2026-12-01..26): Arun's call on 2026-12-10 also counts -> 4 calls
    const monthRes = await apiRequest(
      port,
      'GET',
      '/api/v1/call-tracking/ranking?period=month&sortBy=connected_calls&referenceDate=2026-12-26',
      { token: ceoAToken }
    );
    expect(monthRes.json.data.rankings[0].employeeId).toBe(ids.emp1A);
    expect(monthRes.json.data.rankings[0].connectedCalls).toBe(4);
    expect(monthRes.json.data.rankings[0].talkTimeSeconds).toBe(225); // 40 + 50 + 60 + 75

    // 3f. Editable minimum duration: raise minDurationSeconds to 45s -> Arun's 40s call is excluded!
    // (Note: r3 is 120s to 9876543210, so now r3 becomes the 1st call >= 45s for 9876543210 today!)
    await apiRequest(port, 'PUT', '/api/v1/call-tracking/ranking/settings', {
      token: ceoAToken,
      body: { enabled: true, minDurationSeconds: 55, excludeRepeatSameDay: true, employeeVisibility: 'own_only' },
    });
    const strictRes = await apiRequest(
      port,
      'GET',
      '/api/v1/call-tracking/ranking?period=today&sortBy=connected_calls&referenceDate=2026-12-26',
      { token: ceoAToken }
    );
    const arunStrict = strictRes.json.data.rankings.find((r: any) => r.employeeId === ids.emp1A);
    // At min 55s: r1(9s), r2(40s), r4(50s) are excluded as short (3 short); only r3(120s) qualifies!
    expect(arunStrict.connectedCalls).toBe(1);
    expect(arunStrict.talkTimeSeconds).toBe(120);
    expect(arunStrict.excludedShortCalls).toBe(3);

    // Restore minDurationSeconds to 10s for visibility tests
    await apiRequest(port, 'PUT', '/api/v1/call-tracking/ranking/settings', {
      token: ceoAToken,
      body: { enabled: true, minDurationSeconds: 10, excludeRepeatSameDay: true, employeeVisibility: 'own_only' },
    });
  });

  it('4. Enforces role scoping (Manager=own team), CEO employee visibility toggle (own_only vs full_ranking), and tenant isolation', async () => {
    // HR sees full company ranking (both Arun & Bala)
    const hrRes = await apiRequest(
      port,
      'GET',
      '/api/v1/call-tracking/ranking?period=today&sortBy=connected_calls&referenceDate=2026-12-26',
      { token: hrAToken }
    );
    expect(hrRes.status).toBe(200);
    expect(hrRes.json.data.visibilityMode).toBe('company_full');
    expect(hrRes.json.data.rankings).toHaveLength(2);

    // Manager 1 sees ONLY own team (Arun) — NEVER Bala!
    const mgrRes = await apiRequest(
      port,
      'GET',
      '/api/v1/call-tracking/ranking?period=today&sortBy=connected_calls&referenceDate=2026-12-26',
      { token: mgr1Token }
    );
    expect(mgrRes.status).toBe(200);
    expect(mgrRes.json.data.visibilityMode).toBe('team_full');
    expect(mgrRes.json.data.rankings).toHaveLength(1);
    expect(mgrRes.json.data.rankings[0].employeeId).toBe(ids.emp1A);

    // Employee 2 (Bala) under 'own_only': server returns ONLY Bala's own rank (#2 of 2) — NEVER exposes Arun!
    const emp2Own = await apiRequest(
      port,
      'GET',
      '/api/v1/call-tracking/ranking?period=today&sortBy=connected_calls&referenceDate=2026-12-26',
      { token: emp2Token }
    );
    expect(emp2Own.status).toBe(200);
    expect(emp2Own.json.data.visibilityMode).toBe('employee_own_only');
    expect(emp2Own.json.data.totalRanked).toBe(2);
    expect(emp2Own.json.data.myRank.rank).toBe(2);
    expect(emp2Own.json.data.rankings).toHaveLength(1);
    expect(emp2Own.json.data.rankings[0].employeeId).toBe(ids.emp2A);
    expect(JSON.stringify(emp2Own.json.data)).not.toContain('Arun');

    // CEO switches employeeVisibility to 'full_ranking' -> Employee 2 now sees full company leaderboard (still ZERO phone numbers!)
    await apiRequest(port, 'PUT', '/api/v1/call-tracking/ranking/settings', {
      token: ceoAToken,
      body: { enabled: true, minDurationSeconds: 10, excludeRepeatSameDay: true, employeeVisibility: 'full_ranking' },
    });
    const emp2Full = await apiRequest(
      port,
      'GET',
      '/api/v1/call-tracking/ranking?period=today&sortBy=connected_calls&referenceDate=2026-12-26',
      { token: emp2Token }
    );
    expect(emp2Full.status).toBe(200);
    expect(emp2Full.json.data.visibilityMode).toBe('employee_full');
    expect(emp2Full.json.data.rankings).toHaveLength(2);
    expect(emp2Full.json.data.myRank.rank).toBe(2);
    expect(JSON.stringify(emp2Full.json.data)).not.toMatch(/\b[6-9]\d{9}\b/);

    // Company B CEO is isolated from Company A (Company B ranking is still OFF by default!)
    const compBRes = await apiRequest(
      port,
      'GET',
      '/api/v1/call-tracking/ranking?period=today&referenceDate=2026-12-26',
      { token: ceoBToken }
    );
    expect(compBRes.status).toBe(200);
    expect(compBRes.json.data.enabled).toBe(false);
    expect(compBRes.json.data.rankings).toEqual([]);
  });

  it('5. Migration 062 rollback cleanly removes only call_ranking_settings without touching existing data', async () => {
    const beforeCalls = await db.query<{ cnt: string }>('SELECT COUNT(*)::text AS cnt FROM public.call_logs');
    await runSqlFile(db, path.join(MIGRATIONS_DIR, '062_call_tracking_top_caller_ranking.rollback.sql'));

    const tbl = await db.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'call_ranking_settings'`
    );
    expect(tbl.rows).toHaveLength(0);

    const afterCalls = await db.query<{ cnt: string }>('SELECT COUNT(*)::text AS cnt FROM public.call_logs');
    expect(afterCalls.rows[0].cnt).toBe(beforeCalls.rows[0].cnt);

    // Re-apply cleanly
    await runSqlFile(db, path.join(MIGRATIONS_DIR, '062_call_tracking_top_caller_ranking.sql'));
    const reTbl = await db.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'call_ranking_settings'`
    );
    expect(reTbl.rows).toHaveLength(1);
  });
});
