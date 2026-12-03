import { describe, it, expect } from 'vitest';
import {
  calculateDailyOvertimeFromWorkedMinutes,
  roundOtMinutesToNearest30MidpointDown,
  resolvePolicyDailyOtConfig,
  resolveOvernightAttendanceSession,
} from '../src/services/shiftAttendanceEngine.js';
import {
  resolveBackendOvertimePolicyForEmployee,
  evaluateDailyOtWithPolicyContext,
} from '../src/services/overtimePolicyService.js';
import { computeFullPayroll } from '../src/services/calculationEngine.js';
import {
  calculateDailyOvertimeFromWorkedMinutes as feCalculateDailyOt,
  resolveOvernightAttendanceSession as feResolveOvernightSession,
  calculateAttendanceHoursAndStatus as feCalculateAttendanceHoursAndStatus,
  identifyEligibleOvertimeFromAttendance as feIdentifyEligibleOvertime,
  buildEmployeeMonthlyAttendanceOtReport as feBuildMonthlyOtReport,
  resolveEmployeeOtEligibility as feResolveEligibility,
} from '../../frontend/src/services/attendanceCalculationEngine';
import { calculateEmployeePayroll as feCalculateEmployeePayroll } from '../../frontend/src/services/policyEngine';

const ACCEPTANCE_MATRIX = [
  { label: '9h 01m', workedMinutes: 9 * 60 + 1, expectedOffMins: 0, expectedOnMins: 0 },
  { label: '9h 30m', workedMinutes: 9 * 60 + 30, expectedOffMins: 0, expectedOnMins: 0 },
  { label: '9h 31m', workedMinutes: 9 * 60 + 31, expectedOffMins: 31, expectedOnMins: 30 },
  { label: '11h 32m', workedMinutes: 11 * 60 + 32, expectedOffMins: 152, expectedOnMins: 150 },
  { label: '11h 45m', workedMinutes: 11 * 60 + 45, expectedOffMins: 165, expectedOnMins: 150 },
  { label: '11h 46m (midpoint+1)', workedMinutes: 11 * 60 + 46, expectedOffMins: 166, expectedOnMins: 180 },
  { label: '11h 59m', workedMinutes: 11 * 60 + 59, expectedOffMins: 179, expectedOnMins: 180 },
] as const;

const minutesToCheckOutTime = (startHour: number, totalElapsedMinutes: number): string => {
  const totalMins = startHour * 60 + totalElapsedMinutes;
  const h24 = Math.floor(totalMins / 60) % 24;
  const mins = totalMins % 60;
  const ampm = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 || 12;
  return `${String(h12).padStart(2, '0')}:${String(mins).padStart(2, '0')} ${ampm}`;
};

describe('BUSINZ HRMS Overtime Policy — Canonical Daily OT Acceptance Tests', () => {
  describe('1. Rounding helper (nearest 30m, exact midpoint rounded down)', () => {
    it('rounds midpoint down and 1 minute past midpoint up', () => {
      expect(roundOtMinutesToNearest30MidpointDown(0)).toBe(0);
      expect(roundOtMinutesToNearest30MidpointDown(15)).toBe(0);
      expect(roundOtMinutesToNearest30MidpointDown(16)).toBe(30);
      expect(roundOtMinutesToNearest30MidpointDown(31)).toBe(30);
      expect(roundOtMinutesToNearest30MidpointDown(45)).toBe(30);
      expect(roundOtMinutesToNearest30MidpointDown(46)).toBe(60);
      expect(roundOtMinutesToNearest30MidpointDown(165)).toBe(150); // 2h 45m -> 2h 30m
      expect(roundOtMinutesToNearest30MidpointDown(166)).toBe(180); // 2h 46m -> 3h 00m
      expect(roundOtMinutesToNearest30MidpointDown(179)).toBe(180); // 2h 59m -> 3h 00m
    });
  });

  describe('2. Exact Acceptance Matrix (9h paid, 9h 30m eligible after) — Backend & Frontend Parity', () => {
    for (const row of ACCEPTANCE_MATRIX) {
      it(`${row.label}: rounding OFF = ${row.expectedOffMins}m, rounding ON = ${row.expectedOnMins}m`, () => {
        // Backend pure rule
        const beOff = calculateDailyOvertimeFromWorkedMinutes({
          workedMinutes: row.workedMinutes,
          paidWorkingMinutes: 540,
          eligibilityMinutes: 570,
          roundToNearest30Minutes: false,
        });
        const beOn = calculateDailyOvertimeFromWorkedMinutes({
          workedMinutes: row.workedMinutes,
          paidWorkingMinutes: 540,
          eligibilityMinutes: 570,
          roundToNearest30Minutes: true,
        });

        expect(beOff.otMinutes).toBe(row.expectedOffMins);
        expect(beOn.otMinutes).toBe(row.expectedOnMins);

        // Frontend pure rule parity
        const feOff = feCalculateDailyOt({
          workedMinutes: row.workedMinutes,
          paidWorkingMinutes: 540,
          eligibilityMinutes: 570,
          roundToNearest30Minutes: false,
        });
        const feOn = feCalculateDailyOt({
          workedMinutes: row.workedMinutes,
          paidWorkingMinutes: 540,
          eligibilityMinutes: 570,
          roundToNearest30Minutes: true,
        });

        expect(feOff.otMinutes).toBe(row.expectedOffMins);
        expect(feOn.otMinutes).toBe(row.expectedOnMins);
        expect(feOff.otHours).toBe(beOff.otHours);
        expect(feOn.otHours).toBe(beOn.otHours);
      });
    }
  });

  describe('3. Punch-out & Attendance Correction sessions WITH existing break rules', () => {
    it('evaluates worked minutes AFTER 60m unpaid break identically on Backend and Frontend', () => {
      for (const row of ACCEPTANCE_MATRIX) {
        // Elapsed = net worked + 60m unpaid break so net worked after break == row.workedMinutes
        const checkOutStr = minutesToCheckOutTime(9, row.workedMinutes + 60);

        const beOff = resolveOvernightAttendanceSession({
          attendanceDate: '2026-11-10',
          checkIn: '09:00 AM',
          checkOut: checkOutStr,
          unpaidBreakMinutes: 60,
          deductBreakAlways: true,
          otThresholdHours: 9,
          otEligibleAfterMinutes: 570,
          roundToNearest30Minutes: false,
          otEligible: true,
        });
        const beOn = resolveOvernightAttendanceSession({
          attendanceDate: '2026-11-10',
          checkIn: '09:00 AM',
          checkOut: checkOutStr,
          unpaidBreakMinutes: 60,
          deductBreakAlways: true,
          otThresholdHours: 9,
          otEligibleAfterMinutes: 570,
          roundToNearest30Minutes: true,
          otEligible: true,
        });

        expect(beOff.netWorkedMinutes).toBe(row.workedMinutes);
        expect(beOff.otMinutes).toBe(row.expectedOffMins);
        expect(beOn.otMinutes).toBe(row.expectedOnMins);

        const feOff = feResolveOvernightSession({
          attendanceDate: '2026-11-10',
          checkIn: '09:00 AM',
          checkOut: checkOutStr,
          unpaidBreakMinutes: 60,
          deductBreakAlways: true,
          otThresholdHours: 9,
          otEligibleAfterMinutes: 570,
          roundToNearest30Minutes: false,
          otEligible: true,
        });
        const feOn = feResolveOvernightSession({
          attendanceDate: '2026-11-10',
          checkIn: '09:00 AM',
          checkOut: checkOutStr,
          unpaidBreakMinutes: 60,
          deductBreakAlways: true,
          otThresholdHours: 9,
          otEligibleAfterMinutes: 570,
          roundToNearest30Minutes: true,
          otEligible: true,
        });

        expect(feOff.netWorkedMinutes).toBe(row.workedMinutes);
        expect(feOff.otMinutes).toBe(row.expectedOffMins);
        expect(feOn.otMinutes).toBe(row.expectedOnMins);
      }
    });

    it('calculateAttendanceHoursAndStatus uses saved policy values after shift break', () => {
      const shift = {
        id: 'SH-1',
        shiftName: 'General',
        shiftCode: 'GEN',
        startTime: '09:00 AM',
        endTime: '06:00 PM',
        requiredWorkingHours: 9,
        breakDurationMinutes: 30,
        gracePeriodMinutes: 15,
        lateThresholdMinutes: 15,
        earlyCheckoutThresholdMinutes: 10,
        otStartsAfter: 'After required working hours completed' as const,
        maximumDailyOtHours: 6,
      };
      const basePolicy: any = {
        id: 'OTP-001',
        enabled: true,
        defaultDailyPaidHours: 9,
        otEligibleAfterMinutes: 570,
        roundOtToNearest30Mins: false,
        enforceDailyOtCap: false,
      };

      // 11h 45m net worked + 30m break = 12h 15m elapsed => 09:00 AM to 09:15 PM
      const resOff = feCalculateAttendanceHoursAndStatus({
        checkIn: '09:00 AM',
        checkOut: '09:15 PM',
        shift,
        otPolicy: { ...basePolicy, roundOtToNearest30Mins: false },
        isOtEligible: true,
      });
      const resOn = feCalculateAttendanceHoursAndStatus({
        checkIn: '09:00 AM',
        checkOut: '09:15 PM',
        shift,
        otPolicy: { ...basePolicy, roundOtToNearest30Mins: true },
        isOtEligible: true,
      });

      expect(resOff.workedHours).toBe(11.75);
      expect(resOff.potentialOtHours).toBe(2.75); // 2h 45m
      expect(resOn.potentialOtHours).toBe(2.5); // 2h 30m (midpoint rounded down)
    });
  });

  describe('4. Applicable departments, effective date, policy enabled, and CEO exemption', () => {
    const savedOvertimePolicy = {
      id: 'OTP-001',
      enabled: true,
      defaultDailyPaidHours: 9,
      otEligibleAfterMinutes: 570,
      roundOtToNearest30Mins: true,
      effectiveFrom: '2026-11-01',
      effectiveTo: '2026-11-30',
      wageBase: 'GROSS' as const,
      divisorMode: 'CALENDAR_DAYS' as const,
      defaultMultiplier: '1x Salary' as const,
      regularMultiplier: 1,
    };

    const deptPolicies = [
      { id: 'DOT-PROD', department: 'Production', otAllowed: true, standardShiftHours: 9, effectiveFrom: '2026-11-01' },
      { id: 'DOT-SALES', department: 'Sales', otAllowed: false, standardShiftHours: 9, effectiveFrom: '2026-11-01' },
    ];

    it('grants OT only to applicable departments within effective date window', () => {
      const prodOnDate = resolveBackendOvertimePolicyForEmployee({
        employee: { id: 'e-1', employeeId: 'VRM-003', department: 'Production' },
        attendanceDate: '2026-11-15',
        overtimePolicy: savedOvertimePolicy,
        departmentOtPolicies: deptPolicies,
      });
      expect(prodOnDate.eligible).toBe(true);
      expect(evaluateDailyOtWithPolicyContext(11 * 60 + 59, prodOnDate).otMinutes).toBe(180);

      // Before effectiveFrom -> 0 OT
      const prodBeforeEffective = resolveBackendOvertimePolicyForEmployee({
        employee: { id: 'e-1', employeeId: 'VRM-003', department: 'Production' },
        attendanceDate: '2026-10-31',
        overtimePolicy: savedOvertimePolicy,
        departmentOtPolicies: deptPolicies,
      });
      expect(prodBeforeEffective.eligible).toBe(false);
      expect(evaluateDailyOtWithPolicyContext(11 * 60 + 59, prodBeforeEffective).otMinutes).toBe(0);

      // Non-applicable department -> 0 OT
      const salesOnDate = resolveBackendOvertimePolicyForEmployee({
        employee: { id: 'e-2', employeeId: 'VRM-009', department: 'Sales' },
        attendanceDate: '2026-11-15',
        overtimePolicy: savedOvertimePolicy,
        departmentOtPolicies: deptPolicies,
      });
      expect(salesOnDate.eligible).toBe(false);
      expect(evaluateDailyOtWithPolicyContext(11 * 60 + 59, salesOnDate).otMinutes).toBe(0);

      // Frontend eligibility parity
      const feProdBefore = feResolveEligibility(
        { id: 'e-1', employeeId: 'VRM-003', department: 'Production' },
        deptPolicies as any,
        [],
        savedOvertimePolicy as any,
        '2026-10-31'
      );
      expect(feProdBefore.isEligible).toBe(false);

      const feSales = feResolveEligibility(
        { id: 'e-2', employeeId: 'VRM-009', department: 'Sales' },
        deptPolicies as any,
        [],
        savedOvertimePolicy as any,
        '2026-11-15'
      );
      expect(feSales.isEligible).toBe(false);
    });

    it('reads non-default saved policy values (e.g. 8h paid, 8h 45m eligible after)', () => {
      const customRule = resolvePolicyDailyOtConfig({
        overtimePolicy: {
          defaultDailyPaidHours: 8,
          otEligibleAfterMinutes: 8 * 60 + 45,
          roundOtToNearest30Mins: false,
        },
      });
      expect(customRule.paidWorkingMinutes).toBe(480);
      expect(customRule.eligibilityMinutes).toBe(525);
      // 8h 45m exact -> 0; 8h 46m -> 46m OT (baseline 8h = 480m)
      expect(
        calculateDailyOvertimeFromWorkedMinutes({
          workedMinutes: 525,
          paidWorkingMinutes: customRule.paidWorkingMinutes,
          eligibilityMinutes: customRule.eligibilityMinutes,
          roundToNearest30Minutes: false,
        }).otMinutes
      ).toBe(0);
      expect(
        calculateDailyOvertimeFromWorkedMinutes({
          workedMinutes: 526,
          paidWorkingMinutes: customRule.paidWorkingMinutes,
          eligibilityMinutes: customRule.eligibilityMinutes,
          roundToNearest30Minutes: false,
        }).otMinutes
      ).toBe(46);
    });
  });

  describe('5. OT Requests, Reports, Payroll, Payslips & Payroll Locks', () => {
    const employee: any = {
      id: 'emp-003',
      employeeId: 'VRM-003',
      firstName: 'Kaleeshwari',
      lastName: 'Perumal',
      department: 'Production',
      designation: 'Machine Operator',
      status: 'Active',
      joiningDate: '2024-01-01',
      basicSalary: 6000,
      salaryDetails: { monthlyCtc: 15000, grossSalary: 15000 },
      withPf: false,
    };

    const deptPolicies: any[] = [
      { id: 'DOT-PROD', department: 'Production', otAllowed: true, standardShiftHours: 9, effectiveFrom: '2026-01-01' },
    ];

    const attendanceRecords: any[] = ACCEPTANCE_MATRIX.map((row, idx) => {
      const day = String(idx + 1).padStart(2, '0');
      return {
        id: `att-${day}`,
        employeeId: 'VRM-003',
        employeeName: 'Kaleeshwari Perumal',
        department: 'Production',
        date: `2026-11-${day}`,
        shiftDate: `2026-11-${day}`,
        checkIn: '09:00 AM',
        checkOut: minutesToCheckOutTime(9, row.workedMinutes),
        workingHours: Math.round((row.workedMinutes / 60) * 100) / 100,
        status: 'Present',
      };
    });

    it('OT requests & monthly reports produce identical daily OT for rounding OFF and ON', () => {
      for (const roundOn of [false, true]) {
        const otPolicy: any = {
          id: 'OTP-001',
          enabled: true,
          wageBase: 'GROSS',
          divisorMode: 'CALENDAR_DAYS',
          defaultDailyPaidHours: 9,
          otEligibleAfterMinutes: 570,
          roundOtToNearest30Mins: roundOn,
          defaultMultiplier: '1x Salary',
          regularMultiplier: 1,
          effectiveFrom: '2026-01-01',
          enforceDailyOtCap: false,
        };

        const scanRes = feIdentifyEligibleOvertime({
          employees: [employee],
          attendanceRecords,
          existingOtRequests: [],
          departmentOtPolicies: deptPolicies,
          employeeOtPolicies: [],
          overtimePolicy: otPolicy,
          payrollConfig: { salaryDivisorMode: 'CALENDAR_DAYS' } as any,
          shifts: [],
          lockedPayrollMonths: new Set(['2026-10']),
        });
        const generatedReqs = scanRes.eligibleNewRequests;

        const expectedNonZero = ACCEPTANCE_MATRIX.filter((r) => (roundOn ? r.expectedOnMins : r.expectedOffMins) > 0);
        expect(generatedReqs.length).toBe(expectedNonZero.length);
        expectedNonZero.forEach((row, i) => {
          const expectedMins = roundOn ? row.expectedOnMins : row.expectedOffMins;
          expect(generatedReqs[i].otMinutes).toBe(expectedMins);
          expect(generatedReqs[i].isBackdatedArrear).toBe(false);
        });

        const report = feBuildMonthlyOtReport({
          employee,
          attendanceRecords,
          overtimeRequests: [],
          overtimePolicy: otPolicy,
          departmentOtPolicies: deptPolicies,
          employeeOtPolicies: [],
          payrollConfig: { salaryDivisorMode: 'CALENDAR_DAYS' } as any,
          shifts: [],
          month: 11,
          year: 2026,
        });

        const totalExpectedMins = ACCEPTANCE_MATRIX.reduce(
          (sum, r) => sum + (roundOn ? r.expectedOnMins : r.expectedOffMins),
          0
        );
        expect(Math.round(report.totalApprovedOtHours * 60)).toBe(totalExpectedMins);
        expect(report.rows.length).toBe(ACCEPTANCE_MATRIX.length);
        ACCEPTANCE_MATRIX.forEach((row, i) => {
          const expectedMins = roundOn ? row.expectedOnMins : row.expectedOffMins;
          expect(Math.round(report.rows[i].otHrs * 60)).toBe(expectedMins);
        });
      }
    });

    it('respects payroll lock by flagging locked-month OT as backdated arrear', () => {
      const otPolicy: any = {
        id: 'OTP-001',
        enabled: true,
        wageBase: 'GROSS',
        divisorMode: 'CALENDAR_DAYS',
        defaultDailyPaidHours: 9,
        otEligibleAfterMinutes: 570,
        roundOtToNearest30Mins: false,
        defaultMultiplier: '1x Salary',
        regularMultiplier: 1,
        effectiveFrom: '2026-01-01',
      };

      const lockedScan = feIdentifyEligibleOvertime({
        employees: [employee],
        attendanceRecords: [attendanceRecords[2]], // 9h 31m on 2026-11-03 -> 31m OT
        existingOtRequests: [],
        departmentOtPolicies: deptPolicies,
        employeeOtPolicies: [],
        overtimePolicy: otPolicy,
        payrollConfig: { salaryDivisorMode: 'CALENDAR_DAYS' } as any,
        shifts: [],
        lockedPayrollMonths: new Set(['2026-11']),
        currentOpenPayrollMonth: 'December',
        currentOpenPayrollYear: 2026,
      });
      const lockedReqs = lockedScan.eligibleNewRequests;

      expect(lockedReqs).toHaveLength(1);
      expect(lockedReqs[0].otMinutes).toBe(31);
      expect(lockedReqs[0].isBackdatedArrear).toBe(true);
      expect(lockedReqs[0].targetPayrollMonth).toBe('December');
      expect(lockedReqs[0].targetPayrollYear).toBe(2026);
    });

    it('Backend & Frontend Payroll compute exact OT amount from approved OT minutes using Paid Working Hours / Day', () => {
      // ₹15,000 / 30 days / 9 paid hours = ₹55.555555... / hr
      // Approved OT: 31m (from 9h 31m rounding OFF) + 2h 45m (165m from 11h 45m rounding OFF) = 196m
      // Expected OT @ 1x = (196 / 60) * (15000 / 30 / 9) = 181.48148... => ₹181.48
      // Expected OT @ 2x = (196 / 60) * (15000 / 30 / 9) * 2 = 362.96296... => ₹362.96
      const otPolicy1x: any = {
        id: 'OTP-001',
        enabled: true,
        wageBase: 'GROSS',
        divisorMode: 'CALENDAR_DAYS',
        defaultDailyPaidHours: 9,
        otEligibleAfterMinutes: 570,
        roundOtToNearest30Mins: false,
        defaultMultiplier: '1x Salary',
        regularMultiplier: 1,
        effectiveFrom: '2026-01-01',
      };

      const approvedOtRecords = [
        {
          id: 'OTR-1',
          employeeId: 'VRM-003',
          date: '2026-11-03',
          status: 'Approved',
          otHours: 0.52,
          otMinutes: 31,
          approvedOtHours: 0.52,
          approvedOtMinutes: 31,
          rateType: '1x Salary',
        },
        {
          id: 'OTR-2',
          employeeId: 'VRM-003',
          date: '2026-11-05',
          status: 'Approved',
          otHours: 2.75,
          otMinutes: 165,
          approvedOtHours: 2.75,
          approvedOtMinutes: 165,
          rateType: '1x Salary',
        },
      ];

      const bePayroll = computeFullPayroll({
        employeeId: 'VRM-003',
        monthlySalary: 15000,
        basicPercentage: 40,
        daPercentage: 20,
        conveyancePercentage: 5,
        hraPercentage: 35,
        payrollMonth: 11,
        payrollYear: 2026,
        withPf: false,
        settings: {
          standardWorkingDays: 30,
          workingHoursPerDay: 9,
          pfEmployeeRate: 12,
          pfEmployerRate: 12,
          pfWageCeiling: 15000,
          esiEmployeeRate: 0.75,
          esiEmployerRate: 3.25,
          esiWageCeiling: 21000,
          ptSlabs: [],
          lopEnabled: false,
          lateDeductionEnabled: false,
          lateDeductionThreshold: 3,
          lateDeductionType: 'HALF_DAY',
          lateDeductionValue: 0,
        },
        overtimePolicy: otPolicy1x,
        departmentOtPolicies: deptPolicies,
        employeeOtPolicies: [],
        approvedOvertimeRecords: approvedOtRecords,
        attendance: { workingDays: 30, presentDays: 30, paidLeaveDays: 0, unpaidLeaveDays: 0, absentDays: 0, halfDays: 0, lopDays: 0 },
        employeeContext: { id: 'emp-003', department: 'Production', designation: 'Machine Operator', role: 'Employee' },
      });

      expect(bePayroll.calculationAudit?.overtimeAudit?.totalMinutes).toBe(196);
      expect(bePayroll.overtimeAmount).toBe(181.48);

      const fePayroll = feCalculateEmployeePayroll(
        employee,
        [],
        [],
        [],
        [],
        undefined,
        undefined,
        {
          salaryDivisorMode: 'CALENDAR_DAYS',
          pfEnabled: false,
          esiEnabled: false,
          ptEnabled: false,
          components: [],
        } as any,
        'November',
        2026,
        [],
        {
          overtimePolicy: otPolicy1x,
          departmentOtPolicies: deptPolicies,
          employeeOtPolicies: [],
          overtimeRequests: approvedOtRecords as any,
        }
      );

      expect(fePayroll.overtimeAmount).toBe(181.48);
    });
  });
});
