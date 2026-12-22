import {
  SalaryComponentConfig,
  EmployeeSalaryEligibilityContext,
  ComponentEligibilityType,
  ComponentEligibilityBase,
  ComponentEligibilityOperator,
} from '../types/payroll.js';
import {
  DEFAULT_STATUTORY_SETTING_HISTORY,
  getPayrollMonthEndDateIso,
  resolveStatutorySettingsAsOf,
  toScaled,
} from './statutoryFormulaEngine.js';

const SETTING_KEY_PATTERN = /^[A-Z][A-Z0-9_]{1,63}$/;

/**
 * Resolves the effective statutory settings map from context or falls back to
 * the canonical effective-dated history as of the payroll month end date.
 */
const resolveContextStatutoryValues = (
  context: EmployeeSalaryEligibilityContext
): Record<string, number> => {
  if (context.statutorySettings && Object.keys(context.statutorySettings).length > 0) {
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(context.statutorySettings)) {
      if (v !== undefined && v !== null && Number.isFinite(Number(v))) {
        out[k.trim().toUpperCase()] = Number(v);
      }
    }
    return out;
  }
  const asOf = context.payrollMonth && context.payrollYear
    ? getPayrollMonthEndDateIso(context.payrollMonth, context.payrollYear)
    : new Date().toISOString().slice(0, 10);
  return resolveStatutorySettingsAsOf(DEFAULT_STATUTORY_SETTING_HISTORY, asOf).values;
};

/**
 * Resolves a numeric eligibility limit from either a fixed number or a statutory setting key.
 */
export const resolveEligibilityLimitValue = (params: {
  mode?: 'FIXED' | 'SETTING';
  fixedLimit?: number;
  settingKey?: string;
  context: EmployeeSalaryEligibilityContext;
}): { value: number; sourceLabel: string; settingKey?: string } => {
  if (params.mode === 'SETTING' && params.settingKey) {
    const key = String(params.settingKey).trim().toUpperCase();
    const statValues = resolveContextStatutoryValues(params.context);
    const resolved = statValues[key];
    if (resolved !== undefined && Number.isFinite(resolved)) {
      return { value: resolved, sourceLabel: `${key} (₹${resolved.toLocaleString('en-IN')})`, settingKey: key };
    }
    return { value: Number(params.fixedLimit ?? 0), sourceLabel: key, settingKey: key };
  }
  const numeric = Number(params.fixedLimit ?? 0);
  return { value: Number.isFinite(numeric) ? numeric : 0, sourceLabel: `₹${(Number.isFinite(numeric) ? numeric : 0).toLocaleString('en-IN')}` };
};

/**
 * Validates the eligibility configuration of a salary component.
 * Rejects invalid ranges, missing conditions, invalid setting keys, negative values, and duplicate selections.
 */
export const validateComponentEligibility = (
  component: Partial<SalaryComponentConfig>,
  availableStatutoryKeys?: string[]
): { isValid: boolean; error?: string } => {
  const type: ComponentEligibilityType = component.eligibilityType || 'ALL';

  if (type === 'ALL') {
    return { isValid: true };
  }

  if (type === 'SELECTED_EMPLOYEES') {
    const list = component.eligibleEmployeeIds;
    if (!Array.isArray(list) || list.length === 0) {
      return {
        isValid: false,
        error: 'At least one employee must be selected when eligibility is set to Specific Employees.',
      };
    }

    const seen = new Set<string>();
    for (const id of list) {
      const clean = String(id).trim().toLowerCase();
      if (!clean) continue;
      if (seen.has(clean)) {
        return {
          isValid: false,
          error: `Duplicate employee ID (${id}) detected in assigned employee selection.`,
        };
      }
      seen.add(clean);
    }

    return { isValid: true };
  }

  if (type === 'SALARY_CONDITION') {
    const base: ComponentEligibilityBase = component.eligibilityBase || 'CTC';
    const operator: ComponentEligibilityOperator = component.eligibilityOperator || '>=';
    const limitMode = component.eligibilityLimitMode || 'FIXED';

    let limitNum: number | undefined;
    if (limitMode === 'SETTING') {
      const key = String(component.eligibilityLimitSettingKey || '').trim().toUpperCase();
      if (!key || !SETTING_KEY_PATTERN.test(key)) {
        return {
          isValid: false,
          error: `Please select a valid statutory setting key for the ${base} eligibility limit.`,
        };
      }
      if (availableStatutoryKeys && availableStatutoryKeys.length > 0 && !availableStatutoryKeys.includes(key)) {
        return {
          isValid: false,
          error: `Unknown statutory setting "${key}" referenced in eligibility limit.`,
        };
      }
    } else {
      limitNum = component.eligibilityLimit !== undefined && component.eligibilityLimit !== null
        ? Number(component.eligibilityLimit)
        : undefined;

      if (limitNum === undefined || isNaN(limitNum)) {
        return {
          isValid: false,
          error: `A valid numeric salary limit is required for condition based on ${base}.`,
        };
      }

      if (limitNum < 0) {
        return {
          isValid: false,
          error: 'Salary limit cannot be negative.',
        };
      }
    }

    if (operator === 'BETWEEN') {
      const maxMode = component.eligibilityLimitMaxMode || 'FIXED';
      if (maxMode === 'SETTING') {
        const maxKey = String(component.eligibilityLimitMaxSettingKey || '').trim().toUpperCase();
        if (!maxKey || !SETTING_KEY_PATTERN.test(maxKey)) {
          return {
            isValid: false,
            error: 'Please select a valid statutory setting key for the upper range limit in BETWEEN condition.',
          };
        }
        if (availableStatutoryKeys && availableStatutoryKeys.length > 0 && !availableStatutoryKeys.includes(maxKey)) {
          return {
            isValid: false,
            error: `Unknown statutory setting "${maxKey}" referenced in upper eligibility limit.`,
          };
        }
      } else {
        const maxLimit = component.eligibilityLimitMax !== undefined && component.eligibilityLimitMax !== null
          ? Number(component.eligibilityLimitMax)
          : undefined;

        if (maxLimit === undefined || isNaN(maxLimit)) {
          return {
            isValid: false,
            error: 'An upper range limit is required when using the BETWEEN comparison operator.',
          };
        }

        if (limitMode === 'FIXED' && limitNum !== undefined && maxLimit <= limitNum) {
          return {
            isValid: false,
            error: `Maximum limit (₹${maxLimit}) must be greater than minimum limit (₹${limitNum}) in BETWEEN condition.`,
          };
        }
      }
    }

    return { isValid: true };
  }

  return { isValid: true };
};

/**
 * Determines whether statutory ESIC applies based on effective-dated statutory wage ceilings,
 * coverage continuation across half-yearly contribution periods (Apr-Sep, Oct-Mar), and probation exemptions.
 *
 * Uses pure integer-scaled BigInt comparison and resolves ESIC_LIMIT dynamically when no explicit
 * threshold override is supplied (preserving 100% identical behavior for existing companies).
 */
export const isEsicStatutoryEligible = (
  context: EmployeeSalaryEligibilityContext,
  threshold?: number
): boolean => {
  // 1. Probation / exempt scheme check
  if (context.withPf === false) {
    return false;
  }

  const effectiveThreshold = threshold !== undefined && Number.isFinite(Number(threshold))
    ? Number(threshold)
    : Number(resolveContextStatutoryValues(context).ESIC_LIMIT ?? 0);

  // 2. Determine applicable wage (preserves existing behavior: Gross or CTC)
  const grossWage = context.grossSalary !== undefined
    ? context.grossSalary
    : (context.monthlyCtc || 0);

  const wageScaled = toScaled(grossWage);
  const ceilingScaled = toScaled(effectiveThreshold);

  // 3. If within threshold, employee is eligible
  if (wageScaled <= ceilingScaled) {
    return true;
  }

  // 4. Coverage continuation rule: If employee was covered earlier in the current contribution
  // period (Apr-Sep or Oct-Mar), coverage continues through the end of that period.
  if (context.isContributionPeriodContinuation === true) {
    return true;
  }

  return false;
};

/**
 * Authoritative single shared eligibility engine function.
 * Evaluates whether an employee is eligible for a given salary component using exact integer-scaled BigInt math.
 */
export const isComponentEligible = (
  component: SalaryComponentConfig,
  context: EmployeeSalaryEligibilityContext
): boolean => {
  // Inactive components are never eligible
  if (!component.active) {
    return false;
  }

  const codeUpper = (component.code || '').toUpperCase().trim();
  const type: ComponentEligibilityType = component.eligibilityType || 'ALL';

  // Legacy fallback: ONLY when eligibilityType === 'ALL' and a positive statutory ESIC limit is set on component
  if (
    component.isStatutory &&
    (codeUpper === 'ESIC' || codeUpper === 'ESI') &&
    type === 'ALL' &&
    ((component.eligibilityLimitMode === 'SETTING' && component.eligibilityLimitSettingKey) ||
      (component.eligibilityLimit && component.eligibilityLimit > 0))
  ) {
    const resolvedLimit = resolveEligibilityLimitValue({
      mode: component.eligibilityLimitMode,
      fixedLimit: component.eligibilityLimit,
      settingKey: component.eligibilityLimitSettingKey,
      context,
    });
    return isEsicStatutoryEligible(context, resolvedLimit.value);
  }

  // 1. All Employees
  if (type === 'ALL') {
    if (
      component.isStatutory &&
      (codeUpper === 'PF' || codeUpper === 'EPF' || codeUpper === 'ERF' || codeUpper === 'ESIC' || codeUpper === 'ESI') &&
      context.withPf === false
    ) {
      return false;
    }
    return true;
  }

  // 2. Specific Selected Employees
  if (type === 'SELECTED_EMPLOYEES') {
    const list = component.eligibleEmployeeIds;
    if (!Array.isArray(list) || list.length === 0) {
      return false;
    }

    const targetId = (context.id || '').trim().toLowerCase();
    const targetEmpId = (context.employeeId || '').trim().toLowerCase();

    return list.some(item => {
      const clean = String(item).trim().toLowerCase();
      return (targetId && clean === targetId) || (targetEmpId && clean === targetEmpId);
    });
  }

  // 3. Based on Salary Condition
  if (type === 'SALARY_CONDITION') {
    if (
      component.isStatutory &&
      (codeUpper === 'PF' || codeUpper === 'EPF' || codeUpper === 'ERF' || codeUpper === 'ESIC' || codeUpper === 'ESI') &&
      context.withPf === false
    ) {
      return false;
    }

    // Established statutory ESIC coverage-continuation rule (Apr-Sep / Oct-Mar):
    // If covered earlier in the contribution period and crosses the limit mid-period, continue until period end.
    if (
      (codeUpper === 'ESIC' || codeUpper === 'ESI') &&
      context.isContributionPeriodContinuation === true
    ) {
      return true;
    }

    const base: ComponentEligibilityBase = component.eligibilityBase || 'CTC';
    const operator: ComponentEligibilityOperator = component.eligibilityOperator || '>=';
    const resolvedMin = resolveEligibilityLimitValue({
      mode: component.eligibilityLimitMode,
      fixedLimit: component.eligibilityLimit,
      settingKey: component.eligibilityLimitSettingKey,
      context,
    });
    const limitScaled = toScaled(resolvedMin.value);

    // Resolve exact selected salary field:
    // WAGES = FULL-MONTH statutory WAGES (NEVER LOP-reduced!)
    // CTC   = nominal Monthly CTC (NEVER LOP-reduced!)
    // BASIC = nominal/configured Basic
    // GROSS = Gross salary
    let salaryNum = 0;
    if (base === 'WAGES') {
      salaryNum = context.fullMonthWages !== undefined
        ? context.fullMonthWages
        : (context.wages !== undefined
          ? context.wages
          : (context.grossSalary ?? context.monthlyCtc ?? 0));
    } else if (base === 'CTC') {
      salaryNum = context.monthlyCtc !== undefined
        ? context.monthlyCtc
        : (context.grossSalary ?? context.basicSalary ?? 0);
    } else if (base === 'BASIC') {
      salaryNum = context.basicSalary !== undefined
        ? context.basicSalary
        : (context.monthlyCtc ? Math.round(context.monthlyCtc * 0.4) : 0);
    } else if (base === 'GROSS') {
      salaryNum = context.grossSalary !== undefined
        ? context.grossSalary
        : (context.monthlyCtc ?? 0);
    }

    const salaryScaled = toScaled(salaryNum);
    const epsilonScaled = toScaled('0.01');

    switch (operator) {
      case '>':
        return salaryScaled > limitScaled;
      case '>=':
        return salaryScaled >= limitScaled;
      case '<':
        return salaryScaled < limitScaled;
      case '<=':
        return salaryScaled <= limitScaled;
      case '=': {
        const diff = salaryScaled >= limitScaled ? salaryScaled - limitScaled : limitScaled - salaryScaled;
        return diff <= epsilonScaled;
      }
      case 'BETWEEN': {
        const resolvedMax = resolveEligibilityLimitValue({
          mode: component.eligibilityLimitMaxMode,
          fixedLimit: component.eligibilityLimitMax,
          settingKey: component.eligibilityLimitMaxSettingKey,
          context,
        });
        const maxScaled = toScaled(resolvedMax.value);
        return salaryScaled >= limitScaled && salaryScaled <= maxScaled;
      }
      default:
        return true;
    }
  }

  return true;
};

/**
 * Formats an eligibility rule into a human-readable string for audit snapshots and UI badges.
 */
export const formatEligibilityRuleSummary = (
  component: SalaryComponentConfig,
  context?: EmployeeSalaryEligibilityContext
): string => {
  const type = component.eligibilityType || 'ALL';
  if (type === 'ALL') return 'All Employees';
  if (type === 'SELECTED_EMPLOYEES') {
    const count = Array.isArray(component.eligibleEmployeeIds) ? component.eligibleEmployeeIds.length : 0;
    return `Selected Employees (${count})`;
  }
  const base = component.eligibilityBase || 'CTC';
  const op = component.eligibilityOperator || '>=';
  const minLabel = component.eligibilityLimitMode === 'SETTING' && component.eligibilityLimitSettingKey
    ? (context
      ? resolveEligibilityLimitValue({
          mode: 'SETTING',
          settingKey: component.eligibilityLimitSettingKey,
          context,
        }).sourceLabel
      : component.eligibilityLimitSettingKey)
    : `₹${Number(component.eligibilityLimit ?? 0).toLocaleString('en-IN')}`;

  if (op === 'BETWEEN') {
    const maxLabel = component.eligibilityLimitMaxMode === 'SETTING' && component.eligibilityLimitMaxSettingKey
      ? (context
        ? resolveEligibilityLimitValue({
            mode: 'SETTING',
            settingKey: component.eligibilityLimitMaxSettingKey,
            context,
          }).sourceLabel
        : component.eligibilityLimitMaxSettingKey)
      : `₹${Number(component.eligibilityLimitMax ?? 0).toLocaleString('en-IN')}`;
    return `${base} BETWEEN ${minLabel} AND ${maxLabel}`;
  }
  return `${base} ${op} ${minLabel}`;
};

/**
 * Filters a list of salary components returning only those the employee is eligible for.
 */
export const filterEligibleComponents = (
  components: SalaryComponentConfig[],
  context: EmployeeSalaryEligibilityContext
): SalaryComponentConfig[] => {
  return (components || []).filter(comp => isComponentEligible(comp, context));
};
