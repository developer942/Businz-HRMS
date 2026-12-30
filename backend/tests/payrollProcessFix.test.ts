import { describe, it, expect, vi, beforeEach } from 'vitest';

const { queryMock, withTransactionMock, hasDatabaseColumnMock } = vi.hoisted(() => ({
  queryMock: vi.fn(),
  withTransactionMock: vi.fn(),
  hasDatabaseColumnMock: vi.fn(),
}));

vi.mock('../src/config/database.js', async () => {
  const actual = await vi.importActual<typeof import('../src/config/database.js')>('../src/config/database.js');
  return {
    ...actual,
    query: queryMock,
    withTransaction: withTransactionMock,
    hasDatabaseColumn: hasDatabaseColumnMock,
  };
});

vi.mock('../src/config/supabase.js', () => ({
  isRealSupabaseConfigured: () => false,
  getSupabaseAdmin: () => {
    throw new Error('Supabase client must not be called when PostgreSQL is authoritative');
  },
}));

import { payrollRepository } from '../src/repositories/payrollRepository.js';
import { advanceSalaryService } from '../src/services/advanceSalaryService.js';
import { memoryCache } from '../src/services/cacheService.js';

function makeSampleCalc(employeeId: string, overrides: Record<string, any> = {}): any {
  return {
    employeeId,
    companyId: 'qa-payroll-test',
    payrollMonth: 12,
    payrollYear: 2026,
    monthlySalary: 30000,
    basicSalary: 12000,
    da: 6000,
    conveyance: 1500,
    hra: 10500,
    fixedGross: 30000,
    attendanceBonus: 0,
    overtimeHours: 0,
    overtimeRate: 0,
    overtimeAmount: 0,
    otVariableAmount: 0,
    bonus: 0,
    incentive: 0,
    commission: 0,
    otherEarnings: 0,
    grossSalary: 30000,
    pfBase: 19500,
    pfRate: 12,
    pfAmount: 2340,
    employerPfRate: 12,
    employerPfAmount: 2340,
    esicBase: 0,
    esicRate: 0,
    esicAmount: 0,
    employerEsicRate: 3.25,
    employerEsicAmount: 0,
    professionalTax: 0,
    calendarDays: 31,
    calendarDaysInMonth: 31,
    eligibleDays: 31,
    workingDays: 27,
    scheduledWorkingDays: 27,
    presentDays: 25,
    paidWeekOffDays: 4,
    paidHolidayDays: 0,
    paidLeaveDays: 2,
    lopDays: 0,
    paidDays: 31,
    totalPaidDays: 31,
    dailySalary: 967.74,
    lopAmount: 0,
    lateAttendanceDeduction: 0,
    lateCount: 0,
    advanceRecovery: 0,
    loanRecovery: 0,
    otherDeductions: 0,
    totalDeductions: 2340,
    netSalary: 27660,
    settingsVersion: 1,
    ...overrides,
  };
}

describe('Payroll Process Crash Fix (Migration 069 & Batch Optimization)', () => {
  beforeEach(() => {
    queryMock.mockReset();
    withTransactionMock.mockReset();
    hasDatabaseColumnMock.mockReset();
    memoryCache.clear();
  });

  it('saveProcessedRun writes into production DATE/enum payroll_records schema using chunked batch UPSERT (120 employees -> 3 INSERTs, zero N+1)', async () => {
    const runId = 'run-dec-2026-batch';
    const employees = Array.from({ length: 120 }, (_, i) => ({
      id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
      employee_id: `EMP-${String(i + 1).padStart(3, '0')}`,
    }));
    const records = employees.map(e => makeSampleCalc(e.employee_id));

    // Real staging/production schema: NO payroll_year, YES payroll_run_id/salary_structure_id/calculation_snapshot/is_locked
    hasDatabaseColumnMock.mockImplementation(async (table: string, col: string) => {
      if (table === 'payroll_records' && col === 'payroll_year') return false;
      if (table === 'payroll_records' && ['payroll_run_id', 'salary_structure_id', 'calculation_snapshot', 'is_locked'].includes(col)) {
        return true;
      }
      return false;
    });

    // 1) getRunById -> PG row, 2) hasPgRun check -> PG row
    queryMock
      .mockResolvedValueOnce({
        rows: [{
          id: runId, company_id: 'qa-payroll-test', payroll_month: 12, payroll_year: 2026,
          status: 'DRAFT', total_employees: 0, total_gross: 0, total_deductions: 0, total_net: 0,
        }],
      })
      .mockResolvedValueOnce({ rows: [{ id: runId }] });

    const txQueries: Array<{ sql: string; params: any[] }> = [];
    withTransactionMock.mockImplementation(async (work: any) => {
      const client = {
        query: vi.fn(async (sql: string, params: any[] = []) => {
          txQueries.push({ sql, params });
          if (sql.includes('FROM public.payroll_runs WHERE id=$1')) {
            return { rows: [{ status: 'DRAFT' }] };
          }
          if (sql.includes('SELECT id, employee_id FROM public.employees')) {
            return { rows: employees };
          }
          if (sql.includes('FROM public.salary_structures')) {
            return {
              rows: employees.map(e => ({
                id: `11111111-1111-4111-8111-${e.id.slice(-12)}`,
                employee_id: e.id,
                effective_from: '2026-01-01',
                effective_to: null,
              })),
            };
          }
          if (sql.includes('FROM public.company_settings')) {
            return { rows: [] };
          }
          return { rows: [] };
        }),
      };
      return work(client);
    });

    const saved = await payrollRepository.saveProcessedRun(runId, records, 'Vikram CEO', { companyId: 'qa-payroll-test' });
    expect(saved.status).toBe('PROCESSED');
    expect(saved.totalEmployees).toBe(120);

    const empSelects = txQueries.filter(q => q.sql.includes('FROM public.employees'));
    const ssSelects = txQueries.filter(q => q.sql.includes('FROM public.salary_structures'));
    const prInserts = txQueries.filter(q => q.sql.includes('INSERT INTO public.payroll_records'));

    // Bulk preloads: exactly 1 query for employees and 1 query for salary_structures
    expect(empSelects).toHaveLength(1);
    expect(ssSelects).toHaveLength(1);
    // Chunked batching (CHUNK_SIZE=50): 120 rows -> 3 multi-row UPSERT statements (50 + 50 + 20)
    expect(prInserts).toHaveLength(3);

    // Verify SQL targets real production schema: DATE payroll_month, hr_payroll_status enum, Paid/locked guard
    expect(prInserts[0].sql).toContain('payroll_run_id');
    expect(prInserts[0].sql).toContain('salary_structure_id');
    expect(prInserts[0].sql).toContain('ON CONFLICT (employee_id, payroll_month) DO UPDATE SET');
    expect(prInserts[0].sql).toContain(`'Processed'::hr_payroll_status`);
    expect(prInserts[0].sql).toContain(`COALESCE(public.payroll_records.is_locked, FALSE) = FALSE`);
    expect(prInserts[0].sql).not.toContain('payroll_year');
    expect(prInserts[0].params).toContain('2026-12-01');
  });

  it('updateRunStatus maps APPROVED -> Verified and PAID -> Paid + is_locked on hr_payroll_status enum schema', async () => {
    const runId = 'run-dec-2026-status';
    hasDatabaseColumnMock.mockImplementation(async (table: string, col: string) => {
      if (table === 'payroll_records' && col === 'payroll_year') return false;
      if (table === 'payroll_records' && ['payroll_run_id', 'is_locked'].includes(col)) return true;
      return false;
    });

    // 1) getRunById (status PROCESSED), 2) UPDATE payroll_runs RETURNING id, 3) UPDATE payroll_records, 4) SELECT company_settings
    queryMock
      .mockResolvedValueOnce({
        rows: [{
          id: runId, company_id: 'qa-payroll-test', payroll_month: 12, payroll_year: 2026,
          status: 'PROCESSED', total_employees: 5, total_gross: 100000, total_deductions: 5000, total_net: 95000,
        }],
      })
      .mockResolvedValueOnce({ rows: [{ id: runId }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] });

    const approved = await payrollRepository.updateRunStatus(runId, 'APPROVED', 'Vikram CEO', 'qa-payroll-test');
    expect(approved.status).toBe('APPROVED');
    const prUpdateApprove = queryMock.mock.calls.find(c => String(c[0]).includes('UPDATE public.payroll_records'));
    expect(prUpdateApprove).toBeTruthy();
    expect(prUpdateApprove![0]).toContain('::hr_payroll_status');
    expect(prUpdateApprove![1][0]).toBe('Verified');
    expect(prUpdateApprove![1][1]).toBe('qa-payroll-test');
    expect(prUpdateApprove![1][2]).toBe('2026-12-01');

    queryMock.mockReset();
    queryMock
      .mockResolvedValueOnce({
        rows: [{
          id: runId, company_id: 'qa-payroll-test', payroll_month: 12, payroll_year: 2026,
          status: 'APPROVED', total_employees: 5, total_gross: 100000, total_deductions: 5000, total_net: 95000,
        }],
      })
      .mockResolvedValueOnce({ rows: [{ id: runId }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] });

    const paid = await payrollRepository.updateRunStatus(runId, 'PAID', 'Vikram CEO', 'qa-payroll-test');
    expect(paid.status).toBe('PAID');
    const prUpdatePay = queryMock.mock.calls.find(c => String(c[0]).includes('UPDATE public.payroll_records'));
    expect(prUpdatePay).toBeTruthy();
    expect(prUpdatePay![0]).toContain('is_locked = TRUE');
    expect(prUpdatePay![1][0]).toBe('Paid');
    expect(prUpdatePay![1][1]).toBe('qa-payroll-test');
    expect(prUpdatePay![1][2]).toBe('2026-12-01');
  });

  it('getRecordsForRun omits missing payroll_attendance join and hydrates full breakdown from calculation_snapshot', async () => {
    hasDatabaseColumnMock.mockImplementation(async (table: string, col: string) => {
      if (table === 'payroll_records' && ['payroll_run_id', 'salary_structure_id'].includes(col)) return true;
      if (table === 'payroll_attendance') return false;
      return false;
    });

    const snapshot = makeSampleCalc('PT-003', {
      basicSalary: 9032.26,
      da: 4516.13,
      conveyance: 1129.03,
      hra: 7903.23,
      grossSalary: 22580.65,
      pfAmount: 1761.29,
      lopDays: 3,
      lopAmount: 2419.35,
      advanceRecovery: 2000,
      totalDeductions: 3761.29,
      netSalary: 18819.36,
    });

    queryMock.mockResolvedValueOnce({
      rows: [{
        id: 'pr-1',
        employee_id: 'emp-uuid-3',
        employee_code: 'PT-003',
        employee_name: 'Karthik LopPFAdv',
        designation: 'Site Supervisor',
        department_name: 'Engineering',
        payroll_month: new Date('2026-12-01T00:00:00.000Z'),
        basic_salary: 9032.26,
        allowances: 13548.39,
        tax_deduction: 1761.29,
        leave_deduction: 2419.35,
        working_days: 27,
        present_days: 24,
        paid_leaves: 0,
        unpaid_leaves: 3,
        net_salary: 18819.36,
        status: 'Processed',
        calculation_snapshot: snapshot,
      }],
    });

    const rows = await payrollRepository.getRecordsForRun('run-123', 'qa-payroll-test');
    expect(queryMock.mock.calls[0][0]).not.toContain('payroll_attendance');
    expect(rows).toHaveLength(1);
    expect(rows[0].employeeId).toBe('PT-003');
    expect(rows[0].da).toBe(4516.13);
    expect(rows[0].hra).toBe(7903.23);
    expect(rows[0].pfAmount).toBe(1761.29);
    expect(rows[0].advanceRecovery).toBe(2000);
    expect(rows[0].netSalary).toBe(18819.36);
  });

  it('preserves already-applied period advance deduction on payroll recalculate without double-deducting in loan ledger', async () => {
    const preloadedLoan: any = {
      id: 'ADV-PT-003',
      companyId: 'qa-payroll-test',
      employeeId: 'PT-003',
      employeeUuid: 'uuid-pt-003',
      requestType: 'Advance Salary',
      status: 'Active',
      outstandingBalance: 4000,
      monthlyDeduction: 2000,
      deductionStartMonth: '2026-12',
      disbursementDetails: { disbursedAt: '2026-11-15' },
      repaymentSchedule: [
        { installmentNumber: 1, periodMonth: 'Dec 2026', scheduledAmount: 2000, actualDeducted: 2000, status: 'Deducted' },
        { installmentNumber: 2, periodMonth: 'Jan 2027', scheduledAmount: 2000, actualDeducted: 0, status: 'Pending' },
      ],
      repayments: [
        { id: 'PAY-PRL-2026-12-ADV-PT-003', repaymentType: 'PAYROLL', payrollPeriod: '2026-12', amount: 2000, installmentNumber: 1 },
      ],
    };

    // Ledger-apply mode (default): MUST skip already-applied 2026-12 repayment (zero duplicate deductions)
    const forLedger = await advanceSalaryService.getScheduledPayrollRecoveryForEmployee({
      employeeId: 'PT-003',
      companyId: 'qa-payroll-test',
      month: 12,
      year: 2026,
      preloadedRecords: [preloadedLoan],
    });
    expect(forLedger.advanceRecovery).toBe(0);

    // Salary-recalculation mode: MUST still include the 2000 already deducted for 2026-12 so net salary stays consistent!
    const forSalary = await advanceSalaryService.getScheduledPayrollRecoveryForEmployee({
      employeeId: 'PT-003',
      companyId: 'qa-payroll-test',
      month: 12,
      year: 2026,
      preloadedRecords: [preloadedLoan],
      includeAlreadyAppliedForPeriod: true,
    });
    expect(forSalary.advanceRecovery).toBe(2000);
  });
});
