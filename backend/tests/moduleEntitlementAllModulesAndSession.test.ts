import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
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
import {
  ABSOLUTE_MAX_TTL_MS,
  ROTATION_GRACE_MS,
  SLIDING_TTL_MS,
  refreshSessionRepository,
} from '../src/repositories/refreshSessionRepository.js';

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
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  try {
    const res = await fetch(`http://127.0.0.1:${port}${urlPath}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(options?.headers || {}),
      },
      body: options?.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
    const text = await res.text();
    let parsed: any = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      // plain text fallback
    }
    return { status: res.status, body: parsed };
  } finally {
    await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
  }
}

describe('All-Module Backend & Data Gateway Enforcement + Edit Plan Safeguard + Weekly Logout Fix', () => {
  let db: PGlite;
  let vrmToken = '';
  let customToken = '';
  let basicToken = '';
  let platformToken = '';
  const pw = 'ModGatePass@2026!';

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
    await runSqlFile(db, path.join(MIGRATIONS_DIR, '055_saas_canonical_hrms_modules_and_integrations.sql'));
    await runSqlFile(db, path.join(MIGRATIONS_DIR, '057_saas_portal_redesign_and_security.sql'));

    await db.query(
      `INSERT INTO public.users (id, email, full_name, password_hash, is_platform_super_admin, platform_role, account_status, must_change_password)
       VALUES ('99999999-9999-4999-8999-000000000001'::uuid, 'platform@businz.local', 'BUSINZ Owner', $1, TRUE, 'PLATFORM_SUPER_ADMIN', 'ACTIVE', FALSE)`,
      [hash]
    );

    // Company 1: CUSTOM core-only (ALL optional modules disabled)
    await db.query(
      `INSERT INTO public.companies (id, company_code, name, legal_name, display_name, status, is_grandfathered)
       VALUES ('company-custom', 'CUST', 'Custom Minimal Ltd', 'Custom Minimal Ltd', 'Custom Minimal', 'ACTIVE', FALSE)`
    );
    await db.query(
      `INSERT INTO public.departments (id, company_id, name, code, budget) VALUES
         ('cccccccc-cccc-4ccc-8ccc-000000000001'::uuid, 'company-custom', 'Mgmt', 'MGMT-C', 0)`
    );
    await db.query(
      `INSERT INTO public.employees (id, company_id, employee_id, first_name, last_name, email, department_id, designation, status, password, must_change_password, account_status, role_id)
       VALUES ('cccccccc-cccc-4ccc-8ccc-000000000002'::uuid, 'company-custom', 'CUST-001', 'Custom', 'CEO', 'ceo@custom.local', 'cccccccc-cccc-4ccc-8ccc-000000000001'::uuid, 'CEO', 'Active', $1, FALSE, 'ACTIVE', '42a8b0c3-22e5-40a0-bf78-2dd14475c6d6'::uuid)`,
      [hash]
    );
    await db.query(
      `INSERT INTO public.users (id, email, full_name, password_hash, is_platform_super_admin, account_status, must_change_password)
       VALUES ('cccccccc-cccc-4ccc-8ccc-000000000003'::uuid, 'ceo@custom.local', 'Custom CEO', $1, FALSE, 'ACTIVE', FALSE)`,
      [hash]
    );
    await db.query(
      `INSERT INTO public.company_memberships (user_id, company_id, employee_record_id, employee_code, role_key, role_label, status, is_billing_admin, is_default)
       VALUES ('cccccccc-cccc-4ccc-8ccc-000000000003'::uuid, 'company-custom', 'cccccccc-cccc-4ccc-8ccc-000000000002'::uuid, 'CUST-001', 'ceo', 'CEO', 'ACTIVE', TRUE, TRUE)`
    );

    // Company 2: BASIC plan company (to verify Edit Plan safeguard)
    await db.query(
      `INSERT INTO public.companies (id, company_code, name, legal_name, display_name, status, is_grandfathered)
       VALUES ('company-basic', 'BSC', 'Basic Plan Co', 'Basic Plan Co', 'Basic Plan Co', 'ACTIVE', FALSE)`
    );
    await db.query(
      `INSERT INTO public.departments (id, company_id, name, code, budget) VALUES
         ('bbbbbbbb-bbbb-4bbb-8bbb-000000000001'::uuid, 'company-basic', 'Mgmt', 'MGMT-B', 0)`
    );
    await db.query(
      `INSERT INTO public.employees (id, company_id, employee_id, first_name, last_name, email, department_id, designation, status, password, must_change_password, account_status, role_id)
       VALUES ('bbbbbbbb-bbbb-4bbb-8bbb-000000000002'::uuid, 'company-basic', 'BSC-001', 'Basic', 'CEO', 'ceo@basic.local', 'bbbbbbbb-bbbb-4bbb-8bbb-000000000001'::uuid, 'CEO', 'Active', $1, FALSE, 'ACTIVE', '42a8b0c3-22e5-40a0-bf78-2dd14475c6d6'::uuid)`,
      [hash]
    );
    await db.query(
      `INSERT INTO public.users (id, email, full_name, password_hash, is_platform_super_admin, account_status, must_change_password)
       VALUES ('bbbbbbbb-bbbb-4bbb-8bbb-000000000003'::uuid, 'ceo@basic.local', 'Basic CEO', $1, FALSE, 'ACTIVE', FALSE)`,
      [hash]
    );
    await db.query(
      `INSERT INTO public.company_memberships (user_id, company_id, employee_record_id, employee_code, role_key, role_label, status, is_billing_admin, is_default)
       VALUES ('bbbbbbbb-bbbb-4bbb-8bbb-000000000003'::uuid, 'company-basic', 'bbbbbbbb-bbbb-4bbb-8bbb-000000000002'::uuid, 'BSC-001', 'ceo', 'CEO', 'ACTIVE', TRUE, TRUE)`
    );

    pgliteHolder.db = db;

    const pLogin = await callApi(app, 'POST', '/api/v1/auth/login', {
      body: { identifier: 'platform@businz.local', password: pw },
    });
    platformToken = pLogin.body.data.accessToken;

    // Assign company-custom to CUSTOM (core-only: dashboard, employees, notifications, settings)
    await callApi(app, 'POST', '/api/v1/saas/companies/company-custom/plan', {
      headers: { Authorization: `Bearer ${platformToken}` },
      body: { planCode: 'CUSTOM', billingCycle: 'MONTHLY' },
    });

    // Assign company-basic to BASIC
    await callApi(app, 'POST', '/api/v1/saas/companies/company-basic/plan', {
      headers: { Authorization: `Bearer ${platformToken}` },
      body: { planCode: 'BASIC', billingCycle: 'MONTHLY' },
    });

    tenantRepository.invalidateEntitlementCache();
    authRepository.invalidateUserCache();

    const vrmLogin = await callApi(app, 'POST', '/api/v1/auth/login', {
      body: { identifier: 'vrm.ceo@vrm.local', password: pw },
    });
    vrmToken = vrmLogin.body.data.accessToken;

    const cLogin = await callApi(app, 'POST', '/api/v1/auth/login', {
      body: { identifier: 'ceo@custom.local', password: pw },
    });
    customToken = cLogin.body.data.accessToken;

    const bLogin = await callApi(app, 'POST', '/api/v1/auth/login', {
      body: { identifier: 'ceo@basic.local', password: pw },
    });
    basicToken = bLogin.body.data.accessToken;
  }, 60_000);

  afterAll(async () => {
    pgliteHolder.db = null;
    if (db) await db.close();
  });

  it('Blocks EVERY disabled module across direct domain APIs with exact 403 "This module is not in your plan"', async () => {
    const domainChecks: Array<{ name: string; method: string; url: string; body?: unknown }> = [
      { name: 'face_attendance punch', method: 'POST', url: '/api/v1/attendance/punch', body: {} },
      { name: 'face_attendance verify', method: 'POST', url: '/api/v1/attendance/verify-face', body: {} },
      { name: 'attendance logs', method: 'GET', url: '/api/v1/attendance' },
      { name: 'attendance correct', method: 'POST', url: '/api/v1/attendance/correct', body: {} },
      { name: 'leave', method: 'GET', url: '/api/v1/leaves' },
      { name: 'shift', method: 'GET', url: '/api/v1/shifts' },
      { name: 'overtime', method: 'GET', url: '/api/v1/overtime' },
      { name: 'tasks', method: 'GET', url: '/api/v1/workspace/tasks' },
      { name: 'tracking trips', method: 'GET', url: '/api/v1/tracking/trips' },
      { name: 'tracking points', method: 'POST', url: '/api/v1/tracking/points', body: { points: [] } },
      { name: 'customer_data', method: 'GET', url: '/api/v1/customers' },
      { name: 'whatsapp_crm (/crm/conversations)', method: 'GET', url: '/api/v1/crm/conversations' },
      { name: 'whatsapp_crm (/crm/contacts)', method: 'GET', url: '/api/v1/crm/contacts' },
      { name: 'whatsapp_crm (/whatsapp/config)', method: 'GET', url: '/api/v1/whatsapp/config' },
      { name: 'recruitment', method: 'GET', url: '/api/v1/workspace/recruitment/jobs' },
      { name: 'finance_claims (/field-allowance)', method: 'GET', url: '/api/v1/field-allowance/requests' },
      { name: 'finance_claims (/expenses)', method: 'GET', url: '/api/v1/expenses' },
      { name: 'payroll records', method: 'GET', url: '/api/v1/payroll/records' },
      { name: 'payroll salary-structure', method: 'GET', url: '/api/v1/employees/CUST-001/salary-structure' },
      { name: 'advance_salary', method: 'GET', url: '/api/v1/advance-salary' },
      { name: 'petty_cash', method: 'GET', url: '/api/v1/petty-cash/custodian/active' },
      { name: 'assets', method: 'GET', url: '/api/v1/workspace/assets' },
      { name: 'ai_chatbot', method: 'GET', url: '/api/v1/ai/status' },
    ];

    for (const check of domainChecks) {
      const res = await callApi(app, check.method, check.url, {
        headers: { Authorization: `Bearer ${customToken}` },
        body: check.body,
      });
      expect(res.status, `${check.name} status`).toBe(403);
      expect(res.body?.error?.code, `${check.name} code`).toBe('MODULE_NOT_ENABLED');
      expect(res.body?.error?.message, `${check.name} message`).toBe('This module is not in your plan');
    }
  });

  it('Blocks EVERY disabled module table & company_settings key through Data Gateway & Workspace Settings', async () => {
    const gatewayPaths = [
      '/leave_requests?select=id',
      '/face_logs?select=id',
      '/attendance_records?select=id',
      '/shifts?select=id',
      '/shift_assignments?select=id',
      '/shift_requests?select=id',
      '/expenses?select=id',
      '/payroll_records?select=id',
      '/salary_structures?select=id',
      '/payroll_runs?select=id',
      '/payroll_settings?select=id',
      '/enterprise_tasks?select=id',
      '/tasks?select=id',
      '/customers?select=id',
      '/customer_visits?select=id',
      '/assets?select=id',
      '/company_assets?select=id',
      '/candidates?select=id',
      '/job_openings?select=id',
      '/performance_scores?select=id',
      '/field_duty_assignments?select=id',
      '/field_trip_sessions?select=id',
      '/field_location_points?select=id',
      '/field_tracking_alerts?select=id',
      '/company_settings?setting_key=eq.loan_records_data',
      '/company_settings?setting_key=eq.overtime_records_data',
      '/company_settings?setting_key=eq.payroll_records_data',
      '/company_settings?setting_key=eq.leave_requests_data',
      '/company_settings?setting_key=eq.shift_requests_vps_data',
      '/company_settings?setting_key=eq.petty_cash_data',
      '/company_settings?setting_key=eq.performance_data',
      '/company_settings?setting_key=eq.whatsapp_config',
    ];

    for (const gwPath of gatewayPaths) {
      const res = await callApi(app, 'POST', '/api/v1/data-gateway/proxy', {
        headers: { Authorization: `Bearer ${customToken}` },
        body: { path: gwPath, method: 'GET' },
      });
      expect(res.status, `Data Gateway ${gwPath} status`).toBe(403);
      expect(res.body?.error?.code, `Data Gateway ${gwPath} code`).toBe('MODULE_NOT_ENABLED');
      expect(res.body?.error?.message, `Data Gateway ${gwPath} msg`).toBe('This module is not in your plan');
    }

    // Workspace settings key check too
    for (const settingKey of ['loan_records_data', 'overtime_policy', 'payroll_settings_data', 'performance_data']) {
      const wsRes = await callApi(app, 'GET', `/api/v1/workspace/settings/${settingKey}`, {
        headers: { Authorization: `Bearer ${customToken}` },
      });
      expect(wsRes.status, `Workspace setting ${settingKey}`).toBe(403);
      expect(wsRes.body?.error?.code).toBe('MODULE_NOT_ENABLED');
      expect(wsRes.body?.error?.message).toBe('This module is not in your plan');
    }
  });

  it('Preserves data when a module is turned OFF and restores it when turned back ON; VRM (company-a) stays unrestricted', async () => {
    // Enable tasks for company-custom -> save a task -> disable tasks -> blocked 403 -> re-enable tasks -> task still present!
    await callApi(app, 'PUT', '/api/v1/saas/companies/company-custom/modules', {
      headers: { Authorization: `Bearer ${platformToken}` },
      body: { moduleKey: 'tasks', isEnabled: true, reason: 'Enable tasks for data preservation test' },
    });

    await db.query(
      `INSERT INTO public.enterprise_tasks (id, company_id, title, overall_status, overall_progress, task_data)
       VALUES ('11111111-2222-4333-8444-555555555555'::uuid, 'company-custom', 'Preserved SaaS Task', 'OPEN', 10, '{}'::jsonb)`
    );

    const beforeDisable = await callApi(app, 'GET', '/api/v1/workspace/tasks', {
      headers: { Authorization: `Bearer ${customToken}` },
    });
    expect(beforeDisable.status).toBe(200);
    expect(beforeDisable.body.data.length).toBeGreaterThanOrEqual(1);

    await callApi(app, 'PUT', '/api/v1/saas/companies/company-custom/modules', {
      headers: { Authorization: `Bearer ${platformToken}` },
      body: { moduleKey: 'tasks', isEnabled: false, reason: 'Disable tasks' },
    });

    const whileDisabled = await callApi(app, 'GET', '/api/v1/workspace/tasks', {
      headers: { Authorization: `Bearer ${customToken}` },
    });
    expect(whileDisabled.status).toBe(403);
    expect(whileDisabled.body.error.message).toBe('This module is not in your plan');

    await callApi(app, 'PUT', '/api/v1/saas/companies/company-custom/modules', {
      headers: { Authorization: `Bearer ${platformToken}` },
      body: { moduleKey: 'tasks', isEnabled: true, reason: 'Re-enable tasks' },
    });

    const afterReenable = await callApi(app, 'GET', '/api/v1/workspace/tasks', {
      headers: { Authorization: `Bearer ${customToken}` },
    });
    expect(afterReenable.status).toBe(200);
    expect(afterReenable.body.data.some((t: any) => t.title === 'Preserved SaaS Task')).toBe(true);

    // VRM Structures (company-a) keeps full access to all modules
    const vrmEnt = await callApi(app, 'GET', '/api/v1/saas/workspace/entitlements', {
      headers: { Authorization: `Bearer ${vrmToken}` },
    });
    expect(vrmEnt.status).toBe(200);
    expect(vrmEnt.body.data.isGrandfathered).toBe(true);
    expect(vrmEnt.body.data.enabledModules).toEqual(
      expect.arrayContaining(['whatsapp_crm', 'tracking', 'finance_claims', 'payroll', 'ai_chatbot'])
    );
  });

  it('Edit Plan safeguard: changing BASIC plan modules does NOT alter existing BASIC company unless applyToExistingCompanies=true', async () => {
    const beforeBasic = await callApi(app, 'GET', '/api/v1/saas/workspace/entitlements', {
      headers: { Authorization: `Bearer ${basicToken}` },
    });
    expect(beforeBasic.body.data.enabledModules).toContain('tasks');
    expect(beforeBasic.body.data.enabledModules).not.toContain('assets');

    // 1. Edit BASIC plan WITHOUT applyToExistingCompanies: remove tasks, add assets
    const editWithoutApply = await callApi(app, 'PUT', '/api/v1/saas/plans', {
      headers: { Authorization: `Bearer ${platformToken}` },
      body: {
        code: 'BASIC',
        name: 'Basic Plan',
        maxEmployees: 50,
        monthlyPrice: 999,
        annualPrice: 9990,
        defaultTrialDays: 3,
        defaultGraceDays: 7,
        isActive: true,
        moduleKeys: ['dashboard', 'employees', 'notifications', 'settings', 'leave', 'assets'],
        applyToExistingCompanies: false,
      },
    });
    expect(editWithoutApply.status).toBe(200);

    // Existing BASIC company must STILL have tasks and NOT assets!
    const afterWithoutApply = await callApi(app, 'GET', '/api/v1/saas/workspace/entitlements', {
      headers: { Authorization: `Bearer ${basicToken}` },
    });
    expect(afterWithoutApply.body.data.enabledModules).toContain('tasks');
    expect(afterWithoutApply.body.data.enabledModules).not.toContain('assets');

    // 2. Edit BASIC plan WITH applyToExistingCompanies=true -> now existing BASIC company updates!
    const editWithApply = await callApi(app, 'PUT', '/api/v1/saas/plans', {
      headers: { Authorization: `Bearer ${platformToken}` },
      body: {
        code: 'BASIC',
        name: 'Basic Plan',
        maxEmployees: 50,
        monthlyPrice: 999,
        annualPrice: 9990,
        defaultTrialDays: 3,
        defaultGraceDays: 7,
        isActive: true,
        moduleKeys: ['dashboard', 'employees', 'notifications', 'settings', 'leave', 'assets'],
        applyToExistingCompanies: true,
      },
    });
    expect(editWithApply.status).toBe(200);

    const afterWithApply = await callApi(app, 'GET', '/api/v1/saas/workspace/entitlements', {
      headers: { Authorization: `Bearer ${basicToken}` },
    });
    expect(afterWithApply.body.data.enabledModules).not.toContain('tasks');
    expect(afterWithApply.body.data.enabledModules).toContain('assets');

    // VRM Structures (company-a) remains completely untouched!
    const vrmStillIntact = await callApi(app, 'GET', '/api/v1/saas/workspace/entitlements', {
      headers: { Authorization: `Bearer ${vrmToken}` },
    });
    expect(vrmStillIntact.body.data.enabledModules).toContain('tasks');
    expect(vrmStillIntact.body.data.enabledModules).toContain('whatsapp_crm');
  });

  it('Plan impact preview lists affected companies and keeps per-company overrides untouched on Apply Yes', async () => {
    // 1. Add a company-specific override on company-basic: enable whatsapp_crm separately
    const overrideRes = await callApi(app, 'PUT', '/api/v1/saas/companies/company-basic/modules', {
      headers: { Authorization: `Bearer ${platformToken}` },
      body: {
        moduleKey: 'whatsapp_crm',
        isEnabled: true,
        reason: 'Special customer add-on',
      },
    });
    expect(overrideRes.status).toBe(200);

    // 2. Preview turning OFF leave on BASIC plan
    const previewRes = await callApi(app, 'POST', '/api/v1/saas/plans/BASIC/impact-preview', {
      headers: { Authorization: `Bearer ${platformToken}` },
      body: {
        moduleKeys: ['dashboard', 'employees', 'notifications', 'settings', 'assets'],
      },
    });
    expect(previewRes.status).toBe(200);
    const preview = previewRes.body.data;
    expect(preview.affectedCompaniesCount).toBe(1);
    expect(preview.vrmProtected).toBe(true);
    expect(preview.affectedCompanies.map((c: any) => c.companyId)).toEqual(['company-basic']);
    expect(preview.modulesTurningOff.some((m: any) => m.moduleKey === 'leave')).toBe(true);
    expect(preview.keptOverrides).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          companyId: 'company-basic',
          moduleKey: 'whatsapp_crm',
          isEnabled: true,
        }),
      ])
    );

    // 3. Apply YES to all companies on BASIC plan
    const applyRes = await callApi(app, 'PUT', '/api/v1/saas/plans', {
      headers: { Authorization: `Bearer ${platformToken}` },
      body: {
        code: 'BASIC',
        name: 'Basic Plan',
        maxEmployees: 50,
        monthlyPrice: 999,
        annualPrice: 9990,
        defaultTrialDays: 3,
        defaultGraceDays: 7,
        isActive: true,
        moduleKeys: ['dashboard', 'employees', 'notifications', 'settings', 'assets'],
        applyToExistingCompanies: true,
      },
    });
    expect(applyRes.status).toBe(200);
    expect(applyRes.body.data.propagationSummary).toEqual({
      appliedToExistingCompanies: true,
      updatedCompaniesCount: 1,
      keptOverridesCount: 1,
    });

    // company-basic loses leave (plan module), BUT KEEPS whatsapp_crm (per-company override)!
    const afterBasic = await callApi(app, 'GET', '/api/v1/saas/workspace/entitlements', {
      headers: { Authorization: `Bearer ${basicToken}` },
    });
    expect(afterBasic.body.data.enabledModules).not.toContain('leave');
    expect(afterBasic.body.data.enabledModules).toContain('whatsapp_crm');

    // VRM Structures (company-a) is NEVER changed!
    const afterVrm = await callApi(app, 'GET', '/api/v1/saas/workspace/entitlements', {
      headers: { Authorization: `Bearer ${vrmToken}` },
    });
    expect(afterVrm.body.data.enabledModules).toContain('leave');
    expect(afterVrm.body.data.enabledModules).toContain('whatsapp_crm');
  });

  it('Persistent Mobile Login Fix: refresh sessions use 365-day sliding TTL, 10-year ceiling, and 300s rotation grace window', async () => {
    expect(SLIDING_TTL_MS).toBe(365 * 24 * 60 * 60 * 1000);
    expect(ABSOLUTE_MAX_TTL_MS).toBe(10 * 365 * 24 * 60 * 60 * 1000);
    expect(ROTATION_GRACE_MS).toBe(300 * 1000);

    const created = await refreshSessionRepository.createSession({
      userId: '22222222-2222-4222-8222-000000000001',
      activeCompanyId: 'company-a',
      employeeCode: 'VRM-001',
      authMethod: 'password',
    });

    const daysUntilExpiry = Math.round((created.expiresAt.getTime() - Date.now()) / (24 * 60 * 60 * 1000));
    expect(daysUntilExpiry).toBeGreaterThanOrEqual(364);
    expect(daysUntilExpiry).toBeLessThanOrEqual(365);

    // First rotation succeeds
    const firstRot = await refreshSessionRepository.rotateSession(created.refreshToken);
    expect(firstRot.status).toBe('ROTATED');
    expect(firstRot.newRefreshToken).toBeTruthy();

    // Concurrent retry of old token within 300s grace window does NOT revoke session family
    const graceRetry = await refreshSessionRepository.rotateSession(created.refreshToken);
    expect(graceRetry.status).toBe('GRACE_REUSED');

    // New rotated token still works cleanly
    const secondRot = await refreshSessionRepository.rotateSession(firstRot.newRefreshToken!);
    expect(secondRot.status).toBe('ROTATED');
  });
});
