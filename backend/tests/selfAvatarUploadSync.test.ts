import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import http from 'node:http';
import jwt from 'jsonwebtoken';

let pgliteDb: PGlite;

vi.mock('../src/config/database.js', async () => {
  const ctxMod = await import('../src/config/tenantTxContext.js');
  const execQuery = async (text: string, params?: unknown[]) => {
    const res = await pgliteDb.query(text, params as any[]);
    return { rows: res.rows, rowCount: res.rows.length };
  };
  return {
    query: vi.fn(execQuery),
    runWithTenantContext: ctxMod.runWithTenantContext,
    withTenantTransaction: async <T>(
      companyId: string | null,
      isPlatformAdmin: boolean,
      fn: (client: any) => Promise<T>
    ): Promise<T> => {
      await pgliteDb.query('BEGIN');
      try {
        await pgliteDb.query(`SELECT set_config('app.current_company_id', $1, true)`, [companyId || '']);
        await pgliteDb.query(
          `SELECT set_config('app.is_platform_super_admin', $1, true)`,
          [isPlatformAdmin ? 'true' : 'false']
        );
        const client = { query: execQuery };
        const result = await ctxMod.runWithTenantContext(companyId, isPlatformAdmin, () => fn(client));
        await pgliteDb.query('COMMIT');
        return result;
      } catch (err) {
        await pgliteDb.query('ROLLBACK');
        throw err;
      }
    },
    hasDatabaseColumn: async (table: string, col: string) => {
      const r = await pgliteDb.query(
        `SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 AND column_name=$2`,
        [table, col]
      );
      return r.rows.length > 0;
    },
    hasDatabaseTable: async (table: string) => {
      const r = await pgliteDb.query(
        `SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name=$1`,
        [table]
      );
      return r.rows.length > 0;
    },
  };
});

import { app } from '../src/app.js';
import { env } from '../src/config/env.js';

const TINY_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

describe('Self-service employee profile photo upload & cross-platform sync (PUT /api/v1/auth/me/avatar)', () => {
  let server: http.Server;
  let baseUrl: string;

  const empAId = '11111111-1111-4111-8111-111111111111';
  const empBId = '22222222-2222-4222-8222-222222222222';

  const empAToken = jwt.sign(
    {
      id: empAId,
      employeeId: 'VRM-027',
      email: 'ahilesh@vrm.local',
      name: 'Ahilesh K',
      role: 'Employee',
      company_id: 'company-a',
      companyId: 'company-a',
    },
    env.JWT_SECRET,
    { expiresIn: '1h' }
  );

  const empBToken = jwt.sign(
    {
      id: empBId,
      employeeId: 'VRM-027', // Same code in another company to prove tenant isolation
      email: 'other@compb.local',
      name: 'Other Staff',
      role: 'Employee',
      company_id: 'company-b',
      companyId: 'company-b',
    },
    env.JWT_SECRET,
    { expiresIn: '1h' }
  );

  beforeAll(async () => {
    pgliteDb = new PGlite();
    await pgliteDb.exec(`
      CREATE TABLE public.departments (id UUID PRIMARY KEY, name TEXT NOT NULL);
      CREATE TABLE public.roles (id UUID PRIMARY KEY, key TEXT NOT NULL, name TEXT NOT NULL);
      CREATE TABLE public.employees (
        id UUID PRIMARY KEY,
        auth_id UUID,
        employee_id TEXT NOT NULL,
        first_name TEXT NOT NULL,
        last_name TEXT NOT NULL,
        email TEXT NOT NULL,
        phone TEXT,
        designation TEXT,
        status TEXT DEFAULT 'Active',
        account_status TEXT DEFAULT 'ACTIVE',
        must_change_password BOOLEAN DEFAULT FALSE,
        credential_email_status TEXT DEFAULT 'SENT',
        credential_email_sent_at TIMESTAMPTZ,
        last_login_at TIMESTAMPTZ,
        password TEXT,
        department_id UUID,
        role_id UUID,
        company_id TEXT NOT NULL DEFAULT 'company-a',
        avatar_url TEXT,
        profile_data JSONB DEFAULT '{}'::jsonb,
        attendance_method TEXT DEFAULT 'Face Attendance',
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
      INSERT INTO public.roles (id, key, name) VALUES ('965e3410-4ab8-4930-9740-89aa34216ac3', 'employee', 'Employee');
      INSERT INTO public.employees (id, employee_id, first_name, last_name, email, designation, role_id, company_id)
      VALUES
        ('${empAId}', 'VRM-027', 'Ahilesh', 'K', 'ahilesh@vrm.local', 'JUNIOR', '965e3410-4ab8-4930-9740-89aa34216ac3', 'company-a'),
        ('${empBId}', 'VRM-027', 'Other', 'Staff', 'other@compb.local', 'Engineer', '965e3410-4ab8-4930-9740-89aa34216ac3', 'company-b');
    `);

    await new Promise<void>((resolve) => {
      server = http.createServer(app).listen(0, '127.0.0.1', () => {
        const addr = server.address() as any;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await pgliteDb.close();
  });

  it('allows an employee to upload their own profile photo, persists to avatar_url + profile_data, returns it on /auth/me, and isolates tenants', async () => {
    // 1. Upload avatar as Company A employee
    const putRes = await fetch(`${baseUrl}/api/v1/auth/me/avatar`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${empAToken}` },
      body: JSON.stringify({ avatarUrl: TINY_PNG_DATA_URL }),
    });
    expect(putRes.status).toBe(200);
    const putJson = (await putRes.json()) as any;
    expect(putJson.success).toBe(true);
    expect(putJson.data.avatarUrl).toBe(TINY_PNG_DATA_URL);

    // 2. Verify PostgreSQL persisted BOTH avatar_url and profile_data.avatar ONLY for Company A
    const dbCheck = await pgliteDb.query(
      `SELECT id, company_id, avatar_url, profile_data->>'avatar' AS pd_avatar FROM public.employees ORDER BY company_id ASC`
    );
    const rowA = dbCheck.rows.find((r: any) => r.company_id === 'company-a') as any;
    const rowB = dbCheck.rows.find((r: any) => r.company_id === 'company-b') as any;
    expect(rowA.avatar_url).toBe(TINY_PNG_DATA_URL);
    expect(rowA.pd_avatar).toBe(TINY_PNG_DATA_URL);
    expect(rowB.avatar_url).toBeNull();
    expect(rowB.pd_avatar).toBeNull();

    // 3. Verify GET /api/v1/auth/me returns the saved photo for both Web & Mobile hydration
    const meRes = await fetch(`${baseUrl}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${empAToken}` },
    });
    expect(meRes.status).toBe(200);
    const meJson = (await meRes.json()) as any;
    expect(meJson.data.avatarUrl).toBe(TINY_PNG_DATA_URL);
    expect(meJson.data.avatar).toBe(TINY_PNG_DATA_URL);

    // 4. Company B user with same employee_id='VRM-027' clearing their photo NEVER touches Company A
    const clearB = await fetch(`${baseUrl}/api/v1/auth/me/avatar`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${empBToken}` },
      body: JSON.stringify({ avatarUrl: null }),
    });
    expect(clearB.status).toBe(200);
    const rowAAfterB = await pgliteDb.query(`SELECT avatar_url FROM public.employees WHERE id = $1::uuid`, [empAId]);
    expect((rowAAfterB.rows[0] as any).avatar_url).toBe(TINY_PNG_DATA_URL);

    // 5. Reject unsafe SVG / script payloads with HTTP 400
    const badRes = await fetch(`${baseUrl}/api/v1/auth/me/avatar`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${empAToken}` },
      body: JSON.stringify({ avatarUrl: 'data:image/svg+xml;base64,PHN2Zz48c2NyaXB0Lz48L3N2Zz4=' }),
    });
    expect(badRes.status).toBe(400);

    // 6. Clear own avatar succeeds and removes both columns cleanly
    const clearA = await fetch(`${baseUrl}/api/v1/auth/me/avatar`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${empAToken}` },
      body: JSON.stringify({ avatarUrl: null }),
    });
    expect(clearA.status).toBe(200);
    const afterClear = await pgliteDb.query(
      `SELECT avatar_url, profile_data->>'avatar' AS pd_avatar FROM public.employees WHERE id = $1::uuid`,
      [empAId]
    );
    expect((afterClear.rows[0] as any).avatar_url).toBeNull();
    expect((afterClear.rows[0] as any).pd_avatar).toBeNull();
  });
});
