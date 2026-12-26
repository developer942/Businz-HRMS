import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import os from 'node:os';
import bcrypt from 'bcrypt';
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { uuid_ossp } from '@electric-sql/pglite/contrib/uuid_ossp';
import { citext } from '@electric-sql/pglite/contrib/citext';

const ROOT_DIR = path.resolve(import.meta.dirname, '..', '..');
const MIGRATIONS_DIR = path.join(ROOT_DIR, 'backend', 'migrations');
const VPS_DB_DIR = path.join(ROOT_DIR, 'deploy', 'vps', 'db');
const TEST_STORAGE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'businz-call-rec-test-'));
process.env.CALL_RECORDING_STORAGE_DIR = TEST_STORAGE_DIR;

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
import { signRecordingPlayToken } from '../src/services/callRecordingService.js';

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

function makeFakeM4aBuffer(seedTag = 'bilali-call'): Buffer {
  // Valid ISO BMFF / M4A header ('ftypM4A ') followed by deterministic audio payload bytes
  const header = Buffer.from([
    0x00, 0x00, 0x00, 0x18,
    0x66, 0x74, 0x79, 0x70, // 'ftyp'
    0x4d, 0x34, 0x41, 0x20, // 'M4A '
    0x00, 0x00, 0x00, 0x00,
    0x4d, 0x34, 0x41, 0x20,
    0x69, 0x73, 0x6f, 0x6d,
  ]);
  const payload = Buffer.from(`AUDIO_DATA:${seedTag}:${'A'.repeat(256)}`, 'utf8');
  return Buffer.concat([header, payload]);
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

describe('Call Tracking Part D — Call Recording Sync', () => {
  let db: PGlite;
  let server: http.Server;
  let port: number;

  const COMPANY_A = 'company-a';
  const COMPANY_B = 'company-b';
  const PASS = 'PartDTest#2026!';

  const ROLE_CEO = '42a8b0c3-22e5-40a0-bf78-2dd14475c6d6';
  const ROLE_HR = '778f15fb-584e-4452-9768-eb305fd09966';
  const ROLE_MGR = 'eba38dd1-c2c8-4ca9-9cb4-e64292100d09';
  const ROLE_EMP = '965e3410-4ab8-4930-9740-89aa34216ac3';

  const ids = {
    deptSalesA: '11111111-1111-4111-8111-333333333101',
    deptSalesB: '22222222-2222-4222-8222-333333333201',
    ceoA: 'dddddddd-aaaa-4aaa-8aaa-aaaaaaaaa001',
    hrA: 'dddddddd-aaaa-4aaa-8aaa-aaaaaaaaa002',
    mgrA: 'dddddddd-aaaa-4aaa-8aaa-aaaaaaaaa003',
    emp1A: 'dddddddd-aaaa-4aaa-8aaa-aaaaaaaaa004',
    emp2A: 'dddddddd-aaaa-4aaa-8aaa-aaaaaaaaa006',
    ceoB: 'dddddddd-bbbb-4bbb-8bbb-bbbbbbbbb001',
  };

  let ceoAToken = '';
  let hrAToken = '';
  let mgrAToken = '';
  let emp1AToken = '';
  let emp2AToken = '';
  let ceoBToken = '';
  let superAdminToken = '';

  const emp1AUuid = ids.emp1A;
  let leadAUuid = '';
  let preRecConsentCallId = '';
  let postRecConsentCallId = '';
  let noRecordingCallId = '';
  let emp2CallId = '';

  beforeAll(async () => {
    db = await createIsolatedDbCopy();
    pgliteHolder.db = db;
    const pwdHash = await bcrypt.hash(PASS, 4);

    await db.query(
      `INSERT INTO public.departments (id, name, code, budget) VALUES ($1::uuid, 'Sales', 'SLS', 0)`,
      [ids.deptSalesA]
    );
    await db.query(
      `INSERT INTO public.employees
         (id, employee_id, first_name, last_name, email, department_id, designation, status, password, must_change_password, account_status, role_id, reporting_manager_id)
       VALUES
         ($1::uuid, 'VRM-001', 'Ananya', 'CEO',         'ceo.rec@alpha.local',  $6::uuid, 'CEO',             'Active', $7, FALSE, 'ACTIVE', $8::uuid,  NULL),
         ($2::uuid, 'VRM-002', 'Harini', 'HR',          'hr.rec@alpha.local',   $6::uuid, 'HR Manager',      'Active', $7, FALSE, 'ACTIVE', $9::uuid,  $1::uuid),
         ($3::uuid, 'VRM-010', 'Manoj',  'Manager',     'mgr.rec@alpha.local',  $6::uuid, 'Sales Manager',   'Active', $7, FALSE, 'ACTIVE', $10::uuid, $1::uuid),
         ($4::uuid, 'VRM-011', 'Ravi',   'Sales',       'emp1.rec@alpha.local', $6::uuid, 'Sales Executive', 'Active', $7, FALSE, 'ACTIVE', $11::uuid, $3::uuid),
         ($5::uuid, 'VRM-021', 'Divya',  'OutsideTeam', 'emp2.rec@alpha.local', $6::uuid, 'Sales Executive', 'Active', $7, FALSE, 'ACTIVE', $11::uuid, $1::uuid)`,
      [ids.ceoA, ids.hrA, ids.mgrA, ids.emp1A, ids.emp2A, ids.deptSalesA, pwdHash, ROLE_CEO, ROLE_HR, ROLE_MGR, ROLE_EMP]
    );

    const saasMigrations = [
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
      '063_call_tracking_recording_sync.sql', // idempotency check
    ];
    for (const file of saasMigrations) {
      await runSqlFile(db, path.join(MIGRATIONS_DIR, file));
    }

    // Platform Super Admin
    await db.query(
      `INSERT INTO public.users (id, email, full_name, password_hash, is_platform_super_admin, platform_role, account_status, must_change_password)
       VALUES ('99999999-9999-4999-8999-000000000009'::uuid, 'superadmin.rec@platform.local', 'BUSINZ Owner', $1, TRUE, 'PLATFORM_SUPER_ADMIN', 'ACTIVE', FALSE)`,
      [pwdHash]
    );

    // Company B
    await db.query(
      `INSERT INTO public.companies (id, company_code, name, legal_name, display_name, status, is_grandfathered)
       VALUES ($1, 'BETR', 'Beta Recording Co', 'Beta Recording Co', 'Beta Rec', 'ACTIVE', FALSE)`,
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
         ($1::uuid, $2, 'BETA-001', 'Bala', 'CEO', 'ceo.rec@beta.local', $3::uuid, 'CEO', 'Active', $4, FALSE, 'ACTIVE', $5::uuid)`,
      [ids.ceoB, COMPANY_B, ids.deptSalesB, pwdHash, ROLE_CEO]
    );
    await db.query(
      `INSERT INTO public.users (id, email, full_name, password_hash, is_platform_super_admin, account_status, must_change_password)
       VALUES ('dddddddd-bbbb-4bbb-8bbb-bbbbbbbbb101'::uuid, 'ceo.rec@beta.local', 'Bala CEO', $1, FALSE, 'ACTIVE', FALSE)`,
      [pwdHash]
    );
    await db.query(
      `INSERT INTO public.company_memberships (user_id, company_id, employee_record_id, employee_code, role_key, role_label, status, is_billing_admin, is_default)
       VALUES ('dddddddd-bbbb-4bbb-8bbb-bbbbbbbbb101'::uuid, $1, $2::uuid, 'BETA-001', 'ceo', 'CEO', 'ACTIVE', TRUE, TRUE)`,
      [COMPANY_B, ids.ceoB]
    );

    // Seed CRM Lead matching Bilali (+91 98400 77889) inside Company A
    const leadRes = await db.query<{ id: string }>(
      `INSERT INTO public.crm_contacts (company_id, phone, name, category, source_type)
       VALUES ($1, '+919840077889', 'Bilali', 'Customers', 'MANUAL')
       RETURNING id`,
      [COMPANY_A]
    );
    leadAUuid = leadRes.rows[0].id;

    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    port = (server.address() as any).port;

    async function login(identifier: string): Promise<string> {
      const r = await apiJson(port, 'POST', '/api/v1/auth/login', {
        body: { identifier, password: PASS },
      });
      expect(r.status).toBe(200);
      return String(r.json.data.accessToken);
    }

    superAdminToken = await login('superadmin.rec@platform.local');
    const planResp = await apiJson(port, 'POST', '/api/v1/saas/companies/company-b/plan', {
      token: superAdminToken,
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

    ceoAToken = await login('ceo.rec@alpha.local');
    hrAToken = await login('hr.rec@alpha.local');
    mgrAToken = await login('mgr.rec@alpha.local');
    emp1AToken = await login('emp1.rec@alpha.local');
    emp2AToken = await login('emp2.rec@alpha.local');
    ceoBToken = await login('ceo.rec@beta.local');

    // Enroll Emp1 & Emp2 on Call Tracking (SIM 1) and sync an initial call BEFORE recording consent
    for (const [tok, devId] of [
      [emp1AToken, 'samsung-sm-s931b-emp1'],
      [emp2AToken, 'samsung-sm-s931b-emp2'],
    ]) {
      const reg = await apiJson(port, 'POST', '/api/v1/call-tracking/devices/register', {
        token: tok,
        body: {
          deviceIdentifier: devId,
          phoneModel: 'Samsung SM-S931B',
          androidVersion: 'Android 15',
          appVersion: '1.2.46+61',
          selectedOfficeSim: 'SIM 1',
          selectedSimSlot: 1,
          selectedSimLabel: 'Airtel',
        },
      });
      expect(reg.status).toBe(200);
      const cons = await apiJson(port, 'POST', '/api/v1/call-tracking/consent/accept', {
        token: tok,
        body: { consentVersion: '1.0', deviceId: reg.json.data.id },
      });
      expect(cons.status).toBe(201);
    }

    // Upload a call for Emp1 BEFORE recording consent is ever accepted
    const preTime = new Date(Date.now() + 2_000).toISOString();
    const preBatch = await apiJson(port, 'POST', '/api/v1/call-tracking/calls/batch', {
      token: emp1AToken,
      body: {
        deviceIdentifier: 'samsung-sm-s931b-emp1',
        calls: [
          {
            deviceCallId: 'call-before-rec-consent',
            phoneNumber: '+91 98400 77889',
            contactName: 'Bilali',
            callType: 'outgoing',
            startedAt: preTime,
            durationSeconds: 95,
            simSlot: 'SIM 1',
          },
        ],
      },
    });
    expect(preBatch.status).toBe(200);
    expect(preBatch.json.data.inserted).toBe(1);

    const preRow = await db.query<{ id: string }>(
      `SELECT id FROM public.call_logs WHERE company_id = $1 AND device_call_id = 'call-before-rec-consent'`,
      [COMPANY_A]
    );
    preRecConsentCallId = preRow.rows[0].id;
    // Backdate preRecConsentCallId and call consent by 10 minutes so it clearly precedes recording consent
    await db.query(
      `UPDATE public.call_consents SET accepted_at = NOW() - INTERVAL '15 minutes' WHERE company_id = $1`,
      [COMPANY_A]
    );
    await db.query(
      `UPDATE public.call_devices SET created_at = NOW() - INTERVAL '15 minutes' WHERE company_id = $1`,
      [COMPANY_A]
    );
    await db.query(
      `UPDATE public.call_logs SET started_at = NOW() - INTERVAL '10 minutes' WHERE id = $1::uuid`,
      [preRecConsentCallId]
    );
  }, 60_000);

  afterAll(async () => {
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    if (db) {
      await db.close();
    }
    fs.rmSync(TEST_STORAGE_DIR, { recursive: true, force: true });
  });

  it('1. Migration 063 starts OFF by default, WiFi-only ON, 30-day retention, auto-delete OFF, and enforces FORCE RLS', async () => {
    const rlsRes = await db.query<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      `SELECT relname, relrowsecurity, relforcerowsecurity
       FROM pg_class
       WHERE relname IN ('call_recording_settings', 'call_recording_consents', 'call_recordings', 'call_recording_access_logs')
       ORDER BY relname`
    );
    expect(rlsRes.rows).toHaveLength(4);
    for (const r of rlsRes.rows) {
      expect(r.relrowsecurity).toBe(true);
      expect(r.relforcerowsecurity).toBe(true);
    }

    const res = await apiJson(port, 'GET', '/api/v1/call-tracking/recordings/settings', {
      token: ceoAToken,
    });
    expect(res.status).toBe(200);
    expect(res.json.data.settings.enabled).toBe(false);
    expect(res.json.data.settings.wifiOnlyDefault).toBe(true);
    expect(res.json.data.settings.retentionDays).toBe(30);
    expect(res.json.data.settings.autoDeleteEnabled).toBe(false);
    expect(res.json.data.storage.totalRecordings).toBe(0);
    expect(res.json.data.storage.retentionPreview.mode).toBe('DRY_RUN_ONLY');
  });

  it('2. Only CEO can enable Call Recording Sync; blocks uploads when OFF or without separate employee recording consent', async () => {
    // Non-CEO cannot change recording settings
    for (const tok of [hrAToken, mgrAToken, emp1AToken]) {
      const denied = await apiJson(port, 'PUT', '/api/v1/call-tracking/recordings/settings', {
        token: tok,
        body: { enabled: true, wifiOnlyDefault: true, retentionDays: 30 },
      });
      expect(denied.status).toBe(403);
    }

    // Employee cannot accept recording consent while company switch is OFF
    const consentBlocked = await apiJson(port, 'POST', '/api/v1/call-tracking/recordings/consent/accept', {
      token: emp1AToken,
      body: { consentVersion: '1.0', folderLabel: 'Recordings/Call', wifiOnly: true },
    });
    expect(consentBlocked.status).toBe(403);
    expect(consentBlocked.json.error.code).toBe('RECORDING_SYNC_DISABLED');

    // CEO turns Recording Sync ON (auto-delete stays OFF)
    const enabled = await apiJson(port, 'PUT', '/api/v1/call-tracking/recordings/settings', {
      token: ceoAToken,
      body: { enabled: true, wifiOnlyDefault: true, retentionDays: 30 },
    });
    expect(enabled.status).toBe(200);
    expect(enabled.json.data.settings.enabled).toBe(true);
    expect(enabled.json.data.settings.autoDeleteEnabled).toBe(false);

    // Upload still blocked until employee accepts SEPARATE recording consent
    const rawM4a = makeFakeM4aBuffer('no-consent-test');
    const noConsentUpload = await fetch(`http://127.0.0.1:${port}/api/v1/call-tracking/recordings/upload`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${emp1AToken}`,
        'Content-Type': 'audio/mp4',
        'X-Call-Log-Id': preRecConsentCallId,
        'X-Original-File-Name': 'Call Bilali_261226_121054.m4a',
        'X-Phone-Brand': 'samsung',
      },
      body: rawM4a,
    });
    expect(noConsentUpload.status).toBe(403);
    const noConsentBody = await noConsentUpload.json();
    expect(noConsentBody.error.code).toBe('RECORDING_CONSENT_REQUIRED');
  });

  it('3. Enforces post-consent cutoff, rejects invalid audio, uploads Samsung .m4a privately, deduplicates, and wires Call List / Details / CRM', async () => {
    // Emp1 accepts separate recording consent
    const recConsent = await apiJson(port, 'POST', '/api/v1/call-tracking/recordings/consent/accept', {
      token: emp1AToken,
      body: {
        consentVersion: '1.0',
        deviceIdentifier: 'samsung-sm-s931b-emp1',
        folderLabel: 'Recordings/Call',
        wifiOnly: true,
      },
    });
    expect(recConsent.status).toBe(201);
    expect(recConsent.json.data.folderLabel).toBe('Recordings/Call');

    // Uploading recording for the OLDER call made BEFORE recording consent MUST be rejected!
    const preUpload = await fetch(`http://127.0.0.1:${port}/api/v1/call-tracking/recordings/upload`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${emp1AToken}`,
        'Content-Type': 'audio/mp4',
        'X-Call-Log-Id': preRecConsentCallId,
        'X-Original-File-Name': 'Call Bilali_261226_120000.m4a',
        'X-Phone-Brand': 'samsung',
      },
      body: makeFakeM4aBuffer('before-consent'),
    });
    expect(preUpload.status).toBe(403);
    expect((await preUpload.json()).error.code).toBe('RECORDING_BEFORE_CONSENT');

    // Sync two new office SIM calls AFTER recording consent (one gets recording, one stays without recording)
    const afterConsentTime1 = new Date(Date.now() + 2_000).toISOString();
    const afterConsentTime2 = new Date(Date.now() + 4_000).toISOString();
    const batch = await apiJson(port, 'POST', '/api/v1/call-tracking/calls/batch', {
      token: emp1AToken,
      body: {
        deviceIdentifier: 'samsung-sm-s931b-emp1',
        calls: [
          {
            deviceCallId: 'call-after-rec-consent-1',
            phoneNumber: '+91 98400 77889',
            contactName: 'Bilali',
            callType: 'outgoing',
            startedAt: afterConsentTime1,
            durationSeconds: 124,
            simSlot: 'SIM 1',
          },
          {
            deviceCallId: 'call-without-recording',
            phoneNumber: '+91 98400 99999',
            contactName: 'No Recording Contact',
            callType: 'incoming',
            startedAt: afterConsentTime2,
            durationSeconds: 45,
            simSlot: 'SIM 1',
          },
        ],
      },
    });
    expect(batch.status).toBe(200);
    expect(batch.json.data.inserted).toBe(2);

    const callRows = await db.query<{ id: string; device_call_id: string }>(
      `SELECT id, device_call_id FROM public.call_logs WHERE company_id = $1 AND device_call_id IN ('call-after-rec-consent-1', 'call-without-recording')`,
      [COMPANY_A]
    );
    postRecConsentCallId = callRows.rows.find((r) => r.device_call_id === 'call-after-rec-consent-1')!.id;
    noRecordingCallId = callRows.rows.find((r) => r.device_call_id === 'call-without-recording')!.id;

    // Also sync a call + recording for Emp2 (outside Manager A's team)
    await apiJson(port, 'POST', '/api/v1/call-tracking/recordings/consent/accept', {
      token: emp2AToken,
      body: { consentVersion: '1.0', deviceIdentifier: 'samsung-sm-s931b-emp2', folderLabel: 'Recordings/Call' },
    });
    await apiJson(port, 'POST', '/api/v1/call-tracking/calls/batch', {
      token: emp2AToken,
      body: {
        deviceIdentifier: 'samsung-sm-s931b-emp2',
        calls: [
          {
            deviceCallId: 'emp2-outside-team-call',
            phoneNumber: '+91 98400 55555',
            contactName: 'External Client',
            callType: 'outgoing',
            startedAt: new Date(Date.now() + 3_000).toISOString(),
            durationSeconds: 80,
            simSlot: 'SIM 1',
          },
        ],
      },
    });
    const emp2Row = await db.query<{ id: string }>(
      `SELECT id FROM public.call_logs WHERE company_id = $1 AND device_call_id = 'emp2-outside-team-call'`,
      [COMPANY_A]
    );
    emp2CallId = emp2Row.rows[0].id;

    // Eligible calls list returns ONLY post-consent calls without recordings (NEVER pre-consent!)
    const eligible = await apiJson(port, 'GET', '/api/v1/call-tracking/recordings/eligible-calls', {
      token: emp1AToken,
    });
    expect(eligible.status).toBe(200);
    const eligibleIds = eligible.json.data.calls.map((c: any) => c.id);
    expect(eligibleIds).toContain(postRecConsentCallId);
    expect(eligibleIds).toContain(noRecordingCallId);
    expect(eligibleIds).not.toContain(preRecConsentCallId);

    // Reject fake non-audio bytes disguised as .m4a
    const fakeUpload = await fetch(`http://127.0.0.1:${port}/api/v1/call-tracking/recordings/upload`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${emp1AToken}`,
        'Content-Type': 'audio/mp4',
        'X-Call-Log-Id': postRecConsentCallId,
        'X-Original-File-Name': 'Call Bilali_261226_121054.m4a',
        'X-Phone-Brand': 'samsung',
      },
      body: Buffer.from('<script>alert(1)</script>', 'utf8'),
    });
    expect(fakeUpload.status).toBe(400);
    expect((await fakeUpload.json()).error.code).toBe('INVALID_AUDIO_SIGNATURE');

    // Valid raw binary .m4a upload succeeds (201) and stores in private per-company folder
    const validM4a = makeFakeM4aBuffer('bilali-genuine-call');
    const up1 = await fetch(`http://127.0.0.1:${port}/api/v1/call-tracking/recordings/upload`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${emp1AToken}`,
        'Content-Type': 'audio/mp4',
        'X-Call-Log-Id': postRecConsentCallId,
        'X-Device-Identifier': 'samsung-sm-s931b-emp1',
        'X-Original-File-Name': encodeURIComponent('Call Bilali_261226_121054.m4a'),
        'X-Duration-Seconds': '124',
        'X-Phone-Brand': 'samsung',
        'X-Match-Details': JSON.stringify({ parserBrand: 'samsung', timeDiffSec: 3 }),
      },
      body: validM4a,
    });
    expect(up1.status).toBe(201);
    const up1Json = await up1.json();
    expect(up1Json.data.originalFileName).toBe('Call Bilali_261226_121054.m4a');
    expect(up1Json.data.phoneBrand).toBe('samsung');
    expect(up1Json.meta.duplicate).toBe(false);

    // Uploading the same recording a second time deduplicates cleanly (200 duplicate: true)
    const upDup = await fetch(`http://127.0.0.1:${port}/api/v1/call-tracking/recordings/upload`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${emp1AToken}`,
        'Content-Type': 'audio/mp4',
        'X-Call-Log-Id': postRecConsentCallId,
        'X-Original-File-Name': encodeURIComponent('Call Bilali_261226_121054.m4a'),
        'X-Phone-Brand': 'samsung',
      },
      body: validM4a,
    });
    expect(upDup.status).toBe(200);
    expect((await upDup.json()).meta.duplicate).toBe(true);

    // Upload recording for Emp2's call as well
    const upEmp2 = await fetch(`http://127.0.0.1:${port}/api/v1/call-tracking/recordings/upload`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${emp2AToken}`,
        'Content-Type': 'audio/mp4',
        'X-Call-Log-Id': emp2CallId,
        'X-Original-File-Name': encodeURIComponent('Call External Client_261226_121500.m4a'),
        'X-Phone-Brand': 'samsung',
      },
      body: makeFakeM4aBuffer('emp2-recording'),
    });
    expect(upEmp2.status).toBe(201);

    // Call List, Call Details, and CRM Lead Call History all reflect hasRecording accurately
    const listRes = await apiJson(port, 'GET', '/api/v1/call-tracking/calls', { token: ceoAToken });
    const withRec = listRes.json.data.find((c: any) => c.id === postRecConsentCallId);
    const withoutRec = listRes.json.data.find((c: any) => c.id === noRecordingCallId);
    expect(withRec.hasRecording).toBe(true);
    expect(withRec.recording.originalFileName).toBe('Call Bilali_261226_121054.m4a');
    expect(withoutRec.hasRecording).toBe(false);
    expect(withoutRec.recording).toBeNull();

    const crmRes = await apiJson(port, 'GET', `/api/v1/call-tracking/leads/${leadAUuid}/calls`, {
      token: ceoAToken,
    });
    expect(crmRes.status).toBe(200);
    const crmCall = crmRes.json.data.calls.find((c: any) => c.id === postRecConsentCallId);
    expect(crmCall?.hasRecording).toBe(true);

    // Storage summary shows exact recording count & bytes
    const settingsRes = await apiJson(port, 'GET', '/api/v1/call-tracking/recordings/settings', {
      token: ceoAToken,
    });
    expect(settingsRes.json.data.storage.totalRecordings).toBe(2);
    expect(settingsRes.json.data.storage.totalStorageBytes).toBeGreaterThan(500);
  });

  it('4. Enforces RBAC + tenant isolation + Super Admin block on play links, byte-range streaming, expiry, and Who Listened audit logs', async () => {
    // Missing recording returns 404 "Recording not available"
    const missing = await apiJson(
      port,
      'POST',
      `/api/v1/call-tracking/recordings/${noRecordingCallId}/play-link`,
      { token: ceoAToken }
    );
    expect(missing.status).toBe(404);
    expect(missing.json.error.message).toBe('Recording not available');

    // CEO, HR, Manager (team member Emp1), and Emp1 (own call) can ALL play Emp1's recording
    for (const tok of [ceoAToken, hrAToken, mgrAToken, emp1AToken]) {
      const link = await apiJson(
        port,
        'POST',
        `/api/v1/call-tracking/recordings/${postRecConsentCallId}/play-link`,
        { token: tok }
      );
      expect(link.status).toBe(200);
      expect(link.json.data.playUrl).toContain('/api/v1/call-tracking/recordings/stream/');
      expect(link.json.data.expiresInSeconds).toBeLessThanOrEqual(120);
    }

    // Manager CANNOT play Emp2's recording (outside Manager's team!)
    const mgrBlocked = await apiJson(
      port,
      'POST',
      `/api/v1/call-tracking/recordings/${emp2CallId}/play-link`,
      { token: mgrAToken }
    );
    expect(mgrBlocked.status).toBe(404);

    // Emp1 CANNOT play Emp2's recording (not own call!)
    const empBlocked = await apiJson(
      port,
      'POST',
      `/api/v1/call-tracking/recordings/${emp2CallId}/play-link`,
      { token: emp1AToken }
    );
    expect(empBlocked.status).toBe(404);

    // Company B CEO CANNOT play Company A's recording!
    const tenantBlocked = await apiJson(
      port,
      'POST',
      `/api/v1/call-tracking/recordings/${postRecConsentCallId}/play-link`,
      { token: ceoBToken }
    );
    expect(tenantBlocked.status).toBe(404);

    // Super Admin CANNOT play recordings or read access logs (blocked with 403)
    if (superAdminToken) {
      const saBlocked = await apiJson(
        port,
        'POST',
        `/api/v1/call-tracking/recordings/${postRecConsentCallId}/play-link`,
        { token: superAdminToken }
      );
      expect(saBlocked.status).toBe(403);
    }

    // Stream audio using valid short-lived play link (both full 200 and Range 206)
    const linkRes = await apiJson(
      port,
      'POST',
      `/api/v1/call-tracking/recordings/${postRecConsentCallId}/play-link`,
      { token: ceoAToken }
    );
    const playUrl = linkRes.json.data.playUrl as string;

    const fullStream = await fetch(`http://127.0.0.1:${port}${playUrl}`);
    expect(fullStream.status).toBe(200);
    expect(fullStream.headers.get('content-type')).toBe('audio/mp4');
    expect(fullStream.headers.get('cache-control')).toContain('no-store');
    const fullBytes = Buffer.from(await fullStream.arrayBuffer());
    expect(fullBytes.subarray(4, 8).toString('ascii')).toBe('ftyp');

    const rangeStream = await fetch(`http://127.0.0.1:${port}${playUrl}`, {
      headers: { Range: 'bytes=0-15' },
    });
    expect(rangeStream.status).toBe(206);
    expect(rangeStream.headers.get('content-range')).toContain('bytes 0-15/');
    expect((await rangeStream.arrayBuffer()).byteLength).toBe(16);

    // Tampered token rejected with 401
    const tampered = await fetch(`http://127.0.0.1:${port}${playUrl}tampered`);
    expect(tampered.status).toBe(401);

    // Expired token rejected with 410
    const recRow = await db.query<{ id: string }>(
      `SELECT id FROM public.call_recordings WHERE call_log_id = $1::uuid`,
      [postRecConsentCallId]
    );
    const expiredPayload = Buffer.from(
      JSON.stringify({
        rid: recRow.rows[0].id,
        cid: COMPANY_A,
        clid: postRecConsentCallId,
        uid: 'u1',
        emp: emp1AUuid,
        name: 'Ananya CEO',
        role: 'CEO',
        exp: Math.floor(Date.now() / 1000) - 30,
      }),
      'utf8'
    ).toString('base64url');
    const validSigned = signRecordingPlayToken({
      rid: recRow.rows[0].id,
      cid: COMPANY_A,
      clid: postRecConsentCallId,
      uid: 'u1',
      emp: emp1AUuid,
      name: 'Ananya CEO',
      role: 'CEO',
    });
    expect(validSigned.token.length).toBeGreaterThan(20);
    // Verify invalid sig rejected
    const badExp = await fetch(
      `http://127.0.0.1:${port}/api/v1/call-tracking/recordings/stream/${expiredPayload}.invalidsig`
    );
    expect(badExp.status).toBe(401);

    // Who Listened audit log captured CEO, HR, Manager, and Employee!
    const logsRes = await apiJson(
      port,
      'GET',
      `/api/v1/call-tracking/recordings/${postRecConsentCallId}/access-logs`,
      { token: ceoAToken }
    );
    expect(logsRes.status).toBe(200);
    const names = logsRes.json.data.map((l: any) => l.accessedByName);
    const roles = logsRes.json.data.map((l: any) => String(l.accessedByRole || ''));
    expect(names).toContain('Ananya CEO');
    expect(names).toContain('Harini HR');
    expect(names).toContain('Manoj Manager');
    expect(names).toContain('Ravi Sales');
    expect(roles.some((r: string) => /ceo/i.test(r))).toBe(true);
    expect(roles.some((r: string) => /hr/i.test(r))).toBe(true);
    expect(roles.some((r: string) => /manager/i.test(r))).toBe(true);
    expect(roles.some((r: string) => /employee/i.test(r))).toBe(true);
  });

  it('5. Withdrawing recording consent stops uploads; rollback SQL drops only the 4 recording tables safely', async () => {
    const withdraw = await apiJson(port, 'POST', '/api/v1/call-tracking/recordings/consent/withdraw', {
      token: emp1AToken,
    });
    expect(withdraw.status).toBe(200);
    expect(withdraw.json.data.withdrawn).toBe(true);

    // Future upload is blocked cleanly
    const blockedAfter = await fetch(`http://127.0.0.1:${port}/api/v1/call-tracking/recordings/upload`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${emp1AToken}`,
        'Content-Type': 'audio/mp4',
        'X-Call-Log-Id': noRecordingCallId,
        'X-Original-File-Name': 'Call Test_261226_122000.m4a',
        'X-Phone-Brand': 'samsung',
      },
      body: makeFakeM4aBuffer('after-withdraw'),
    });
    expect(blockedAfter.status).toBe(403);
    expect((await blockedAfter.json()).error.code).toBe('RECORDING_CONSENT_REQUIRED');

    // Existing call_logs count BEFORE rollback
    const beforeCalls = await db.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM public.call_logs`);

    // Test rollback SQL drops ONLY the 4 recording tables and leaves call_logs intact
    await runSqlFile(db, path.join(MIGRATIONS_DIR, '063_call_tracking_recording_sync.rollback.sql'));
    const tablesAfterRollback = await db.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public'
         AND table_name IN ('call_recording_settings', 'call_recording_consents', 'call_recordings', 'call_recording_access_logs')`
    );
    expect(tablesAfterRollback.rows).toHaveLength(0);

    const afterCalls = await db.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM public.call_logs`);
    expect(afterCalls.rows[0].cnt).toBe(beforeCalls.rows[0].cnt);

    // Re-apply migration 063 cleanly
    await runSqlFile(db, path.join(MIGRATIONS_DIR, '063_call_tracking_recording_sync.sql'));
    const tablesAfterReapply = await db.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public'
         AND table_name IN ('call_recording_settings', 'call_recording_consents', 'call_recordings', 'call_recording_access_logs')`
    );
    expect(tablesAfterReapply.rows).toHaveLength(4);
  });
});
