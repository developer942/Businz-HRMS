import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import http from 'node:http';
import jwt from 'jsonwebtoken';
import fs from 'node:fs';
import path from 'node:path';
import { app } from '../src/app.js';
import { env } from '../src/config/env.js';

function signToken(payload: Record<string, any>): string {
  return jwt.sign(payload, env.JWT_SECRET, { expiresIn: '1h' });
}

describe('Emergency /rest/v1/ Lockdown & Employee Salary/Bank/Aadhaar Protection', () => {
  const originalFetch = globalThis.fetch;
  let server: http.Server;
  let baseUrl: string;

  const ceoToken = signToken({
    id: '00000000-0000-4000-8000-000000000001',
    employeeId: 'VRM-001',
    name: 'CEO Admin',
    email: 'ceo@vrm.local',
    role: 'CEO',
  });

  const hrToken = signToken({
    id: '00000000-0000-4000-8000-000000000002',
    employeeId: 'VRM-002',
    name: 'HR Manager',
    email: 'hr@vrm.local',
    role: 'HR Manager',
  });

  const empToken = signToken({
    id: '00000000-0000-4000-8000-000000000010',
    employeeId: 'VRM-010',
    name: 'Normal Employee',
    email: 'emp10@vrm.local',
    role: 'Employee',
  });

  const managerToken = signToken({
    id: '00000000-0000-4000-8000-000000000005',
    employeeId: 'VRM-005',
    name: 'Dept Manager',
    email: 'mgr@vrm.local',
    role: 'Department Manager',
  });

  const mockEmployeesPayload = [
    {
      id: '00000000-0000-4000-8000-000000000010',
      employee_id: 'VRM-010',
      first_name: 'Normal',
      last_name: 'Employee',
      email: 'emp10@vrm.local',
      basic_salary: 30000,
      bank_name: 'HDFC',
      account_number: '111122223333',
      ifsc_code: 'HDFC0001111',
      pan_number: 'ABCDE1234F',
      uan_number: '100100100100',
      profile_data: {
        aadhaarNumber: '1234-5678-9012',
        bankDetails: { bankName: 'HDFC', accountNumber: '111122223333', ifscCode: 'HDFC0001111' },
        salaryDetails: { monthlyCtc: 45000, basicSalary: 30000 },
        _versionHistory: [{ basicSalary: 28000 }],
      },
    },
    {
      id: '00000000-0000-4000-8000-000000000020',
      employee_id: 'VRM-020',
      first_name: 'Colleague',
      last_name: 'Staff',
      email: 'emp20@vrm.local',
      phone: '9999988888',
      basic_salary: 85000,
      gross_salary: 120000,
      bank_name: 'ICICI',
      account_number: '999988887777',
      ifsc_code: 'ICIC0009999',
      pan_number: 'ZZZZZ9999Z',
      uan_number: '900900900900',
      aadhaar_number: '9876-5432-1098',
      profile_data: {
        aadhaarNumber: '9876-5432-1098',
        aadhar: '987654321098',
        kyc: { aadhaar: '9876-5432-1098' },
        bankDetails: { bankName: 'ICICI', accountNumber: '999988887777', ifscCode: 'ICIC0009999' },
        salaryDetails: { monthlyCtc: 120000, basicSalary: 85000 },
        documents: [{ type: 'Aadhaar', url: 'https://secret/aadhaar.pdf' }],
        _versionHistory: [{ basicSalary: 80000, bankDetails: { accountNumber: '999988887777' } }],
      },
    },
  ];

  async function apiPost(urlPath: string, token: string | null, body: Record<string, any>) {
    const res = await originalFetch(`${baseUrl}${urlPath}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
    });
    const json = await res.json().catch(() => ({}));
    return { status: res.status, body: json };
  }

  beforeAll(async () => {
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
  });

  beforeEach(() => {
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith(baseUrl)) {
        return originalFetch(input, init);
      }
      if (url.includes('/rest/v1/employees')) {
        return new Response(JSON.stringify(mockEmployeesPayload), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/rest/v1/payroll_records')) {
        return new Response(
          JSON.stringify([
            { id: 'pr-1', employee_id: '00000000-0000-4000-8000-000000000010', net_salary: 40000 },
            { id: 'pr-2', employee_id: '00000000-0000-4000-8000-000000000020', net_salary: 110000 },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/rest/v1/employee_documents')) {
        return new Response(
          JSON.stringify([
            { id: 'doc-1', employee_id: '00000000-0000-4000-8000-000000000010', doc_type: 'Aadhaar' },
            { id: 'doc-2', employee_id: '00000000-0000-4000-8000-000000000020', doc_type: 'Aadhaar' },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/rest/v1/company_settings')) {
        return new Response(
          JSON.stringify([
            {
              setting_key: 'employee_profiles_data',
              setting_val: {
                'VRM-010': {
                  id: '00000000-0000-4000-8000-000000000010',
                  employeeId: 'VRM-010',
                  firstName: 'Normal',
                  bankDetails: { accountNumber: '111122223333' },
                  aadhaarNumber: '1234-5678-9012',
                },
                'VRM-020': {
                  id: '00000000-0000-4000-8000-000000000020',
                  employeeId: 'VRM-020',
                  firstName: 'Colleague',
                  basicSalary: 85000,
                  bankDetails: { accountNumber: '999988887777', ifscCode: 'ICIC0009999' },
                  salaryDetails: { monthlyCtc: 120000 },
                  aadhaarNumber: '9876-5432-1098',
                  documents: [{ name: 'aadhaar.pdf' }],
                  _versionHistory: [{ basicSalary: 80000 }],
                },
              },
            },
            {
              setting_key: 'payroll_records_data',
              setting_val: [
                { id: 'p1', employeeId: 'VRM-010', netSalary: 40000 },
                { id: 'p2', employeeId: 'VRM-020', netSalary: 110000 },
              ],
            },
            {
              setting_key: 'candidates_data',
              setting_val: [{ id: 'c1', name: 'Private Candidate' }],
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as any;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('rejects unauthenticated and legacy vrm_session_* tokens on data gateway with 401', async () => {
    const unauth = await apiPost('/api/v1/data-gateway/proxy', null, {
      path: '/departments?select=*',
      method: 'GET',
    });
    expect(unauth.status).toBe(401);

    const legacy = await apiPost('/api/v1/data-gateway/proxy', 'vrm_session_legacy_token_123', {
      path: '/departments?select=*',
      method: 'GET',
    });
    expect(legacy.status).toBe(401);
  });

  it('redacts ALL colleague salary, bank, Aadhaar, PAN, UAN, documents and _versionHistory for normal Employee on /employees', async () => {
    const res = await apiPost('/api/v1/data-gateway/proxy', empToken, {
      path: '/employees?select=*',
      method: 'GET',
    });

    expect(res.status).toBe(200);
    const rows = res.body.data as any[];
    expect(rows).toHaveLength(2);
    const selfRow = rows.find((r) => r.employee_id === 'VRM-010');
    const otherRow = rows.find((r) => r.employee_id === 'VRM-020');

    expect(selfRow.basic_salary).toBe(30000);
    expect(otherRow.first_name).toBe('Colleague');

    const serializedOther = JSON.stringify(otherRow);
    expect(serializedOther).not.toContain('85000');
    expect(serializedOther).not.toContain('120000');
    expect(serializedOther).not.toContain('999988887777');
    expect(serializedOther).not.toContain('ICIC0009999');
    expect(serializedOther).not.toContain('ZZZZZ9999Z');
    expect(serializedOther).not.toContain('900900900900');
    expect(serializedOther).not.toContain('9876-5432-1098');
    expect(serializedOther).not.toContain('987654321098');
    expect(serializedOther).not.toContain('aadhaar.pdf');
    expect(serializedOther).not.toContain('_versionHistory');
  });

  it('redacts colleague salary/bank/Aadhaar in company_settings and filters payroll_records & employee_documents to self only', async () => {
    const settingsRes = await apiPost('/api/v1/data-gateway/proxy', empToken, {
      path: '/company_settings?select=setting_key,setting_val',
      method: 'GET',
    });

    expect(settingsRes.status).toBe(200);
    const rows = settingsRes.body.data as any[];
    expect(rows.find((r) => r.setting_key === 'candidates_data')).toBeUndefined();

    const profiles = rows.find((r) => r.setting_key === 'employee_profiles_data')?.setting_val;
    expect(profiles['VRM-010'].bankDetails.accountNumber).toBe('111122223333');
    const serializedColleagueProfile = JSON.stringify(profiles['VRM-020']);
    expect(serializedColleagueProfile).not.toContain('999988887777');
    expect(serializedColleagueProfile).not.toContain('9876-5432-1098');
    expect(serializedColleagueProfile).not.toContain('120000');
    expect(serializedColleagueProfile).not.toContain('_versionHistory');

    const payrollSetting = rows.find((r) => r.setting_key === 'payroll_records_data')?.setting_val;
    expect(payrollSetting).toHaveLength(1);
    expect(payrollSetting[0].employeeId).toBe('VRM-010');

    const prRes = await apiPost('/api/v1/data-gateway/proxy', empToken, {
      path: '/payroll_records?select=*',
      method: 'GET',
    });
    expect(prRes.status).toBe(200);
    expect(prRes.body.data).toHaveLength(1);
    expect(prRes.body.data[0].id).toBe('pr-1');

    const docsRes = await apiPost('/api/v1/data-gateway/proxy', empToken, {
      path: '/employee_documents?select=*',
      method: 'GET',
    });
    expect(docsRes.status).toBe(200);
    expect(docsRes.body.data).toHaveLength(1);
    expect(docsRes.body.data[0].id).toBe('doc-1');
  });

  it('allows CEO and HR full visibility while blocking normal Employee & Manager from modifying colleague profiles/payroll/settings', async () => {
    const ceoRes = await apiPost('/api/v1/data-gateway/proxy', ceoToken, {
      path: '/payroll_records?select=*',
      method: 'GET',
    });
    expect(ceoRes.status).toBe(200);
    expect(ceoRes.body.data).toHaveLength(2);

    const hrRes = await apiPost('/api/v1/data-gateway/proxy', hrToken, {
      path: '/employees?select=*',
      method: 'GET',
    });
    expect(hrRes.status).toBe(200);
    expect(hrRes.body.data.find((r: any) => r.employee_id === 'VRM-020').basic_salary).toBe(85000);

    const patchOther = await apiPost('/api/v1/data-gateway/proxy', empToken, {
      path: '/employees?id=eq.00000000-0000-4000-8000-000000000020',
      method: 'PATCH',
      body: { basic_salary: 1, account_number: '0000' },
    });
    expect(patchOther.status).toBe(403);

    const policyTamper = await apiPost('/api/v1/data-gateway/proxy', empToken, {
      path: '/company_settings?on_conflict=setting_key',
      method: 'POST',
      body: { setting_key: 'overtime_policy_data', setting_val: { hacked: true } },
    });
    expect(policyTamper.status).toBe(403);

    const mgrEmp = await apiPost('/api/v1/data-gateway/proxy', managerToken, {
      path: '/employees?select=*',
      method: 'GET',
    });
    expect(mgrEmp.status).toBe(200);
    expect(JSON.stringify(mgrEmp.body.data)).not.toContain('999988887777');
    expect(JSON.stringify(mgrEmp.body.data)).not.toContain('9876-5432-1098');
    expect(JSON.stringify(mgrEmp.body.data)).not.toContain('85000');

    const mgrPayroll = await apiPost('/api/v1/data-gateway/proxy', managerToken, {
      path: '/payroll_records?select=*',
      method: 'GET',
    });
    expect(mgrPayroll.status).toBe(200);
    expect(mgrPayroll.body.data).toHaveLength(0);
  });

  it('verifies frontend/nginx.conf completely disables public /rest/v1/ proxying and Express rejects unauthenticated /rest/v1/', async () => {
    const repoRoot = path.resolve(__dirname, '../..');
    const nginxConf = fs.readFileSync(path.join(repoRoot, 'frontend/nginx.conf'), 'utf8');
    // Must never proxy /rest/v1/ to PostgREST or rest-proxy without authentication
    expect(nginxConf).not.toMatch(/proxy_pass\s+http:\/\/(rest-proxy|postgrest|127\.0\.0\.1:3001|localhost:3001)/i);
    expect(nginxConf).toContain('location /rest/v1/');
    expect(nginxConf).toContain('return 403;');
    expect(nginxConf).toContain('return 401');

    // Express app itself must never expose /rest/v1/ publicly without login
    const unauthRestRoot = await originalFetch(`${baseUrl}/rest/v1/`);
    expect([401, 403, 404]).toContain(unauthRestRoot.status);
    const unauthRestEmp = await originalFetch(`${baseUrl}/rest/v1/employees?select=id&limit=1`);
    expect([401, 403, 404]).toContain(unauthRestEmp.status);

    const directSvc = fs.readFileSync(path.join(repoRoot, 'frontend/src/services/supabaseDirectService.ts'), 'utf8');
    expect(directSvc).toMatch(/\/(data-gateway\/proxy|workspace)/);
    expect(directSvc).not.toContain('vps-local-rest-key');
  });
});
