import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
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
import { workspaceRepository } from '../src/repositories/workspaceRepository.js';
import { subscriptionLifecycleService } from '../src/services/subscriptionLifecycleService.js';
import { renewalAlertService } from '../src/services/renewalAlertService.js';
import { subscriptionPaymentService } from '../src/services/subscriptionPaymentService.js';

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

describe('Phase 4 — Complete SaaS Subscription, Trial, Renewal Alerts & Dynamic Module Engine (Isolated Postgres)', () => {
  let db: PGlite;
  let vrmToken = '';
  let compBToken = '';
  let platformToken = '';
  const pw = 'Phase4Pass@2026!';

  beforeAll(async () => {
    db = new PGlite({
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

    await runSqlFile(db, path.join(VPS_DB_DIR, '00-pre-supabase-compat.sql'));
    await runSqlFile(db, path.join(ROOT_DIR, 'backend', 'schema.sql'));
    await runSqlFile(db, path.join(VPS_DB_DIR, '20-app-tables.sql'));
    await runSqlFile(db, path.join(VPS_DB_DIR, '30-schema-sync.sql'));
    await runSqlFile(db, path.join(VPS_DB_DIR, '35-align-role-ids.sql'));
    await runSqlFile(db, path.join(MIGRATIONS_DIR, '024_field_allowance_module.sql'));
    await runSqlFile(db, path.join(MIGRATIONS_DIR, '028_performance_and_refresh_sessions.sql'));
    await runSqlFile(db, path.join(MIGRATIONS_DIR, '039_finance_and_claims_complete_workflow.sql'));
    await runSqlFile(db, path.join(MIGRATIONS_DIR, '041_employee_directory_permanent_integrity.sql'));

    const hash = await bcrypt.hash(pw, 10);
    await db.query(
      `INSERT INTO public.departments (id, name, code, budget) VALUES
         ('11111111-1111-4111-8111-000000000001'::uuid, 'Management', 'MGMT', 0)`
    );
    await db.query(
      `INSERT INTO public.employees (id, employee_id, first_name, last_name, email, department_id, designation, status, password, must_change_password, account_status, role_id)
       VALUES
         ('22222222-2222-4222-8222-000000000001'::uuid, 'VRM-001', 'Velmurugan', 'M', 'vrm.ceo@vrm.local', '11111111-1111-4111-8111-000000000001'::uuid, 'CEO', 'Active', $1, FALSE, 'ACTIVE', '42a8b0c3-22e5-40a0-bf78-2dd14475c6d6'::uuid)`,
      [hash]
    );

    await runSqlFile(db, path.join(MIGRATIONS_DIR, '050_saas_multi_company_foundation.sql'));
    await runSqlFile(db, path.join(MIGRATIONS_DIR, '051_saas_tenant_columns_and_backfill.sql'));
    await runSqlFile(db, path.join(MIGRATIONS_DIR, '052_saas_staged_rls_policies.sql'));
    await runSqlFile(db, path.join(MIGRATIONS_DIR, '053_saas_child_tenant_isolation_and_rls.sql'));
    await runSqlFile(db, path.join(MIGRATIONS_DIR, '054_saas_phase4_subscription_engine.sql'));

    // Seed Platform Super Admin
    await db.query(
      `INSERT INTO public.users (id, email, full_name, password_hash, is_platform_super_admin, platform_role, account_status, must_change_password)
       VALUES ('99999999-9999-4999-8999-000000000001'::uuid, 'platform@businz.local', 'BUSINZ Owner', $1, TRUE, 'PLATFORM_SUPER_ADMIN', 'ACTIVE', FALSE)`,
      [hash]
    );

    // Seed Company B (ABC Industries) for Phase 4 subscription/trial/limit tests
    await db.query(
      `INSERT INTO public.companies (id, company_code, name, legal_name, display_name, status, is_grandfathered)
       VALUES ('company-b', 'ABC', 'ABC Industries', 'ABC Industries Pvt Ltd', 'ABC Industries', 'ACTIVE', FALSE)`
    );
    await db.query(
      `INSERT INTO public.departments (id, company_id, name, code, budget) VALUES
         ('bbbbbbbb-bbbb-4bbb-8bbb-000000000001'::uuid, 'company-b', 'Operations', 'OPS-B', 0)`
    );
    await db.query(
      `INSERT INTO public.employees (id, company_id, employee_id, first_name, last_name, email, department_id, designation, status, password, must_change_password, account_status, role_id)
       VALUES
         ('bbbbbbbb-bbbb-4bbb-8bbb-000000000002'::uuid, 'company-b', 'ABC-001', 'Meera', 'ABC', 'ceo@abc.local', 'bbbbbbbb-bbbb-4bbb-8bbb-000000000001'::uuid, 'CEO', 'Active', $1, FALSE, 'ACTIVE', '42a8b0c3-22e5-40a0-bf78-2dd14475c6d6'::uuid)`,
      [hash]
    );
    await db.query(
      `INSERT INTO public.users (id, email, full_name, password_hash, is_platform_super_admin, account_status, must_change_password)
       VALUES ('bbbbbbbb-bbbb-4bbb-8bbb-000000000003'::uuid, 'ceo@abc.local', 'Meera ABC', $1, FALSE, 'ACTIVE', FALSE)`,
      [hash]
    );
    await db.query(
      `INSERT INTO public.company_memberships (user_id, company_id, employee_record_id, employee_code, role_key, role_label, status, is_billing_admin, is_default)
       VALUES ('bbbbbbbb-bbbb-4bbb-8bbb-000000000003'::uuid, 'company-b', 'bbbbbbbb-bbbb-4bbb-8bbb-000000000002'::uuid, 'ABC-001', 'ceo', 'CEO', 'ACTIVE', TRUE, TRUE)`
    );

    pgliteHolder.db = db;

    const vrmLogin = await callApi(app, 'POST', '/api/v1/auth/login', {
      body: { identifier: 'vrm.ceo@vrm.local', password: pw },
    });
    vrmToken = vrmLogin.body.data.accessToken;

    const bLogin = await callApi(app, 'POST', '/api/v1/auth/login', {
      body: { identifier: 'ceo@abc.local', password: pw },
    });
    compBToken = bLogin.body.data.accessToken;

    const pLogin = await callApi(app, 'POST', '/api/v1/auth/login', {
      body: { identifier: 'platform@businz.local', password: pw },
    });
    platformToken = pLogin.body.data.accessToken;
  }, 60_000);

  afterAll(async () => {
    pgliteHolder.db = null;
    await db?.close();
  });

  beforeEach(() => {
    tenantRepository.invalidateEntitlementCache();
    authRepository.invalidateUserCache();
  });

  it('1. Protects grandfathered VRM (company-a) from trial, suspension, plan downgrade, and module disablement', async () => {
    // Company CEO cannot access Super Admin endpoints
    const ceoDenied = await callApi(app, 'GET', '/api/v1/saas/plans', {
      headers: { Authorization: `Bearer ${vrmToken}` },
    });
    expect(ceoDenied.status).toBe(403);
    expect(ceoDenied.body.error.code).toBe('PLATFORM_SUPER_ADMIN_REQUIRED');

    // Even Platform Super Admin cannot force VRM into trial, suspend, or disable VRM modules
    const vrmTrialBlocked = await callApi(app, 'POST', '/api/v1/saas/companies/company-a/trial', {
      headers: { Authorization: `Bearer ${platformToken}` },
      body: { planCode: 'BASIC', trialDays: 3 },
    });
    expect(vrmTrialBlocked.status).toBe(403);

    const vrmSuspendBlocked = await callApi(app, 'POST', '/api/v1/saas/companies/company-a/suspend', {
      headers: { Authorization: `Bearer ${platformToken}` },
      body: { reason: 'Test protection' },
    });
    expect(vrmSuspendBlocked.status).toBe(403);

    const vrmDisableModBlocked = await callApi(app, 'PUT', '/api/v1/saas/companies/company-a/modules', {
      headers: { Authorization: `Bearer ${platformToken}` },
      body: { moduleKey: 'finance_claims', isEnabled: false },
    });
    expect(vrmDisableModBlocked.status).toBe(403);

    const vrmEnt = await callApi(app, 'GET', '/api/v1/saas/workspace/entitlements', {
      headers: { Authorization: `Bearer ${vrmToken}` },
    });
    expect(vrmEnt.status).toBe(200);
    expect(vrmEnt.body.data.isGrandfathered).toBe(true);
    expect(vrmEnt.body.data.subscriptionStatus).toBe('ACTIVE');
  });

  it('2. Supports configurable plans (BASIC/STANDARD/ADVANCED/CUSTOM) & dynamic module plug-in/plug-out without deleting data', async () => {
    const plansRes = await callApi(app, 'GET', '/api/v1/saas/plans', {
      headers: { Authorization: `Bearer ${platformToken}` },
    });
    expect(plansRes.status).toBe(200);
    const codes = plansRes.body.data.map((p: any) => p.code);
    expect(codes).toEqual(expect.arrayContaining(['BASIC', 'STANDARD', 'ADVANCED', 'CUSTOM']));

    // Assign Company B to BASIC (finance_claims disabled by default)
    const setBasic = await callApi(app, 'POST', '/api/v1/saas/companies/company-b/plan', {
      headers: { Authorization: `Bearer ${platformToken}` },
      body: { planCode: 'BASIC', billingCycle: 'MONTHLY' },
    });
    expect(setBasic.status).toBe(200);

    // Core module protection
    const disableCore = await callApi(app, 'PUT', '/api/v1/saas/companies/company-b/modules', {
      headers: { Authorization: `Bearer ${platformToken}` },
      body: { moduleKey: 'employees', isEnabled: false },
    });
    expect(disableCore.status).toBe(400);
    expect(disableCore.body.error.code).toBe('CORE_MODULE_PROTECTED');

    // Direct API access to finance_claims blocked on BASIC
    const faBlocked = await callApi(app, 'GET', '/api/v1/field-allowance/requests', {
      headers: { Authorization: `Bearer ${compBToken}` },
    });
    expect(faBlocked.status).toBe(403);
    expect(faBlocked.body.error.code).toBe('MODULE_NOT_ENABLED');

    // Enable finance_claims override -> access succeeds -> insert record -> disable -> data preserved -> re-enable restores access
    const enableFa = await callApi(app, 'PUT', '/api/v1/saas/companies/company-b/modules', {
      headers: { Authorization: `Bearer ${platformToken}` },
      body: { moduleKey: 'finance_claims', isEnabled: true, reason: 'Add-on enabled' },
    });
    expect(enableFa.status).toBe(200);

    await db.query(
      `INSERT INTO public.field_allowance_requests (company_id, trip_code, employee_id, employee_name, purpose, destination, start_date, end_date, advance_required, requested_amount, status)
       VALUES ('company-b', 'FA-PRESERVE-1', 'ABC-001', 'Meera ABC', 'Audit', 'Chennai', CURRENT_DATE, CURRENT_DATE, FALSE, 0, 'PENDING_APPROVAL')`
    );

    const faAllowed = await callApi(app, 'GET', '/api/v1/field-allowance/requests', {
      headers: { Authorization: `Bearer ${compBToken}` },
    });
    expect(faAllowed.status).toBe(200);

    // Disable finance_claims -> API blocked again, but DB record preserved!
    await callApi(app, 'PUT', '/api/v1/saas/companies/company-b/modules', {
      headers: { Authorization: `Bearer ${platformToken}` },
      body: { moduleKey: 'finance_claims', isEnabled: false, reason: 'Temporarily disabled' },
    });
    const faBlockedAgain = await callApi(app, 'GET', '/api/v1/field-allowance/requests', {
      headers: { Authorization: `Bearer ${compBToken}` },
    });
    expect(faBlockedAgain.status).toBe(403);

    const dbCount = await db.query(
      `SELECT COUNT(*)::int AS cnt FROM public.field_allowance_requests WHERE company_id = 'company-b' AND trip_code = 'FA-PRESERVE-1'`
    );
    expect(dbCount.rows[0].cnt).toBe(1);

    // Restore plan defaults
    const restoreRes = await callApi(app, 'POST', '/api/v1/saas/companies/company-b/modules/restore-defaults', {
      headers: { Authorization: `Bearer ${platformToken}` },
      body: { reason: 'Back to BASIC defaults' },
    });
    expect(restoreRes.status).toBe(200);
  });

  it('3. Enforces atomic employee plan limits under concurrent inserts and allows Super Admin override', async () => {
    // Configure Company B to CUSTOM with maxEmployees = 2 (ABC-001 already counts as 1)
    await callApi(app, 'POST', '/api/v1/saas/companies/company-b/plan', {
      headers: { Authorization: `Bearer ${platformToken}` },
      body: { planCode: 'CUSTOM', billingCycle: 'CUSTOM', customMaxEmployees: 2, customDurationDays: 30 },
    });

    // Two concurrent employee creations competing for the 1 remaining slot (2 - 1 = 1)
    const results = await Promise.allSettled([
      workspaceRepository.insertEmployee('company-b', {
        employee_id: 'ABC-C1',
        first_name: 'Emp',
        last_name: 'One',
        email: 'c1@abc.local',
      }),
      workspaceRepository.insertEmployee('company-b', {
        employee_id: 'ABC-C2',
        first_name: 'Emp',
        last_name: 'Two',
        email: 'c2@abc.local',
      }),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    expect(fulfilled.length).toBe(1);
    expect(rejected.length).toBe(1);
    expect(rejected[0].reason.code).toBe('EMPLOYEE_LIMIT_REACHED');

    // Grant temporary Super Admin limit override -> next creation succeeds
    const overrideRes = await callApi(app, 'POST', '/api/v1/saas/companies/company-b/employee-limit-override', {
      headers: { Authorization: `Bearer ${platformToken}` },
      body: { maxEmployeesOverride: 5, reason: 'Approved expansion override' },
    });
    expect(overrideRes.status).toBe(200);
    expect(overrideRes.body.data.maxEmployees).toBe(5);

    const thirdEmp = await workspaceRepository.insertEmployee('company-b', {
      employee_id: 'ABC-C3',
      first_name: 'Emp',
      last_name: 'Three',
      email: 'c3@abc.local',
    });
    expect(thirdEmp.employee_id).toBe('ABC-C3');
  });

  it('4. Manages configurable Free Trial, prevents duplicate trials, runs UTC lifecycle expiry & alerts without deleting data, and reactivates on Super Admin payment verification', async () => {
    // Clear any prior trial history for clean test on company-b
    const now = new Date();
    const startUtc = new Date(now.getTime() - 2 * 24 * 60 * 60 * 1000).toISOString();

    const startTrial = await callApi(app, 'POST', '/api/v1/saas/companies/company-b/trial', {
      headers: { Authorization: `Bearer ${platformToken}` },
      body: { planCode: 'STANDARD', trialDays: 3, startAtUtc: startUtc },
    });
    expect(startTrial.status).toBe(201);
    expect(startTrial.body.data.status).toBe('TRIAL_ACTIVE');

    // Unauthorized repeat free trial must be blocked with 409
    const dupTrial = await callApi(app, 'POST', '/api/v1/saas/companies/company-b/trial', {
      headers: { Authorization: `Bearer ${platformToken}` },
      body: { planCode: 'STANDARD', trialDays: 7 },
    });
    expect(dupTrial.status).toBe(409);
    expect(dupTrial.body.error.code).toBe('DUPLICATE_FREE_TRIAL_BLOCKED');

    // Renewal alert sweep on Day 1 remaining (milestone_days = 1) -> in-app SENT once, deduplicated on second run
    const alertSweep1 = await renewalAlertService.processDueRenewalAlerts(now);
    expect(alertSweep1.sentCount).toBeGreaterThanOrEqual(1);
    const alertSweep2 = await renewalAlertService.processDueRenewalAlerts(now);
    expect(alertSweep2.notificationsScheduled).toBe(0);
    expect(alertSweep2.deduplicatedCount).toBeGreaterThanOrEqual(1);

    // Advance UTC clock past trial expiry (+4 days) -> idempotent lifecycle sweep moves Company B to TRIAL_EXPIRED
    const futureAfterExpiry = new Date(now.getTime() + 4 * 24 * 60 * 60 * 1000);
    const sweepRes = await subscriptionLifecycleService.evaluateAndTransitionSubscriptions(futureAfterExpiry);
    expect(sweepRes.transitions.some((t) => t.companyId === 'company-b' && t.newStatus === 'TRIAL_EXPIRED')).toBe(true);
    // VRM must never be transitioned
    expect(sweepRes.transitions.some((t) => t.companyId === 'company-a')).toBe(false);

    // Protected HRMS endpoint must now reject Company B with 402 TRIAL_EXPIRED (old JWT token cannot bypass!)
    const blockedWorkspace = await callApi(app, 'GET', '/api/v1/workspace/employees', {
      headers: { Authorization: `Bearer ${compBToken}` },
    });
    expect(blockedWorkspace.status).toBe(402);
    expect(blockedWorkspace.body.error.code).toBe('TRIAL_EXPIRED');

    // Employees must NEVER be deleted or deactivated during expiry/suspension
    const preservedEmps = await db.query(
      `SELECT COUNT(*)::int AS cnt FROM public.employees WHERE company_id = 'company-b' AND status = 'Active'`
    );
    expect(preservedEmps.rows[0].cnt).toBeGreaterThanOrEqual(2);

    // Company B submits manual renewal payment -> stays PAYMENT_PENDING & still blocked until Super Admin verifies!
    const submitPay = await callApi(app, 'POST', '/api/v1/saas/billing/payments', {
      headers: { Authorization: `Bearer ${compBToken}` },
      body: {
        planCode: 'STANDARD',
        billingPeriod: 'MONTHLY',
        amount: 4999,
        paymentMethod: 'UPI',
        paymentReference: 'UTR-PHASE4-998877',
      },
    });
    expect(submitPay.status).toBe(201);
    expect(submitPay.body.data.status).toBe('PAYMENT_PENDING');

    const stillBlocked = await callApi(app, 'GET', '/api/v1/workspace/employees', {
      headers: { Authorization: `Bearer ${compBToken}` },
    });
    expect(stillBlocked.status).toBe(402);

    // Company CEO cannot self-verify payment (403 PLATFORM_SUPER_ADMIN_REQUIRED)
    const paymentId = submitPay.body.data.id;
    const selfVerify = await callApi(app, 'POST', `/api/v1/saas/payments/${paymentId}/verify`, {
      headers: { Authorization: `Bearer ${compBToken}` },
      body: { action: 'VERIFY' },
    });
    expect(selfVerify.status).toBe(403);

    // Platform Super Admin verifies -> RENEWAL_APPROVED & Company B workspace access restored immediately!
    const adminVerify = await callApi(app, 'POST', `/api/v1/saas/payments/${paymentId}/verify`, {
      headers: { Authorization: `Bearer ${platformToken}` },
      body: { action: 'VERIFY', reason: 'Bank UTR confirmed' },
    });
    expect(adminVerify.status).toBe(200);
    expect(adminVerify.body.data.status).toBe('RENEWAL_APPROVED');

    // Replay verification must fail idempotently with 409
    const replayVerify = await callApi(app, 'POST', `/api/v1/saas/payments/${paymentId}/verify`, {
      headers: { Authorization: `Bearer ${platformToken}` },
      body: { action: 'VERIFY' },
    });
    expect(replayVerify.status).toBe(409);
    expect(replayVerify.body.error.code).toBe('PAYMENT_ALREADY_PROCESSED');

    // Company B can now access protected endpoints again with same companyId & preserved employees!
    const restoredWorkspace = await callApi(app, 'GET', '/api/v1/workspace/employees', {
      headers: { Authorization: `Bearer ${compBToken}` },
    });
    expect(restoredWorkspace.status).toBe(200);

    // Suppress unused helper warnings check
    expect(subscriptionPaymentService).toBeDefined();
  });

  it('5. Exposes Platform Super Admin Portal APIs (dashboard, company onboarding/edit, detail, audit logs) and isolates VRM', async () => {
    // Company CEO must be blocked from Super Admin portal endpoints
    const ceoDashDenied = await callApi(app, 'GET', '/api/v1/saas/dashboard', {
      headers: { Authorization: `Bearer ${vrmToken}` },
    });
    expect(ceoDashDenied.status).toBe(403);

    // Register Company D via Super Admin Portal with its own admin user (zero VRM duplication)
    const regRes = await callApi(app, 'POST', '/api/v1/saas/companies', {
      headers: { Authorization: `Bearer ${platformToken}` },
      body: {
        companyCode: 'DELTA',
        name: 'Delta Infra Tech',
        planCode: 'STANDARD',
        startWithTrial: true,
        trialDays: 7,
        adminEmail: 'ceo@delta.local',
        adminName: 'Vikram Delta',
        adminPassword: pw,
      },
    });
    expect(regRes.status).toBe(201);
    const deltaId = regRes.body.data.company.companyId;
    expect(deltaId).toMatch(/^comp-delta-/);
    expect(deltaId).not.toBe('company-a');

    // Update Delta metadata
    const updRes = await callApi(app, 'PUT', `/api/v1/saas/companies/${deltaId}`, {
      headers: { Authorization: `Bearer ${platformToken}` },
      body: { displayName: 'Delta Infra Pvt Ltd' },
    });
    expect(updRes.status).toBe(200);
    expect(updRes.body.data.company.displayName).toBe('Delta Infra Pvt Ltd');

    // Searchable company list & genuine dashboard metrics
    const listRes = await callApi(app, 'GET', '/api/v1/saas/companies?search=DELTA', {
      headers: { Authorization: `Bearer ${platformToken}` },
    });
    expect(listRes.status).toBe(200);
    expect(listRes.body.data.some((c: any) => c.id === deltaId)).toBe(true);

    const dashRes = await callApi(app, 'GET', '/api/v1/saas/dashboard', {
      headers: { Authorization: `Bearer ${platformToken}` },
    });
    expect(dashRes.status).toBe(200);
    expect(dashRes.body.data.totalCompanies).toBeGreaterThanOrEqual(3);
    expect(dashRes.body.data.verifiedRevenue).toBeGreaterThanOrEqual(4999);

    const auditRes = await callApi(app, 'GET', `/api/v1/saas/audit-logs?companyId=${deltaId}`, {
      headers: { Authorization: `Bearer ${platformToken}` },
    });
    expect(auditRes.status).toBe(200);
    expect(auditRes.body.data.some((l: any) => l.action === 'REGISTER_COMPANY')).toBe(true);
  });
});
