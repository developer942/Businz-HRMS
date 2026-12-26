import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  resolveCanonicalWorkedMinutes,
  formatRecordWorkingAndOtDurations,
  buildEmployeeMonthlyAttendanceOtReport,
  calculateDailyOvertimeFromWorkedMinutes,
  calculateEnterpriseOvertimeRateAndAmount,
  resolveEmployeeOtEligibility,
  isNonWorkingOtStatus,
} from '../../frontend/src/services/attendanceCalculationEngine.js';
import { workspaceRepository, type WorkspaceCaller } from '../src/repositories/workspaceRepository.js';
import * as dbModule from '../src/config/database.js';

const LIVE_OT_POLICY: any = {
  id: 'OTP-001',
  enabled: true,
  version: 2,
  wageBase: 'GROSS',
  rateMethod: 'Daily Salary Based',
  divisorMode: 'CALENDAR_DAYS',
  effectiveFrom: '2026-01-01',
  defaultMultiplier: '1x Salary',
  regularMultiplier: 1,
  fixedRatePerHour: 100,
  defaultDailyPaidHours: 9,
  rateCalculationHoursPerDay: 8,
  otEligibleAfterMinutes: 569, // > 9h 29m => 9h 30m+ qualifies
  roundOtToNearest30Mins: false,
  maximumDailyOtHours: 4,
};

const LIVE_DEPT_POLICIES: any[] = [
  {
    id: 'DOT-prod',
    policyId: 'OTP-001',
    department: 'Production',
    otAllowed: true,
    effectiveFrom: '2026-01-01',
    standardShiftHours: 9,
    rateCalculationHoursPerDay: 8,
    otEligibleAfterMinutes: 569,
    roundOtToNearest30Mins: false,
    defaultMultiplier: '1x Salary',
    maxOtHoursDaily: 4,
    maxOtHoursMonthly: 60,
  },
  {
    id: 'DOT-disp',
    policyId: 'OTP-001',
    department: 'Dispatch',
    otAllowed: true,
    effectiveFrom: '2026-01-01',
    standardShiftHours: 9,
    rateCalculationHoursPerDay: 8,
    otEligibleAfterMinutes: 569,
    roundOtToNearest30Mins: false,
    defaultMultiplier: '1x Salary',
    maxOtHoursDaily: 4,
    maxOtHoursMonthly: 60,
  },
  {
    id: 'DOT-hr',
    policyId: 'OTP-001',
    department: 'HR',
    otAllowed: false,
    effectiveFrom: '2026-01-01',
    standardShiftHours: 9,
    rateCalculationHoursPerDay: 8,
    otEligibleAfterMinutes: 569,
    roundOtToNearest30Mins: false,
    defaultMultiplier: '1x Salary',
  },
];

const LIVE_PAYROLL_CONFIG: any = {
  salaryDivisorMode: 'CALENDAR_DAYS',
};

describe('Web Employee OT vs CEO OT & Mobile Parity', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('respects break-adjusted Manual Punch workingHours identically across CEO Report, Employee Dashboard, and Attendance Log', () => {
    const vrm043: any = {
      id: 'emp-vrm-043',
      employeeId: 'VRM-043',
      firstName: 'Vijay',
      lastName: 'E',
      department: 'Production',
      basicSalary: 6400,
      grossSalary: 16000,
      monthlyCtc: 16000,
      salaryDetails: { basicSalary: 6400, monthlyCtc: 16000 },
    };

    const records: any[] = [
      // 2026-12-17 Manual Punch: 09:20 AM - 07:06 PM (raw span 9h 46m = 586m),
      // stored net workingHours = 9.02h (541m = 9h 01m after 45m shift break).
      // 541m <= 569m -> MUST produce 0m OT (₹0), NOT +46m phantom OT!
      {
        id: 'att-12-17',
        employeeId: 'VRM-043',
        department: 'Production',
        date: '2026-12-17',
        shiftDate: '2026-12-17',
        checkIn: '09:20 AM',
        checkOut: '07:06 PM',
        workingHours: 9.02,
        status: 'Present',
        method: 'Manual Punch',
        isCorrected: true,
      },
      // 2026-12-19 Manual Punch: 09:11 AM - 07:18 PM (raw span 10h 07m = 607m),
      // stored net workingHours = 9.38h (563m = 9h 23m after 45m break).
      // 563m <= 569m -> MUST produce 0m OT (₹0), NOT +67m phantom OT!
      {
        id: 'att-12-19',
        employeeId: 'VRM-043',
        department: 'Production',
        date: '2026-12-19',
        shiftDate: '2026-12-19',
        checkIn: '09:11 AM',
        checkOut: '07:18 PM',
        workingHours: 9.38,
        status: 'Present',
        method: 'Manual Punch',
        isCorrected: true,
      },
      // 2026-12-22 Face Scan: 07:05 AM - 07:12 PM (12h 07m = 727m, stored 12.13h = 728m)
      // Qualifies: 727 - 540 = 187m (3h 07m)
      {
        id: 'att-12-22',
        employeeId: 'VRM-043',
        department: 'Production',
        date: '2026-12-22',
        shiftDate: '2026-12-22',
        checkIn: '07:05 AM',
        checkOut: '07:12 PM',
        workingHours: 12.13,
        status: 'Present',
        method: 'Face Scan',
        isCorrected: false,
      },
    ];

    // 1. Canonical worked minutes helper
    expect(resolveCanonicalWorkedMinutes(records[0], { overtimePolicy: LIVE_OT_POLICY }).workedMinutes).toBe(541);
    expect(resolveCanonicalWorkedMinutes(records[1], { overtimePolicy: LIVE_OT_POLICY }).workedMinutes).toBe(563);
    expect(resolveCanonicalWorkedMinutes(records[2], { overtimePolicy: LIVE_OT_POLICY }).workedMinutes).toBe(727);

    // 2. Attendance Log working duration & OT duration (formatRecordWorkingAndOtDurations)
    const d17 = formatRecordWorkingAndOtDurations(records[0], { overtimePolicy: LIVE_OT_POLICY });
    const d19 = formatRecordWorkingAndOtDurations(records[1], { overtimePolicy: LIVE_OT_POLICY });
    const d22 = formatRecordWorkingAndOtDurations(records[2], { overtimePolicy: LIVE_OT_POLICY });
    expect(d17.workingMinutes).toBe(541);
    expect(d17.workingDuration).toBe('9h 01m');
    expect(d17.otMinutes).toBe(0);
    expect(d19.workingMinutes).toBe(563);
    expect(d19.workingDuration).toBe('9h 23m');
    expect(d19.otMinutes).toBe(0);
    expect(d22.workingMinutes).toBe(727);
    expect(d22.otMinutes).toBe(187);

    // 3. Employee Dashboard Monthly OT Report (buildEmployeeMonthlyAttendanceOtReport)
    const report = buildEmployeeMonthlyAttendanceOtReport({
      employee: vrm043,
      attendanceRecords: records,
      overtimeRequests: [],
      overtimePolicy: LIVE_OT_POLICY,
      departmentOtPolicies: LIVE_DEPT_POLICIES,
      employeeOtPolicies: [],
      payrollConfig: LIVE_PAYROLL_CONFIG,
      shifts: [],
      month: 12,
      year: 2026,
    });

    expect(report.showOtFields).toBe(true);
    expect(report.rows[0].otHrs).toBe(0);
    expect(report.rows[0].otAmount).toBe(0);
    expect(report.rows[1].otHrs).toBe(0);
    expect(report.rows[1].otAmount).toBe(0);
    expect(report.rows[2].otMinutes).toBe(187);
    expect(report.totalApprovedOtMinutes).toBe(187);
    expect(report.totalApprovedOtHours).toBe(3.12);

    // Compare against CEO Report exact calculation (calculateDailyOvertimeFromWorkedMinutes + calculateEnterpriseOvertimeRateAndAmount)
    const ceoElig = resolveEmployeeOtEligibility(vrm043, LIVE_DEPT_POLICIES, [], LIVE_OT_POLICY, '2026-12-22');
    const ceoOt = calculateDailyOvertimeFromWorkedMinutes({
      workedMinutes: 727,
      paidWorkingMinutes: ceoElig.paidWorkingMinutes,
      eligibilityMinutes: ceoElig.otEligibleAfterMinutes,
      roundToNearest30Minutes: ceoElig.roundOtToNearest30Mins,
    });
    const ceoAmt = calculateEnterpriseOvertimeRateAndAmount({
      employee: vrm043,
      approvedOtHours: ceoOt.otHours,
      approvedOtMinutes: ceoOt.otMinutes,
      dateStr: '2026-12-22',
      payrollConfig: LIVE_PAYROLL_CONFIG,
      overtimePolicy: LIVE_OT_POLICY,
      departmentOtPolicies: LIVE_DEPT_POLICIES,
      employeeOtPolicies: [],
      rateType: '1x Salary',
    });
    expect(report.totalApprovedOtHours).toBe(ceoOt.otHours);
    expect(report.totalApprovedOtAmount).toBe(ceoAmt.overtimeAmount);
  });

  it('sums exact integer OT minutes so monthly totals have zero 2-decimal rounding drift', () => {
    const vrm006: any = {
      id: 'emp-vrm-006',
      employeeId: 'VRM-006',
      firstName: 'Sivaranjani',
      lastName: 'Baskar',
      department: 'Dispatch',
      basicSalary: 5600,
      grossSalary: 14000,
      monthlyCtc: 14000,
      salaryDetails: { basicSalary: 5600, monthlyCtc: 14000 },
    };

    // Three days with 40m OT each: 40/60 = 0.67h rounded -> naive sum 0.67*3 = 2.01h,
    // while exact integer sum 40*3 = 120m = 2.00h!
    const records: any[] = [
      { id: 'r1', employeeId: 'VRM-006', department: 'Dispatch', date: '2026-12-01', checkIn: '09:00 AM', checkOut: '06:40 PM', workingHours: 9.67, status: 'Present' },
      { id: 'r2', employeeId: 'VRM-006', department: 'Dispatch', date: '2026-12-02', checkIn: '09:00 AM', checkOut: '06:40 PM', workingHours: 9.67, status: 'Present' },
      { id: 'r3', employeeId: 'VRM-006', department: 'Dispatch', date: '2026-12-03', checkIn: '09:00 AM', checkOut: '06:40 PM', workingHours: 9.67, status: 'Present' },
    ];

    const report = buildEmployeeMonthlyAttendanceOtReport({
      employee: vrm006,
      attendanceRecords: records,
      overtimeRequests: [],
      overtimePolicy: LIVE_OT_POLICY,
      departmentOtPolicies: LIVE_DEPT_POLICIES,
      employeeOtPolicies: [],
      payrollConfig: LIVE_PAYROLL_CONFIG,
      shifts: [],
      month: 12,
      year: 2026,
    });

    expect(report.totalApprovedOtMinutes).toBe(120);
    expect(report.totalApprovedOtHours).toBe(2); // Exact 2.00h, NOT 2.01h!
  });

  it('skips Absent, Holiday, Week Off, On Leave, and Missing Punch rows identically to CEO Web & Mobile', () => {
    expect(isNonWorkingOtStatus('Absent')).toBe(true);
    expect(isNonWorkingOtStatus('Holiday')).toBe(true);
    expect(isNonWorkingOtStatus('Week Off')).toBe(true);
    expect(isNonWorkingOtStatus('On Leave')).toBe(true);
    expect(isNonWorkingOtStatus('Missing Punch')).toBe(true);
    expect(isNonWorkingOtStatus('Present')).toBe(false);
    expect(isNonWorkingOtStatus('Late')).toBe(false);

    const vrm003: any = {
      id: 'emp-vrm-003',
      employeeId: 'VRM-003',
      firstName: 'Kaleeshwari',
      lastName: 'Perumal',
      department: 'Production',
      basicSalary: 8000,
      grossSalary: 20000,
      monthlyCtc: 20000,
      salaryDetails: { basicSalary: 8000, monthlyCtc: 20000 },
    };

    const records: any[] = [
      { id: 'h1', employeeId: 'VRM-003', department: 'Production', date: '2026-12-25', checkIn: '09:00 AM', checkOut: '08:00 PM', workingHours: 11, status: 'Holiday' },
      { id: 'w1', employeeId: 'VRM-003', department: 'Production', date: '2026-12-20', checkIn: '09:00 AM', checkOut: '08:00 PM', workingHours: 11, status: 'Week Off' },
      { id: 'a1', employeeId: 'VRM-003', department: 'Production', date: '2026-12-18', checkIn: '09:00 AM', checkOut: '08:00 PM', workingHours: 11, status: 'Absent' },
      { id: 'l1', employeeId: 'VRM-003', department: 'Production', date: '2026-12-17', checkIn: '09:00 AM', checkOut: '08:00 PM', workingHours: 11, status: 'On Leave' },
    ];

    const report = buildEmployeeMonthlyAttendanceOtReport({
      employee: vrm003,
      attendanceRecords: records,
      overtimeRequests: [],
      overtimePolicy: LIVE_OT_POLICY,
      departmentOtPolicies: LIVE_DEPT_POLICIES,
      employeeOtPolicies: [],
      payrollConfig: LIVE_PAYROLL_CONFIG,
      shifts: [],
      month: 12,
      year: 2026,
    });

    expect(report.totalApprovedOtMinutes).toBe(0);
    expect(report.totalApprovedOtHours).toBe(0);
    expect(report.totalApprovedOtAmount).toBe(0);
  });
});

describe('Workspace Repository Web Employee Payslip & Module Scoping Parity', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const employeeCaller: WorkspaceCaller = {
    id: 'uuid-emp-003',
    employeeId: 'VRM-003',
    email: 'vrm003@example.com',
    name: 'Kaleeshwari Perumal',
    role: 'Employee',
    companyId: 'company-a',
    isPrivileged: false,
  };

  const ceoCaller: WorkspaceCaller = {
    id: 'uuid-ceo-001',
    employeeId: 'VRM-001',
    email: 'ceo@example.com',
    name: 'Velmurugan M',
    role: 'CEO',
    companyId: 'company-a',
    isPrivileged: true,
  };

  it('returns ONLY own payroll_records_data rows to Web Employee (preserving EPF/ESIC/Advance/DA/HRA) and blocks employee_profiles_data', async () => {
    const querySpy = vi.spyOn(dbModule, 'query').mockResolvedValueOnce({
      rows: [
        {
          setting_key: 'payroll_records_data',
          setting_val: [
            { employeeId: 'VRM-003', month: 'November', year: 2026, status: 'Paid', da: 2452, hra: 4290, epfDeduction: 956.16, esiDeduction: 91.94, advanceDeduction: 1000, netSalary: 11209.9 },
            { employeeId: 'VRM-043', month: 'November', year: 2026, status: 'Paid', da: 1900, hra: 3300, epfDeduction: 760, esiDeduction: 72, advanceDeduction: 5000, netSalary: 9500 },
          ],
        },
      ],
      rowCount: 1,
    } as any);

    const result = await workspaceRepository.getCompanySettingsByKeys(
      'company-a',
      ['payroll_records_data', 'employee_profiles_data'],
      employeeCaller
    );

    // Ensure employee_profiles_data was excluded from SQL query params, while payroll_records_data was requested
    const queriedKeys = (querySpy.mock.calls[0]?.[1]?.[1] || []) as string[];
    expect(queriedKeys).toContain('payroll_records_data');
    expect(queriedKeys).not.toContain('employee_profiles_data');

    // Employee sees ONLY their own row with full payslip breakdown
    expect(Array.isArray(result.payroll_records_data)).toBe(true);
    expect(result.payroll_records_data).toHaveLength(1);
    expect(result.payroll_records_data[0].employeeId).toBe('VRM-003');
    expect(result.payroll_records_data[0].epfDeduction).toBe(956.16);
    expect(result.payroll_records_data[0].advanceDeduction).toBe(1000);
  });

  it('filters leave_requests_data and loan_records_data to caller own rows in getCoreCompanySettings for Employee, while CEO gets all', async () => {
    const dbRows = [
      {
        setting_key: 'leave_requests_data',
        setting_val: [
          { id: 'l1', employeeId: 'VRM-003', status: 'Approved' },
          { id: 'l2', employeeId: 'VRM-043', status: 'Pending' },
        ],
      },
      {
        setting_key: 'loan_records_data',
        setting_val: [
          { id: 'adv1', employeeId: 'VRM-003', requestedAmount: 5000 },
          { id: 'adv2', employeeId: 'VRM-020', requestedAmount: 10000 },
        ],
      },
      {
        setting_key: 'overtime_policy_data',
        setting_val: LIVE_OT_POLICY,
      },
    ];

    vi.spyOn(dbModule, 'query')
      .mockResolvedValueOnce({ rows: dbRows, rowCount: 3 } as any)
      .mockResolvedValueOnce({ rows: dbRows, rowCount: 3 } as any);

    const empCore = await workspaceRepository.getCoreCompanySettings('company-a', employeeCaller);
    expect(empCore.leave_requests_data).toHaveLength(1);
    expect(empCore.leave_requests_data[0].employeeId).toBe('VRM-003');
    expect(empCore.loan_records_data).toHaveLength(1);
    expect(empCore.loan_records_data[0].employeeId).toBe('VRM-003');
    expect(empCore.overtime_policy_data.otEligibleAfterMinutes).toBe(569);

    const ceoCore = await workspaceRepository.getCoreCompanySettings('company-a', ceoCaller);
    expect(ceoCore.leave_requests_data).toHaveLength(2);
    expect(ceoCore.loan_records_data).toHaveLength(2);
  });

  it('scopes getTasks and getAssets to caller own/assigned records for Employee, while CEO gets all company records', async () => {
    const taskRows = [
      {
        id: 't1',
        company_id: 'company-a',
        title: 'Own Task',
        responsible_person_id: 'VRM-003',
        assigned_by: 'Velmurugan M (CEO)',
        task_data: { assignees: [{ employeeId: 'VRM-003', employeeName: 'Kaleeshwari Perumal' }] },
      },
      {
        id: 't2',
        company_id: 'company-a',
        title: 'Colleague Only Task',
        responsible_person_id: 'VRM-043',
        assigned_by: 'Velmurugan M (CEO)',
        task_data: { assignees: [{ employeeId: 'VRM-043', employeeName: 'Vijay E' }] },
      },
      {
        id: 't3',
        company_id: 'company-a',
        title: 'Assigned By Me',
        responsible_person_id: 'VRM-043',
        assigned_by: 'Kaleeshwari Perumal (Employee)',
        task_data: { assignees: [{ employeeId: 'VRM-043', employeeName: 'Vijay E' }] },
      },
    ];

    vi.spyOn(dbModule, 'query')
      .mockResolvedValueOnce({ rows: taskRows, rowCount: 3 } as any)
      .mockResolvedValueOnce({ rows: taskRows, rowCount: 3 } as any);

    const empTasks = await workspaceRepository.getTasks('company-a', employeeCaller);
    expect(empTasks.map(t => t.id)).toEqual(['t1', 't3']);

    const ceoTasks = await workspaceRepository.getTasks('company-a', ceoCaller);
    expect(ceoTasks).toHaveLength(3);

    const assetRows = [
      { id: 'a1', company_id: 'company-a', asset_tag: 'AST-1', assigned_employee_id: 'uuid-emp-003', status: 'Assigned' },
      { id: 'a2', company_id: 'company-a', asset_tag: 'AST-2', assigned_employee_id: 'uuid-emp-043', status: 'Assigned' },
    ];
    vi.spyOn(workspaceRepository, 'resolveEmployeeUuid').mockResolvedValue({
      id: 'uuid-emp-003',
      employee_id: 'VRM-003',
    });
    vi.spyOn(dbModule, 'query')
      .mockResolvedValueOnce({ rows: assetRows, rowCount: 2 } as any)
      .mockResolvedValueOnce({ rows: assetRows, rowCount: 2 } as any);

    const empAssets = await workspaceRepository.getAssets('company-a', employeeCaller);
    expect(empAssets.map(a => a.id)).toEqual(['a1']);

    const ceoAssets = await workspaceRepository.getAssets('company-a', ceoCaller);
    expect(ceoAssets).toHaveLength(2);
  });
});
