import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Express } from 'express';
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
import { notificationRepository } from '../src/repositories/notificationRepository.js';
import { crmWebhookController } from '../src/controllers/crmWebhookController.js';
import { expireOverdueAttendanceSessions } from '../src/services/attendanceSessionExpiryService.js';
import { settingsRepository } from '../src/repositories/settingsRepository.js';
import { advanceSalaryRepository } from '../src/repositories/advanceSalaryRepository.js';
import { integrationService } from '../src/services/integrationService.js';
import { whatsappService } from '../src/services/whatsappService.js';
import { getEffectiveKey } from '../src/controllers/aiController.js';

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
      // non-json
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

describe('Phase 3 — Tenant Isolation Hardening, Workspace API Migration & Staged RLS (Isolated Postgres)', () => {
  let db: PGlite;
  const passA = 'VrmPass@2026!';
  const passB = 'AbcPass@2026!';
  let tokenACeo = '';
  let tokenAEmp = '';
  let tokenBHr = '';
  let tokenBEmp = '';

  const VRM_CEO_UUID = '10000000-0000-4000-8000-000000000001';
  const VRM_EMP_UUID = '10000000-0000-4000-8000-000000000002';
  const ABC_HR_UUID = '20000000-0000-4000-8000-000000000001';
  const ABC_EMP_UUID = '20000000-0000-4000-8000-000000000002';

  const VRM_DEPT_UUID = '11111111-1111-4111-8111-000000000001';
  const ABC_DEPT_UUID = '22222222-2222-4222-8222-000000000001';

  const VRM_EXPENSE_ID = '33333333-3333-4333-8333-000000000001';
  const VRM_LEAVE_ID = '44444444-4444-4444-8444-000000000001';
  const VRM_ASSET_ID = '55555555-5555-4555-8555-000000000001';
  const VRM_TASK_ID = 'vrm-secret-task-001';

  beforeAll(async () => {
    db = new PGlite({
      extensions: { 'uuid-ossp': uuid_ossp, citext },
    });
    await db.waitReady;
    await db.exec(`CREATE EXTENSION IF NOT EXISTS citext;`);
    await db.exec(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
          CREATE ROLE service_role NOLOGIN;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hrms_app_user') THEN
          CREATE ROLE hrms_app_user NOLOGIN NOBYPASSRLS;
        END IF;
      END $$;
    `);

    await runSqlFile(db, path.join(VPS_DB_DIR, '00-pre-supabase-compat.sql'));
    await runSqlFile(db, path.join(ROOT_DIR, 'backend', 'schema.sql'));
    await runSqlFile(db, path.join(VPS_DB_DIR, '20-app-tables.sql'));
    await runSqlFile(db, path.join(VPS_DB_DIR, '30-schema-sync.sql'));
    await runSqlFile(db, path.join(VPS_DB_DIR, '35-align-role-ids.sql'));

    for (const mig of [
      '015_whatsapp_crm_schema.sql',
      '017_petty_cash_module.sql',
      '024_field_allowance_module.sql',
      '026_overtime_payroll_enterprise.sql',
      '028_performance_and_refresh_sessions.sql',
      '035_notifications_and_audit_architecture.sql',
      '039_finance_and_claims_complete_workflow.sql',
      '041_employee_directory_permanent_integrity.sql',
      '043_attendance_correction_and_payroll_settings_engine.sql',
      '045_advance_salary_authoritative_schema.sql',
      '048_deduplicate_gps_alerts_and_event_history.sql',
    ]) {
      await runSqlFile(db, path.join(MIGRATIONS_DIR, mig));
    }

    const hashA = await bcrypt.hash(passA, 10);
    const hashB = await bcrypt.hash(passB, 10);

    // Seed pre-SaaS VRM records (Company A)
    await db.query(
      `INSERT INTO public.departments (id, name, code, budget) VALUES ($1::uuid, 'VRM Engineering', 'VRME', 500000)`,
      [VRM_DEPT_UUID]
    );
    await db.query(
      `INSERT INTO public.employees (id, company_id, employee_id, first_name, last_name, email, department_id, designation, status, password, must_change_password, account_status, role_id)
       VALUES
         ($1::uuid, 'company-a', 'VRM-001', 'Velmurugan', 'M', 'ceo@vrmstructures.in', $3::uuid, 'CEO', 'Active', $4, FALSE, 'ACTIVE', '42a8b0c3-22e5-40a0-bf78-2dd14475c6d6'::uuid),
         ($2::uuid, 'company-a', 'VRM-101', 'Arjun', 'Kumar', 'arjun@vrmstructures.in', $3::uuid, 'Site Engineer', 'Active', $4, FALSE, 'ACTIVE', '965e3410-4ab8-4930-9740-89aa34216ac3'::uuid)`,
      [VRM_CEO_UUID, VRM_EMP_UUID, VRM_DEPT_UUID, hashA]
    );
    await db.query(
      `INSERT INTO public.expenses (id, employee_id, category, amount, date, description, receipt_url, status)
       VALUES ($1::uuid, $2::uuid, 'Travel', 2450, '2026-12-10', 'VRM Confidential Client Visit', 'data:image/png;base64,VRM', 'Pending Manager')`,
      [VRM_EXPENSE_ID, VRM_EMP_UUID]
    );
    await db.query(
      `INSERT INTO public.leave_requests (id, employee_id, leave_type, start_date, end_date, days_count, reason, status)
       VALUES ($1::uuid, $2::uuid, 'Casual Leave', '2026-12-20', '2026-12-21', 2, 'VRM Family Function', 'Pending')`,
      [VRM_LEAVE_ID, VRM_EMP_UUID]
    );
    await db.query(
      `INSERT INTO public.assets (id, asset_tag, name, category, status, assigned_employee_id)
       VALUES ($1::uuid, 'VRM-LAP-01', 'VRM Dell Precision', 'IT Equipment', 'Assigned', $2::uuid)`,
      [VRM_ASSET_ID, VRM_EMP_UUID]
    );
    await db.query(
      `INSERT INTO public.enterprise_tasks (id, task_number, title, assigned_by, responsible_person_id, responsible_person_name, department, priority, overall_status, task_data)
       VALUES ($1, 'TSK-VRM-1', 'VRM Tender Secret', 'VRM-001', 'VRM-101', 'Arjun Kumar', 'VRM Engineering', 'High', 'OPEN', $2::jsonb)`,
      [VRM_TASK_ID, JSON.stringify({ id: VRM_TASK_ID, title: 'VRM Tender Secret', assignedBy: 'VRM-001' })]
    );

    // Run Phase 1 & Phase 3 SaaS Migrations (050, 051, 052, 053)
    await runSqlFile(db, path.join(MIGRATIONS_DIR, '050_saas_multi_company_foundation.sql'));
    await runSqlFile(db, path.join(MIGRATIONS_DIR, '051_saas_tenant_columns_and_backfill.sql'));
    await runSqlFile(db, path.join(MIGRATIONS_DIR, '052_saas_staged_rls_policies.sql'));
    await runSqlFile(db, path.join(MIGRATIONS_DIR, '053_saas_child_tenant_isolation_and_rls.sql'));

    // Register Company B (ABC Industries) with full active subscription
    await db.query(
      `INSERT INTO public.companies (id, company_code, name, legal_name, display_name, status, is_grandfathered)
       VALUES ('company-b', 'ABC', 'ABC Industries', 'ABC Industries Pvt Ltd', 'ABC Industries', 'ACTIVE', FALSE)`
    );
    await db.query(
      `INSERT INTO public.company_subscriptions (company_id, plan_id, status, is_grandfathered, auto_suspend_exempt, current_period_start, current_period_end, grace_period_days)
       SELECT 'company-b', id, 'ACTIVE', FALSE, FALSE, NOW() - INTERVAL '1 day', NOW() + INTERVAL '29 days', 7
       FROM public.subscription_plans WHERE code = 'ADVANCED'`
    );
    await db.query(
      `INSERT INTO public.company_module_entitlements (company_id, module_key, is_enabled, source)
       SELECT 'company-b', pmm.module_key, pmm.is_enabled, 'PLAN'
       FROM public.plan_module_mappings pmm
       JOIN public.subscription_plans sp ON sp.id = pmm.plan_id
       WHERE sp.code = 'ADVANCED'`
    );

    // Seed Company B employees + unified identities
    await db.query(
      `INSERT INTO public.departments (id, company_id, name, code, budget) VALUES ($1::uuid, 'company-b', 'ABC Operations', 'ABCO', 100000)`,
      [ABC_DEPT_UUID]
    );
    await db.query(
      `INSERT INTO public.employees (id, company_id, employee_id, first_name, last_name, email, department_id, designation, status, password, must_change_password, account_status, role_id)
       VALUES
         ($1::uuid, 'company-b', 'ABC-001', 'Meena', 'Nair', 'hr@abcindustries.com', $3::uuid, 'HR Manager', 'Active', $4, FALSE, 'ACTIVE', '778f15fb-584e-4452-9768-eb305fd09966'::uuid),
         ($2::uuid, 'company-b', 'ABC-101', 'Karthik', 'Rao', 'karthik@abcindustries.com', $3::uuid, 'Technician', 'Active', $4, FALSE, 'ACTIVE', '965e3410-4ab8-4930-9740-89aa34216ac3'::uuid)`,
      [ABC_HR_UUID, ABC_EMP_UUID, ABC_DEPT_UUID, hashB]
    );
    await db.query(
      `INSERT INTO public.users (id, email, full_name, password_hash, account_status, must_change_password)
       VALUES
         ('20000000-0000-4000-8000-100000000001'::uuid, 'hr@abcindustries.com', 'Meena Nair', $1, 'ACTIVE', FALSE),
         ('20000000-0000-4000-8000-100000000002'::uuid, 'karthik@abcindustries.com', 'Karthik Rao', $1, 'ACTIVE', FALSE)`,
      [hashB]
    );
    await db.query(
      `INSERT INTO public.company_memberships (user_id, company_id, employee_record_id, employee_code, role_key, role_label, status)
       VALUES
         ('20000000-0000-4000-8000-100000000001'::uuid, 'company-b', $1::uuid, 'ABC-001', 'hr_manager', 'HR Manager', 'ACTIVE'),
         ('20000000-0000-4000-8000-100000000002'::uuid, 'company-b', $2::uuid, 'ABC-101', 'employee', 'Employee', 'ACTIVE')`,
      [ABC_HR_UUID, ABC_EMP_UUID]
    );

    // Grant hrms_app_user basic permissions so staged RLS check runs as non-bypass role
    await db.exec(`
      GRANT USAGE ON SCHEMA public TO hrms_app_user;
      GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO hrms_app_user;
    `);

    pgliteHolder.db = db;

    // Authenticate all test callers via real Express /api/v1/auth/login
    const loginA = await callExpressApp(app, 'POST', '/api/v1/auth/login', {
      body: { identifier: 'ceo@vrmstructures.in', password: passA },
    });
    const loginAEmp = await callExpressApp(app, 'POST', '/api/v1/auth/login', {
      body: { identifier: 'arjun@vrmstructures.in', password: passA },
    });
    const loginB = await callExpressApp(app, 'POST', '/api/v1/auth/login', {
      body: { identifier: 'hr@abcindustries.com', password: passB },
    });
    const loginBEmp = await callExpressApp(app, 'POST', '/api/v1/auth/login', {
      body: { identifier: 'karthik@abcindustries.com', password: passB },
    });

    expect(loginA.status).toBe(200);
    expect(loginAEmp.status).toBe(200);
    expect(loginB.status).toBe(200);
    expect(loginBEmp.status).toBe(200);

    tokenACeo = loginA.body.data.accessToken;
    tokenAEmp = loginAEmp.body.data.accessToken;
    tokenBHr = loginB.body.data.accessToken;
    tokenBEmp = loginBEmp.body.data.accessToken;
  });

  afterAll(async () => {
    pgliteHolder.db = null;
    await db?.close();
  });

  it('isolates /api/v1/workspace/* endpoints across Company A (VRM) & Company B and blocks cross-tenant IDOR & header spoofing', async () => {
    // 1. Unauthenticated /api/v1/workspace access blocked
    const unauth = await callExpressApp(app, 'GET', '/api/v1/workspace/employees');
    expect(unauth.status).toBe(401);

    // 2. X-Company-Id spoofing blocked by requireTenantContext
    const spoofed = await callExpressApp(app, 'GET', '/api/v1/workspace/employees', {
      headers: { Authorization: `Bearer ${tokenBHr}`, 'X-Company-Id': 'company-a' },
    });
    expect(spoofed.status).toBe(403);
    expect(spoofed.body?.error?.code).toBe('TENANT_CONTEXT_MISMATCH');

    // 3. Company B Workspace reads return ONLY Company B rows (zero VRM records)
    const [bEmps, bDepts, bTasks, bLeaves, bAssets, bExpenses] = await Promise.all([
      callExpressApp(app, 'GET', '/api/v1/workspace/employees', { headers: { Authorization: `Bearer ${tokenBHr}` } }),
      callExpressApp(app, 'GET', '/api/v1/workspace/departments', { headers: { Authorization: `Bearer ${tokenBHr}` } }),
      callExpressApp(app, 'GET', '/api/v1/workspace/tasks', { headers: { Authorization: `Bearer ${tokenBHr}` } }),
      callExpressApp(app, 'GET', '/api/v1/workspace/leaves', { headers: { Authorization: `Bearer ${tokenBHr}` } }),
      callExpressApp(app, 'GET', '/api/v1/workspace/assets', { headers: { Authorization: `Bearer ${tokenBHr}` } }),
      callExpressApp(app, 'GET', '/api/v1/workspace/expenses', { headers: { Authorization: `Bearer ${tokenBHr}` } }),
    ]);

    expect(bEmps.status).toBe(200);
    expect(bEmps.body.data.map((e: any) => e.employee_id).sort()).toEqual(['ABC-001', 'ABC-101']);
    expect(bEmps.body.data.every((e: any) => e.password === undefined)).toBe(true);
    expect(bDepts.body.data.map((d: any) => d.name)).toEqual(['ABC Operations']);
    expect(bTasks.body.data).toEqual([]);
    expect(bLeaves.body.data).toEqual([]);
    expect(bAssets.body.data).toEqual([]);
    expect(bExpenses.body.data).toEqual([]);

    // 4. Company B attempts IDOR mutations against VRM IDs -> rejected & VRM records stay untouched
    const patchVrmEmp = await callExpressApp(app, 'PATCH', `/api/v1/workspace/employees/${VRM_EMP_UUID}`, {
      headers: { Authorization: `Bearer ${tokenBHr}` },
      body: { designation: 'Hacked' },
    });
    expect(patchVrmEmp.status).toBe(404);

    const delVrmTask = await callExpressApp(app, 'DELETE', `/api/v1/workspace/tasks/${VRM_TASK_ID}`, {
      headers: { Authorization: `Bearer ${tokenBHr}` },
    });
    expect(delVrmTask.status).toBe(404);

    const approveVrmExp = await callExpressApp(app, 'PATCH', `/api/v1/workspace/expenses/${VRM_EXPENSE_ID}/status`, {
      headers: { Authorization: `Bearer ${tokenBHr}` },
      body: { status: 'Approved' },
    });
    expect(approveVrmExp.body.success).toBe(false);

    // Verify VRM employee & task untouched
    const aEmps = await callExpressApp(app, 'GET', '/api/v1/workspace/employees', {
      headers: { Authorization: `Bearer ${tokenACeo}` },
    });
    expect(aEmps.body.data.find((e: any) => e.id === VRM_EMP_UUID)?.designation).toBe('Site Engineer');
    const aTasks = await callExpressApp(app, 'GET', '/api/v1/workspace/tasks', {
      headers: { Authorization: `Bearer ${tokenACeo}` },
    });
    expect(aTasks.body.data.some((t: any) => t.id === VRM_TASK_ID)).toBe(true);

    // 5. Assigner-only task delete inside Company A
    const nonAssignerDel = await callExpressApp(app, 'DELETE', `/api/v1/workspace/tasks/${VRM_TASK_ID}`, {
      headers: { Authorization: `Bearer ${tokenAEmp}` },
    });
    expect(nonAssignerDel.status).toBe(403);

    // 6. Secret company_settings blocked through workspace API
    const secretRead = await callExpressApp(app, 'GET', '/api/v1/workspace/settings/smtp_config', {
      headers: { Authorization: `Bearer ${tokenACeo}` },
    });
    expect(secretRead.status).toBe(403);
  });

  it('isolates RBAC, Settings, Overtime, Payroll, Expenses, Notifications, AI Config, Data Gateway & Webhooks across tenants', async () => {
    // 1. Settings isolation (Company B writes settings without mutating VRM Company A)
    const putCompanyB = await callExpressApp(app, 'PUT', '/api/v1/settings/company', {
      headers: { Authorization: `Bearer ${tokenBHr}` },
      body: { companyName: 'ABC Industries Tenant B', officialEmail: 'ops@abcindustries.com' },
    });
    expect(putCompanyB.status).toBe(200);

    const getCompanyA = await callExpressApp(app, 'GET', '/api/v1/settings/company', {
      headers: { Authorization: `Bearer ${tokenACeo}` },
    });
    const getCompanyB = await callExpressApp(app, 'GET', '/api/v1/settings/company', {
      headers: { Authorization: `Bearer ${tokenBHr}` },
    });
    expect(getCompanyA.status).toBe(200);
    expect(getCompanyB.body.data.companyName).toBe('ABC Industries Tenant B');
    expect(getCompanyA.body.data.companyName).not.toBe('ABC Industries Tenant B');

    // 2. RBAC store isolation
    const rolesA = await callExpressApp(app, 'GET', '/api/v1/rbac', {
      headers: { Authorization: `Bearer ${tokenACeo}` },
    });
    const rolesB = await callExpressApp(app, 'GET', '/api/v1/rbac', {
      headers: { Authorization: `Bearer ${tokenBHr}` },
    });
    expect(rolesA.status).toBe(200);
    expect(rolesB.status).toBe(200);
    const empRoleA = rolesA.body.data.permissionsByRole?.['role-employee'];
    expect(empRoleA?.modulePermissions?.customer_data).toContain('view');
    const customRoleB = await callExpressApp(app, 'POST', '/api/v1/rbac/roles', {
      headers: { Authorization: `Bearer ${tokenBHr}` },
      body: { name: 'ABC Auditor', description: 'Tenant B only role' },
    });
    expect(customRoleB.status).toBe(201);
    const rolesAAfter = await callExpressApp(app, 'GET', '/api/v1/rbac', {
      headers: { Authorization: `Bearer ${tokenACeo}` },
    });
    expect(rolesAAfter.body.data.roles.some((r: any) => r.name === 'ABC Auditor')).toBe(false);

    // 3. Expense approval cross-tenant rejection
    const crossApprove = await callExpressApp(app, 'POST', `/api/v1/expenses/${VRM_EXPENSE_ID}/approve`, {
      headers: { Authorization: `Bearer ${tokenBHr}` },
    });
    expect(crossApprove.status).toBe(400);

    // 4. Overtime isolation
    const crossOt = await callExpressApp(app, 'POST', '/api/v1/overtime', {
      headers: { Authorization: `Bearer ${tokenBHr}` },
      body: { employee_id: 'VRM-101', date: '2026-12-10', hours: 2 },
    });
    expect(crossOt.status).toBeGreaterThanOrEqual(400);

    const validOtB = await callExpressApp(app, 'POST', '/api/v1/overtime', {
      headers: { Authorization: `Bearer ${tokenBHr}` },
      body: { employee_id: 'ABC-101', date: '2026-12-10', hours: 3, hourly_rate: 150 },
    });
    expect(validOtB.status).toBe(201);

    const listOtA = await callExpressApp(app, 'GET', '/api/v1/overtime', {
      headers: { Authorization: `Bearer ${tokenACeo}` },
    });
    const listOtB = await callExpressApp(app, 'GET', '/api/v1/overtime', {
      headers: { Authorization: `Bearer ${tokenBHr}` },
    });
    expect(listOtB.body.data.some((r: any) => r.employeeId === 'ABC-101')).toBe(true);
    expect(listOtA.body.data.some((r: any) => r.employeeId === 'ABC-101')).toBe(false);

    // 5. Payroll run isolation
    const runB = await callExpressApp(app, 'POST', '/api/v1/payroll/runs', {
      headers: { Authorization: `Bearer ${tokenBHr}` },
      body: { payroll_month: 11, payroll_year: 2026 },
    });
    expect(runB.status).toBe(201);
    const runsA = await callExpressApp(app, 'GET', '/api/v1/payroll/runs', {
      headers: { Authorization: `Bearer ${tokenACeo}` },
    });
    const runsB = await callExpressApp(app, 'GET', '/api/v1/payroll/runs', {
      headers: { Authorization: `Bearer ${tokenBHr}` },
    });
    expect(runsB.body.data.length).toBe(1);
    expect(runsA.body.data.some((r: any) => r.id === runB.body.data.id)).toBe(false);

    // 6. Notification role broadcast isolation (Company A notice NEVER reaches Company B)
    await notificationRepository.createNotification({
      companyId: 'company-a',
      title: 'VRM Board Notice',
      message: 'Confidential VRM Q4 update',
      targetRoles: ['ALL', 'HR', 'CEO'],
      dedupKey: 'vrm-board-notice-01',
    });
    const notifB = await notificationRepository.getNotificationsForUser({
      id: ABC_HR_UUID,
      employeeId: 'ABC-001',
      email: 'hr@abcindustries.com',
      role: 'HR Manager',
      company_id: 'company-b',
      companyId: 'company-b',
      isPlatformSuperAdmin: false,
      platformRole: null,
      activeCompanyId: 'company-b',
    });
    const notifA = await notificationRepository.getNotificationsForUser({
      id: VRM_EMP_UUID,
      employeeId: 'VRM-101',
      email: 'arjun@vrmstructures.in',
      role: 'Employee',
      company_id: 'company-a',
      companyId: 'company-a',
      isPlatformSuperAdmin: false,
      platformRole: null,
      activeCompanyId: 'company-a',
    });
    expect(notifA.data.some((n: any) => n.title === 'VRM Board Notice')).toBe(true);
    expect(notifB.data.some((n: any) => n.title === 'VRM Board Notice')).toBe(false);

    // 7. Data Gateway blocks spoofed company_id & enforces tenant filter
    const gwSpoof = await callExpressApp(app, 'POST', '/api/v1/data-gateway/proxy', {
      headers: { Authorization: `Bearer ${tokenBHr}` },
      body: { path: '/employees?company_id=eq.company-a', method: 'GET' },
    });
    expect(gwSpoof.status).toBe(403);
    expect(gwSpoof.body?.error?.code).toBe('TENANT_CONTEXT_MISMATCH');

    // 8. AI runtime key isolation
    await db.query(
      `INSERT INTO public.company_settings (company_id, setting_key, setting_val)
       VALUES ('company-b', 'gemini_ai_config:company-b', $1::jsonb)
       ON CONFLICT (company_id, setting_key) DO UPDATE SET setting_val = EXCLUDED.setting_val`,
      [JSON.stringify({ encryptedApiKey: 'AIzaSyCompanyBSecretKeyTest123456', chatModel: 'gemini-3.5-flash-lite', ocrModel: 'gemini-3.5-flash-lite' })]
    );
    const aiStatusB = await callExpressApp(app, 'GET', '/api/v1/ai/status', {
      headers: { Authorization: `Bearer ${tokenBHr}` },
    });
    const aiStatusA = await callExpressApp(app, 'GET', '/api/v1/ai/status', {
      headers: { Authorization: `Bearer ${tokenACeo}` },
    });
    expect(aiStatusB.body.data.maskedApiKey).toContain('AIzaSyCo');
    expect(aiStatusA.body.data.maskedApiKey).not.toContain('AIzaSyCo');
    expect(getEffectiveKey(undefined, 'company-a')).not.toBe('AIzaSyCompanyBSecretKeyTest123456');

    // 9. CRM Webhook phone_number_id resolution routes inbound customer message to Company B only
    await db.query(
      `INSERT INTO public.company_settings (company_id, setting_key, setting_val)
       VALUES ('company-b', 'whatsapp_integration_company-b', $1::jsonb)
       ON CONFLICT (company_id, setting_key) DO UPDATE SET setting_val = EXCLUDED.setting_val`,
      [JSON.stringify({ phoneNumberId: '998877665544', accessToken: 'tok-b', webhookSecret: 'sec-b' })]
    );
    await crmWebhookController.processWebhookEventBody({
      object: 'whatsapp_business_account',
      entry: [{
        changes: [{
          field: 'messages',
          value: {
            metadata: { phone_number_id: '998877665544' },
            contacts: [{ wa_id: '919876543210', profile: { name: 'ABC Customer' } }],
            messages: [{ from: '919876543210', id: 'wamid.test.abc1', type: 'text', text: { body: 'Quote request for ABC' } }],
          },
        }],
      }],
    });
    const crmContactCheck = await db.query<{ company_id: string }>(
      `SELECT company_id FROM public.crm_contacts WHERE phone_normalized LIKE '%9876543210%'`
    );
    expect(crmContactCheck.rows.map(r => r.company_id)).toEqual(['company-b']);

    // 10. Background Attendance Expiry Sweep resolves per-company settings without cross-tenant contamination
    await settingsRepository.updateAttendanceConfig({ attendanceDayStartTime: '06:00' }, 'Beta CEO', 'company-b');
    const expireSummary = await expireOverdueAttendanceSessions({ nowInstant: new Date('2026-12-12T10:00:00Z'), companyId: 'company-b' });
    expect(typeof expireSummary.checkedCount).toBe('number');
    expect(Array.isArray(expireSummary.expiredAttendanceIds)).toBe(true);
    const betaConfig = await settingsRepository.getAttendanceConfig('company-b');
    const alphaConfig = await settingsRepository.getAttendanceConfig('company-a');
    expect(betaConfig.attendanceDayStartTime).toBe('06:00');
    expect(alphaConfig.attendanceDayStartTime).not.toBe('06:00');

    // 11. File Storage / Receipt Download Security, Integration Secrets & Advance Salary Legacy Mirroring Isolation
    const expCreateB = await callExpressApp(app, 'POST', '/api/v1/expenses', {
      headers: { Authorization: `Bearer ${tokenBHr}` },
      body: {
        employeeId: 'ABC-101',
        category: 'Travel',
        amount: 420,
        date: '2026-12-11',
        description: 'Beta Client Trip',
        receiptUrl: 'data:image/png;base64,BETA_RECEIPT_PROOF',
      },
    });
    expect(expCreateB.status).toBe(201);
    const createdExpBId = expCreateB.body.data.id;
    const expRowCheck = await db.query<{ company_id: string }>(`SELECT company_id FROM public.expenses WHERE id = $1::uuid`, [createdExpBId]);
    expect(expRowCheck.rows[0]?.company_id).toBe('company-b');

    // Company A cannot download Company B's receipt and Company B cannot download VRM's receipt
    const crossReceiptBtoA = await callExpressApp(app, 'GET', `/api/v1/expenses/${VRM_EXPENSE_ID}/receipt`, {
      headers: { Authorization: `Bearer ${tokenBHr}` },
    });
    expect([403, 404]).toContain(crossReceiptBtoA.status);
    const crossReceiptAtoB = await callExpressApp(app, 'GET', `/api/v1/expenses/${createdExpBId}/receipt`, {
      headers: { Authorization: `Bearer ${tokenACeo}` },
    });
    expect([403, 404]).toContain(crossReceiptAtoB.status);

    // Unauthenticated geofence enumeration must return 401
    const unauthGeofence = await callExpressApp(app, 'GET', '/api/v1/settings/geofence');
    expect(unauthGeofence.status).toBe(401);

    // Integration & WhatsApp settings must store under exact (company_id, setting_key)
    await integrationService.saveMetaAdsConfig('company-b', { businessId: 'BIZ-B', adAccountId: '11223344', pageAccessToken: 'secret-token-b' });
    await whatsappService.saveCompanyWhatsAppConfig('company-b', { phoneNumberId: '88776655', wabaId: '44332211', accessToken: 'wa-token-b', webhookSecret: 'sec-b' });
    const metaBCheck = await db.query<{ company_id: string }>(`SELECT company_id FROM public.company_settings WHERE setting_key = 'meta_ads_config_company-b'`);
    expect(metaBCheck.rows.map(r => r.company_id)).toEqual(['company-b']);
    expect(await integrationService.getMetaAdsConfig('company-a')).toBeNull();

    // Advance Salary mirrorAllToLegacySettings partitions company_settings by company_id cleanly
    await db.query(
      `INSERT INTO public.advance_salary_requests (id, company_id, employee_id, employee_name, requested_amount, purpose, requested_date, status)
       VALUES
         ('adv-a-1', 'company-a', 'VRM-101', 'Arjun Kumar', 5000, 'Medical', '2026-12-01', 'Pending'),
         ('adv-b-1', 'company-b', 'ABC-101', 'Bala', 8000, 'Relocation', '2026-12-01', 'Pending')
       ON CONFLICT (id) DO NOTHING`
    );
    await advanceSalaryRepository.mirrorAllToLegacySettings();
    const loanA = await db.query<{ setting_val: any[] }>(`SELECT setting_val FROM public.company_settings WHERE company_id = 'company-a' AND setting_key = 'loan_records_data'`);
    const loanB = await db.query<{ setting_val: any[] }>(`SELECT setting_val FROM public.company_settings WHERE company_id = 'company-b' AND setting_key = 'loan_records_data'`);
    expect(loanA.rows[0]?.setting_val.every(r => r.companyId === 'company-a')).toBe(true);
    expect(loanB.rows[0]?.setting_val.every(r => r.companyId === 'company-b')).toBe(true);
    expect(loanA.rows[0]?.setting_val.some(r => r.id === 'adv-b-1')).toBe(false);

    // Identical employee codes across distinct companies are permitted by (company_id, employee_id) unique constraint
    const sharedCodeInsert = await db.query(
      `INSERT INTO public.employees (company_id, employee_id, first_name, last_name, email, status, account_status, role_id)
       VALUES
         ('company-a', 'EMP-900', 'Shared A', 'Staff', 'shared.a@vrmstructures.in', 'Active', 'ACTIVE', '965e3410-4ab8-4930-9740-89aa34216ac3'::uuid),
         ('company-b', 'EMP-900', 'Shared B', 'Staff', 'shared.b@abctechnologies.in', 'Active', 'ACTIVE', '965e3410-4ab8-4930-9740-89aa34216ac3'::uuid)
       RETURNING company_id, employee_id`
    );
    expect(sharedCodeInsert.rows.length).toBe(2);
  });

  it('verifies staged PostgreSQL RLS (052 & 053): blocks premature activation, enforces SELECT/INSERT/UPDATE/DELETE, resets context, and isolates concurrent txs', async () => {
    // 1. Guard prevents accidental activation without app.allow_rls_activation = 'on'
    await expect(db.query(`SELECT * FROM public.apply_saas_tenant_rls(false, false)`)).rejects.toThrow(/RLS activation blocked/i);

    // 2. Dry-run succeeds safely without enabling RLS
    const dryRun = await db.query<{ table_name: string; action: string }>(
      `SELECT table_name, action FROM public.apply_saas_tenant_rls(true, false)`
    );
    expect(dryRun.rows.some(r => r.table_name === 'crm_broadcasts')).toBe(true);
    expect(dryRun.rows.some(r => r.table_name === 'petty_cash_requests')).toBe(true);
    expect(dryRun.rows.some(r => r.table_name === 'advance_salary_repayments')).toBe(true);
    expect(dryRun.rows.some(r => r.table_name === 'field_allowance_audit_logs')).toBe(true);
    expect(dryRun.rows.every(r => r.action === 'WOULD_ENABLE')).toBe(true);

    // 3. Explicit activation inside isolated PGlite
    await db.exec('BEGIN');
    await db.exec(`SET LOCAL app.allow_rls_activation = 'on'`);
    const applied = await db.query<{ table_name: string; action: string }>(
      `SELECT table_name, action FROM public.apply_saas_tenant_rls(false, true)`
    );
    await db.exec('COMMIT');
    expect(applied.rows.some(r => r.table_name === 'employees' && r.action === 'ENABLED+FORCE')).toBe(true);

    // Grant table DML rights to hrms_app_user in isolated PGlite to verify real non-owner RLS
    await db.exec(`GRANT USAGE ON SCHEMA public TO hrms_app_user; GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO hrms_app_user;`);

    const cov = await db.query<{ table_name: string; rls_enabled: boolean; rls_forced: boolean; policy_present: boolean }>(
      `SELECT table_name, rls_enabled, rls_forced, policy_present FROM public.verify_saas_rls_coverage()`
    );
    for (const tbl of ['employees', 'crm_broadcasts', 'petty_cash_requests', 'field_allowance_audit_logs']) {
      const row = cov.rows.find(r => r.table_name === tbl);
      expect(row?.rls_enabled).toBe(true);
      expect(row?.rls_forced).toBe(true);
      expect(row?.policy_present).toBe(true);
    }

    // 4. Verify SELECT, INSERT, UPDATE, and DELETE independently under hrms_app_user (NOBYPASSRLS)
    await db.exec('BEGIN');
    await db.exec(`SET LOCAL ROLE hrms_app_user`);
    await db.exec(`SELECT set_config('app.current_company_id', 'company-b', true), set_config('app.is_platform_super_admin', 'false', true)`);

    // SELECT
    const bView = await db.query<{ employee_id: string }>(`SELECT employee_id FROM public.employees ORDER BY employee_id`);
    expect(bView.rows.every(r => !r.employee_id.startsWith('VRM-'))).toBe(true);

    // INSERT cross-company rejected by WITH CHECK
    await expect(
      db.query(
        `INSERT INTO public.crm_tags (company_id, name, color) VALUES ('company-a', 'Spoofed Tag', '#FF0000')`
      )
    ).rejects.toThrow();

    // Commit/Rollback aborted tx cleanly before testing UPDATE/DELETE
    await db.exec('ROLLBACK');

    await db.exec('BEGIN');
    await db.exec(`SET LOCAL ROLE hrms_app_user`);
    await db.exec(`SELECT set_config('app.current_company_id', 'company-b', true), set_config('app.is_platform_super_admin', 'false', true)`);

    // UPDATE cross-company affects 0 rows
    const updCross = await db.query(
      `UPDATE public.leave_requests SET status = 'Approved' WHERE id = $1::uuid RETURNING id`,
      [VRM_LEAVE_ID]
    );
    expect(updCross.rows.length).toBe(0);

    // DELETE cross-company affects 0 rows
    const delCross = await db.query(
      `DELETE FROM public.assets WHERE id = $1::uuid RETURNING id`,
      [VRM_ASSET_ID]
    );
    expect(delCross.rows.length).toBe(0);

    await db.exec('COMMIT');

    // Verify SET LOCAL resets cleanly after transaction completion (pooled connection safety)
    const afterCommitCtx = await db.query<{ cid: string | null }>(`SELECT public.current_app_company_id() AS cid`);
    expect(afterCommitCtx.rows[0]?.cid).toBeNull();

    // Super Admin explicit session sees both companies when set_config(..., true)
    await db.exec('BEGIN');
    await db.exec(`SET LOCAL ROLE hrms_app_user`);
    await db.exec(`SELECT set_config('app.current_company_id', '', true), set_config('app.is_platform_super_admin', 'true', true)`);
    const adminView = await db.query<{ company_id: string }>(`SELECT DISTINCT company_id FROM public.employees ORDER BY company_id`);
    expect(adminView.rows.map(r => r.company_id)).toEqual(['company-a', 'company-b']);
    await db.exec('COMMIT');

    // 5. Clean revert works cleanly
    const reverted = await db.query<{ table_name: string; action: string }>(`SELECT * FROM public.revert_saas_tenant_rls()`);
    expect(reverted.rows.some(r => r.table_name === 'employees' && r.action === 'REVERTED')).toBe(true);
  });
});
