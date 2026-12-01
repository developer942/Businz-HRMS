import { describe, expect, it } from 'vitest';
import {
  computeFullPayroll,
  computeDepartmentAwareOvertime,
  calculateEnterpriseOvertimeRateAndAmount,
  parseOtDurationToMinutes,
  parseOtDurationToHours,
  evaluateFormulaRaw,
  evaluateFormulaStrict,
  validateSalaryComponents,
  PayrollConfigurationError,
} from '../src/services/calculationEngine.js';
import { evaluateMonthlyLatePolicyForPayroll, ConfiguredLatePolicy } from '../src/services/latePolicyService.js';
import { isComponentEligible } from '../src/services/componentEligibilityEngine.js';
import { amountToIndianWords } from '../src/utils/amountInWords.js';
import { PayrollSettingsModel, SalaryComponentConfig } from '../src/types/payroll.js';
import {
  calculateOtSalaryAmount as frontendCalculateOt,
} from '../../frontend/src/services/attendanceCalculationEngine';
import {
  evaluateAttendanceLateDeduction as frontendEvaluateLate,
  calculateEmployeePayroll as frontendCalcPayroll,
} from '../../frontend/src/services/policyEngine';
import { isComponentEligible as frontendIsComponentEligible } from '../../frontend/src/services/componentEligibilityEngine';
import { amountToIndianWords as frontendAmountToWords } from '../../frontend/src/components/documents/CompanyDocumentParts';

const screenshotComponents: SalaryComponentConfig[] = [
  { id: 'c-basic', name: 'BASIC SALARY', code: 'BASIC', type: 'EARNING', calculationMethod: 'PERCENTAGE', defaultValue: 40, percentageBase: 'CTC', isStatutory: false, active: true, isConfidential: false, description: 'Basic Salary', eligibilityType: 'ALL' },
  { id: 'c-hra', name: 'House Rent Allowance', code: 'HRA', type: 'EARNING', calculationMethod: 'PERCENTAGE', defaultValue: 35, percentageBase: 'CTC', isStatutory: false, active: true, isConfidential: false, description: 'HRA', eligibilityType: 'ALL' },
  { id: 'c-da', name: 'Dearness Allowance', code: 'DA', type: 'EARNING', calculationMethod: 'PERCENTAGE', defaultValue: 20, percentageBase: 'CTC', isStatutory: false, active: true, isConfidential: false, description: 'DA', eligibilityType: 'ALL' },
  { id: 'c-conv', name: 'Conveyance', code: 'CONV', type: 'EARNING', calculationMethod: 'PERCENTAGE', defaultValue: 5, percentageBase: 'CTC', isStatutory: false, active: true, isConfidential: false, description: 'Conveyance', eligibilityType: 'ALL' },
  { id: 'c-erf', name: "Employees' Provident Fund", code: 'ERF', type: 'DEDUCTION', calculationMethod: 'FORMULA', defaultValue: 0, formula: '(BASIC+DA+CONV)*12/100', percentageBase: 'GROSS', isStatutory: true, active: true, isConfidential: false, description: 'EPF', eligibilityType: 'ALL' },
  { id: 'c-esic', name: "Employees' State Insurance Corporation", code: 'ESIC', type: 'DEDUCTION', calculationMethod: 'FORMULA', defaultValue: 0, formula: '(BASIC+HRA+DA+CONV+OT)*0.75/100', percentageBase: 'GROSS', isStatutory: true, active: true, isConfidential: false, description: 'ESIC', eligibilityType: 'SALARY_CONDITION', eligibilityBase: 'CTC', eligibilityOperator: '<=', eligibilityLimit: 21000 },
];

const baseSettings: PayrollSettingsModel = {
  id: 'set-1',
  orgKey: 'global',
  pfEnabled: true,
  pfRate: 12,
  pfWageCeiling: 15000,
  pfWageComponents: { basic: true, da: true, conveyance: true, hra: false, attendance_bonus: false, overtime: false, other_earnings: false },
  esicEnabled: true,
  esicRate: 0.75,
  esicSalaryThreshold: 21000,
  esicWageComponents: { basic: true, da: true, conveyance: true, hra: true, attendance_bonus: true, overtime: true, other_earnings: true },
  professionalTaxEnabled: false,
  professionalTaxAmount: 0,
  lopEnabled: true,
  attendanceBonusEnabled: false,
  overtimeEnabled: true,
  standardWorkingDays: 26,
  payrollCycleDay: 1,
};

const fiveMinGracePolicy: ConfiguredLatePolicy = {
  id: 'LP-5M',
  policyName: '5 Min Grace 3 Free Policy',
  applicableDepartments: 'ALL',
  applicableDesignations: 'ALL',
  applicableShifts: 'ALL',
  applicableEmployees: 'ALL',
  graceTimeMinutes: 5,
  allowedLateCount: 3,
  warningSystemEnabled: true,
  halfDayRuleEnabled: true,
  halfDayThresholdCount: 4,
  lopRuleEnabled: true,
  lopThresholdCount: 6,
  status: 'Active',
};

const shift9am: any = {
  id: 'shift-9am',
  shiftName: 'General 9AM',
  startTime: '09:00',
  endTime: '18:00',
  gracePeriodMins: 5,
  workingHours: 9,
};

function buildNovAttendance(empId: string, lateDates: string[], absentDates: string[] = []) {
  const lateSet = new Set(lateDates);
  const absSet = new Set(absentDates);
  const rows: any[] = [];
  for (let d = 1; d <= 30; d++) {
    const iso = `2026-11-${String(d).padStart(2, '0')}`;
    const dow = new Date(`${iso}T00:00:00+05:30`).getDay();
    if (dow === 0) continue;
    if (absSet.has(iso)) {
      rows.push({ employeeId: empId, date: iso, status: 'Absent', checkIn: null, checkOut: null, workingHours: 0 });
      continue;
    }
    const isLate = lateSet.has(iso);
    rows.push({
      id: `att-${empId}-${iso}`,
      employeeId: empId,
      date: iso,
      shiftDate: iso,
      shiftId: 'shift-9am',
      status: isLate ? 'Late' : 'Present',
      checkIn: isLate ? `${iso}T09:25:00+05:30` : `${iso}T09:00:00+05:30`,
      checkOut: `${iso}T18:00:00+05:30`,
      workingHours: 9,
      lateStatus: isLate ? 'Late (25m)' : 'On Time',
      lateDurationMinutes: isLate ? 25 : 0,
    });
  }
  return rows;
}

describe('BUSINZ HRMS — Complete Payslip Calculation, Payroll Settings, OT & Attendance Correction Suite', () => {
  it('1. Settings Preview sample fixture reproduces ERF=1170.00 and ESIC=120.83 identically', () => {
    const sampleCtx = { CTC: 15000, BASIC: 6000, HRA: 5250, DA: 3000, CONV: 750, OT: 1111.11 };
    const erfRaw = evaluateFormulaRaw('(BASIC+DA+CONV)*12/100', sampleCtx);
    const esicRaw = evaluateFormulaRaw('(BASIC+HRA+DA+CONV+OT)*0.75/100', sampleCtx);

    expect(erfRaw.toFixed(2)).toBe('1170.00');
    expect(evaluateFormulaStrict('(BASIC+DA+CONV)*12/100', sampleCtx)).toBe(1170);
    expect(esicRaw.toFixed(6)).toBe('120.833325');
    expect(evaluateFormulaStrict('(BASIC+HRA+DA+CONV+OT)*0.75/100', sampleCtx)).toBe(120.83);
  });

  it('2. ESIC Monthly CTC <= 21000 boundary (21000 eligible, 21000.01 ineligible, 28000 partial month ineligible)', () => {
    const esicComp = screenshotComponents.find(c => c.code === 'ESIC')!;
    // Backend & Frontend eligibility engines MUST agree
    expect(isComponentEligible(esicComp, { monthlyCtc: 21000, grossSalary: 21000, withPf: true })).toBe(true);
    expect(isComponentEligible(esicComp, { monthlyCtc: 21000.01, grossSalary: 21000.01, withPf: true })).toBe(false);
    expect(isComponentEligible(esicComp, { monthlyCtc: 28000, grossSalary: 18666.67, withPf: true })).toBe(false);

    expect(frontendIsComponentEligible(esicComp as any, { monthlyCtc: 21000, grossSalary: 21000, withPf: true })).toBe(true);
    expect(frontendIsComponentEligible(esicComp as any, { monthlyCtc: 21000.01, grossSalary: 21000.01, withPf: true })).toBe(false);
    expect(frontendIsComponentEligible(esicComp as any, { monthlyCtc: 28000, grossSalary: 18666.67, withPf: true })).toBe(false);
  });

  it('3. ERF/EPF symbol identity, duplicate PF rejection, unknown variable, division by zero & cycles fail deterministically', () => {
    // Unknown variable throws instead of silently becoming 0
    expect(() => evaluateFormulaStrict('(BASIC+UNKNOWN_VAR)*12/100', { BASIC: 6000 })).toThrow(PayrollConfigurationError);
    // Division by zero throws
    expect(() => evaluateFormulaStrict('BASIC/0', { BASIC: 6000 })).toThrow(PayrollConfigurationError);
    // ERF <-> EPF alias resolves cleanly when one is bound
    expect(evaluateFormulaStrict('EPF + 100', { ERF: 1170 })).toBe(1270);

    // Duplicate PF deduction rejected
    const dupPf = [
      ...screenshotComponents,
      { ...screenshotComponents[4], id: 'c-pf2', code: 'EPF', name: 'Second PF' },
    ];
    expect(validateSalaryComponents(dupPf).isValid).toBe(false);

    // Dependency cycle A -> B -> A rejected
    const cyclic: SalaryComponentConfig[] = [
      { id: 'a', name: 'Comp A', code: 'COMP_A', type: 'DEDUCTION', calculationMethod: 'FORMULA', defaultValue: 0, formula: 'COMP_B*0.1', isStatutory: false, active: true, isConfidential: false, description: '', eligibilityType: 'ALL' },
      { id: 'b', name: 'Comp B', code: 'COMP_B', type: 'DEDUCTION', calculationMethod: 'FORMULA', defaultValue: 0, formula: 'COMP_A*0.1', isStatutory: false, active: true, isConfidential: false, description: '', eligibilityType: 'ALL' },
    ];
    expect(validateSalaryComponents(cyclic).isValid).toBe(false);
  });

  it('4. Late -> On Time correction: 4->3 removes monthly late charge; 5->4 (correcting 1st late) retains exact 1 half-day charge; independent absence LOP preserved', () => {
    // 4 lates -> 1 half-day penalty on 18,000 CTC (Basic = 7,200; daily Basic = 240; 0.5 day = 120)
    const fourLateRows = buildNovAttendance('EMP-1', ['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05']);
    const before4 = computeFullPayroll({
      employeeId: 'EMP-1', monthlySalary: 18000, basicPercentage: 40, daPercentage: 20, conveyancePercentage: 5, hraPercentage: 35,
      payrollMonth: 11, payrollYear: 2026, settings: baseSettings, configuredComponents: screenshotComponents,
      latePolicy: fiveMinGracePolicy, shifts: [shift9am], assignedShift: shift9am,
      attendanceRecords: fourLateRows,
      attendance: { workingDays: 30, presentDays: 30, paidLeaveDays: 0, unpaidLeaveDays: 0, absentDays: 0, halfDays: 0, lopDays: 0, overtimeHours: 0 },
    });
    expect(before4.lateCount).toBe(4);
    expect(before4.lateAttendanceDeduction).toBe(120);

    // Correct 2026-11-05 from 09:25 -> 09:00 -> 3 remaining lates (<= 3 free) -> 0 late charge!
    const corrected3Rows = fourLateRows.map(r =>
      r.date === '2026-11-05'
        ? { ...r, checkIn: '2026-11-05T09:00:00+05:30', status: 'Present', lateStatus: 'On Time', lateDurationMinutes: 0, isCorrected: true, originalCheckIn: '2026-11-05T09:25:00+05:30' }
        : r
    );
    const after3 = computeFullPayroll({
      employeeId: 'EMP-1', monthlySalary: 18000, basicPercentage: 40, daPercentage: 20, conveyancePercentage: 5, hraPercentage: 35,
      payrollMonth: 11, payrollYear: 2026, settings: baseSettings, configuredComponents: screenshotComponents,
      latePolicy: fiveMinGracePolicy, shifts: [shift9am], assignedShift: shift9am,
      attendanceRecords: corrected3Rows,
      attendance: { workingDays: 30, presentDays: 30, paidLeaveDays: 0, unpaidLeaveDays: 0, absentDays: 0, halfDays: 0, lopDays: 0, overtimeHours: 0 },
    });
    expect(after3.lateCount).toBe(3);
    expect(after3.lateAttendanceDeduction).toBe(0);
    expect(after3.netSalary).toBe(before4.netSalary + 120);

    // 5 lates + 1 independent Absent day -> correct EARLY late (#1: 2026-11-02) to 09:00 -> 4 remain (1 half-day), AND 1 Absent LOP day MUST survive!
    const fiveLatePlusAbsent = buildNovAttendance(
      'EMP-1',
      ['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06'],
      ['2026-11-12']
    );
    const correctedFirstLate = fiveLatePlusAbsent.map(r =>
      r.date === '2026-11-02'
        ? { ...r, checkIn: '2026-11-02T09:00:00+05:30', status: 'Present', lateStatus: 'On Time', lateDurationMinutes: 0, isCorrected: true }
        : r
    );
    const after5to4 = computeFullPayroll({
      employeeId: 'EMP-1', monthlySalary: 18000, basicPercentage: 40, daPercentage: 20, conveyancePercentage: 5, hraPercentage: 35,
      payrollMonth: 11, payrollYear: 2026, settings: baseSettings, configuredComponents: screenshotComponents,
      latePolicy: fiveMinGracePolicy, shifts: [shift9am], assignedShift: shift9am,
      attendanceRecords: correctedFirstLate,
      attendance: { workingDays: 30, presentDays: 29, paidLeaveDays: 0, unpaidLeaveDays: 1, absentDays: 1, halfDays: 0, lopDays: 1, overtimeHours: 0 },
    });
    expect(after5to4.lateCount).toBe(4);
    expect(after5to4.lateAttendanceDeduction).toBe(120); // Exactly 1 half-day penalty remains
    expect(after5to4.lopDays).toBe(1); // Independent Absent day LOP preserved!
    expect(after5to4.paidDays).toBe(29);
  });

  it('5. Department OT Policy: 15000/30/9*10 = 555.56 (NOT 555.60), Gross=15555.56, ESIC=116.67, HH:MM parsing, 28/29/30/31 divisors & Fixed Hourly', () => {
    // Duration parsing: 1:30 = 90m = 1.5h; 10:30 = 630m = 10.5h (never 10.30!)
    expect(parseOtDurationToMinutes('1:30')).toBe(90);
    expect(parseOtDurationToHours('1:30')).toBe(1.5);
    expect(parseOtDurationToMinutes('10:30')).toBe(630);
    expect(parseOtDurationToHours('10:30')).toBe(10.5);

    // Backend & Frontend OT calculation MUST NOT early-round 55.56 * 10 = 555.60
    const otFixture = calculateEnterpriseOvertimeRateAndAmount({
      approvedHours: 10,
      wageBaseMode: 'CTC',
      monthlyCtc: 15000,
      divisorDays: 30,
      dailyPaidHours: 9,
      multiplier: '1x Salary',
    });
    expect(otFixture.hourlyRate).toBe(55.56);
    expect(otFixture.calculatedAmount).toBe(555.56);

    const feOtFixture = frontendCalculateOt({
      otHours: 10,
      dailySalary: 500, // 15000 / 30
      standardWorkingHours: 9,
      otPolicy: { rateMethod: 'Daily Salary Based', regularMultiplier: 1.0 } as any,
    });
    expect(feOtFixture.hourlyRate).toBe(55.56);
    expect(feOtFixture.otAmount).toBe(555.56);

    // 28 / 29 / 30 / 31-day automatic month divisors
    const otPolicy = {
      id: 'OTP-001', enabled: true, rateMethod: 'Salary Based Rate', wageBase: 'CTC',
      divisorMode: 'CALENDAR_DAYS', defaultDailyPaidHours: 9, defaultMultiplier: '1x Salary',
      effectiveFrom: '2026-01-01', applicableDepartmentIds: ['dept-prod', 'dept-dispatch'],
      applicableDepartments: ['Dispatch', 'Dispatch Loading', 'FLOOR', 'Production'],
    };
    const feb28 = computeDepartmentAwareOvertime({
      employeeId: 'E-PROD', departmentId: 'dept-prod', departmentName: 'Production',
      payrollMonth: 2, payrollYear: 2026, monthlyCtc: 15000, fullBasic: 6000, fullDa: 3000, fullFixedGross: 15000,
      overtimePolicy: otPolicy,
      approvedOvertimeRecords: [{ id: 'o1', employeeId: 'E-PROD', date: '2026-02-10', hours: 10, status: 'Approved' }],
    });
    expect(feb28.divisorDays).toBe(28);
    expect(feb28.payableAmount).toBe(595.24); // 15000 / 28 / 9 * 10 = 595.238095 -> 595.24

    const feb29Leap = computeDepartmentAwareOvertime({
      employeeId: 'E-PROD', departmentId: 'dept-prod', departmentName: 'Production',
      payrollMonth: 2, payrollYear: 2028, monthlyCtc: 15000, fullBasic: 6000, fullDa: 3000, fullFixedGross: 15000,
      overtimePolicy: otPolicy,
      approvedOvertimeRecords: [{ id: 'o2', employeeId: 'E-PROD', date: '2028-02-10', hours: 10, status: 'Approved' }],
    });
    expect(feb29Leap.divisorDays).toBe(29);

    const dec31 = computeDepartmentAwareOvertime({
      employeeId: 'E-PROD', departmentId: 'dept-prod', departmentName: 'Production',
      payrollMonth: 12, payrollYear: 2026, monthlyCtc: 15000, fullBasic: 6000, fullDa: 3000, fullFixedGross: 15000,
      overtimePolicy: otPolicy,
      approvedOvertimeRecords: [{ id: 'o3', employeeId: 'E-PROD', date: '2026-12-10', hours: 10, status: 'Approved' }],
    });
    expect(dec31.divisorDays).toBe(31);

    // Full payroll integration with duplicate OT records (must deduplicate and feed ESIC with 555.56!)
    const novFullAtt = buildNovAttendance('E-PROD', []);
    const payrollWithOt = computeFullPayroll({
      employeeId: 'E-PROD', monthlySalary: 15000, basicPercentage: 40, daPercentage: 20, conveyancePercentage: 5, hraPercentage: 35,
      payrollMonth: 11, payrollYear: 2026, settings: baseSettings, configuredComponents: screenshotComponents,
      overtimePolicy: otPolicy,
      approvedOvertimeRecords: [
        { id: 'ot-a', employeeId: 'E-PROD', date: '2026-11-10', hours: 10, status: 'Approved' },
        { id: 'ot-dup', employeeId: 'E-PROD', date: '2026-11-10', hours: 10, status: 'Approved' }, // duplicate date must be ignored!
      ],
      attendanceRecords: novFullAtt,
      employeeContext: { id: 'u-prod', employeeId: 'E-PROD', department: 'Production', ...({ departmentId: 'dept-prod' } as any), monthlyCtc: 15000, withPf: true },
      attendance: { workingDays: 30, presentDays: 30, paidLeaveDays: 0, unpaidLeaveDays: 0, absentDays: 0, halfDays: 0, lopDays: 0, overtimeHours: 0 },
    });
    expect(payrollWithOt.overtimeAmount).toBe(555.56);
    expect(payrollWithOt.grossSalary).toBe(15555.56);
    expect(payrollWithOt.pfAmount).toBe(1170);
    expect(payrollWithOt.esicAmount).toBe(116.67); // 15555.56 * 0.75 / 100 = 116.6667 -> 116.67!
    expect(payrollWithOt.netSalary).toBe(14268.89);
    expect(payrollWithOt.earningsBreakdown.some(e => e.code === 'OT' && e.amount === 555.56)).toBe(true);
  });

  it('6. Mohith JV (VRM-022: 18,000, 29/30) & Pavithra Ravi (VRM-010: 35,000, 27/30) & Amount-in-Words Paise Reconciliation', () => {
    // Mohith JV: 18,000 CTC, 29/30 paid days (1 LOP), 0 OT, 0 late
    const mohithAtt = buildNovAttendance('VRM-022', [], ['2026-11-16']);
    const mohith = computeFullPayroll({
      employeeId: 'VRM-022', monthlySalary: 18000, basicPercentage: 40, daPercentage: 20, conveyancePercentage: 5, hraPercentage: 35,
      payrollMonth: 11, payrollYear: 2026, settings: baseSettings, configuredComponents: screenshotComponents,
      attendanceRecords: mohithAtt,
      employeeContext: { id: 'u-mohith', employeeId: 'VRM-022', department: 'SALES', monthlyCtc: 18000, withPf: true },
      attendance: { workingDays: 30, presentDays: 29, paidLeaveDays: 0, unpaidLeaveDays: 1, absentDays: 1, halfDays: 0, lopDays: 1, overtimeHours: 0 },
    });
    expect(mohith.basicSalary).toBe(6960);
    expect(mohith.hra).toBe(6090);
    expect(mohith.da).toBe(3480);
    expect(mohith.conveyance).toBe(870);
    expect(mohith.grossSalary).toBe(17400);
    expect(mohith.pfAmount).toBe(1357.2);
    expect(mohith.esicAmount).toBe(130.5);
    expect(mohith.totalDeductions).toBe(1487.7);
    expect(mohith.netSalary).toBe(15912.3);
    expect(mohith.amountInWords).toBe('INR Fifteen Thousand Nine Hundred Twelve and Thirty Paise only');

    // Pavithra Ravi: 35,000 nominal CTC, 27/30 paid days (3 LOP), 5 lates (3 free, 2 half-day penalty)
    // Verify frontend calculateEmployeePayroll derives from 35,000 CTC even if stale allowances had +300!
    const pavithraEmp: any = {
      id: 'u-pav', employeeId: 'VRM-010', firstName: 'Pavithra', lastName: 'Ravi', department: 'HR', designation: 'HR Manager',
      basicSalary: 14120, // Stale cached basic from 35,300!
      allowances: { hra: 12355, da: 7060, conveyance: 1765, BASIC: 14120, HRA: 12355, DA: 7060, CONV: 1765 },
      salaryDetails: { monthlyCtc: 35000, basicSalary: 14120, withPf: true },
      joiningDate: '2025-07-09',
    };
    const pavithraAtt = buildNovAttendance(
      'VRM-010',
      ['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06'],
      ['2026-11-10', '2026-11-11', '2026-11-12']
    );
    const pavithraFe = frontendCalcPayroll(
      pavithraEmp, pavithraAtt as any, [], [], [],
      fiveMinGracePolicy as any, undefined,
      { components: screenshotComponents as any } as any,
      'November', 2026, [shift9am]
    );
    expect(pavithraFe.basicSalary).toBe(12600);
    expect(pavithraFe.hra).toBe(11025);
    expect(pavithraFe.da).toBe(6300);
    expect(pavithraFe.conveyance).toBe(1575);
    expect(pavithraFe.grossSalary).toBe(31500);
    expect(pavithraFe.epfDeduction).toBe(2457); // (12600 + 6300 + 1575) * 12 / 100 = 2457.00
    expect(pavithraFe.esiDeduction).toBe(0); // Monthly CTC 35,000 > 21,000
    expect(pavithraFe.lateAttendanceDeduction).toBe(467); // 14000 / 30 * (2 * 0.5) = 466.67 -> 467

    // Amount-in-Words exact parity between Backend & Frontend
    expect(amountToIndianWords(28820.88)).toBe('INR Twenty Eight Thousand Eight Hundred Twenty and Eighty Eight Paise only');
    expect(frontendAmountToWords(28820.88)).toBe('INR Twenty Eight Thousand Eight Hundred Twenty and Eighty Eight Paise only');
    expect(amountToIndianWords(15912.30)).toBe('INR Fifteen Thousand Nine Hundred Twelve and Thirty Paise only');
    expect(frontendAmountToWords(15912.30)).toBe('INR Fifteen Thousand Nine Hundred Twelve and Thirty Paise only');
    expect(amountToIndianWords(15000)).toBe('INR Fifteen Thousand only');
    expect(frontendAmountToWords(15000)).toBe('INR Fifteen Thousand only');
  });

  it('7. Confidential component masks label without removing amount from totals; disabled component excluded from new drafts', () => {
    const withConfidential: SalaryComponentConfig[] = [
      ...screenshotComponents,
      { id: 'c-conf', name: 'Secret Recovery', code: 'SEC_REC', type: 'DEDUCTION', calculationMethod: 'FIXED_AMOUNT', defaultValue: 500, isStatutory: false, active: true, isConfidential: true, description: 'Internal', eligibilityType: 'ALL' },
      { id: 'c-off', name: 'Disabled Fee', code: 'OFF_FEE', type: 'DEDUCTION', calculationMethod: 'FIXED_AMOUNT', defaultValue: 999, isStatutory: false, active: false, isConfidential: false, description: 'Disabled', eligibilityType: 'ALL' },
    ];
    const res = computeFullPayroll({
      employeeId: 'EMP-CONF', monthlySalary: 15000, basicPercentage: 40, daPercentage: 20, conveyancePercentage: 5, hraPercentage: 35,
      payrollMonth: 11, payrollYear: 2026, settings: baseSettings, configuredComponents: withConfidential,
      attendance: { workingDays: 30, presentDays: 30, paidLeaveDays: 0, unpaidLeaveDays: 0, absentDays: 0, halfDays: 0, lopDays: 0, overtimeHours: 0 },
    });
    const confLine = res.deductionsBreakdown.find(d => d.code === 'SEC_REC');
    expect(confLine).toBeDefined();
    expect(confLine?.name).toBe('Other Deduction'); // Label hidden/masked
    expect(confLine?.amount).toBe(500);
    expect(res.deductionsBreakdown.find(d => d.code === 'OFF_FEE')).toBeUndefined(); // Disabled excluded
    expect(res.totalDeductions).toBe(Number((1170 + 112.5 + 500).toFixed(2)));
  });

  it('8. Overnight shift late evaluation & Frontend late evaluator respects corrected On-Time punch', () => {
    const nightShift: any = { id: 'shift-night', shiftName: 'Night 10PM', startTime: '22:00', endTime: '06:00', gracePeriodMins: 5, workingHours: 8 };
    const nightEval = evaluateMonthlyLatePolicyForPayroll({
      employee: { id: 'u-n', employeeId: 'EMP-N' },
      attendanceRecords: [
        // 22:00 shift, checked in 00:15 next calendar day -> 135m late!
        { id: 'n1', employeeId: 'EMP-N', date: '2026-11-10', shiftDate: '2026-11-10', shiftId: 'shift-night', status: 'Late', checkIn: '00:15' },
        // Corrected to 22:00 -> on time!
        { id: 'n2', employeeId: 'EMP-N', date: '2026-11-11', shiftDate: '2026-11-11', shiftId: 'shift-night', status: 'Present', checkIn: '22:00', isCorrected: true, lateDurationMinutes: 0 },
      ],
      policy: fiveMinGracePolicy,
      shifts: [nightShift],
      assignedShift: nightShift,
      fullMonthlyBasic: 6000,
      calendarDays: 30,
      payrollMonth: 11,
      payrollYear: 2026,
    });
    expect(nightEval.lateCount).toBe(1);
    expect(nightEval.qualifyingLateDates).toEqual(['2026-11-10']);

    const feLate = frontendEvaluateLate(
      { employeeId: 'EMP-1' } as any,
      [{ employeeId: 'EMP-1', date: '2026-11-05', status: 'Present', checkIn: '09:00', lateStatus: 'On Time', lateDurationMinutes: 0, isCorrected: true } as any],
      fiveMinGracePolicy as any,
      240,
      7200,
      [shift9am],
      { month: 11, year: 2026 }
    );
    expect(feLate.lateCount).toBe(0);
    expect(feLate.deductionAmount).toBe(0);
  });

  it('9. Manual attendance correction to a time STILL after grace STILL counts as late (no auto-waiver)', () => {
    const stillLateAtt = [
      { id: 'sl1', employeeId: 'EMP-SL', date: '2026-11-02', shiftDate: '2026-11-02', shiftId: 'shift-9am', status: 'Late', checkIn: '09:30', checkOut: '18:00' },
      { id: 'sl2', employeeId: 'EMP-SL', date: '2026-11-03', shiftDate: '2026-11-03', shiftId: 'shift-9am', status: 'Late', checkIn: '09:35', checkOut: '18:00' },
      { id: 'sl3', employeeId: 'EMP-SL', date: '2026-11-04', shiftDate: '2026-11-04', shiftId: 'shift-9am', status: 'Late', checkIn: '09:40', checkOut: '18:00' },
      // Manually corrected from 09:50 -> 09:20 on 09:00 + 5m grace shift: STILL 15m past grace!
      {
        id: 'sl4', employeeId: 'EMP-SL', date: '2026-11-05', shiftDate: '2026-11-05', shiftId: 'shift-9am',
        status: 'Present', checkIn: '09:20', checkOut: '18:00',
        isCorrected: true, lateStatus: 'On Time', lateDurationMinutes: 0, method: 'Manual Correction',
      },
    ];

    const beEval = evaluateMonthlyLatePolicyForPayroll({
      employee: { id: 'u-sl', employeeId: 'EMP-SL' },
      attendanceRecords: stillLateAtt,
      policy: fiveMinGracePolicy,
      shifts: [shift9am],
      assignedShift: shift9am,
      fullMonthlyBasic: 7200,
      calendarDays: 30,
      payrollMonth: 11,
      payrollYear: 2026,
    });
    expect(beEval.lateCount).toBe(4);
    expect(beEval.deductionAmount).toBe(120); // 7200/30 * 0.5 = 120

    const feEval = frontendEvaluateLate(
      { employeeId: 'EMP-SL' } as any,
      stillLateAtt as any,
      fiveMinGracePolicy as any,
      240,
      7200,
      [shift9am],
      { month: 11, year: 2026 }
    );
    expect(feEval.lateCount).toBe(4);
    expect(feEval.deductionAmount).toBe(120);
  });

  it('10. Vaishnavi V (VRM-032) Half-Day LOP is NEVER double-charged as an additional Late penalty', () => {
    const shift10am: any = { id: 'shift-10am', shiftName: "10'o Clock Shift", startTime: '10:00', endTime: '19:00', gracePeriodMins: 40, workingHours: 9 };
    const policy40m: any = { ...fiveMinGracePolicy, graceTimeMinutes: 40 };
    const vaishnaviAtt: any[] = [];
    for (let d = 1; d <= 30; d++) {
      const dateStr = `2026-11-${String(d).padStart(2, '0')}`;
      const dow = new Date(`${dateStr}T00:00:00Z`).getUTCDay();
      if (dow === 0 || dateStr === '2026-11-09') continue;
      if (dateStr === '2026-11-10' || dateStr === '2026-11-13' || dateStr === '2026-11-24') {
        vaishnaviAtt.push({ id: `v-${d}`, employeeId: 'VRM-032', date: dateStr, shiftDate: dateStr, shiftId: 'shift-10am', status: 'Late', checkIn: '11:32', checkOut: '19:30' });
      } else if (dateStr === '2026-11-30') {
        // Explicit Half Day (14:42-20:11, 5.48h): already penalized 0.5 LOP; must NOT be counted as 4th late (₹187)!
        vaishnaviAtt.push({ id: `v-${d}`, employeeId: 'VRM-032', date: dateStr, shiftDate: dateStr, shiftId: 'shift-10am', status: 'Half Day', checkIn: '14:42', checkOut: '20:11', workingHours: 5.48, lateDurationMinutes: 283 });
      } else {
        vaishnaviAtt.push({ id: `v-${d}`, employeeId: 'VRM-032', date: dateStr, shiftDate: dateStr, shiftId: 'shift-10am', status: 'Present', checkIn: '10:15', checkOut: '19:15', workingHours: 9 });
      }
    }

    const beLate = evaluateMonthlyLatePolicyForPayroll({
      employee: { id: 'u-v32', employeeId: 'VRM-032' },
      attendanceRecords: vaishnaviAtt,
      policy: policy40m,
      shifts: [shift10am],
      assignedShift: shift10am,
      fullMonthlyBasic: 11200,
      calendarDays: 30,
      payrollMonth: 11,
      payrollYear: 2026,
    });
    expect(beLate.lateCount).toBe(3); // Half Day excluded -> <= 3 free -> ₹0!
    expect(beLate.deductionAmount).toBe(0);

    const feLate = frontendEvaluateLate(
      { employeeId: 'VRM-032', workShift: "10'o Clock Shift" } as any,
      vaishnaviAtt,
      policy40m,
      11200 / 30,
      11200,
      [shift10am],
      { month: 11, year: 2026 }
    );
    expect(feLate.lateCount).toBe(3);
    expect(feLate.deductionAmount).toBe(0);
  });

  it('11. Duplicate attendance records on the same date deduplicate deterministically without double-counting', () => {
    const dupAtt = [
      // Duplicate pair on Nov 2: stale raw Late row vs manually corrected On-Time row
      { id: 'd1-old', employeeId: 'EMP-DUP', date: '2026-11-02', shiftDate: '2026-11-02', shiftId: 'shift-9am', status: 'Late', checkIn: '09:40', checkOut: '18:00', lateDurationMinutes: 40, updatedAt: '2026-11-02T04:10:00Z' },
      { id: 'd1-new', employeeId: 'EMP-DUP', date: '2026-11-02', shiftDate: '2026-11-02', shiftId: 'shift-9am', status: 'Present', checkIn: '09:00', checkOut: '18:00', isCorrected: true, correctionVersion: 1, lateDurationMinutes: 0, method: 'Manual Correction', updatedAt: '2026-11-05T10:00:00Z' },
      // Duplicate pair on Nov 3: both late — must count ONCE, not twice!
      { id: 'd2-a', employeeId: 'EMP-DUP', date: '2026-11-03', shiftDate: '2026-11-03', shiftId: 'shift-9am', status: 'Late', checkIn: '09:30', checkOut: '18:00', updatedAt: '2026-11-03T04:00:00Z' },
      { id: 'd2-b', employeeId: 'EMP-DUP', date: '2026-11-03', shiftDate: '2026-11-03', shiftId: 'shift-9am', status: 'Late', checkIn: '09:30', checkOut: '18:00', updatedAt: '2026-11-03T12:30:00Z' },
    ];
    const beEval = evaluateMonthlyLatePolicyForPayroll({
      employee: { id: 'u-dup', employeeId: 'EMP-DUP' },
      attendanceRecords: dupAtt,
      policy: fiveMinGracePolicy,
      shifts: [shift9am],
      assignedShift: shift9am,
      fullMonthlyBasic: 7200,
      calendarDays: 30,
      payrollMonth: 11,
      payrollYear: 2026,
    });
    expect(beEval.lateCount).toBe(1);

    const feEval = frontendEvaluateLate(
      { employeeId: 'EMP-DUP' } as any,
      dupAtt as any,
      fiveMinGracePolicy as any,
      240,
      7200,
      [shift9am],
      { month: 11, year: 2026 }
    );
    expect(feEval.lateCount).toBe(1);
  });

  it('12. WITHOUT_PF employee (Ramu VRM-023) never shows misleading "< 6 Months" exemption label', () => {
    const ramuEmp: any = {
      id: 'u-v23',
      employeeId: 'VRM-023',
      firstName: 'Ramu Bojh',
      lastName: 'Raj',
      department: 'Dispatch Loading',
      withPf: false,
      salaryDetails: { monthlyCtc: 18000, salaryScheme: 'WITHOUT_PF', withPf: false },
      joiningDate: '2026-06-11',
    };
    const ramuAtt = buildNovAttendance('VRM-023', [], []);
    const ramuFe = frontendCalcPayroll(
      ramuEmp, ramuAtt as any, [], [], [],
      fiveMinGracePolicy as any, undefined,
      { components: screenshotComponents as any } as any,
      'November', 2026, [shift9am]
    );
    expect(ramuFe.epfDeduction).toBe(0);
    expect(ramuFe.esiDeduction).toBe(0);
    expect(ramuFe.netSalary).toBe(18000);
    for (const d of ramuFe.deductionsBreakdown || []) {
      expect(String(d.description || '')).not.toContain('6 Months');
    }
  });
});
