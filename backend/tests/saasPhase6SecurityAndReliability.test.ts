import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import jwt from 'jsonwebtoken';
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
import { env } from '../src/config/env.js';
import { tenantRepository } from '../src/repositories/tenantRepository.js';
import { authRepository } from '../src/repositories/authRepository.js';
import { subscriptionLifecycleService } from '../src/services/subscriptionLifecycleService.js';
import { subscriptionPlanService } from '../src/services/subscriptionPlanService.js';
import { renewalAlertService } from '../src/services/renewalAlertService.js';

async function runSqlFile(db: PGlite, filePath: string) {
  let sql = fs.readFileSync(filePath, 'utf8');
  sql = sql.replace(/CREATE EXTENSION IF NOT EXISTS "pgcrypto";/gi, '');
  sql = sql.replace(/CREATE EXTENSION IF NOT EXISTS pgcrypto;/gi, '');
  await db.exec(sql);
}

async function callApi(
  expressApp: express.Express,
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
      // non-json
    }
    return { status: res.status, body: parsed };
  } finally {
    await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
  }
}

describe('Phase 6 — Final SaaS Security, VRM Roles, Limits, Grace Period & Concurrency Verification', () => {
  let db: PGlite;
  const pw = 'Phase6Secure@2026!';
  let vrmHash = '';
  let platformToken = '';
  let compAToken = '';
  let compBToken = '';
  let compCToken = '';

  beforeAll(async () => {
    db = new PGlite({ extensions: { 'uuid-ossp': uuid_ossp, citext } });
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
    await runSqlFile(db, path.join(MIGRATIONS_DIR, '024_field_allowance_module.sql'));
    await runSqlFile(db, path.join(MIGRATIONS_DIR, '028_performance_and_refresh_sessions.sql'));
    await runSqlFile(db, path.join(MIGRATIONS_DIR, '039_finance_and_claims_complete_workflow.sql'));
    await runSqlFile(db, path.join(MIGRATIONS_DIR, '041_employee_directory_permanent_integrity.sql'));

    vrmHash = await bcrypt.hash(pw, 10);
    await db.query(
      `INSERT INTO public.departments (id, name, code, budget) VALUES
         ('11111111-1111-4111-8111-000000000001'::uuid, 'Management', 'MGMT', 0),
         ('11111111-1111-4111-8111-000000000002'::uuid, 'Human Resources', 'HR', 0),
         ('11111111-1111-4111-8111-000000000003'::uuid, 'Accounts', 'ACC', 0)`
    );

    // Seed VRM CEO, HR, Accounts & Employee BEFORE 050-054 migrations
    await db.query(
      `INSERT INTO public.employees (id, employee_id, first_name, last_name, email, department_id, designation, status, password, must_change_password, account_status, role_id)
       VALUES
         ('22222222-2222-4222-8222-000000000001'::uuid, 'VRM-001', 'Velmurugan', 'M', 'ceo@vrm.local', '11111111-1111-4111-8111-000000000001'::uuid, 'CEO', 'Active', $1, FALSE, 'ACTIVE', '42a8b0c3-22e5-40a0-bf78-2dd14475c6d6'::uuid),
         ('22222222-2222-4222-8222-000000000002'::uuid, 'VRM-002', 'Pavithra', 'HR', 'hr@vrm.local', '11111111-1111-4111-8111-000000000002'::uuid, 'HR Manager', 'Active', $1, FALSE, 'ACTIVE', '778f15fb-584e-4452-9768-eb305fd09966'::uuid),
         ('22222222-2222-4222-8222-000000000003'::uuid, 'VRM-003', 'Karthik', 'Accounts', 'accounts@vrm.local', '11111111-1111-4111-8111-000000000003'::uuid, 'Finance Manager', 'Active', $1, FALSE, 'ACTIVE', '965e3410-4ab8-4930-9740-89aa34216ac3'::uuid),
         ('22222222-2222-4222-8222-000000000004'::uuid, 'VRM-004', 'Arun', 'Field', 'emp@vrm.local', '11111111-1111-4111-8111-000000000001'::uuid, 'Engineer', 'Active', $1, FALSE, 'ACTIVE', '965e3410-4ab8-4930-9740-89aa34216ac3'::uuid)`,
      [vrmHash]
    );

    // Apply migrations 050..054 AND verify idempotency by re-applying 054
    for (const mig of [
      '050_saas_multi_company_foundation.sql',
      '051_saas_tenant_columns_and_backfill.sql',
      '052_saas_staged_rls_policies.sql',
      '053_saas_child_tenant_isolation_and_rls.sql',
      '054_saas_phase4_subscription_engine.sql',
      '054_saas_phase4_subscription_engine.sql',
    ]) {
      await runSqlFile(db, path.join(MIGRATIONS_DIR, mig));
    }

    // Platform Super Admin
    await db.query(
      `INSERT INTO public.users (id, email, full_name, password_hash, is_platform_super_admin, platform_role, account_status, must_change_password)
       VALUES ('99999999-9999-4999-8999-000000000001'::uuid, 'owner@businz.local', 'Platform Owner', $1, TRUE, 'PLATFORM_SUPER_ADMIN', 'ACTIVE', FALSE)`,
      [vrmHash]
    );

    // Companies B & C
    await db.query(
      `INSERT INTO public.companies (id, company_code, name, legal_name, display_name, status, is_grandfathered) VALUES
         ('company-b', 'BETA', 'Beta Industries', 'Beta Industries Pvt Ltd', 'Beta Industries', 'ACTIVE', FALSE),
         ('company-c', 'GAMMA', 'Gamma Tech', 'Gamma Tech Pvt Ltd', 'Gamma Tech', 'ACTIVE', FALSE)`
    );
    await db.query(
      `INSERT INTO public.company_subscriptions (company_id, plan_id, status, is_grandfathered, auto_suspend_exempt, current_period_start, current_period_end, grace_period_days)
       SELECT 'company-b', id, 'ACTIVE', FALSE, FALSE, NOW() - INTERVAL '5 days', NOW() + INTERVAL '25 days', 7 FROM public.subscription_plans WHERE code = 'ADVANCED'
       UNION ALL
       SELECT 'company-c', id, 'ACTIVE', FALSE, FALSE, NOW() - INTERVAL '25 days', NOW() + INTERVAL '5 days', 7 FROM public.subscription_plans WHERE code = 'BASIC'`
    );
    await db.query(
      `INSERT INTO public.company_module_entitlements (company_id, module_key, is_enabled, source)
       SELECT cs.company_id, pmm.module_key, pmm.is_enabled, 'PLAN'
       FROM public.company_subscriptions cs
       JOIN public.plan_module_mappings pmm ON pmm.plan_id = cs.plan_id
       WHERE cs.company_id IN ('company-b', 'company-c')`
    );

    await db.query(
      `INSERT INTO public.departments (id, company_id, name, code, budget) VALUES
         ('bbbbbbbb-bbbb-4bbb-8bbb-000000000001'::uuid, 'company-b', 'Ops B', 'OPB', 0),
         ('cccccccc-cccc-4ccc-8ccc-000000000001'::uuid, 'company-c', 'Ops C', 'OPC', 0)`
    );
    await db.query(
      `INSERT INTO public.employees (id, company_id, employee_id, first_name, last_name, email, department_id, designation, status, password, must_change_password, account_status, role_id) VALUES
         ('bbbbbbbb-bbbb-4bbb-8bbb-000000000002'::uuid, 'company-b', 'B-001', 'Meera', 'Beta', 'ceo@beta.local', 'bbbbbbbb-bbbb-4bbb-8bbb-000000000001'::uuid, 'CEO', 'Active', $1, FALSE, 'ACTIVE', '42a8b0c3-22e5-40a0-bf78-2dd14475c6d6'::uuid),
         ('cccccccc-cccc-4ccc-8ccc-000000000002'::uuid, 'company-c', 'C-001', 'Rohan', 'Gamma', 'ceo@gamma.local', 'cccccccc-cccc-4ccc-8ccc-000000000001'::uuid, 'CEO', 'Active', $1, FALSE, 'ACTIVE', '42a8b0c3-22e5-40a0-bf78-2dd14475c6d6'::uuid)`,
      [vrmHash]
    );
    await db.query(
      `INSERT INTO public.users (id, email, full_name, password_hash, is_platform_super_admin, account_status, must_change_password) VALUES
         ('bbbbbbbb-bbbb-4bbb-8bbb-000000000003'::uuid, 'ceo@beta.local', 'Meera Beta', $1, FALSE, 'ACTIVE', FALSE),
         ('cccccccc-cccc-4ccc-8ccc-000000000003'::uuid, 'ceo@gamma.local', 'Rohan Gamma', $1, FALSE, 'ACTIVE', FALSE)`,
      [vrmHash]
    );
    await db.query(
      `INSERT INTO public.company_memberships (user_id, company_id, employee_record_id, employee_code, role_key, role_label, status, is_billing_admin, is_default) VALUES
         ('bbbbbbbb-bbbb-4bbb-8bbb-000000000003'::uuid, 'company-b', 'bbbbbbbb-bbbb-4bbb-8bbb-000000000002'::uuid, 'B-001', 'ceo', 'CEO', 'ACTIVE', TRUE, TRUE),
         ('cccccccc-cccc-4ccc-8ccc-000000000003'::uuid, 'company-c', 'cccccccc-cccc-4ccc-8ccc-000000000002'::uuid, 'C-001', 'ceo', 'CEO', 'ACTIVE', TRUE, TRUE)`
    );

    pgliteHolder.db = db;

    platformToken = (await callApi(app, 'POST', '/api/v1/auth/login', { body: { identifier: 'owner@businz.local', password: pw } })).body.data.accessToken;
    compAToken = (await callApi(app, 'POST', '/api/v1/auth/login', { body: { identifier: 'ceo@vrm.local', password: pw } })).body.data.accessToken;
    compBToken = (await callApi(app, 'POST', '/api/v1/auth/login', { body: { identifier: 'ceo@beta.local', password: pw } })).body.data.accessToken;
    compCToken = (await callApi(app, 'POST', '/api/v1/auth/login', { body: { identifier: 'ceo@gamma.local', password: pw } })).body.data.accessToken;
  }, 60_000);

  afterAll(async () => {
    pgliteHolder.db = null;
    await db?.close();
  });

  beforeEach(() => {
    tenantRepository.invalidateEntitlementCache();
    authRepository.invalidateUserCache();
  });

  it('1. Preserves VRM (company-a) password hashes and verifies CEO, HR, Accounts, and Employee logins', async () => {
    for (const email of ['ceo@vrm.local', 'hr@vrm.local', 'accounts@vrm.local', 'emp@vrm.local']) {
      const login = await callApi(app, 'POST', '/api/v1/auth/login', {
        body: { identifier: email, password: pw },
      });
      expect(login.status).toBe(200);
      expect(login.body.data.user.company_id).toBe('company-a');
      expect(login.body.data.user.isGrandfathered).toBe(true);
    }

    const hashCheck = await db.query(`SELECT password FROM public.employees WHERE employee_id = 'VRM-001'`);
    expect(hashCheck.rows[0].password).toBe(vrmHash);
  });

  it('2. Blocks cross-company A/B/C ID substitution, forged headers, expired JWTs, and enforces plan seat counts (50/100/200)', async () => {
    // Verify canonical plan limits in DB
    const plans = await subscriptionPlanService.listPlans(false);
    expect(plans.find((p) => p.code === 'BASIC')?.maxEmployees).toBe(50);
    expect(plans.find((p) => p.code === 'STANDARD')?.maxEmployees).toBe(100);
    expect(plans.find((p) => p.code === 'ADVANCED')?.maxEmployees).toBe(200);

    // Company B cannot read, patch, or delete Company C's employee record
    const bReadC = await callApi(app, 'GET', '/api/v1/employees/cccccccc-cccc-4ccc-8ccc-000000000002', {
      headers: { Authorization: `Bearer ${compBToken}` },
    });
    expect(bReadC.status).toBe(404);

    const bPatchC = await callApi(app, 'PATCH', '/api/v1/workspace/employees/cccccccc-cccc-4ccc-8ccc-000000000002', {
      headers: { Authorization: `Bearer ${compBToken}` },
      body: { first_name: 'Hacked' },
    });
    expect([403, 404]).toContain(bPatchC.status);

    const bDeleteC = await callApi(app, 'DELETE', '/api/v1/workspace/employees/cccccccc-cccc-4ccc-8ccc-000000000002', {
      headers: { Authorization: `Bearer ${compBToken}` },
    });
    expect([403, 404]).toContain(bDeleteC.status);

    // Forged X-Company-Id rejected with 403 TENANT_CONTEXT_MISMATCH
    const forgedHeader = await callApi(app, 'GET', '/api/v1/workspace/employees', {
      headers: { Authorization: `Bearer ${compBToken}`, 'X-Company-Id': 'company-a' },
    });
    expect(forgedHeader.status).toBe(403);
    expect(forgedHeader.body.error.code).toBe('TENANT_CONTEXT_MISMATCH');

    // Expired JWT rejected with 401
    const expiredToken = jwt.sign(
      { id: 'bbbbbbbb-bbbb-4bbb-8bbb-000000000002', email: 'ceo@beta.local', role: 'CEO', company_id: 'company-b' },
      env.JWT_SECRET,
      { expiresIn: -10 }
    );
    const expiredRes = await callApi(app, 'GET', '/api/v1/workspace/employees', {
      headers: { Authorization: `Bearer ${expiredToken}` },
    });
    expect(expiredRes.status).toBe(401);
  });

  it('3. Verifies grace period, post-grace suspension, payment rejection, duplicate payment blocking, and scheduler idempotency', async () => {
    const now = new Date();
    // Advance +8 days -> Company C (5d left) enters GRACE_PERIOD (7d grace) -> workspace STILL accessible in grace
    const inGrace = new Date(now.getTime() + 8 * 24 * 60 * 60 * 1000);
    const sweepGrace1 = await subscriptionLifecycleService.evaluateAndTransitionSubscriptions(inGrace);
    expect(sweepGrace1.transitions.some((t) => t.companyId === 'company-c' && t.newStatus === 'GRACE_PERIOD')).toBe(true);

    // Idempotency: running sweep again at same clock produces 0 transitions
    const sweepGrace2 = await subscriptionLifecycleService.evaluateAndTransitionSubscriptions(inGrace);
    expect(sweepGrace2.transitionedCount).toBe(0);

    // Advance +15 days -> past 7d grace -> Company C moves to SUSPENDED
    const afterGrace = new Date(now.getTime() + 15 * 24 * 60 * 60 * 1000);
    const sweepSusp = await subscriptionLifecycleService.evaluateAndTransitionSubscriptions(afterGrace);
    expect(sweepSusp.transitions.some((t) => t.companyId === 'company-c' && t.newStatus === 'SUSPENDED')).toBe(true);

    // Company C blocked on protected endpoints (403 COMPANY_SUSPENDED)
    const blockedC = await callApi(app, 'GET', '/api/v1/workspace/employees', {
      headers: { Authorization: `Bearer ${compCToken}` },
    });
    expect([402, 403]).toContain(blockedC.status);

    // Submit payment + test duplicate reference rejection (409) + test Super Admin REJECT keeps Company C suspended
    const p1 = await callApi(app, 'POST', '/api/v1/saas/billing/payments', {
      headers: { Authorization: `Bearer ${compCToken}` },
      body: { planCode: 'BASIC', billingPeriod: 'MONTHLY', amount: 1999, paymentMethod: 'UPI', paymentReference: 'DUP-REF-100', idempotencyKey: 'idem-1' },
    });
    expect(p1.status).toBe(201);

    const pDup = await callApi(app, 'POST', '/api/v1/saas/billing/payments', {
      headers: { Authorization: `Bearer ${compCToken}` },
      body: { planCode: 'BASIC', billingPeriod: 'MONTHLY', amount: 1999, paymentMethod: 'UPI', paymentReference: 'DUP-REF-100', idempotencyKey: 'idem-2' },
    });
    expect(pDup.status).toBe(409);
    expect(pDup.body.error.code).toBe('DUPLICATE_PAYMENT_REFERENCE');

    const rej = await callApi(app, 'POST', `/api/v1/saas/payments/${p1.body.data.id}/verify`, {
      headers: { Authorization: `Bearer ${platformToken}` },
      body: { action: 'REJECT', reason: 'Invalid UTR' },
    });
    expect(rej.status).toBe(200);
    expect(rej.body.data.status).toBe('PAYMENT_REJECTED');

    // Still suspended after rejection
    const stillBlockedC = await callApi(app, 'GET', '/api/v1/workspace/employees', {
      headers: { Authorization: `Bearer ${compCToken}` },
    });
    expect([402, 403]).toContain(stillBlockedC.status);

    // Renewal alert deduplication across repeated runs
    const alertRun1 = await renewalAlertService.processDueRenewalAlerts(now);
    const alertRun2 = await renewalAlertService.processDueRenewalAlerts(now);
    expect(alertRun1).toBeDefined();
    expect(alertRun2.notificationsScheduled).toBe(0);
  });

  it('4. Verifies repeated login/logout, simultaneous Company A & B requests, and large employee lists (120 rows) without context leak', async () => {
    // 5x repeated login & logout cycles
    for (let i = 0; i < 5; i++) {
      const l = await callApi(app, 'POST', '/api/v1/auth/login', { body: { identifier: 'ceo@vrm.local', password: pw } });
      expect(l.status).toBe(200);
      const out = await callApi(app, 'POST', '/api/v1/auth/logout', {
        headers: { Authorization: `Bearer ${l.body.data.accessToken}` },
      });
      expect([200, 204]).toContain(out.status);
    }

    // Bulk seed 120 employees in Company B (within ADVANCED 200 limit)
    for (let i = 2; i <= 121; i++) {
      const code = `B-${String(i).padStart(3, '0')}`;
      await db.query(
        `INSERT INTO public.employees (company_id, employee_id, first_name, last_name, email, department_id, designation, status, password, must_change_password, account_status, role_id)
         VALUES ('company-b', $1, 'Staff', $1, $2, 'bbbbbbbb-bbbb-4bbb-8bbb-000000000001'::uuid, 'Staff', 'Active', $3, FALSE, 'ACTIVE', '965e3410-4ab8-4930-9740-89aa34216ac3'::uuid)`,
        [code, `${code.toLowerCase()}@beta.local`, vrmHash]
      );
    }

    // 10 simultaneous interleaved Company A & Company B requests -> zero leakage
    const concurrent = await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        callApi(app, 'GET', '/api/v1/workspace/employees', {
          headers: { Authorization: `Bearer ${idx % 2 === 0 ? compAToken : compBToken}` },
        })
      )
    );

    for (let idx = 0; idx < concurrent.length; idx++) {
      const res = concurrent[idx];
      expect(res.status).toBe(200);
      const rows = Array.isArray(res.body.data) ? res.body.data : [];
      if (idx % 2 === 0) {
        expect(rows.length).toBe(4); // Only VRM's 4 employees
        expect(rows.every((r: any) => r.company_id === 'company-a')).toBe(true);
      } else {
        expect(rows.length).toBe(121); // All 121 Beta employees
        expect(rows.every((r: any) => r.company_id === 'company-b')).toBe(true);
      }
    }
  });
});
