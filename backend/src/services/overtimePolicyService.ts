import {
  resolvePolicyDailyOtConfig,
  calculateDailyOvertimeFromWorkedMinutes,
  DailyOtCalculationResult,
} from './shiftAttendanceEngine.js';
import { isCeoOrOwnerEmployee, isDefaultOtEligibleDepartment } from './calculationEngine.js';

export interface BackendOvertimePolicyContext {
  eligible: boolean;
  source:
    | 'CEO_EXEMPT'
    | 'POLICY_DISABLED'
    | 'POLICY_NOT_EFFECTIVE'
    | 'EMPLOYEE_BLOCKED'
    | 'STATUTORY_ENTITLEMENT'
    | 'EMPLOYEE_EXCEPTION'
    | 'DEPARTMENT_POLICY'
    | 'GLOBAL_DEPARTMENT_LIST'
    | 'DEFAULT_DEPARTMENT_POLICY'
    | 'DEPARTMENT_RESTRICTED';
  reason: string;
  paidWorkingHours: number;
  paidWorkingMinutes: number;
  rateCalculationHours: number;
  eligibilityMinutes: number;
  roundToNearest30Minutes: boolean;
  enforceDailyOtCap: boolean;
  maxDailyOtHours: number;
  overtimePolicy: Record<string, any> | null;
  deptPolicy: Record<string, any> | null;
  empPolicy: Record<string, any> | null;
}

const normalizeBool = (value: unknown, fallback: boolean): boolean => {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const low = value.trim().toLowerCase();
    if (['false', '0', 'no', 'off', 'disabled'].includes(low)) return false;
    if (['true', '1', 'yes', 'on', 'enabled'].includes(low)) return true;
  }
  return fallback;
};

const isDateInPolicyRange = (workDate?: string | null, from?: string | null, to?: string | null): boolean => {
  const cleanDate = String(workDate || '').slice(0, 10);
  if (!cleanDate) return true;
  if (from && cleanDate < String(from).slice(0, 10)) return false;
  if (to && cleanDate > String(to).slice(0, 10)) return false;
  return true;
};

/**
 * Pure, deterministic resolver for an employee's effective OT Policy on a specific date.
 * Strictly respects:
 * - CEO / Owner exemption
 * - Master policy enabled toggle & effective date range
 * - Individual employee exceptions (Block OT / Statutory Entitlement / Allow OT) & effective dates
 * - Applicable department policies & effective dates
 * - Paid Working Hours / Day, OT Eligible After threshold, and 30-min rounding switch
 */
export function resolveBackendOvertimePolicyForEmployee(params: {
  employee: {
    id?: string | null;
    employeeId?: string | null;
    employee_id?: string | null;
    department?: string | null;
    departmentName?: string | null;
    department_name?: string | null;
    department_id?: string | null;
    role?: string | null;
    designation?: string | null;
    statutoryOtEntitled?: boolean;
  };
  attendanceDate?: string | null;
  overtimePolicy?: Record<string, any> | null;
  departmentOtPolicies?: Record<string, any>[];
  employeeOtPolicies?: Record<string, any>[];
  fallbackShiftHours?: number;
}): BackendOvertimePolicyContext {
  const emp = params.employee || {};
  const attendanceDate = String(params.attendanceDate || '').slice(0, 10);
  const globalPolicy =
    params.overtimePolicy && typeof params.overtimePolicy === 'object' ? params.overtimePolicy : null;
  const deptPolicies = Array.isArray(params.departmentOtPolicies) ? params.departmentOtPolicies : [];
  const empPolicies = Array.isArray(params.employeeOtPolicies) ? params.employeeOtPolicies : [];

  const empCodeNorm = String(emp.employeeId || emp.employee_id || '').trim().toLowerCase();
  const empUuidNorm = String(emp.id || '').trim().toLowerCase();
  const deptName = String(emp.department || emp.departmentName || emp.department_name || '').trim();
  const deptNameNorm = deptName.toLowerCase();
  const deptIdNorm = String(emp.department_id || '').trim().toLowerCase();

  const matchedEmpPolicies = empPolicies
    .filter((ep) => {
      const pid = String(ep?.employeeId || ep?.employee_id || '').trim().toLowerCase();
      return Boolean(pid && ((empCodeNorm && pid === empCodeNorm) || (empUuidNorm && pid === empUuidNorm)));
    })
    .filter((ep) => isDateInPolicyRange(attendanceDate, ep?.effectiveFrom, ep?.effectiveTo))
    .sort((a, b) => String(b?.effectiveFrom || '').localeCompare(String(a?.effectiveFrom || '')));
  const empPolicy = matchedEmpPolicies[0] || null;

  const matchedDeptPolicies = deptPolicies
    .filter((dp) => {
      const dName = String(dp?.department || dp?.departmentName || '').trim().toLowerCase();
      const dId = String(dp?.departmentId || dp?.department_id || '').trim().toLowerCase();
      return Boolean((deptNameNorm && dName === deptNameNorm) || (deptIdNorm && dId === deptIdNorm));
    })
    .filter((dp) => isDateInPolicyRange(attendanceDate, dp?.effectiveFrom, dp?.effectiveTo))
    .sort((a, b) => String(b?.effectiveFrom || '').localeCompare(String(a?.effectiveFrom || '')));
  const deptPolicy = matchedDeptPolicies[0] || null;

  const dailyConfig = resolvePolicyDailyOtConfig({
    overtimePolicy: globalPolicy,
    deptPolicy,
    empPolicy,
    fallbackPaidHours: params.fallbackShiftHours || 9,
  });

  const enforceDailyOtCap = Boolean(globalPolicy?.enforceDailyOtCap);
  const maxDailyOtHours =
    Number(empPolicy?.customDailyMaxOt ?? empPolicy?.maxOtDaily ?? deptPolicy?.maxOtHoursDaily ?? globalPolicy?.maximumDailyOtHours ?? 0) || 0;

  const build = (
    eligible: boolean,
    source: BackendOvertimePolicyContext['source'],
    reason: string
  ): BackendOvertimePolicyContext => ({
    eligible,
    source,
    reason,
    paidWorkingHours: dailyConfig.paidWorkingMinutes / 60,
    paidWorkingMinutes: dailyConfig.paidWorkingMinutes,
    rateCalculationHours: dailyConfig.rateCalculationHours,
    eligibilityMinutes: dailyConfig.eligibilityMinutes,
    roundToNearest30Minutes: dailyConfig.roundToNearest30Minutes,
    enforceDailyOtCap,
    maxDailyOtHours,
    overtimePolicy: globalPolicy,
    deptPolicy,
    empPolicy,
  });

  if (isCeoOrOwnerEmployee(emp as any)) {
    return build(false, 'CEO_EXEMPT', 'CEO / Company Owner is exempt from overtime');
  }

  const empException = String(
    empPolicy?.individualException || empPolicy?.individualOtException || empPolicy?.exceptionRule || ''
  )
    .trim()
    .toLowerCase();

  if (empPolicy && empException === 'block ot') {
    return build(false, 'EMPLOYEE_BLOCKED', 'Blocked by individual employee OT exception');
  }

  const statutoryEntitled = Boolean(empPolicy?.statutoryEntitlement || emp.statutoryOtEntitled);
  if (statutoryEntitled) {
    return build(true, 'STATUTORY_ENTITLEMENT', 'Eligible under statutory OT entitlement');
  }

  if (empPolicy && (empException === 'allow ot' || empPolicy.allowIndividualException === true)) {
    return build(true, 'EMPLOYEE_EXCEPTION', 'Allowed by individual employee OT exception');
  }

  if (globalPolicy && normalizeBool(globalPolicy.enabled, true) === false) {
    return build(false, 'POLICY_DISABLED', 'Company Overtime Policy is disabled');
  }

  if (globalPolicy && !isDateInPolicyRange(attendanceDate, globalPolicy.effectiveFrom, globalPolicy.effectiveTo)) {
    return build(false, 'POLICY_NOT_EFFECTIVE', `Overtime policy is not effective on ${attendanceDate}`);
  }

  if (deptPolicy) {
    const allowed = normalizeBool(
      deptPolicy.otAllowed ?? deptPolicy.ot_allowed,
      isDefaultOtEligibleDepartment(deptName)
    );
    return build(
      allowed,
      allowed ? 'DEPARTMENT_POLICY' : 'DEPARTMENT_RESTRICTED',
      allowed ? `Eligible under ${deptName} department OT policy` : `${deptName} is not enabled for OT`
    );
  }

  if (globalPolicy) {
    const idsList: string[] = Array.isArray(globalPolicy.applicableDepartmentIds)
      ? globalPolicy.applicableDepartmentIds
      : [];
    const namesList: string[] = Array.isArray(globalPolicy.applicableDepartments)
      ? globalPolicy.applicableDepartments
      : [];
    if (idsList.length > 0 || namesList.length > 0) {
      const matched =
        (deptIdNorm && idsList.some((id) => String(id || '').trim().toLowerCase() === deptIdNorm)) ||
        (deptNameNorm && namesList.some((n) => String(n || '').trim().toLowerCase() === deptNameNorm));
      return build(
        Boolean(matched),
        matched ? 'GLOBAL_DEPARTMENT_LIST' : 'DEPARTMENT_RESTRICTED',
        matched ? `Eligible under global OT policy (${deptName})` : `${deptName} is not in applicable departments`
      );
    }
  }

  const defaultAllowed = isDefaultOtEligibleDepartment(deptName);
  return build(
    defaultAllowed,
    defaultAllowed ? 'DEFAULT_DEPARTMENT_POLICY' : 'DEPARTMENT_RESTRICTED',
    defaultAllowed ? `Eligible under default OT department (${deptName})` : `${deptName || 'Department'} is restricted from OT`
  );
}

/**
 * Loads saved OT policy settings from `public.company_settings` and resolves the
 * employee's effective OT Policy context for the given attendance date.
 */
export async function loadBackendOvertimePolicyContext(
  queryable: { query: (sql: string, params?: any[]) => Promise<{ rows: any[] }> },
  employee: Parameters<typeof resolveBackendOvertimePolicyForEmployee>[0]['employee'],
  attendanceDate?: string | null,
  fallbackShiftHours?: number
): Promise<BackendOvertimePolicyContext> {
  try {
    const res = await queryable.query(
      `SELECT setting_key, setting_val
       FROM public.company_settings
       WHERE setting_key IN ('overtime_policy_data', 'department_ot_policies_data', 'employee_ot_policies_data')`
    );
    const map = new Map<string, any>();
    for (const row of res.rows || []) {
      map.set(row.setting_key, row.setting_val);
    }
    return resolveBackendOvertimePolicyForEmployee({
      employee,
      attendanceDate,
      overtimePolicy: map.get('overtime_policy_data') || null,
      departmentOtPolicies: Array.isArray(map.get('department_ot_policies_data'))
        ? map.get('department_ot_policies_data')
        : [],
      employeeOtPolicies: Array.isArray(map.get('employee_ot_policies_data'))
        ? map.get('employee_ot_policies_data')
        : [],
      fallbackShiftHours,
    });
  } catch {
    return resolveBackendOvertimePolicyForEmployee({
      employee,
      attendanceDate,
      fallbackShiftHours,
    });
  }
}

export function evaluateDailyOtWithPolicyContext(
  workedMinutes: number,
  ctx: BackendOvertimePolicyContext
): DailyOtCalculationResult {
  return calculateDailyOvertimeFromWorkedMinutes({
    workedMinutes,
    paidWorkingMinutes: ctx.paidWorkingMinutes,
    eligibilityMinutes: ctx.eligibilityMinutes,
    roundToNearest30Minutes: ctx.roundToNearest30Minutes,
    otEligible: ctx.eligible,
    enforceDailyOtCap: ctx.enforceDailyOtCap,
    maxDailyOtHours: ctx.maxDailyOtHours,
  });
}
