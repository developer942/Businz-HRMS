import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express, { type Express } from 'express';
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
import { withTenantTransaction } from '../src/config/database.js';
import { authenticateToken } from '../src/middleware/authMiddleware.js';
import {
  requireActiveSubscription,
  requireModuleEntitlement,
  requirePlatformSuperAdmin,
  requireTenantContext,
} from '../src/middleware/tenantContext.js';
import { tenantRepository } from '../src/repositories/tenantRepository.js';
import { authRepository } from '../src/repositories/authRepository.js';

async function callExpressApp(
  expressApp: Express,
  method: string,
  urlPath: string,
  options?: { body?: unknown; headers?: Record<string, string> }
): Promise<{ status: number; body: any }> {
  const server = http.createServer(expressApp);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as { port: number };
  try {
    const headers: Record<string, string> = { ...(options?.headers || {}) };
    if (options?.body !== undefined && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }
    const res = await fetch(`http://127.0.0.1:${address.port}${urlPath}`, {
      method,
      headers,
      body: options?.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
    const text = await res.text();
    let parsed: any = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      // ignore non-json response
    }
    return { status: res.status, body: parsed };
  } finally {
    await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
  }
}

async function runSqlFile(db: PGlite, filePath: string) {
  let sql = fs.readFileSync(filePath, 'utf8');
  sql = sql.replace(/CREATE EXTENSION IF NOT EXISTS "pgcrypto";/gi, '');
  sql = sql.replace(/CREATE EXTENSION IF NOT EXISTS pgcrypto;/gi, '');
  await db.exec(sql);
}

describe('Phase 2 — Unified Identity, Multi-Company Memberships, Platform Admin & Tenant Middleware (Isolated Postgres)', () => {
  let db: PGlite;
  const vrmPassword = 'VrmPassword@2026!';
  const sharedPassword = 'SharedUser@2026!';
  const platformAdminPassword = 'PlatformMaster@2026!';

  const testRouterApp = express();
  testRouterApp.use(express.json());
  testRouterApp.get('/probe/platform-admin', authenticateToken, requirePlatformSuperAdmin, (req, res) => {
    res.json({ ok: true, platformRole: req.user?.platformRole });
  });
  testRouterApp.get('/probe/tenant-core', authenticateToken, requireTenantContext, requireActiveSubscription(), (req, res) => {
    res.json({ ok: true, companyId: req.tenant?.companyId, role: req.user?.role });
  });
  testRouterApp.get('/probe/tenant-renewal', authenticateToken, requireTenantContext, requireActiveSubscription({ allowRenewalRoutes: true }), (req, res) => {
    res.json({ ok: true, companyId: req.tenant?.companyId, access: req.tenant?.subscriptionAccess });
  });
  testRouterApp.get('/probe/module-finance', authenticateToken, requireTenantContext, requireActiveSubscription(), requireModuleEntitlement('finance_claims'), (req, res) => {
    res.json({ ok: true, companyId: req.tenant?.companyId });
  });

  beforeAll(async () => {
    db = new PGlite({
      extensions: {
        'uuid-ossp': uuid_ossp,
        citext,
      },
    });
    await db.waitReady;
    await db.exec(`CREATE EXTENSION IF NOT EXISTS citext;`);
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
    await runSqlFile(db, path.join(MIGRATIONS_DIR, '028_performance_and_refresh_sessions.sql'));
    await runSqlFile(db, path.join(MIGRATIONS_DIR, '041_employee_directory_permanent_integrity.sql'));

    // Seed VRM existing employees BEFORE running 050 & 051
    const vrmHash = await bcrypt.hash(vrmPassword, 10);
    await db.query(
      `INSERT INTO public.departments (id, name, code, budget) VALUES
         ('11111111-1111-4111-8111-000000000001'::uuid, 'Management', 'MGMT', 0),
         ('11111111-1111-4111-8111-000000000002'::uuid, 'Human Resources', 'HR', 0)`
    );
    await db.query(
      `INSERT INTO public.employees (id, company_id, employee_id, first_name, last_name, email, department_id, designation, status, password, must_change_password, account_status, role_id)
       VALUES
         ('22222222-2222-4222-8222-000000000001'::uuid, 'company-a', 'VRM-001', 'Velmurugan', 'M', 'velmurugan@vrmstructures.in', '11111111-1111-4111-8111-000000000001'::uuid, 'CEO', 'Active', $1, FALSE, 'ACTIVE', '42a8b0c3-22e5-40a0-bf78-2dd14475c6d6'::uuid),
         ('22222222-2222-4222-8222-000000000002'::uuid, 'company-a', 'EMP-001', 'Pavithra', 'Ravi', 'pavithra@vrmstructures.in', '11111111-1111-4111-8111-000000000002'::uuid, 'HR Manager', 'Active', $1, FALSE, 'ACTIVE', '778f15fb-584e-4452-9768-eb305fd09966'::uuid)`,
      [vrmHash]
    );

    await runSqlFile(db, path.join(MIGRATIONS_DIR, '050_saas_multi_company_foundation.sql'));
    await runSqlFile(db, path.join(MIGRATIONS_DIR, '051_saas_tenant_columns_and_backfill.sql'));

    // Seed dedicated Platform Super Admin user in public.users (NOT inside company employees)
    const platHash = await bcrypt.hash(platformAdminPassword, 10);
    await db.query(
      `INSERT INTO public.users (id, email, full_name, password_hash, is_platform_super_admin, platform_role, account_status, must_change_password)
       VALUES ('99999999-9999-4999-8999-000000000001'::uuid, 'platform-owner@businz.com', 'BUSINZ Platform Owner', $1, TRUE, 'PLATFORM_SUPER_ADMIN', 'ACTIVE', FALSE)`,
      [platHash]
    );

    // Seed Company B + Company C
    await db.query(
      `INSERT INTO public.companies (id, company_code, name, legal_name, display_name, status, is_grandfathered)
       VALUES
         ('company-b', 'ABC', 'ABC Industries', 'ABC Industries Pvt Ltd', 'ABC Industries', 'ACTIVE', FALSE),
         ('company-c', 'XYZ', 'XYZ Tech', 'XYZ Technologies Pvt Ltd', 'XYZ Tech', 'ACTIVE', FALSE)`
    );

    // Subscribe Company B to STANDARD plan (finance_claims NOT enabled on STANDARD by default)
    await db.query(
      `INSERT INTO public.company_subscriptions (company_id, plan_id, status, is_grandfathered, auto_suspend_exempt, current_period_start, current_period_end, grace_period_days)
       SELECT 'company-b', id, 'ACTIVE', FALSE, FALSE, NOW() - INTERVAL '5 days', NOW() + INTERVAL '25 days', 7
       FROM public.subscription_plans WHERE code = 'STANDARD'`
    );
    await db.query(
      `INSERT INTO public.company_module_entitlements (company_id, module_key, is_enabled, source)
       SELECT 'company-b', pmm.module_key, pmm.is_enabled, 'PLAN'
       FROM public.plan_module_mappings pmm
       JOIN public.subscription_plans sp ON sp.id = pmm.plan_id
       WHERE sp.code = 'STANDARD'`
    );

    // Multi-company user belonging to BOTH Company A (Employee) and Company B (HR Manager) with ONE identity & ONE password
    const sharedHash = await bcrypt.hash(sharedPassword, 10);
    await db.query(
      `INSERT INTO public.departments (id, company_id, name, code, budget) VALUES
         ('bbbbbbbb-bbbb-4bbb-8bbb-000000000001'::uuid, 'company-b', 'Human Resources', 'HR', 0)`
    );
    await db.query(
      `INSERT INTO public.employees (id, company_id, employee_id, first_name, last_name, email, department_id, designation, status, password, must_change_password, account_status, role_id)
       VALUES
         ('aaaaaaaa-aaaa-4aaa-8aaa-000000000010'::uuid, 'company-a', 'VRM-099', 'Multi', 'Tenant', 'multi@businz.com', '11111111-1111-4111-8111-000000000002'::uuid, 'Staff', 'Active', $1, FALSE, 'ACTIVE', '965e3410-4ab8-4930-9740-89aa34216ac3'::uuid),
         ('bbbbbbbb-bbbb-4bbb-8bbb-000000000010'::uuid, 'company-b', 'ABC-001', 'Multi', 'Tenant', 'multi@businz.com', 'bbbbbbbb-bbbb-4bbb-8bbb-000000000001'::uuid, 'HR Lead', 'Active', $1, FALSE, 'ACTIVE', '778f15fb-584e-4452-9768-eb305fd09966'::uuid)`,
      [sharedHash]
    );
    await db.query(
      `INSERT INTO public.users (id, email, full_name, password_hash, is_platform_super_admin, account_status, must_change_password)
       VALUES ('88888888-8888-4888-8888-000000000001'::uuid, 'multi@businz.com', 'Multi Tenant', $1, FALSE, 'ACTIVE', FALSE)`,
      [sharedHash]
    );
    await db.query(
      `INSERT INTO public.company_memberships (user_id, company_id, employee_record_id, employee_code, role_key, role_label, status, is_billing_admin, is_default)
       VALUES
         ('88888888-8888-4888-8888-000000000001'::uuid, 'company-a', 'aaaaaaaa-aaaa-4aaa-8aaa-000000000010'::uuid, 'VRM-099', 'employee', 'Employee', 'ACTIVE', FALSE, TRUE),
         ('88888888-8888-4888-8888-000000000001'::uuid, 'company-b', 'bbbbbbbb-bbbb-4bbb-8bbb-000000000010'::uuid, 'ABC-001', 'hr_admin', 'HR Manager', 'ACTIVE', TRUE, FALSE)`
    );

    pgliteHolder.db = db;
  }, 60_000);

  afterAll(async () => {
    pgliteHolder.db = null;
    await db?.close();
  });

  beforeEach(() => {
    tenantRepository.invalidateEntitlementCache();
    authRepository.invalidateUserCache();
  });

  it('logs VRM single-company users directly into grandfathered company-a and strictly isolates them from platform_super_admin', async () => {
    const ceoLogin = await callExpressApp(app, 'POST', '/api/v1/auth/login', {
      body: { identifier: 'velmurugan@vrmstructures.in', password: vrmPassword },
    });
    expect(ceoLogin.status).toBe(200);
    expect(ceoLogin.body.data.requiresCompanySelection).toBeUndefined();
    expect(ceoLogin.body.data.user.company_id).toBe('company-a');
    expect(ceoLogin.body.data.user.role).toBe('CEO');
    expect(ceoLogin.body.data.user.isGrandfathered).toBe(true);
    expect(ceoLogin.body.data.user.isPlatformSuperAdmin).toBe(false);
    expect(ceoLogin.body.data.user.platformRole).toBeNull();

    const ceoToken = ceoLogin.body.data.accessToken;

    // Company CEO MUST NEVER access platform_super_admin portal routes
    const platformDenied = await callExpressApp(testRouterApp, 'GET', '/probe/platform-admin', {
      headers: { Authorization: `Bearer ${ceoToken}` },
    });
    expect(platformDenied.status).toBe(403);
    expect(platformDenied.body.error.code).toBe('PLATFORM_SUPER_ADMIN_REQUIRED');

    // Grandfathered VRM company-a accesses core & finance_claims without restriction
    const vrmModule = await callExpressApp(testRouterApp, 'GET', '/probe/module-finance', {
      headers: { Authorization: `Bearer ${ceoToken}` },
    });
    expect(vrmModule.status).toBe(200);
    expect(vrmModule.body.companyId).toBe('company-a');
  });

  it('grants platform_super_admin portal access to dedicated platform identity only', async () => {
    const platLogin = await callExpressApp(app, 'POST', '/api/v1/auth/login', {
      body: { identifier: 'platform-owner@businz.com', password: platformAdminPassword },
    });
    expect(platLogin.status).toBe(200);
    expect(platLogin.body.data.user.isPlatformSuperAdmin).toBe(true);
    expect(platLogin.body.data.user.platformRole).toBe('PLATFORM_SUPER_ADMIN');

    const platProbe = await callExpressApp(testRouterApp, 'GET', '/probe/platform-admin', {
      headers: { Authorization: `Bearer ${platLogin.body.data.accessToken}` },
    });
    expect(platProbe.status).toBe(200);
    expect(platProbe.body.platformRole).toBe('PLATFORM_SUPER_ADMIN');
  });

  it('supports single-identity multi-company login, selection, switching, X-Company-Id anti-spoofing, and isolated revocation', async () => {
    // 1. Login without companyId returns selector + non-access companySelectionToken
    const loginRes = await callExpressApp(app, 'POST', '/api/v1/auth/login', {
      body: { identifier: 'multi@businz.com', password: sharedPassword },
    });
    expect(loginRes.status).toBe(200);
    expect(loginRes.body.data.requiresCompanySelection).toBe(true);
    expect(loginRes.body.data.memberships).toHaveLength(2);
    const selToken = loginRes.body.data.companySelectionToken;

    // companySelectionToken cannot access HRMS APIs directly
    const misusedSel = await callExpressApp(app, 'GET', '/api/v1/auth/me', {
      headers: { Authorization: `Bearer ${selToken}` },
    });
    expect(misusedSel.status).toBe(401);

    // 2. Select Company B -> becomes HR Manager in company-b
    const selectB = await callExpressApp(app, 'POST', '/api/v1/auth/select-company', {
      body: { companySelectionToken: selToken, companyId: 'company-b' },
    });
    expect(selectB.status).toBe(200);
    expect(selectB.body.data.user.company_id).toBe('company-b');
    expect(selectB.body.data.user.role).toBe('HR Manager');
    const tokenB = selectB.body.data.accessToken;
    const refreshB = selectB.body.data.refreshToken;

    // Spoofing X-Company-Id: company-a while authenticated to company-b is rejected
    const spoofRes = await callExpressApp(testRouterApp, 'GET', '/probe/tenant-core', {
      headers: { Authorization: `Bearer ${tokenB}`, 'X-Company-Id': 'company-a' },
    });
    expect(spoofRes.status).toBe(403);
    expect(spoofRes.body.error.code).toBe('TENANT_CONTEXT_MISMATCH');

    // Module entitlement enforcement: Company B is on STANDARD plan (finance_claims disabled)
    const modDenied = await callExpressApp(testRouterApp, 'GET', '/probe/module-finance', {
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    expect(modDenied.status).toBe(403);
    expect(modDenied.body.error.code).toBe('MODULE_NOT_ENABLED');

    // 3. Switch to Company A -> becomes Employee in company-a; cannot switch to unauthorized company-c
    const badSwitch = await callExpressApp(app, 'POST', '/api/v1/auth/switch-company', {
      headers: { Authorization: `Bearer ${tokenB}` },
      body: { companyId: 'company-c' },
    });
    expect(badSwitch.status).toBe(403);

    const switchA = await callExpressApp(app, 'POST', '/api/v1/auth/switch-company', {
      headers: { Authorization: `Bearer ${tokenB}` },
      body: { companyId: 'company-a' },
    });
    expect(switchA.status).toBe(200);
    expect(switchA.body.data.user.company_id).toBe('company-a');
    expect(switchA.body.data.user.role).toBe('Employee');
    const tokenA = switchA.body.data.accessToken;
    const refreshA = switchA.body.data.refreshToken;

    // 4. Revoke membership in company-b -> blocks company-b token & refresh immediately WITHOUT breaking company-a!
    await db.query(
      `UPDATE public.company_memberships SET status = 'REVOKED', revoked_at = NOW()
       WHERE user_id = '88888888-8888-4888-8888-000000000001'::uuid AND company_id = 'company-b'`
    );
    authRepository.invalidateUserCache();

    try {
      const blockedB = await callExpressApp(testRouterApp, 'GET', '/probe/tenant-core', {
        headers: { Authorization: `Bearer ${tokenB}` },
      });
      expect(blockedB.status).toBe(401);

      const blockedRefreshB = await callExpressApp(app, 'POST', '/api/v1/auth/refresh', {
        body: { refreshToken: refreshB },
      });
      expect(blockedRefreshB.status).toBe(401);

      const stillWorksA = await callExpressApp(testRouterApp, 'GET', '/probe/tenant-core', {
        headers: { Authorization: `Bearer ${tokenA}` },
      });
      expect(stillWorksA.status).toBe(200);
      expect(stillWorksA.body.companyId).toBe('company-a');

      const stillRefreshesA = await callExpressApp(app, 'POST', '/api/v1/auth/refresh', {
        body: { refreshToken: refreshA },
      });
      expect(stillRefreshesA.status).toBe(200);
      expect(stillRefreshesA.body.data.user.company_id).toBe('company-a');
    } finally {
      // Always restore membership for subsequent tests
      await db.query(
        `UPDATE public.company_memberships SET status = 'ACTIVE', revoked_at = NULL
         WHERE user_id = '88888888-8888-4888-8888-000000000001'::uuid AND company_id = 'company-b'`
      );
    }
  });

  it('enforces subscription expiry and suspension at backend boundary while keeping VRM exempt and renewal route accessible', async () => {
    const loginB = await callExpressApp(app, 'POST', '/api/v1/auth/login', {
      body: { identifier: 'multi@businz.com', password: sharedPassword, companyId: 'company-b' },
    });
    expect(loginB.status).toBe(200);
    const tokenB = loginB.body.data.accessToken;

    // Suspend Company B past period + past grace period
    await db.query(
      `UPDATE public.company_subscriptions
       SET status = 'ACTIVE', current_period_end = NOW() - INTERVAL '15 days', grace_period_days = 7, grace_end_at = NOW() - INTERVAL '8 days'
       WHERE company_id = 'company-b'`
    );
    tenantRepository.invalidateEntitlementCache('company-b');

    const blockedCore = await callExpressApp(testRouterApp, 'GET', '/probe/tenant-core', {
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    expect(blockedCore.status).toBe(402);
    expect(blockedCore.body.error.code).toBe('SUBSCRIPTION_EXPIRED');

    // Renewal endpoint stays reachable for billing resolution
    const allowedRenewal = await callExpressApp(testRouterApp, 'GET', '/probe/tenant-renewal', {
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    expect(allowedRenewal.status).toBe(200);

    // VRM grandfathered company-a remains 100% active
    const loginVrm = await callExpressApp(app, 'POST', '/api/v1/auth/login', {
      body: { identifier: 'pavithra@vrmstructures.in', password: vrmPassword },
    });
    expect(loginVrm.status).toBe(200);
    const vrmCore = await callExpressApp(testRouterApp, 'GET', '/probe/tenant-core', {
      headers: { Authorization: `Bearer ${loginVrm.body.data.accessToken}` },
    });
    expect(vrmCore.status).toBe(200);
    expect(vrmCore.body.companyId).toBe('company-a');
  });

  it('sets transaction-local PostgreSQL RLS settings inside withTenantTransaction', async () => {
    const captured = await withTenantTransaction('company-b', false, async (client) => {
      const r = await client.query(
        `SELECT public.current_app_company_id() AS cid, public.is_platform_super_admin_tx() AS is_plat`
      );
      return r.rows[0];
    });
    expect(captured).toEqual({ cid: 'company-b', is_plat: false });

    // Outside transaction, LOCAL setting resets cleanly to NULL
    const outside = await db.query(`SELECT public.current_app_company_id() AS cid`);
    expect(outside.rows[0].cid).toBeNull();
  });
});
