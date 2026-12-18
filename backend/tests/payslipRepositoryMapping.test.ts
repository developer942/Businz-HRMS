import { describe, expect, it } from 'vitest';
import { mapSettingsPayrollRecord } from '../src/repositories/payrollRepository.js';

describe('Backend PayrollRepository Payslip Mapping Parity', () => {
  it('never maps Web combined taxDeduction (EPF+ESIC) into professionalTax and preserves withPf & exact breakdown', () => {
    const mapped = mapSettingsPayrollRecord({
      id: 'pr-vrm-022-nov',
      employeeId: 'VRM-022',
      employeeName: 'Sample Employee',
      month: 'November',
      year: 2026,
      monthlyCtc: 18000,
      basicSalary: 7200,
      hra: 6300,
      da: 3600,
      conveyance: 900,
      grossSalary: 18000,
      epfDeduction: 1404,
      esiDeduction: 135,
      // Web stores EPF + ESIC + PT combined inside taxDeduction!
      taxDeduction: 1539,
      professionalTax: 0,
      totalDeductions: 1539,
      netSalary: 16461,
      withPf: true,
      calendarDays: 30,
      workingDays: 24,
      presentDays: 22,
      paidWeekOffDays: 5,
      paidHolidayDays: 1,
      paidLeaveDays: 2,
      lopDays: 0,
      totalPaidDays: 30,
      status: 'Processed',
      earningsBreakdown: [
        { name: 'BASIC SALARY', category: 'EARNING', amount: 7200 },
        { name: 'House Rent Allowance', category: 'EARNING', amount: 6300 },
        { name: 'Dearness Allowance', category: 'EARNING', amount: 3600 },
        { name: 'Conveyance', category: 'EARNING', amount: 900 },
      ],
      deductionsBreakdown: [
        { name: "Employees' Provident Fund", category: 'DEDUCTION', amount: 1404 },
        { name: "Employees' State Insurance Corporation", category: 'DEDUCTION', amount: 135 },
      ],
    });

    expect(mapped.pfAmount).toBe(1404);
    expect(mapped.esicAmount).toBe(135);
    expect(mapped.professionalTax).toBe(0);
    expect(mapped.totalDeductions).toBe(1539);
    expect(mapped.netSalary).toBe(16461);
    expect(mapped.withPf).toBe(true);
    expect(mapped.earningsBreakdown).toHaveLength(4);
    expect(mapped.deductionsBreakdown).toHaveLength(2);
  });

  it('preserves explicit WITHOUT_PF scheme and zero statutory deductions', () => {
    const mapped = mapSettingsPayrollRecord({
      employeeId: 'VRM-027',
      month: 'December',
      year: 2026,
      basicSalary: 4181,
      hra: 3658,
      da: 2090,
      conveyance: 523,
      grossSalary: 10452,
      epfDeduction: 0,
      esiDeduction: 0,
      taxDeduction: 0,
      totalDeductions: 0,
      netSalary: 10452,
      withPf: false,
      presentDays: 16,
      paidWeekOffDays: 2,
      totalPaidDays: 18,
      calendarDays: 31,
      status: 'Processed',
    });

    expect(mapped.withPf).toBe(false);
    expect(mapped.pfAmount).toBe(0);
    expect(mapped.esicAmount).toBe(0);
    expect(mapped.professionalTax).toBe(0);
    expect(mapped.netSalary).toBe(10452);
  });
});
