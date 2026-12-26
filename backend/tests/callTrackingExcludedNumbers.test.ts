import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import bcrypt from 'bcrypt';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { PGlite } from '@electric-sql/pglite';
import { uuid_ossp } from '@electric-sql/pglite/contrib/uuid_ossp';
import { citext } from '@electric-sql/pglite/contrib/citext';

const ROOT_DIR = path.resolve(import.meta.dirname, '..', '..');
const MIGRATIONS_DIR = path.join(ROOT_DIR, 'backend', 'migrations');
const VPS_DB_DIR = path.join(ROOT_DIR, 'deploy', 'vps', 'db');
const TEST_REC_STORAGE = fs.mkdtempSync(path.join(os.tmpdir(), 'businz-excl-rec-'));
process.env.CALL_RECORDINGS_STORAGE_DIR = TEST_REC_STORAGE;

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
    withTenantTransaction: vi.fn(
      async (companyId: string | null, isPlatformSuperAdmin: boolean, work: any) => {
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
      }
    ),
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

async function apiJson(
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

describe('Call Tracking Job 3 — Excluded Numbers (Company Internal + Employee Personal)', () => {
  let db: PGlite;
  let server: http.Server;
  let port: number;

  const COMPANY_A = 'company-a';
  const PASS = 'ExclTest#2026!';
  const ROLE_CEO = '42a8b0c3-22e5-40a0-bf78-2dd14475c6d6';
  const ROLE_HR = '778f15fb-584e-4452-9768-eb305fd09966';
  const ROLE_MGR = 'eba38dd1-c2c8-4ca9-9cb4-e64292100d09';
  const ROLE_EMP = '965e3410-4ab8-4930-9740-89aa34216ac3';

  const ids = {
    dept: '11111111-1111-4111-8111-555555555101',
    ceo: 'eeeeeeee-bbbb-4bbb-8bbb-bbbbbbbbb001',
    hr: 'eeeeeeee-bbbb-4bbb-8bbb-bbbbbbbbb002',
    mgr: 'eeeeeeee-bbbb-4bbb-8bbb-bbbbbbbbb003',
    emp1: 'eeeeeeee-bbbb-4bbb-8bbb-bbbbbbbbb004',
    emp2: 'eeeeeeee-bbbb-4bbb-8bbb-bbbbbbbbb005',
  };

  let ceoToken = '';
  let hrToken = '';
  let mgrToken = '';
  let emp1Token = '';
  let emp2Token = '';

  beforeAll(async () => {
    db = await createIsolatedDbCopy();
    pgliteHolder.db = db;
    const hash = await bcrypt.hash(PASS, 4);

    await db.query(
      `INSERT INTO public.departments (id, name, code, budget) VALUES ($1::uuid, 'Sales', 'SLS', 0)`,
      [ids.dept]
    );
    await db.query(
      `INSERT INTO public.employees
         (id, employee_id, first_name, last_name, email, department_id, designation, status, password, must_change_password, account_status, role_id, reporting_manager_id)
       VALUES
         ($1::uuid, 'VRM-001', 'Vikram', 'CEO',     'ceo.ex@vrm.local',  $6::uuid, 'CEO',             'Active', $7, FALSE, 'ACTIVE', $8::uuid,  NULL),
         ($2::uuid, 'VRM-002', 'Meera',  'HR',      'hr.ex@vrm.local',   $6::uuid, 'HR Manager',      'Active', $7, FALSE, 'ACTIVE', $9::uuid,  $1::uuid),
         ($3::uuid, 'VRM-010', 'Manoj',  'Manager', 'mgr.ex@vrm.local',  $6::uuid, 'Sales Manager',   'Active', $7, FALSE, 'ACTIVE', $10::uuid, $1::uuid),
         ($4::uuid, 'VRM-011', 'Arun',   'Sales',   'emp1.ex@vrm.local', $6::uuid, 'Sales Executive', 'Active', $7, FALSE, 'ACTIVE', $11::uuid, $3::uuid),
         ($5::uuid, 'VRM-012', 'Priya',  'Sales',   'emp2.ex@vrm.local', $6::uuid, 'Sales Executive', 'Active', $7, FALSE, 'ACTIVE', $11::uuid, $3::uuid)`,
      [
        ids.ceo,
        ids.hr,
        ids.mgr,
        ids.emp1,
        ids.emp2,
        ids.dept,
        hash,
        ROLE_CEO,
        ROLE_HR,
        ROLE_MGR,
        ROLE_EMP,
      ]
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
      '063_call_tracking_recording_sync.sql',
      '064_call_tracking_off_periods.sql',
      '065_call_tracking_excluded_numbers.sql',
    ]) {
      await runSqlFile(db, path.join(MIGRATIONS_DIR, mig));
    }

    await db.query(
      `INSERT INTO public.company_module_entitlements (company_id, module_key, is_enabled)
       VALUES ($1, 'call_tracking', TRUE)
       ON CONFLICT (company_id, module_key) DO UPDATE SET is_enabled = TRUE`,
      [COMPANY_A]
    );
    tenantRepository.invalidateEntitlementCache();
    authRepository.invalidateUserCache();

    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    port = (server.address() as any).port;

    const login = async (identifier: string) => {
      const r = await apiJson(port, 'POST', '/api/v1/auth/login', {
        body: { identifier, password: PASS },
      });
      expect(r.status).toBe(200);
      return String(r.json.data.accessToken);
    };

    ceoToken = await login('ceo.ex@vrm.local');
    hrToken = await login('hr.ex@vrm.local');
    mgrToken = await login('mgr.ex@vrm.local');
    emp1Token = await login('emp1.ex@vrm.local');
    emp2Token = await login('emp2.ex@vrm.local');
  }, 60_000);

  afterAll(async () => {
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    if (db) await db.close();
    fs.rmSync(TEST_REC_STORAGE, { recursive: true, force: true });
  });

  it('enforces CEO/HR company exclusions, strict personal number privacy (counts only for managers), blocks calls and recordings, and rolls back 065 cleanly', async () => {
    // 1. CEO adds a company internal number; HR adds another; Manager & Employee are blocked (403)
    const ceoAdd = await apiJson(port, 'POST', '/api/v1/call-tracking/excluded-numbers', {
      token: ceoToken,
      body: { scope: 'company', phoneNumber: '+91 98400 99901', label: 'CEO Direct' },
    });
    expect(ceoAdd.status).toBe(201);
    expect(ceoAdd.json.data.phoneLast10).toBe('9840099901');

    const hrAdd = await apiJson(port, 'POST', '/api/v1/call-tracking/excluded-numbers', {
      token: hrToken,
      body: { scope: 'company', phoneNumber: '09840099902', label: 'HR Desk' },
    });
    expect(hrAdd.status).toBe(201);
    expect(hrAdd.json.data.phoneLast10).toBe('9840099902');

    const mgrCompanyTry = await apiJson(port, 'POST', '/api/v1/call-tracking/excluded-numbers', {
      token: mgrToken,
      body: { scope: 'company', phoneNumber: '9840099903', label: 'Not Allowed' },
    });
    expect(mgrCompanyTry.status).toBe(403);

    const empCompanyTry = await apiJson(port, 'POST', '/api/v1/call-tracking/excluded-numbers', {
      token: emp1Token,
      body: { scope: 'company', phoneNumber: '9840099903', label: 'Not Allowed' },
    });
    expect(empCompanyTry.status).toBe(403);

    // 2. Employee 1 adds 2 personal excluded numbers; Employee 2 adds 1 personal number
    const emp1Pers1 = await apiJson(port, 'POST', '/api/v1/call-tracking/excluded-numbers', {
      token: emp1Token,
      body: { scope: 'personal', phoneNumber: '+91 90001 11223', label: 'Home Private' },
    });
    expect(emp1Pers1.status).toBe(201);

    const emp1Pers2 = await apiJson(port, 'POST', '/api/v1/call-tracking/excluded-numbers', {
      token: emp1Token,
      body: { scope: 'personal', phoneNumber: '9000111224', label: 'Doctor Private' },
    });
    expect(emp1Pers2.status).toBe(201);

    const emp2Pers = await apiJson(port, 'POST', '/api/v1/call-tracking/excluded-numbers', {
      token: emp2Token,
      body: { scope: 'personal', phoneNumber: '9000222333', label: 'Family' },
    });
    expect(emp2Pers.status).toBe(201);

    // 3. PRIVACY CHECK: Manager, HR, and CEO see ONLY counts of personal numbers, NEVER actual numbers or labels
    for (const tok of [mgrToken, hrToken, ceoToken]) {
      const listRes = await apiJson(port, 'GET', '/api/v1/call-tracking/excluded-numbers', {
        token: tok,
      });
      expect(listRes.status).toBe(200);
      const rawText = JSON.stringify(listRes.json);
      expect(rawText).not.toContain('9000111223');
      expect(rawText).not.toContain('90001 11223');
      expect(rawText).not.toContain('Home Private');
      expect(rawText).not.toContain('9000222333');

      const arunCount = listRes.json.data.teamPersonalCounts.find(
        (r: any) => r.employeeId === ids.emp1
      );
      expect(arunCount?.personalExcludedCount).toBe(2);
      const priyaCount = listRes.json.data.teamPersonalCounts.find(
        (r: any) => r.employeeId === ids.emp2
      );
      expect(priyaCount?.personalExcludedCount).toBe(1);
    }

    // Manager/CEO/Emp2 CANNOT delete Emp1's personal number
    const mgrDelTry = await apiJson(
      port,
      'DELETE',
      `/api/v1/call-tracking/excluded-numbers/${emp1Pers1.json.data.id}`,
      { token: mgrToken }
    );
    expect(mgrDelTry.status).toBe(403);

    // 4. Sync-list returns union of company + own personal last10 ONLY (not emp2's personal number)
    const syncList1 = await apiJson(port, 'GET', '/api/v1/call-tracking/excluded-numbers/sync-list', {
      token: emp1Token,
    });
    expect(syncList1.status).toBe(200);
    expect(syncList1.json.data.excludedLast10).toContain('9840099901');
    expect(syncList1.json.data.excludedLast10).toContain('9840099902');
    expect(syncList1.json.data.excludedLast10).toContain('9000111223');
    expect(syncList1.json.data.excludedLast10).not.toContain('9000222333');

    // 5. Enroll Employee 1 + enable recording sync + test server-side call & recording blocking
    const reg = await apiJson(port, 'POST', '/api/v1/call-tracking/devices/register', {
      token: emp1Token,
      body: {
        deviceIdentifier: 'samsung-excl-test',
        phoneModel: 'Samsung SM-S931B',
        selectedOfficeSim: 'SIM 1',
        selectedSimSlot: 1,
      },
    });
    expect(reg.status).toBe(200);
    await apiJson(port, 'POST', '/api/v1/call-tracking/consent/accept', {
      token: emp1Token,
      body: { consentVersion: '1.0', deviceId: reg.json.data.id },
    });

    // Enable recording sync at company level and accept recording consent for emp1
    const recSet = await apiJson(port, 'PUT', '/api/v1/call-tracking/recordings/settings', {
      token: ceoToken,
      body: { enabled: true, wifiOnlyDefault: true, retentionDays: 30 },
    });
    expect(recSet.status).toBe(200);
    const recCons = await apiJson(port, 'POST', '/api/v1/call-tracking/recordings/consent/accept', {
      token: emp1Token,
      body: { consentVersion: '1.0', deviceIdentifier: 'samsung-excl-test', folderLabel: 'Recordings/Call' },
    });
    expect(recCons.status).toBe(201);

    const nowPlus = new Date(Date.now() + 2_000).toISOString();
    const batch = await apiJson(port, 'POST', '/api/v1/call-tracking/calls/batch', {
      token: emp1Token,
      body: {
        deviceIdentifier: 'samsung-excl-test',
        calls: [
          {
            deviceCallId: 'excl-company-call',
            phoneNumber: '9840099901',
            contactName: 'CEO Direct',
            callType: 'outgoing',
            startedAt: nowPlus,
            durationSeconds: 30,
            simSlot: 'SIM 1',
          },
          {
            deviceCallId: 'excl-personal-call',
            phoneNumber: '+91 90001 11223',
            contactName: 'Home Private',
            callType: 'incoming',
            startedAt: nowPlus,
            durationSeconds: 50,
            simSlot: 'SIM 1',
          },
          {
            deviceCallId: 'normal-client-call',
            phoneNumber: '+91 98400 77766',
            contactName: 'Normal Client',
            callType: 'outgoing',
            startedAt: nowPlus,
            durationSeconds: 95,
            simSlot: 'SIM 1',
          },
          {
            // Emp2's personal number must NOT block Emp1's call
            deviceCallId: 'emp2-personal-not-emp1',
            phoneNumber: '+91 90002 22333',
            contactName: 'Other Contact',
            callType: 'outgoing',
            startedAt: nowPlus,
            durationSeconds: 40,
            simSlot: 'SIM 1',
          },
        ],
      },
    });
    expect(batch.status).toBe(200);
    expect(batch.json.data.inserted).toBe(2);
    expect(batch.json.data.rejectedExcludedNumber).toBe(2);

    // 6. Now exclude 9840077766 AFTER the call was synced -> eligible-calls must omit it & uploadRecording must reject 403!
    const callRow = await db.query<{ id: string }>(
      `SELECT id FROM public.call_logs WHERE device_call_id = 'normal-client-call' LIMIT 1`
    );
    const clientCallId = callRow.rows[0].id;

    await apiJson(port, 'POST', '/api/v1/call-tracking/excluded-numbers', {
      token: emp1Token,
      body: { scope: 'personal', phoneNumber: '9840077766', label: 'Later Excluded' },
    });

    const eligRes = await apiJson(
      port,
      'GET',
      '/api/v1/call-tracking/recordings/eligible-calls?deviceIdentifier=samsung-excl-test',
      { token: emp1Token }
    );
    expect(eligRes.status).toBe(200);
    const eligIds = (eligRes.json.data.calls || []).map((c: any) => c.id);
    expect(eligIds).not.toContain(clientCallId);

    // Try uploading recording for that excluded call -> MUST be rejected with 403 CALL_NUMBER_EXCLUDED
    const fakeM4a = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20, 0x00, 0x00, 0x00, 0x00]).toString('base64');
    const recUpload = await apiJson(port, 'POST', '/api/v1/call-tracking/recordings/upload', {
      token: emp1Token,
      body: {
        callLogId: clientCallId,
        deviceIdentifier: 'samsung-excl-test',
        originalFileName: 'Call Normal Client_261226_121054.m4a',
        mimeType: 'audio/mp4',
        durationSeconds: 95,
        phoneBrand: 'samsung',
        audioBase64: fakeM4a,
      },
    });
    expect(recUpload.status).toBe(403);
    expect(recUpload.json.error?.code).toBe('CALL_NUMBER_EXCLUDED');

    // 7. Employee can delete their own personal excluded number
    const delOwn = await apiJson(
      port,
      'DELETE',
      `/api/v1/call-tracking/excluded-numbers/${emp1Pers2.json.data.id}`,
      { token: emp1Token }
    );
    expect(delOwn.status).toBe(200);
    expect(delOwn.json.data.deleted).toBe(true);

    // 8. Migration 065 rollback removes ONLY call_excluded_numbers and leaves call_logs intact
    const beforeCallCount = (await db.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM public.call_logs`)).rows[0].cnt;
    await runSqlFile(db, path.join(MIGRATIONS_DIR, '065_call_tracking_excluded_numbers.rollback.sql'));
    const tblAfter = await db.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'call_excluded_numbers'`
    );
    expect(tblAfter.rows[0].cnt).toBe('0');
    const afterCallCount = (await db.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM public.call_logs`)).rows[0].cnt;
    expect(afterCallCount).toBe(beforeCallCount);
    await runSqlFile(db, path.join(MIGRATIONS_DIR, '065_call_tracking_excluded_numbers.sql'));
  });
});
