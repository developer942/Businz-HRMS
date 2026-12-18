import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import bcrypt from 'bcrypt';
import fs from 'node:fs';
import path from 'node:path';
import jwt from 'jsonwebtoken';
import nodemailer from 'nodemailer';
import { PGlite } from '@electric-sql/pglite';
import { uuid_ossp } from '@electric-sql/pglite/contrib/uuid_ossp';
import { citext } from '@electric-sql/pglite/contrib/citext';
import { tenantTxStorage } from '../src/config/tenantTxContext.js';

const ROOT_DIR = path.resolve(import.meta.dirname, '..', '..');
const MIGRATIONS_DIR = path.join(ROOT_DIR, 'backend', 'migrations');
const VPS_DB_DIR = path.join(ROOT_DIR, 'deploy', 'vps', 'db');

const pgliteHolder = vi.hoisted(() => ({
  db: null as PGlite | null,
  simulateNonOwnerAppRole: false,
  enforceCompanySettingsRls: false,
}));

vi.mock('../src/config/database.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/config/database.js')>();

  const runQuery = async (text: string, values: unknown[] = []) => {
    if (!pgliteHolder.db) throw new Error('PGlite not initialized');

    // Simulate non-owner PostgreSQL role (hrms_app_user): DDL like CREATE TABLE/INDEX fails with ownership error!
    if (
      pgliteHolder.simulateNonOwnerAppRole &&
      /^\s*(CREATE\s+TABLE|CREATE\s+INDEX|ALTER\s+TABLE)/i.test(text)
    ) {
      throw new Error('must be owner of table auth_refresh_tokens');
    }

    const activeTenant = tenantTxStorage.getStore();

    // Simulate strict FORCE ROW LEVEL SECURITY on public.company_settings:
    // queries executed WITHOUT tenantTxStorage context return 0 rows (just like live hrms_app_user NOBYPASSRLS).
    if (
      pgliteHolder.enforceCompanySettingsRls &&
      /\bcompany_settings\b/i.test(text) &&
      !activeTenant
    ) {
      if (/^\s*SELECT\b/i.test(text)) {
        return { rows: [], rowCount: 0, command: 'SELECT', oid: 0, fields: [] } as any;
      }
      throw new Error('new row violates row-level security policy for table "company_settings"');
    }

    if (activeTenant) {
      await pgliteHolder.db.query(
        `SELECT set_config('app.current_company_id', $1, false), set_config('app.is_platform_super_admin', $2, false)`,
        [activeTenant.companyId || '', activeTenant.isPlatformSuperAdmin ? 'true' : 'false']
      );
    } else {
      await pgliteHolder.db.query(
        `SELECT set_config('app.current_company_id', '', false), set_config('app.is_platform_super_admin', 'false', false)`
      );
    }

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
      return actual.runWithTenantContext(companyId, isPlatformSuperAdmin, async () => {
        await pgliteHolder.db!.exec('BEGIN');
        try {
          const res = await work({ query: runQuery });
          await pgliteHolder.db!.exec('COMMIT');
          return res;
        } catch (err) {
          await pgliteHolder.db!.exec('ROLLBACK');
          throw err;
        }
      });
    }),
    hasDatabaseTable: vi.fn(async (table: string) => {
      if (!pgliteHolder.db) return false;
      const res = await pgliteHolder.db.query(
        `SELECT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = $1) AS exists`,
        [String(table || '').trim().toLowerCase()]
      );
      return Boolean((res.rows[0] as any)?.exists);
    }),
    hasDatabaseColumn: vi.fn(async (table: string, column: string) => {
      if (!pgliteHolder.db) return false;
      const res = await pgliteHolder.db.query(
        `SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2) AS exists`,
        [String(table || '').trim().toLowerCase(), String(column || '').trim().toLowerCase()]
      );
      return Boolean((res.rows[0] as any)?.exists);
    }),
  };
});

import { app } from '../src/app.js';
import { refreshSessionRepository } from '../src/repositories/refreshSessionRepository.js';
import { settingsRepository } from '../src/repositories/settingsRepository.js';
import { authRepository } from '../src/repositories/authRepository.js';
import { getCompanySmtpTransporter, sendPasswordResetOtpEmail } from '../src/services/emailService.js';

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
    } catch {}
    return { status: res.status, body: parsed };
  } finally {
    await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
  }
}

describe('Persistent Mobile Login & Persistent SMTP Connection Regression Suite', () => {
  let db: PGlite;
  const pw = 'PersistentPass@2026!';
  let ceoToken = '';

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
    await runSqlFile(db, path.join(MIGRATIONS_DIR, '028_performance_and_refresh_sessions.sql'));
    await runSqlFile(db, path.join(MIGRATIONS_DIR, '041_employee_directory_permanent_integrity.sql'));

    const hash = await bcrypt.hash(pw, 10);
    await db.query(
      `INSERT INTO public.departments (id, name, code, budget) VALUES
         ('11111111-1111-4111-8111-000000000001'::uuid, 'Management', 'MGMT', 0),
         ('11111111-1111-4111-8111-000000000002'::uuid, 'Engineering', 'ENG', 0)`
    );
    await db.query(
      `INSERT INTO public.employees (id, employee_id, first_name, last_name, email, department_id, designation, status, password, must_change_password, account_status, role_id)
       VALUES
         ('22222222-2222-4222-8222-000000000001'::uuid, 'VRM-001', 'Velmurugan', 'M', 'ceo@vrm.local', '11111111-1111-4111-8111-000000000001'::uuid, 'CEO', 'Active', $1, FALSE, 'ACTIVE', '42a8b0c3-22e5-40a0-bf78-2dd14475c6d6'::uuid),
         ('22222222-2222-4222-8222-000000000027'::uuid, 'VRM-027', 'Ahilesh', 'K', 'emp@vrm.local', '11111111-1111-4111-8111-000000000002'::uuid, 'Developer', 'Active', $1, FALSE, 'ACTIVE', '965e3410-4ab8-4930-9740-89aa34216ac3'::uuid)`,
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

    pgliteHolder.db = db;
    // Enable strict production role simulations: non-owner hrms_app_user + FORCE RLS on company_settings
    pgliteHolder.simulateNonOwnerAppRole = true;
    pgliteHolder.enforceCompanySettingsRls = true;
    refreshSessionRepository.resetMemoryStoreForTests();

    const ceoLogin = await callApi(app, 'POST', '/api/v1/auth/login', {
      body: { identifier: 'ceo@vrm.local', password: pw },
    });
    expect(ceoLogin.status).toBe(200);
    ceoToken = ceoLogin.body.data.accessToken;
  }, 60_000);

  afterAll(async () => {
    pgliteHolder.simulateNonOwnerAppRole = false;
    pgliteHolder.enforceCompanySettingsRls = false;
    pgliteHolder.db = null;
    if (db) await db.close();
  });

  describe('1. Mobile Persistent Login (Never Auto-Logs Out Until Explicit Logout)', () => {
    it('Persists mobile refresh token to PostgreSQL under non-owner role, survives simulated server restarts & repeated cellular retries, and only logs out on explicit logout', async () => {
      // 1. Mobile employee logs in
      const loginRes = await callApi(app, 'POST', '/api/v1/auth/login', {
        headers: { 'X-Client-Platform': 'mobile', 'User-Agent': 'Dart/3.4 (dart:io)' },
        body: { identifier: 'emp@vrm.local', password: pw },
      });
      expect(loginRes.status).toBe(200);
      const { accessToken, refreshToken } = loginRes.body.data;
      expect(accessToken).toBeTruthy();
      expect(refreshToken).toBeTruthy();

      // Mobile access JWT should have generous 7-day validity (still checked live on every request)
      const decodedAccess: any = jwt.decode(accessToken);
      const accessTtlDays = Math.round((decodedAccess.exp - decodedAccess.iat) / (24 * 60 * 60));
      expect(accessTtlDays).toBe(7);

      // 2. Verify refresh token was ACTUALLY written to PostgreSQL (not RAM fallback!) even though DDL throws ownership error!
      const tokenHash = refreshSessionRepository.hashToken(refreshToken);
      const dbRow = await db.query(
        `SELECT employee_code, active_company_id, revoked_at, expires_at FROM public.auth_refresh_tokens WHERE token_hash = $1`,
        [tokenHash]
      );
      expect(dbRow.rows.length).toBe(1);
      expect(dbRow.rows[0].employee_code).toBe('VRM-027');
      expect(dbRow.rows[0].active_company_id).toBe('company-a');
      expect(dbRow.rows[0].revoked_at).toBeNull();

      // 3. Simulate FULL backend container restart / redeploy (wipe all process RAM caches)
      refreshSessionRepository.resetMemoryStoreForTests();
      authRepository.invalidateUserCache();

      // 4. First morning refresh succeeds seamlessly from PostgreSQL
      const refresh1 = await callApi(app, 'POST', '/api/v1/auth/refresh', {
        headers: { 'X-Client-Platform': 'mobile', 'User-Agent': 'Dart/3.4 (dart:io)' },
        body: { refreshToken },
      });
      expect(refresh1.status).toBe(200);
      expect(refresh1.body.data.accessToken).toBeTruthy();
      expect(refresh1.body.data.refreshToken).toBe(refreshToken);
      expect(refresh1.body.data.user.employeeId).toBe('VRM-027');

      // 5. Simulate dropped cellular response / concurrent wakeup retrying the EXACT same refreshToken multiple times
      const [refresh2, refresh3] = await Promise.all([
        callApi(app, 'POST', '/api/v1/auth/refresh', {
          headers: { 'X-Client-Platform': 'mobile' },
          body: { refreshToken },
        }),
        callApi(app, 'POST', '/api/v1/auth/refresh', {
          headers: { 'X-Client-Platform': 'mobile' },
          body: { refreshToken },
        }),
      ]);
      expect(refresh2.status).toBe(200);
      expect(refresh3.status).toBe(200);

      // 6. Fresh access token works on /auth/me
      const meRes = await callApi(app, 'GET', '/api/v1/auth/me', {
        headers: { Authorization: `Bearer ${refresh2.body.data.accessToken}` },
      });
      expect(meRes.status).toBe(200);
      expect(meRes.body.data.employeeId).toBe('VRM-027');

      // 7. Explicit employee Logout revokes the token family in PostgreSQL immediately
      const logoutRes = await callApi(app, 'POST', '/api/v1/auth/logout', {
        headers: { Authorization: `Bearer ${refresh2.body.data.accessToken}` },
        body: { refreshToken },
      });
      expect(logoutRes.status).toBe(200);

      // 8. Refresh after explicit logout is IMMEDIATELY rejected with 401 HRMS_TOKEN_REVOKED
      const refreshAfterLogout = await callApi(app, 'POST', '/api/v1/auth/refresh', {
        headers: { 'X-Client-Platform': 'mobile' },
        body: { refreshToken },
      });
      expect(refreshAfterLogout.status).toBe(401);
      expect(refreshAfterLogout.body.error.code).toBe('HRMS_TOKEN_REVOKED');
    });

    it('Preserves strict short timeout for Platform Super Admin accounts', async () => {
      const saLogin = await callApi(app, 'POST', '/api/v1/auth/login', {
        headers: { 'X-Client-Platform': 'mobile' },
        body: { identifier: 'platform@businz.local', password: pw },
      });
      expect(saLogin.status).toBe(200);
      const decoded: any = jwt.decode(saLogin.body.data.accessToken);
      const ttlMinutes = Math.round((decoded.exp - decoded.iat) / 60);
      expect(ttlMinutes).toBeLessThanOrEqual(30);
    });
  });

  describe('2. Persistent SMTP Connection Under FORCE RLS Across Restarts Until Explicit Disconnect', () => {
    it('Persists connected=true on Test Connection, hydrates under FORCE RLS after restart without re-testing, and only disconnects when explicitly disconnected', async () => {
      const verifyMock = vi.fn().mockResolvedValue(true);
      const sendMailMock = vi.fn().mockResolvedValue({ messageId: '<verified@gmail.com>' });
      const createTransportSpy = vi.spyOn(nodemailer, 'createTransport').mockReturnValue({
        verify: verifyMock,
        sendMail: sendMailMock,
      } as any);

      try {
        // 1. Admin runs Test Connection once via Web Settings
        const testRes = await callApi(app, 'POST', '/api/v1/settings/smtp/test-connection', {
          headers: { Authorization: `Bearer ${ceoToken}` },
          body: {
            smtpHost: 'smtp.gmail.com',
            smtpPort: 587,
            senderEmail: 'developer@businz.com',
            appPassword: 'abcd efgh ijkl mnop',
          },
        });
        expect(testRes.status).toBe(200);
        expect(testRes.body.success).toBe(true);
        expect(testRes.body.data.connected).toBe(true);
        expect(testRes.body.data.configured).toBe(true);
        expect(testRes.body.data.hasPassword).toBe(true);
        expect(testRes.body.data.verifiedAt).toBeTruthy();

        // 2. Simulate overnight backend container restart (wipe RAM SMTP cache!)
        settingsRepository.clearSmtpMemoryCacheForTests();

        // 3. Web reloads GET /settings/smtp/config — MUST still report connected=true & maskedPassword
        const getAfterRestart = await callApi(app, 'GET', '/api/v1/settings/smtp/config', {
          headers: { Authorization: `Bearer ${ceoToken}` },
        });
        expect(getAfterRestart.status).toBe(200);
        expect(getAfterRestart.body.data.connected).toBe(true);
        expect(getAfterRestart.body.data.configured).toBe(true);
        expect(getAfterRestart.body.data.smtpHost).toBe('smtp.gmail.com');
        expect(getAfterRestart.body.data.smtpPort).toBe(587);
        expect(getAfterRestart.body.data.senderEmail).toBe('developer@businz.com');
        expect(getAfterRestart.body.data.hasPassword).toBe(true);
        expect(getAfterRestart.body.data.maskedPassword).toContain('••');

        // 4. Wipe RAM again and call email dispatch OUTSIDE any authenticated request context
        // (simulating Forgot Password OTP / Email OTP Login / background scheduler under FORCE RLS!)
        settingsRepository.clearSmtpMemoryCacheForTests();
        const details = await getCompanySmtpTransporter('company-a');
        expect(details).not.toBeNull();
        expect(details!.source).toBe('company');
        expect(details!.host).toBe('smtp.gmail.com');
        expect(details!.port).toBe(587);
        expect(details!.senderEmail).toBe('developer@businz.com');

        // Send an OTP email directly after restart WITHOUT clicking Test Connection
        settingsRepository.clearSmtpMemoryCacheForTests();
        const otpSend = await sendPasswordResetOtpEmail({
          to: 'emp@vrm.local',
          employeeName: 'Ahilesh K',
          employeeCode: 'VRM-027',
          otp: '123456',
          companyId: 'company-a',
        });
        expect(otpSend.status).toBe('SENT');
        expect(sendMailMock).toHaveBeenCalledWith(
          expect.objectContaining({
            to: 'emp@vrm.local',
            from: expect.stringContaining('developer@businz.com'),
          })
        );

        // 5. Admin explicitly clicks Disconnect -> persists connected=false in PostgreSQL
        const disconnectRes = await callApi(app, 'POST', '/api/v1/settings/smtp/disconnect', {
          headers: { Authorization: `Bearer ${ceoToken}` },
        });
        expect(disconnectRes.status).toBe(200);
        expect(disconnectRes.body.data.connected).toBe(false);
        expect(disconnectRes.body.data.configured).toBe(false);
        expect(disconnectRes.body.data.disconnectedAt).toBeTruthy();

        // 6. Simulate another restart -> MUST remain disconnected and NOT silently send via .env Hostinger!
        settingsRepository.clearSmtpMemoryCacheForTests();
        const getAfterDisconnect = await callApi(app, 'GET', '/api/v1/settings/smtp/config', {
          headers: { Authorization: `Bearer ${ceoToken}` },
        });
        expect(getAfterDisconnect.status).toBe(200);
        expect(getAfterDisconnect.body.data.connected).toBe(false);
        expect(getAfterDisconnect.body.data.configured).toBe(false);
        expect(getAfterDisconnect.body.data.hasPassword).toBe(true);

        const transporterWhenDisconnected = await getCompanySmtpTransporter('company-a');
        expect(transporterWhenDisconnected).toBeNull();

        // 7. Reconnect using saved encrypted password (empty/masked appPassword) -> connected=true again!
        const reconnectRes = await callApi(app, 'POST', '/api/v1/settings/smtp/test-connection', {
          headers: { Authorization: `Bearer ${ceoToken}` },
          body: {
            smtpHost: 'smtp.gmail.com',
            smtpPort: 587,
            senderEmail: 'developer@businz.com',
            appPassword: '',
          },
        });
        expect(reconnectRes.status).toBe(200);
        expect(reconnectRes.body.data.connected).toBe(true);

        settingsRepository.clearSmtpMemoryCacheForTests();
        const detailsReconnected = await getCompanySmtpTransporter('company-a');
        expect(detailsReconnected).not.toBeNull();
        expect(detailsReconnected!.host).toBe('smtp.gmail.com');
      } finally {
        createTransportSpy.mockRestore();
      }
    });
  });
});
