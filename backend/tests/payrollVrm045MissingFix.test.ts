import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as database from '../src/config/database.js';
import * as supabaseConfig from '../src/config/supabase.js';
import { employeeRepository } from '../src/repositories/employeeRepository.js';
import { payrollRepository } from '../src/repositories/payrollRepository.js';

describe('November 2026 Payroll VRM-045 (Mumtazsulthana A) missing-record & decimal-day fix', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('includes active VRM-045 from payroll_records_data when relational payroll_records is missing her row, while excluding Inactive & CEO', async () => {
    vi.spyOn(supabaseConfig, 'isRealSupabaseConfigured').mockReturnValue(true);
    vi.spyOn(database, 'hasDatabaseColumn').mockResolvedValue(false);
    vi.spyOn(employeeRepository, 'getAllEmployees').mockResolvedValue([
      { id: 'uuid-001', employeeId: 'VRM-001', designation: 'CEO', firstName: 'Velmurugan', lastName: 'M', status: 'Active' },
      { id: 'uuid-044', employeeId: 'VRM-044', designation: 'JUNIOR', firstName: 'Shinodh G', lastName: 'kurup', status: 'Active' },
      { id: 'uuid-045', employeeId: 'VRM-045', designation: 'SENIOR', firstName: 'Mumtazsulthana', lastName: 'A', status: 'Active' },
    ] as any);

    vi.spyOn(database, 'query').mockImplementation((async (sql: string) => {
      if (sql.includes('FROM public.employees') && !sql.includes('payroll_records')) {
        return {
          rows: [
            { employee_id: 'VRM-001', designation: 'CEO', first_name: 'Velmurugan', last_name: 'M' },
            { employee_id: 'VRM-044', designation: 'JUNIOR', first_name: 'Shinodh G', last_name: 'kurup' },
            { employee_id: 'VRM-045', designation: 'SENIOR', first_name: 'Mumtazsulthana', last_name: 'A' },
          ],
          rowCount: 3,
        } as any;
      }

      if (sql.includes("setting_key = 'payroll_records_data'")) {
        return {
          rows: [
            {
              setting_val: [
                {
                  id: 'PAY-2026-11-VRM-044',
                  employeeId: 'VRM-044',
                  employeeName: 'Shinodh G kurup',
                  department: 'Production',
                  designation: 'JUNIOR',
                  month: 'November',
                  year: 2026,
                  basicSalary: 6240,
                  grossSalary: 15600,
                  netSalary: 15600,
                  workingDays: 24,
                  presentDays: 20,
                  unpaidLeaves: 4,
                  status: 'Processed',
                },
                {
                  id: 'PAY-2026-11-VRM-045',
                  employeeId: 'VRM-045',
                  employeeName: 'Mumtazsulthana A',
                  department: 'Production Head',
                  designation: 'SENIOR',
                  month: 'November',
                  year: 2026,
                  basicSalary: 12833,
                  hra: 11229,
                  da: 6417,
                  conveyance: 1604,
                  grossSalary: 32083,
                  epfDeduction: 2502.48,
                  lateAttendanceDeduction: 233,
                  totalDeductions: 2735.48,
                  netSalary: 29347.52,
                  workingDays: 23,
                  presentDays: 22.5,
                  unpaidLeaves: 0.5,
                  paidDays: 27.5,
                  status: 'Processed',
                },
                {
                  id: 'PAY-2026-11-VRM-040',
                  employeeId: 'VRM-040',
                  employeeName: 'Aminth Rana',
                  department: 'Production',
                  designation: 'Helper',
                  month: 'November',
                  year: 2026,
                  basicSalary: 0,
                  grossSalary: 0,
                  netSalary: 0,
                  status: 'Processed',
                },
                {
                  id: 'PAY-2026-11-VRM-001',
                  employeeId: 'VRM-001',
                  employeeName: 'Velmurugan M',
                  department: 'CEO',
                  designation: 'CEO',
                  month: 'November',
                  year: 2026,
                  basicSalary: 0,
                  grossSalary: 0,
                  netSalary: 16000,
                  status: 'Processed',
                },
              ],
            },
          ],
          rowCount: 1,
        } as any;
      }

      if (sql.includes('FROM public.payroll_records')) {
        // Relational table has VRM-044 for November 2026, but is missing VRM-045
        return {
          rows: [
            {
              id: '0de9821e-d212-4031-8486-b2a16905f7c1',
              employee_code: 'VRM-044',
              employee_name: 'Shinodh G kurup',
              designation: 'JUNIOR',
              department_name: 'Production',
              payroll_month: '2026-11-01',
              basic_salary: 6240,
              allowances: 9360,
              bonus: 0,
              tax_deduction: 0,
              leave_deduction: 0,
              working_days: 24,
              present_days: 20,
              paid_leaves: 0,
              unpaid_leaves: 4,
              net_salary: 15600,
              status: 'Processed',
            },
          ],
          rowCount: 1,
        } as any;
      }

      return { rows: [], rowCount: 0 } as any;
    }) as any);

    const records = await payrollRepository.getAllProcessedRecords();
    const ids = records.map(r => r.employeeId);

    expect(ids).toContain('VRM-044');
    expect(ids).toContain('VRM-045');
    expect(ids).not.toContain('VRM-040');
    expect(ids).not.toContain('VRM-001');

    const vrm045 = records.find(r => r.employeeId === 'VRM-045')!;
    expect(vrm045.netSalary).toBeCloseTo(29347.52, 2);
    expect(vrm045.grossSalary).toBeCloseTo(32083, 2);
    expect(vrm045.presentDays).toBe(22.5);
  });

  it('Migration 046 widens integer day columns to NUMERIC(6, 2) and safely guards Paid/locked records', () => {
    const sqlPath = resolve(process.cwd(), 'migrations/046_payroll_records_decimal_days.sql');
    const sql = readFileSync(sqlPath, 'utf8');

    expect(sql).toContain("ARRAY['working_days', 'present_days', 'paid_leaves', 'unpaid_leaves']");
    expect(sql).toContain('TYPE NUMERIC(6, 2)');
    expect(sql).toContain("status::text NOT IN ('Paid', 'PAID')");
    expect(sql).toContain('COALESCE(public.payroll_records.is_locked, FALSE) = FALSE');
    expect(sql).toContain("VALUES ('046', '046_payroll_records_decimal_days.sql')");
  });
});
