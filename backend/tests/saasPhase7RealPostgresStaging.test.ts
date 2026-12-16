import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'http';
import bcrypt from 'bcrypt';
import pg from 'pg';

const STAGING_PG_URL = process.env.STAGING_PG_URL || '';
const STAGING_ADMIN_PG_URL = process.env.STAGING_ADMIN_PG_URL || STAGING_PG_URL;
const runStagingSuite = Boolean(STAGING_PG_URL);

describe.skipIf(!runStagingSuite)(
  'Phase 7 — Real PostgreSQL 16.15 Staging (NOBYPASSRLS, FORCE RLS, pg-pool & Express E2E)',
  () => {
    let appPool: pg.Pool;
    let adminPool: pg.Pool;
    let server: Server;
    let baseUrl: string;
    let closeDbFn: (() => Promise<void>) | null = null;
    let vrmExistingEmpId: string;

    const testPass = 'StagingPass@2026!';
    const vrmCeoEmail = 'phase7.vrm.ceo@vrm.staging.local';
    const betaCeoEmail = 'phase7.beta.ceo@beta.staging.local';
    const multiEmail = 'phase7.multi@businz.staging.local';
    const gammaCeoEmail = 'phase7.gamma.ceo@gamma.staging.local';
    const platformEmail = 'phase7.platform@businz.staging.local';

    beforeAll(async () => {
      // Point backend DATABASE_URL to the real staging PostgreSQL 16.15 NOBYPASSRLS role BEFORE importing app
      process.env.DATABASE_URL = STAGING_PG_URL;
      process.env.DATABASE_SSL = 'false';
      process.env.NODE_ENV = 'development';
      process.env.JWT_SECRET = process.env.JWT_SECRET || 'phase7-staging-jwt-secret-key-2026';

      appPool = new pg.Pool({ connectionString: STAGING_PG_URL, max: 4, ssl: false });
      adminPool = new pg.Pool({ connectionString: STAGING_ADMIN_PG_URL, max: 2, ssl: false });

      const hash = await bcrypt.hash(testPass, 10);

      // Seed isolated synthetic test accounts in staging ONLY (preserving all 48 sanitized VRM rows untouched)
      const client = await adminPool.connect();
      try {
        await client.query('BEGIN');
        await client.query(`SELECT set_config('app.is_platform_super_admin', 'true', true)`);

        // Capture one real sanitized VRM employee UUID for IDOR & directory checks
        const vrmEmpRes = await client.query(
          `SELECT id FROM public.employees WHERE company_id = 'company-a' ORDER BY created_at ASC LIMIT 1`
        );
        vrmExistingEmpId = String(vrmEmpRes.rows[0]?.id || '');

        // Ensure company-b has an ACTIVE STANDARD subscription and company-c has a SUSPENDED subscription
        const stdPlan = await client.query(`SELECT id FROM public.subscription_plans WHERE code = 'STANDARD' LIMIT 1`);
        const basicPlan = await client.query(`SELECT id FROM public.subscription_plans WHERE code = 'BASIC' LIMIT 1`);
        const stdPlanId = stdPlan.rows[0].id;
        const basicPlanId = basicPlan.rows[0].id;

        await client.query(
          `INSERT INTO public.company_subscriptions (company_id, plan_id, status, billing_cycle, current_period_start, current_period_end)
           VALUES ('company-b', $1, 'ACTIVE', 'MONTHLY', NOW() - INTERVAL '1 day', NOW() + INTERVAL '30 days')
           ON CONFLICT (company_id) DO UPDATE SET plan_id = EXCLUDED.plan_id, status = 'ACTIVE', current_period_end = EXCLUDED.current_period_end`,
          [stdPlanId]
        );
        await client.query(
          `INSERT INTO public.company_subscriptions (company_id, plan_id, status, billing_cycle, current_period_start, current_period_end)
           VALUES ('company-c', $1, 'SUSPENDED', 'MONTHLY', NOW() - INTERVAL '40 days', NOW() - INTERVAL '10 days')
           ON CONFLICT (company_id) DO UPDATE SET plan_id = EXCLUDED.plan_id, status = 'SUSPENDED', current_period_end = EXCLUDED.current_period_end`,
          [basicPlanId]
        );

        // Enable core + HRMS modules on company-b using canonical modules_catalog keys
        const mods = [
          'dashboard', 'employees', 'attendance', 'leave', 'payroll',
          'finance_claims', 'petty_cash', 'advance_salary', 'tasks', 'tracking', 'ai_chatbot'
        ];
        for (const m of mods) {
          await client.query(
            `INSERT INTO public.company_module_entitlements (company_id, module_key, is_enabled)
             VALUES ('company-b', $1, true)
             ON CONFLICT (company_id, module_key) DO UPDATE SET is_enabled = true`,
            [m]
          );
        }

        // Upsert 5 synthetic test platform users in public.users + memberships
        const upsertUser = async (
          email: string,
          fullName: string,
          isPlatformSuperAdmin: boolean
        ): Promise<string> => {
          const existing = await client.query(
            `SELECT id FROM public.users WHERE LOWER(email) = LOWER($1) LIMIT 1`,
            [email]
          );
          if (existing.rows[0]?.id) {
            await client.query(
              `UPDATE public.users
                  SET full_name = $2, password_hash = $3, account_status = 'ACTIVE',
                      is_platform_super_admin = $4, platform_role = $5
                WHERE id = $1::uuid`,
              [existing.rows[0].id, fullName, hash, isPlatformSuperAdmin, isPlatformSuperAdmin ? 'PLATFORM_SUPER_ADMIN' : null]
            );
            return String(existing.rows[0].id);
          }
          const r = await client.query(
            `INSERT INTO public.users (email, full_name, password_hash, account_status, is_platform_super_admin, platform_role)
             VALUES ($1, $2, $3, 'ACTIVE', $4, $5)
             RETURNING id`,
            [email, fullName, hash, isPlatformSuperAdmin, isPlatformSuperAdmin ? 'PLATFORM_SUPER_ADMIN' : null]
          );
          return String(r.rows[0].id);
        };

        const vrmCeoUid = await upsertUser(vrmCeoEmail, 'Phase7 VRM CEO', false);
        const betaCeoUid = await upsertUser(betaCeoEmail, 'Phase7 Beta CEO', false);
        const multiUid = await upsertUser(multiEmail, 'Phase7 Multi Switcher', false);
        const gammaCeoUid = await upsertUser(gammaCeoEmail, 'Phase7 Gamma CEO', false);
        await upsertUser(platformEmail, 'Phase7 Platform Super Admin', true);

        const upsertMembership = async (
          userId: string,
          companyId: string,
          roleKey: string,
          roleLabel: string,
          empCode: string,
          isDefault: boolean
        ) => {
          await client.query(
            `INSERT INTO public.company_memberships (user_id, company_id, employee_code, role_key, role_label, status, is_billing_admin, is_default)
             VALUES ($1::uuid, $2, $3, $4, $5, 'ACTIVE', true, $6)
             ON CONFLICT (user_id, company_id) DO UPDATE SET
               role_key = EXCLUDED.role_key,
               role_label = EXCLUDED.role_label,
               status = 'ACTIVE',
               is_default = EXCLUDED.is_default`,
            [userId, companyId, empCode, roleKey, roleLabel, isDefault]
          );
        };

        await upsertMembership(vrmCeoUid, 'company-a', 'ceo', 'CEO', 'P7-VRM-CEO', true);
        await upsertMembership(betaCeoUid, 'company-b', 'ceo', 'CEO', 'P7-BETA-CEO', true);
        await upsertMembership(multiUid, 'company-a', 'ceo', 'CEO', 'P7-MULTI-A', true);
        await upsertMembership(multiUid, 'company-b', 'hr', 'HR Manager', 'P7-MULTI-B', false);
        await upsertMembership(gammaCeoUid, 'company-c', 'ceo', 'CEO', 'P7-GAMMA-CEO', true);

        await client.query('COMMIT');
      } catch (e) {
        await client.query('ROLLBACK');
        throw e;
      } finally {
        client.release();
      }

      const { createApp } = await import('../src/app.js');
      const app = createApp();
      const { closeDatabase } = await import('../src/config/database.js');
      closeDbFn = closeDatabase;

      await new Promise<void>((resolve) => {
        server = app.listen(0, '127.0.0.1', () => {
          const addr = server.address();
          const port = typeof addr === 'object' && addr ? addr.port : 0;
          baseUrl = `http://127.0.0.1:${port}`;
          resolve();
        });
      });
    }, 45_000);

    afterAll(async () => {
      if (server) {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
      // Clean up temporary DELTA% companies, synthetic phase7.* accounts, and test payments
      if (adminPool) {
        const client = await adminPool.connect();
        try {
          await client.query('BEGIN');
          await client.query(`SELECT set_config('app.is_platform_super_admin', 'true', true)`);
          await client.query(`DELETE FROM public.company_admin_invites WHERE company_id IN (SELECT id FROM public.companies WHERE company_code LIKE 'DELTA%')`).catch(() => {});
          await client.query(`DELETE FROM public.subscription_history WHERE company_id IN (SELECT id FROM public.companies WHERE company_code LIKE 'DELTA%')`);
          await client.query(`DELETE FROM public.subscription_payments WHERE company_id IN (SELECT id FROM public.companies WHERE company_code LIKE 'DELTA%') OR payment_reference LIKE 'UTR-P7-STG-%'`);
          await client.query(`DELETE FROM public.company_module_entitlements WHERE company_id IN (SELECT id FROM public.companies WHERE company_code LIKE 'DELTA%')`);
          await client.query(`DELETE FROM public.company_subscriptions WHERE company_id IN (SELECT id FROM public.companies WHERE company_code LIKE 'DELTA%')`);
          await client.query(`DELETE FROM public.company_memberships WHERE company_id IN (SELECT id FROM public.companies WHERE company_code LIKE 'DELTA%')`);
          await client.query(`DELETE FROM public.employees WHERE company_id IN (SELECT id FROM public.companies WHERE company_code LIKE 'DELTA%')`);
          await client.query(`DELETE FROM public.departments WHERE company_id IN (SELECT id FROM public.companies WHERE company_code LIKE 'DELTA%')`);
          await client.query(`DELETE FROM public.companies WHERE company_code LIKE 'DELTA%'`);
          await client.query(
            `DELETE FROM public.company_memberships
             WHERE user_id IN (SELECT id FROM public.users WHERE LOWER(email) LIKE 'phase7.%@%.staging.local')`
          );
          await client.query(`DELETE FROM public.users WHERE LOWER(email) LIKE 'phase7.%@%.staging.local'`);
          await client.query('COMMIT');
        } catch {
          await client.query('ROLLBACK').catch(() => {});
        } finally {
          client.release();
        }
        await adminPool.end();
      }
      if (appPool) await appPool.end();
      if (closeDbFn) await closeDbFn();
    });

    it('1. Verifies real PostgreSQL 16.15 NOBYPASSRLS role & 24 concurrent pooled transactions with zero context leak', async () => {
      const meta = await appPool.query(`
        SELECT version() AS ver, current_user AS usr,
               (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS is_super,
               (SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user) AS bypass_rls
      `);
      expect(meta.rows[0].ver).toContain('PostgreSQL 16');
      expect(meta.rows[0].usr).toBe('hrms_staging_app');
      expect(meta.rows[0].is_super).toBe(false);
      expect(meta.rows[0].bypass_rls).toBe(false);

      // Fail-closed unscoped query must return 0 rows under FORCE RLS
      const unscoped = await appPool.query(`SELECT count(*)::int AS cnt FROM public.employees`);
      expect(unscoped.rows[0].cnt).toBe(0);

      // Run 24 simultaneous interleaved Company A / B / C transactions across a 4-connection pg-pool
      const tenants: Array<{ companyId: string; expectedMin: number; expectedMax: number }> = [
        { companyId: 'company-a', expectedMin: 48, expectedMax: 48 },
        { companyId: 'company-b', expectedMin: 1, expectedMax: 20 },
        { companyId: 'company-c', expectedMin: 1, expectedMax: 20 },
      ];

      const tasks = Array.from({ length: 24 }, (_, idx) => {
        const t = tenants[idx % tenants.length];
        return (async () => {
          const client = await appPool.connect();
          try {
            await client.query('BEGIN');
            await client.query(`SELECT set_config('app.current_company_id', $1, true)`, [t.companyId]);
            const r = await client.query<{ cnt: number; foreign_cnt: number }>(
              `SELECT count(*)::int AS cnt,
                      count(*) FILTER (WHERE company_id <> $1)::int AS foreign_cnt
                 FROM public.employees`,
              [t.companyId]
            );
            await client.query('COMMIT');
            return { companyId: t.companyId, ...r.rows[0], expectedMin: t.expectedMin, expectedMax: t.expectedMax };
          } finally {
            client.release();
          }
        })();
      });

      const results = await Promise.all(tasks);
      for (const res of results) {
        expect(res.foreign_cnt).toBe(0);
        expect(res.cnt).toBeGreaterThanOrEqual(res.expectedMin);
        expect(res.cnt).toBeLessThanOrEqual(res.expectedMax);
      }

      // Verify connection pool context reset to NULL after transactions finish
      const afterCtx = await appPool.query(`SELECT public.current_app_company_id() AS cid`);
      expect(afterCtx.rows[0].cid).toBeNull();
    });

    it('2. Verifies VRM (company-a) login & core HRMS modules against real PG 16.15 with FORCE RLS + NOBYPASSRLS', async () => {
      const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: vrmCeoEmail, password: testPass }),
      });
      expect(loginRes.status).toBe(200);
      const loginBody: any = await loginRes.json();
      const vrmToken = loginBody.data.accessToken;
      expect(vrmToken).toBeTruthy();
      expect(loginBody.data.user.company_id).toBe('company-a');
      expect(loginBody.data.user.isGrandfathered).toBe(true);

      const authHeaders = { Authorization: `Bearer ${vrmToken}` };

      // Employee Directory: sees ALL 48 sanitized VRM employees, ZERO Company B/C rows
      const empRes = await fetch(`${baseUrl}/api/v1/employees`, { headers: authHeaders });
      expect(empRes.status).toBe(200);
      const empBody: any = await empRes.json();
      const emps = Array.isArray(empBody.data) ? empBody.data : [];
      expect(emps.length).toBe(48);
      expect(emps.some((e: any) => e.employeeId === 'BETA-001' || e.employeeId === 'GAMMA-001')).toBe(false);

      // Core VRM HRMS modules all succeed cleanly under FORCE RLS + NOBYPASSRLS
      const moduleEndpoints = [
        '/api/v1/attendance',
        '/api/v1/leaves',
        '/api/v1/tracking/assignments',
        '/api/v1/payroll/records',
        '/api/v1/field-allowance/requests',
        '/api/v1/petty-cash/requests',
        '/api/v1/advance-salary',
        '/api/v1/workspace/tasks',
      ];
      for (const ep of moduleEndpoints) {
        const r = await fetch(`${baseUrl}${ep}`, { headers: authHeaders });
        expect(r.status, `Expected 200 for VRM ${ep}`).toBe(200);
      }

      // Company CEO must be blocked from Platform Super Admin APIs (403)
      const platAttempt = await fetch(`${baseUrl}/api/v1/saas/dashboard`, { headers: authHeaders });
      expect(platAttempt.status).toBe(403);
    }, 60_000);

    it('3. Verifies Company B isolation, IDOR rejection, forged X-Company-Id blocking & Multi-Company switching on real PG 16.15', async () => {
      // Company B login
      const betaLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: betaCeoEmail, password: testPass }),
      });
      expect(betaLogin.status).toBe(200);
      const betaToken = ((await betaLogin.json()) as any).data.accessToken;

      // Company B sees ONLY its own Beta employees (0 VRM or Company C rows)
      const betaEmpsRes = await fetch(`${baseUrl}/api/v1/employees`, {
        headers: { Authorization: `Bearer ${betaToken}` },
      });
      expect(betaEmpsRes.status).toBe(200);
      const betaEmps = ((await betaEmpsRes.json()) as any).data;
      expect(betaEmps.length).toBeGreaterThanOrEqual(1);
      expect(betaEmps.some((e: any) => e.employeeId === 'BETA-001')).toBe(true);
      expect(betaEmps.some((e: any) => e.employeeId === 'GAMMA-001' || e.id === vrmExistingEmpId)).toBe(false);

      // Cross-tenant IDOR attempt on real VRM employee UUID -> 404
      if (vrmExistingEmpId) {
        const idorRes = await fetch(`${baseUrl}/api/v1/employees/${vrmExistingEmpId}`, {
          headers: { Authorization: `Bearer ${betaToken}` },
        });
        expect([403, 404]).toContain(idorRes.status);
      }

      // Forged X-Company-Id header -> 403 TENANT_CONTEXT_MISMATCH
      const spoofRes = await fetch(`${baseUrl}/api/v1/employees`, {
        headers: { Authorization: `Bearer ${betaToken}`, 'X-Company-Id': 'company-a' },
      });
      expect(spoofRes.status).toBe(403);

      // Multi-company user login -> company selection -> switch company-a <-> company-b
      const multiLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: multiEmail, password: testPass }),
      });
      expect(multiLogin.status).toBe(200);
      const multiBody: any = await multiLogin.json();
      expect(multiBody.data.requiresCompanySelection).toBe(true);
      expect(multiBody.data.memberships.length).toBeGreaterThanOrEqual(2);

      const selRes = await fetch(`${baseUrl}/api/v1/auth/select-company`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          companySelectionToken: multiBody.data.companySelectionToken,
          companyId: 'company-a',
        }),
      });
      expect(selRes.status).toBe(200);
      const selToken = ((await selRes.json()) as any).data.accessToken;

      const listRes = await fetch(`${baseUrl}/api/v1/auth/companies`, {
        headers: { Authorization: `Bearer ${selToken}` },
      });
      expect(listRes.status).toBe(200);
      const listBody: any = await listRes.json();
      expect(listBody.data.memberships.length).toBeGreaterThanOrEqual(2);

      const switchRes = await fetch(`${baseUrl}/api/v1/auth/switch-company`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${selToken}` },
        body: JSON.stringify({ companyId: 'company-b' }),
      });
      expect(switchRes.status).toBe(200);
      const switchedToken = ((await switchRes.json()) as any).data.accessToken;

      const switchedEmps = ((await (await fetch(`${baseUrl}/api/v1/employees`, {
        headers: { Authorization: `Bearer ${switchedToken}` },
      })).json()) as any).data;
      expect(switchedEmps.length).toBeGreaterThanOrEqual(1);
      expect(switchedEmps.some((e: any) => e.employeeId === 'BETA-001')).toBe(true);
      expect(switchedEmps.some((e: any) => e.id === vrmExistingEmpId)).toBe(false);
    }, 60_000);

    it('4. Verifies Platform Super Admin Portal, Company Onboarding, Dynamic Modules & Suspended Company Reactivation on real PG 16.15', async () => {
      // Suspended Company C login is strictly blocked (403 COMPANY_SUSPENDED) while preserving all data
      const gammaLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: gammaCeoEmail, password: testPass }),
      });
      expect(gammaLogin.status).toBe(403);
      const gammaBlockedBody: any = await gammaLogin.json();
      expect(gammaBlockedBody.error?.code).toBe('COMPANY_SUSPENDED');

      // Platform Super Admin logs in
      const platLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: platformEmail, password: testPass }),
      });
      expect(platLogin.status).toBe(200);
      const platToken = ((await platLogin.json()) as any).data.accessToken;
      const platHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${platToken}` };

      // Record pending renewal payment for suspended Company C via Super Admin
      const utrRef = `UTR-P7-STG-${Date.now()}`;
      const paySubmit = await fetch(`${baseUrl}/api/v1/saas/payments/record`, {
        method: 'POST',
        headers: platHeaders,
        body: JSON.stringify({
          companyId: 'company-c',
          planCode: 'BASIC',
          billingPeriod: 'MONTHLY',
          amount: 4999,
          paymentMethod: 'BANK_TRANSFER',
          paymentReference: utrRef,
          verifyImmediately: false,
        }),
      });
      expect(paySubmit.status).toBe(201);
      const paymentId = ((await paySubmit.json()) as any).data.id;

      // Dashboard real aggregates
      const dashRes = await fetch(`${baseUrl}/api/v1/saas/dashboard`, { headers: platHeaders });
      expect(dashRes.status).toBe(200);
      const dashBody: any = await dashRes.json();
      expect(dashBody.data.totalCompanies).toBeGreaterThanOrEqual(3);
      expect(dashBody.data.totalActiveEmployees).toBeGreaterThanOrEqual(35);

      // Onboard new company with unique code and 7-day trial
      const deltaCode = `DELTA${Date.now().toString().slice(-5)}`;
      const createRes = await fetch(`${baseUrl}/api/v1/saas/companies`, {
        method: 'POST',
        headers: platHeaders,
        body: JSON.stringify({
          companyCode: deltaCode,
          name: `Delta Staging Corp ${deltaCode}`,
          planCode: 'STANDARD',
          startTrial: true,
          trialDays: 7,
        }),
      });
      expect(createRes.status).toBe(201);
      const createData = ((await createRes.json()) as any).data;
      const deltaId = createData?.company?.companyId || createData?.company?.id || createData?.companyId || createData?.id;
      expect(deltaId).toBeTruthy();

      // Dynamic module toggle OFF then ON on DELTA7
      const modOff = await fetch(`${baseUrl}/api/v1/saas/companies/${deltaId}/modules`, {
        method: 'PUT',
        headers: platHeaders,
        body: JSON.stringify({ moduleKey: 'ai_chatbot', isEnabled: false }),
      });
      expect(modOff.status).toBe(200);

      const modOn = await fetch(`${baseUrl}/api/v1/saas/companies/${deltaId}/modules`, {
        method: 'PUT',
        headers: platHeaders,
        body: JSON.stringify({ moduleKey: 'ai_chatbot', isEnabled: true }),
      });
      expect(modOn.status).toBe(200);

      // Verify payment & reactivate Company C
      const verifyPay = await fetch(`${baseUrl}/api/v1/saas/payments/${paymentId}/verify`, {
        method: 'POST',
        headers: platHeaders,
        body: JSON.stringify({ action: 'VERIFY', reason: 'Phase 7 real-PG staging verification' }),
      });
      expect(verifyPay.status).toBe(200);

      // Company C can now log in again and immediately regains access to its preserved GAMMA-001 employee
      const gammaLoginAfter = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: gammaCeoEmail, password: testPass }),
      });
      expect(gammaLoginAfter.status).toBe(200);
      const gammaToken = ((await gammaLoginAfter.json()) as any).data.accessToken;

      const unblockedRes = await fetch(`${baseUrl}/api/v1/employees`, {
        headers: { Authorization: `Bearer ${gammaToken}` },
      });
      expect(unblockedRes.status).toBe(200);
      const gammaEmps = ((await unblockedRes.json()) as any).data;
      expect(gammaEmps.length).toBeGreaterThanOrEqual(1);
      expect(gammaEmps.some((e: any) => e.employeeId === 'GAMMA-001')).toBe(true);
      expect(gammaEmps.some((e: any) => e.id === vrmExistingEmpId || e.employeeId === 'BETA-001')).toBe(false);
    }, 60_000);
  }
);
