import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import http from 'node:http';
import jwt from 'jsonwebtoken';

const { queryMock } = vi.hoisted(() => ({
  queryMock: vi.fn(),
}));

vi.mock('../src/config/database.js', async () => {
  const actual = await vi.importActual<typeof import('../src/config/database.js')>('../src/config/database.js');
  return {
    ...actual,
    query: queryMock,
  };
});

import { app } from '../src/app.js';
import { env } from '../src/config/env.js';

describe('BUSINZ HRMS Connectivity & Security Audit Regression Suite', () => {
  let server: http.Server;
  let baseUrl: string;

  const signToken = (payload: Record<string, any>) =>
    jwt.sign(payload, env.JWT_SECRET, { expiresIn: '1h' });

  const empToken = signToken({
    id: '30000000-0000-4000-8000-000000000004',
    employeeId: 'AUD-004',
    email: 'face@audit.local',
    name: 'Face Worker',
    role: 'Employee',
    company_id: 'company-a',
    tokenVersion: 1,
  });

  const mustChangeToken = signToken({
    id: '30000000-0000-4000-8000-000000000007',
    employeeId: 'AUD-007',
    email: 'temp@audit.local',
    name: 'Temp Pass',
    role: 'Employee',
    company_id: 'company-a',
    mustChangePassword: true,
    tokenVersion: 1,
  });

  const resetPurposeToken = signToken({
    sub: '30000000-0000-4000-8000-000000000001',
    email: 'ceo@audit.local',
    resetId: 'reset-1',
    purpose: 'password_reset',
  });

  beforeAll(async () => {
    queryMock.mockResolvedValue({ rows: [], rowCount: 0 });
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as any;
    baseUrl = `http://127.0.0.1:${addr.port}/api/v1`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const req = async (method: string, path: string, token?: string, body?: any) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const json = await res.json().catch(() => ({}));
    return { status: res.status, json };
  };

  it('blocks password_reset JWT from authenticating on /auth/me (JWT token-type confusion)', async () => {
    const r = await req('GET', '/auth/me', resetPurposeToken);
    expect(r.status).toBe(401);
    expect(r.json?.error?.code).toBe('HRMS_TOKEN_INVALID');
  });

  it('blocks mustChangePassword bypass via query string ?_=/auth/change-password', async () => {
    const r = await req('GET', '/auth/me?_=/auth/change-password', mustChangeToken);
    expect(r.status).toBe(403);
    expect(r.json?.error?.code).toBe('PASSWORD_CHANGE_REQUIRED');
  });

  it('blocks standard Employee from reading another employee salary structure (IDOR)', async () => {
    const r = await req('GET', '/employees/30000000-0000-4000-8000-000000000005/salary-structure', empToken);
    expect(r.status).toBe(403);
  });

  it('blocks standard Employee from reading company payroll runs and previewing colleague payroll', async () => {
    const runs = await req('GET', '/payroll/runs', empToken);
    expect(runs.status).toBe(403);

    const preview = await req('POST', '/payroll/preview', empToken, {
      employee_id: 'AUD-005',
      payroll_month: 11,
      payroll_year: 2026,
    });
    expect(preview.status).toBe(403);
  });

  it('blocks standard Employee from submitting overtime for another employee', async () => {
    const r = await req('POST', '/overtime', empToken, {
      employee_id: 'AUD-005',
      date: '2026-12-01',
      hours: 2,
      reason: 'Unauthorized cross-employee OT',
    });
    expect(r.status).toBe(403);
  });

  it('blocks standard Employee from querying colleague shift-status and org tracking overview', async () => {
    const shift = await req('GET', '/attendance/shift-status?employeeId=AUD-005', empToken);
    expect(shift.status).toBe(403);

    const overview = await req('GET', '/tracking/overview', empToken);
    expect(overview.status).toBe(403);
  });

  it('blocks standard Employee from clearing HR/CEO workflow action notifications', async () => {
    const r = await req('PATCH', '/notifications/actions/leaves/rec-1/handle', empToken);
    expect(r.status).toBe(403);
  });

  it('blocks standard Employee from direct leave_requests/expenses/attendance_records/secret-settings mutations via Data Gateway', async () => {
    const leavePatch = await req('POST', '/data-gateway/proxy', empToken, {
      method: 'PATCH',
      path: '/leave_requests?id=eq.11111111-1111-4111-8111-111111111111',
      body: { status: 'Approved' },
    });
    expect(leavePatch.status).toBe(403);

    const secretWrite = await req('POST', '/data-gateway/proxy', empToken, {
      method: 'PATCH',
      path: '/company_settings?setting_key=eq.smtp_config_company-a',
      body: { setting_key: 'smtp_config_company-a', setting_val: { host: 'evil.local' } },
    });
    expect(secretWrite.status).toBe(403);
  });
});
