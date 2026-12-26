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
import { runCallTrackingRetentionCheck } from '../src/services/callTrackingRetentionService.js';

async function runSqlFile(db: PGlite, filePath: string) {
  let sql = fs.readFileSync(filePath, 'utf8');
  sql = sql.replace(/CREATE EXTENSION IF NOT EXISTS "pgcrypto";/gi, '');
  sql = sql.replace(/CREATE EXTENSION IF NOT EXISTS pgcrypto;/gi, '');
  await db.exec(sql);
}

async function createIsolatedDbCopy(): Promise<PGlite> {
  const db = new PGlite({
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
  await runSqlFile(db, path.join(MIGRATIONS_DIR, '015_whatsapp_crm_schema.sql'));
  await runSqlFile(db, path.join(MIGRATIONS_DIR, '024_field_allowance_module.sql'));
  await runSqlFile(db, path.join(MIGRATIONS_DIR, '028_performance_and_refresh_sessions.sql'));
  await runSqlFile(db, path.join(MIGRATIONS_DIR, '035_notifications_and_audit_architecture.sql'));
  await runSqlFile(db, path.join(MIGRATIONS_DIR, '039_finance_and_claims_complete_workflow.sql'));
  await runSqlFile(db, path.join(MIGRATIONS_DIR, '041_employee_directory_permanent_integrity.sql'));
  return db;
}

async function callApi(
  expressApp: express.Express,
  method: string,
  urlPath: string,
  options?: { body?: unknown; headers?: Record<string, string>; rawBinary?: boolean }
): Promise<{ status: number; body: any; rawBuffer?: Buffer; headers: Headers }> {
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
    if (options?.rawBinary) {
      const ab = await res.arrayBuffer();
      return { status: res.status, body: null, rawBuffer: Buffer.from(ab), headers: res.headers };
    }
    const text = await res.text();
    let parsed: any = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      // plain text fallback
    }
    return { status: res.status, body: parsed, headers: res.headers };
  } finally {
    await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
  }
}

describe('Call Tracking Step 1: Migration 060, VRM Safety, Consent Gap, Phone-Reset Dedupe, Roles, Isolation & Dry-Run Retention', () => {
  let db: PGlite;
  const pw = 'CallTrackPass@2026!';

  let platformToken = '';
  let vrmCeoToken = '';
  let vrmHrToken = '';
  let vrmMgrToken = '';
  let vrmEmpTeamToken = '';
  let vrmEmpOtherToken = '';
  let compBCeoToken = '';
  let compBEmpToken = '';

  const VRM_CEO_UUID = '22222222-2222-4222-8222-000000000001';
  const VRM_HR_UUID = '22222222-2222-4222-8222-000000000002';
  const VRM_MGR_UUID = '22222222-2222-4222-8222-000000000003';
  const VRM_TEAM_EMP_UUID = '22222222-2222-4222-8222-000000000004';
  const VRM_OTHER_EMP_UUID = '22222222-2222-4222-8222-000000000005';
  const COMP_B_CEO_UUID = '33333333-3333-4333-8333-000000000001';
  const COMP_B_EMP_UUID = '33333333-3333-4333-8333-000000000002';

  let vrmLeadId = '';
  let compBLeadId = '';
  let vrmTeamCallId = '';
  let vrmOtherCallId = '';
  let compBCallId = '';

  beforeAll(async () => {
    db = await createIsolatedDbCopy();
    const hash = await bcrypt.hash(pw, 10);

    // Seed VRM Structures ('company-a') employees BEFORE SaaS migrations
    await db.query(
      `INSERT INTO public.departments (id, name, code, budget) VALUES
         ('11111111-1111-4111-8111-000000000001'::uuid, 'Management', 'MGMT', 0),
         ('11111111-1111-4111-8111-000000000002'::uuid, 'Sales', 'SLS', 0)`
    );

    await db.query(
      `INSERT INTO public.employees
         (id, employee_id, first_name, last_name, email, department_id, designation, status, password, must_change_password, account_status, role_id, reporting_manager_id)
       VALUES
         ($1::uuid, 'VRM-001', 'Velmurugan', 'M', 'vrm.ceo@vrm.local', '11111111-1111-4111-8111-000000000001'::uuid, 'CEO', 'Active', $6, FALSE, 'ACTIVE', '42a8b0c3-22e5-40a0-bf78-2dd14475c6d6'::uuid, NULL),
         ($2::uuid, 'VRM-002', 'Priya', 'HR', 'vrm.hr@vrm.local', '11111111-1111-4111-8111-000000000001'::uuid, 'HR Manager', 'Active', $6, FALSE, 'ACTIVE', '778f15fb-584e-4452-9768-eb305fd09966'::uuid, $1::uuid),
         ($3::uuid, 'VRM-003', 'Karthik', 'Manager', 'vrm.mgr@vrm.local', '11111111-1111-4111-8111-000000000002'::uuid, 'Sales Manager', 'Active', $6, FALSE, 'ACTIVE', 'eba38dd1-c2c8-4ca9-9cb4-e64292100d09'::uuid, $1::uuid),
         ($4::uuid, 'VRM-004', 'Arun', 'Sales', 'vrm.team@vrm.local', '11111111-1111-4111-8111-000000000002'::uuid, 'Sales Executive', 'Active', $6, FALSE, 'ACTIVE', '965e3410-4ab8-4930-9740-89aa34216ac3'::uuid, $3::uuid),
         ($5::uuid, 'VRM-005', 'Divya', 'Other', 'vrm.other@vrm.local', '11111111-1111-4111-8111-000000000002'::uuid, 'Field Executive', 'Active', $6, FALSE, 'ACTIVE', '965e3410-4ab8-4930-9740-89aa34216ac3'::uuid, $1::uuid)`,
      [VRM_CEO_UUID, VRM_HR_UUID, VRM_MGR_UUID, VRM_TEAM_EMP_UUID, VRM_OTHER_EMP_UUID, hash]
    );

    // Apply SaaS + Dynamic Statutory + Call Tracking 060 migrations in exact order
    await runSqlFile(db, path.join(MIGRATIONS_DIR, '050_saas_multi_company_foundation.sql'));
    await runSqlFile(db, path.join(MIGRATIONS_DIR, '051_saas_tenant_columns_and_backfill.sql'));
    await runSqlFile(db, path.join(MIGRATIONS_DIR, '052_saas_staged_rls_policies.sql'));
    await runSqlFile(db, path.join(MIGRATIONS_DIR, '053_saas_child_tenant_isolation_and_rls.sql'));
    await runSqlFile(db, path.join(MIGRATIONS_DIR, '054_saas_phase4_subscription_engine.sql'));
    await runSqlFile(db, path.join(MIGRATIONS_DIR, '055_saas_canonical_hrms_modules_and_integrations.sql'));
    await runSqlFile(db, path.join(MIGRATIONS_DIR, '057_saas_portal_redesign_and_security.sql'));
    await runSqlFile(db, path.join(MIGRATIONS_DIR, '058_saas_complete_rls_and_invites.sql'));
    await runSqlFile(db, path.join(MIGRATIONS_DIR, '059_dynamic_statutory_payroll_settings.sql'));
    await runSqlFile(db, path.join(MIGRATIONS_DIR, '060_call_tracking_module.sql'));
    // Idempotency check: re-running 060 a second time must succeed cleanly
    await runSqlFile(db, path.join(MIGRATIONS_DIR, '060_call_tracking_module.sql'));

    // Platform Super Admin
    await db.query(
      `INSERT INTO public.users (id, email, full_name, password_hash, is_platform_super_admin, platform_role, account_status, must_change_password)
       VALUES ('99999999-9999-4999-8999-000000000001'::uuid, 'platform@businz.local', 'BUSINZ Owner', $1, TRUE, 'PLATFORM_SUPER_ADMIN', 'ACTIVE', FALSE)`,
      [hash]
    );

    // Company B (on ADVANCED plan — Call Tracking MUST still be OFF by default!)
    await db.query(
      `INSERT INTO public.companies (id, company_code, name, legal_name, display_name, status, is_grandfathered)
       VALUES ('company-b', 'CMPB', 'Company B Pvt Ltd', 'Company B Pvt Ltd', 'Company B', 'ACTIVE', FALSE)`
    );
    await db.query(
      `INSERT INTO public.departments (id, company_id, name, code, budget) VALUES
         ('33333333-3333-4333-8333-000000000010'::uuid, 'company-b', 'Sales B', 'SLSB', 0)`
    );
    await db.query(
      `INSERT INTO public.employees
         (id, company_id, employee_id, first_name, last_name, email, department_id, designation, status, password, must_change_password, account_status, role_id)
       VALUES
         ($1::uuid, 'company-b', 'B-001', 'Bala', 'CEO', 'ceo@companyb.local', '33333333-3333-4333-8333-000000000010'::uuid, 'CEO', 'Active', $3, FALSE, 'ACTIVE', '42a8b0c3-22e5-40a0-bf78-2dd14475c6d6'::uuid),
         ($2::uuid, 'company-b', 'B-002', 'Babu', 'Rep', 'rep@companyb.local', '33333333-3333-4333-8333-000000000010'::uuid, 'Sales Rep', 'Active', $3, FALSE, 'ACTIVE', '965e3410-4ab8-4930-9740-89aa34216ac3'::uuid)`,
      [COMP_B_CEO_UUID, COMP_B_EMP_UUID, hash]
    );
    await db.query(
      `INSERT INTO public.users (id, email, full_name, password_hash, is_platform_super_admin, account_status, must_change_password)
       VALUES
         ('33333333-3333-4333-8333-000000000101'::uuid, 'ceo@companyb.local', 'Bala CEO', $1, FALSE, 'ACTIVE', FALSE),
         ('33333333-3333-4333-8333-000000000102'::uuid, 'rep@companyb.local', 'Babu Rep', $1, FALSE, 'ACTIVE', FALSE)`,
      [hash]
    );
    await db.query(
      `INSERT INTO public.company_memberships (user_id, company_id, employee_record_id, employee_code, role_key, role_label, status, is_billing_admin, is_default)
       VALUES
         ('33333333-3333-4333-8333-000000000101'::uuid, 'company-b', $1::uuid, 'B-001', 'ceo', 'CEO', 'ACTIVE', TRUE, TRUE),
         ('33333333-3333-4333-8333-000000000102'::uuid, 'company-b', $2::uuid, 'B-002', 'employee', 'Employee', 'ACTIVE', FALSE, TRUE)`,
      [COMP_B_CEO_UUID, COMP_B_EMP_UUID]
    );

    // Seed matching WhatsApp CRM lead in BOTH Company A and Company B with the SAME Indian phone
    const leadARes = await db.query<{ id: string }>(
      `INSERT INTO public.crm_contacts (company_id, phone, name, company_name, category, source_type, consent_status)
       VALUES ('company-a', '+91 98765 43210', 'Ramesh VRM Lead', 'Apex Builders', 'Customers', 'MANUAL', 'Opted In')
       RETURNING id`
    );
    vrmLeadId = String(leadARes.rows[0].id);

    const leadBRes = await db.query<{ id: string }>(
      `INSERT INTO public.crm_contacts (company_id, phone, name, company_name, category, source_type, consent_status)
       VALUES ('company-b', '9876543210', 'Ramesh CompanyB Lead', 'Beta Corp', 'Customers', 'MANUAL', 'Opted In')
       RETURNING id`
    );
    compBLeadId = String(leadBRes.rows[0].id);

    pgliteHolder.db = db;

    const loginAs = async (identifier: string) => {
      const res = await callApi(app, 'POST', '/api/v1/auth/login', {
        body: { identifier, password: pw },
      });
      expect(res.status).toBe(200);
      return String(res.body.data.accessToken);
    };

    platformToken = await loginAs('platform@businz.local');

    // Assign Company B to ADVANCED plan
    const planRes = await callApi(app, 'POST', '/api/v1/saas/companies/company-b/plan', {
      headers: { Authorization: `Bearer ${platformToken}` },
      body: { planCode: 'ADVANCED', billingCycle: 'MONTHLY' },
    });
    expect(planRes.status).toBe(200);

    tenantRepository.invalidateEntitlementCache();
    authRepository.invalidateUserCache();

    vrmCeoToken = await loginAs('vrm.ceo@vrm.local');
    vrmHrToken = await loginAs('vrm.hr@vrm.local');
    vrmMgrToken = await loginAs('vrm.mgr@vrm.local');
    vrmEmpTeamToken = await loginAs('vrm.team@vrm.local');
    vrmEmpOtherToken = await loginAs('vrm.other@vrm.local');
    compBCeoToken = await loginAs('ceo@companyb.local');
    compBEmpToken = await loginAs('rep@companyb.local');
  }, 60_000);

  afterAll(async () => {
    pgliteHolder.db = null;
    if (db) await db.close();
  });

  // ==========================================================================
  // 1. MIGRATION 060 RLS + ROLLBACK SAFETY
  // ==========================================================================
  it('enables and forces RLS on all 6 new Call Tracking tables', async () => {
    const res = await db.query<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      `SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public'
         AND c.relname IN ('call_devices','call_consents','call_logs','call_notes','call_settings','call_export_logs')
       ORDER BY c.relname`
    );
    expect(res.rows.length).toBe(6);
    for (const row of res.rows) {
      expect(row.relrowsecurity).toBe(true);
      expect(row.relforcerowsecurity).toBe(true);
    }
  });

  it('rollback SQL cleanly removes only migration 060 objects while leaving existing tables intact', async () => {
    const copyDb = await createIsolatedDbCopy();
    try {
      await runSqlFile(copyDb, path.join(MIGRATIONS_DIR, '050_saas_multi_company_foundation.sql'));
      await runSqlFile(copyDb, path.join(MIGRATIONS_DIR, '051_saas_tenant_columns_and_backfill.sql'));
      await runSqlFile(copyDb, path.join(MIGRATIONS_DIR, '052_saas_staged_rls_policies.sql'));
      await runSqlFile(copyDb, path.join(MIGRATIONS_DIR, '053_saas_child_tenant_isolation_and_rls.sql'));
      await runSqlFile(copyDb, path.join(MIGRATIONS_DIR, '054_saas_phase4_subscription_engine.sql'));
      await runSqlFile(copyDb, path.join(MIGRATIONS_DIR, '055_saas_canonical_hrms_modules_and_integrations.sql'));
      await runSqlFile(copyDb, path.join(MIGRATIONS_DIR, '060_call_tracking_module.sql'));

      // Insert a CRM contact to verify rollback never touches existing data
      await copyDb.query(
        `INSERT INTO public.crm_contacts (company_id, phone, name, category, source_type, consent_status)
         VALUES ('company-a', '+919999900000', 'Untouched Lead', 'Customers', 'MANUAL', 'Opted In')`
      );

      await runSqlFile(copyDb, path.join(MIGRATIONS_DIR, '060_call_tracking_module.rollback.sql'));

      const remainingCallTables = await copyDb.query(
        `SELECT table_name FROM information_schema.tables
         WHERE table_schema = 'public'
           AND table_name IN ('call_devices','call_consents','call_logs','call_notes','call_settings','call_export_logs')`
      );
      expect(remainingCallTables.rows.length).toBe(0);

      const catCheck = await copyDb.query(
        `SELECT module_key FROM public.modules_catalog WHERE module_key = 'call_tracking'`
      );
      expect(catCheck.rows.length).toBe(0);

      // Existing CRM lead & existing VRM modules remain 100% intact
      const crmCheck = await copyDb.query(`SELECT COUNT(*)::int AS cnt FROM public.crm_contacts`);
      expect(Number((crmCheck.rows[0] as any).cnt)).toBe(1);
      const existingMods = await copyDb.query(
        `SELECT COUNT(*)::int AS cnt FROM public.modules_catalog WHERE is_active = TRUE`
      );
      expect(Number((existingMods.rows[0] as any).cnt)).toBe(31); // 23 HRMS + 8 Integrations
    } finally {
      await copyDb.close();
    }
  }, 60_000);

  // ==========================================================================
  // 2. VRM EXISTING MODULES STAY ON & CALL TRACKING STARTS OFF EVERYWHERE
  // ==========================================================================
  it('keeps ALL 23 VRM HRMS modules + 8 integrations ON and protected, while Call Tracking starts OFF for all companies including VRM & Advanced', async () => {
    const vrmModsRes = await callApi(app, 'GET', '/api/v1/saas/companies/company-a/modules', {
      headers: { Authorization: `Bearer ${platformToken}` },
    });
    expect(vrmModsRes.status).toBe(200);
    const vrmMods: any[] = vrmModsRes.body.data;
    const callTrackMod = vrmMods.find((m) => m.moduleKey === 'call_tracking');
    expect(callTrackMod).toBeTruthy();
    expect(callTrackMod.isEnabled).toBe(false);

    // Every single one of the 23 existing HRMS modules + 8 existing integrations MUST stay ON for VRM
    const legacyMods = vrmMods.filter((m) => m.moduleKey !== 'call_tracking');
    expect(legacyMods.length).toBe(31);
    for (const m of legacyMods) {
      expect(m.isEnabled, `VRM legacy module ${m.moduleKey} must stay ON`).toBe(true);
    }

    // Disabling an existing VRM legacy module must remain strictly blocked (403)
    const blockDisableLegacy = await callApi(app, 'PUT', '/api/v1/saas/companies/company-a/modules', {
      headers: { Authorization: `Bearer ${platformToken}` },
      body: { moduleKey: 'whatsapp_crm', isEnabled: false, reason: 'Regression test' },
    });
    expect(blockDisableLegacy.status).toBe(403);
    expect(blockDisableLegacy.body.error.code).toBe('GRANDFATHERED_TENANT_PROTECTED');

    // Call Tracking must be OFF in all plans (Basic, Standard, Advanced, Custom) by default
    const plansRes = await callApi(app, 'GET', '/api/v1/saas/plans', {
      headers: { Authorization: `Bearer ${platformToken}` },
    });
    expect(plansRes.status).toBe(200);
    for (const plan of plansRes.body.data) {
      expect(plan.modules).not.toContain('call_tracking');
    }

    // Both VRM and Company B (Advanced) are blocked from Call Tracking APIs while module is OFF
    const vrmBlocked = await callApi(app, 'GET', '/api/v1/call-tracking/calls', {
      headers: { Authorization: `Bearer ${vrmCeoToken}` },
    });
    expect(vrmBlocked.status).toBe(403);
    expect(vrmBlocked.body.error.code).toBe('MODULE_NOT_ENABLED');

    const compBBlocked = await callApi(app, 'GET', '/api/v1/call-tracking/calls', {
      headers: { Authorization: `Bearer ${compBCeoToken}` },
    });
    expect(compBBlocked.status).toBe(403);
    expect(compBBlocked.body.error.code).toBe('MODULE_NOT_ENABLED');

    // Super Admin enables Call Tracking for VRM and can also disable it cleanly (opt-in toggle)
    const enableVrm = await callApi(app, 'PUT', '/api/v1/saas/companies/company-a/modules', {
      headers: { Authorization: `Bearer ${platformToken}` },
      body: { moduleKey: 'call_tracking', isEnabled: true, reason: 'Enable Call Tracking pilot for VRM' },
    });
    expect(enableVrm.status).toBe(200);

    const disableVrmAgain = await callApi(app, 'PUT', '/api/v1/saas/companies/company-a/modules', {
      headers: { Authorization: `Bearer ${platformToken}` },
      body: { moduleKey: 'call_tracking', isEnabled: false, reason: 'Verify opt-in toggle off on VRM' },
    });
    expect(disableVrmAgain.status).toBe(200);

    // Re-enable for VRM & Company B for functional tests below
    expect(
      (
        await callApi(app, 'PUT', '/api/v1/saas/companies/company-a/modules', {
          headers: { Authorization: `Bearer ${platformToken}` },
          body: { moduleKey: 'call_tracking', isEnabled: true, reason: 'Enable for Step 1 testing' },
        })
      ).status
    ).toBe(200);
    expect(
      (
        await callApi(app, 'PUT', '/api/v1/saas/companies/company-b/modules', {
          headers: { Authorization: `Bearer ${platformToken}` },
          body: { moduleKey: 'call_tracking', isEnabled: true, reason: 'Enable for Company B testing' },
        })
      ).status
    ).toBe(200);
  });

  // ==========================================================================
  // 3. CONSENT BLOCK, CONSENT GAP PROTECTION, SIM FILTER & RESET-SAFE DEDUPE
  // ==========================================================================
  it('blocks upload without consent, blocks pre-consent & stopped-gap calls, enforces office SIM, and handles phone factory reset safely', async () => {
    // Register device for Arun (VRM team employee) with Office SIM = SIM 1
    const regRes = await callApi(app, 'POST', '/api/v1/call-tracking/devices/register', {
      headers: { Authorization: `Bearer ${vrmEmpTeamToken}` },
      body: {
        deviceIdentifier: 'android-arun-01',
        phoneModel: 'Samsung Galaxy A55',
        androidVersion: '14',
        appVersion: '1.2.46',
        selectedOfficeSim: 'SIM 1',
        selectedSimSlot: 1,
        selectedSimLabel: 'Airtel Office',
      },
    });
    expect(regRes.status).toBe(200);
    const deviceId = regRes.body.data.id;

    // 1) Upload WITHOUT consent -> 403 CONSENT_REQUIRED
    const noConsentRes = await callApi(app, 'POST', '/api/v1/call-tracking/calls/batch', {
      headers: { Authorization: `Bearer ${vrmEmpTeamToken}` },
      body: {
        deviceId,
        calls: [
          {
            deviceCallId: '1',
            phoneNumber: '+91 98765 43210',
            callType: 'outgoing',
            startedAt: new Date().toISOString(),
            durationSeconds: 45,
            simSlot: 'SIM 1',
          },
        ],
      },
    });
    expect(noConsentRes.status).toBe(403);
    expect(noConsentRes.body.error.code).toBe('CONSENT_REQUIRED');

    // 2) Accept consent (Session 1)
    const consent1Res = await callApi(app, 'POST', '/api/v1/call-tracking/consent/accept', {
      headers: { Authorization: `Bearer ${vrmEmpTeamToken}` },
      body: { consentVersion: '1.0', deviceId },
    });
    expect(consent1Res.status).toBe(201);
    const c1AcceptedMs = new Date(consent1Res.body.data.acceptedAt).getTime();

    // 3) Upload batch with:
    //    - 1 pre-consent call (10 mins BEFORE consent) -> rejectedPreConsent
    //    - 1 wrong SIM call (SIM 2) -> rejectedWrongSim
    //    - 1 unknown SIM call -> rejectedMissingSim
    //    - 1 valid office SIM call matching VRM CRM lead (+91 98765 43210) -> inserted + lead matched
    const validCallTime1 = new Date(c1AcceptedMs + 2_000).toISOString();
    const batch1 = await callApi(app, 'POST', '/api/v1/call-tracking/calls/batch', {
      headers: { Authorization: `Bearer ${vrmEmpTeamToken}` },
      body: {
        deviceId,
        // Even if someone tries to spoof company_id/employee_id in body, server must ignore it
        company_id: 'company-b',
        employee_id: COMP_B_EMP_UUID,
        calls: [
          {
            deviceCallId: '100',
            phoneNumber: '9876500001',
            callType: 'outgoing',
            startedAt: new Date(c1AcceptedMs - 600_000).toISOString(),
            durationSeconds: 30,
            simSlot: 'SIM 1',
          },
          {
            deviceCallId: '101',
            phoneNumber: '9876500002',
            callType: 'incoming',
            startedAt: new Date(c1AcceptedMs + 1_000).toISOString(),
            durationSeconds: 20,
            simSlot: 'SIM 2',
          },
          {
            deviceCallId: '102',
            phoneNumber: '9876500003',
            callType: 'incoming',
            startedAt: new Date(c1AcceptedMs + 1_500).toISOString(),
            durationSeconds: 10,
            simSlot: 'unknown',
          },
          {
            deviceCallId: '1',
            phoneNumber: '+91-98765-43210',
            contactName: 'Ramesh',
            callType: 'outgoing',
            startedAt: validCallTime1,
            durationSeconds: 120,
            simSlot: 'SIM 1',
          },
        ],
      },
    });
    expect(batch1.status).toBe(200);
    expect(batch1.body.data.inserted).toBe(1);
    expect(batch1.body.data.rejectedPreConsent).toBe(1);
    expect(batch1.body.data.rejectedWrongSim).toBe(1);
    expect(batch1.body.data.rejectedMissingSim).toBe(1);
    expect(batch1.body.data.matchedLeadsCount).toBe(1);

    // 4) Upload the EXACT same call twice -> skipped as duplicate!
    const dupRes = await callApi(app, 'POST', '/api/v1/call-tracking/calls/batch', {
      headers: { Authorization: `Bearer ${vrmEmpTeamToken}` },
      body: {
        deviceId,
        calls: [
          {
            deviceCallId: '1',
            phoneNumber: '+91-98765-43210',
            contactName: 'Ramesh',
            callType: 'outgoing',
            startedAt: validCallTime1,
            durationSeconds: 120,
            simSlot: 'SIM 1',
          },
        ],
      },
    });
    expect(dupRes.status).toBe(200);
    expect(dupRes.body.data.inserted).toBe(0);
    expect(dupRes.body.data.duplicatesSkipped).toBe(1);

    // 5) Phone Reset Test: SAME deviceCallId='1' after phone reset, NEW timestamp & number -> MUST BE SAVED!
    const afterResetTime = new Date(c1AcceptedMs + 5_000).toISOString();
    const resetRes = await callApi(app, 'POST', '/api/v1/call-tracking/calls/batch', {
      headers: { Authorization: `Bearer ${vrmEmpTeamToken}` },
      body: {
        deviceId,
        calls: [
          {
            deviceCallId: '1', // Reused CallLog _ID after factory reset!
            phoneNumber: '+91 91234 56789',
            contactName: 'New Prospect After Reset',
            callType: 'missed',
            startedAt: afterResetTime,
            durationSeconds: 0,
            simSlot: 'SIM 1',
          },
        ],
      },
    });
    expect(resetRes.status).toBe(200);
    expect(resetRes.body.data.inserted).toBe(1);
    expect(resetRes.body.data.duplicatesSkipped).toBe(0);

    // 6) CONSENT GAP TEST: Stop tracking -> gap call -> Re-accept -> gap call MUST NOT upload!
    const withdrawRes = await callApi(app, 'POST', '/api/v1/call-tracking/consent/withdraw', {
      headers: { Authorization: `Bearer ${vrmEmpTeamToken}` },
      body: { reason: 'Personal leave' },
    });
    expect(withdrawRes.status).toBe(200);
    expect(withdrawRes.body.data.withdrawn).toBe(true);

    // Upload while stopped -> blocked 403
    const whileStopped = await callApi(app, 'POST', '/api/v1/call-tracking/calls/batch', {
      headers: { Authorization: `Bearer ${vrmEmpTeamToken}` },
      body: {
        deviceId,
        calls: [
          {
            deviceCallId: '200',
            phoneNumber: '9000011111',
            callType: 'outgoing',
            startedAt: new Date().toISOString(),
            durationSeconds: 40,
            simSlot: 'SIM 1',
          },
        ],
      },
    });
    expect(whileStopped.status).toBe(403);
    expect(whileStopped.body.error.code).toBe('CONSENT_REQUIRED');

    // Wait briefly so timestamps are strictly ordered, then simulate a call made during the stopped gap
    await new Promise((r) => setTimeout(r, 30));
    const gapCallTime = new Date().toISOString();
    await new Promise((r) => setTimeout(r, 30));

    // Re-enable consent (Session 2)
    const consent2Res = await callApi(app, 'POST', '/api/v1/call-tracking/consent/accept', {
      headers: { Authorization: `Bearer ${vrmEmpTeamToken}` },
      body: { consentVersion: '1.0', deviceId },
    });
    expect(consent2Res.status).toBe(201);
    const c2AcceptedMs = new Date(consent2Res.body.data.acceptedAt).getTime();

    // Try uploading BOTH the gap call and a fresh post-re-accept call
    const gapBatchRes = await callApi(app, 'POST', '/api/v1/call-tracking/calls/batch', {
      headers: { Authorization: `Bearer ${vrmEmpTeamToken}` },
      body: {
        deviceId,
        calls: [
          {
            deviceCallId: '201',
            phoneNumber: '9000022222',
            contactName: 'Private Gap Call',
            callType: 'outgoing',
            startedAt: gapCallTime,
            durationSeconds: 300,
            simSlot: 'SIM 1',
          },
          {
            deviceCallId: '202',
            phoneNumber: '9000033333',
            contactName: 'Post Re-Consent Call',
            callType: 'incoming',
            startedAt: new Date(c2AcceptedMs + 1_000).toISOString(),
            durationSeconds: 60,
            simSlot: 'SIM 1',
          },
        ],
      },
    });
    expect(gapBatchRes.status).toBe(200);
    expect(gapBatchRes.body.data.rejectedConsentGap).toBe(1);
    expect(gapBatchRes.body.data.inserted).toBe(1);

    // Double-check DB never stored the gap call!
    const gapCheck = await db.query(`SELECT id FROM public.call_logs WHERE phone_last10 = '9000022222'`);
    expect(gapCheck.rows.length).toBe(0);

    // Save one VRM team call ID for role/isolation/notes/lead tests
    const listTeam = await callApi(app, 'GET', '/api/v1/call-tracking/calls', {
      headers: { Authorization: `Bearer ${vrmEmpTeamToken}` },
    });
    expect(listTeam.status).toBe(200);
    expect(listTeam.body.data.length).toBe(3); // validCall1, afterResetMissed, postReConsent
    const matchedCall = listTeam.body.data.find((c: any) => c.phoneLast10 === '9876543210');
    expect(matchedCall.leadId).toBe(vrmLeadId); // Matched VRM's lead ONLY!
    vrmTeamCallId = listTeam.body.data.find((c: any) => c.phoneLast10 === '9123456789').id;
  });

  // ==========================================================================
  // 4. ROLE ACCESS ENFORCEMENT + MULTI-TENANT ISOLATION + SUPER ADMIN PRIVACY
  // ==========================================================================
  it('enforces CEO / HR / Manager(team) / Employee(own) / SuperAdmin(counts only) and strict Company A vs B isolation', async () => {
    // Seed 1 call for VRM Other employee (NOT in Karthik Manager's team)
    const regOther = await callApi(app, 'POST', '/api/v1/call-tracking/devices/register', {
      headers: { Authorization: `Bearer ${vrmEmpOtherToken}` },
      body: { deviceIdentifier: 'android-divya-01', selectedOfficeSim: 'SIM 1', selectedSimSlot: 1 },
    });
    const conOther = await callApi(app, 'POST', '/api/v1/call-tracking/consent/accept', {
      headers: { Authorization: `Bearer ${vrmEmpOtherToken}` },
      body: { consentVersion: '1.0', deviceId: regOther.body.data.id },
    });
    await callApi(app, 'POST', '/api/v1/call-tracking/calls/batch', {
      headers: { Authorization: `Bearer ${vrmEmpOtherToken}` },
      body: {
        deviceId: regOther.body.data.id,
        calls: [
          {
            deviceCallId: '10',
            phoneNumber: '+91 98888 77777',
            contactName: 'Other Team Prospect',
            callType: 'outgoing',
            startedAt: new Date(new Date(conOther.body.data.acceptedAt).getTime() + 1_000).toISOString(),
            durationSeconds: 90,
            simSlot: 'SIM 1',
          },
        ],
      },
    });
    const otherList = await callApi(app, 'GET', '/api/v1/call-tracking/calls', {
      headers: { Authorization: `Bearer ${vrmEmpOtherToken}` },
    });
    expect(otherList.body.data.length).toBe(1);
    vrmOtherCallId = otherList.body.data[0].id;

    // Seed 1 call for Company B rep using the SAME Indian number (+91 98765 43210)
    const regB = await callApi(app, 'POST', '/api/v1/call-tracking/devices/register', {
      headers: { Authorization: `Bearer ${compBEmpToken}` },
      body: { deviceIdentifier: 'android-compb-01', selectedOfficeSim: 'SIM 2', selectedSimSlot: 2 },
    });
    const conB = await callApi(app, 'POST', '/api/v1/call-tracking/consent/accept', {
      headers: { Authorization: `Bearer ${compBEmpToken}` },
      body: { consentVersion: '1.0', deviceId: regB.body.data.id },
    });
    await callApi(app, 'POST', '/api/v1/call-tracking/calls/batch', {
      headers: { Authorization: `Bearer ${compBEmpToken}` },
      body: {
        deviceId: regB.body.data.id,
        calls: [
          {
            deviceCallId: '1',
            phoneNumber: '9876543210',
            contactName: 'Company B Secret Client',
            callType: 'outgoing',
            startedAt: new Date(new Date(conB.body.data.acceptedAt).getTime() + 1_000).toISOString(),
            durationSeconds: 180,
            simSlot: 'SIM 2',
          },
        ],
      },
    });
    const compBList = await callApi(app, 'GET', '/api/v1/call-tracking/calls', {
      headers: { Authorization: `Bearer ${compBCeoToken}` },
    });
    expect(compBList.status).toBe(200);
    expect(compBList.body.data.length).toBe(1);
    expect(compBList.body.data[0].leadId).toBe(compBLeadId); // Matched Company B lead ONLY!
    compBCallId = compBList.body.data[0].id;

    // --- ROLE CHECKS IN VRM ---
    // CEO sees ALL 4 VRM calls (3 from Arun + 1 from Divya), NEVER Company B's call
    const ceoList = await callApi(app, 'GET', '/api/v1/call-tracking/calls', {
      headers: { Authorization: `Bearer ${vrmCeoToken}` },
    });
    expect(ceoList.body.data.length).toBe(4);
    expect(ceoList.body.data.every((c: any) => c.companyId === 'company-a')).toBe(true);

    // HR sees ALL 4 VRM calls, CANNOT edit settings
    const hrList = await callApi(app, 'GET', '/api/v1/call-tracking/calls', {
      headers: { Authorization: `Bearer ${vrmHrToken}` },
    });
    expect(hrList.body.data.length).toBe(4);
    const hrSettingsEdit = await callApi(app, 'PUT', '/api/v1/call-tracking/settings', {
      headers: { Authorization: `Bearer ${vrmHrToken}` },
      body: {
        workingHoursStart: '09:00',
        workingHoursEnd: '18:00',
        workingDays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'],
        dailyCallTarget: 50,
        retentionDays: 180,
      },
    });
    expect(hrSettingsEdit.status).toBe(403);

    // CEO CAN edit settings
    const ceoSettingsEdit = await callApi(app, 'PUT', '/api/v1/call-tracking/settings', {
      headers: { Authorization: `Bearer ${vrmCeoToken}` },
      body: {
        workingHoursStart: '09:30',
        workingHoursEnd: '18:30',
        workingDays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
        dailyCallTarget: 40,
        retentionDays: 180,
      },
    });
    expect(ceoSettingsEdit.status).toBe(200);
    expect(ceoSettingsEdit.body.data.dailyCallTarget).toBe(40);

    // Manager (Karthik) sees ONLY own team (Arun's 3 calls), NOT Divya's call
    const mgrList = await callApi(app, 'GET', '/api/v1/call-tracking/calls', {
      headers: { Authorization: `Bearer ${vrmMgrToken}` },
    });
    expect(mgrList.body.data.length).toBe(3);
    const mgrDirectOther = await callApi(app, 'GET', `/api/v1/call-tracking/calls/${vrmOtherCallId}`, {
      headers: { Authorization: `Bearer ${vrmMgrToken}` },
    });
    expect(mgrDirectOther.status).toBe(404);

    // Employee (Divya) sees ONLY her 1 call, CANNOT view Arun's call, CANNOT export
    const empDirectColleague = await callApi(app, 'GET', `/api/v1/call-tracking/calls/${vrmTeamCallId}`, {
      headers: { Authorization: `Bearer ${vrmEmpOtherToken}` },
    });
    expect(empDirectColleague.status).toBe(404);

    const empExport = await callApi(app, 'GET', '/api/v1/call-tracking/reports/daily_call/export?format=xlsx', {
      headers: { Authorization: `Bearer ${vrmEmpOtherToken}` },
    });
    expect(empExport.status).toBe(403);

    // --- TENANT ISOLATION (Company A <-> Company B) ---
    // Company B CEO cannot read Company A's call by exact UUID
    expect(
      (
        await callApi(app, 'GET', `/api/v1/call-tracking/calls/${vrmTeamCallId}`, {
          headers: { Authorization: `Bearer ${compBCeoToken}` },
        })
      ).status
    ).toBe(404);
    // Company A CEO cannot read Company B's call by exact UUID
    expect(
      (
        await callApi(app, 'GET', `/api/v1/call-tracking/calls/${compBCallId}`, {
          headers: { Authorization: `Bearer ${vrmCeoToken}` },
        })
      ).status
    ).toBe(404);
    // Company B cannot view Company A's lead call history
    expect(
      (
        await callApi(app, 'GET', `/api/v1/call-tracking/leads/${vrmLeadId}/calls`, {
          headers: { Authorization: `Bearer ${compBCeoToken}` },
        })
      ).status
    ).toBe(404);

    // --- SUPER ADMIN PRIVACY ---
    // Super Admin is BLOCKED from call details endpoint
    const saDetails = await callApi(app, 'GET', '/api/v1/call-tracking/calls', {
      headers: { Authorization: `Bearer ${platformToken}` },
    });
    expect(saDetails.status).toBe(403);

    // Super Admin usage endpoint returns COUNTS ONLY (zero phone numbers / names / notes)
    const saUsage = await callApi(app, 'GET', '/api/v1/saas/companies/company-a/call-tracking-usage', {
      headers: { Authorization: `Bearer ${platformToken}` },
    });
    expect(saUsage.status).toBe(200);
    expect(saUsage.body.data.moduleEnabled).toBe(true);
    expect(saUsage.body.data.totalSyncedCallsCount).toBe(4);
    expect(saUsage.body.data.consentedEmployeesCount).toBe(2);
    const usageJson = JSON.stringify(saUsage.body.data);
    expect(usageJson).not.toContain('9876543210');
    expect(usageJson).not.toContain('98888');
    expect(usageJson).not.toContain('Ramesh');
  });

  // ==========================================================================
  // 5. CRM LEAD LINKING, FOLLOW-UP REMINDER, REPORTS, EXPORTS & DRY-RUN RETENTION
  // ==========================================================================
  it('supports Add as Lead, follow-up reminder creation, summary/reports/exports with audit log, and dry-run-only retention', async () => {
    // 1) Add unknown missed call number as a CRM lead
    const addLeadRes = await callApi(app, 'POST', `/api/v1/call-tracking/calls/${vrmTeamCallId}/add-as-lead`, {
      headers: { Authorization: `Bearer ${vrmEmpTeamToken}` },
      body: { name: 'Suresh New Lead', companyName: 'Suresh Traders', category: 'Customers' },
    });
    expect(addLeadRes.status).toBe(201);
    expect(addLeadRes.body.data.created).toBe(true);
    const newLeadId = addLeadRes.body.data.lead.id;

    // Lead call history returns the linked call
    const leadHist = await callApi(app, 'GET', `/api/v1/call-tracking/leads/${newLeadId}/calls`, {
      headers: { Authorization: `Bearer ${vrmCeoToken}` },
    });
    expect(leadHist.status).toBe(200);
    expect(leadHist.body.data.calls.length).toBe(1);

    // 2) Add note + result + follow-up date -> creates reminder notification AND enterprise_task!
    const noteRes = await callApi(app, 'POST', `/api/v1/call-tracking/calls/${vrmTeamCallId}/notes`, {
      headers: { Authorization: `Bearer ${vrmEmpTeamToken}` },
      body: {
        note: 'Client asked for quotation tomorrow morning',
        callResult: 'call_back',
        followUpDate: '2026-12-26',
      },
    });
    expect(noteRes.status).toBe(201);
    expect(noteRes.body.data.reminderCreated).toBe(true);
    expect(noteRes.body.data.note.reminderNotificationId).toBeTruthy();
    expect(noteRes.body.data.note.reminderTaskId).toBeTruthy();

    // 3) Summary dashboard KPIs + missed-not-called-back
    const summaryRes = await callApi(app, 'GET', '/api/v1/call-tracking/summary', {
      headers: { Authorization: `Bearer ${vrmCeoToken}` },
    });
    expect(summaryRes.status).toBe(200);
    expect(summaryRes.body.data.kpis.totalCalls).toBe(4);
    expect(summaryRes.body.data.kpis.missedCalls).toBe(1);
    expect(summaryRes.body.data.missedNotCalledBack.length).toBe(1);

    // 4) All 4 reports + XLSX & PDF exports + audit log recorded
    for (const rType of ['daily_call', 'employee_wise', 'missed_calls', 'lead_wise']) {
      const repJson = await callApi(app, 'GET', `/api/v1/call-tracking/reports/${rType}`, {
        headers: { Authorization: `Bearer ${vrmHrToken}` },
      });
      expect(repJson.status).toBe(200);
      expect(repJson.body.data.rows.length).toBeGreaterThanOrEqual(1);
    }

    const xlsxExport = await callApi(app, 'GET', '/api/v1/call-tracking/reports/employee_wise/export?format=xlsx', {
      headers: { Authorization: `Bearer ${vrmHrToken}` },
      rawBinary: true,
    });
    expect(xlsxExport.status).toBe(200);
    // XLSX is a ZIP archive starting with PK\x03\x04
    expect(xlsxExport.rawBuffer?.subarray(0, 2).toString('utf8')).toBe('PK');

    const pdfExport = await callApi(app, 'GET', '/api/v1/call-tracking/reports/missed_calls/export?format=pdf', {
      headers: { Authorization: `Bearer ${vrmCeoToken}` },
      rawBinary: true,
    });
    expect(pdfExport.status).toBe(200);
    expect(pdfExport.rawBuffer?.subarray(0, 5).toString('utf8')).toBe('%PDF-');

    const auditLogsRes = await callApi(app, 'GET', '/api/v1/call-tracking/export-logs', {
      headers: { Authorization: `Bearer ${vrmCeoToken}` },
    });
    expect(auditLogsRes.status).toBe(200);
    expect(auditLogsRes.body.data.length).toBe(2);

    // 5) DRY-RUN RETENTION CHECK (auto-delete MUST stay OFF & delete 0 rows!)
    const devRes = await db.query<{ id: string }>(
      `SELECT id FROM public.call_devices WHERE company_id = 'company-a' LIMIT 1`
    );
    const oldCallRes = await db.query<{ id: string }>(
      `INSERT INTO public.call_logs (
         company_id, employee_id, device_id, device_call_id,
         phone_number, phone_normalized, phone_last10, call_type,
         started_at, duration_seconds, sim_slot, lead_id
       )
       VALUES (
         'company-a', $1::uuid, $2::uuid, 'old-220d',
         '+91 98765 43210', '919876543210', '9876543210', 'outgoing',
         NOW() - INTERVAL '220 days', 60, 'SIM 1', $3::uuid
       )
       RETURNING id`,
      [VRM_TEAM_EMP_UUID, devRes.rows[0].id, vrmLeadId]
    );
    await db.query(
      `INSERT INTO public.call_notes (company_id, call_log_id, employee_id, note, call_result)
       VALUES ('company-a', $1::uuid, $2::uuid, 'Old note', 'interested')`,
      [oldCallRes.rows[0].id, VRM_TEAM_EMP_UUID]
    );

    const retentionRes = await callApi(app, 'GET', '/api/v1/call-tracking/retention-preview', {
      headers: { Authorization: `Bearer ${vrmCeoToken}` },
    });
    expect(retentionRes.status).toBe(200);
    expect(retentionRes.body.data.autoDeleteEnabled).toBe(false);
    expect(retentionRes.body.data.mode).toBe('DRY_RUN_ONLY');
    expect(retentionRes.body.data.totalWouldDeleteCallLogs).toBe(1);
    expect(retentionRes.body.data.totalWouldDeleteCallNotes).toBe(1);
    expect(retentionRes.body.data.deletedCallLogs).toBe(0);

    // Running retention check directly MUST still perform 0 deletions!
    const runPreview = await runCallTrackingRetentionCheck({ companyId: 'company-a', triggeredBy: 'TEST' });
    expect(runPreview.deletedCallLogs).toBe(0);

    // Verify old call, old note, CRM leads, tasks, and notifications are ALL still untouched
    const oldStillThere = await db.query(`SELECT id FROM public.call_logs WHERE id = $1::uuid`, [oldCallRes.rows[0].id]);
    expect(oldStillThere.rows.length).toBe(1);
    const leadsCount = await db.query(`SELECT COUNT(*)::int AS cnt FROM public.crm_contacts WHERE company_id = 'company-a'`);
    expect(Number((leadsCount.rows[0] as any).cnt)).toBe(2);
    const tasksCount = await db.query(`SELECT COUNT(*)::int AS cnt FROM public.enterprise_tasks WHERE company_id = 'company-a'`);
    expect(Number((tasksCount.rows[0] as any).cnt)).toBeGreaterThanOrEqual(1);
    const notifsCount = await db.query(`SELECT COUNT(*)::int AS cnt FROM public.notifications WHERE company_id = 'company-a'`);
    expect(Number((notifsCount.rows[0] as any).cnt)).toBeGreaterThanOrEqual(1);

    // 6) Input validation: reject oversized batch (> 200 calls) cleanly with 400
    const oversizedCalls = Array.from({ length: 201 }, (_, idx) => ({
      deviceCallId: `bulk-${idx}`,
      phoneNumber: '9876543210',
      callType: 'outgoing',
      startedAt: new Date().toISOString(),
      durationSeconds: 10,
      simSlot: 'SIM 1',
    }));
    const oversizedRes = await callApi(app, 'POST', '/api/v1/call-tracking/calls/batch', {
      headers: { Authorization: `Bearer ${vrmEmpTeamToken}` },
      body: { deviceId: devRes.rows[0].id, calls: oversizedCalls },
    });
    expect(oversizedRes.status).toBe(400);
    expect(oversizedRes.body.error.code).toBe('VALIDATION_ERROR');
  });

  // ==========================================================================
  // 6. SHARED OFFICE WIFI: PER-EMPLOYEE RATE LIMIT (NOT PER IP)
  // ==========================================================================
  it('counts call upload and export rate limits per logged-in employee, not per shared office WiFi IP', async () => {
    const sharedOfficeWifiIp = '203.0.113.42';

    const arunDevices = await callApi(app, 'GET', '/api/v1/call-tracking/devices/me', {
      headers: { Authorization: `Bearer ${vrmEmpTeamToken}` },
    });
    const divyaDevices = await callApi(app, 'GET', '/api/v1/call-tracking/devices/me', {
      headers: { Authorization: `Bearer ${vrmEmpOtherToken}` },
    });
    const arunDeviceId = arunDevices.body.data[0].id;
    const divyaDeviceId = divyaDevices.body.data[0].id;

    // 1) Batch upload rate limit (60 / 15m per employee):
    // Exhaust Arun's 60-request quota from the shared office WiFi IP
    for (let i = 0; i < 60; i++) {
      const res = await callApi(app, 'POST', '/api/v1/call-tracking/calls/batch', {
        headers: {
          Authorization: `Bearer ${vrmEmpTeamToken}`,
          'X-Forwarded-For': sharedOfficeWifiIp,
          'x-enforce-rate-limit-test': 'true',
        },
        body: {
          deviceId: arunDeviceId,
          calls: [
            {
              deviceCallId: `rl-arun-${i}`,
              phoneNumber: '+91 98765 43210',
              callType: 'outgoing',
              startedAt: new Date(Date.now() - 1000).toISOString(),
              durationSeconds: 15,
              simSlot: 'SIM 1',
            },
          ],
        },
      });
      expect(res.status).toBe(200);
    }

    // 61st upload by Arun from the same IP -> 429 TOO_MANY_REQUESTS
    const arunBlocked = await callApi(app, 'POST', '/api/v1/call-tracking/calls/batch', {
      headers: {
        Authorization: `Bearer ${vrmEmpTeamToken}`,
        'X-Forwarded-For': sharedOfficeWifiIp,
        'x-enforce-rate-limit-test': 'true',
      },
      body: {
        deviceId: arunDeviceId,
        calls: [
          {
            deviceCallId: 'rl-arun-61',
            phoneNumber: '+91 98765 43210',
            callType: 'outgoing',
            startedAt: new Date(Date.now() - 1000).toISOString(),
            durationSeconds: 15,
            simSlot: 'SIM 1',
          },
        ],
      },
    });
    expect(arunBlocked.status).toBe(429);
    expect(arunBlocked.body.error.code).toBe('TOO_MANY_REQUESTS');

    // Divya (different employee on the EXACT SAME office WiFi IP) MUST still succeed (200 OK)
    const divyaAllowed = await callApi(app, 'POST', '/api/v1/call-tracking/calls/batch', {
      headers: {
        Authorization: `Bearer ${vrmEmpOtherToken}`,
        'X-Forwarded-For': sharedOfficeWifiIp,
        'x-enforce-rate-limit-test': 'true',
      },
      body: {
        deviceId: divyaDeviceId,
        calls: [
          {
            deviceCallId: 'rl-divya-1',
            phoneNumber: '+91 98888 77777',
            callType: 'outgoing',
            startedAt: new Date(Date.now() - 1000).toISOString(),
            durationSeconds: 20,
            simSlot: 'SIM 1',
          },
        ],
      },
    });
    expect(divyaAllowed.status).toBe(200);

    // 2) Export rate limit (30 / 15m per employee):
    // Exhaust HR's 30-request export quota from the shared office WiFi IP
    for (let i = 0; i < 30; i++) {
      const res = await callApi(app, 'GET', '/api/v1/call-tracking/reports/daily_call/export?format=csv', {
        headers: {
          Authorization: `Bearer ${vrmHrToken}`,
          'X-Forwarded-For': sharedOfficeWifiIp,
          'x-enforce-rate-limit-test': 'true',
        },
        rawBinary: true,
      });
      expect(res.status).toBe(200);
    }

    // 31st export by HR -> 429 TOO_MANY_REQUESTS
    const hrExportBlocked = await callApi(app, 'GET', '/api/v1/call-tracking/reports/daily_call/export?format=csv', {
      headers: {
        Authorization: `Bearer ${vrmHrToken}`,
        'X-Forwarded-For': sharedOfficeWifiIp,
        'x-enforce-rate-limit-test': 'true',
      },
    });
    expect(hrExportBlocked.status).toBe(429);
    expect(hrExportBlocked.body.error.code).toBe('TOO_MANY_REQUESTS');

    // CEO (different user on the EXACT SAME office WiFi IP) MUST still be able to export (200 OK)
    const ceoExportAllowed = await callApi(app, 'GET', '/api/v1/call-tracking/reports/daily_call/export?format=csv', {
      headers: {
        Authorization: `Bearer ${vrmCeoToken}`,
        'X-Forwarded-For': sharedOfficeWifiIp,
        'x-enforce-rate-limit-test': 'true',
      },
      rawBinary: true,
    });
    expect(ceoExportAllowed.status).toBe(200);
  }, 60_000);

  it('8. Part A: Lead Call History enforces role scoping (CEO/Manager/Employee) and tenant isolation, and all 4 Call Reports preview + export Excel & PDF with audit logs', async () => {
    // 1) Lead Call History for VRM lead across CEO (all), Manager (team), Team Employee (own), Other Employee (0 calls), and Company B (404 cross-tenant)
    const ceoLeadHistory = await callApi(app, 'GET', `/api/v1/call-tracking/leads/${vrmLeadId}/calls`, {
      headers: { Authorization: `Bearer ${vrmCeoToken}` },
    });
    expect(ceoLeadHistory.status).toBe(200);
    expect(ceoLeadHistory.body.data.lead.id).toBe(vrmLeadId);
    expect(ceoLeadHistory.body.data.calls.length).toBeGreaterThanOrEqual(1);
    expect(ceoLeadHistory.body.data.calls[0].leadName).toBe(ceoLeadHistory.body.data.lead.name);

    // Manager (team scope) — verifies SQL parameter ordering ($4 = lead_name, $5 = allowedEmployeeUuids)
    const mgrLeadHistory = await callApi(app, 'GET', `/api/v1/call-tracking/leads/${vrmLeadId}/calls`, {
      headers: { Authorization: `Bearer ${vrmMgrToken}` },
    });
    expect(mgrLeadHistory.status).toBe(200);
    expect(mgrLeadHistory.body.data.calls.length).toBeGreaterThanOrEqual(1);
    expect(mgrLeadHistory.body.data.calls[0].leadName).toBe(ceoLeadHistory.body.data.lead.name);
    for (const c of mgrLeadHistory.body.data.calls) {
      expect([VRM_MGR_UUID, VRM_TEAM_EMP_UUID]).toContain(c.employeeId);
    }

    // Team Employee (own scope) — sees only own calls to this lead
    const empTeamLeadHistory = await callApi(app, 'GET', `/api/v1/call-tracking/leads/${vrmLeadId}/calls`, {
      headers: { Authorization: `Bearer ${vrmEmpTeamToken}` },
    });
    expect(empTeamLeadHistory.status).toBe(200);
    expect(empTeamLeadHistory.body.data.calls.length).toBeGreaterThanOrEqual(1);
    expect(empTeamLeadHistory.body.data.calls[0].leadName).toBe(ceoLeadHistory.body.data.lead.name);
    for (const c of empTeamLeadHistory.body.data.calls) {
      expect(c.employeeId).toBe(VRM_TEAM_EMP_UUID);
    }

    // Other Employee (Divya — has zero calls to vrmLeadId) sees 0 calls
    const empOtherLeadHistory = await callApi(app, 'GET', `/api/v1/call-tracking/leads/${vrmLeadId}/calls`, {
      headers: { Authorization: `Bearer ${vrmEmpOtherToken}` },
    });
    expect(empOtherLeadHistory.status).toBe(200);
    expect(empOtherLeadHistory.body.data.calls.length).toBe(0);

    // Cross-tenant isolation: Company B CEO MUST get 404 for VRM lead
    const compBReadVrmLead = await callApi(app, 'GET', `/api/v1/call-tracking/leads/${vrmLeadId}/calls`, {
      headers: { Authorization: `Bearer ${compBCeoToken}` },
    });
    expect(compBReadVrmLead.status).toBe(404);

    // Platform Super Admin MUST get 403 for lead call history
    const superAdminLeadHistory = await callApi(app, 'GET', `/api/v1/call-tracking/leads/${vrmLeadId}/calls`, {
      headers: { Authorization: `Bearer ${platformToken}` },
    });
    expect(superAdminLeadHistory.status).toBe(403);

    // 2) All 4 Call Reports (Daily Call, Employee-wise, Missed Calls, Lead-wise): preview JSON + Excel + PDF
    const reportTypes = ['daily_call', 'employee_wise', 'missed_calls', 'lead_wise'] as const;
    for (const rType of reportTypes) {
      const jsonRes = await callApi(app, 'GET', `/api/v1/call-tracking/reports/${rType}`, {
        headers: { Authorization: `Bearer ${vrmCeoToken}` },
      });
      expect(jsonRes.status).toBe(200);
      expect(Array.isArray(jsonRes.body.data.columns)).toBe(true);
      expect(Array.isArray(jsonRes.body.data.rows)).toBe(true);
      expect(jsonRes.body.meta.canExport).toBe(true);

      const xlsxRes = await callApi(app, 'GET', `/api/v1/call-tracking/reports/${rType}/export?format=xlsx`, {
        headers: { Authorization: `Bearer ${vrmCeoToken}` },
        rawBinary: true,
      });
      expect(xlsxRes.status).toBe(200);
      expect(xlsxRes.headers.get('content-type') || '').toContain('spreadsheetml');
      expect(xlsxRes.rawBuffer?.subarray(0, 2).toString('utf8')).toBe('PK');

      const pdfRes = await callApi(app, 'GET', `/api/v1/call-tracking/reports/${rType}/export?format=pdf`, {
        headers: { Authorization: `Bearer ${vrmCeoToken}` },
        rawBinary: true,
      });
      expect(pdfRes.status).toBe(200);
      expect(pdfRes.headers.get('content-type') || '').toContain('application/pdf');
      expect(pdfRes.rawBuffer?.subarray(0, 5).toString('utf8')).toBe('%PDF-');
    }

    // Standard Employee cannot export Call Reports (403 CALL_EXPORT_FORBIDDEN)
    const empExportBlocked = await callApi(app, 'GET', '/api/v1/call-tracking/reports/daily_call/export?format=xlsx', {
      headers: { Authorization: `Bearer ${vrmEmpTeamToken}` },
    });
    expect(empExportBlocked.status).toBe(403);
    expect(empExportBlocked.body.error.code).toBe('CALL_EXPORT_FORBIDDEN');

    // Audit trail recorded every export
    const exportLogsRes = await callApi(app, 'GET', '/api/v1/call-tracking/export-logs?limit=20', {
      headers: { Authorization: `Bearer ${vrmCeoToken}` },
    });
    expect(exportLogsRes.status).toBe(200);
    expect(exportLogsRes.body.data.length).toBeGreaterThanOrEqual(8);
  }, 60_000);

  // ==========================================================================
  // 9. NEW PHONE SWITCH PROTECTION: NEVER UPLOAD HISTORICAL CALLS OLDER THAN
  //    THE NEW DEVICE'S REGISTRATION TIME EVEN IF EMPLOYEE CONSENTED EARLIER
  // ==========================================================================
  it('9. blocks historical calls from before a new phone was registered even when employee already had an older active consent on another phone', async () => {
    // Backdate Arun's active consent to 30 days ago (simulating an older phone or seeded consent)
    const thirtyDaysAgoIso = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    await db.query(
      `UPDATE public.call_consents
       SET accepted_at = $1::timestamptz
       WHERE company_id = 'company-a' AND employee_id = $2::uuid AND withdrawn_at IS NULL`,
      [thirtyDaysAgoIso, VRM_TEAM_EMP_UUID]
    );

    // Employee now logs in on a BRAND-NEW phone and registers it today
    const newPhoneReg = await callApi(app, 'POST', '/api/v1/call-tracking/devices/register', {
      headers: { Authorization: `Bearer ${vrmEmpTeamToken}` },
      body: {
        deviceIdentifier: 'samsung-brand-new-phone-02',
        phoneModel: 'samsung SM-S931B',
        androidVersion: 'Android 17',
        appVersion: '1.2.46+58',
        selectedOfficeSim: 'SIM 1 · Jio True5G',
        selectedSimSlot: 1,
        selectedSimLabel: 'Jio True5G',
      },
    });
    expect(newPhoneReg.status).toBe(200);
    const newDeviceId = newPhoneReg.body.data.id;
    const newDeviceCreatedMs = new Date(newPhoneReg.body.data.createdAt).getTime();

    // Try uploading:
    //  - 1 historical call from 5 days ago (after 30-day-old consent, BEFORE new phone registration!)
    //  - 1 historical call from 22 minutes ago (still BEFORE new phone registration!)
    //  - 1 genuine new call made AFTER new phone registration
    const batchRes = await callApi(app, 'POST', '/api/v1/call-tracking/calls/batch', {
      headers: { Authorization: `Bearer ${vrmEmpTeamToken}` },
      body: {
        deviceId: newDeviceId,
        calls: [
          {
            deviceCallId: '9001',
            phoneNumber: '+91 90001 11111',
            callType: 'outgoing',
            startedAt: new Date(newDeviceCreatedMs - 5 * 24 * 60 * 60 * 1000).toISOString(),
            durationSeconds: 75,
            simSlot: 'SIM 1',
          },
          {
            deviceCallId: '9002',
            phoneNumber: '+91 90002 22222',
            callType: 'incoming',
            startedAt: new Date(newDeviceCreatedMs - 22 * 60 * 1000).toISOString(),
            durationSeconds: 40,
            simSlot: 'SIM 1',
          },
          {
            deviceCallId: '9003',
            phoneNumber: '+91 90003 33333',
            callType: 'outgoing',
            startedAt: new Date(newDeviceCreatedMs + 1_500).toISOString(),
            durationSeconds: 55,
            simSlot: 'SIM 1',
          },
        ],
      },
    });
    expect(batchRes.status).toBe(200);
    expect(batchRes.body.data.inserted).toBe(1);
    expect(batchRes.body.data.rejectedPreConsent).toBe(2);
    expect(batchRes.body.data.rejectedWrongSim).toBe(0);
  });

  // ==========================================================================
  // 10. SHARED PHONE HANDOVER (EMPLOYEE A -> EMPLOYEE B ON SAME PHONE):
  //     ENROLMENT IS STRICTLY PER EMPLOYEE AND PER PHONE
  // ==========================================================================
  it('10. enforces per-employee per-phone enrolment when Employee B logs in on a phone used earlier by Employee A', async () => {
    const sharedPhoneId = 'samsung-shared-office-phone-99';

    // 1. Employee A (Arun) enrols on the shared phone and uploads 1 call
    const empAReg = await callApi(app, 'POST', '/api/v1/call-tracking/devices/register', {
      headers: { Authorization: `Bearer ${vrmEmpTeamToken}` },
      body: {
        deviceIdentifier: sharedPhoneId,
        phoneModel: 'samsung SM-S931B',
        androidVersion: 'Android 17',
        appVersion: '1.2.46+59',
        selectedOfficeSim: 'SIM 1',
        selectedSimSlot: 1,
      },
    });
    expect(empAReg.status).toBe(200);
    const empADeviceId = empAReg.body.data.id;
    // Simulate Employee A enrolling and making a call 1 hour earlier
    const oneHourAgoMs = Date.now() - 60 * 60 * 1000;
    await db.query(
      `UPDATE public.call_devices SET created_at = $1::timestamptz, updated_at = $1::timestamptz WHERE id = $2::uuid`,
      [new Date(oneHourAgoMs).toISOString(), empADeviceId]
    );
    await db.query(
      `UPDATE public.call_consents SET accepted_at = $1::timestamptz WHERE company_id = 'company-a' AND employee_id = $2::uuid AND withdrawn_at IS NULL`,
      [new Date(oneHourAgoMs - 60_000).toISOString(), VRM_TEAM_EMP_UUID]
    );

    const empACallTime = new Date(oneHourAgoMs + 60_000).toISOString();
    const empAUpload = await callApi(app, 'POST', '/api/v1/call-tracking/calls/batch', {
      headers: { Authorization: `Bearer ${vrmEmpTeamToken}` },
      body: {
        deviceId: empADeviceId,
        calls: [
          {
            deviceCallId: '7001',
            phoneNumber: '+91 97777 11111',
            callType: 'outgoing',
            startedAt: empACallTime,
            durationSeconds: 65,
            simSlot: 'SIM 1',
          },
        ],
      },
    });
    expect(empAUpload.status).toBe(200);
    expect(empAUpload.body.data.inserted).toBe(1);

    // 2. Employee B (Divya) logs into the EXACT SAME physical phone.
    //    First confirm Employee B's GET /consent does NOT list this shared phone yet!
    const empBConsentBefore = await callApi(app, 'GET', '/api/v1/call-tracking/consent', {
      headers: { Authorization: `Bearer ${vrmEmpOtherToken}` },
    });
    expect(empBConsentBefore.status).toBe(200);
    const empBHasShared = (empBConsentBefore.body.data.devices || []).some(
      (d: any) => d.deviceIdentifier === sharedPhoneId && d.isActive
    );
    expect(empBHasShared).toBe(false);

    // Even if Employee B tries to pass Employee A's deviceId directly -> 404 CALL_DEVICE_NOT_FOUND
    const hijackRes = await callApi(app, 'POST', '/api/v1/call-tracking/calls/batch', {
      headers: { Authorization: `Bearer ${vrmEmpOtherToken}` },
      body: {
        deviceId: empADeviceId,
        calls: [
          {
            deviceCallId: '7002',
            phoneNumber: '+91 97777 22222',
            callType: 'outgoing',
            startedAt: new Date().toISOString(),
            durationSeconds: 30,
            simSlot: 'SIM 1',
          },
        ],
      },
    });
    expect(hijackRes.status).toBe(404);

    // 3. Employee B accepts consent & registers the shared phone under Employee B
    await new Promise((r) => setTimeout(r, 15));
    const empBReg = await callApi(app, 'POST', '/api/v1/call-tracking/devices/register', {
      headers: { Authorization: `Bearer ${vrmEmpOtherToken}` },
      body: {
        deviceIdentifier: sharedPhoneId,
        phoneModel: 'samsung SM-S931B',
        androidVersion: 'Android 17',
        appVersion: '1.2.46+59',
        selectedOfficeSim: 'SIM 1',
        selectedSimSlot: 1,
      },
    });
    expect(empBReg.status).toBe(200);
    const empBDeviceId = empBReg.body.data.id;
    expect(empBDeviceId).not.toBe(empADeviceId);
    const empBEnrolledMs = new Date(empBReg.body.data.createdAt).getTime();

    // 4. Employee A's old device row for the shared phone is now INACTIVE -> stale upload blocked (403)!
    const staleEmpAUpload = await callApi(app, 'POST', '/api/v1/call-tracking/calls/batch', {
      headers: { Authorization: `Bearer ${vrmEmpTeamToken}` },
      body: {
        deviceId: empADeviceId,
        calls: [
          {
            deviceCallId: '7003',
            phoneNumber: '+91 97777 33333',
            callType: 'outgoing',
            startedAt: new Date(empBEnrolledMs + 1_000).toISOString(),
            durationSeconds: 45,
            simSlot: 'SIM 1',
          },
        ],
      },
    });
    expect(staleEmpAUpload.status).toBe(403);
    expect(staleEmpAUpload.body.error.code).toBe('CALL_DEVICE_INACTIVE');

    // 5. Employee B tries uploading a call from BEFORE B's enrolment (Employee A's time)
    //    plus 1 call AFTER B's enrolment -> ONLY the post-enrolment call may upload!
    const empBUpload = await callApi(app, 'POST', '/api/v1/call-tracking/calls/batch', {
      headers: { Authorization: `Bearer ${vrmEmpOtherToken}` },
      body: {
        deviceId: empBDeviceId,
        calls: [
          {
            deviceCallId: '7001',
            phoneNumber: '+91 97777 11111',
            callType: 'outgoing',
            startedAt: empACallTime, // made before Employee B enrolled on this phone!
            durationSeconds: 65,
            simSlot: 'SIM 1',
          },
          {
            deviceCallId: '7010',
            phoneNumber: '+91 97777 44444',
            callType: 'incoming',
            startedAt: new Date(empBEnrolledMs + 2_000).toISOString(),
            durationSeconds: 80,
            simSlot: 'SIM 1',
          },
        ],
      },
    });
    expect(empBUpload.status).toBe(200);
    expect(empBUpload.body.data.inserted).toBe(1);
    expect(empBUpload.body.data.rejectedPreConsent).toBe(1);
  });
});
