import {
  FullPayrollCalculationResult,
  PayrollRunModel,
  PayrollSettingsModel,
  PayrollSettingsConfig,
  SalaryComponentConfig,
  PayslipResponseData,
} from '../types/payroll.js';
import { isComponentEligible, validateComponentEligibility } from './componentEligibilityEngine.js';
import {
  computeFullPayroll,
  computeSalaryStructure,
  isCeoOrOwnerEmployee,
  getCalendarDaysInMonth,
  validateSalaryComponents,
  evaluateFormulaWithMeta,
} from './calculationEngine.js';
import {
  computeStatutoryWages,
  doesAnyActiveComponentUseWages,
  getPayrollMonthEndDateIso,
} from './statutoryFormulaEngine.js';
import { statutorySettingsRepository } from '../repositories/statutorySettingsRepository.js';
import {
  loadActiveLatePoliciesFromDb,
  resolveEffectiveLatePolicyForEmployee,
} from './latePolicyService.js';
import { shiftRepository } from '../repositories/shiftRepository.js';
import { employeeRepository } from '../repositories/employeeRepository.js';
import { settingsRepository } from '../repositories/settingsRepository.js';
import { payrollRepository } from '../repositories/payrollRepository.js';
import { advanceSalaryService } from './advanceSalaryService.js';
import { advanceSalaryRepository } from '../repositories/advanceSalaryRepository.js';
import { overtimeRepository } from '../repositories/overtimeRepository.js';
import { attendanceRepository } from '../repositories/attendanceRepository.js';
import { leaveRepository } from '../repositories/leaveRepository.js';
import { amountToIndianWords } from '../utils/amountInWords.js';
import { query, hasDatabaseColumn } from '../config/database.js';
import { Decimal } from 'decimal.js';

export interface PayrollPreviewInput {
  employee_id: string;
  payroll_month: number;
  payroll_year: number;
  attendance_bonus?: number;
  overtime_hours?: number;
  overtime_rate?: number;
  bonus?: number;
  incentive?: number;
  commission?: number;
  other_earnings?: number;
  lop_days?: number;
  paid_leave_days?: number;
  advance_recovery?: number;
  loan_recovery?: number;
  other_deductions?: number;
  joining_date?: string | null;
  exit_date?: string | null;
  weekly_off?: string | string[] | null;
  holidays?: any[];
  weekly_schedules?: any[];
  attendance_records?: any[];
  leave_requests?: any[];
  sandwich_policies?: any[];
  company_id?: string;
}

export class PayrollService {
  private async loadCalendarSettingsFromDb(companyId = 'company-a'): Promise<{
    holidays: any[];
    weeklySchedules: any[];
    sandwichPolicies: any[];
  }> {
    let holidays: any[] = [];
    let weeklySchedules: any[] = [];
    let sandwichPolicies: any[] = [];
    const cleanCompany = String(companyId || '').trim() || 'company-a';
    try {
      const res = await query<{ setting_key: string; setting_val: any }>(
        `SELECT setting_key, setting_val
           FROM public.company_settings
          WHERE setting_key IN (
            'holiday_policies_data', 'holidays_data', 'holidays', 'holiday_calendar',
            'weekly_schedules_data', 'weekly_schedules',
            'sandwich_policies_data', 'sandwich_policies'
          )
            AND company_id = $1`,
        [cleanCompany]
      );
      const flattenHolidays = (raw: any): any[] => {
        if (!Array.isArray(raw)) return [];
        const out: any[] = [];
        for (const item of raw) {
          if (!item || typeof item !== 'object') continue;
          if (Array.isArray(item.holidays)) {
            for (const h of item.holidays) {
              if (h && typeof h === 'object') out.push(h);
            }
          } else {
            out.push(item);
          }
        }
        return out;
      };
      const holidayPriority = ['holiday_policies_data', 'holidays_data', 'holidays', 'holiday_calendar'];
      for (const hk of holidayPriority) {
        const match = (res.rows || []).find(r => r.setting_key === hk);
        if (match) {
          const flat = flattenHolidays(match.setting_val);
          if (flat.length > 0) {
            holidays = flat;
            break;
          }
        }
      }
      for (const row of res.rows || []) {
        if ((row.setting_key === 'weekly_schedules_data' || row.setting_key === 'weekly_schedules') && Array.isArray(row.setting_val) && weeklySchedules.length === 0) {
          weeklySchedules = row.setting_val;
        }
        if ((row.setting_key === 'sandwich_policies_data' || row.setting_key === 'sandwich_policies') && Array.isArray(row.setting_val) && sandwichPolicies.length === 0) {
          sandwichPolicies = row.setting_val;
        }
      }
    } catch {
      // Ignore if DB not connected during unit tests
    }
    return { holidays, weeklySchedules, sandwichPolicies };
  }

  async getSettings(companyId = 'company-a'): Promise<PayrollSettingsModel> {
    return settingsRepository.getSettings(companyId);
  }

  async updateSettings(updates: Partial<PayrollSettingsModel>, companyId = 'company-a'): Promise<PayrollSettingsModel> {
    return settingsRepository.updateSettings(updates, companyId);
  }

  async getPayrollSettingsConfig(companyId?: string): Promise<PayrollSettingsConfig> {
    return settingsRepository.getPayrollSettingsConfig(companyId);
  }

  async updatePayrollSettingsConfig(
    updates: Partial<PayrollSettingsConfig>,
    companyId?: string
  ): Promise<PayrollSettingsConfig> {
    if (Array.isArray(updates.components)) {
      const todayIso = new Date().toISOString().slice(0, 10);
      const effectiveStatutory = await statutorySettingsRepository.getEffectiveAsOf(todayIso);
      const check = validateSalaryComponents(updates.components, {
        statutorySettingValues: effectiveStatutory.values,
      });
      if (!check.isValid) {
        throw new Error(check.errors.join(' '));
      }
    }
    return settingsRepository.updatePayrollSettingsConfig(updates, companyId);
  }

  async getSalaryComponents(companyId?: string): Promise<SalaryComponentConfig[]> {
    const config = await this.getPayrollSettingsConfig(companyId);
    return config.components || [];
  }

  async updateSalaryComponents(
    components: SalaryComponentConfig[],
    companyId?: string
  ): Promise<SalaryComponentConfig[]> {
    const todayIso = new Date().toISOString().slice(0, 10);
    const effectiveStatutory = await statutorySettingsRepository.getEffectiveAsOf(todayIso);
    const availableKeys = Object.keys(effectiveStatutory.values);
    const check = validateSalaryComponents(components, {
      statutorySettingValues: effectiveStatutory.values,
    });
    if (!check.isValid) {
      throw new Error(check.errors.join(' '));
    }
    for (const comp of components) {
      const validation = validateComponentEligibility(comp, availableKeys);
      if (!validation.isValid) {
        throw new Error(`Validation error for component "${comp.name}": ${validation.error}`);
      }
    }
    const updated = await this.updatePayrollSettingsConfig({ components }, companyId);
    return updated.components || [];
  }

  /**
   * Canonical Settings Preview evaluator — uses the EXACT same zero-dependency BigInt formula engine,
   * effective-dated statutory settings, WAGES calculation, and eligibility engine as payroll runs.
   */
  async previewSettingsFormula(params: {
    formula: string;
    context: Record<string, number>;
    component?: Partial<SalaryComponentConfig>;
    components?: SalaryComponentConfig[];
    month?: number;
    year?: number;
    asOf?: string;
    companyId?: string;
  }): Promise<{
    rawResult: string;
    roundedResult: number;
    isCeilResult: boolean;
    eligible: boolean;
    wages: number;
    wagesBreakdown: Record<string, any>;
    statutorySettingsUsed: {
      asOfDate: string;
      values: Record<string, number>;
      records: Record<string, any>;
    };
    missingWageTypeComponents: { code: string; name: string }[];
    settingsVersion: number;
  }> {
    const config = await this.getPayrollSettingsConfig(params.companyId);
    const componentsForWages = Array.isArray(params.components) && params.components.length > 0
      ? params.components
      : (config.components || []);
    const asOfDateIso = params.asOf
      ? String(params.asOf).slice(0, 10)
      : (params.month && params.year
        ? getPayrollMonthEndDateIso(params.month, params.year)
        : getPayrollMonthEndDateIso(new Date().getMonth() + 1, new Date().getFullYear()));
    const resolvedStatutory = await statutorySettingsRepository.getEffectiveAsOf(asOfDateIso);

    const inputCtx = params.context || {};
    const compUsesWages =
      (params.component && doesAnyActiveComponentUseWages([{
        code: params.component.code || 'PREVIEW',
        active: true,
        calculationMethod: params.component.calculationMethod || 'FORMULA',
        formula: params.formula,
        eligibilityType: params.component.eligibilityType,
        eligibilityBase: params.component.eligibilityBase,
      }])) ||
      /\bWAGES\b/i.test(String(params.formula || ''));

    const wagesBreakdown = computeStatutoryWages({
      earningAmounts: inputCtx,
      components: componentsForWages,
      wagePercent: resolvedStatutory.values.WAGE_PERCENT ?? 50,
      requireCompleteWageTypes: compUsesWages,
    });

    const evalCtx: Record<string, number | bigint> = {
      ...resolvedStatutory.values,
      ...inputCtx,
      WAGES: wagesBreakdown.wagesScaled,
    };

    const evalMeta = evaluateFormulaWithMeta(params.formula, evalCtx);
    const roundedResult = Math.max(0, evalMeta.roundedValue);

    let eligible = true;
    if (params.component) {
      const compObj: SalaryComponentConfig = {
        id: params.component.id || 'preview',
        name: params.component.name || 'Preview',
        code: params.component.code || 'PREVIEW',
        type: params.component.type || 'DEDUCTION',
        calculationMethod: params.component.calculationMethod || 'FORMULA',
        defaultValue: Number(params.component.defaultValue || 0),
        formula: params.formula,
        isStatutory: Boolean(params.component.isStatutory),
        active: params.component.active !== false,
        isConfidential: Boolean(params.component.isConfidential),
        description: params.component.description || '',
        eligibilityType: params.component.eligibilityType || 'ALL',
        eligibilityBase: params.component.eligibilityBase || 'CTC',
        eligibilityOperator: params.component.eligibilityOperator || '<=',
        eligibilityLimit: params.component.eligibilityLimit,
        eligibilityLimitMode: params.component.eligibilityLimitMode,
        eligibilityLimitSettingKey: params.component.eligibilityLimitSettingKey,
        eligibilityLimitMax: params.component.eligibilityLimitMax,
        eligibilityLimitMaxMode: params.component.eligibilityLimitMaxMode,
        eligibilityLimitMaxSettingKey: params.component.eligibilityLimitMaxSettingKey,
        eligibleEmployeeIds: params.component.eligibleEmployeeIds,
      };
      // For eligibility preview, full-month wages excludes variable OT if fixed components are given,
      // or uses fullMonthWages when provided explicitly.
      const fullMonthCtx = { ...inputCtx, OT: 0, OVERTIME: 0 };
      const fullMonthWagesRes = computeStatutoryWages({
        earningAmounts: fullMonthCtx,
        components: componentsForWages,
        wagePercent: resolvedStatutory.values.WAGE_PERCENT ?? 50,
        requireCompleteWageTypes: false,
      });
      eligible = isComponentEligible(compObj, {
        monthlyCtc: Number(inputCtx?.CTC ?? 0),
        basicSalary: Number(inputCtx?.BASIC ?? 0),
        grossSalary: Number(inputCtx?.GROSS ?? inputCtx?.CTC ?? 0),
        fullMonthWages: inputCtx?.FULL_MONTH_WAGES !== undefined
          ? Number(inputCtx.FULL_MONTH_WAGES)
          : fullMonthWagesRes.wages,
        wages: wagesBreakdown.wages,
        statutorySettings: resolvedStatutory.values,
        withPf: true,
      });
    }

    const cleanWagesBreakdown: Record<string, any> = { ...wagesBreakdown };
    delete cleanWagesBreakdown.wagesScaled;

    return {
      rawResult: evalMeta.rawFormatted,
      roundedResult: eligible ? roundedResult : 0,
      isCeilResult: evalMeta.isCeilResult,
      eligible,
      wages: wagesBreakdown.wages,
      wagesBreakdown: cleanWagesBreakdown,
      statutorySettingsUsed: {
        asOfDate: resolvedStatutory.asOfDate,
        values: resolvedStatutory.values,
        records: resolvedStatutory.records,
      },
      missingWageTypeComponents: wagesBreakdown.missingWageTypeComponents,
      settingsVersion: Number((config as any)?.version || 1),
    };
  }

  /**
   * Authoritative Payroll Preview using saved company-scoped Payroll Settings, Late Attendance Policy,
   * Shift assignments, and Department Overtime Policy.
   */
  async previewPayroll(input: PayrollPreviewInput): Promise<FullPayrollCalculationResult> {
    const requestedCompany = input.company_id ? String(input.company_id).trim() : undefined;
    const employee = await employeeRepository.getEmployeeById(input.employee_id, requestedCompany);
    if (!employee) {
      throw new Error(`Employee with ID ${input.employee_id} not found`);
    }

    const companyId = requestedCompany || (employee as any).companyId || (employee as any).company_id || 'company-a';
    const calendarDays = getCalendarDaysInMonth(input.payroll_month, input.payroll_year);
    const monthStartIso = `${input.payroll_year}-${String(input.payroll_month).padStart(2, '0')}-01`;
    const monthEndIso = `${input.payroll_year}-${String(input.payroll_month).padStart(2, '0')}-${String(calendarDays).padStart(2, '0')}`;
    const structure = await employeeRepository.getSalaryStructure(input.employee_id, monthEndIso, companyId);
    if (!structure) {
      throw new Error(`No active salary structure found for employee ${input.employee_id}`);
    }

    const [settings, payrollConfig, otPolicies, latePolicies, allShifts, calendarCtx, resolvedStatutory, esicContCheck] = await Promise.all([
      settingsRepository.getSettings(companyId),
      settingsRepository.getPayrollSettingsConfig(companyId),
      overtimeRepository.loadOvertimePolicies(companyId),
      loadActiveLatePoliciesFromDb(undefined, companyId),
      shiftRepository.getShifts(companyId, monthEndIso).catch(() => []),
      this.loadCalendarSettingsFromDb(companyId),
      statutorySettingsRepository.getEffectiveForPayrollMonth(input.payroll_month, input.payroll_year),
      payrollRepository.wasEmployeeEsicCoveredInPeriod(employee.employeeId, input.payroll_month, input.payroll_year, companyId).catch(() => ({ covered: false })),
    ]);

    const isCeo = isCeoOrOwnerEmployee(employee as any);
    const assignedShift = await shiftRepository.resolveEmployeeShift(employee as any, monthEndIso, companyId).catch(() => null);
    const effectiveLatePolicy = resolveEffectiveLatePolicyForEmployee(latePolicies, employee as any, assignedShift);

    // Load authoritative approved OT records (case-insensitive Approved/APPROVED/Accepted)
    const approvedOt = isCeo
      ? []
      : await overtimeRepository.getApprovedOvertimeForMonth(
        employee.employeeId,
        input.payroll_month,
        input.payroll_year,
        { employeeUuid: employee.id, companyId }
      );

    const empAtt = input.attendance_records ?? (isCeo ? [] : await attendanceRepository.getAll({ employeeId: employee.employeeId, companyId }).catch(() => []));
    const empLeaves = input.leave_requests ?? (isCeo ? [] : await leaveRepository.getLeaves({ employeeId: employee.employeeId, status: 'Approved', companyId }).catch(() => []));

    const profileData = (employee as any).profile_data || {};
    const joiningDate = input.joining_date !== undefined
      ? input.joining_date
      : (employee.joiningDate || profileData.joiningDate || profileData.dateOfJoining);
    let exitDate = input.exit_date !== undefined
      ? input.exit_date
      : (profileData.exitDate || profileData.relievingDate || profileData.lastWorkingDate || profileData.terminationDate);
    const isInactivePreview = String((employee as any).status || 'Active').toLowerCase() !== 'active';
    if (isInactivePreview && !exitDate && (empAtt.length > 0 || empLeaves.length > 0)) {
      const mPrefix = `${input.payroll_year}-${String(input.payroll_month).padStart(2, '0')}`;
      const workedDates = empAtt
        .filter((a: any) =>
          String(a.date || a.shiftDate || a.shift_date || '').slice(0, 10).startsWith(mPrefix) &&
          !['absent', 'holiday', 'week off'].includes(String(a.status || '').toLowerCase())
        )
        .map((a: any) => String(a.date || a.shiftDate || a.shift_date || '').slice(0, 10));
      const leaveDates = empLeaves
        .map((l: any) => String(l.endDate || l.end_date || l.startDate || l.start_date || '').slice(0, 10))
        .filter((dStr: string) => dStr.startsWith(mPrefix));
      const allActiveDates = [...workedDates, ...leaveDates].sort();
      if (allActiveDates.length > 0) {
        exitDate = allActiveDates[allActiveDates.length - 1];
      } else {
        const anyNonAbsent = empAtt
          .filter((a: any) => String(a.date || a.shiftDate || a.shift_date || '').slice(0, 10).startsWith(mPrefix) && String(a.status || '').toLowerCase() !== 'absent')
          .map((a: any) => String(a.date || a.shiftDate || a.shift_date || '').slice(0, 10))
          .sort();
        if (anyNonAbsent.length > 0) exitDate = anyNonAbsent[anyNonAbsent.length - 1];
      }
    }
    const weeklyOff = input.weekly_off !== undefined
      ? input.weekly_off
      : (employee.shiftDetails?.weeklyOff || profileData.shiftDetails?.weeklyOff || profileData.weeklyOff);

    const lopDays = isCeo ? 0 : (input.lop_days ?? 0);
    const paidLeaveDays = isCeo ? 0 : (input.paid_leave_days ?? 0);

    // Resolve nominal Monthly CTC from profile/structure cleanly
    const nominalMonthlyCtc = Number(
      (employee as any).salaryDetails?.monthlyCtc ??
      profileData?.salaryDetails?.monthlyCtc ??
      structure.monthlySalary
    ) || structure.monthlySalary;

    const explicitOtHours = isCeo ? 0 : (input.overtime_hours ?? 0);
    const explicitOtRate = isCeo ? 0 : (input.overtime_rate ?? 0);

    // Authoritative Advance Salary / Employee Loan scheduled recovery (strictly disbursed Active loans due for this period)
    let resolvedAdvanceRecovery = input.advance_recovery ?? 0;
    let resolvedLoanRecovery = input.loan_recovery ?? 0;
    if (!isCeo && input.advance_recovery === undefined && input.loan_recovery === undefined) {
      const scheduled = await advanceSalaryService
        .getScheduledPayrollRecoveryForEmployee({
          employeeId: employee.employeeId,
          employeeUuid: employee.id,
          companyId,
          month: input.payroll_month,
          year: input.payroll_year,
        })
        .catch(() => ({ advanceRecovery: 0, loanRecovery: 0, totalRecovery: 0, items: [] }));
      resolvedAdvanceRecovery = scheduled.advanceRecovery;
      resolvedLoanRecovery = scheduled.loanRecovery;
    }

    return computeFullPayroll({
      employeeId: employee.employeeId,
      monthlySalary: structure.monthlySalary,
      basicPercentage: structure.basicPercentage,
      daPercentage: structure.daPercentage,
      conveyancePercentage: structure.conveyancePercentage,
      hraPercentage: structure.hraPercentage,
      payrollMonth: input.payroll_month,
      payrollYear: input.payroll_year,
      withPf: structure.withPf !== undefined ? structure.withPf : (employee.withPf !== undefined ? employee.withPf : true),
      settings,
      settingsVersion: Number((payrollConfig as any)?.version || 1),
      latePolicy: effectiveLatePolicy,
      shifts: allShifts,
      assignedShift,
      attendanceMethod: (employee as any).attendanceMethod || (employee as any).attendance_method,
      overtimePolicy: otPolicies.overtimePolicy,
      departmentOtPolicies: otPolicies.departmentOtPolicies,
      employeeOtPolicies: otPolicies.employeeOtPolicies,
      approvedOvertimeRecords: approvedOt,
      joiningDate: joiningDate || undefined,
      exitDate: exitDate || undefined,
      weeklyOff: weeklyOff || undefined,
      weeklySchedules: input.weekly_schedules ?? calendarCtx.weeklySchedules,
      holidays: input.holidays ?? calendarCtx.holidays,
      attendanceRecords: empAtt,
      leaveRequests: empLeaves,
      sandwichPolicies: input.sandwich_policies ?? calendarCtx.sandwichPolicies,
      attendance: {
        workingDays: calendarDays,
        presentDays: Math.max(0, calendarDays - lopDays),
        paidLeaveDays,
        unpaidLeaveDays: lopDays,
        absentDays: 0,
        halfDays: 0,
        lopDays,
        overtimeHours: explicitOtHours,
      },
      earnings: {
        attendanceBonus: isCeo ? 0 : (input.attendance_bonus ?? 0),
        overtimeHours: explicitOtHours,
        overtimeRate: explicitOtRate,
        overtimeAmount: 0,
        bonus: input.bonus ?? 0,
        incentive: input.incentive ?? 0,
        commission: input.commission ?? 0,
        otherEarnings: input.other_earnings ?? 0,
      },
      deductions: {
        advanceRecovery: resolvedAdvanceRecovery,
        loanRecovery: resolvedLoanRecovery,
        otherDeductions: input.other_deductions ?? 0,
      },
      configuredComponents: payrollConfig?.components || [],
      statutorySettings: resolvedStatutory,
      employeeContext: {
        id: employee.id,
        employeeId: employee.employeeId,
        companyId,
        role: (employee as any).role,
        department: employee.department,
        ...({ departmentId: (employee as any).departmentId || (employee as any).department_id } as any),
        designation: employee.designation,
        branchId: employee.workLocation || employee.branch,
        joiningDate: joiningDate || undefined,
        monthlyCtc: nominalMonthlyCtc,
        basicSalary: structure.monthlySalary * (structure.basicPercentage / 100),
        withPf: structure.withPf !== undefined ? structure.withPf : (employee.withPf !== undefined ? employee.withPf : true),
        payrollMonth: input.payroll_month,
        payrollYear: input.payroll_year,
        isContributionPeriodContinuation: Boolean(esicContCheck?.covered),
      },
    });
  }

  async createPayrollRun(month: number, year: number, companyId = 'company-a'): Promise<PayrollRunModel> {
    return payrollRepository.createRun(month, year, companyId);
  }

  async getAllRuns(companyId = 'company-a'): Promise<PayrollRunModel[]> {
    return payrollRepository.getAllRuns(companyId);
  }

  async getRunById(id: string, companyId?: string): Promise<PayrollRunModel | null> {
    return payrollRepository.getRunById(id, companyId);
  }

  /**
   * Processes a monthly payroll batch for all active employees using Calendar Day Based Payroll.
   */
  async processPayrollRun(
    runId: string,
    processorName = 'Finance Admin',
    options?: { allowRecalculateProcessed?: boolean; forceApproved?: boolean; companyId?: string }
  ): Promise<PayrollRunModel> {
    const scopedCompany = options?.companyId ? String(options.companyId).trim() : undefined;
    const run = await payrollRepository.getRunById(runId, scopedCompany);
    if (!run) {
      throw new Error(`Payroll run ${runId} not found`);
    }
    const effectiveCompanyId = scopedCompany || run.companyId || 'company-a';

    if (run.status === 'PAID') {
      throw new Error('Cannot re-process an already PAID payroll run');
    }
    if (run.status === 'APPROVED' && !options?.forceApproved) {
      throw new Error('Approved payroll run is locked. Controlled recalculation requires explicit authorization.');
    }

    const calendarDays = getCalendarDaysInMonth(run.payrollMonth, run.payrollYear);
    const monthStartIso = `${run.payrollYear}-${String(run.payrollMonth).padStart(2, '0')}-01`;
    const monthEndIso = `${run.payrollYear}-${String(run.payrollMonth).padStart(2, '0')}-${String(calendarDays).padStart(2, '0')}`;
    const monthPrefix = `${run.payrollYear}-${String(run.payrollMonth).padStart(2, '0')}`;
    // Scope attendance query to target payroll month +/- 1 day (night-shift safe) instead of scanning all historical attendance
    const windowStartDate = new Date(Date.UTC(run.payrollYear, run.payrollMonth - 1, 0)); // last day of previous month
    const windowEndDate = new Date(Date.UTC(run.payrollYear, run.payrollMonth, 1));      // 1st day of next month
    const monthWindowStart = windowStartDate.toISOString().slice(0, 10);
    const monthWindowEnd = windowEndDate.toISOString().slice(0, 10);
    const previousTotals = {
      totalEmployees: run.totalEmployees,
      totalGross: run.totalGross,
      totalDeductions: run.totalDeductions,
      totalNet: run.totalNet,
      status: run.status,
    };

    // Pre-load all tenant datasets in ONE parallel batch (eliminates N+1 per-employee queries)
    const [
      previousRecords,
      employees,
      settings,
      calendarCtx,
      resolvedStatutory,
      existingRecordsForPeriodCheck,
      allAttendance,
      allApprovedLeaves,
      allOvertime,
      allAdvances,
      lockedEmployeeIds,
    ] = await Promise.all([
      options?.allowRecalculateProcessed
        ? payrollRepository.getRecordsForRun(runId, effectiveCompanyId).catch(() => [])
        : Promise.resolve([]),
      employeeRepository.getAllEmployees({ companyId: effectiveCompanyId }),
      settingsRepository.getSettings(effectiveCompanyId),
      this.loadCalendarSettingsFromDb(effectiveCompanyId),
      statutorySettingsRepository.getEffectiveForPayrollMonth(run.payrollMonth, run.payrollYear),
      payrollRepository.getEsicPriorPeriodRecords(run.payrollMonth, run.payrollYear, effectiveCompanyId).catch(() => []),
      attendanceRepository.getAll({ companyId: effectiveCompanyId, sinceDate: monthWindowStart, untilDate: monthWindowEnd }).catch(() => []),
      leaveRepository.getLeaves({ status: 'Approved', companyId: effectiveCompanyId }).catch(() => []),
      overtimeRepository.getAllOvertime(effectiveCompanyId).catch(() => []),
      advanceSalaryRepository.listAll(effectiveCompanyId).catch(() => []),
      payrollRepository.getLockedEmployeeIdsForPeriod(run.payrollMonth, run.payrollYear, effectiveCompanyId).catch(() => new Set<string>()),
    ]);

    const processedRecords: FullPayrollCalculationResult[] = [];

    // Index attendance and approved leaves by employee ID/UUID for O(1) lookup inside loop
    const attendanceByEmp = new Map<string, any[]>();
    for (const a of allAttendance as any[]) {
      const keys = new Set<string>([
        String(a.employeeId || '').trim().toLowerCase(),
        String(a.employee_id || '').trim().toLowerCase(),
      ]);
      for (const k of keys) {
        if (!k) continue;
        const bucket = attendanceByEmp.get(k);
        if (bucket) bucket.push(a);
        else attendanceByEmp.set(k, [a]);
      }
    }
    const leavesByEmp = new Map<string, any[]>();
    for (const l of allApprovedLeaves as any[]) {
      const keys = new Set<string>([
        String(l.employeeId || '').trim().toLowerCase(),
        String(l.employee_id || '').trim().toLowerCase(),
      ]);
      for (const k of keys) {
        if (!k) continue;
        const bucket = leavesByEmp.get(k);
        if (bucket) bucket.push(l);
        else leavesByEmp.set(k, [l]);
      }
    }

    // Cache per-company settings/OT/late policies/shifts so each employee uses their own company's saved rules
    const companyContextCache = new Map<string, {
      payrollConfig: PayrollSettingsConfig;
      otPolicies: Awaited<ReturnType<typeof overtimeRepository.loadOvertimePolicies>>;
      latePolicies: Awaited<ReturnType<typeof loadActiveLatePoliciesFromDb>>;
      shifts: any[];
    }>();

    const getCompanyCtx = async (cid: string) => {
      const key = cid || 'company-a';
      const hit = companyContextCache.get(key);
      if (hit) return hit;
      const [payrollConfig, otPolicies, latePolicies, shifts] = await Promise.all([
        settingsRepository.getPayrollSettingsConfig(key),
        overtimeRepository.loadOvertimePolicies(key),
        loadActiveLatePoliciesFromDb(undefined, key),
        shiftRepository.getShifts(key, monthEndIso).catch(() => []),
      ]);
      const val = { payrollConfig, otPolicies, latePolicies, shifts };
      companyContextCache.set(key, val);
      return val;
    };

    // Pre-load company context and bulk salary structures in ONE parallel step
    const nonCeoEmployees = employees.filter(emp => !isCeoOrOwnerEmployee(emp as any));
    const [defaultCompCtx, salaryStructuresMap] = await Promise.all([
      getCompanyCtx(effectiveCompanyId),
      employeeRepository.getSalaryStructuresForEmployees(nonCeoEmployees, monthEndIso, effectiveCompanyId),
    ]);

    for (const emp of nonCeoEmployees) {
      const empCodeLow = String(emp.employeeId || '').trim().toLowerCase();
      const empIdLow = String(emp.id || '').trim().toLowerCase();
      // Preserve existing Paid / locked salary records untouched
      if ((empCodeLow && lockedEmployeeIds.has(empCodeLow)) || (empIdLow && lockedEmployeeIds.has(empIdLow))) {
        continue;
      }

      const attSeen = new Set<any>();
      const empAtt: any[] = [];
      for (const list of [attendanceByEmp.get(empCodeLow), attendanceByEmp.get(empIdLow)]) {
        if (!list) continue;
        for (const item of list) {
          if (!attSeen.has(item)) {
            attSeen.add(item);
            empAtt.push(item);
          }
        }
      }

      const lvSeen = new Set<any>();
      const empLeaves: any[] = [];
      for (const list of [leavesByEmp.get(empCodeLow), leavesByEmp.get(empIdLow)]) {
        if (!list) continue;
        for (const item of list) {
          if (!lvSeen.has(item)) {
            lvSeen.add(item);
            empLeaves.push(item);
          }
        }
      }

      const isInactive = String((emp as any).status || 'Active').toLowerCase() !== 'active';
      const hasWorkedInMonth = empAtt.some((a: any) => {
        const dStr = String(a.date || a.shiftDate || a.shift_date || '').slice(0, 10);
        const st = String(a.status || '').toLowerCase();
        return dStr.startsWith(monthPrefix) && !['absent', 'holiday', 'week off'].includes(st);
      });
      // Include inactive employees ONLY if they actually worked part of this payroll month (F&F / partial-month entitlement)
      if (isInactive && !hasWorkedInMonth) {
        continue;
      }
      const companyId = (emp as any).companyId || (emp as any).company_id || effectiveCompanyId;
      const structure =
        salaryStructuresMap.get(emp.employeeId) ??
        (companyId !== effectiveCompanyId
          ? await employeeRepository.getSalaryStructure(emp.employeeId, monthEndIso, companyId)
          : null);
      if (!structure) continue;

      const compCtx = companyId === effectiveCompanyId ? defaultCompCtx : await getCompanyCtx(companyId);
      const assignedShift = shiftRepository.resolveEmployeeShiftFromList(emp as any, compCtx.shifts);
      const effectiveLatePolicy = resolveEffectiveLatePolicyForEmployee(compCtx.latePolicies, emp as any, assignedShift);

      const approvedOt = companyId === effectiveCompanyId
        ? overtimeRepository.filterApprovedOvertimeForMonth(
            allOvertime,
            emp.employeeId,
            run.payrollMonth,
            run.payrollYear,
            { employeeUuid: emp.id }
          )
        : await overtimeRepository.getApprovedOvertimeForMonth(
            emp.employeeId,
            run.payrollMonth,
            run.payrollYear,
            { employeeUuid: emp.id, companyId }
          );

      const profileData = (emp as any).profile_data || {};
      const joiningDate = emp.joiningDate || profileData.joiningDate || profileData.dateOfJoining;
      let exitDate = profileData.exitDate || profileData.relievingDate || profileData.lastWorkingDate || profileData.terminationDate;
      if (isInactive && !exitDate && hasWorkedInMonth) {
        const workedDates = empAtt
          .filter((a: any) => String(a.date || a.shiftDate || a.shift_date || '').slice(0, 10).startsWith(monthPrefix) && !['absent', 'holiday', 'week off'].includes(String(a.status || '').toLowerCase()))
          .map((a: any) => String(a.date || a.shiftDate || a.shift_date || '').slice(0, 10))
          .sort();
        if (workedDates.length > 0) {
          exitDate = workedDates[workedDates.length - 1];
        } else {
          const anyMonthDates = empAtt
            .filter((a: any) => String(a.date || a.shiftDate || a.shift_date || '').slice(0, 10).startsWith(monthPrefix) && String(a.status || '').toLowerCase() !== 'absent')
            .map((a: any) => String(a.date || a.shiftDate || a.shift_date || '').slice(0, 10))
            .sort();
          if (anyMonthDates.length > 0) exitDate = anyMonthDates[anyMonthDates.length - 1];
        }
      }
      const weeklyOff = emp.shiftDetails?.weeklyOff || profileData.shiftDetails?.weeklyOff || profileData.weeklyOff;
      const nominalMonthlyCtc = Number(
        (emp as any).salaryDetails?.monthlyCtc ??
        profileData?.salaryDetails?.monthlyCtc ??
        structure.monthlySalary
      ) || structure.monthlySalary;

      const esicContRunCheck = await payrollRepository.wasEmployeeEsicCoveredInPeriod(
        emp.employeeId,
        run.payrollMonth,
        run.payrollYear,
        companyId,
        existingRecordsForPeriodCheck
      ).catch(() => ({ covered: false }));

      const scheduledRecovery = await advanceSalaryService
        .getScheduledPayrollRecoveryForEmployee({
          employeeId: emp.employeeId,
          employeeUuid: emp.id,
          companyId,
          month: run.payrollMonth,
          year: run.payrollYear,
          includeAlreadyAppliedForPeriod: true,
          ...(companyId === effectiveCompanyId ? { preloadedRecords: allAdvances } : {}),
        })
        .catch(() => ({ advanceRecovery: 0, loanRecovery: 0, totalRecovery: 0, items: [] }));

      const calculated = computeFullPayroll({
        employeeId: emp.employeeId,
        monthlySalary: structure.monthlySalary,
        basicPercentage: structure.basicPercentage,
        daPercentage: structure.daPercentage,
        conveyancePercentage: structure.conveyancePercentage,
        hraPercentage: structure.hraPercentage,
        payrollMonth: run.payrollMonth,
        payrollYear: run.payrollYear,
        withPf: structure.withPf !== undefined ? structure.withPf : (emp.withPf !== undefined ? emp.withPf : true),
        settings,
        settingsVersion: Number((compCtx.payrollConfig as any)?.version || 1),
        statutorySettings: resolvedStatutory,
        latePolicy: effectiveLatePolicy,
        shifts: compCtx.shifts,
        assignedShift,
        attendanceMethod: (emp as any).attendanceMethod || (emp as any).attendance_method,
        overtimePolicy: compCtx.otPolicies.overtimePolicy,
        departmentOtPolicies: compCtx.otPolicies.departmentOtPolicies,
        employeeOtPolicies: compCtx.otPolicies.employeeOtPolicies,
        approvedOvertimeRecords: approvedOt,
        joiningDate: joiningDate || undefined,
        exitDate: exitDate || undefined,
        weeklyOff: weeklyOff || undefined,
        weeklySchedules: calendarCtx.weeklySchedules,
        holidays: calendarCtx.holidays,
        attendanceRecords: empAtt,
        leaveRequests: empLeaves,
        sandwichPolicies: calendarCtx.sandwichPolicies,
        attendance: {
          workingDays: calendarDays,
          presentDays: calendarDays,
          paidLeaveDays: 0,
          unpaidLeaveDays: 0,
          absentDays: 0,
          halfDays: 0,
          lopDays: 0,
          overtimeHours: 0,
        },
        earnings: {
          overtimeHours: 0,
          overtimeAmount: 0,
        },
        deductions: {
          advanceRecovery: scheduledRecovery.advanceRecovery,
          loanRecovery: scheduledRecovery.loanRecovery,
          otherDeductions: 0,
        },
        configuredComponents: compCtx.payrollConfig?.components || [],
        employeeContext: {
          id: emp.id,
          employeeId: emp.employeeId,
          companyId,
          role: (emp as any).role,
          department: emp.department,
          ...({ departmentId: (emp as any).departmentId || (emp as any).department_id } as any),
          designation: emp.designation,
          branchId: emp.workLocation || emp.branch,
          joiningDate: joiningDate || undefined,
          monthlyCtc: nominalMonthlyCtc,
          basicSalary: structure.monthlySalary * (structure.basicPercentage / 100),
          withPf: structure.withPf !== undefined ? structure.withPf : (emp.withPf !== undefined ? emp.withPf : true),
          payrollMonth: run.payrollMonth,
          payrollYear: run.payrollYear,
          isContributionPeriodContinuation: Boolean(esicContRunCheck?.covered),
        },
      });

      processedRecords.push(calculated);
    }

    const savedRun = await payrollRepository.saveProcessedRun(runId, processedRecords, processorName, {
      ...options,
      companyId: effectiveCompanyId,
    });

    // Atomically & idempotently persist due advance/loan recoveries into advance_salary_repayments
    // in ONE batched DB transaction + ONE legacy settings mirror (eliminates 3x listAll() per employee)
    const batchKey = `PAY-${run.payrollYear}-${String(run.payrollMonth).padStart(2, '0')}`;
    const advanceTargets = processedRecords
      .map(rec => ({
        employeeId: rec.employeeId,
        maxDeductibleAmount: Number(rec.advanceRecovery || 0) + Number(rec.loanRecovery || 0),
      }))
      .filter(t => t.maxDeductibleAmount > 0);
    if (advanceTargets.length > 0) {
      await advanceSalaryService
        .applyPayrollRecoveriesBatch({
          companyId: effectiveCompanyId,
          month: run.payrollMonth,
          year: run.payrollYear,
          payrollBatchId: batchKey,
          recordedBy: processorName || 'Payroll Engine',
          preloadedRecords: allAdvances,
          targets: advanceTargets,
        })
        .catch((err) => {
          console.warn('[PayrollService] Batch advance salary recovery sync warning:', (err as Error)?.message || err);
        });
    }

    if (options?.allowRecalculateProcessed) {
      try {
        const revRes = await query<any>(
          `UPDATE public.payroll_runs
              SET revision_number = COALESCE(revision_number, 1) + 1,
                  needs_recalculation = FALSE,
                  recalculation_reason = NULL,
                  updated_at = NOW()
            WHERE id = $1 AND company_id = $2
            RETURNING revision_number`,
          [runId, effectiveCompanyId]
        ).catch(() => ({ rows: [{ revision_number: 2 }] }));
        const revNum = Number(revRes.rows?.[0]?.revision_number || 2);
        const prevByEmp = new Map(previousRecords.map(r => [String(r.employeeId).toLowerCase(), r]));
        const empDiffs = processedRecords
          .map(r => {
            const prev = prevByEmp.get(String(r.employeeId).toLowerCase());
            const oldNet = prev ? Number(prev.netSalary || 0) : null;
            const diff = oldNet !== null ? Number((r.netSalary - oldNet).toFixed(2)) : r.netSalary;
            return { employeeId: r.employeeId, oldNet, newNet: r.netSalary, diff };
          })
          .filter(d => d.oldNet === null || Math.abs(d.diff) > 0.005);

        await query(
          `INSERT INTO public.payroll_revision_audit_logs (
             payroll_run_id, company_id, payroll_month, payroll_year, revision_number,
             performed_by, reason, previous_totals, new_totals, employee_diffs
           ) VALUES ($1, $10, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9::jsonb)`,
          [
            runId,
            run.payrollMonth,
            run.payrollYear,
            revNum,
            processorName,
            options.forceApproved ? 'Authorized Approved Payroll Revision' : 'Authorized Processed Payroll Recalculation',
            JSON.stringify(previousTotals),
            JSON.stringify({
              totalEmployees: savedRun.totalEmployees,
              totalGross: savedRun.totalGross,
              totalDeductions: savedRun.totalDeductions,
              totalNet: savedRun.totalNet,
              status: savedRun.status,
            }),
            JSON.stringify(empDiffs),
            effectiveCompanyId,
          ]
        ).catch(() => { });
      } catch {
        // Non-blocking audit log fallback if migration 043 not yet applied
      }
    }

    return savedRun;
  }

  /**
   * Propagates an authorized attendance correction into the affected payroll period cleanly
   * while respecting payroll lifecycle states:
   * - DRAFT -> recalculate & persist updated figures immediately
   * - PROCESSED/APPROVED -> preserve snapshot and flag needs_recalculation = TRUE
   * - PAID -> preserve Paid record immutably AND persist an auditable, idempotent payroll_adjustments record for Accounts!
   */
  async handleAttendanceCorrectionImpact(params: {
    employeeId: string;
    employeeUuid: string;
    companyId?: string;
    payrollMonth: number;
    payrollYear: number;
    actorEmail: string;
    reason: string;
    correctionVersion: number;
  }): Promise<{
    lifecycle: 'NONE' | 'DRAFT' | 'PROCESSED' | 'APPROVED' | 'PAID';
    recalculated: boolean;
    needsRevision: boolean;
    requiresAdjustment: boolean;
    oldNetSalary?: number;
    newNetSalary?: number;
    oldLateDeduction?: number;
    newLateDeduction?: number;
    netDifference?: number;
    payrollRunId?: string;
    adjustmentId?: string;
    adjustmentStatus?: string;
    idempotencyKey?: string;
  }> {
    const cleanCompany = params.companyId ? String(params.companyId).trim() : undefined;
    const empRecord = await employeeRepository.getEmployeeById(params.employeeId, cleanCompany).catch(() => null);
    const effectiveCompanyId = cleanCompany || (empRecord as any)?.companyId || (empRecord as any)?.company_id || 'company-a';
    const proposed = await this.previewPayroll({
      employee_id: params.employeeId,
      payroll_month: params.payrollMonth,
      payroll_year: params.payrollYear,
      company_id: effectiveCompanyId,
    }).catch(() => null);

    if (!proposed) {
      return { lifecycle: 'NONE', recalculated: false, needsRevision: false, requiresAdjustment: false };
    }

    // Check existing relational payroll_records / payroll_runs (supports BOTH INT payroll_month+payroll_year AND live DATE payroll_month schemas!)
    let existingRec: any = null;
    let existingRun: any = null;
    let hasPayrollYear = false;
    const monthDateIso = `${params.payrollYear}-${String(params.payrollMonth).padStart(2, '0')}-01`;
    try {
      hasPayrollYear = await hasDatabaseColumn('payroll_records', 'payroll_year').catch(() => false);
      if (hasPayrollYear) {
        const recRes = await query<any>(
          `SELECT * FROM public.payroll_records
            WHERE employee_id = $1::uuid AND company_id = $4 AND payroll_month = $2 AND payroll_year = $3
            LIMIT 1`,
          [params.employeeUuid, params.payrollMonth, params.payrollYear, effectiveCompanyId]
        );
        existingRec = recRes.rows?.[0] || null;
      } else {
        const recRes = await query<any>(
          `SELECT * FROM public.payroll_records
            WHERE employee_id = $1::uuid
              AND company_id = $3
              AND date_trunc('month', payroll_month::date) = date_trunc('month', $2::date)
            LIMIT 1`,
          [params.employeeUuid, monthDateIso, effectiveCompanyId]
        );
        existingRec = recRes.rows?.[0] || null;
      }
      const runRes = await query<any>(
        `SELECT * FROM public.payroll_runs
          WHERE payroll_month = $1 AND payroll_year = $2 AND company_id = $3
          LIMIT 1`,
        [params.payrollMonth, params.payrollYear, effectiveCompanyId]
      );
      existingRun = runRes.rows?.[0] || null;
    } catch {
      // No relational run yet
    }

    const rawStatus = String(existingRec?.status || existingRun?.status || '').trim().toUpperCase();
    if (!rawStatus) {
      return {
        lifecycle: 'NONE',
        recalculated: false,
        needsRevision: false,
        requiresAdjustment: false,
        newNetSalary: proposed.netSalary,
        newLateDeduction: proposed.lateAttendanceDeduction ?? 0,
      };
    }

    const oldNet = Number(existingRec?.net_salary ?? 0);
    const oldLate = Number(existingRec?.late_attendance_deduction ?? 0);
    const netDiff = Number((proposed.netSalary - oldNet).toFixed(2));

    if (rawStatus === 'PAID' || rawStatus === 'SENT TO ACCOUNTS') {
      // NEVER overwrite PAID or SENT TO ACCOUNTS payroll — persist an auditable, idempotent payroll_adjustments record for Accounts!
      const requiresAdj = Math.abs(netDiff) > 0.005;
      let adjustmentId: string | undefined;
      let adjustmentStatus: string | undefined;
      const idempotencyKey = `paid-adj:${existingRec?.id || params.employeeUuid}:${params.payrollYear}-${String(params.payrollMonth).padStart(2, '0')}:net:${proposed.netSalary.toFixed(2)}:late:${(proposed.lateAttendanceDeduction ?? 0).toFixed(2)}`;

      if (requiresAdj) {
        try {
          const empObj = empRecord || await employeeRepository.getEmployeeById(params.employeeId, effectiveCompanyId).catch(() => null);
          const empName = empObj ? `${(empObj as any).firstName || (empObj as any).first_name || ''} ${(empObj as any).lastName || (empObj as any).last_name || ''}`.trim() : params.employeeId;
          const companyId = (empObj as any)?.companyId || (empObj as any)?.company_id || effectiveCompanyId;

          const adjRes = await query<any>(
            `INSERT INTO public.payroll_adjustments (
               company_id, original_payroll_record_id, employee_id, employee_code, employee_name,
               payroll_month, payroll_year, source_event_type, source_event_id, idempotency_key,
               old_net_salary, new_net_salary, adjustment_amount, old_late_deduction, new_late_deduction,
               reason, status, created_by, calculation_diff
             )
             VALUES ($1, $2::uuid, $3::uuid, $4, $5, $6, $7, 'ATTENDANCE_CORRECTION', $8, $9,
                     $10, $11, $12, $13, $14, $15, 'PENDING_APPROVAL', $16, $17::jsonb)
             ON CONFLICT (idempotency_key) DO UPDATE SET
               updated_at = NOW()
             RETURNING id, status`,
            [
              companyId,
              existingRec?.id || null,
              params.employeeUuid,
              params.employeeId,
              empName || params.employeeId,
              params.payrollMonth,
              params.payrollYear,
              `corr-v${params.correctionVersion}`,
              idempotencyKey,
              oldNet,
              proposed.netSalary,
              netDiff,
              oldLate,
              proposed.lateAttendanceDeduction ?? 0,
              params.reason,
              params.actorEmail,
              JSON.stringify({
                oldNetSalary: oldNet,
                newNetSalary: proposed.netSalary,
                netDifference: netDiff,
                oldLateDeduction: oldLate,
                newLateDeduction: proposed.lateAttendanceDeduction ?? 0,
                proposedGross: proposed.grossSalary,
                proposedTotalDeductions: proposed.totalDeductions,
                amountInWords: proposed.amountInWords,
              }),
            ]
          );
          adjustmentId = adjRes.rows?.[0]?.id;
          adjustmentStatus = adjRes.rows?.[0]?.status;
        } catch {
          // Table not yet created on older DB before migration 043
        }
      }

      return {
        lifecycle: 'PAID',
        recalculated: false,
        needsRevision: false,
        requiresAdjustment: requiresAdj,
        oldNetSalary: oldNet,
        newNetSalary: proposed.netSalary,
        oldLateDeduction: oldLate,
        newLateDeduction: proposed.lateAttendanceDeduction ?? 0,
        netDifference: netDiff,
        payrollRunId: existingRun?.id,
        adjustmentId,
        adjustmentStatus,
        idempotencyKey,
      };
    }

    // Any unpaid payroll record (DRAFT, PROCESSED, APPROVED): auto-recalculate immediately on attendance changes
    // so Muster Roll & Manual Attendance edits propagate automatically without a manual Recalculate button.
    if (existingRec?.id) {
      if (hasPayrollYear) {
        await query(
          `UPDATE public.payroll_records
              SET basic_salary = $2, da = $3, conveyance = $4, hra = $5,
                  overtime_amount = $6, gross_salary = $7,
                  pf_base = $8, pf_rate = $9, pf_amount = $10,
                  esic_base = $11, esic_rate = $12, esic_amount = $13,
                  professional_tax = $14, lop_days = $15, lop_amount = $16,
                  late_attendance_deduction = $17, total_deductions = $18,
                  net_salary = $19, needs_recalculation = FALSE,
                  recalculation_reason = $21,
                  calculation_version = COALESCE(calculation_version, 1) + 1,
                  calculation_snapshot = $20::jsonb,
                  updated_at = NOW()
            WHERE id = $1::uuid AND UPPER(status::text) NOT IN ('PAID', 'SENT TO ACCOUNTS')`,
          [
            existingRec.id,
            proposed.basicSalary, proposed.da, proposed.conveyance, proposed.hra,
            proposed.overtimeAmount, proposed.grossSalary,
            proposed.pfBase, proposed.pfRate, proposed.pfAmount,
            proposed.esicBase, proposed.esicRate, proposed.esicAmount,
            proposed.professionalTax, proposed.lopDays, proposed.lopAmount,
            proposed.lateAttendanceDeduction ?? 0, proposed.totalDeductions,
            proposed.netSalary, JSON.stringify(proposed), params.reason,
          ]
        ).catch(() => { });
      } else {
        await query(
          `UPDATE public.payroll_records
              SET basic_salary = $2,
                  allowances = $3,
                  tax_deduction = $4,
                  leave_deduction = $5,
                  overtime_hours = $6,
                  overtime_rate = $7,
                  ot_variable_amount = $8,
                  net_salary = $9,
                  updated_at = NOW()
            WHERE id = $1::uuid AND UPPER(status::text) NOT IN ('PAID', 'SENT TO ACCOUNTS')`,
          [
            existingRec.id,
            proposed.basicSalary,
            proposed.da + proposed.conveyance + proposed.hra,
            proposed.pfAmount + proposed.esicAmount + proposed.professionalTax,
            proposed.lopAmount,
            proposed.overtimeHours,
            proposed.overtimeRate,
            proposed.overtimeAmount,
            proposed.netSalary,
          ]
        ).catch(() => { });
      }
    }

    if (existingRun?.id) {
      await query(
        `UPDATE public.payroll_runs
            SET needs_recalculation = FALSE,
                recalculation_reason = $2,
                updated_at = NOW()
          WHERE id = $1 AND UPPER(status::text) NOT IN ('PAID', 'SENT TO ACCOUNTS')`,
        [existingRun.id, params.reason]
      ).catch(() => { });
    }

    return {
      lifecycle: rawStatus === 'DRAFT' ? 'DRAFT' : rawStatus === 'APPROVED' ? 'APPROVED' : 'PROCESSED',
      recalculated: true,
      needsRevision: false,
      requiresAdjustment: false,
      oldNetSalary: oldNet,
      newNetSalary: proposed.netSalary,
      oldLateDeduction: oldLate,
      newLateDeduction: proposed.lateAttendanceDeduction ?? 0,
      netDifference: netDiff,
      payrollRunId: existingRun?.id,
    };
  }

  /**
   * Lists persistent PAID payroll adjustments (for Accounts disbursement, Finance/HR review, or own employee view).
   */
  async getPayrollAdjustments(filters: {
    companyId?: string;
    employeeId?: string;
    month?: number;
    year?: number;
    status?: string;
  }): Promise<any[]> {
    try {
      const clauses: string[] = [];
      const vals: any[] = [];
      if (filters.companyId) {
        vals.push(filters.companyId);
        clauses.push(`company_id = $${vals.length}`);
      }
      if (filters.employeeId) {
        vals.push(filters.employeeId.toLowerCase());
        clauses.push(`(LOWER(employee_code) = $${vals.length} OR LOWER(employee_id::text) = $${vals.length})`);
      }
      if (filters.month) {
        vals.push(filters.month);
        clauses.push(`payroll_month = $${vals.length}`);
      }
      if (filters.year) {
        vals.push(filters.year);
        clauses.push(`payroll_year = $${vals.length}`);
      }
      if (filters.status) {
        vals.push(filters.status.toUpperCase());
        clauses.push(`UPPER(status) = $${vals.length}`);
      }
      const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
      const res = await query<any>(
        `SELECT * FROM public.payroll_adjustments ${whereSql} ORDER BY created_at DESC`,
        vals
      );
      return (res.rows || []).map((row: any) => ({
        id: row.id,
        companyId: row.company_id,
        originalPayrollRecordId: row.original_payroll_record_id,
        employeeId: row.employee_code,
        employeeUuid: row.employee_id,
        employeeName: row.employee_name,
        payrollMonth: Number(row.payroll_month),
        payrollYear: Number(row.payroll_year),
        sourceEventType: row.source_event_type,
        sourceEventId: row.source_event_id,
        idempotencyKey: row.idempotency_key,
        oldNetSalary: Number(row.old_net_salary || 0),
        newNetSalary: Number(row.new_net_salary || 0),
        adjustmentAmount: Number(row.adjustment_amount || 0),
        oldLateDeduction: Number(row.old_late_deduction || 0),
        newLateDeduction: Number(row.new_late_deduction || 0),
        reason: row.reason,
        status: row.status,
        createdBy: row.created_by,
        approvedBy: row.approved_by,
        approvedAt: row.approved_at,
        disbursedBy: row.disbursed_by,
        disbursedAt: row.disbursed_at,
        paymentReference: row.payment_reference,
        paymentMode: row.payment_mode,
        calculationDiff: row.calculation_diff,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      }));
    } catch {
      return [];
    }
  }

  async approvePayrollAdjustment(id: string, actorName: string, companyId?: string): Promise<any> {
    const cleanCompany = companyId ? String(companyId).trim() : undefined;
    const res = await query<any>(
      cleanCompany
        ? `UPDATE public.payroll_adjustments
              SET status = 'APPROVED',
                  approved_by = $2,
                  approved_at = NOW(),
                  updated_at = NOW()
            WHERE id = $1::uuid AND company_id = $3 AND status = 'PENDING_APPROVAL'
            RETURNING *`
        : `UPDATE public.payroll_adjustments
              SET status = 'APPROVED',
                  approved_by = $2,
                  approved_at = NOW(),
                  updated_at = NOW()
            WHERE id = $1::uuid AND status = 'PENDING_APPROVAL'
            RETURNING *`,
      cleanCompany ? [id, actorName, cleanCompany] : [id, actorName]
    );
    if (!res.rows?.[0]) {
      const existing = await query<any>(
        cleanCompany
          ? `SELECT * FROM public.payroll_adjustments WHERE id = $1::uuid AND company_id = $2`
          : `SELECT * FROM public.payroll_adjustments WHERE id = $1::uuid`,
        cleanCompany ? [id, cleanCompany] : [id]
      );
      if (!existing.rows?.[0]) throw new Error(`Payroll adjustment ${id} not found`);
      if (existing.rows[0].status === 'APPROVED') return existing.rows[0];
      throw new Error(`Cannot approve payroll adjustment in status ${existing.rows[0].status}`);
    }
    return res.rows[0];
  }

  async disbursePayrollAdjustment(
    id: string,
    actorName: string,
    payment: { paymentReference?: string; paymentMode?: string },
    companyId?: string
  ): Promise<any> {
    const cleanCompany = companyId ? String(companyId).trim() : undefined;
    const existingRes = await query<any>(
      cleanCompany
        ? `SELECT * FROM public.payroll_adjustments WHERE id = $1::uuid AND company_id = $2`
        : `SELECT * FROM public.payroll_adjustments WHERE id = $1::uuid`,
      cleanCompany ? [id, cleanCompany] : [id]
    );
    const existing = existingRes.rows?.[0];
    if (!existing) {
      throw new Error(`Payroll adjustment ${id} not found`);
    }
    if (existing.status === 'DISBURSED') {
      const err: any = new Error('Payroll adjustment has already been disbursed (duplicate payout blocked).');
      err.statusCode = 409;
      err.code = 'ADJUSTMENT_ALREADY_DISBURSED';
      throw err;
    }
    if (existing.status !== 'APPROVED') {
      const err: any = new Error(`Payroll adjustment must be APPROVED before disbursement (current: ${existing.status}).`);
      err.statusCode = 400;
      err.code = 'ADJUSTMENT_NOT_APPROVED';
      throw err;
    }
    const res = await query<any>(
      cleanCompany
        ? `UPDATE public.payroll_adjustments
              SET status = 'DISBURSED',
                  disbursed_by = $2,
                  disbursed_at = NOW(),
                  payment_reference = $3,
                  payment_mode = $4,
                  updated_at = NOW()
            WHERE id = $1::uuid AND company_id = $5 AND status = 'APPROVED'
            RETURNING *`
        : `UPDATE public.payroll_adjustments
              SET status = 'DISBURSED',
                  disbursed_by = $2,
                  disbursed_at = NOW(),
                  payment_reference = $3,
                  payment_mode = $4,
                  updated_at = NOW()
            WHERE id = $1::uuid AND status = 'APPROVED'
            RETURNING *`,
      cleanCompany
        ? [id, actorName, payment.paymentReference || `ADJ-${Date.now()}`, payment.paymentMode || 'Bank Transfer', cleanCompany]
        : [id, actorName, payment.paymentReference || `ADJ-${Date.now()}`, payment.paymentMode || 'Bank Transfer']
    );
    return res.rows[0];
  }

  /**
   * Authorized Diagnostic Detail Report for HR / CEO / Finance (Section 10).
   */
  async getCalculationDiagnostics(employeeId: string, month: number, year: number, companyId = 'company-a'): Promise<any> {
    const [liveCalculation, savedRecord] = await Promise.all([
      this.previewPayroll({ employee_id: employeeId, payroll_month: month, payroll_year: year, company_id: companyId }),
      payrollRepository.getRecordForEmployee(employeeId, month, year, companyId).catch(() => null),
    ]);

    const oldNet = savedRecord?.netSalary ?? null;
    const newNet = liveCalculation.netSalary;
    const oldGross = savedRecord?.grossSalary ?? null;
    const newGross = liveCalculation.grossSalary;
    const oldLate = savedRecord?.lateAttendanceDeduction ?? null;
    const newLate = liveCalculation.lateAttendanceDeduction ?? 0;
    const hasDrift = savedRecord
      ? Math.abs((oldNet ?? 0) - newNet) > 0.01 || Math.abs((oldGross ?? 0) - newGross) > 0.01
      : false;

    return {
      employeeId: liveCalculation.employeeId,
      payrollMonth: month,
      payrollYear: year,
      savedSnapshotStatus: savedRecord?.status || 'NONE',
      needsRevision: Boolean(savedRecord?.needsRecalculation || (hasDrift && savedRecord?.status !== 'PAID')),
      requiresPaidAdjustment: Boolean(hasDrift && String(savedRecord?.status || '').toUpperCase() === 'PAID'),
      classification: !savedRecord
        ? 'PREVIEW_ONLY'
        : hasDrift
          ? 'CONFIRMED_CALCULATION_DEFECT'
          : 'VERIFIED_CORRECT',
      comparison: {
        oldGross,
        proposedGross: newGross,
        oldTotalDeductions: savedRecord?.totalDeductions ?? null,
        proposedTotalDeductions: liveCalculation.totalDeductions,
        oldLateDeduction: oldLate,
        proposedLateDeduction: newLate,
        oldOvertimeAmount: savedRecord?.overtimeAmount ?? null,
        proposedOvertimeAmount: liveCalculation.overtimeAmount,
        oldPfAmount: savedRecord?.pfAmount ?? null,
        proposedPfAmount: liveCalculation.pfAmount,
        oldEsicAmount: savedRecord?.esicAmount ?? null,
        proposedEsicAmount: liveCalculation.esicAmount,
        oldNet,
        proposedNet: newNet,
        netDifference: oldNet !== null ? Number((newNet - oldNet).toFixed(2)) : 0,
      },
      amountInWords: liveCalculation.amountInWords || amountToIndianWords(newNet),
      audit: liveCalculation.calculationAudit,
      earningsBreakdown: liveCalculation.earningsBreakdown,
      deductionsBreakdown: liveCalculation.deductionsBreakdown,
    };
  }

  /**
   * Controlled recalculation for previously processed payroll (Requirement 15).
   * Preserves PAID records and requires explicit authorization if run is APPROVED.
   */
  async recalculatePayrollRun(
    runId: string,
    processorName = 'HR / Payroll Admin',
    forceApproved = false,
    companyId?: string
  ): Promise<PayrollRunModel> {
    return this.processPayrollRun(runId, processorName, {
      allowRecalculateProcessed: true,
      forceApproved,
      companyId,
    });
  }

  async approvePayrollRun(runId: string, approverName = 'Authorized Signatory', companyId?: string): Promise<PayrollRunModel> {
    return payrollRepository.updateRunStatus(runId, 'APPROVED', approverName, companyId);
  }

  async payPayrollRun(runId: string, companyId?: string): Promise<PayrollRunModel> {
    return payrollRepository.updateRunStatus(runId, 'PAID', undefined, companyId);
  }

  async getRecords(params?: { month?: number; year?: number; employeeId?: string; companyId?: string }): Promise<FullPayrollCalculationResult[]> {
    const cleanCompany = params?.companyId || 'company-a';
    const all = await payrollRepository.getAllProcessedRecords(cleanCompany);
    return all.filter(r => {
      if (params?.employeeId && r.employeeId !== params.employeeId) return false;
      if (params?.month && r.payrollMonth !== params.month) return false;
      if (params?.year && r.payrollYear !== params.year) return false;
      return true;
    });
  }

  async getPayslip(employeeId: string, month?: number, year?: number, companyId = 'company-a'): Promise<PayslipResponseData> {
    const cleanCompany = String(companyId || '').trim() || 'company-a';
    let payslip = await payrollRepository.generatePayslip(employeeId, month, year, cleanCompany);
    if (!payslip) {
      // If no past processed run exists for this month, calculate a preview payslip on the fly!
      const preview = await this.previewPayroll({
        employee_id: employeeId,
        payroll_month: month || 8,
        payroll_year: year || 2026,
        company_id: cleanCompany,
      });

      const emp = await employeeRepository.getEmployeeById(employeeId, cleanCompany);
      const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
      const targetCompanyId = (emp as any)?.companyId || (emp as any)?.company_id || cleanCompany || 'company-a';
      const compSettings = await settingsRepository.getCompanySettings(targetCompanyId);

      payslip = {
        company: {
          company_id: compSettings.company_id || targetCompanyId,
          companyName: compSettings.companyName || 'Corporate Organization',
          legalName: compSettings.legalCompanyName || compSettings.legalEntity || compSettings.companyName || 'Corporate Organization',
          logoUrl: compSettings.logoUrl || '',
          address: compSettings.address || '',
          registeredAddress: compSettings.registeredAddress || compSettings.address || '',
          branchAddress: compSettings.branchAddress || '',
          email: compSettings.officialEmail || compSettings.contactEmail || '',
          phone: compSettings.officialPhone || compSettings.contactPhone || '',
          website: compSettings.website || '',
          pan: compSettings.panNumber || '',
          gst: compSettings.gstNumber || compSettings.taxIdGst || '',
          cin: compSettings.cinNumber || '',
          registrationNumber: compSettings.registrationNumber || '',
          ownerName: compSettings.ownerName || '',
          authorizedSignatoryName: compSettings.authorizedSignatoryName || '',
          authorizedSignatoryDesignation: compSettings.authorizedSignatoryDesignation || 'Authorized Signatory',
          signatureImageUrl: compSettings.signatureImageUrl || '',
          stampImageUrl: compSettings.stampImageUrl || '',
        },
        employee: {
          id: emp?.id || employeeId,
          employeeId: emp?.employeeId || employeeId,
          firstName: emp?.firstName || 'Staff',
          lastName: emp?.lastName || 'Member',
          email: emp?.email || 'staff@businz.com',
          department: emp?.department || 'Operations',
          designation: emp?.designation || 'Engineer',
          joiningDate: emp?.joiningDate,
          monthlyCtc: preview.monthlySalary,
          panNumber: emp?.panNumber || emp?.salaryDetails?.panNumber,
          uanNumber: emp?.uanNumber || emp?.salaryDetails?.uanNumber,
          bankName: emp?.bankName,
          accountNumber: emp?.accountNumber,
          ifscCode: emp?.ifscCode,
        },
        payroll: {
          month: preview.payrollMonth,
          year: preview.payrollYear,
          monthName: months[preview.payrollMonth - 1] || 'August',
          calendarDays: preview.calendarDays ?? preview.calendarDaysInMonth,
          eligibleDays: preview.eligibleDays,
          workingDays: preview.workingDays,
          presentDays: preview.presentDays,
          paidWeekOffDays: preview.paidWeekOffDays ?? 0,
          paidHolidayDays: preview.paidHolidayDays ?? 0,
          paidLeaveDays: preview.paidLeaveDays ?? 0,
          lopDays: preview.lopDays,
          paidDays: preview.paidDays ?? preview.totalPaidDays,
          totalPaidDays: preview.totalPaidDays ?? preview.paidDays,
          status: 'Processed',
        },
        earnings: {
          basicSalary: preview.basicSalary,
          da: preview.da,
          conveyance: preview.conveyance,
          hra: preview.hra,
          attendanceBonus: preview.attendanceBonus,
          overtimeAmount: preview.overtimeAmount,
          bonus: preview.bonus,
          incentive: preview.incentive,
          commission: preview.commission,
          otherEarnings: preview.otherEarnings,
          grossSalary: preview.grossSalary,
        },
        deductions: {
          pf: preview.pfAmount,
          pfRate: preview.pfRate,
          esic: preview.esicAmount,
          esicRate: preview.esicRate,
          professionalTax: preview.professionalTax,
          lopAmount: preview.lopAmount,
          lateAttendanceDeduction: preview.lateAttendanceDeduction ?? 0,
          advanceRecovery: preview.advanceRecovery,
          loanRecovery: preview.loanRecovery,
          otherDeductions: preview.otherDeductions,
          totalDeductions: preview.totalDeductions,
        },
        earningsBreakdown: preview.earningsBreakdown,
        deductionsBreakdown: preview.deductionsBreakdown,
        netSalary: preview.netSalary,
        amountInWords: preview.amountInWords || amountToIndianWords(preview.netSalary),
        overtimeHours: preview.overtimeHours,
        overtimeRate: preview.overtimeRate,
        settingsVersion: preview.settingsVersion,
      };
    }
    return payslip;
  }
}

export const payrollService = new PayrollService();
