import {
  SalaryComponentConfig,
  EmployeeSalaryEligibilityContext,
  ComponentEligibilityType,
  ComponentEligibilityBase,
  ComponentEligibilityOperator,
} from '../types/settings';
import {
  DEFAULT_STATUTORY_SETTING_HISTORY,
  getPayrollMonthEndDateIso,
  resolveStatutorySettingsAsOf,
  toScaled,
} from './statutoryFormulaEngine';

const SETTING_KEY_PATTERN = /^[A-Z][A-Z0-9_]{1,63}$/;

const resolveContextStatutoryValues = (
  context?: EmployeeSalaryEligibilityContext
): Record<string, number> => {
  if (context?.statutorySettings && Object.keys(context.statutorySettings).length > 0) {
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(context.statutorySettings)) {
      if (v !== undefined && v !== null && Number.isFinite(Number(v))) {
        out[k.trim().toUpperCase()] = Number(v);
      }
    }
    return out;
  }
  const asOf = context?.payrollMonth && context?.payrollYear
    ? getPayrollMonthEndDateIso(context.payrollMonth, context.payrollYear)
    : new Date().toISOString().slice(0, 10);
  return resolveStatutorySettingsAsOf(DEFAULT_STATUTORY_SETTING_HISTORY, asOf).values;
};

export const resolveEligibilityLimitValue = (params: {
  mode?: 'FIXED' | 'SETTING';
  fixedLimit?: number;
  settingKey?: string;
  context?: EmployeeSalaryEligibilityContext;
  statutoryValues?: Record<string, number>;
}): { value: number; sourceLabel: string; settingKey?: string } => {
  if (params.mode === 'SETTING' && params.settingKey) {
    const key = String(params.settingKey).trim().toUpperCase();
    const statValues = params.statutoryValues || resolveContextStatutoryValues(params.context);
    const resolved = statValues[key];
    if (resolved !== undefined && Number.isFinite(resolved)) {
      return { value: resolved, sourceLabel: `${key} (₹${resolved.toLocaleString('en-IN')})`, settingKey: key };
    }
    return { value: Number(params.fixedLimit ?? 0), sourceLabel: key, settingKey: key };
  }
  const numeric = Number(params.fixedLimit ?? 0);
  const safe = Number.isFinite(numeric) ? numeric : 0;
  return { value: safe, sourceLabel: `₹${safe.toLocaleString('en-IN')}` };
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
        error: 'Please select at least one employee for the Specific Employees eligibility rule.',
      };
    }

    const seen = new Set<string>();
    for (const id of list) {
      const clean = String(id).trim().toLowerCase();
      if (!clean) continue;
      if (seen.has(clean)) {
        return {
          isValid: false,
          error: `Duplicate employee ID (${id}) detected in selection list.`,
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
          error: `Please select a valid statutory setting for the ${base} eligibility limit.`,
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
          error: `Please specify a valid numeric salary limit based on ${base}.`,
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
            error: 'Please select a valid statutory setting for the upper range limit in BETWEEN condition.',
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
            error: `Maximum limit (₹${maxLimit.toLocaleString('en-IN')}) must be greater than minimum limit (₹${limitNum.toLocaleString('en-IN')}) in BETWEEN condition.`,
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
 * coverage continuation across half-yearly contribution periods, and probation exemptions.
 */
export const isEsicStatutoryEligible = (
  context: EmployeeSalaryEligibilityContext,
  threshold?: number
): boolean => {
  if (context.withPf === false) {
    return false;
  }

  const effectiveThreshold = threshold !== undefined && Number.isFinite(Number(threshold))
    ? Number(threshold)
    : Number(resolveContextStatutoryValues(context).ESIC_LIMIT ?? 0);

  const grossWage = context.grossSalary !== undefined
    ? context.grossSalary
    : (context.monthlyCtc || 0);

  if (toScaled(grossWage) <= toScaled(effectiveThreshold)) {
    return true;
  }

  if (context.isContributionPeriodContinuation === true) {
    return true;
  }

  return false;
};

/**
 * Authoritative single shared eligibility engine function (uses integer-scaled BigInt comparison).
 */
export const isComponentEligible = (
  component: SalaryComponentConfig,
  context: EmployeeSalaryEligibilityContext
): boolean => {
  if (!component.active) {
    return false;
  }

  const codeUpper = (component.code || '').toUpperCase().trim();
  const type: ComponentEligibilityType = component.eligibilityType || 'ALL';

  if (
    component.isStatutory &&
    (codeUpper === 'ESIC' || codeUpper === 'ESI') &&
    type === 'ALL' &&
    ((component.eligibilityLimitMode === 'SETTING' && component.eligibilityLimitSettingKey) ||
      (component.eligibilityLimit && component.eligibilityLimit > 0))
  ) {
    const resolved = resolveEligibilityLimitValue({
      mode: component.eligibilityLimitMode,
      fixedLimit: component.eligibilityLimit,
      settingKey: component.eligibilityLimitSettingKey,
      context,
    });
    return isEsicStatutoryEligible(context, resolved.value);
  }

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

  if (type === 'SALARY_CONDITION') {
    if (
      component.isStatutory &&
      (codeUpper === 'PF' || codeUpper === 'EPF' || codeUpper === 'ERF' || codeUpper === 'ESIC' || codeUpper === 'ESI') &&
      context.withPf === false
    ) {
      return false;
    }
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

    // WAGES strictly uses full-month statutory WAGES (NEVER LOP-reduced!)
    let salary = 0;
    if (base === 'WAGES') {
      salary = context.fullMonthWages !== undefined
        ? context.fullMonthWages
        : (context.wages !== undefined
          ? context.wages
          : (context.grossSalary ?? context.monthlyCtc ?? 0));
    } else if (base === 'CTC') {
      salary = context.monthlyCtc !== undefined
        ? context.monthlyCtc
        : (context.grossSalary ?? context.basicSalary ?? 0);
    } else if (base === 'BASIC') {
      salary = context.basicSalary !== undefined
        ? context.basicSalary
        : (context.monthlyCtc ? Math.round(context.monthlyCtc * 0.4) : 0);
    } else if (base === 'GROSS') {
      salary = context.grossSalary !== undefined
        ? context.grossSalary
        : (context.monthlyCtc ?? 0);
    }

    const salaryScaled = toScaled(salary);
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
 * Filters a list of salary components returning only those the employee is eligible for.
 */
export const filterEligibleComponents = (
  components: SalaryComponentConfig[],
  context: EmployeeSalaryEligibilityContext
): SalaryComponentConfig[] => {
  return (components || []).filter(comp => isComponentEligible(comp, context));
};

/**
 * Formats a user-readable summary description for a component's eligibility rule.
 */
export const getEligibilityBadgeLabel = (
  component: SalaryComponentConfig,
  statutoryValues?: Record<string, number>
): string => {
  const type: ComponentEligibilityType = component.eligibilityType || 'ALL';

  if (type === 'ALL') {
    return 'All Employees';
  }

  if (type === 'SELECTED_EMPLOYEES') {
    const count = (component.eligibleEmployeeIds || []).length;
    return count === 1 ? '1 Selected Employee' : `${count} Selected Employees`;
  }

  if (type === 'SALARY_CONDITION') {
    const base = component.eligibilityBase || 'CTC';
    const op = component.eligibilityOperator || '>=';
    const minLabel = resolveEligibilityLimitValue({
      mode: component.eligibilityLimitMode,
      fixedLimit: component.eligibilityLimit,
      settingKey: component.eligibilityLimitSettingKey,
      statutoryValues,
    }).sourceLabel;

    if (op === 'BETWEEN') {
      const maxLabel = resolveEligibilityLimitValue({
        mode: component.eligibilityLimitMaxMode,
        fixedLimit: component.eligibilityLimitMax,
        settingKey: component.eligibilityLimitMaxSettingKey,
        statutoryValues,
      }).sourceLabel;
      return `${base} ${minLabel} - ${maxLabel}`;
    }

    return `${base} ${op} ${minLabel}`;
  }

  return 'All Employees';
};
