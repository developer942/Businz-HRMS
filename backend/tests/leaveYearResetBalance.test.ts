import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockQuery, mockGetEmployeeById } = vi.hoisted(() => ({
  mockQuery: vi.fn(),
  mockGetEmployeeById: vi.fn(),
}));

vi.mock('../src/config/supabase.js', () => ({
  isRealSupabaseConfigured: () => true,
}));

vi.mock('../src/config/database.js', () => ({
  query: mockQuery,
}));

vi.mock('../src/repositories/employeeRepository.js', () => ({
  employeeRepository: {
    getEmployeeById: mockGetEmployeeById,
  },
}));

import {
  countLeaveDaysInWindow,
  leaveRepository,
  resolveLeavePolicyCycleWindow,
} from '../src/repositories/leaveRepository.js';

describe('Leave Management — Annual Year Reset & New Policy Effective Cycle (2026 vs 2027)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('resolveLeavePolicyCycleWindow resets older policies on Jan 1 of targetYear and respects mid-year effectiveDate', () => {
    expect(resolveLeavePolicyCycleWindow('2026-01-01', 2027)).toEqual({
      start: '2027-01-01',
      end: '2027-12-31',
      year: 2027,
    });
    expect(resolveLeavePolicyCycleWindow('2027-07-01', 2027)).toEqual({
      start: '2027-07-01',
      end: '2027-12-31',
      year: 2027,
    });
    expect(resolveLeavePolicyCycleWindow('2028-01-01', 2027)).toBeNull();
  });

  it('countLeaveDaysInWindow excludes prior-year leaves and prorates cross-year leaves', () => {
    expect(
      countLeaveDaysInWindow(
        { startDate: '2026-11-10', endDate: '2026-11-12', daysCount: 3 },
        '2027-01-01',
        '2027-12-31'
      )
    ).toBe(0);

    // Cross-year Dec 30 2026 -> Jan 2 2027 (4 days total): 2 days in 2026, 2 days in 2027
    expect(
      countLeaveDaysInWindow(
        { startDate: '2026-12-30', endDate: '2027-01-02', daysCount: 4 },
        '2027-01-01',
        '2027-12-31'
      )
    ).toBe(2);
    expect(
      countLeaveDaysInWindow(
        { startDate: '2026-12-30', endDate: '2027-01-02', daysCount: 4 },
        '2026-01-01',
        '2026-12-31'
      )
    ).toBe(2);
  });

  it('does NOT subtract 2026 Approved or Rejected leaves from 2027 Casual Leave policy (6 days/yr)', async () => {
    mockGetEmployeeById.mockResolvedValue({
      id: '11111111-1111-4111-8111-111111111110',
      employeeId: 'VRM-010',
      firstName: 'Arun',
      lastName: 'Kumar',
      department: 'Sales',
      joiningDate: '2025-01-01',
    });

    vi.spyOn(leaveRepository, 'getLeaves').mockResolvedValue([
      {
        id: 'lr-2026-1',
        employeeId: 'VRM-010',
        leaveType: 'Casual Leave (CL)',
        startDate: '2026-10-12',
        endDate: '2026-10-14',
        daysCount: 3,
        status: 'Approved',
      } as any,
      {
        id: 'lr-2026-2',
        employeeId: 'VRM-010',
        leaveType: 'Earned Leave (EL)',
        startDate: '2026-12-18',
        endDate: '2026-12-19',
        daysCount: 2,
        status: 'Approved',
      } as any,
      {
        id: 'lr-2026-rej',
        employeeId: 'VRM-010',
        leaveType: 'Casual Leave (CL)',
        startDate: '2026-11-20',
        endDate: '2026-11-21',
        daysCount: 2,
        status: 'Rejected',
      } as any,
      {
        id: 'lr-2027-pend',
        employeeId: 'VRM-010',
        leaveType: 'Casual Leave (CL)',
        startDate: '2027-01-05',
        endDate: '2027-01-05',
        daysCount: 1,
        status: 'Pending',
      } as any,
    ]);

    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM public.company_settings')) {
        return {
          rows: [
            {
              setting_key: 'master_leave_policies_data',
              setting_val: [
                {
                  id: 'LP-1798881244522',
                  policyName: 'Casual Leave Policy',
                  status: 'Active',
                  effectiveDate: '2026-01-01', // Exact live DB value before edit
                  allowCarryForward: false,
                  applicableEmployees: 'ALL',
                  applicableDepartments: 'ALL',
                  applicableEmploymentType: 'ALL',
                  applicableGender: 'ALL',
                  leaveTypes: [
                    { id: 'lt-1', name: 'Casual Leave (CL)', isPaid: true, quotaPerYear: 6 },
                    { id: 'lt-2', name: 'Unpaid Leave (LWP)', isPaid: false, quotaPerYear: 12 },
                  ],
                },
              ],
            },
          ],
        };
      }
      if (sql.includes('FROM public.attendance_records')) {
        return {
          rows: [
            { date: '2026-10-01', status: 'Present', check_in: '09:00:00' },
            { date: '2027-01-02', status: 'Present', check_in: '09:05:00' },
          ],
        };
      }
      return { rows: [] };
    });

    // 2027 fresh leave balance MUST be 6/6 remaining (0 used, 0 rejected LOP from 2026)
    const bal2027 = await leaveRepository.getLeaveBalances('VRM-010', 'company-a', 2027);
    expect(bal2027.year).toBe(2027);
    expect(bal2027.totalAnnualQuota).toBe(6);
    expect(bal2027.totalPaidUsed).toBe(0);
    expect(bal2027.totalPaidRemaining).toBe(6);
    expect(bal2027.totalPaidPending).toBe(1);
    expect(bal2027.rejectedLeaveAbsentDays).toBe(0);

    // Historical 2026 view STILL reflects the 5 days taken in 2026
    const bal2026 = await leaveRepository.getLeaveBalances('VRM-010', 'company-a', 2026);
    expect(bal2026.year).toBe(2026);
    expect(bal2026.totalPaidUsed).toBe(5);
    expect(bal2026.totalPaidRemaining).toBe(1);
  });

  it('respects mid-year policy effectiveDate so earlier same-year leaves do not subtract from a new mid-year policy', async () => {
    mockGetEmployeeById.mockResolvedValue({
      id: '11111111-1111-4111-8111-111111111111',
      employeeId: 'VRM-011',
      joiningDate: '2025-01-01',
    });

    vi.spyOn(leaveRepository, 'getLeaves').mockResolvedValue([
      {
        id: 'lr-mar',
        employeeId: 'VRM-011',
        leaveType: 'Casual Leave (CL)',
        startDate: '2027-03-10',
        endDate: '2027-03-11',
        daysCount: 2,
        status: 'Approved',
      } as any,
      {
        id: 'lr-aug',
        employeeId: 'VRM-011',
        leaveType: 'Casual Leave (CL)',
        startDate: '2027-08-10',
        endDate: '2027-08-10',
        daysCount: 1,
        status: 'Approved',
      } as any,
    ]);

    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM public.company_settings')) {
        return {
          rows: [
            {
              setting_key: 'master_leave_policies_data',
              setting_val: [
                {
                  id: 'LP-mid-2027',
                  policyName: 'H2 Casual Leave Policy',
                  status: 'Active',
                  effectiveDate: '2027-07-01',
                  allowCarryForward: false,
                  applicableEmployees: 'ALL',
                  applicableDepartments: 'ALL',
                  applicableEmploymentType: 'ALL',
                  applicableGender: 'ALL',
                  leaveTypes: [
                    { id: 'lt-1', name: 'Casual Leave (CL)', isPaid: true, quotaPerYear: 6 },
                  ],
                },
              ],
            },
          ],
        };
      }
      return { rows: [] };
    });

    const bal = await leaveRepository.getLeaveBalances('VRM-011', 'company-a', 2027);
    expect(bal.totalAnnualQuota).toBe(6);
    expect(bal.totalPaidUsed).toBe(1); // Only August leave counted; March leave before 2027-07-01 excluded
    expect(bal.totalPaidRemaining).toBe(5);
  });
});
