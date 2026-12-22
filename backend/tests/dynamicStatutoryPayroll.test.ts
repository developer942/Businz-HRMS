import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import {
  computeFullPayroll,
  validateFormula,
  validateSalaryComponents,
  PayrollConfigurationError,
} from '../src/services/calculationEngine.js';
import {
  DEFAULT_STATUTORY_SETTING_HISTORY,
  ceilScaledAfter6Decimals,
  computeStatutoryWages,
  doesAnyActiveComponentUseWages,
  evaluateStatutoryFormula,
  findEarningsMissingStatutoryWageType,
  getEsicContributionPeriod,
  getPayrollMonthEndDateIso,
  resolveStatutorySettingsAsOf,
  toScaled,
  fromScaled,
  type StatutorySettingRecord,
} from '../src/services/statutoryFormulaEngine.js';
import { isComponentEligible, isEsicStatutoryEligible } from '../src/services/componentEligibilityEngine.js';
import type { PayrollSettingsModel, SalaryComponentConfig } from '../src/types/payroll.js';

const BASE_SETTINGS: PayrollSettingsModel = {
  id: 'ps-test',
  orgKey: 'test',
  pfEnabled: true,
  pfRate: 12,
  pfWageCeiling: 15000,
  pfWageComponents: {
    basic: true,
    da: true,
    conveyance: true,
    hra: false,
    attendance_bonus: false,
    overtime: false,
    other_earnings: false,
  },
  esicEnabled: true,
  esicRate: 0.75,
  esicSalaryThreshold: 21000,
  esicWageComponents: {
    basic: true,
    da: true,
    conveyance: true,
    hra: true,
    attendance_bonus: true,
    overtime: true,
    other_earnings: true,
  },
  professionalTaxEnabled: false,
  professionalTaxAmount: 0,
  lopEnabled: true,
  attendanceBonusEnabled: false,
  overtimeEnabled: true,
  standardWorkingDays: 30,
  payrollCycleDay: 1,
};

const makeDynamicComponents = (structure: 'A' | 'B'): SalaryComponentConfig[] => {
  const earnings: SalaryComponentConfig[] =
    structure === 'A'
      ? [
          {
            id: 'e-basic', name: 'Basic Salary', code: 'BASIC', type: 'EARNING',
            calculationMethod: 'PERCENTAGE', defaultValue: 40, percentageBase: 'CTC',
            isStatutory: false, active: true, isConfidential: false, description: '',
            statutoryWageType: 'INCLUDED',
          },
          {
            id: 'e-hra', name: 'House Rent Allowance', code: 'HRA', type: 'EARNING',
            calculationMethod: 'PERCENTAGE', defaultValue: 35, percentageBase: 'CTC',
            isStatutory: false, active: true, isConfidential: false, description: '',
            statutoryWageType: 'EXCLUDED',
          },
          {
            id: 'e-da', name: 'Dearness Allowance', code: 'DA', type: 'EARNING',
            calculationMethod: 'PERCENTAGE', defaultValue: 20, percentageBase: 'CTC',
            isStatutory: false, active: true, isConfidential: false, description: '',
            statutoryWageType: 'INCLUDED',
          },
          {
            id: 'e-conv', name: 'Conveyance Allowance', code: 'CONV', type: 'EARNING',
            calculationMethod: 'PERCENTAGE', defaultValue: 5, percentageBase: 'CTC',
            isStatutory: false, active: true, isConfidential: false, description: '',
            statutoryWageType: 'EXCLUDED',
          },
        ]
      : [
          {
            id: 'e-basic', name: 'Basic Salary', code: 'BASIC', type: 'EARNING',
            calculationMethod: 'PERCENTAGE', defaultValue: 30, percentageBase: 'CTC',
            isStatutory: false, active: true, isConfidential: false, description: '',
            statutoryWageType: 'INCLUDED',
          },
          {
            id: 'e-da', name: 'Dearness Allowance', code: 'DA', type: 'EARNING',
            calculationMethod: 'PERCENTAGE', defaultValue: 10, percentageBase: 'CTC',
            isStatutory: false, active: true, isConfidential: false, description: '',
            statutoryWageType: 'INCLUDED',
          },
          {
            id: 'e-hra', name: 'House Rent Allowance', code: 'HRA', type: 'EARNING',
            calculationMethod: 'PERCENTAGE', defaultValue: 60, percentageBase: 'CTC',
            isStatutory: false, active: true, isConfidential: false, description: '',
            statutoryWageType: 'EXCLUDED',
          },
        ];

  const deductions: SalaryComponentConfig[] = [
    {
      id: 'd-epf',
      name: 'Employee Provident Fund (EPF)',
      code: 'EPF',
      type: 'DEDUCTION',
      calculationMethod: 'FORMULA',
      defaultValue: 0,
      formula: 'MIN(WAGES,EPF_LIMIT)*EPF_RATE/100',
      isStatutory: true,
      active: true,
      isConfidential: false,
      description: 'Dynamic EPF formula',
      eligibilityType: 'ALL',
    },
    {
      id: 'd-esic',
      name: 'ESIC Employee Contribution',
      code: 'ESIC',
      type: 'DEDUCTION',
      calculationMethod: 'FORMULA',
      defaultValue: 0,
      formula: 'CEIL(WAGES*ESIC_RATE/100)',
      isStatutory: true,
      active: true,
      isConfidential: false,
      description: 'Dynamic ESIC formula',
      eligibilityType: 'SALARY_CONDITION',
      eligibilityBase: 'WAGES',
      eligibilityOperator: '<=',
      eligibilityLimitMode: 'SETTING',
      eligibilityLimitSettingKey: 'ESIC_LIMIT',
    },
  ];

  return [...earnings, ...deductions];
};

const runDynamicPayroll = (params: {
  structure: 'A' | 'B';
  ctc: number;
  ot?: number;
  month?: number;
  year?: number;
  lopDays?: number;
  history?: StatutorySettingRecord[];
  extraComponents?: SalaryComponentConfig[];
  isContinuation?: boolean;
}) => {
  const month = params.month ?? 11;
  const year = params.year ?? 2026;
  const components = [...makeDynamicComponents(params.structure), ...(params.extraComponents || [])];
  const pct = params.structure === 'A'
    ? { basic: 40, hra: 35, da: 20, conv: 5 }
    : { basic: 30, hra: 60, da: 10, conv: 0 };

  return computeFullPayroll({
    employeeId: 'TEST-001',
    monthlySalary: params.ctc,
    basicPercentage: pct.basic,
    daPercentage: pct.da,
    conveyancePercentage: pct.conv,
    hraPercentage: pct.hra,
    payrollMonth: month,
    payrollYear: year,
    withPf: true,
    settings: BASE_SETTINGS,
    configuredComponents: components,
    statutorySettingsHistory: params.history ?? DEFAULT_STATUTORY_SETTING_HISTORY,
    attendance: {
      workingDays: 30,
      presentDays: 30 - (params.lopDays || 0),
      paidLeaveDays: 0,
      unpaidLeaveDays: params.lopDays || 0,
      absentDays: 0,
      halfDays: 0,
      lopDays: params.lopDays || 0,
      overtimeHours: 0,
    },
    earnings: {
      overtimeAmount: params.ot ?? 0,
    },
    employeeContext: {
      id: 'emp-uuid-1',
      employeeId: 'TEST-001',
      monthlyCtc: params.ctc,
      withPf: true,
      payrollMonth: month,
      payrollYear: year,
      isContributionPeriodContinuation: params.isContinuation,
    },
  });
};

describe('Dynamic Statutory EPF/ESIC Engine — Section 9 Acceptance Tests', () => {
  it('Structure A: CTC 15000, OT 0 -> WAGES 9000, EPF 1080, ESIC 68', () => {
    const res = runDynamicPayroll({ structure: 'A', ctc: 15000, ot: 0 });
    expect(res.wages).toBe(9000);
    expect(res.pfAmount).toBe(1080);
    expect(res.esicCovered).toBe(true);
    expect(res.esicAmount).toBe(68);
  });

  it('Structure A: CTC 15000, OT 5000 -> WAGES 10000, EPF 1200, ESIC 75', () => {
    const res = runDynamicPayroll({ structure: 'A', ctc: 15000, ot: 5000 });
    expect(res.wages).toBe(10000);
    expect(res.pfAmount).toBe(1200);
    expect(res.esicCovered).toBe(true);
    expect(res.esicAmount).toBe(75);
  });

  it('Structure A: CTC 35000, OT 0 -> WAGES 21000, EPF 2520, ESIC 158', () => {
    const res = runDynamicPayroll({ structure: 'A', ctc: 35000, ot: 0 });
    expect(res.wages).toBe(21000);
    expect(res.pfAmount).toBe(2520);
    expect(res.esicCovered).toBe(true);
    expect(res.esicAmount).toBe(158);
  });

  it('Structure A: CTC 36000, OT 0 -> WAGES 21600, EPF 2592, ESIC not applicable', () => {
    const res = runDynamicPayroll({ structure: 'A', ctc: 36000, ot: 0 });
    expect(res.wages).toBe(21600);
    expect(res.pfAmount).toBe(2592);
    expect(res.esicCovered).toBe(false);
    expect(res.esicAmount).toBe(0);
  });

  it('Structure A: CTC 50000, OT 0 -> WAGES 30000, EPF 3000, ESIC not applicable', () => {
    const res = runDynamicPayroll({ structure: 'A', ctc: 50000, ot: 0 });
    expect(res.wages).toBe(30000);
    expect(res.pfAmount).toBe(3000);
    expect(res.esicCovered).toBe(false);
    expect(res.esicAmount).toBe(0);
  });

  it('Structure B (BASIC 30, DA 10, HRA 60): CTC 40000, OT 0 -> WAGES 20000, EPF 2400, ESIC 150', () => {
    const res = runDynamicPayroll({ structure: 'B', ctc: 40000, ot: 0 });
    expect(res.wages).toBe(20000);
    expect(res.pfAmount).toBe(2400);
    expect(res.esicCovered).toBe(true);
    expect(res.esicAmount).toBe(150);
  });

  it('Future EPF_LIMIT=30000 from 2027-04-01: March 2027 -> EPF 3000, April 2027 -> EPF 3600', () => {
    const futureHistory: StatutorySettingRecord[] = [
      ...DEFAULT_STATUTORY_SETTING_HISTORY,
      {
        id: 'test-epf-limit-2027',
        sequenceNo: 99,
        settingKey: 'EPF_LIMIT',
        label: 'EPF Statutory Wage Ceiling',
        value: 30000,
        unit: 'INR',
        effectiveFrom: '2027-04-01',
        notes: 'Test future hike',
        changedByName: 'Test Admin',
        createdAt: '2026-12-22T12:00:00.000Z',
      },
    ];

    const march2027 = runDynamicPayroll({
      structure: 'A',
      ctc: 50000,
      ot: 0,
      month: 3,
      year: 2027,
      history: futureHistory,
    });
    const april2027 = runDynamicPayroll({
      structure: 'A',
      ctc: 50000,
      ot: 0,
      month: 4,
      year: 2027,
      history: futureHistory,
    });

    expect(march2027.statutorySnapshot?.asOfDate).toBe('2027-03-31');
    expect(march2027.statutorySnapshot?.settingsUsed.EPF_LIMIT.value).toBe(25000);
    expect(march2027.pfAmount).toBe(3000);

    expect(april2027.statutorySnapshot?.asOfDate).toBe('2027-04-30');
    expect(april2027.statutorySnapshot?.settingsUsed.EPF_LIMIT.value).toBe(30000);
    expect(april2027.pfAmount).toBe(3600);
  });

  it('Old formula (BASIC+DA)*12/100 at CTC 15000 still gives 1080', () => {
    const legacyComponents: SalaryComponentConfig[] = [
      ...makeDynamicComponents('A').filter((c) => c.type === 'EARNING'),
      {
        id: 'd-epf-old',
        name: 'EPF',
        code: 'EPF',
        type: 'DEDUCTION',
        calculationMethod: 'FORMULA',
        defaultValue: 0,
        formula: '(BASIC+DA)*12/100',
        isStatutory: true,
        active: true,
        isConfidential: false,
        description: 'Legacy formula',
        eligibilityType: 'ALL',
      },
    ];
    const res = computeFullPayroll({
      employeeId: 'VRM-LEGACY',
      monthlySalary: 15000,
      basicPercentage: 40,
      daPercentage: 20,
      conveyancePercentage: 5,
      hraPercentage: 35,
      payrollMonth: 11,
      payrollYear: 2026,
      withPf: true,
      settings: BASE_SETTINGS,
      configuredComponents: legacyComponents,
      attendance: {
        workingDays: 30,
        presentDays: 30,
        paidLeaveDays: 0,
        unpaidLeaveDays: 0,
        absentDays: 0,
        halfDays: 0,
        lopDays: 0,
        overtimeHours: 0,
      },
      employeeContext: { employeeId: 'VRM-LEGACY', monthlyCtc: 15000, withPf: true },
    });
    expect(res.pfAmount).toBe(1080);
  });
});

describe('Effective-Dated Resolution & Wrong-Entry Correction (Addition 3)', () => {
  it('resolves EPF_LIMIT = 15000 up to 2026-09-16 and 25000 from 2026-09-17', () => {
    const before = resolveStatutorySettingsAsOf(DEFAULT_STATUTORY_SETTING_HISTORY, '2026-09-16');
    const onDate = resolveStatutorySettingsAsOf(DEFAULT_STATUTORY_SETTING_HISTORY, '2026-09-17');
    expect(before.values.EPF_LIMIT).toBe(15000);
    expect(onDate.values.EPF_LIMIT).toBe(25000);

    // Payroll month end resolution: Aug 2026 (2026-08-31) -> 15000, Sep 2026 (2026-09-30) -> 25000
    const aug2026 = runDynamicPayroll({ structure: 'A', ctc: 50000, month: 8, year: 2026 });
    const sep2026 = runDynamicPayroll({ structure: 'A', ctc: 50000, month: 9, year: 2026 });
    expect(aug2026.pfAmount).toBe(1800);
    expect(sep2026.pfAmount).toBe(3000);
  });

  it('allows correcting a wrong entry with the same (settingKey, effectiveFrom) — latest created row wins while old stays in history', () => {
    const withTypoAndCorrection: StatutorySettingRecord[] = [
      ...DEFAULT_STATUTORY_SETTING_HISTORY,
      {
        id: 'wrong-entry',
        sequenceNo: 10,
        settingKey: 'EPF_LIMIT',
        label: 'EPF Statutory Wage Ceiling',
        value: 35000,
        unit: 'INR',
        effectiveFrom: '2027-04-01',
        notes: 'Accidental typo',
        changedByName: 'Admin A',
        createdAt: '2026-12-22T10:00:00.000Z',
      },
      {
        id: 'corrected-entry',
        sequenceNo: 11,
        settingKey: 'EPF_LIMIT',
        label: 'EPF Statutory Wage Ceiling',
        value: 30000,
        unit: 'INR',
        effectiveFrom: '2027-04-01',
        notes: 'Correction for typo on 2027-04-01',
        changedByName: 'Admin A',
        createdAt: '2026-12-22T10:05:00.000Z',
      },
    ];

    const resolved = resolveStatutorySettingsAsOf(withTypoAndCorrection, '2027-04-30');
    expect(resolved.values.EPF_LIMIT).toBe(30000);
    expect(resolved.records.EPF_LIMIT.id).toBe('corrected-entry');
    // Both rows remain in history
    expect(withTypoAndCorrection.filter((r) => r.settingKey === 'EPF_LIMIT' && r.effectiveFrom === '2027-04-01')).toHaveLength(2);
  });
});

describe('BigInt Formula Parser, 6-Decimal Pre-CEIL Rounding & Validation', () => {
  it('rounds to 6 decimals before CEIL so repeating decimal artifacts never bump exact integers', () => {
    // 100 / 3 * 3 = 99.999999999999 -> rounds to 100.000000 at 6 decimals -> CEIL = 100
    const repeat = evaluateStatutoryFormula('CEIL((100/3)*3)', {});
    expect(repeat.isCeilResult).toBe(true);
    expect(repeat.roundedValue).toBe(100);

    // 75.0000004 rounds to 75.000000 -> CEIL = 75
    expect(fromScaled(ceilScaledAfter6Decimals(toScaled('75.0000004')), 0)).toBe(75);
    // 75.000001 rounds to 75.000001 -> CEIL = 76
    expect(fromScaled(ceilScaledAfter6Decimals(toScaled('75.000001')), 0)).toBe(76);
    // 67.5 -> CEIL = 68; 157.5 -> CEIL = 158
    expect(evaluateStatutoryFormula('CEIL(67.5)', {}).roundedValue).toBe(68);
    expect(evaluateStatutoryFormula('CEIL(157.5)', {}).roundedValue).toBe(158);
  });

  it('supports nested MIN, MAX, CEIL with multiple arguments and arithmetic', () => {
    const res = evaluateStatutoryFormula('CEIL(MIN(MAX(WAGES, 10000), EPF_LIMIT) * ESIC_RATE / 100)', {
      WAGES: 9000,
      EPF_LIMIT: 25000,
      ESIC_RATE: 0.75,
    });
    expect(res.isCeilResult).toBe(true);
    expect(res.roundedValue).toBe(75);

    const multi = evaluateStatutoryFormula('MIN(500, 100, 250) + MAX(10, 40, 25)', {});
    expect(multi.roundedValue).toBe(140);
  });

  it('rejects invalid formulas, unknown functions, bad arg counts, division by zero, and injection attempts', () => {
    const badFormulas = [
      '',
      'ROUND(WAGES)',
      'CEIL(10, 20)',
      'MIN(10)',
      'MAX()',
      'MIN(10,)',
      '(BASIC+DA',
      'BASIC+DA)',
      'BASIC / 0',
      'UNKNOWN_VAR * 12 / 100',
      'process.exit(1)',
      '(() => 1)()',
    ];
    for (const f of badFormulas) {
      const check = validateFormula(f);
      expect(check.isValid, `Expected formula "${f}" to be rejected`).toBe(false);
    }
  });
});

describe('Addition 2: Custom Components Missing Statutory Wage Type', () => {
  const customSpecialAllowance: SalaryComponentConfig = {
    id: 'e-special',
    name: 'Special Allowance',
    code: 'SPECIAL_ALLOW',
    type: 'EARNING',
    calculationMethod: 'FIXED_AMOUNT',
    defaultValue: 2000,
    isStatutory: false,
    active: true,
    isConfidential: false,
    description: 'Custom earning with no wage type yet',
    statutoryWageType: null,
  };

  it('does NOT stop payroll when formulas do not use WAGES', () => {
    const legacyComponents: SalaryComponentConfig[] = [
      ...makeDynamicComponents('A').filter((c) => c.type === 'EARNING'),
      customSpecialAllowance,
      {
        id: 'd-epf-legacy',
        name: 'EPF',
        code: 'EPF',
        type: 'DEDUCTION',
        calculationMethod: 'FORMULA',
        defaultValue: 0,
        formula: '(BASIC+DA)*12/100',
        isStatutory: true,
        active: true,
        isConfidential: false,
        description: '',
        eligibilityType: 'ALL',
      },
    ];
    expect(findEarningsMissingStatutoryWageType(legacyComponents)).toEqual([
      { code: 'SPECIAL_ALLOW', name: 'Special Allowance' },
    ]);
    expect(doesAnyActiveComponentUseWages(legacyComponents)).toBe(false);

    const res = computeFullPayroll({
      employeeId: 'EMP-CUST-1',
      monthlySalary: 15000,
      basicPercentage: 40,
      daPercentage: 20,
      conveyancePercentage: 5,
      hraPercentage: 35,
      payrollMonth: 11,
      payrollYear: 2026,
      withPf: true,
      settings: BASE_SETTINGS,
      configuredComponents: legacyComponents,
      attendance: {
        workingDays: 30, presentDays: 30, paidLeaveDays: 0, unpaidLeaveDays: 0,
        absentDays: 0, halfDays: 0, lopDays: 0, overtimeHours: 0,
      },
      employeeContext: { employeeId: 'EMP-CUST-1', monthlyCtc: 15000, withPf: true },
    });
    expect(res.pfAmount).toBe(1080);
    expect(res.grossSalary).toBe(17000);
  });

  it('BLOCKS payroll with clear error when a formula or eligibility uses WAGES and a custom earning lacks wage type', () => {
    expect(() =>
      runDynamicPayroll({
        structure: 'A',
        ctc: 15000,
        extraComponents: [customSpecialAllowance],
      })
    ).toThrow(PayrollConfigurationError);

    try {
      runDynamicPayroll({
        structure: 'A',
        ctc: 15000,
        extraComponents: [customSpecialAllowance],
      });
    } catch (err: any) {
      expect(err.code).toBe('MISSING_STATUTORY_WAGE_TYPE');
      expect(err.message).toContain('Special Allowance');
      expect(err.message).toContain('SPECIAL_ALLOW');
    }
  });

  it('succeeds once the custom earning component is given a statutoryWageType', () => {
    const taggedIncluded: SalaryComponentConfig = { ...customSpecialAllowance, statutoryWageType: 'INCLUDED' };
    const res = runDynamicPayroll({
      structure: 'A',
      ctc: 15000,
      extraComponents: [taggedIncluded],
    });
    // Included = 6000 + 3000 + 2000 = 11000, Excluded = 5250 + 750 = 6000, Total = 17000, 50% = 8500 -> WAGES = 11000
    expect(res.wages).toBe(11000);
    expect(res.pfAmount).toBe(1320);
  });
});

describe('Section 5: Full-Month WAGES Eligibility under LOP & ESIC Contribution Period Continuation', () => {
  it('checks ESIC limit on full-month WAGES, NOT wages reduced by unpaid leave (LOP)', () => {
    // Structure A, CTC 36000 -> fullMonthWages = 21600 (> 21000).
    // With 15 days LOP, earned WAGES drops to 10800 (<= 21000), yet ESIC MUST stay NOT applicable!
    const res = runDynamicPayroll({
      structure: 'A',
      ctc: 36000,
      lopDays: 15,
      month: 11,
      year: 2026,
    });
    expect(res.fullMonthWages).toBe(21600);
    expect(res.wages).toBe(10800);
    expect(res.esicCovered).toBe(false);
    expect(res.esicAmount).toBe(0);
  });

  it('continues ESIC through the end of Apr-Sep / Oct-Mar contribution period if employee crosses limit mid-period', () => {
    // Verify period helper boundaries
    expect(getEsicContributionPeriod(4, 2026).priorMonths).toEqual([]);
    expect(getEsicContributionPeriod(7, 2026).priorMonths).toEqual([
      { month: 4, year: 2026 },
      { month: 5, year: 2026 },
      { month: 6, year: 2026 },
    ]);
    expect(getEsicContributionPeriod(10, 2026).priorMonths).toEqual([]);
    expect(getEsicContributionPeriod(2, 2027).priorMonths).toEqual([
      { month: 10, year: 2026 },
      { month: 11, year: 2026 },
      { month: 12, year: 2026 },
      { month: 1, year: 2027 },
    ]);

    // Employee crosses ESIC limit in July (CTC 40000 -> WAGES 24000 > 21000), covered earlier in April:
    const julyContinuation = runDynamicPayroll({
      structure: 'A',
      ctc: 40000,
      month: 7,
      year: 2026,
      isContinuation: true,
    });
    expect(julyContinuation.esicCovered).toBe(true);
    expect(julyContinuation.esicAmount).toBe(180); // CEIL(24000 * 0.75 / 100) = 180
    expect(julyContinuation.statutorySnapshot?.esicContinuationApplied).toBe(true);

    // Next contribution period starts in October -> continuation is false -> ESIC stops
    const octNewPeriod = runDynamicPayroll({
      structure: 'A',
      ctc: 40000,
      month: 10,
      year: 2026,
      isContinuation: false,
    });
    expect(octNewPeriod.esicCovered).toBe(false);
    expect(octNewPeriod.esicAmount).toBe(0);
  });

  it('resolves isEsicStatutoryEligible dynamically from statutorySettings without hardcoded threshold', () => {
    expect(isEsicStatutoryEligible({ grossSalary: 22000, withPf: true, statutorySettings: { ESIC_LIMIT: 25000 } })).toBe(true);
    expect(isEsicStatutoryEligible({ grossSalary: 22000, withPf: true, statutorySettings: { ESIC_LIMIT: 21000 } })).toBe(false);
    // Default resolves from seed ESIC_LIMIT = 21000 (identical to legacy)
    expect(isEsicStatutoryEligible({ grossSalary: 21000, withPf: true })).toBe(true);
    expect(isEsicStatutoryEligible({ grossSalary: 21001, withPf: true })).toBe(false);
  });
});

describe('Addition 4: Single Canonical Zero-Dependency Engine Parity (Backend === Frontend)', () => {
  it('keeps backend and frontend statutoryFormulaEngine.ts byte-for-byte identical', () => {
    const backendFile = fs.readFileSync(
      path.resolve(process.cwd(), 'src/services/statutoryFormulaEngine.ts'),
      'utf8'
    );
    const frontendFile = fs.readFileSync(
      path.resolve(process.cwd(), '../frontend/src/services/statutoryFormulaEngine.ts'),
      'utf8'
    );
    expect(frontendFile).toBe(backendFile);
  });

  it('validates components using statutory setting keys in eligibility and formulas', () => {
    const check = validateSalaryComponents(makeDynamicComponents('A'));
    expect(check.isValid).toBe(true);
    expect(check.errors).toEqual([]);
  });

  it('computes payroll month-end dates accurately including leap years', () => {
    expect(getPayrollMonthEndDateIso(2, 2026)).toBe('2026-02-28');
    expect(getPayrollMonthEndDateIso(2, 2028)).toBe('2028-02-29');
    expect(getPayrollMonthEndDateIso(9, 2026)).toBe('2026-09-30');
    expect(getPayrollMonthEndDateIso(12, 2026)).toBe('2026-12-31');
  });

  it('attaches full immutable statutorySnapshot on calculated payroll results', () => {
    const res = runDynamicPayroll({ structure: 'A', ctc: 35000, ot: 0, month: 11, year: 2026 });
    expect(res.statutorySnapshot).toBeDefined();
    expect(res.statutorySnapshot?.asOfDate).toBe('2026-11-30');
    expect(res.statutorySnapshot?.settingsUsed.EPF_LIMIT.value).toBe(25000);
    expect(res.statutorySnapshot?.settingsUsed.ESIC_LIMIT.value).toBe(21000);
    expect(res.statutorySnapshot?.wagesBreakdown.wages).toBe(21000);
    expect(res.statutorySnapshot?.formulasUsed.EPF.formula).toBe('MIN(WAGES,EPF_LIMIT)*EPF_RATE/100');
    expect(res.statutorySnapshot?.formulasUsed.ESIC.formula).toBe('CEIL(WAGES*ESIC_RATE/100)');
    expect(res.statutorySnapshot?.formulasUsed.ESIC.isCeilResult).toBe(true);
  });

  it('evaluates WAGES eligibility dynamically when statutory setting key changes', () => {
    const esicComp = makeDynamicComponents('A').find((c) => c.code === 'ESIC')!;
    expect(isComponentEligible(esicComp, { fullMonthWages: 22000, withPf: true, statutorySettings: { ESIC_LIMIT: 21000 } })).toBe(false);
    expect(isComponentEligible(esicComp, { fullMonthWages: 22000, withPf: true, statutorySettings: { ESIC_LIMIT: 25000 } })).toBe(true);
  });

  it('handles computeStatutoryWages cleanly for custom codes with NOT_COUNTED', () => {
    const res = computeStatutoryWages({
      earningAmounts: { BASIC: 10000, HRA: 8000, REIMB: 5000 },
      components: [
        { code: 'BASIC', type: 'EARNING', active: true, statutoryWageType: 'INCLUDED' },
        { code: 'HRA', type: 'EARNING', active: true, statutoryWageType: 'EXCLUDED' },
        { code: 'REIMB', type: 'EARNING', active: true, statutoryWageType: 'NOT_COUNTED' },
      ],
      wagePercent: 50,
      requireCompleteWageTypes: true,
    });
    // Included = 10000, Excluded = 8000, REIMB ignored -> Total = 18000, 50% = 9000 -> WAGES = MAX(10000, 9000) = 10000
    expect(res.wages).toBe(10000);
    expect(res.notCountedComponents).toHaveLength(1);
  });
});
