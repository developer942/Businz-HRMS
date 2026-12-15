import { describe, it, expect, beforeEach, vi } from 'vitest';

const mockState = vi.hoisted(() => ({
  legacyLoanRecords: [] as any[],
  loanPolicies: [
    {
      id: 'POL-LOAN-001',
      policyName: 'Advance Salary',
      approvalBy: 'HR_OR_CEO',
      repaymentType: 'MONTHLY_EMI',
      minRepaymentMonths: 1,
      maxRepaymentMonths: 6,
      deductionStart: 'NEXT_MONTH',
      maxSalaryPercent: 100,
      minLoanAmount: 2000,
      maxLoanAmount: 500000,
      status: 'Active',
    },
  ],
  employees: [
    {
      id: '22222222-2222-4222-8222-222222222227',
      company_id: 'company-a',
      employee_id: 'VRM-027',
      first_name: 'Ahilesh',
      last_name: 'K',
      department: 'DEVELOPER',
      department_name: 'DEVELOPER',
      designation: 'JUNIOR',
      basic_salary: 7200,
      gross_salary: 18000,
      profile_data: { salaryDetails: { monthlyCtc: 18000, basicSalary: 7200 } },
    },
  ],
  relationalRequests: new Map<string, any>(),
  relationalDisbursements: new Map<string, any>(),
  relationalRepayments: new Map<string, any[]>(),
  relationalAuditLogs: new Map<string, any[]>(),
  createdNotifications: [] as any[],
}));

async function executeMockSql(sqlRaw: string, params: any[] = []): Promise<{ rows: any[] }> {
  const sql = sqlRaw.replace(/\s+/g, ' ').trim();

  if (sql.includes(`to_regclass('public.advance_salary_requests')`)) {
    return { rows: [{ tbl: 'public.advance_salary_requests' }] };
  }

  if (sql.includes(`setting_key = 'loan_policies_data'`)) {
    return { rows: [{ setting_val: mockState.loanPolicies }] };
  }

  if (sql.startsWith(`SELECT`) && sql.includes(`setting_key = 'loan_records_data'`)) {
    if (sql.startsWith('SELECT id')) {
      return { rows: [{ id: 'setting-loan-1' }] };
    }
    return { rows: [{ setting_val: mockState.legacyLoanRecords }] };
  }

  if (sql.startsWith(`UPDATE public.company_settings SET setting_val =`)) {
    mockState.legacyLoanRecords = JSON.parse(String(params[0] || '[]'));
    return { rows: [] };
  }

  if (sql.startsWith(`INSERT INTO public.company_settings`)) {
    const jsonRaw = params.length >= 2 ? params[1] : params[0];
    mockState.legacyLoanRecords = JSON.parse(String(jsonRaw || '[]'));
    return { rows: [] };
  }

  if (sql.includes(`FROM public.employees e`)) {
    const keys: string[] = Array.isArray(params[0]) ? params[0].map((k: any) => String(k).toLowerCase()) : [];
    const matched = mockState.employees.filter(
      (e) => keys.includes(String(e.employee_id).toLowerCase()) || keys.includes(String(e.id).toLowerCase())
    );
    return { rows: matched };
  }

  if (sql.startsWith(`SELECT id, status, employee_id, employee_uuid, basic_salary`)) {
    return { rows: Array.from(mockState.relationalRequests.values()) };
  }

  if (sql.startsWith(`INSERT INTO public.advance_salary_requests`)) {
    const id = String(params[0]);
    if (mockState.relationalRequests.has(id)) {
      return { rows: [] };
    }
    const row = {
      id,
      company_id: params[1],
      employee_id: params[2],
      employee_uuid: params[3],
      employee_name: params[4],
      department: params[5],
      designation: params[6],
      policy_id: params[7],
      policy_name: params[8],
      request_type: params[9],
      basic_salary: params[10],
      monthly_ctc: params[11],
      eligible_limit_amount: params[12],
      requested_amount: params[13],
      approved_amount: params[14],
      disbursed_amount: params[15],
      repaid_amount: params[16],
      outstanding_balance: params[17],
      installment_months: params[18],
      approved_months: params[19],
      monthly_deduction: params[20],
      deduction_start_month: params[21],
      purpose: params[22],
      reason_details: params[23],
      internal_hr_notes: params[24],
      employee_visible_notes: params[25],
      rejection_reason: params[26],
      requested_date: params[27],
      needed_by_date: params[28],
      status: params[29],
      hr_approval: params[30] ? JSON.parse(params[30]) : null,
      ceo_approval: params[31] ? JSON.parse(params[31]) : null,
      disbursement_details: params[32] ? JSON.parse(params[32]) : null,
      repayment_schedule: params[33] ? JSON.parse(params[33]) : [],
      created_at: new Date(),
      updated_at: new Date(),
    };
    mockState.relationalRequests.set(id, row);
    return { rows: [{ id }] };
  }

  if (sql.startsWith(`UPDATE public.advance_salary_requests SET status =`)) {
    const id = String(params[0]);
    const existing = mockState.relationalRequests.get(id);
    if (existing) {
      existing.status = params[1];
      if (params[2] !== null && params[2] !== undefined) existing.approved_amount = params[2];
      if (params[3] !== null && params[3] !== undefined) existing.approved_months = params[3];
      existing.disbursed_amount = Math.max(Number(existing.disbursed_amount || 0), Number(params[4] || 0));
      existing.repaid_amount = Math.max(Number(existing.repaid_amount || 0), Number(params[5] || 0));
      existing.outstanding_balance = params[6];
      if (Number(params[7]) > 0) existing.monthly_deduction = params[7];
      if (params[8]) existing.deduction_start_month = params[8];
      existing.updated_at = new Date();
    }
    return { rows: [] };
  }

  if (sql.startsWith(`UPDATE public.advance_salary_requests SET employee_uuid =`)) {
    const id = String(params[0]);
    const existing = mockState.relationalRequests.get(id);
    if (existing) {
      existing.employee_uuid = existing.employee_uuid || params[1];
      if (Number(existing.basic_salary || 0) <= 0) existing.basic_salary = params[2];
      if (Number(existing.monthly_ctc || 0) <= 0) existing.monthly_ctc = params[3];
      if (Number(existing.eligible_limit_amount || 0) <= 0) existing.eligible_limit_amount = params[4];
    }
    return { rows: [] };
  }

  if (sql.startsWith(`INSERT INTO public.advance_salary_audit_logs`)) {
    const advId = String(params[2]);
    const logs = mockState.relationalAuditLogs.get(advId) || [];
    if (!logs.some((l) => l.id === params[0])) {
      logs.push({
        id: params[0],
        company_id: params[1],
        advance_id: advId,
        action: params[3],
        performed_by: params[4],
        performed_by_role: params[5],
        previous_value: params[6],
        new_value: params[7],
        notes: params[8],
        created_at: new Date(),
      });
      mockState.relationalAuditLogs.set(advId, logs);
    }
    return { rows: [] };
  }

  if (sql.startsWith(`SELECT r.*`)) {
    const companyFilter = params[0] ? String(params[0]).toLowerCase() : null;
    const rows = Array.from(mockState.relationalRequests.values())
      .filter((r) => !companyFilter || String(r.company_id).toLowerCase() === companyFilter)
      .map((r) => {
        const d = mockState.relationalDisbursements.get(r.id);
        return {
          ...r,
          d_amount: d?.disbursed_amount ?? null,
          d_date: d?.disbursed_date ?? null,
          d_mode: d?.payment_mode ?? null,
          d_ref: d?.transaction_ref ?? null,
          d_proof: d?.payment_proof_url ?? null,
          d_notes: d?.notes ?? null,
          d_by: d?.disbursed_by ?? null,
        };
      });
    return { rows };
  }

  if (sql.startsWith(`SELECT * FROM public.advance_salary_repayments`)) {
    const ids: string[] = Array.isArray(params[0]) ? params[0] : [];
    const rows = ids.flatMap((id) => mockState.relationalRepayments.get(id) || []);
    return { rows };
  }

  if (sql.startsWith(`SELECT * FROM public.advance_salary_audit_logs`)) {
    const ids: string[] = Array.isArray(params[0]) ? params[0] : [];
    const rows = ids.flatMap((id) => mockState.relationalAuditLogs.get(id) || []);
    return { rows };
  }

  return { rows: [] };
}

vi.mock('../src/config/database.js', () => ({
  query: vi.fn((sql: string, params?: any[]) => executeMockSql(sql, params)),
  withTransaction: vi.fn(async (fn: (client: { query: (sql: string, params?: any[]) => Promise<{ rows: any[] }> }) => Promise<any>) => {
    return fn({ query: (sql: string, params?: any[]) => executeMockSql(sql, params) });
  }),
}));

vi.mock('../src/repositories/notificationRepository.js', () => ({
  notificationRepository: {
    createNotification: vi.fn(async (payload: any) => {
      mockState.createdNotifications.push(payload);
      return { id: `NOTIF-${mockState.createdNotifications.length}`, dedupKey: payload.dedupKey || '', created: true };
    }),
  },
}));

import {
  advanceSalaryRepository,
  resetAdvanceSalarySchemaCacheForTests,
} from '../src/repositories/advanceSalaryRepository.js';

describe('AdvanceSalaryRepository — Continuous Legacy Mobile Sync & Enrichment', () => {
  beforeEach(() => {
    resetAdvanceSalarySchemaCacheForTests();
    mockState.legacyLoanRecords = [];
    mockState.relationalRequests.clear();
    mockState.relationalDisbursements.clear();
    mockState.relationalRepayments.clear();
    mockState.relationalAuditLogs.clear();
    mockState.createdNotifications = [];
  });

  it('1. Imports a mobile submission written to company_settings AFTER an earlier empty listAll() and enriches salary/limit', async () => {
    // 1. Server starts up with empty DB; CEO opens Advance Salary once (previously locked legacyBackfillDone=true forever!)
    const initialList = await advanceSalaryRepository.listAll('company-a');
    expect(initialList).toHaveLength(0);

    // 2. Installed older mobile APK submits Advance Salary to company_settings.loan_records_data
    mockState.legacyLoanRecords = [
      {
        id: 'ADV-20261204152437',
        status: 'Pending',
        purpose: 'test',
        department: 'DEVELOPER',
        employeeId: 'VRM-027',
        designation: 'JUNIOR',
        requestType: 'Advance Salary',
        employeeName: 'Ahilesh K',
        neededByDate: '2026-12-04',
        requestedDate: '2026-12-04',
        requestedAmount: 3000,
        monthlyDeduction: 3000,
        installmentMonths: 1,
        outstandingBalance: 3000, // Mobile legacy bug: sets outstanding on Pending
        deductionStartMonth: 'Jan 2027',
        auditLogs: [
          {
            id: 'LOG-1796378077767-1',
            loanId: 'ADV-20261204152437',
            action: 'Loan Requested',
            performedBy: 'Ahilesh K (VRM-027)',
            performedByRole: 'Employee',
            timestamp: '2026-12-04 15:24',
            notes: 'Requested from BUSINZ HRMS mobile. Reason: test',
          },
        ],
      },
    ];

    // 3. CEO refreshes Advance Salary Management -> MUST immediately see the mobile submission!
    const afterMobileList = await advanceSalaryRepository.listAll('company-a');
    expect(afterMobileList).toHaveLength(1);
    const rec = afterMobileList[0];
    expect(rec.id).toBe('ADV-20261204152437');
    expect(rec.employeeId).toBe('VRM-027');
    expect(rec.employeeUuid).toBe('22222222-2222-4222-8222-222222222227');
    expect(rec.requestedAmount).toBe(3000);
    expect(rec.eligibleLimitAmount).toBe(18000); // Enriched from employee monthlyCtc & active policy
    expect(rec.basicSalary).toBe(7200);
    expect(rec.status).toBe('Pending');
    expect(rec.outstandingBalance).toBe(0); // Reconciled strictly to 0 while Pending
    expect(rec.auditLogs).toHaveLength(1);
  });

  it('2. mirrorAllToLegacySettings() NEVER wipes a concurrent mobile entry waiting in company_settings', async () => {
    // Seed 1 existing relational record
    mockState.relationalRequests.set('ADV-WEB-001', {
      id: 'ADV-WEB-001',
      company_id: 'company-a',
      employee_id: 'VRM-027',
      employee_uuid: '22222222-2222-4222-8222-222222222227',
      employee_name: 'Ahilesh K',
      department: 'DEVELOPER',
      designation: 'JUNIOR',
      policy_id: 'POL-LOAN-001',
      policy_name: 'Advance Salary',
      request_type: 'Advance Salary',
      basic_salary: 7200,
      monthly_ctc: 18000,
      eligible_limit_amount: 18000,
      requested_amount: 4000,
      approved_amount: null,
      disbursed_amount: 0,
      repaid_amount: 0,
      outstanding_balance: 0,
      installment_months: 1,
      approved_months: null,
      monthly_deduction: 4000,
      deduction_start_month: 'Jan 2027',
      purpose: 'Web request',
      reason_details: '',
      requested_date: '2026-12-04',
      status: 'Pending',
      repayment_schedule: [],
      created_at: new Date(),
      updated_at: new Date(),
    });

    // Meanwhile, mobile wrote ADV-MOB-002 ONLY to company_settings.loan_records_data
    mockState.legacyLoanRecords = [
      {
        id: 'ADV-MOB-002',
        employeeId: 'VRM-027',
        employeeName: 'Ahilesh K',
        department: 'DEVELOPER',
        designation: 'JUNIOR',
        requestType: 'Advance Salary',
        requestedAmount: 2500,
        installmentMonths: 1,
        monthlyDeduction: 2500,
        deductionStartMonth: 'Jan 2027',
        purpose: 'Mobile concurrent request',
        requestedDate: '2026-12-04',
        status: 'Pending',
      },
    ];

    await advanceSalaryRepository.mirrorAllToLegacySettings();

    // Both records MUST survive in BOTH relational storage AND mirrored legacy settings!
    expect(mockState.relationalRequests.has('ADV-WEB-001')).toBe(true);
    expect(mockState.relationalRequests.has('ADV-MOB-002')).toBe(true);
    expect(mockState.legacyLoanRecords.map((r: any) => r.id).sort()).toEqual([
      'ADV-MOB-002',
      'ADV-WEB-001',
    ]);
  });

  it('3. Direct gateway sync emits HR/CEO notification for newly submitted Pending mobile requests and applies privileged upgrades safely', async () => {
    const mobilePayload = [
      {
        id: 'ADV-MOB-NOTIF-01',
        employeeId: 'VRM-027',
        employeeName: 'Ahilesh K',
        department: 'DEVELOPER',
        designation: 'JUNIOR',
        requestType: 'Advance Salary',
        requestedAmount: 3000,
        installmentMonths: 1,
        monthlyDeduction: 3000,
        deductionStartMonth: 'Jan 2027',
        purpose: 'Urgent expense',
        requestedDate: '2026-12-04',
        status: 'Pending',
      },
    ];

    const firstSync = await advanceSalaryRepository.syncLegacySettingsIntoRelational(mobilePayload, {
      allowPrivilegedUpdates: false,
      emitNotifications: true,
    });
    expect(firstSync.imported).toHaveLength(1);
    expect(mockState.createdNotifications).toHaveLength(1);
    expect(mockState.createdNotifications[0].targetRoles).toEqual(['HR', 'CEO']);
    expect(mockState.createdNotifications[0].recordId).toBe('ADV-MOB-NOTIF-01');

    // Re-syncing the same payload is strictly idempotent (no duplicate notification)
    const repeatSync = await advanceSalaryRepository.syncLegacySettingsIntoRelational(mobilePayload, {
      allowPrivilegedUpdates: false,
      emitNotifications: true,
    });
    expect(repeatSync.imported).toHaveLength(0);
    expect(mockState.createdNotifications).toHaveLength(1);

    // Privileged HR/CEO approval via legacy gateway upgrades Pending -> Approved
    const approvedSync = await advanceSalaryRepository.syncLegacySettingsIntoRelational(
      [{ ...mobilePayload[0], status: 'Approved', approvedAmount: 3000, approvedMonths: 1 }],
      { allowPrivilegedUpdates: true, emitNotifications: false }
    );
    expect(approvedSync.updated).toBe(1);
    expect(mockState.relationalRequests.get('ADV-MOB-NOTIF-01')?.status).toBe('Approved');
  });
});
