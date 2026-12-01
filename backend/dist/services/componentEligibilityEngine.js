import { Decimal } from 'decimal.js';
// Configure Decimal precision for financial calculations
Decimal.set({ precision: 28, rounding: Decimal.ROUND_HALF_UP });
/**
 * Validates the eligibility configuration of a salary component.
 * Rejects invalid ranges, missing conditions, negative values, and duplicate selections.
 */
export const validateComponentEligibility = (component) => {
    const type = component.eligibilityType || 'ALL';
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
        // Check for duplicates
        const seen = new Set();
        for (const id of list) {
            const clean = String(id).trim().toLowerCase();
            if (!clean)
                continue;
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
        const base = component.eligibilityBase || 'CTC';
        const operator = component.eligibilityOperator || '>=';
        const limit = component.eligibilityLimit !== undefined && component.eligibilityLimit !== null
            ? Number(component.eligibilityLimit)
            : undefined;
        if (limit === undefined || isNaN(limit)) {
            return {
                isValid: false,
                error: `A valid numeric salary limit is required for condition based on ${base}.`,
            };
        }
        if (limit < 0) {
            return {
                isValid: false,
                error: 'Salary limit cannot be negative.',
            };
        }
        if (operator === 'BETWEEN') {
            const maxLimit = component.eligibilityLimitMax !== undefined && component.eligibilityLimitMax !== null
                ? Number(component.eligibilityLimitMax)
                : undefined;
            if (maxLimit === undefined || isNaN(maxLimit)) {
                return {
                    isValid: false,
                    error: 'An upper range limit is required when using the BETWEEN comparison operator.',
                };
            }
            if (maxLimit <= limit) {
                return {
                    isValid: false,
                    error: `Maximum limit (₹${maxLimit}) must be greater than minimum limit (₹${limit}) in BETWEEN condition.`,
                };
            }
        }
        return { isValid: true };
    }
    return { isValid: true };
};
/**
 * Determines whether statutory ESIC applies based on statutory wage ceilings,
 * coverage continuation across half-yearly contribution periods, and probation exemptions.
 *
 * ESI Act Rules:
 * - Wage limit: ₹21,000 per month (ESI Wages / Gross salary).
 * - Coverage continuation: An employee whose wages exceed ₹21,000 AFTER the start of a contribution
 *   period (April–Sept or Oct–March) continues to be covered until the end of that contribution period.
 * - Exempt schemes: Probationary / without-PF schemes are exempt.
 */
export const isEsicStatutoryEligible = (context, threshold = 21000) => {
    // 1. Probation / exempt scheme check
    if (context.withPf === false) {
        return false;
    }
    // 2. Determine applicable wage (Gross or Basic+Allowances, NOT CTC alone)
    const grossWage = context.grossSalary !== undefined
        ? context.grossSalary
        : (context.monthlyCtc || 0);
    const wageDecimal = new Decimal(grossWage);
    const ceilingDecimal = new Decimal(threshold);
    // 3. If within threshold, employee is eligible
    if (wageDecimal.lessThanOrEqualTo(ceilingDecimal)) {
        return true;
    }
    // 4. Coverage continuation rule: If employee wage was within threshold at the beginning
    // of the current contribution period, coverage continues through the end of the period.
    if (context.isContributionPeriodContinuation === true) {
        return true;
    }
    return false;
};
/**
 * Authoritative single shared eligibility engine function.
 * Evaluates whether an employee is eligible for a given salary component.
 */
export const isComponentEligible = (component, context) => {
    // Inactive components are never eligible
    if (!component.active) {
        return false;
    }
    const codeUpper = (component.code || '').toUpperCase().trim();
    const type = component.eligibilityType || 'ALL';
    // Explicit SALARY_CONDITION or SELECTED_EMPLOYEES rules configured in Payroll Settings MUST be honored
    // using the exact selected field (e.g. Monthly CTC <= 21000 uses nominal monthlyCtc, NOT LOP-reduced gross).
    // Only fall back to default statutory ESIC gross-ceiling logic when no explicit condition/selection is set.
    if (component.isStatutory &&
        (codeUpper === 'ESIC' || codeUpper === 'ESI') &&
        type === 'ALL' &&
        component.eligibilityLimit &&
        component.eligibilityLimit > 0) {
        return isEsicStatutoryEligible(context, component.eligibilityLimit);
    }
    // 1. All Employees
    if (type === 'ALL') {
        if (component.isStatutory &&
            (codeUpper === 'PF' || codeUpper === 'EPF' || codeUpper === 'ERF' || codeUpper === 'ESIC' || codeUpper === 'ESI') &&
            context.withPf === false) {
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
        if (component.isStatutory &&
            (codeUpper === 'PF' || codeUpper === 'EPF' || codeUpper === 'ERF' || codeUpper === 'ESIC' || codeUpper === 'ESI') &&
            context.withPf === false) {
            return false;
        }
        // Established statutory ESIC coverage-continuation rule (only when explicitly flagged on employee/coverage record)
        if ((codeUpper === 'ESIC' || codeUpper === 'ESI') &&
            context.isContributionPeriodContinuation === true) {
            return true;
        }
        const base = component.eligibilityBase || 'CTC';
        const operator = component.eligibilityOperator || '>=';
        const limit = new Decimal(component.eligibilityLimit ?? 0);
        // Resolve exact selected salary field:
        // CTC = nominal Monthly CTC (NEVER LOP-reduced earned gross!)
        // BASIC = nominal/configured Basic
        // GROSS = Gross salary
        let salaryNum = 0;
        if (base === 'CTC') {
            salaryNum = context.monthlyCtc !== undefined
                ? context.monthlyCtc
                : (context.grossSalary ?? context.basicSalary ?? 0);
        }
        else if (base === 'BASIC') {
            salaryNum = context.basicSalary !== undefined
                ? context.basicSalary
                : (context.monthlyCtc ? Math.round(context.monthlyCtc * 0.4) : 0);
        }
        else if (base === 'GROSS') {
            salaryNum = context.grossSalary !== undefined
                ? context.grossSalary
                : (context.monthlyCtc ?? 0);
        }
        const salary = new Decimal(salaryNum);
        switch (operator) {
            case '>':
                return salary.greaterThan(limit);
            case '>=':
                return salary.greaterThanOrEqualTo(limit);
            case '<':
                return salary.lessThan(limit);
            case '<=':
                return salary.lessThanOrEqualTo(limit);
            case '=':
                return salary.minus(limit).abs().lessThanOrEqualTo(0.01);
            case 'BETWEEN': {
                const maxLimit = new Decimal(component.eligibilityLimitMax ?? 0);
                return salary.greaterThanOrEqualTo(limit) && salary.lessThanOrEqualTo(maxLimit);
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
export const filterEligibleComponents = (components, context) => {
    return (components || []).filter(comp => isComponentEligible(comp, context));
};
//# sourceMappingURL=componentEligibilityEngine.js.map