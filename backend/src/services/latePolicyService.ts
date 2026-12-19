import { PoolClient } from 'pg';
import { Decimal } from 'decimal.js';
import { query } from '../config/database.js';
import { ShiftRecord } from '../types/hrms.js';
import { parseTimeOrIsoInTimezone } from './shiftAttendanceEngine.js';

export interface ConfiguredLatePolicy {
  id: string;
  policyName: string;
  applicableDepartments: 'ALL' | string[];
  applicableDesignations: 'ALL' | string[];
  applicableShifts: 'ALL' | string[];
  applicableEmployees: 'ALL' | string[];
  graceTimeMinutes: number;
  allowedLateCount: number;
  warningSystemEnabled: boolean;
  halfDayRuleEnabled: boolean;
  halfDayThresholdCount: number;
  lopRuleEnabled: boolean;
  lopThresholdCount: number;
  deductionVisibility?: 'EXPLICIT' | 'GENERIC';
  genericCategoryLabel?: string;
  startTime?: string;
  version?: number;
  status: 'Active' | 'Inactive' | 'Archived';
}

export interface MonthlyLateDateAudit {
  attendanceId?: string;
  date: string;
  status: string;
  originalCheckIn?: string | null;
  effectiveCheckIn?: string | null;
  effectiveCheckOut?: string | null;
  shiftName?: string;
  shiftStartTime: string;
  graceMinutes: number;
  lateMinutes: number;
  qualifiesAsLate: boolean;
  lateRank: number | null;
  penaltyApplied: 'NONE' | 'FREE' | 'HALF_DAY' | 'LOP';
  isCorrected: boolean;
  correctionVersion: number;
  correctedBy?: string | null;
  correctionReason?: string | null;
  reason: string;
}

export interface MonthlyLatePayrollResult {
  policyId: string;
  policyName: string;
  policyVersion: number;
  graceTimeMinutes: number;
  allowedLateCount: number;
  halfDayThresholdCount: number;
  lopThresholdCount: number;
  lateCount: number;
  exceededLateCount: number;
  halfDaysLateCount: number;
  lopDaysLateCount: number;
  dailySalaryBasis: number;
  deductionAmount: number;
  ruleApplied: string;
  isConfidential: boolean;
  genericCategoryLabel: string;
  qualifyingLateDates: string[];
  dateAudits: MonthlyLateDateAudit[];
}

export interface EmployeePolicyContext {
  id?: string;
  employeeId: string;
  department?: string;
  designation?: string;
  workShift?: string;
}

export interface LateEvaluationOutcome {
  isLate: boolean;
  isWithinGrace: boolean;
  gracePeriodMins: number;
  lateDurationMinutes: number;
  status: 'Present' | 'Late';
  lateStatus: string;
  monthlyLateCount: number;
  allowedLateCount: number;
  penaltyType: 'NONE' | 'WARNING' | 'HALF_DAY' | 'LOP';
  deductionDays: number;
  warningMessage: string | null;
  policyId: string;
  policyName: string;
  notes: string;
}

export const DEFAULT_CORPORATE_LATE_POLICY: ConfiguredLatePolicy = {
  id: 'AP-DEFAULT-001',
  policyName: 'Standard Corporate Attendance Policy',
  applicableDepartments: 'ALL',
  applicableDesignations: 'ALL',
  applicableShifts: 'ALL',
  applicableEmployees: 'ALL',
  graceTimeMinutes: 40,
  allowedLateCount: 3,
  warningSystemEnabled: true,
  halfDayRuleEnabled: true,
  halfDayThresholdCount: 4,
  lopRuleEnabled: true,
  lopThresholdCount: 6,
  status: 'Active',
};

function normalizeScopeField(val: unknown): 'ALL' | string[] {
  if (!val || val === 'ALL') return 'ALL';
  if (Array.isArray(val)) {
    const cleaned = val
      .map((item) => String(item || '').trim())
      .filter(Boolean);
    if (cleaned.length === 0) return 'ALL';
    if (cleaned.some((item) => item.toUpperCase() === 'ALL')) return 'ALL';
    return cleaned;
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed || trimmed.toUpperCase() === 'ALL') return 'ALL';
    return [trimmed];
  }
  return 'ALL';
}

export function normalizeLatePolicyRecord(raw: any): ConfiguredLatePolicy {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_CORPORATE_LATE_POLICY };
  }

  const graceRaw = Number(raw.graceTimeMinutes ?? raw.gracePeriodMinutes ?? raw.grace_time_minutes);
  const allowedRaw = Number(raw.allowedLateCount ?? raw.allowed_late_count);
  const halfDayThresholdRaw = Number(raw.halfDayThresholdCount ?? raw.half_day_threshold_count);
  const lopThresholdRaw = Number(raw.lopThresholdCount ?? raw.lop_threshold_count);

  const halfDayEnabled =
    raw.halfDayRuleEnabled !== undefined
      ? Boolean(raw.halfDayRuleEnabled)
      : raw.halfDayTriggerEnabled !== undefined
        ? Boolean(raw.halfDayTriggerEnabled)
        : true;

  const lopEnabled =
    raw.lopRuleEnabled !== undefined
      ? Boolean(raw.lopRuleEnabled)
      : raw.lopTriggerEnabled !== undefined
        ? Boolean(raw.lopTriggerEnabled)
        : true;

  const warningEnabled =
    raw.warningSystemEnabled !== undefined ? Boolean(raw.warningSystemEnabled) : true;

  const rawStatus = String(raw.status || 'Active').trim();
  const status: 'Active' | 'Inactive' | 'Archived' =
    rawStatus === 'Inactive' || rawStatus === 'Archived' ? rawStatus : 'Active';

  return {
    id: String(raw.id || DEFAULT_CORPORATE_LATE_POLICY.id),
    policyName: String(raw.policyName || raw.name || DEFAULT_CORPORATE_LATE_POLICY.policyName),
    applicableDepartments: normalizeScopeField(raw.applicableDepartments),
    applicableDesignations: normalizeScopeField(raw.applicableDesignations),
    applicableShifts: normalizeScopeField(raw.applicableShifts),
    applicableEmployees: normalizeScopeField(raw.applicableEmployees),
    graceTimeMinutes: Number.isFinite(graceRaw) && graceRaw >= 0 ? graceRaw : 40,
    allowedLateCount: Number.isFinite(allowedRaw) && allowedRaw >= 0 ? allowedRaw : 3,
    warningSystemEnabled: warningEnabled,
    halfDayRuleEnabled: halfDayEnabled,
    halfDayThresholdCount:
      Number.isFinite(halfDayThresholdRaw) && halfDayThresholdRaw >= 1 ? halfDayThresholdRaw : 4,
    lopRuleEnabled: lopEnabled,
    lopThresholdCount:
      Number.isFinite(lopThresholdRaw) && lopThresholdRaw >= 1 ? lopThresholdRaw : 6,
    deductionVisibility: raw.deductionVisibility === 'GENERIC' ? 'GENERIC' : 'EXPLICIT',
    genericCategoryLabel: String(raw.genericCategoryLabel || 'OTHERS'),
    startTime: typeof raw.startTime === 'string' ? raw.startTime : undefined,
    version: Number(raw.version) > 0 ? Number(raw.version) : 1,
    status,
  };
}

export async function loadActiveLatePoliciesFromDb(
  client?: PoolClient,
  companyId?: string
): Promise<ConfiguredLatePolicy[]> {
  try {
    const cleanCompany = String(companyId || '').trim() || 'company-a';
    const keys = cleanCompany !== 'company-a'
      ? [
        `master_attendance_policies_data:${cleanCompany}`,
        `master_attendance_policies:${cleanCompany}`,
        'master_attendance_policies_data',
        'master_attendance_policies',
      ]
      : [
        `master_attendance_policies_data:${cleanCompany}`,
        'master_attendance_policies_data',
        'master_attendance_policies',
      ];
    const sql = `
      SELECT setting_key, setting_val
      FROM public.company_settings
      WHERE company_id = $2
        AND setting_key = ANY($1::text[])
    `;
    const res = client ? await client.query(sql, [keys, cleanCompany]) : await query(sql, [keys, cleanCompany]);
    const rowsByKey = new Map<string, any>();
    for (const row of res.rows || []) {
      rowsByKey.set(row.setting_key, row.setting_val);
    }
    for (const key of keys) {
      const val = rowsByKey.get(key);
      if (Array.isArray(val) && val.length > 0) {
        const normalized = val
          .map((item) => normalizeLatePolicyRecord(item))
          .filter((p) => p.status === 'Active');
        if (normalized.length > 0) {
          return normalized;
        }
      }
    }
  } catch (err) {
    console.warn('[LatePolicyService] Could not query company_settings for late policies:', err);
  }
  return [{ ...DEFAULT_CORPORATE_LATE_POLICY }];
}

function matchesCaseInsensitive(list: string[], candidate?: string | null): boolean {
  if (!candidate) return false;
  const target = candidate.trim().toLowerCase();
  if (!target) return false;
  return list.some((item) => item.trim().toLowerCase() === target);
}

export function isLatePolicyApplicable(
  policy: ConfiguredLatePolicy,
  employee: EmployeePolicyContext,
  shift?: ShiftRecord | null
): boolean {
  if (!policy || policy.status !== 'Active') return false;

  // 1. Specific Employees filter
  if (Array.isArray(policy.applicableEmployees)) {
    const matchesEmp =
      matchesCaseInsensitive(policy.applicableEmployees, employee.employeeId) ||
      matchesCaseInsensitive(policy.applicableEmployees, employee.id);
    if (!matchesEmp) return false;
  }

  // 2. Specific Shifts filter
  if (Array.isArray(policy.applicableShifts)) {
    const matchesShift =
      matchesCaseInsensitive(policy.applicableShifts, shift?.id) ||
      matchesCaseInsensitive(policy.applicableShifts, shift?.shiftName) ||
      matchesCaseInsensitive(policy.applicableShifts, employee.workShift);
    if (!matchesShift) return false;
  }

  // 3. Specific Designations filter
  if (Array.isArray(policy.applicableDesignations)) {
    if (!matchesCaseInsensitive(policy.applicableDesignations, employee.designation)) {
      return false;
    }
  }

  // 4. Specific Departments filter
  if (Array.isArray(policy.applicableDepartments)) {
    if (!matchesCaseInsensitive(policy.applicableDepartments, employee.department)) {
      return false;
    }
  }

  return true;
}

/**
 * Resolves the single effective Late Policy for an employee + shift using specificity precedence:
 * Specific Employee (5) > Specific Shift (4) > Specific Designation (3) > Specific Department (2) > Global ALL (1)
 */
export function resolveEffectiveLatePolicyForEmployee(
  policies: ConfiguredLatePolicy[],
  employee: EmployeePolicyContext,
  shift?: ShiftRecord | null
): ConfiguredLatePolicy {
  const active = (policies || []).filter((p) => p.status === 'Active');
  const matching = active.filter((p) => isLatePolicyApplicable(p, employee, shift));

  if (matching.length === 0) {
    return active[0] || { ...DEFAULT_CORPORATE_LATE_POLICY };
  }

  const scored = matching.map((p) => {
    let score = 1;
    if (Array.isArray(p.applicableEmployees)) score = 5;
    else if (Array.isArray(p.applicableShifts)) score = 4;
    else if (Array.isArray(p.applicableDesignations)) score = 3;
    else if (Array.isArray(p.applicableDepartments)) score = 2;
    return { policy: p, score };
  });

  scored.sort((a, b) => b.score - a.score);
  return scored[0].policy;
}

/**
 * Counts prior late occurrences for an employee in the given YYYY-MM month from PostgreSQL
 * (excluding the current shiftDate so re-evaluation is idempotent).
 */
export async function countEmployeeMonthlyLateOccurrences(
  employeeUuid: string,
  shiftDate: string,
  client?: PoolClient
): Promise<number> {
  const yearMonth = shiftDate.slice(0, 7); // YYYY-MM
  const monthStart = `${yearMonth}-01`;
  const sql = `
    SELECT COUNT(DISTINCT COALESCE(ar.shift_date, ar.date))::int AS cnt
    FROM public.attendance_records ar
    LEFT JOIN public.shifts s ON s.id = ar.shift_id
    WHERE ar.employee_id = $1
      AND COALESCE(ar.shift_date, ar.date) >= $2::date
      AND COALESCE(ar.shift_date, ar.date) < ($2::date + INTERVAL '1 month')
      AND COALESCE(ar.shift_date, ar.date) <> $3::date
      AND ar.status::text NOT IN ('Absent', 'Half Day', 'Holiday', 'Week Off', 'On Leave', 'Missing Punch', 'Work From Home')
      AND NOT (
        ar.check_out IS NOT NULL
        AND COALESCE(ar.working_hours, 0) > 0
        AND COALESCE(ar.working_hours, 0) < (COALESCE(s.working_hours, 9) * 0.7)
        AND LOWER(COALESCE(ar.method, '')) NOT IN ('manual punch', 'manual', 'manual correction')
      )
      AND (
        ar.status::text = 'Late'
        OR (
          ar.status::text <> 'Present'
          AND ar.late_status IS NOT NULL
          AND ar.late_status NOT IN ('On Time', 'On-Time', 'Within Grace', 'Early', 'N/A', '')
          AND ar.late_status ILIKE '%late%'
        )
      )
  `;
  try {
    const res = client
      ? await client.query<{ cnt: number }>(sql, [employeeUuid, monthStart, shiftDate])
      : await query<{ cnt: number }>(sql, [employeeUuid, monthStart, shiftDate]);
    return Number(res.rows[0]?.cnt ?? 0);
  } catch (err) {
    console.warn('[LatePolicyService] Failed counting monthly late occurrences:', err);
    return 0;
  }
}

/**
 * Pure calculation of punctuality & Late Policy penalty for a check-in timestamp.
 *
 * Rules:
 * - Check-in up to `shiftStart` -> Present ('On Time')
 * - Check-in after `shiftStart` and up to `shiftStart + graceTimeMinutes` (inclusive to the minute) -> Present ('Within Grace')
 * - Check-in after `shiftStart + graceTimeMinutes` -> Late
 * - When Late:
 *   - Occurrence k = previousMonthlyLateCount + 1
 *   - 1 <= k <= allowedLateCount -> Warning (if warningSystemEnabled), 0 deduction
 *   - k >= lopThresholdCount (when lopRuleEnabled) -> 1.0 Day Loss of Pay (LOP) penalty (never double-deducts Half-Day)
 *   - k >= halfDayThresholdCount (when halfDayRuleEnabled and not LOP) -> 0.5 Day Half-Day penalty
 */
export function evaluateCheckInPunctualityAndPenalty(params: {
  checkInTime: Date | string;
  shiftStartDateTime: Date | string;
  policy: ConfiguredLatePolicy;
  previousMonthlyLateCount: number;
}): LateEvaluationOutcome {
  const { policy, previousMonthlyLateCount } = params;
  const checkInTime = params.checkInTime instanceof Date ? params.checkInTime : new Date(params.checkInTime);
  const shiftStartDateTime =
    params.shiftStartDateTime instanceof Date ? params.shiftStartDateTime : new Date(params.shiftStartDateTime);
  const gracePeriodMins =
    Number.isFinite(policy.graceTimeMinutes) && policy.graceTimeMinutes >= 0
      ? policy.graceTimeMinutes
      : 40;
  const allowedLateCount =
    Number.isFinite(policy.allowedLateCount) && policy.allowedLateCount >= 0
      ? policy.allowedLateCount
      : 3;

  const diffMs = checkInTime.getTime() - shiftStartDateTime.getTime();
  // Whole-minute elapsed comparison so e.g. 09:40:00 through 09:40:59 is 40 mins (<= 40 grace -> Present)
  // and 09:41:00 is 41 mins (> 40 grace -> Late), matching the HH:MM clock displayed in Attendance Log.
  const elapsedWholeMinutes = Math.floor(diffMs / 60_000);
  const isLate = elapsedWholeMinutes > gracePeriodMins;
  const isWithinGrace = !isLate && diffMs > 0;

  if (!isLate) {
    return {
      isLate: false,
      isWithinGrace,
      gracePeriodMins,
      lateDurationMinutes: 0,
      status: 'Present',
      lateStatus: 'On Time',
      monthlyLateCount: previousMonthlyLateCount,
      allowedLateCount,
      penaltyType: 'NONE',
      deductionDays: 0,
      warningMessage: null,
      policyId: policy.id,
      policyName: policy.policyName,
      notes: isWithinGrace
        ? `Checked in within ${gracePeriodMins}-min grace period (${policy.policyName})`
        : `Checked in on time (${policy.policyName})`,
    };
  }

  const lateDurationMinutes = Math.max(1, elapsedWholeMinutes);
  const monthlyLateCount = previousMonthlyLateCount + 1;

  let penaltyType: 'NONE' | 'WARNING' | 'HALF_DAY' | 'LOP' = 'NONE';
  let deductionDays = 0;
  let warningMessage: string | null = null;
  let lateStatus = 'Late';

  const triggersLop =
    Boolean(policy.lopRuleEnabled) &&
    monthlyLateCount > allowedLateCount &&
    monthlyLateCount >= (policy.lopThresholdCount || 6);

  const triggersHalfDay =
    !triggersLop &&
    Boolean(policy.halfDayRuleEnabled) &&
    monthlyLateCount > allowedLateCount &&
    monthlyLateCount >= (policy.halfDayThresholdCount || 4);

  if (monthlyLateCount <= allowedLateCount) {
    if (policy.warningSystemEnabled) {
      penaltyType = 'WARNING';
      warningMessage = `Late Warning ${monthlyLateCount}/${allowedLateCount}: You have used ${monthlyLateCount} of ${allowedLateCount} allowed late arrivals this month.`;
      lateStatus = `Late (Warning ${monthlyLateCount}/${allowedLateCount})`;
    } else {
      lateStatus = `Late (${monthlyLateCount}/${allowedLateCount})`;
    }
  } else if (triggersLop) {
    penaltyType = 'LOP';
    deductionDays = 1.0;
    warningMessage = `Loss of Pay (LOP) Triggered: Late occurrence #${monthlyLateCount} this month (LOP threshold: ${policy.lopThresholdCount}).`;
    lateStatus = `Late - LOP (Late #${monthlyLateCount})`;
  } else if (triggersHalfDay) {
    penaltyType = 'HALF_DAY';
    deductionDays = 0.5;
    warningMessage = `Half-Day Penalty Triggered: Late occurrence #${monthlyLateCount} this month (Half-Day threshold: ${policy.halfDayThresholdCount}).`;
    lateStatus = `Late - Half Day (Late #${monthlyLateCount})`;
  } else {
    if (policy.warningSystemEnabled) {
      penaltyType = 'WARNING';
      warningMessage = `Late Limit Exceeded: Late occurrence #${monthlyLateCount} this month (Allowed: ${allowedLateCount}).`;
    }
    lateStatus = `Late (Late #${monthlyLateCount})`;
  }

  const notes = JSON.stringify({
    policyId: policy.id,
    policyName: policy.policyName,
    gracePeriodMins,
    lateDurationMinutes,
    monthlyLateCount,
    allowedLateCount,
    penaltyType,
    deductionDays,
    warningMessage,
  });

  return {
    isLate: true,
    isWithinGrace: false,
    gracePeriodMins,
    lateDurationMinutes,
    status: 'Late',
    lateStatus,
    monthlyLateCount,
    allowedLateCount,
    penaltyType,
    deductionDays,
    warningMessage,
    policyId: policy.id,
    policyName: policy.policyName,
    notes,
  };
}

const NON_LATE_STATUSES = new Set([
  'absent',
  'holiday',
  'week off',
  'weekly off',
  'on leave',
  'paid leave',
  'unpaid leave',
  'half day',
  'half-day',
  'hd',
  'missing punch',
  'missed punch',
  'missed punch-in',
  'missed punch-out',
  'mu',
]);

const normalizeWorkDateIso = (raw: unknown): string => {
  if (!raw) return '';
  if (raw instanceof Date) {
    const y = raw.getUTCFullYear();
    const m = String(raw.getUTCMonth() + 1).padStart(2, '0');
    const d = String(raw.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  const str = String(raw).trim();
  const match = str.match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : '';
};

const isFlexibleOrTrackingMethod = (method?: string | null): boolean => {
  const norm = String(method || '').trim().toLowerCase();
  return (
    norm === 'flexible' ||
    norm === 'tracking field' ||
    norm === 'tracking_field' ||
    norm === 'tracking field (new)' ||
    norm === 'permanent field' ||
    norm === 'exempt'
  );
};

/**
 * Authoritative period-wide Late Attendance Policy engine for Payroll.
 *
 * Re-evaluates every effective attendance record for the employee in (payrollMonth, payrollYear)
 * against the historical/assigned shift start time and active Late Policy grace & thresholds.
 * - Uses effective corrected punch-in over original raw punch-in.
 * - Re-ranks remaining qualifying late occurrences across the entire month deterministically.
 * - Never charges a corrected On-Time date, never double-charges LOP, and produces a full audit trail.
 */
export function evaluateMonthlyLatePolicyForPayroll(params: {
  employee: EmployeePolicyContext & { attendanceMethod?: string };
  attendanceRecords: any[];
  policy?: ConfiguredLatePolicy | null;
  shifts?: ShiftRecord[];
  assignedShift?: ShiftRecord | null;
  fullMonthlyBasic: number;
  calendarDays: number;
  payrollMonth: number;
  payrollYear: number;
  isCeo?: boolean;
}): MonthlyLatePayrollResult {
  const policy = params.policy;
  const calendarDays = params.calendarDays > 0 ? params.calendarDays : 30;
  const dailySalaryDec = new Decimal(Math.max(0, Number(params.fullMonthlyBasic) || 0)).div(calendarDays);

  const emptyResult = (reason = 'No deduction'): MonthlyLatePayrollResult => ({
    policyId: policy?.id || 'NONE',
    policyName: policy?.policyName || 'None',
    policyVersion: policy?.version || 1,
    graceTimeMinutes: policy?.graceTimeMinutes ?? 0,
    allowedLateCount: policy?.allowedLateCount ?? 3,
    halfDayThresholdCount: policy?.halfDayThresholdCount ?? 4,
    lopThresholdCount: policy?.lopThresholdCount ?? 6,
    lateCount: 0,
    exceededLateCount: 0,
    halfDaysLateCount: 0,
    lopDaysLateCount: 0,
    dailySalaryBasis: dailySalaryDec.toDecimalPlaces(4, Decimal.ROUND_HALF_UP).toNumber(),
    deductionAmount: 0,
    ruleApplied: reason,
    isConfidential: policy?.deductionVisibility === 'GENERIC',
    genericCategoryLabel: policy?.genericCategoryLabel || 'OTHERS',
    qualifyingLateDates: [],
    dateAudits: [],
  });

  if (params.isCeo || !policy || policy.status !== 'Active') {
    return emptyResult('Policy inactive or exempt');
  }

  if (isFlexibleOrTrackingMethod(params.employee.attendanceMethod)) {
    return emptyResult('Exempt (Flexible / Tracking Field)');
  }

  if (!isLatePolicyApplicable(policy, params.employee, params.assignedShift)) {
    return emptyResult('Policy not applicable');
  }

  const monthPrefix = `${params.payrollYear}-${String(params.payrollMonth).padStart(2, '0')}`;
  const targetCode = String(params.employee.employeeId || '').trim().toLowerCase();
  const targetUuid = String(params.employee.id || '').trim().toLowerCase();

  // Deduplicate records per logical shift date (prefer highest correction_version / is_corrected / latest updated_at)
  const byDate = new Map<string, any>();
  for (const raw of params.attendanceRecords || []) {
    const recEmp = String(raw.employeeId || raw.employee_code || raw.employee_id || '').trim().toLowerCase();
    const recUuid = String(raw.employeeUuid || raw.employee_uuid || raw.employee_id || '').trim().toLowerCase();
    if (
      !(
        (targetCode && (recEmp === targetCode || recUuid === targetCode)) ||
        (targetUuid && (recEmp === targetUuid || recUuid === targetUuid))
      )
    ) {
      continue;
    }

    const workDate = normalizeWorkDateIso(raw.shiftDate || raw.shift_date || raw.date);
    if (!workDate || !workDate.startsWith(monthPrefix)) continue;

    const existing = byDate.get(workDate);
    if (!existing) {
      byDate.set(workDate, raw);
      continue;
    }

    const currCorr = Boolean(raw.isCorrected ?? raw.is_corrected);
    const prevCorr = Boolean(existing.isCorrected ?? existing.is_corrected);
    const currVer = Number(raw.correctionVersion ?? raw.correction_version ?? 0);
    const prevVer = Number(existing.correctionVersion ?? existing.correction_version ?? 0);
    const currManual = String(raw.method || '').toLowerCase().includes('manual') || String(raw.notes || '').toLowerCase().includes('correction');
    const prevManual = String(existing.method || '').toLowerCase().includes('manual') || String(existing.notes || '').toLowerCase().includes('correction');
    const currUpd = String(raw.updatedAt ?? raw.updated_at ?? '');
    const prevUpd = String(existing.updatedAt ?? existing.updated_at ?? '');
    const currZeroLate = Number(raw.lateDurationMinutes ?? raw.late_duration_minutes ?? 0) === 0;
    const prevZeroLate = Number(existing.lateDurationMinutes ?? existing.late_duration_minutes ?? 0) === 0;

    if (
      (currCorr && !prevCorr) ||
      (currCorr === prevCorr && currVer > prevVer) ||
      (currCorr === prevCorr && currVer === prevVer && currManual && !prevManual) ||
      (currCorr === prevCorr && currVer === prevVer && currManual === prevManual && currUpd > prevUpd) ||
      (currCorr === prevCorr && currVer === prevVer && currManual === prevManual && currUpd === prevUpd && currZeroLate && !prevZeroLate)
    ) {
      byDate.set(workDate, raw);
    }
  }

  const sortedDates = Array.from(byDate.keys()).sort();
  const graceMins = Number.isFinite(policy.graceTimeMinutes) && policy.graceTimeMinutes >= 0
    ? policy.graceTimeMinutes
    : (params.assignedShift?.gracePeriodMins ?? 40);

  const dateAudits: MonthlyLateDateAudit[] = [];
  const qualifyingDates: MonthlyLateDateAudit[] = [];

  for (const workDate of sortedDates) {
    const rec = byDate.get(workDate);
    const statusText = String(rec.status || 'Present').trim();
    const statusNorm = statusText.toLowerCase();
    const rawLateStatus = String(rec.lateStatus ?? rec.late_status ?? '').trim();
    const isCorrected = Boolean(rec.isCorrected ?? rec.is_corrected);
    const correctionVersion = Number(rec.correctionVersion ?? rec.correction_version ?? 0);
    const effectiveCheckInRaw = rec.checkIn ?? rec.check_in ?? null;
    const effectiveCheckOutRaw = rec.checkOut ?? rec.check_out ?? null;
    const originalCheckInRaw = rec.originalCheckIn ?? rec.original_check_in ?? null;
    const effectiveCheckIn = effectiveCheckInRaw instanceof Date ? effectiveCheckInRaw.toISOString() : effectiveCheckInRaw;
    const effectiveCheckOut = effectiveCheckOutRaw instanceof Date ? effectiveCheckOutRaw.toISOString() : effectiveCheckOutRaw;
    const originalCheckIn = originalCheckInRaw instanceof Date ? originalCheckInRaw.toISOString() : originalCheckInRaw;

    // Resolve shift start for this specific date (record snapshot -> record shiftId -> assignedShift -> policy.startTime -> 09:00)
    const snapshot = rec.shiftPolicySnapshot || rec.shift_policy_snapshot;
    let shiftStart = '09:00';
    let shiftName = params.assignedShift?.shiftName || 'Default Shift';

    if (snapshot && typeof snapshot === 'object' && snapshot.startTime) {
      shiftStart = String(snapshot.startTime).slice(0, 5);
      shiftName = String(snapshot.shiftName || shiftName);
    } else if (rec.shiftId || rec.shift_id) {
      const matched = (params.shifts || []).find((s) => s.id === (rec.shiftId || rec.shift_id));
      if (matched?.startTime) {
        shiftStart = String(matched.startTime).slice(0, 5);
        shiftName = matched.shiftName || shiftName;
      } else if (params.assignedShift?.startTime) {
        shiftStart = String(params.assignedShift.startTime).slice(0, 5);
      }
    } else if (params.assignedShift?.startTime) {
      shiftStart = String(params.assignedShift.startTime).slice(0, 5);
    } else if (policy.startTime) {
      shiftStart = String(policy.startTime).slice(0, 5);
    }

    let qualifiesAsLate = false;
    let lateMinutes = 0;
    let evalReason = 'On time';

    // Check if an authorized waiver was recorded inside JSON notes
    let parsedNotes: any = null;
    if (typeof rec.notes === 'string' && rec.notes.trim().startsWith('{')) {
      try { parsedNotes = JSON.parse(rec.notes); } catch { parsedNotes = null; }
    }
    const explicitlyWaived = Boolean(parsedNotes?.waiveLate || parsedNotes?.lateWaived);

    // Never double-charge an attendance event that is ALREADY penalized as 0.5-day LOP via Half Day
    // or the < 70% working-hours Half-Day downgrade in calculateCalendarDayPayrollBreakdown!
    const hasCompletedOut =
      Boolean(effectiveCheckOut) &&
      String(effectiveCheckOut).trim() !== '' &&
      String(effectiveCheckOut).trim() !== '--:--' &&
      !String(effectiveCheckOut).toLowerCase().includes('progress');
    const workedHrsForDay = Number(rec.workingHours ?? rec.working_hours ?? 0);
    const shiftHrsForDay = Number(
      (snapshot && typeof snapshot === 'object' ? snapshot.workingHours : undefined) ??
      (rec.shiftId || rec.shift_id ? (params.shifts || []).find((s) => s.id === (rec.shiftId || rec.shift_id))?.workingHours : undefined) ??
      params.assignedShift?.workingHours ??
      9
    ) || 9;
    const recMethodNorm = String((rec as any).method ?? '').toLowerCase().trim();
    const recReasonNorm = String((rec as any).reason ?? '').toLowerCase();
    const isManualOverride =
      recMethodNorm === 'manual punch' ||
      recMethodNorm === 'manual' ||
      recMethodNorm === 'manual correction' ||
      isCorrected ||
      recReasonNorm.includes('manual attendance') ||
      recReasonNorm.includes('regularized from muster roll');
    const isHalfDayByHours =
      !isManualOverride &&
      hasCompletedOut &&
      (statusNorm === 'present' || statusNorm === 'late') &&
      Number.isFinite(workedHrsForDay) &&
      workedHrsForDay > 0 &&
      workedHrsForDay < shiftHrsForDay * 0.7;

    if (NON_LATE_STATUSES.has(statusNorm)) {
      qualifiesAsLate = false;
      evalReason = `Non-working / Half-Day excluded status (${statusText})`;
    } else if (isHalfDayByHours) {
      qualifiesAsLate = false;
      evalReason = `Already charged 0.5-day LOP via Half-Day hours rule (${workedHrsForDay.toFixed(2)}h < ${(shiftHrsForDay * 0.7).toFixed(1)}h); no duplicate late deduction`;
    } else if (explicitlyWaived) {
      qualifiesAsLate = false;
      evalReason = 'Authorized late waiver';
    } else if (effectiveCheckIn && String(effectiveCheckIn).trim() !== '' && String(effectiveCheckIn).trim() !== '--:--') {
      const parsedIn = parseTimeOrIsoInTimezone(String(effectiveCheckIn), workDate);
      const parsedShift = parseTimeOrIsoInTimezone(shiftStart, workDate);
      if (parsedIn && parsedShift) {
        let checkInMs = parsedIn.instant.getTime();
        const shiftStartMs = parsedShift.instant.getTime();
        // Overnight shift check-in after midnight (e.g. shift starts 22:00, check-in 00:15 next calendar day)
        const shiftMinsFromMidnight = parsedShift.hours * 60 + parsedShift.minutes;
        const inMinsFromMidnight = parsedIn.hours * 60 + parsedIn.minutes;
        if (shiftMinsFromMidnight >= 18 * 60 && inMinsFromMidnight < 6 * 60) {
          checkInMs += 24 * 60 * 60_000;
        }
        const diffMs = checkInMs - shiftStartMs;
        const elapsedWholeMinutes = Math.floor(diffMs / 60_000);
        if (elapsedWholeMinutes > graceMins) {
          qualifiesAsLate = true;
          lateMinutes = Math.max(1, elapsedWholeMinutes);
          evalReason = `Effective check-in ${lateMinutes}m after ${shiftStart} (grace ${graceMins}m)`;
        } else {
          qualifiesAsLate = false;
          lateMinutes = 0;
          evalReason = diffMs > 0
            ? `Within ${graceMins}m grace period`
            : (isCorrected ? 'Corrected to on-time punch' : 'On time');
        }
      } else {
        qualifiesAsLate = statusNorm === 'late';
        lateMinutes = qualifiesAsLate ? Number(rec.lateDurationMinutes ?? rec.late_duration_minutes ?? 0) : 0;
        evalReason = qualifiesAsLate ? 'Fallback status Late (unparseable timestamp)' : 'On time';
      }
    } else {
      // No check-in time recorded: rely on status / non-on-time late_status
      const lateStatusLower = rawLateStatus.toLowerCase();
      qualifiesAsLate =
        statusNorm === 'late' ||
        (lateStatusLower.includes('late') &&
          !lateStatusLower.includes('on time') &&
          !lateStatusLower.includes('within grace'));
      lateMinutes = qualifiesAsLate ? Number(rec.lateDurationMinutes ?? rec.late_duration_minutes ?? 0) : 0;
      evalReason = qualifiesAsLate ? 'Marked Late without check-in time' : 'No late check-in';
    }

    const auditRow: MonthlyLateDateAudit = {
      attendanceId: rec.id,
      date: workDate,
      status: statusText,
      originalCheckIn: originalCheckIn ? String(originalCheckIn) : null,
      effectiveCheckIn: effectiveCheckIn ? String(effectiveCheckIn) : null,
      effectiveCheckOut: effectiveCheckOut ? String(effectiveCheckOut) : null,
      shiftName,
      shiftStartTime: shiftStart,
      graceMinutes: graceMins,
      lateMinutes,
      qualifiesAsLate,
      lateRank: null,
      penaltyApplied: 'NONE',
      isCorrected,
      correctionVersion,
      correctedBy: rec.correctedBy ?? rec.corrected_by ?? parsedNotes?.correctedBy ?? null,
      correctionReason: rec.correctionReason ?? rec.correction_reason ?? parsedNotes?.correctionReason ?? null,
      reason: evalReason,
    };

    dateAudits.push(auditRow);
    if (qualifiesAsLate) {
      qualifyingDates.push(auditRow);
    }
  }

  const allowedCount = Number.isFinite(policy.allowedLateCount) && policy.allowedLateCount >= 0 ? policy.allowedLateCount : 3;
  const halfDayEnabled = Boolean(policy.halfDayRuleEnabled);
  const lopEnabled = Boolean(policy.lopRuleEnabled);
  const halfDayThreshold = policy.halfDayThresholdCount || 4;
  const lopThreshold = policy.lopThresholdCount || 6;

  let halfDaysLateCount = 0;
  let lopDaysLateCount = 0;

  qualifyingDates.forEach((audit, idx) => {
    const rank = idx + 1;
    audit.lateRank = rank;
    if (rank <= allowedCount) {
      audit.penaltyApplied = 'FREE';
      return;
    }
    const triggersLop = lopEnabled && rank >= lopThreshold;
    const triggersHalfDay = !triggersLop && halfDayEnabled && rank >= halfDayThreshold;
    if (triggersLop) {
      lopDaysLateCount++;
      audit.penaltyApplied = 'LOP';
    } else if (triggersHalfDay) {
      halfDaysLateCount++;
      audit.penaltyApplied = 'HALF_DAY';
    } else {
      audit.penaltyApplied = 'NONE';
    }
  });

  const lateCount = qualifyingDates.length;
  const exceededLateCount = Math.max(0, lateCount - allowedCount);
  const rawDeduction = dailySalaryDec
    .times(lopDaysLateCount)
    .plus(dailySalaryDec.times(0.5).times(halfDaysLateCount));
  // Preserve established whole-rupee late deduction rounding (e.g., 14120/30 * 1 = 470.6667 -> 471)
  const deductionAmount = rawDeduction.greaterThan(0)
    ? rawDeduction.toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber()
    : 0;

  let ruleApplied = 'No deduction';
  if (lateCount > 0) {
    const parts: string[] = [`${allowedCount} Free`];
    if (halfDaysLateCount > 0) parts.push(`${halfDaysLateCount} Half-Day penalty`);
    if (lopDaysLateCount > 0) parts.push(`${lopDaysLateCount} Loss of Pay (LOP) penalty`);
    if (halfDaysLateCount === 0 && lopDaysLateCount === 0 && exceededLateCount > 0) {
      parts.push(`${exceededLateCount} exceeded (monitoring only)`);
    }
    ruleApplied = `${parts.join(', ')} (${lateCount} late entries)`;
  }

  return {
    policyId: policy.id,
    policyName: policy.policyName,
    policyVersion: policy.version || 1,
    graceTimeMinutes: graceMins,
    allowedLateCount: allowedCount,
    halfDayThresholdCount: halfDayThreshold,
    lopThresholdCount: lopThreshold,
    lateCount,
    exceededLateCount,
    halfDaysLateCount,
    lopDaysLateCount,
    dailySalaryBasis: dailySalaryDec.toDecimalPlaces(4, Decimal.ROUND_HALF_UP).toNumber(),
    deductionAmount,
    ruleApplied,
    isConfidential: policy.deductionVisibility === 'GENERIC',
    genericCategoryLabel: policy.genericCategoryLabel || 'OTHERS',
    qualifyingLateDates: qualifyingDates.map((d) => d.date),
    dateAudits,
  };
}

/**
 * Re-ranks all remaining late attendance records for an employee in YYYY-MM after a correction commits,
 * keeping `late_status` & `late_duration_minutes` consistent across the entire month.
 */
export async function rerankEmployeeMonthlyLateRecords(params: {
  employeeUuid: string;
  employee: EmployeePolicyContext & { attendanceMethod?: string };
  yearMonth: string;
  policy: ConfiguredLatePolicy;
  shifts: ShiftRecord[];
  assignedShift?: ShiftRecord | null;
  client?: PoolClient;
}): Promise<{ remainingLateCount: number; updatedIds: string[] }> {
  const monthStart = `${params.yearMonth}-01`;
  const [yrStr, moStr] = params.yearMonth.split('-');
  const year = Number(yrStr);
  const month = Number(moStr);
  const runQ = params.client
    ? (sql: string, vals?: any[]) => params.client!.query(sql, vals)
    : (sql: string, vals?: any[]) => query(sql, vals);

  const res = await runQ(
    `SELECT * FROM public.attendance_records
      WHERE employee_id = $1::uuid
        AND COALESCE(shift_date, date) >= $2::date
        AND COALESCE(shift_date, date) < ($2::date + INTERVAL '1 month')
      ORDER BY COALESCE(shift_date, date) ASC, updated_at DESC NULLS LAST`,
    [params.employeeUuid, monthStart]
  );

  const evaluation = evaluateMonthlyLatePolicyForPayroll({
    employee: params.employee,
    attendanceRecords: res.rows || [],
    policy: params.policy,
    shifts: params.shifts,
    assignedShift: params.assignedShift,
    fullMonthlyBasic: 0,
    calendarDays: 30,
    payrollMonth: month,
    payrollYear: year,
  });

  const updatedIds: string[] = [];
  for (const audit of evaluation.dateAudits) {
    if (!audit.attendanceId) continue;
    if (!audit.qualifiesAsLate) continue;

    let newLateStatus = `Late (${audit.lateRank}/${evaluation.allowedLateCount})`;
    if (audit.penaltyApplied === 'LOP') {
      newLateStatus = `Late - LOP (Late #${audit.lateRank})`;
    } else if (audit.penaltyApplied === 'HALF_DAY') {
      newLateStatus = `Late - Half Day (Late #${audit.lateRank})`;
    } else if (audit.penaltyApplied === 'FREE' && params.policy.warningSystemEnabled) {
      newLateStatus = `Late (Warning ${audit.lateRank}/${evaluation.allowedLateCount})`;
    }

    await runQ(
      `UPDATE public.attendance_records
          SET late_status = $1,
              late_duration_minutes = $2,
              updated_at = NOW()
        WHERE id = $3::uuid`,
      [newLateStatus, audit.lateMinutes, audit.attendanceId]
    );
    updatedIds.push(audit.attendanceId);
  }

  return {
    remainingLateCount: evaluation.lateCount,
    updatedIds,
  };
}

/**
 * Re-evaluates existing non-corrected attendance records on `date >= effectiveFrom`
 * after HR/CEO reassigns an employee's shift (e.g., same-day shift change from 09:00 to 10:00).
 * Ensures already-punched records that are On Time under the newly assigned shift are cleared
 * from premature Late status and stamped with the new `shift_id`.
 */
export async function reconcileAttendanceAfterShiftReassignment(params: {
  companyId: string;
  employeeUuid: string;
  shift: {
    id: string;
    shiftName: string;
    startTime: string;
    endTime?: string;
    gracePeriodMins?: number;
  };
  effectiveFrom: string;
  client?: PoolClient;
}): Promise<{ updatedCount: number }> {
  const { companyId, employeeUuid, shift, effectiveFrom, client } = params;
  const runQ = client
    ? <T extends Record<string, any> = any>(sql: string, values?: any[]) => client.query<T>(sql, values)
    : <T extends Record<string, any> = any>(sql: string, values?: any[]) => query<T>(sql, values);

  try {
    const cleanDate = String(effectiveFrom || '').slice(0, 10);
    if (!cleanDate || !shift?.id || !shift?.startTime) {
      return { updatedCount: 0 };
    }

    const empRes = await runQ<any>(
      `SELECT id::text, employee_id, department_id, designation, work_shift, attendance_method, profile_data
         FROM public.employees
        WHERE id = $1::uuid AND company_id = $2
        LIMIT 1`,
      [employeeUuid, companyId]
    );
    const empRow = empRes.rows[0];
    if (!empRow) return { updatedCount: 0 };

    const activePolicies = await loadActiveLatePoliciesFromDb(client, companyId).catch(() => []);
    const effectivePolicy = resolveEffectiveLatePolicyForEmployee(
      activePolicies,
      {
        id: empRow.id,
        employeeId: empRow.employee_id,
        designation: empRow.designation,
        workShift: shift.shiftName,
      },
      shift as ShiftRecord
    );

    const attRes = await runQ<any>(
      `SELECT id, date, shift_date, check_in, status::text AS status, late_status, late_duration_minutes, method
         FROM public.attendance_records
        WHERE company_id = $1
          AND employee_id = $2::uuid
          AND COALESCE(shift_date, date) >= $3::date
          AND check_in IS NOT NULL
          AND status::text IN ('Present', 'Late')
        ORDER BY COALESCE(shift_date, date) ASC`,
      [companyId, employeeUuid, cleanDate]
    );

    if (!attRes.rows.length) {
      return { updatedCount: 0 };
    }

    const shiftStartStr = String(shift.startTime).slice(0, 5);
    let updatedCount = 0;

    for (const row of attRes.rows) {
      const methodLow = String(row.method || '').toLowerCase();
      if (methodLow === 'manual correction' || methodLow === 'manual punch' || methodLow === 'manual') {
        continue;
      }

      const workDate =
        row.shift_date instanceof Date
          ? row.shift_date.toISOString().slice(0, 10)
          : String(row.shift_date || row.date || '').slice(0, 10);
      if (!workDate) continue;

      const parsedShiftStart = parseTimeOrIsoInTimezone(shiftStartStr, workDate);
      const checkInInstant = row.check_in instanceof Date ? row.check_in : new Date(row.check_in);
      if (!parsedShiftStart || Number.isNaN(checkInInstant.getTime())) continue;

      const priorLateCount = await countEmployeeMonthlyLateOccurrences(employeeUuid, workDate, client).catch(() => 0);
      const punctuality = evaluateCheckInPunctualityAndPenalty({
        checkInTime: checkInInstant,
        shiftStartDateTime: parsedShiftStart.instant,
        policy: effectivePolicy,
        previousMonthlyLateCount: priorLateCount,
      });

      const nextStatus = punctuality.isLate ? 'Late' : 'Present';
      const nextLateStatus = punctuality.isLate ? punctuality.lateStatus : 'On Time';
      const nextLateMins = punctuality.isLate ? punctuality.lateDurationMinutes : 0;

      await runQ(
        `UPDATE public.attendance_records
            SET shift_id = $1::uuid,
                status = $2,
                late_status = $3,
                late_duration_minutes = $4,
                updated_at = NOW()
          WHERE id = $5::uuid
            AND company_id = $6`,
        [shift.id, nextStatus, nextLateStatus, nextLateMins, row.id, companyId]
      );
      updatedCount++;
    }

    return { updatedCount };
  } catch (err) {
    console.warn('[LatePolicyService] reconcileAttendanceAfterShiftReassignment notice:', err);
    return { updatedCount: 0 };
  }
}
