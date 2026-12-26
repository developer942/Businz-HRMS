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

describe('Call Tracking Job 2 — Tracking OFF Alerts & OFF Periods', () => {
  let db: PGlite;
  let server: http.Server;
  let port: number;

  const COMPANY_A = 'company-a';
  const PASS = 'OffAlert#2026!';
  const ROLE_CEO = '42a8b0c3-22e5-40a0-bf78-2dd14475c6d6';
  const ROLE_MGR = 'eba38dd1-c2c8-4ca9-9cb4-e64292100d09';
  const ROLE_EMP = '965e3410-4ab8-4930-9740-89aa34216ac3';

  const ids = {
    dept: '11111111-1111-4111-8111-444444444101',
    ceo: 'eeeeeeee-aaaa-4aaa-8aaa-aaaaaaaaa001',
    mgr: 'eeeeeeee-aaaa-4aaa-8aaa-aaaaaaaaa003',
    emp: 'eeeeeeee-aaaa-4aaa-8aaa-aaaaaaaaa004',
  };

  let ceoToken = '';
  let mgrToken = '';
  let empToken = '';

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
         ($1::uuid, 'VRM-001', 'Vikram', 'CEO',     'ceo.off@vrm.local', $4::uuid, 'CEO',             'Active', $5, FALSE, 'ACTIVE', $6::uuid, NULL),
         ($2::uuid, 'VRM-010', 'Manoj',  'Manager', 'mgr.off@vrm.local', $4::uuid, 'Sales Manager',   'Active', $5, FALSE, 'ACTIVE', $7::uuid, $1::uuid),
         ($3::uuid, 'VRM-011', 'Arun',   'Sales',   'emp.off@vrm.local', $4::uuid, 'Sales Executive', 'Active', $5, FALSE, 'ACTIVE', $8::uuid, $2::uuid)`,
      [ids.ceo, ids.mgr, ids.emp, ids.dept, hash, ROLE_CEO, ROLE_MGR, ROLE_EMP]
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

    ceoToken = await login('ceo.off@vrm.local');
    mgrToken = await login('mgr.off@vrm.local');
    empToken = await login('emp.off@vrm.local');
  }, 60_000);

  afterAll(async () => {
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    if (db) await db.close();
  });

  it('notifies Manager on Stop and Restart, shows OFF periods in Dashboard & Daily Report, blocks OFF-period calls, and rolls back migration 064 cleanly', async () => {
    // 1. Employee enrolls
    const reg = await apiJson(port, 'POST', '/api/v1/call-tracking/devices/register', {
      token: empToken,
      body: {
        deviceIdentifier: 'samsung-off-test',
        phoneModel: 'Samsung SM-S931B',
        selectedOfficeSim: 'SIM 1',
        selectedSimSlot: 1,
      },
    });
    expect(reg.status).toBe(200);
    const acc1 = await apiJson(port, 'POST', '/api/v1/call-tracking/consent/accept', {
      token: empToken,
      body: { consentVersion: '1.0', deviceId: reg.json.data.id },
    });
    expect(acc1.status).toBe(201);

    // 2. Employee taps Stop Tracking -> notifies Manager + opens OFF period
    const stopRes = await apiJson(port, 'POST', '/api/v1/call-tracking/consent/withdraw', {
      token: empToken,
      body: { reason: 'Stopped for lunch break' },
    });
    expect(stopRes.status).toBe(200);
    expect(stopRes.json.data.withdrawn).toBe(true);

    // Check Manager received in-app "Call Tracking Turned OFF" notification
    const stopNotifs = await db.query<{ title: string; message: string; event_type: string }>(
      `SELECT n.title, n.message, n.event_type
       FROM public.notifications n
       JOIN public.notification_recipients nr ON nr.notification_id = n.id
       WHERE n.company_id = $1 AND nr.employee_id = $2::uuid AND n.event_type = 'CALL_TRACKING_OFF'`,
      [COMPANY_A, ids.mgr]
    );
    expect(stopNotifs.rows).toHaveLength(1);
    expect(stopNotifs.rows[0].title).toContain('Call Tracking Turned OFF');
    expect(stopNotifs.rows[0].message).toContain('Arun Sales');

    // Backdate stopped_at by 1 hour to simulate a clear OFF window
    await db.query(
      `UPDATE public.call_tracking_off_periods SET stopped_at = NOW() - INTERVAL '60 minutes' WHERE employee_id = $1::uuid`,
      [ids.emp]
    );
    await db.query(
      `UPDATE public.call_consents SET accepted_at = NOW() - INTERVAL '120 minutes', withdrawn_at = NOW() - INTERVAL '60 minutes' WHERE employee_id = $1::uuid`,
      [ids.emp]
    );

    // Dashboard shows active OFF period to Manager & CEO
    const sumWhileOff = await apiJson(port, 'GET', '/api/v1/call-tracking/summary', {
      token: mgrToken,
    });
    expect(sumWhileOff.status).toBe(200);
    expect(sumWhileOff.json.data.trackingOffPeriods).toHaveLength(1);
    expect(sumWhileOff.json.data.trackingOffPeriods[0].isCurrentlyOff).toBe(true);

    // 3. Employee restarts Call Tracking -> closes OFF period & notifies Manager
    const acc2 = await apiJson(port, 'POST', '/api/v1/call-tracking/consent/accept', {
      token: empToken,
      body: { consentVersion: '1.0', deviceId: reg.json.data.id },
    });
    expect(acc2.status).toBe(201);

    const restartNotifs = await db.query<{ title: string; message: string }>(
      `SELECT n.title, n.message
       FROM public.notifications n
       JOIN public.notification_recipients nr ON nr.notification_id = n.id
       WHERE n.company_id = $1 AND nr.employee_id = $2::uuid AND n.event_type = 'CALL_TRACKING_RESTARTED'`,
      [COMPANY_A, ids.mgr]
    );
    expect(restartNotifs.rows).toHaveLength(1);
    expect(restartNotifs.rows[0].title).toContain('Call Tracking Restarted');
    expect(restartNotifs.rows[0].message).toContain('was OFF for');

    // 4. Attempting to upload a call made DURING the OFF period (30 min ago) is STRICTLY REJECTED!
    const duringOffIso = new Date(Date.now() - 30 * 60_000).toISOString();
    const afterRestartIso = new Date(Date.now() + 2_000).toISOString();
    const batch = await apiJson(port, 'POST', '/api/v1/call-tracking/calls/batch', {
      token: empToken,
      body: {
        deviceIdentifier: 'samsung-off-test',
        calls: [
          {
            deviceCallId: 'call-during-off-window',
            phoneNumber: '+91 98400 11122',
            contactName: 'Private During Off',
            callType: 'outgoing',
            startedAt: duringOffIso,
            durationSeconds: 45,
            simSlot: 'SIM 1',
          },
          {
            deviceCallId: 'call-after-restart',
            phoneNumber: '+91 98400 33344',
            contactName: 'Client After Restart',
            callType: 'outgoing',
            startedAt: afterRestartIso,
            durationSeconds: 60,
            simSlot: 'SIM 1',
          },
        ],
      },
    });
    expect(batch.status).toBe(200);
    expect(batch.json.data.inserted).toBe(1);
    expect(batch.json.data.rejectedConsentGap).toBe(1);

    // 5. Daily Report preview includes Tracking OFF periods (with zero phone numbers!)
    const dailyPrev = await apiJson(port, 'GET', '/api/v1/call-tracking/daily-report/preview', {
      token: ceoToken,
    });
    expect(dailyPrev.status).toBe(200);
    expect(dailyPrev.json.data.companyPreview.trackingOffPeriods).toHaveLength(1);
    expect(dailyPrev.json.data.companyPreview.emailSample.text).toContain('Tracking OFF Periods');
    expect(dailyPrev.json.data.companyPreview.emailSample.text).not.toContain('98400');

    // 6. Rollback SQL removes ONLY call_tracking_off_periods and leaves call_logs intact
    const beforeCount = (await db.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM public.call_logs`)).rows[0].cnt;
    await runSqlFile(db, path.join(MIGRATIONS_DIR, '064_call_tracking_off_periods.rollback.sql'));
    const existsAfter = await db.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'call_tracking_off_periods'`
    );
    expect(existsAfter.rows[0].cnt).toBe('0');
    const afterCount = (await db.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM public.call_logs`)).rows[0].cnt;
    expect(afterCount).toBe(beforeCount);
    await runSqlFile(db, path.join(MIGRATIONS_DIR, '064_call_tracking_off_periods.sql'));
  });
});
