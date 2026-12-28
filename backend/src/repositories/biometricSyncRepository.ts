import type { PoolClient } from 'pg';
import {
  databasePool,
  hasDatabaseColumn,
  runWithTenantContext,
  withTenantTransaction,
} from '../config/database.js';
import type { ShiftRecord } from '../types/hrms.js';
import {
  DEFAULT_ATTENDANCE_DAY_START_TIME,
  DEFAULT_ATTENDANCE_TIMEZONE,
  addDaysToYmd,
  computeOpenSessionCutoff,
  normalizeAttendanceDayStartTime,
} from '../services/attendanceDayEngine.js';
import {
  calculateShiftDateTimes,
  resolveOvernightAttendanceSession,
  toDateStr,
  toTimezoneWallClockDate,
} from '../services/shiftAttendanceEngine.js';
import {
  countEmployeeMonthlyLateOccurrences,
  evaluateCheckInPunctualityAndPenalty,
  loadActiveLatePoliciesFromDb,
  resolveEffectiveLatePolicyForEmployee,
} from '../services/latePolicyService.js';
import { loadBackendOvertimePolicyContext } from '../services/overtimePolicyService.js';
import { resolveAuthoritativeEmployeeAttendanceMethod } from '../services/attendanceMethodService.js';
import { isCeoOrOwnerEmployee } from '../services/calculationEngine.js';
import {
  CandidateDayPunch,
  buildBiometricAutoMatchPreview,
  computeMergedDayPunches,
  generateBiometricSyncSecretKey,
  hashBiometricSyncSecretKey,
  isBeforeSyncStartDate,
  parsePunchTimeAsiaKolkata,
  resolveBiometricShiftDate,
  type AutoMatchPreviewResult,
} from '../services/biometricSyncEngine.js';
import {
  evaluateAdmsPunchClock,
  type ParsedAdmsPunch,
} from '../services/admsProtocolService.js';
import type {
  AllowedPunchSource,
  BiometricBatchIngestInput,
  BiometricEmployeeMappingInput,
  BiometricSyncSettingsUpdateInput,
} from '../validators/biometricSyncValidators.js';

export class BiometricSyncError extends Error {
  statusCode: number;
  code: string;

  constructor(message: string, statusCode = 400, code = 'BIOMETRIC_SYNC_ERROR') {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

interface CompanySyncSettingsRow {
  company_id: string;
  sync_start_date: string;
  double_tap_gap_minutes: number;
  is_enabled: boolean;
  last_sync_at: string | Date | null;
  last_success_at: string | Date | null;
  last_source_type: string | null;
  last_batch_received: number;
  last_batch_inserted: number;
  last_batch_duplicates: number;
  last_batch_unmatched: number;
  last_batch_review: number;
  last_batch_protected: number;
  last_error: string | null;
  last_error_at: string | Date | null;
  updated_by: string | null;
  updated_at: string | Date;
}

interface EmployeeContextRow {
  id: string;
  employee_id: string;
  first_name: string | null;
  last_name: string | null;
  designation: string | null;
  work_shift: string | null;
  attendance_method: string | null;
  department_name: string | null;
  status: string | null;
  allowed_punch_source: AllowedPunchSource;
  biometric_code: string | null;
}

interface CompanyAttendanceRuntimeConfig {
  timeZone: string;
  dayStartTime: string;
  holidays: Array<{ date: string; name: string }>;
  weeklyOffDays: number[]; // 0 = Sun, 1 = Mon ... 6 = Sat
  shifts: Array<ShiftRecord & { assignments?: string[] }>;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function normalizeDateStr(val: unknown): string {
  if (!val) return '';
  if (val instanceof Date) return toDateStr(toTimezoneWallClockDate(val, DEFAULT_ATTENDANCE_TIMEZONE));
  return String(val).trim().slice(0, 10);
}

function toIsoOrNull(val: unknown): string | null {
  if (!val) return null;
  if (val instanceof Date) return val.toISOString();
  const s = String(val).trim();
  return s || null;
}

function todayIstDateStr(): string {
  return toDateStr(toTimezoneWallClockDate(new Date(), DEFAULT_ATTENDANCE_TIMEZONE));
}

function parseWeeklyOffDays(raw: unknown): number[] {
  const dayMap: Record<string, number> = {
    sunday: 0, sun: 0, '0': 0,
    monday: 1, mon: 1, '1': 1,
    tuesday: 2, tue: 2, '2': 2,
    wednesday: 3, wed: 3, '3': 3,
    thursday: 4, thu: 4, '4': 4,
    friday: 5, fri: 5, '5': 5,
    saturday: 6, sat: 6, '6': 6,
  };
  if (Array.isArray(raw)) {
    const parsed = raw
      .map((item) => dayMap[String(item ?? '').trim().toLowerCase()])
      .filter((n): n is number => typeof n === 'number');
    if (parsed.length > 0) return Array.from(new Set(parsed));
  }
  return [0]; // Standard Indian default: Sunday weekly off
}

function getDayOfWeekFromYmd(ymd: string): number {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, (m || 1) - 1, d || 1)).getUTCDay();
}

export class BiometricSyncRepository {
  /**
   * Authenticates a sync secret key via the SINGLE narrow SECURITY DEFINER
   * PostgreSQL lookup function (`public.lookup_biometric_sync_key_company`).
   * Never bypasses RLS anywhere else; never derives company_id from request body.
   */
  async authenticateSyncKey(rawKey: string): Promise<{ keyId: string; companyId: string } | null> {
    const trimmed = String(rawKey || '').trim();
    if (trimmed.length < 32) return null;
    const keyHash = hashBiometricSyncSecretKey(trimmed);

    const res = await databasePool.query<{ key_id: string; company_id: string }>(
      `SELECT key_id, company_id FROM public.lookup_biometric_sync_key_company($1)`,
      [keyHash]
    );
    const row = res.rows[0];
    if (!row?.key_id || !row?.company_id) return null;
    return { keyId: row.key_id, companyId: row.company_id };
  }

  /**
   * Ensures a company has a biometric_sync_settings row inside the active tenant tx.
   */
  private async ensureCompanySyncSettingsInTx(
    client: PoolClient,
    companyId: string
  ): Promise<CompanySyncSettingsRow> {
    const existing = await client.query<CompanySyncSettingsRow>(
      `SELECT * FROM public.biometric_sync_settings WHERE company_id = $1 LIMIT 1`,
      [companyId]
    );
    if (existing.rows[0]) return existing.rows[0];

    const inserted = await client.query<CompanySyncSettingsRow>(
      `INSERT INTO public.biometric_sync_settings (company_id, sync_start_date, double_tap_gap_minutes, is_enabled)
       VALUES ($1, $2::date, 2, TRUE)
       ON CONFLICT (company_id) DO UPDATE SET updated_at = public.biometric_sync_settings.updated_at
       RETURNING *`,
      [companyId, todayIstDateStr()]
    );
    return inserted.rows[0];
  }

  /**
   * Loads company timezone, attendance day start, holidays, weekly off days, and
   * shifts strictly on the single pooled tenant transaction client.
   */
  private async loadCompanyRuntimeConfigInTx(
    client: PoolClient,
    companyId: string
  ): Promise<CompanyAttendanceRuntimeConfig> {
    let timeZone = DEFAULT_ATTENDANCE_TIMEZONE;
    let dayStartTime = DEFAULT_ATTENDANCE_DAY_START_TIME;
    const holidays: Array<{ date: string; name: string }> = [];
    let weeklyOffDays: number[] = [0];

    const settingsRes = await client.query<{ setting_key: string; setting_val: any }>(
      `SELECT setting_key, setting_val
       FROM public.company_settings
       WHERE company_id = $1
         AND setting_key IN (
           'company_info', 'attendance_rules', 'attendance_config',
           'holidays_data', 'holidays', 'weekly_off_days', 'workweek_config'
         )`,
      [companyId]
    );

    for (const row of settingsRes.rows) {
      const k = row.setting_key;
      const v = row.setting_val;
      if ((k === 'company_info' || k === 'attendance_rules' || k === 'attendance_config') && v && typeof v === 'object') {
        const tz = v.attendanceTimezone || v.timezone || v.timeZone;
        if (typeof tz === 'string' && tz.trim()) timeZone = tz.trim();
        const ds = v.attendanceDayStartTime || v.dayStartTime || v.attendance_day_start_time;
        if (typeof ds === 'string' && ds.trim()) {
          dayStartTime = normalizeAttendanceDayStartTime(ds);
        }
        if (Array.isArray(v.weeklyOffDays) || Array.isArray(v.weekOffDays)) {
          weeklyOffDays = parseWeeklyOffDays(v.weeklyOffDays || v.weekOffDays);
        }
      }
      if ((k === 'weekly_off_days' || k === 'workweek_config') && v) {
        if (Array.isArray(v)) weeklyOffDays = parseWeeklyOffDays(v);
        else if (typeof v === 'object' && Array.isArray((v as any).weeklyOffDays || (v as any).weekOffDays)) {
          weeklyOffDays = parseWeeklyOffDays((v as any).weeklyOffDays || (v as any).weekOffDays);
        }
      }
      if ((k === 'holidays_data' || k === 'holidays') && Array.isArray(v)) {
        for (const h of v) {
          const d = normalizeDateStr(h?.date);
          if (d) {
            holidays.push({
              date: d,
              name: String(h?.name || h?.holidayName || 'Company Holiday').trim(),
            });
          }
        }
      }
    }

    // Load shifts and explicit shift_assignments strictly on this client
    const shiftsRes = await client.query<any>(
      `SELECT id, shift_name, start_time, end_time, break_duration_mins, working_hours, grace_period_mins, color
       FROM public.shifts
       WHERE company_id = $1
       ORDER BY created_at ASC`,
      [companyId]
    );

    const assignmentsByShift = new Map<string, string[]>();
    await client.query('SAVEPOINT sp_shift_assigns');
    try {
      const saRes = await client.query<{ shift_id: string; employee_id: string; emp_code: string | null }>(
        `SELECT sa.shift_id, sa.employee_id::text AS employee_id, e.employee_id AS emp_code
         FROM public.shift_assignments sa
         LEFT JOIN public.employees e ON e.id = sa.employee_id
         WHERE sa.company_id = $1`,
        [companyId]
      );
      for (const r of saRes.rows) {
        const list = assignmentsByShift.get(r.shift_id) || [];
        if (r.employee_id) list.push(r.employee_id);
        if (r.emp_code) list.push(r.emp_code);
        assignmentsByShift.set(r.shift_id, list);
      }
      await client.query('RELEASE SAVEPOINT sp_shift_assigns');
    } catch {
      await client.query('ROLLBACK TO SAVEPOINT sp_shift_assigns');
    }

    const shifts: Array<ShiftRecord & { assignments?: string[] }> = shiftsRes.rows.map((r: any) => ({
      id: String(r.id),
      shiftName: String(r.shift_name || 'Shift'),
      startTime: String(r.start_time || '09:00').slice(0, 5),
      endTime: String(r.end_time || '18:00').slice(0, 5),
      breakDurationMins: Number(r.break_duration_mins ?? 0) || 0,
      workingHours: Number(r.working_hours ?? 8) || 8,
      gracePeriodMins: Number(r.grace_period_mins ?? 15) || 15,
      color: String(r.color || '#0E7490'),
      assignments: assignmentsByShift.get(String(r.id)) || [],
    }));

    return { timeZone, dayStartTime, holidays, weeklyOffDays, shifts };
  }

  private resolveShiftForEmployee(
    shifts: Array<ShiftRecord & { assignments?: string[] }>,
    employee: { id: string; employee_id: string; work_shift?: string | null }
  ): ShiftRecord {
    const empCode = String(employee.employee_id || '').trim().toLowerCase();
    const empUuid = String(employee.id || '').trim().toLowerCase();
    const ws = String(employee.work_shift || '').trim().toLowerCase();

    const byAssignment = shifts.find(
      (s) =>
        Array.isArray(s.assignments) &&
        s.assignments.some((id) => {
          const low = String(id).trim().toLowerCase();
          return low === empCode || low === empUuid;
        })
    );
    if (byAssignment) return byAssignment;

    if (ws) {
      const exact = shifts.find(
        (s) => s.id.toLowerCase() === ws || s.shiftName.trim().toLowerCase() === ws
      );
      if (exact) return exact;
      const partial = shifts.find(
        (s) => s.shiftName.toLowerCase().includes(ws) || ws.includes(s.shiftName.toLowerCase())
      );
      if (partial) return partial;
    }

    return (
      shifts[0] || {
        id: 'SH-DEFAULT',
        shiftName: 'General Shift (09:00 AM - 06:00 PM)',
        startTime: '09:00',
        endTime: '18:00',
        breakDurationMins: 60,
        workingHours: 8,
        gracePeriodMins: 40,
        color: '#0E7490',
      }
    );
  }

  private async loadEmployeeByBiometricCodeInTx(
    client: PoolClient,
    companyId: string,
    biometricCode: string
  ): Promise<EmployeeContextRow | null> {
    const res = await client.query<EmployeeContextRow>(
      `SELECT e.id, e.employee_id, e.first_name, e.last_name, e.designation,
              e.work_shift, e.attendance_method, e.status::text AS status,
              d.name AS department_name,
              COALESCE(m.allowed_punch_source, 'BOTH') AS allowed_punch_source,
              m.biometric_code
       FROM public.biometric_employee_mappings m
       JOIN public.employees e ON e.id = m.employee_id AND e.company_id = m.company_id
       LEFT JOIN public.departments d ON d.id = e.department_id
       WHERE m.company_id = $1
         AND m.is_active = TRUE
         AND m.biometric_code IS NOT NULL
         AND LOWER(TRIM(m.biometric_code)) = LOWER(TRIM($2))
       LIMIT 1`,
      [companyId, biometricCode]
    );
    return res.rows[0] || null;
  }

  private async loadEmployeeByIdInTx(
    client: PoolClient,
    companyId: string,
    employeeUuidOrCode: string
  ): Promise<EmployeeContextRow | null> {
    const res = await client.query<EmployeeContextRow>(
      `SELECT e.id, e.employee_id, e.first_name, e.last_name, e.designation,
              e.work_shift, e.attendance_method, e.status::text AS status,
              d.name AS department_name,
              COALESCE(m.allowed_punch_source, 'BOTH') AS allowed_punch_source,
              m.biometric_code
       FROM public.employees e
       LEFT JOIN public.departments d ON d.id = e.department_id
       LEFT JOIN public.biometric_employee_mappings m
         ON m.employee_id = e.id AND m.company_id = e.company_id AND m.is_active = TRUE
       WHERE e.company_id = $1
         AND (e.id::text = $2 OR LOWER(e.employee_id) = LOWER($2))
       LIMIT 1`,
      [companyId, employeeUuidOrCode.trim()]
    );
    return res.rows[0] || null;
  }

  /**
   * Checks whether payroll for (companyId, employeeId, shiftDate's year/month) is
   * already approved, locked, or paid (Answer #4 d).
   */
  private async isPayrollLockedForDateInTx(
    client: PoolClient,
    companyId: string,
    employeeUuid: string,
    shiftDate: string
  ): Promise<boolean> {
    const [yearStr, monthStr] = shiftDate.split('-');
    const payrollYear = Number(yearStr);
    const payrollMonth = Number(monthStr);
    if (!payrollYear || !payrollMonth) return false;

    await client.query('SAVEPOINT sp_payroll_lock_check');
    try {
      const runRes = await client.query<{ status: string }>(
        `SELECT status::text AS status
         FROM public.payroll_runs
         WHERE company_id = $1 AND payroll_year = $2 AND payroll_month = $3
           AND UPPER(status::text) IN ('PAID', 'APPROVED', 'LOCKED')
         LIMIT 1`,
        [companyId, payrollYear, payrollMonth]
      );
      if (runRes.rows.length > 0) {
        await client.query('RELEASE SAVEPOINT sp_payroll_lock_check');
        return true;
      }

      const recRes = await client.query<{ status: string }>(
        `SELECT status::text AS status
         FROM public.payroll_records
         WHERE company_id = $1 AND employee_id = $2
           AND payroll_year = $3 AND payroll_month = $4
           AND UPPER(status::text) IN ('PAID', 'APPROVED', 'LOCKED')
         LIMIT 1`,
        [companyId, employeeUuid, payrollYear, payrollMonth]
      );
      await client.query('RELEASE SAVEPOINT sp_payroll_lock_check');
      return recRes.rows.length > 0;
    } catch {
      await client.query('ROLLBACK TO SAVEPOINT sp_payroll_lock_check');
      return false;
    }
  }

  /**
   * Checks whether the date is an approved leave, company holiday, or company weekly off
   * (Answer #4 b — never overwrite silently; send to HR Review so worked days are preserved).
   */
  private async checkNonWorkingDayInTx(
    client: PoolClient,
    companyId: string,
    employeeUuid: string,
    shiftDate: string,
    existingRow: any | null,
    runtimeConfig: CompanyAttendanceRuntimeConfig
  ): Promise<{
    code: 'NON_WORKING_DAY_LEAVE' | 'NON_WORKING_DAY_HOLIDAY' | 'NON_WORKING_DAY_WEEK_OFF';
    reason: string;
  } | null> {
    const existingStatus = String(existingRow?.status || '').trim();
    if (existingStatus === 'On Leave') {
      return {
        code: 'NON_WORKING_DAY_LEAVE',
        reason: `Biometric punch on On Leave day (${shiftDate}) — requires HR review.`,
      };
    }
    if (existingStatus === 'Holiday') {
      return {
        code: 'NON_WORKING_DAY_HOLIDAY',
        reason: `Biometric punch on Holiday (${shiftDate}) — requires HR review.`,
      };
    }
    if (existingStatus === 'Week Off') {
      return {
        code: 'NON_WORKING_DAY_WEEK_OFF',
        reason: `Biometric punch on Week Off (${shiftDate}) — requires HR review.`,
      };
    }

    // Check approved leave_requests
    await client.query('SAVEPOINT sp_leave_check');
    try {
      const lvRes = await client.query<{ leave_type: string | null }>(
        `SELECT leave_type
         FROM public.leave_requests
         WHERE company_id = $1
           AND employee_id = $2
           AND status::text = 'Approved'
           AND start_date <= $3::date
           AND end_date >= $3::date
         LIMIT 1`,
        [companyId, employeeUuid, shiftDate]
      );
      await client.query('RELEASE SAVEPOINT sp_leave_check');
      if (lvRes.rows[0]) {
        const lt = lvRes.rows[0].leave_type || 'Approved Leave';
        return {
          code: 'NON_WORKING_DAY_LEAVE',
          reason: `Biometric punch on ${lt} (${shiftDate}) — requires HR review.`,
        };
      }
    } catch {
      await client.query('ROLLBACK TO SAVEPOINT sp_leave_check');
    }

    // Check company holiday calendar
    const holidayMatch = runtimeConfig.holidays.find((h) => h.date === shiftDate);
    if (holidayMatch) {
      return {
        code: 'NON_WORKING_DAY_HOLIDAY',
        reason: `Biometric punch on Holiday (${holidayMatch.name}) — requires HR review.`,
      };
    }

    // Check company weekly off days
    const dow = getDayOfWeekFromYmd(shiftDate);
    if (runtimeConfig.weeklyOffDays.includes(dow)) {
      const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
      return {
        code: 'NON_WORKING_DAY_WEEK_OFF',
        reason: `Biometric punch on Week Off (${dayNames[dow]}) — requires HR review.`,
      };
    }

    return null;
  }

  /**
   * Checks strict protection rules (Answer #4 a, c, d).
   * Returns a human-readable protection reason or null if editable.
   */
  private async checkProtectedAttendanceInTx(
    client: PoolClient,
    companyId: string,
    employeeUuid: string,
    shiftDate: string,
    existingRow: any | null
  ): Promise<string | null> {
    // (d) Paid / Approved / Locked payroll for this month
    const payrollLocked = await this.isPayrollLockedForDateInTx(client, companyId, employeeUuid, shiftDate);
    if (payrollLocked) {
      return `Protected: Payroll for ${shiftDate.slice(0, 7)} is already approved/paid.`;
    }

    if (!existingRow) return null;

    // (a) Manual HR correction / manual override
    const methodLow = String(existingRow.method || '').trim().toLowerCase();
    if (
      Boolean(existingRow.is_corrected) ||
      methodLow === 'manual' ||
      methodLow === 'manual punch' ||
      methodLow === 'manual correction' ||
      methodLow === 'manual override'
    ) {
      return 'Protected: Attendance record was manually corrected or entered by HR.';
    }

    // (c) Approved overtime on this attendance record
    if (String(existingRow.ot_status || '').trim().toLowerCase() === 'approved') {
      return 'Protected: Overtime for this attendance date is already approved.';
    }

    return null;
  }

  /**
   * Reconciles ALL valid Mobile + Biometric punches for (employee, shiftDate) into
   * ONE authoritative attendance_records row using the existing shift, grace, late,
   * break, and overtime calculation engines.
   */
  private async reconcileEmployeeShiftDateInTx(params: {
    client: PoolClient;
    companyId: string;
    employee: EmployeeContextRow;
    shiftDate: string;
    settings: CompanySyncSettingsRow;
    runtimeConfig: CompanyAttendanceRuntimeConfig;
    activePolicies: any[];
    extraCandidatePunch?: CandidateDayPunch;
    allowOverrideNonWorkingStatus?: boolean;
  }): Promise<{
    attendanceRecordId: string | null;
    doubleTapSkippedIds: string[];
    appliedBiometricIds: string[];
  }> {
    const {
      client,
      companyId,
      employee,
      shiftDate,
      settings,
      runtimeConfig,
      activePolicies,
      extraCandidatePunch,
    } = params;

    // Same transaction-scoped advisory lock key as mobile recordPunch
    await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
      `${employee.id}:${shiftDate}`,
    ]);

    const currentRes = await client.query(
      `SELECT *
       FROM public.attendance_records
       WHERE company_id = $1 AND employee_id = $2
         AND (shift_date = $3::date OR date = $3::date)
       ORDER BY
         CASE WHEN check_in IS NOT NULL AND check_out IS NULL THEN 0
              WHEN check_in IS NOT NULL THEN 1
              ELSE 2 END,
         check_in DESC NULLS LAST,
         updated_at DESC NULLS LAST
       LIMIT 1
       FOR UPDATE`,
      [companyId, employee.id, shiftDate]
    );
    const currentRow = currentRes.rows[0] || null;

    // 1. Gather all approved/processed biometric raw punches for (employee, shiftDate)
    const bioRes = await client.query<{ id: string; punch_time: Date | string }>(
      `SELECT id, punch_time
       FROM public.biometric_raw_punches
       WHERE company_id = $1
         AND employee_id = $2
         AND shift_date = $3::date
         AND processing_status IN ('PROCESSED', 'APPROVED', 'PENDING', 'SKIPPED_DOUBLE_TAP')
       ORDER BY punch_time ASC`,
      [companyId, employee.id, shiftDate]
    );

    const candidates: CandidateDayPunch[] = [];
    const seenBioIds = new Set<string>();
    for (const r of bioRes.rows) {
      const dt = r.punch_time instanceof Date ? r.punch_time : new Date(r.punch_time);
      if (!Number.isNaN(dt.getTime())) {
        seenBioIds.add(r.id);
        candidates.push({
          id: r.id,
          source: 'Biometric',
          punchRole: 'AUTO',
          instant: dt,
        });
      }
    }

    if (extraCandidatePunch && (!extraCandidatePunch.id || !seenBioIds.has(extraCandidatePunch.id))) {
      candidates.push(extraCandidatePunch);
    }

    // 2. Gather Mobile punch events for this attendance_record or shiftDate window
    const mobileEventsFound = { hasIn: false, hasOut: false };
    if (currentRow?.id) {
      await client.query('SAVEPOINT sp_load_mobile_events');
      try {
        const hasPunchSourceCol = await hasDatabaseColumn('attendance_punch_events', 'punch_source').catch(() => false);
        const evRes = await client.query<{
          id: string;
          punch_type: string;
          punched_at: Date | string;
          punch_source?: string | null;
        }>(
          hasPunchSourceCol
            ? `SELECT id, punch_type, COALESCE(location_timestamp, punched_at) AS punched_at, punch_source
               FROM public.attendance_punch_events
               WHERE company_id = $1
                 AND attendance_record_id = $2
                 AND COALESCE(punch_source, 'Mobile') = 'Mobile'
               ORDER BY COALESCE(location_timestamp, punched_at) ASC`
            : `SELECT id, punch_type, COALESCE(location_timestamp, punched_at) AS punched_at
               FROM public.attendance_punch_events
               WHERE company_id = $1
                 AND attendance_record_id = $2
               ORDER BY COALESCE(location_timestamp, punched_at) ASC`,
          [companyId, currentRow.id]
        );
        for (const ev of evRes.rows) {
          const dt = ev.punched_at instanceof Date ? ev.punched_at : new Date(ev.punched_at);
          if (Number.isNaN(dt.getTime())) continue;
          const role = String(ev.punch_type || '').toUpperCase() === 'OUT' ? 'OUT' : 'IN';
          if (role === 'IN') mobileEventsFound.hasIn = true;
          if (role === 'OUT') mobileEventsFound.hasOut = true;
          candidates.push({
            id: ev.id,
            source: 'Mobile',
            punchRole: role,
            instant: dt,
          });
        }
        await client.query('RELEASE SAVEPOINT sp_load_mobile_events');
      } catch {
        await client.query('ROLLBACK TO SAVEPOINT sp_load_mobile_events');
      }
    }

    // Fallback for legacy pre-066 mobile attendance_records that had no attendance_punch_events row
    if (currentRow) {
      const existingMethodLow = String(currentRow.method || '').trim().toLowerCase();
      const inSrcLow = String(currentRow.check_in_source || '').trim().toLowerCase();
      const outSrcLow = String(currentRow.check_out_source || '').trim().toLowerCase();
      const looksLikeLegacyMobileIn =
        !mobileEventsFound.hasIn &&
        currentRow.check_in &&
        (inSrcLow === 'mobile' || (!inSrcLow && !existingMethodLow.includes('biometric') && !existingMethodLow.includes('manual')));
      const looksLikeLegacyMobileOut =
        !mobileEventsFound.hasOut &&
        currentRow.check_out &&
        (outSrcLow === 'mobile' || (!outSrcLow && !existingMethodLow.includes('biometric') && !existingMethodLow.includes('manual')));

      if (looksLikeLegacyMobileIn) {
        const dt = currentRow.check_in instanceof Date ? currentRow.check_in : new Date(currentRow.check_in);
        if (!Number.isNaN(dt.getTime())) {
          candidates.push({ source: 'Mobile', punchRole: 'IN', instant: dt });
        }
      }
      if (looksLikeLegacyMobileOut) {
        const dt = currentRow.check_out instanceof Date ? currentRow.check_out : new Date(currentRow.check_out);
        if (!Number.isNaN(dt.getTime())) {
          candidates.push({ source: 'Mobile', punchRole: 'OUT', instant: dt });
        }
      }
    }

    const merged = computeMergedDayPunches({
      punches: candidates,
      doubleTapGapMinutes: Number(settings.double_tap_gap_minutes ?? 2),
    });

    if (!merged.checkIn) {
      return { attendanceRecordId: currentRow?.id || null, doubleTapSkippedIds: [], appliedBiometricIds: [] };
    }

    // Evaluate existing shift, late policy, break, and overtime rules!
    const assignedShift = this.resolveShiftForEmployee(runtimeConfig.shifts, employee);
    const effectivePolicy = resolveEffectiveLatePolicyForEmployee(
      activePolicies,
      {
        id: employee.id,
        employeeId: employee.employee_id,
        department: employee.department_name || undefined,
        designation: employee.designation || undefined,
        workShift: employee.work_shift || undefined,
      },
      assignedShift
    );
    const shiftWithPolicyGrace: ShiftRecord = {
      ...assignedShift,
      gracePeriodMins: effectivePolicy.graceTimeMinutes,
    };

    const shiftTimes = calculateShiftDateTimes(
      shiftDate,
      shiftWithPolicyGrace,
      180,
      effectivePolicy.graceTimeMinutes
    );

    const methodPolicy = resolveAuthoritativeEmployeeAttendanceMethod(employee as any);
    const isFlexibleOrTracking =
      methodPolicy.canonical === 'FLEXIBLE' || methodPolicy.canonical === 'TRACKING_FIELD';

    const checkInWall = toTimezoneWallClockDate(merged.checkIn, runtimeConfig.timeZone);
    const previousMonthlyLateCount = await countEmployeeMonthlyLateOccurrences(
      employee.id,
      shiftDate,
      client
    );
    const lateEval = evaluateCheckInPunctualityAndPenalty({
      checkInTime: checkInWall,
      shiftStartDateTime: shiftTimes.shiftStartDateTime,
      policy: effectivePolicy,
      previousMonthlyLateCount,
    });

    const finalStatus = isFlexibleOrTracking ? 'Present' : lateEval.status;
    const finalLateStatus = isFlexibleOrTracking ? 'On Time' : lateEval.lateStatus;
    const finalLateMins = isFlexibleOrTracking ? 0 : lateEval.lateDurationMinutes;

    let workingHours = 0;
    let calculatedOtHours = 0;
    let earlyCheckoutMinutes = 0;

    if (merged.checkOut) {
      const fallbackShiftHours = Number(assignedShift.workingHours) > 0 ? Number(assignedShift.workingHours) : 9;
      const otPolicyCtx = await loadBackendOvertimePolicyContext(
        client,
        employee,
        shiftDate,
        fallbackShiftHours
      );
      const shiftBreakMins = Math.max(0, Math.round(Number(assignedShift.breakDurationMins ?? 0) || 0));
      const sessionCutoff = computeOpenSessionCutoff({
        recordDateStr: shiftDate,
        assignedShift: shiftWithPolicyGrace,
        dayStartTime: runtimeConfig.dayStartTime,
        timeZone: runtimeConfig.timeZone,
      });
      const withinAuthorizedDay = merged.checkOut.getTime() < sessionCutoff.cutoffInstant.getTime();
      const sessionCalc = resolveOvernightAttendanceSession({
        attendanceDate: shiftDate,
        checkIn: merged.checkIn,
        checkOut: merged.checkOut,
        unpaidBreakMinutes: shiftBreakMins,
        deductBreakAlways: false,
        otThresholdHours: otPolicyCtx.paidWorkingHours,
        otEligibleAfterMinutes: otPolicyCtx.eligibilityMinutes,
        roundToNearest30Minutes: otPolicyCtx.roundToNearest30Minutes,
        otEligible: otPolicyCtx.eligible,
        enforceDailyOtCap: otPolicyCtx.enforceDailyOtCap,
        maxDailyOtHours: otPolicyCtx.maxDailyOtHours,
        maxSessionMinutes: withinAuthorizedDay ? 24 * 60 : undefined,
        timeZone: runtimeConfig.timeZone,
      });

      workingHours = sessionCalc.isValid
        ? sessionCalc.workingHours
        : Number(Math.max(0, (merged.checkOut.getTime() - merged.checkIn.getTime()) / 3_600_000).toFixed(2));
      calculatedOtHours = sessionCalc.isValid ? sessionCalc.otHours : 0;

      const checkOutWall = toTimezoneWallClockDate(merged.checkOut, runtimeConfig.timeZone);
      const earlyDiffMins = Math.floor(
        (shiftTimes.shiftEndDateTime.getTime() - checkOutWall.getTime()) / 60_000
      );
      earlyCheckoutMinutes = earlyDiffMins > 0 ? earlyDiffMins : 0;
    }

    const dbMethod =
      merged.hasMobilePunch && merged.hasBiometricPunch
        ? 'Biometric + Mobile'
        : merged.hasBiometricPunch
          ? 'Biometric'
          : currentRow?.method || 'Face Scan';

    const validShiftUuid = UUID_REGEX.test(String(assignedShift.id || ''))
      ? assignedShift.id
      : currentRow?.shift_id || null;

    let savedRow: any;
    if (!currentRow) {
      const ins = await client.query(
        `INSERT INTO public.attendance_records (
           employee_id, date, shift_id, shift_date, check_in, check_out,
           working_hours, status, late_status, late_duration_minutes,
           method, in_geofence, face_verified, early_checkout_minutes,
           calculated_ot_hours, check_in_source, check_out_source,
           check_out_provisional, notes, company_id
         ) VALUES (
           $1, $2::date, $3, $2::date, $4, $5,
           $6, $7, $8, $9,
           $10, TRUE, FALSE, $11,
           $12, $13, $14,
           $15, $16, $17
         )
         ON CONFLICT (employee_id, shift_id, shift_date)
         DO UPDATE SET
           check_in = EXCLUDED.check_in,
           check_out = EXCLUDED.check_out,
           working_hours = EXCLUDED.working_hours,
           status = EXCLUDED.status,
           late_status = EXCLUDED.late_status,
           late_duration_minutes = EXCLUDED.late_duration_minutes,
           method = EXCLUDED.method,
           early_checkout_minutes = EXCLUDED.early_checkout_minutes,
           calculated_ot_hours = EXCLUDED.calculated_ot_hours,
           check_in_source = EXCLUDED.check_in_source,
           check_out_source = EXCLUDED.check_out_source,
           check_out_provisional = EXCLUDED.check_out_provisional,
           updated_at = NOW()
         RETURNING *`,
        [
          employee.id,
          shiftDate,
          validShiftUuid,
          merged.checkIn.toISOString(),
          merged.checkOut ? merged.checkOut.toISOString() : null,
          workingHours,
          finalStatus,
          finalLateStatus,
          finalLateMins,
          dbMethod,
          earlyCheckoutMinutes,
          calculatedOtHours,
          merged.checkInSource,
          merged.checkOutSource,
          merged.checkOutProvisional,
          JSON.stringify({
            note: lateEval.notes || 'Synced from eSSL eTimeTrackLite',
            punchSource: dbMethod,
            checkInSource: merged.checkInSource,
            checkOutSource: merged.checkOutSource,
            checkOutProvisional: merged.checkOutProvisional,
          }),
          companyId,
        ]
      );
      savedRow = ins.rows[0];
    } else {
      // Preserve existing mobile photos, GPS addresses, coordinates, and tracking sessions!
      let nextNotes = currentRow.notes;
      try {
        const parsed =
          typeof currentRow.notes === 'string' && currentRow.notes.trim().startsWith('{')
            ? JSON.parse(currentRow.notes)
            : currentRow.notes
              ? { note: currentRow.notes }
              : {};
        nextNotes = JSON.stringify({
          ...parsed,
          punchSource: dbMethod,
          checkInSource: merged.checkInSource,
          checkOutSource: merged.checkOutSource,
          checkOutProvisional: merged.checkOutProvisional,
        });
      } catch {
        // Preserve original notes if unparseable
      }

      const upd = await client.query(
        `UPDATE public.attendance_records
         SET shift_id = COALESCE($2, shift_id),
             shift_date = $3::date,
             check_in = $4,
             check_out = $5,
             working_hours = $6,
             status = $7,
             late_status = $8,
             late_duration_minutes = $9,
             method = $10,
             early_checkout_minutes = $11,
             calculated_ot_hours = $12,
             check_in_source = $13,
             check_out_source = $14,
             check_out_provisional = $15,
             notes = COALESCE($16, notes),
             updated_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [
          currentRow.id,
          validShiftUuid,
          shiftDate,
          merged.checkIn.toISOString(),
          merged.checkOut ? merged.checkOut.toISOString() : null,
          workingHours,
          finalStatus,
          finalLateStatus,
          finalLateMins,
          dbMethod,
          earlyCheckoutMinutes,
          calculatedOtHours,
          merged.checkInSource,
          merged.checkOutSource,
          merged.checkOutProvisional,
          nextNotes,
        ]
      );
      savedRow = upd.rows[0];
    }

    // Update raw punch statuses for double-taps vs applied biometric punches
    if (merged.doubleTapSkippedIds.length > 0) {
      await client.query(
        `UPDATE public.biometric_raw_punches
         SET processing_status = 'SKIPPED_DOUBLE_TAP',
             status_reason = $2,
             attendance_record_id = $3,
             processed_at = NOW()
         WHERE company_id = $1 AND id = ANY($4::uuid[]) AND processing_status <> 'APPROVED'`,
        [
          companyId,
          `Accidental double-tap within ${Number(settings.double_tap_gap_minutes ?? 2)}-minute gap.`,
          savedRow?.id || null,
          merged.doubleTapSkippedIds,
        ]
      );
    }

    if (merged.appliedBiometricIds.length > 0) {
      await client.query(
        `UPDATE public.biometric_raw_punches
         SET processing_status = CASE WHEN processing_status = 'APPROVED' THEN 'APPROVED' ELSE 'PROCESSED' END,
             status_reason = CASE WHEN processing_status = 'APPROVED' THEN status_reason ELSE NULL END,
             attendance_record_id = $2,
             processed_at = NOW()
         WHERE company_id = $1 AND id = ANY($3::uuid[])`,
        [companyId, savedRow?.id || null, merged.appliedBiometricIds]
      );
    }

    return {
      attendanceRecordId: savedRow?.id || null,
      doubleTapSkippedIds: merged.doubleTapSkippedIds,
      appliedBiometricIds: merged.appliedBiometricIds,
    };
  }

  /**
   * Processes one raw biometric punch inside the tenant transaction.
   */
  private async processRawPunchInTx(params: {
    client: PoolClient;
    companyId: string;
    rawPunch: any;
    settings: CompanySyncSettingsRow;
    runtimeConfig: CompanyAttendanceRuntimeConfig;
    activePolicies: any[];
    bypassReviewChecks?: boolean;
  }): Promise<
    | 'PROCESSED'
    | 'UNMATCHED'
    | 'REVIEW_REQUIRED'
    | 'SKIPPED_PROTECTED'
    | 'SKIPPED_BEFORE_START_DATE'
    | 'SKIPPED_DOUBLE_TAP'
    | 'SKIPPED_EXEMPT'
  > {
    const {
      client,
      companyId,
      rawPunch,
      settings,
      runtimeConfig,
      activePolicies,
      bypassReviewChecks = false,
    } = params;

    const punchInstant =
      rawPunch.punch_time instanceof Date ? rawPunch.punch_time : new Date(rawPunch.punch_time);

    // 1. Lookup employee mapping
    const employee = rawPunch.employee_id
      ? await this.loadEmployeeByIdInTx(client, companyId, String(rawPunch.employee_id))
      : await this.loadEmployeeByBiometricCodeInTx(client, companyId, String(rawPunch.biometric_code));

    if (!employee) {
      // Compute default shift_date even when unmatched so HR sees which day it belongs to
      const fallbackShiftDate = resolveBiometricShiftDate({
        punchInstant,
        dayStartTime: runtimeConfig.dayStartTime,
        timeZone: runtimeConfig.timeZone,
      });
      await client.query(
        `UPDATE public.biometric_raw_punches
         SET processing_status = 'UNMATCHED',
             shift_date = $3::date,
             status_reason = 'Biometric code is not mapped to any HRMS employee.',
             processed_at = NOW()
         WHERE company_id = $1 AND id = $2`,
        [companyId, rawPunch.id, fallbackShiftDate]
      );
      return 'UNMATCHED';
    }

    // 2. Compute authoritative shift_date (handles night shifts & late-arriving punches)
    const assignedShift = this.resolveShiftForEmployee(runtimeConfig.shifts, employee);
    const shiftDate = resolveBiometricShiftDate({
      punchInstant,
      assignedShiftToday: assignedShift,
      assignedShiftYesterday: assignedShift,
      dayStartTime: runtimeConfig.dayStartTime,
      timeZone: runtimeConfig.timeZone,
    });

    // Attach employee_id + shift_date immediately
    await client.query(
      `UPDATE public.biometric_raw_punches
       SET employee_id = $3, shift_date = $4::date
       WHERE company_id = $1 AND id = $2`,
      [companyId, rawPunch.id, employee.id, shiftDate]
    );

    // 3. CEO / Exempt check
    const empMethod = resolveAuthoritativeEmployeeAttendanceMethod(employee as any);
    if (
      empMethod.canonical === 'EXEMPT' ||
      isCeoOrOwnerEmployee({
        employeeId: employee.employee_id,
        designation: employee.designation,
        department_name: employee.department_name,
      })
    ) {
      await client.query(
        `UPDATE public.biometric_raw_punches
         SET processing_status = 'SKIPPED_EXEMPT',
             status_reason = 'Employee is exempt from attendance tracking.',
             processed_at = NOW()
         WHERE company_id = $1 AND id = $2`,
        [companyId, rawPunch.id]
      );
      return 'SKIPPED_EXEMPT';
    }

    // 3b. For ADMS punches, check clock validity (future / invalid year / > 30 days old)
    if (!bypassReviewChecks && String(rawPunch.source || '').toLowerCase() === 'adms') {
      const localDate = normalizeDateStr(rawPunch.punch_local_date) || shiftDate;
      const clockEval = evaluateAdmsPunchClock(punchInstant, localDate);
      if (clockEval.flagged && clockEval.warningMessage) {
        await client.query(
          `UPDATE public.biometric_raw_punches
           SET processing_status = 'REVIEW_REQUIRED',
               status_reason = $3,
               processed_at = NOW()
           WHERE company_id = $1 AND id = $2`,
          [companyId, rawPunch.id, clockEval.warningMessage]
        );
        await client.query(
          `INSERT INTO public.attendance_source_reviews (
             company_id, employee_id, punch_source, punch_type, punch_time, shift_date,
             review_reason_code, review_reason, biometric_raw_punch_id, metadata
           ) VALUES ($1, $2, 'Biometric', $3, $4, $5::date, 'CHECK_MACHINE_CLOCK', $6, $7, $8::jsonb)
           ON CONFLICT (company_id, biometric_raw_punch_id) WHERE biometric_raw_punch_id IS NOT NULL
           DO NOTHING`,
          [
            companyId,
            employee.id,
            rawPunch.direction || 'AUTO',
            punchInstant.toISOString(),
            shiftDate,
            clockEval.warningMessage,
            rawPunch.id,
            JSON.stringify({
              sourceTable: rawPunch.source_table,
              sourceLogId: rawPunch.source_log_id,
              biometricCode: rawPunch.biometric_code,
              deviceId: rawPunch.device_id || null,
            }),
          ]
        );
        return 'REVIEW_REQUIRED';
      }
    }

    // 4. Company Sync Start Date guard (never touch historical attendance before sync_start_date)
    const syncStartDate = normalizeDateStr(settings.sync_start_date);
    if (!bypassReviewChecks && isBeforeSyncStartDate(shiftDate, syncStartDate)) {
      await client.query(
        `UPDATE public.biometric_raw_punches
         SET processing_status = 'SKIPPED_BEFORE_START_DATE',
             status_reason = $3,
             processed_at = NOW()
         WHERE company_id = $1 AND id = $2`,
        [
          companyId,
          rawPunch.id,
          `Skipped: Punch date (${shiftDate}) is before company sync start date (${syncStartDate}).`,
        ]
      );
      return 'SKIPPED_BEFORE_START_DATE';
    }

    // 5. Fetch existing attendance record for protection & non-working-day checks
    const existingRes = await client.query(
      `SELECT *
       FROM public.attendance_records
       WHERE company_id = $1 AND employee_id = $2
         AND (shift_date = $3::date OR date = $3::date)
       ORDER BY
         CASE WHEN check_in IS NOT NULL AND check_out IS NULL THEN 0
              WHEN check_in IS NOT NULL THEN 1
              ELSE 2 END,
         check_in DESC NULLS LAST,
         updated_at DESC NULLS LAST
       LIMIT 1`,
      [companyId, employee.id, shiftDate]
    );
    const existingRow = existingRes.rows[0] || null;

    // 6. Protected checks (a: manual correction, c: approved OT, d: locked/paid payroll)
    const protectedReason = await this.checkProtectedAttendanceInTx(
      client,
      companyId,
      employee.id,
      shiftDate,
      existingRow
    );
    if (protectedReason) {
      await client.query(
        `UPDATE public.biometric_raw_punches
         SET processing_status = 'SKIPPED_PROTECTED',
             status_reason = $3,
             attendance_record_id = $4,
             processed_at = NOW()
         WHERE company_id = $1 AND id = $2`,
        [companyId, rawPunch.id, protectedReason, existingRow?.id || null]
      );
      return 'SKIPPED_PROTECTED';
    }

    // 7. Employee allowed punch source check (MOBILE_ONLY receives Biometric -> HR Review)
    if (!bypassReviewChecks && employee.allowed_punch_source === 'MOBILE_ONLY') {
      const reason = `Disallowed source: ${employee.first_name || ''} ${employee.last_name || ''} (${employee.employee_id}) is set to Mobile only.`.trim();
      await client.query(
        `UPDATE public.biometric_raw_punches
         SET processing_status = 'REVIEW_REQUIRED',
             status_reason = $3,
             processed_at = NOW()
         WHERE company_id = $1 AND id = $2`,
        [companyId, rawPunch.id, reason]
      );
      await client.query(
        `INSERT INTO public.attendance_source_reviews (
           company_id, employee_id, punch_source, punch_type, punch_time, shift_date,
           review_reason_code, review_reason, biometric_raw_punch_id, metadata
         ) VALUES ($1, $2, 'Biometric', $3, $4, $5::date, 'SOURCE_NOT_ALLOWED', $6, $7, $8::jsonb)
         ON CONFLICT (company_id, biometric_raw_punch_id) WHERE biometric_raw_punch_id IS NOT NULL
         DO NOTHING`,
        [
          companyId,
          employee.id,
          rawPunch.direction || 'AUTO',
          punchInstant.toISOString(),
          shiftDate,
          reason,
          rawPunch.id,
          JSON.stringify({
            sourceTable: rawPunch.source_table,
            sourceLogId: rawPunch.source_log_id,
            biometricCode: rawPunch.biometric_code,
            deviceId: rawPunch.device_id || null,
          }),
        ]
      );
      return 'REVIEW_REQUIRED';
    }

    // 8. Non-working day check (On Leave, Holiday, Week Off -> HR Review so worked days aren't lost!)
    if (!bypassReviewChecks) {
      const nonWorking = await this.checkNonWorkingDayInTx(
        client,
        companyId,
        employee.id,
        shiftDate,
        existingRow,
        runtimeConfig
      );
      if (nonWorking) {
        await client.query(
          `UPDATE public.biometric_raw_punches
           SET processing_status = 'REVIEW_REQUIRED',
               status_reason = $3,
               processed_at = NOW()
           WHERE company_id = $1 AND id = $2`,
          [companyId, rawPunch.id, nonWorking.reason]
        );
        await client.query(
          `INSERT INTO public.attendance_source_reviews (
             company_id, employee_id, punch_source, punch_type, punch_time, shift_date,
             review_reason_code, review_reason, biometric_raw_punch_id, metadata
           ) VALUES ($1, $2, 'Biometric', $3, $4, $5::date, $6, $7, $8, $9::jsonb)
           ON CONFLICT (company_id, biometric_raw_punch_id) WHERE biometric_raw_punch_id IS NOT NULL
           DO NOTHING`,
          [
            companyId,
            employee.id,
            rawPunch.direction || 'AUTO',
            punchInstant.toISOString(),
            shiftDate,
            nonWorking.code,
            nonWorking.reason,
            rawPunch.id,
            JSON.stringify({
              sourceTable: rawPunch.source_table,
              sourceLogId: rawPunch.source_log_id,
              biometricCode: rawPunch.biometric_code,
              deviceId: rawPunch.device_id || null,
            }),
          ]
        );
        return 'REVIEW_REQUIRED';
      }
    }

    // 9. Reconcile into attendance_records via unified earliest-in / latest-out merge + shift/late/OT engine
    const recon = await this.reconcileEmployeeShiftDateInTx({
      client,
      companyId,
      employee,
      shiftDate,
      settings,
      runtimeConfig,
      activePolicies,
      extraCandidatePunch: {
        id: rawPunch.id,
        source: 'Biometric',
        punchRole: 'AUTO',
        instant: punchInstant,
      },
      allowOverrideNonWorkingStatus: bypassReviewChecks,
    });

    if (recon.doubleTapSkippedIds.includes(rawPunch.id)) {
      return 'SKIPPED_DOUBLE_TAP';
    }
    return 'PROCESSED';
  }

  /**
   * Batch ingestion endpoint handler: runs entirely inside ONE tenant-scoped
   * PostgreSQL transaction on ONE pooled client (strict RLS!).
   */
  async ingestBatch(params: {
    companyId: string;
    keyId: string;
    payload: BiometricBatchIngestInput;
  }): Promise<{
    received: number;
    inserted: number;
    duplicates: number;
    processed: number;
    unmatched: number;
    reviewRequired: number;
    skippedProtected: number;
    skippedBeforeStartDate: number;
    skippedDoubleTap: number;
    skippedExempt: number;
  }> {
    const { companyId, keyId, payload } = params;

    return runWithTenantContext(companyId, false, () =>
      withTenantTransaction(companyId, false, async (client) => {
        await client.query(
          `UPDATE public.biometric_sync_keys
           SET last_used_at = NOW()
           WHERE id = $1 AND company_id = $2`,
          [keyId, companyId]
        );

        const settings = await this.ensureCompanySyncSettingsInTx(client, companyId);
        if (!settings.is_enabled) {
          throw new BiometricSyncError(
            'eTimeTrackLite biometric sync is currently paused for this company.',
            403,
            'BIOMETRIC_SYNC_DISABLED'
          );
        }

        const runtimeConfig = await this.loadCompanyRuntimeConfigInTx(client, companyId);
        const activePolicies = await loadActiveLatePoliciesFromDb(client, companyId);

        const sourceName = String(payload.source || 'etimetracklite').trim() || 'etimetracklite';
        const insertedRows: any[] = [];
        let duplicates = 0;

        for (const item of payload.punches) {
          let parsed;
          try {
            parsed = parsePunchTimeAsiaKolkata(item.punchTime, runtimeConfig.timeZone);
          } catch (e: any) {
            throw new BiometricSyncError(
              `Invalid punchTime '${item.punchTime}' for log '${item.sourceTable}:${item.sourceLogId}': ${e?.message || 'parse error'}`,
              422,
              'INVALID_PUNCH_TIME'
            );
          }

          const ins = await client.query(
            `INSERT INTO public.biometric_raw_punches (
               company_id, source, source_table, source_log_id, biometric_code,
               punch_time, punch_local_date, direction, device_id, processing_status, raw_payload
             ) VALUES (
               $1, $2, $3, $4, $5,
               $6, $7::date, $8, $9, 'PENDING', $10::jsonb
             )
             ON CONFLICT (company_id, source, source_table, source_log_id) DO NOTHING
             RETURNING *`,
            [
              companyId,
              sourceName,
              item.sourceTable,
              item.sourceLogId,
              item.biometricCode,
              parsed.instant.toISOString(),
              parsed.localDateStr,
              item.direction || null,
              item.deviceId || null,
              JSON.stringify({
                sourceTable: item.sourceTable,
                sourceLogId: item.sourceLogId,
                biometricCode: item.biometricCode,
                punchTime: item.punchTime,
                direction: item.direction || null,
                deviceId: item.deviceId || null,
              }),
            ]
          );

          if (ins.rows[0]) {
            insertedRows.push(ins.rows[0]);
          } else {
            duplicates += 1;
          }
        }

        // Process newly inserted punches in strict chronological order so earliest-in / double-tap logic is deterministic
        insertedRows.sort((a, b) => new Date(a.punch_time).getTime() - new Date(b.punch_time).getTime());

        const counts = {
          received: payload.punches.length,
          inserted: insertedRows.length,
          duplicates,
          processed: 0,
          unmatched: 0,
          reviewRequired: 0,
          skippedProtected: 0,
          skippedBeforeStartDate: 0,
          skippedDoubleTap: 0,
          skippedExempt: 0,
        };

        for (const rawRow of insertedRows) {
          const outcome = await this.processRawPunchInTx({
            client,
            companyId,
            rawPunch: rawRow,
            settings,
            runtimeConfig,
            activePolicies,
          });
          if (outcome === 'PROCESSED') counts.processed += 1;
          else if (outcome === 'UNMATCHED') counts.unmatched += 1;
          else if (outcome === 'REVIEW_REQUIRED') counts.reviewRequired += 1;
          else if (outcome === 'SKIPPED_PROTECTED') counts.skippedProtected += 1;
          else if (outcome === 'SKIPPED_BEFORE_START_DATE') counts.skippedBeforeStartDate += 1;
          else if (outcome === 'SKIPPED_DOUBLE_TAP') counts.skippedDoubleTap += 1;
          else if (outcome === 'SKIPPED_EXEMPT') counts.skippedExempt += 1;
        }

        await client.query(
          `UPDATE public.biometric_sync_settings
           SET last_sync_at = NOW(),
               last_success_at = NOW(),
               last_source_type = COALESCE($2, last_source_type),
               last_batch_received = $3,
               last_batch_inserted = $4,
               last_batch_duplicates = $5,
               last_batch_unmatched = $6,
               last_batch_review = $7,
               last_batch_protected = $8,
               last_error = NULL,
               last_error_at = NULL,
               updated_at = NOW()
           WHERE company_id = $1`,
          [
            companyId,
            payload.sourceType || null,
            counts.received,
            counts.inserted,
            counts.duplicates,
            counts.unmatched,
            counts.reviewRequired,
            counts.skippedProtected,
          ]
        );

        return counts;
      })
    );
  }

  /**
   * Records a sanitized sync failure on biometric_sync_settings (never logs keys/secrets).
   */
  async recordSyncError(companyId: string, errorMessage: string): Promise<void> {
    const safeMsg = String(errorMessage || 'Sync failed').slice(0, 500);
    await runWithTenantContext(companyId, false, () =>
      withTenantTransaction(companyId, false, async (client) => {
        await this.ensureCompanySyncSettingsInTx(client, companyId);
        await client.query(
          `UPDATE public.biometric_sync_settings
           SET last_sync_at = NOW(),
               last_error = $2,
               last_error_at = NOW(),
               updated_at = NOW()
           WHERE company_id = $1`,
          [companyId, safeMsg]
        );
      })
    ).catch(() => {});
  }

  /**
   * Ping endpoint for Office PC Setup "Test Connection" button.
   */
  async pingWithSyncKey(companyId: string, keyId: string): Promise<{
    companyName: string;
    syncStartDate: string;
    doubleTapGapMinutes: number;
    isEnabled: boolean;
    serverTimeUtc: string;
    serverTimeIst: string;
  }> {
    return runWithTenantContext(companyId, false, () =>
      withTenantTransaction(companyId, false, async (client) => {
        await client.query(
          `UPDATE public.biometric_sync_keys SET last_used_at = NOW() WHERE id = $1 AND company_id = $2`,
          [keyId, companyId]
        );
        const settings = await this.ensureCompanySyncSettingsInTx(client, companyId);
        let companyName = 'BUSINZ Workspace';
        await client.query('SAVEPOINT sp_company_name');
        try {
          const cRes = await client.query<{ name: string | null }>(
            `SELECT COALESCE(display_name, company_name) AS name FROM public.companies WHERE id = $1 LIMIT 1`,
            [companyId]
          );
          if (cRes.rows[0]?.name) companyName = cRes.rows[0].name;
          await client.query('RELEASE SAVEPOINT sp_company_name');
        } catch {
          await client.query('ROLLBACK TO SAVEPOINT sp_company_name');
        }
        const now = new Date();
        const wall = toTimezoneWallClockDate(now, DEFAULT_ATTENDANCE_TIMEZONE);
        const pad = (n: number) => String(n).padStart(2, '0');
        const istStr = `${wall.getFullYear()}-${pad(wall.getMonth() + 1)}-${pad(wall.getDate())} ${pad(wall.getHours())}:${pad(wall.getMinutes())}:${pad(wall.getSeconds())} IST`;
        return {
          companyName,
          syncStartDate: normalizeDateStr(settings.sync_start_date),
          doubleTapGapMinutes: Number(settings.double_tap_gap_minutes ?? 2),
          isEnabled: Boolean(settings.is_enabled),
          serverTimeUtc: now.toISOString(),
          serverTimeIst: istStr,
        };
      })
    );
  }

  // --------------------------------------------------------------------------
  // HR / CEO MANAGEMENT APIs (JWT-authenticated inside tenant context)
  // --------------------------------------------------------------------------

  async getOverview(companyId: string): Promise<{
    activeKey: {
      id: string;
      keyPrefix: string;
      label: string;
      createdBy: string | null;
      createdAt: string;
      lastUsedAt: string | null;
    } | null;
    settings: {
      syncStartDate: string;
      doubleTapGapMinutes: number;
      isEnabled: boolean;
      lastSyncAt: string | null;
      lastSuccessAt: string | null;
      lastSourceType: string | null;
      lastBatchReceived: number;
      lastBatchInserted: number;
      lastBatchDuplicates: number;
      lastBatchUnmatched: number;
      lastBatchReview: number;
      lastBatchProtected: number;
      lastError: string | null;
      lastErrorAt: string | null;
    };
    counts: {
      mappedEmployees: number;
      totalActiveEmployees: number;
      unmatchedPunches: number;
      unmatchedCodes: number;
      pendingReviews: number;
      skippedProtected: number;
      skippedBeforeStartDate: number;
      totalProcessedPunches: number;
    };
  }> {
    return runWithTenantContext(companyId, false, () =>
      withTenantTransaction(companyId, false, async (client) => {
        const settings = await this.ensureCompanySyncSettingsInTx(client, companyId);

        const keyRes = await client.query<any>(
          `SELECT id, key_prefix, label, created_by, created_at, last_used_at
           FROM public.biometric_sync_keys
           WHERE company_id = $1 AND is_active = TRUE AND revoked_at IS NULL
           ORDER BY created_at DESC
           LIMIT 1`,
          [companyId]
        );
        const k = keyRes.rows[0] || null;

        const empStats = await client.query<{ total_active: string; mapped_count: string }>(
          `SELECT
             COUNT(e.id)::text AS total_active,
             COUNT(m.id) FILTER (WHERE m.biometric_code IS NOT NULL AND TRIM(m.biometric_code) <> '')::text AS mapped_count
           FROM public.employees e
           LEFT JOIN public.biometric_employee_mappings m
             ON m.employee_id = e.id AND m.company_id = e.company_id AND m.is_active = TRUE
           WHERE e.company_id = $1
             AND LOWER(COALESCE(e.status::text, 'active')) = 'active'`,
          [companyId]
        );
        const punchStats = await client.query<{
          unmatched_punches: string;
          unmatched_codes: string;
          skipped_protected: string;
          skipped_before_start: string;
          total_processed: string;
        }>(
          `SELECT
             COUNT(*) FILTER (WHERE processing_status = 'UNMATCHED')::text AS unmatched_punches,
             COUNT(DISTINCT LOWER(TRIM(biometric_code))) FILTER (WHERE processing_status = 'UNMATCHED')::text AS unmatched_codes,
             COUNT(*) FILTER (WHERE processing_status = 'SKIPPED_PROTECTED')::text AS skipped_protected,
             COUNT(*) FILTER (WHERE processing_status = 'SKIPPED_BEFORE_START_DATE')::text AS skipped_before_start,
             COUNT(*) FILTER (WHERE processing_status IN ('PROCESSED', 'APPROVED'))::text AS total_processed
           FROM public.biometric_raw_punches
           WHERE company_id = $1`,
          [companyId]
        );
        const reviewStats = await client.query<{ pending_reviews: string }>(
          `SELECT COUNT(*)::text AS pending_reviews
           FROM public.attendance_source_reviews
           WHERE company_id = $1 AND status = 'PENDING'`,
          [companyId]
        );

        return {
          activeKey: k
            ? {
                id: k.id,
                keyPrefix: k.key_prefix,
                label: k.label,
                createdBy: k.created_by || null,
                createdAt: toIsoOrNull(k.created_at) || '',
                lastUsedAt: toIsoOrNull(k.last_used_at),
              }
            : null,
          settings: {
            syncStartDate: normalizeDateStr(settings.sync_start_date),
            doubleTapGapMinutes: Number(settings.double_tap_gap_minutes ?? 2),
            isEnabled: Boolean(settings.is_enabled),
            lastSyncAt: toIsoOrNull(settings.last_sync_at),
            lastSuccessAt: toIsoOrNull(settings.last_success_at),
            lastSourceType: settings.last_source_type || null,
            lastBatchReceived: Number(settings.last_batch_received || 0),
            lastBatchInserted: Number(settings.last_batch_inserted || 0),
            lastBatchDuplicates: Number(settings.last_batch_duplicates || 0),
            lastBatchUnmatched: Number(settings.last_batch_unmatched || 0),
            lastBatchReview: Number(settings.last_batch_review || 0),
            lastBatchProtected: Number(settings.last_batch_protected || 0),
            lastError: settings.last_error || null,
            lastErrorAt: toIsoOrNull(settings.last_error_at),
          },
          counts: {
            mappedEmployees: Number(empStats.rows[0]?.mapped_count || 0),
            totalActiveEmployees: Number(empStats.rows[0]?.total_active || 0),
            unmatchedPunches: Number(punchStats.rows[0]?.unmatched_punches || 0),
            unmatchedCodes: Number(punchStats.rows[0]?.unmatched_codes || 0),
            pendingReviews: Number(reviewStats.rows[0]?.pending_reviews || 0),
            skippedProtected: Number(punchStats.rows[0]?.skipped_protected || 0),
            skippedBeforeStartDate: Number(punchStats.rows[0]?.skipped_before_start || 0),
            totalProcessedPunches: Number(punchStats.rows[0]?.total_processed || 0),
          },
        };
      })
    );
  }

  /**
   * Generates a new >=32-byte sync key (or rotates an existing one).
   * Plaintext is returned ONCE and NEVER persisted.
   */
  async generateOrRotateKey(
    companyId: string,
    actor: string,
    label = 'eTimeTrackLite Office Sync'
  ): Promise<{
    id: string;
    apiKey: string;
    keyPrefix: string;
    label: string;
    createdAt: string;
  }> {
    const generated = generateBiometricSyncSecretKey();

    return runWithTenantContext(companyId, false, () =>
      withTenantTransaction(companyId, false, async (client) => {
        await this.ensureCompanySyncSettingsInTx(client, companyId);

        // Revoke any previous active key for this company (enforces 1 active key/company)
        await client.query(
          `UPDATE public.biometric_sync_keys
           SET is_active = FALSE, revoked_at = NOW(), revoked_by = $2
           WHERE company_id = $1 AND is_active = TRUE`,
          [companyId, actor]
        );

        const ins = await client.query<any>(
          `INSERT INTO public.biometric_sync_keys (
             company_id, key_hash, key_prefix, label, is_active, created_by
           ) VALUES ($1, $2, $3, $4, TRUE, $5)
           RETURNING id, key_prefix, label, created_at`,
          [companyId, generated.keyHash, generated.keyPrefix, label, actor]
        );

        return {
          id: ins.rows[0].id,
          apiKey: generated.rawKey,
          keyPrefix: ins.rows[0].key_prefix,
          label: ins.rows[0].label,
          createdAt: toIsoOrNull(ins.rows[0].created_at) || new Date().toISOString(),
        };
      })
    );
  }

  async revokeActiveKey(companyId: string, actor: string): Promise<{ revokedCount: number }> {
    return runWithTenantContext(companyId, false, () =>
      withTenantTransaction(companyId, false, async (client) => {
        const res = await client.query(
          `UPDATE public.biometric_sync_keys
           SET is_active = FALSE, revoked_at = NOW(), revoked_by = $2
           WHERE company_id = $1 AND is_active = TRUE
           RETURNING id`,
          [companyId, actor]
        );
        return { revokedCount: res.rowCount || 0 };
      })
    );
  }

  async updateSettings(
    companyId: string,
    patch: BiometricSyncSettingsUpdateInput,
    actor: string
  ): Promise<{
    syncStartDate: string;
    doubleTapGapMinutes: number;
    isEnabled: boolean;
  }> {
    return runWithTenantContext(companyId, false, () =>
      withTenantTransaction(companyId, false, async (client) => {
        const existing = await this.ensureCompanySyncSettingsInTx(client, companyId);
        const nextStart = patch.syncStartDate ?? normalizeDateStr(existing.sync_start_date);
        const nextGap = patch.doubleTapGapMinutes ?? Number(existing.double_tap_gap_minutes ?? 2);
        const nextEnabled = patch.isEnabled ?? Boolean(existing.is_enabled);

        const upd = await client.query<CompanySyncSettingsRow>(
          `UPDATE public.biometric_sync_settings
           SET sync_start_date = $2::date,
               double_tap_gap_minutes = $3,
               is_enabled = $4,
               updated_by = $5,
               updated_at = NOW()
           WHERE company_id = $1
           RETURNING *`,
          [companyId, nextStart, nextGap, nextEnabled, actor]
        );
        return {
          syncStartDate: normalizeDateStr(upd.rows[0].sync_start_date),
          doubleTapGapMinutes: Number(upd.rows[0].double_tap_gap_minutes),
          isEnabled: Boolean(upd.rows[0].is_enabled),
        };
      })
    );
  }

  async listEmployeeMappings(companyId: string): Promise<{
    employees: Array<{
      id: string;
      employeeCode: string;
      fullName: string;
      department: string;
      designation: string;
      attendanceMethod: string;
      biometricCode: string | null;
      allowedPunchSource: AllowedPunchSource;
      updatedAt: string | null;
    }>;
    unmatchedCodes: Array<{
      biometricCode: string;
      punchCount: number;
      firstPunchAt: string;
      lastPunchAt: string;
      deviceId: string | null;
    }>;
  }> {
    return runWithTenantContext(companyId, false, () =>
      withTenantTransaction(companyId, false, async (client) => {
        const empRes = await client.query<any>(
          `SELECT e.id, e.employee_id, e.first_name, e.last_name,
                  COALESCE(d.name, '') AS department_name,
                  COALESCE(e.designation, '') AS designation,
                  COALESCE(e.attendance_method, 'Face Attendance') AS attendance_method,
                  m.biometric_code,
                  COALESCE(m.allowed_punch_source, 'BOTH') AS allowed_punch_source,
                  m.updated_at AS mapping_updated_at
           FROM public.employees e
           LEFT JOIN public.departments d ON d.id = e.department_id
           LEFT JOIN public.biometric_employee_mappings m
             ON m.employee_id = e.id AND m.company_id = e.company_id AND m.is_active = TRUE
           WHERE e.company_id = $1
             AND LOWER(COALESCE(e.status::text, 'active')) = 'active'
           ORDER BY e.employee_id ASC, e.first_name ASC`,
          [companyId]
        );
        const unmatchedRes = await client.query<any>(
          `SELECT TRIM(biometric_code) AS biometric_code,
                  COUNT(*)::int AS punch_count,
                  MIN(punch_time) AS first_punch_at,
                  MAX(punch_time) AS last_punch_at,
                  MAX(device_id) AS device_id
           FROM public.biometric_raw_punches
           WHERE company_id = $1 AND processing_status = 'UNMATCHED'
           GROUP BY LOWER(TRIM(biometric_code)), TRIM(biometric_code)
           ORDER BY MAX(punch_time) DESC`,
          [companyId]
        );

        return {
          employees: empRes.rows.map((r: any) => ({
            id: r.id,
            employeeCode: r.employee_id,
            fullName: `${r.first_name || ''} ${r.last_name || ''}`.trim() || r.employee_id,
            department: r.department_name || '',
            designation: r.designation || '',
            attendanceMethod: r.attendance_method || 'Face Attendance',
            biometricCode: r.biometric_code || null,
            allowedPunchSource: (r.allowed_punch_source || 'BOTH') as AllowedPunchSource,
            updatedAt: toIsoOrNull(r.mapping_updated_at),
          })),
          unmatchedCodes: unmatchedRes.rows.map((r: any) => ({
            biometricCode: r.biometric_code,
            punchCount: Number(r.punch_count || 0),
            firstPunchAt: toIsoOrNull(r.first_punch_at) || '',
            lastPunchAt: toIsoOrNull(r.last_punch_at) || '',
            deviceId: r.device_id || null,
          })),
        };
      })
    );
  }

  /**
   * Upserts employee biometric code and/or allowed punch source, and immediately
   * reprocesses any pending UNMATCHED raw punches for that biometric code!
   */
  async upsertEmployeeMapping(params: {
    companyId: string;
    employeeIdOrCode: string;
    input: BiometricEmployeeMappingInput;
    actor: string;
  }): Promise<{
    employeeId: string;
    employeeCode: string;
    biometricCode: string | null;
    allowedPunchSource: AllowedPunchSource;
    reprocessed: {
      total: number;
      processed: number;
      reviewRequired: number;
      skippedProtected: number;
      skippedBeforeStartDate: number;
      skippedDoubleTap: number;
    };
  }> {
    const { companyId, employeeIdOrCode, input, actor } = params;

    return runWithTenantContext(companyId, false, () =>
      withTenantTransaction(companyId, false, async (client) => {
        const emp = await this.loadEmployeeByIdInTx(client, companyId, employeeIdOrCode);
        if (!emp) {
          throw new BiometricSyncError(`Employee '${employeeIdOrCode}' not found.`, 404, 'EMPLOYEE_NOT_FOUND');
        }

        const existingMapRes = await client.query<{
          biometric_code: string | null;
          allowed_punch_source: AllowedPunchSource;
        }>(
          `SELECT biometric_code, allowed_punch_source
           FROM public.biometric_employee_mappings
           WHERE company_id = $1 AND employee_id = $2
           LIMIT 1`,
          [companyId, emp.id]
        );
        const existingMap = existingMapRes.rows[0] || null;

        const nextCode =
          input.biometricCode !== undefined ? input.biometricCode : existingMap?.biometric_code ?? null;
        const nextSource: AllowedPunchSource =
          input.allowedPunchSource !== undefined
            ? input.allowedPunchSource
            : existingMap?.allowed_punch_source || 'BOTH';

        // Check duplicate biometric code conflict on another employee
        if (nextCode) {
          const conflictRes = await client.query<{ employee_id: string; emp_code: string }>(
            `SELECT m.employee_id, e.employee_id AS emp_code
             FROM public.biometric_employee_mappings m
             JOIN public.employees e ON e.id = m.employee_id
             WHERE m.company_id = $1
               AND m.is_active = TRUE
               AND m.employee_id <> $2
               AND m.biometric_code IS NOT NULL
               AND LOWER(TRIM(m.biometric_code)) = LOWER(TRIM($3))
             LIMIT 1`,
            [companyId, emp.id, nextCode]
          );
          if (conflictRes.rows[0]) {
            throw new BiometricSyncError(
              `Biometric code '${nextCode}' is already mapped to employee ${conflictRes.rows[0].emp_code}.`,
              409,
              'BIOMETRIC_CODE_ALREADY_MAPPED'
            );
          }
        }

        await client.query(
          `INSERT INTO public.biometric_employee_mappings (
             company_id, employee_id, biometric_code, allowed_punch_source, is_active, updated_by
           ) VALUES ($1, $2, $3, $4, TRUE, $5)
           ON CONFLICT (company_id, employee_id)
           DO UPDATE SET
             biometric_code = EXCLUDED.biometric_code,
             allowed_punch_source = EXCLUDED.allowed_punch_source,
             is_active = TRUE,
             updated_by = EXCLUDED.updated_by,
             updated_at = NOW()`,
          [companyId, emp.id, nextCode, nextSource, actor]
        );

        const reprocessed = {
          total: 0,
          processed: 0,
          reviewRequired: 0,
          skippedProtected: 0,
          skippedBeforeStartDate: 0,
          skippedDoubleTap: 0,
        };

        if (nextCode) {
          const pendingRes = await client.query<any>(
            `SELECT *
             FROM public.biometric_raw_punches
             WHERE company_id = $1
               AND processing_status = 'UNMATCHED'
               AND LOWER(TRIM(biometric_code)) = LOWER(TRIM($2))
             ORDER BY punch_time ASC`,
            [companyId, nextCode]
          );

          if (pendingRes.rows.length > 0) {
            const settings = await this.ensureCompanySyncSettingsInTx(client, companyId);
            const runtimeConfig = await this.loadCompanyRuntimeConfigInTx(client, companyId);
            const activePolicies = await loadActiveLatePoliciesFromDb(client, companyId);

            reprocessed.total = pendingRes.rows.length;
            for (const rawRow of pendingRes.rows) {
              const outcome = await this.processRawPunchInTx({
                client,
                companyId,
                rawPunch: rawRow,
                settings,
                runtimeConfig,
                activePolicies,
              });
              if (outcome === 'PROCESSED') reprocessed.processed += 1;
              else if (outcome === 'REVIEW_REQUIRED') reprocessed.reviewRequired += 1;
              else if (outcome === 'SKIPPED_PROTECTED') reprocessed.skippedProtected += 1;
              else if (outcome === 'SKIPPED_BEFORE_START_DATE') reprocessed.skippedBeforeStartDate += 1;
              else if (outcome === 'SKIPPED_DOUBLE_TAP') reprocessed.skippedDoubleTap += 1;
            }
          }
        }

        return {
          employeeId: emp.id,
          employeeCode: emp.employee_id,
          biometricCode: nextCode,
          allowedPunchSource: nextSource,
          reprocessed,
        };
      })
    );
  }

  async reprocessAllUnmatched(companyId: string): Promise<{
    total: number;
    processed: number;
    stillUnmatched: number;
    reviewRequired: number;
    skippedProtected: number;
    skippedBeforeStartDate: number;
  }> {
    return runWithTenantContext(companyId, false, () =>
      withTenantTransaction(companyId, false, async (client) => {
        const pendingRes = await client.query<any>(
          `SELECT *
           FROM public.biometric_raw_punches
           WHERE company_id = $1 AND processing_status = 'UNMATCHED'
           ORDER BY punch_time ASC`,
          [companyId]
        );
        const summary = {
          total: pendingRes.rows.length,
          processed: 0,
          stillUnmatched: 0,
          reviewRequired: 0,
          skippedProtected: 0,
          skippedBeforeStartDate: 0,
        };
        if (pendingRes.rows.length === 0) return summary;

        const settings = await this.ensureCompanySyncSettingsInTx(client, companyId);
        const runtimeConfig = await this.loadCompanyRuntimeConfigInTx(client, companyId);
        const activePolicies = await loadActiveLatePoliciesFromDb(client, companyId);

        for (const rawRow of pendingRes.rows) {
          const outcome = await this.processRawPunchInTx({
            client,
            companyId,
            rawPunch: rawRow,
            settings,
            runtimeConfig,
            activePolicies,
          });
          if (outcome === 'PROCESSED') summary.processed += 1;
          else if (outcome === 'UNMATCHED') summary.stillUnmatched += 1;
          else if (outcome === 'REVIEW_REQUIRED') summary.reviewRequired += 1;
          else if (outcome === 'SKIPPED_PROTECTED') summary.skippedProtected += 1;
          else if (outcome === 'SKIPPED_BEFORE_START_DATE') summary.skippedBeforeStartDate += 1;
        }
        return summary;
      })
    );
  }

  /**
   * Read-only Auto-Match preview for all active employees in `companyId`.
   * Suggests trailing numeric code without leading zeros (e.g., 12 = VRM-012).
   * Never overwrites existing mappings, never guesses on conflicts, never changes employee codes.
   */
  async previewAutoMatchMappings(companyId: string): Promise<AutoMatchPreviewResult> {
    return runWithTenantContext(companyId, false, () =>
      withTenantTransaction(companyId, false, async (client) => {
        const empRes = await client.query<any>(
          `SELECT e.id, e.employee_id, e.first_name, e.last_name, e.designation,
                  COALESCE(d.name, '') AS department_name,
                  COALESCE(e.attendance_method, 'Face Attendance') AS attendance_method,
                  m.biometric_code
           FROM public.employees e
           LEFT JOIN public.departments d ON d.id = e.department_id
           LEFT JOIN public.biometric_employee_mappings m
             ON m.employee_id = e.id AND m.company_id = e.company_id AND m.is_active = TRUE
           WHERE e.company_id = $1
             AND LOWER(COALESCE(e.status::text, 'active')) = 'active'
           ORDER BY e.employee_id ASC, e.first_name ASC`,
          [companyId]
        );

        const unmatchedRes = await client.query<{ code_lower: string; cnt: string }>(
          `SELECT LOWER(TRIM(biometric_code)) AS code_lower, COUNT(*)::text AS cnt
           FROM public.biometric_raw_punches
           WHERE company_id = $1 AND processing_status = 'UNMATCHED'
           GROUP BY LOWER(TRIM(biometric_code))`,
          [companyId]
        );
        const unmatchedCounts = new Map<string, number>();
        for (const r of unmatchedRes.rows) {
          unmatchedCounts.set(r.code_lower, Number(r.cnt || 0));
        }

        const candidates = empRes.rows.map((r: any) => {
          const methodPolicy = resolveAuthoritativeEmployeeAttendanceMethod(r);
          const isExempt =
            methodPolicy.canonical === 'EXEMPT' ||
            isCeoOrOwnerEmployee({
              employeeId: r.employee_id,
              designation: r.designation,
              department_name: r.department_name,
            });
          return {
            employeeId: r.id,
            employeeCode: r.employee_id,
            fullName: `${r.first_name || ''} ${r.last_name || ''}`.trim() || r.employee_id,
            department: r.department_name || '',
            isExempt,
            existingBiometricCode: r.biometric_code || null,
          };
        });

        return buildBiometricAutoMatchPreview(candidates, unmatchedCounts);
      })
    );
  }

  /**
   * Saves HR-confirmed Auto-Match mappings strictly into `biometric_employee_mappings`.
   * - NEVER overwrites an employee's existing non-empty biometric_code.
   * - NEVER assigns a biometric_code already owned by another employee.
   * - NEVER modifies `public.employees`.
   * - Auto-reprocesses pending UNMATCHED punches for all newly mapped codes.
   */
  async applyAutoMatchMappings(params: {
    companyId: string;
    mappings: Array<{ employeeId: string; biometricCode: string }>;
    actor: string;
  }): Promise<{
    applied: number;
    skippedAlreadyMapped: number;
    skippedCodeInUse: number;
    skippedNotFound: number;
    reprocessed: {
      total: number;
      processed: number;
      reviewRequired: number;
      skippedProtected: number;
      skippedBeforeStartDate: number;
      skippedDoubleTap: number;
    };
  }> {
    const { companyId, mappings, actor } = params;

    return runWithTenantContext(companyId, false, () =>
      withTenantTransaction(companyId, false, async (client) => {
        // Load all currently assigned active biometric codes & employee mappings in this company
        const existingMapsRes = await client.query<{
          employee_id: string;
          biometric_code: string | null;
          allowed_punch_source: AllowedPunchSource;
        }>(
          `SELECT employee_id, biometric_code, allowed_punch_source
           FROM public.biometric_employee_mappings
           WHERE company_id = $1 AND is_active = TRUE`,
          [companyId]
        );

        const existingEmpHasCode = new Set<string>();
        const existingSourceByEmp = new Map<string, AllowedPunchSource>();
        const takenCodesLower = new Set<string>();
        for (const r of existingMapsRes.rows) {
          existingSourceByEmp.set(r.employee_id, r.allowed_punch_source || 'BOTH');
          const c = String(r.biometric_code || '').trim();
          if (c) {
            existingEmpHasCode.add(r.employee_id);
            takenCodesLower.add(c.toLowerCase());
          }
        }

        const activeEmpsRes = await client.query<{ id: string; employee_id: string }>(
          `SELECT id, employee_id
           FROM public.employees
           WHERE company_id = $1
             AND LOWER(COALESCE(status::text, 'active')) = 'active'`,
          [companyId]
        );
        const activeEmpUuidByKey = new Map<string, string>();
        for (const e of activeEmpsRes.rows) {
          activeEmpUuidByKey.set(e.id, e.id);
          activeEmpUuidByKey.set(String(e.employee_id || '').trim().toLowerCase(), e.id);
        }

        let applied = 0;
        let skippedAlreadyMapped = 0;
        let skippedCodeInUse = 0;
        let skippedNotFound = 0;
        const newlyMappedCodesLower: string[] = [];

        for (const item of mappings) {
          const empKey = String(item.employeeId || '').trim();
          const empUuid = activeEmpUuidByKey.get(empKey) || activeEmpUuidByKey.get(empKey.toLowerCase());
          if (!empUuid) {
            skippedNotFound += 1;
            continue;
          }

          // Strict protection: NEVER overwrite an existing mapping!
          if (existingEmpHasCode.has(empUuid)) {
            skippedAlreadyMapped += 1;
            continue;
          }

          const cleanCode = String(item.biometricCode || '').trim().slice(0, 64);
          if (!cleanCode) continue;
          const codeLow = cleanCode.toLowerCase();

          // Strict uniqueness: NEVER assign a code already taken by another employee or earlier row in this batch!
          if (takenCodesLower.has(codeLow)) {
            skippedCodeInUse += 1;
            continue;
          }

          const preservedSource = existingSourceByEmp.get(empUuid) || 'BOTH';
          await client.query(
            `INSERT INTO public.biometric_employee_mappings (
               company_id, employee_id, biometric_code, allowed_punch_source, is_active, updated_by
             ) VALUES ($1, $2, $3, $4, TRUE, $5)
             ON CONFLICT (company_id, employee_id)
             DO UPDATE SET
               biometric_code = CASE
                 WHEN public.biometric_employee_mappings.biometric_code IS NULL
                   OR TRIM(public.biometric_employee_mappings.biometric_code) = ''
                 THEN EXCLUDED.biometric_code
                 ELSE public.biometric_employee_mappings.biometric_code
               END,
               is_active = TRUE,
               updated_by = EXCLUDED.updated_by,
               updated_at = NOW()`,
            [companyId, empUuid, cleanCode, preservedSource, actor]
          );

          existingEmpHasCode.add(empUuid);
          takenCodesLower.add(codeLow);
          newlyMappedCodesLower.push(codeLow);
          applied += 1;
        }

        const reprocessed = {
          total: 0,
          processed: 0,
          reviewRequired: 0,
          skippedProtected: 0,
          skippedBeforeStartDate: 0,
          skippedDoubleTap: 0,
        };

        if (newlyMappedCodesLower.length > 0) {
          const pendingRes = await client.query<any>(
            `SELECT *
             FROM public.biometric_raw_punches
             WHERE company_id = $1
               AND processing_status = 'UNMATCHED'
               AND LOWER(TRIM(biometric_code)) = ANY($2::text[])
             ORDER BY punch_time ASC`,
            [companyId, newlyMappedCodesLower]
          );

          if (pendingRes.rows.length > 0) {
            const settings = await this.ensureCompanySyncSettingsInTx(client, companyId);
            const runtimeConfig = await this.loadCompanyRuntimeConfigInTx(client, companyId);
            const activePolicies = await loadActiveLatePoliciesFromDb(client, companyId);

            reprocessed.total = pendingRes.rows.length;
            for (const rawRow of pendingRes.rows) {
              const outcome = await this.processRawPunchInTx({
                client,
                companyId,
                rawPunch: rawRow,
                settings,
                runtimeConfig,
                activePolicies,
              });
              if (outcome === 'PROCESSED') reprocessed.processed += 1;
              else if (outcome === 'REVIEW_REQUIRED') reprocessed.reviewRequired += 1;
              else if (outcome === 'SKIPPED_PROTECTED') reprocessed.skippedProtected += 1;
              else if (outcome === 'SKIPPED_BEFORE_START_DATE') reprocessed.skippedBeforeStartDate += 1;
              else if (outcome === 'SKIPPED_DOUBLE_TAP') reprocessed.skippedDoubleTap += 1;
            }
          }
        }

        return {
          applied,
          skippedAlreadyMapped,
          skippedCodeInUse,
          skippedNotFound,
          reprocessed,
        };
      })
    );
  }

  async listRawPunches(
    companyId: string,
    filters: { status?: string; search?: string; limit?: number; offset?: number } = {}
  ): Promise<{ items: any[]; total: number }> {
    const limit = Math.max(1, Math.min(200, Number(filters.limit) || 50));
    const offset = Math.max(0, Number(filters.offset) || 0);

    return runWithTenantContext(companyId, false, () =>
      withTenantTransaction(companyId, false, async (client) => {
        const conditions: string[] = ['p.company_id = $1'];
        const vals: any[] = [companyId];

        if (filters.status && filters.status !== 'ALL') {
          vals.push(filters.status.trim().toUpperCase());
          conditions.push(`p.processing_status = $${vals.length}`);
        }
        if (filters.search && filters.search.trim()) {
          vals.push(`%${filters.search.trim().toLowerCase()}%`);
          conditions.push(
            `(LOWER(p.biometric_code) LIKE $${vals.length} OR LOWER(COALESCE(e.employee_id, '')) LIKE $${vals.length} OR LOWER(COALESCE(e.first_name || ' ' || e.last_name, '')) LIKE $${vals.length} OR LOWER(p.source_table) LIKE $${vals.length})`
          );
        }

        const whereSql = `WHERE ${conditions.join(' AND ')}`;
        const countRes = await client.query<{ total: string }>(
          `SELECT COUNT(*)::text AS total
           FROM public.biometric_raw_punches p
           LEFT JOIN public.employees e ON e.id = p.employee_id
           ${whereSql}`,
          vals
        );

        vals.push(limit, offset);
        const rowsRes = await client.query<any>(
          `SELECT p.id, p.source, p.source_table, p.source_log_id, p.biometric_code,
                  p.punch_time, p.punch_local_date, p.shift_date, p.direction, p.device_id,
                  p.employee_id, p.attendance_record_id, p.processing_status, p.status_reason,
                  p.received_at, p.processed_at,
                  e.employee_id AS emp_code,
                  TRIM(COALESCE(e.first_name, '') || ' ' || COALESCE(e.last_name, '')) AS emp_name
           FROM public.biometric_raw_punches p
           LEFT JOIN public.employees e ON e.id = p.employee_id
           ${whereSql}
           ORDER BY p.punch_time DESC, p.received_at DESC
           LIMIT $${vals.length - 1} OFFSET $${vals.length}`,
          vals
        );

        return {
          total: Number(countRes.rows[0]?.total || 0),
          items: rowsRes.rows.map((r: any) => ({
            id: r.id,
            source: r.source,
            sourceTable: r.source_table,
            sourceLogId: r.source_log_id,
            biometricCode: r.biometric_code,
            punchTime: toIsoOrNull(r.punch_time),
            punchLocalDate: normalizeDateStr(r.punch_local_date),
            shiftDate: normalizeDateStr(r.shift_date),
            direction: r.direction || null,
            deviceId: r.device_id || null,
            employeeId: r.employee_id || null,
            employeeCode: r.emp_code || null,
            employeeName: r.emp_name || null,
            attendanceRecordId: r.attendance_record_id || null,
            processingStatus: r.processing_status,
            statusReason: r.status_reason || null,
            receivedAt: toIsoOrNull(r.received_at),
            processedAt: toIsoOrNull(r.processed_at),
          })),
        };
      })
    );
  }

  async listSourceReviews(
    companyId: string,
    status: string = 'PENDING'
  ): Promise<any[]> {
    return runWithTenantContext(companyId, false, () =>
      withTenantTransaction(companyId, false, async (client) => {
        const vals: any[] = [companyId];
        let statusSql = '';
        if (status && status !== 'ALL') {
          vals.push(status.trim().toUpperCase());
          statusSql = `AND r.status = $${vals.length}`;
        }

        const res = await client.query<any>(
          `SELECT r.*, e.employee_id AS emp_code,
                  TRIM(COALESCE(e.first_name, '') || ' ' || COALESCE(e.last_name, '')) AS emp_name,
                  COALESCE(d.name, '') AS department_name,
                  COALESCE(m.allowed_punch_source, 'BOTH') AS allowed_punch_source
           FROM public.attendance_source_reviews r
           JOIN public.employees e ON e.id = r.employee_id
           LEFT JOIN public.departments d ON d.id = e.department_id
           LEFT JOIN public.biometric_employee_mappings m
             ON m.employee_id = e.id AND m.company_id = r.company_id AND m.is_active = TRUE
           WHERE r.company_id = $1 ${statusSql}
           ORDER BY
             CASE WHEN r.status = 'PENDING' THEN 0 ELSE 1 END,
             r.punch_time DESC
           LIMIT 200`,
          vals
        );

        return res.rows.map((r: any) => ({
          id: r.id,
          employeeId: r.employee_id,
          employeeCode: r.emp_code,
          employeeName: r.emp_name || r.emp_code,
          department: r.department_name || '',
          allowedPunchSource: r.allowed_punch_source || 'BOTH',
          punchSource: r.punch_source,
          punchType: r.punch_type || null,
          punchTime: toIsoOrNull(r.punch_time),
          shiftDate: normalizeDateStr(r.shift_date),
          reviewReasonCode: r.review_reason_code,
          reviewReason: r.review_reason,
          biometricRawPunchId: r.biometric_raw_punch_id || null,
          metadata: r.metadata || {},
          status: r.status,
          attendanceRecordId: r.attendance_record_id || null,
          reviewedBy: r.reviewed_by || null,
          reviewedAt: toIsoOrNull(r.reviewed_at),
          reviewNote: r.review_note || null,
          createdAt: toIsoOrNull(r.created_at),
        }));
      })
    );
  }

  /**
   * HR Approve or Dismiss action on an attendance_source_reviews item.
   */
  async resolveSourceReview(params: {
    companyId: string;
    reviewId: string;
    action: 'APPROVE' | 'DISMISS';
    note?: string;
    actor: string;
  }): Promise<{ id: string; status: string; attendanceRecordId: string | null }> {
    const { companyId, reviewId, action, note, actor } = params;

    return runWithTenantContext(companyId, false, () =>
      withTenantTransaction(companyId, false, async (client) => {
        const revRes = await client.query<any>(
          `SELECT *
           FROM public.attendance_source_reviews
           WHERE company_id = $1 AND id = $2
           LIMIT 1
           FOR UPDATE`,
          [companyId, reviewId]
        );
        const rev = revRes.rows[0];
        if (!rev) {
          throw new BiometricSyncError('Attendance review item not found.', 404, 'REVIEW_NOT_FOUND');
        }
        if (rev.status !== 'PENDING') {
          throw new BiometricSyncError(
            `This review item has already been ${String(rev.status).toLowerCase()}.`,
            409,
            'REVIEW_ALREADY_RESOLVED'
          );
        }

        if (action === 'DISMISS') {
          await client.query(
            `UPDATE public.attendance_source_reviews
             SET status = 'DISMISSED', reviewed_by = $3, reviewed_at = NOW(), review_note = $4
             WHERE company_id = $1 AND id = $2`,
            [companyId, reviewId, actor, note || null]
          );
          if (rev.biometric_raw_punch_id) {
            await client.query(
              `UPDATE public.biometric_raw_punches
               SET processing_status = 'DISMISSED', reviewed_by = $3, reviewed_at = NOW(), review_note = $4
               WHERE company_id = $1 AND id = $2`,
              [companyId, rev.biometric_raw_punch_id, actor, note || null]
            );
          }
          return { id: reviewId, status: 'DISMISSED', attendanceRecordId: null };
        }

        // APPROVE: reconcile into attendance_records (still refuse if payroll is locked/paid!)
        const shiftDate = normalizeDateStr(rev.shift_date);
        const payrollLocked = await this.isPayrollLockedForDateInTx(
          client,
          companyId,
          rev.employee_id,
          shiftDate
        );
        if (payrollLocked) {
          throw new BiometricSyncError(
            `Payroll for ${shiftDate.slice(0, 7)} is already approved/paid and cannot be modified automatically.`,
            409,
            'PAYROLL_LOCKED'
          );
        }

        const emp = await this.loadEmployeeByIdInTx(client, companyId, rev.employee_id);
        if (!emp) {
          throw new BiometricSyncError('Employee not found.', 404, 'EMPLOYEE_NOT_FOUND');
        }

        const settings = await this.ensureCompanySyncSettingsInTx(client, companyId);
        const runtimeConfig = await this.loadCompanyRuntimeConfigInTx(client, companyId);
        const activePolicies = await loadActiveLatePoliciesFromDb(client, companyId);

        const punchInstant = rev.punch_time instanceof Date ? rev.punch_time : new Date(rev.punch_time);

        if (rev.biometric_raw_punch_id) {
          await client.query(
            `UPDATE public.biometric_raw_punches
             SET processing_status = 'APPROVED',
                 status_reason = 'Approved by HR review',
                 reviewed_by = $3,
                 reviewed_at = NOW(),
                 review_note = $4
             WHERE company_id = $1 AND id = $2`,
            [companyId, rev.biometric_raw_punch_id, actor, note || null]
          );
        }

        const candidate: CandidateDayPunch =
          rev.punch_source === 'Mobile'
            ? {
                source: 'Mobile',
                punchRole: String(rev.punch_type || '').toUpperCase() === 'OUT' ? 'OUT' : 'IN',
                instant: punchInstant,
              }
            : {
                id: rev.biometric_raw_punch_id || undefined,
                source: 'Biometric',
                punchRole: 'AUTO',
                instant: punchInstant,
              };

        const recon = await this.reconcileEmployeeShiftDateInTx({
          client,
          companyId,
          employee: emp,
          shiftDate,
          settings,
          runtimeConfig,
          activePolicies,
          extraCandidatePunch: candidate,
          allowOverrideNonWorkingStatus: true,
        });

        // Persist Mobile punch event if this was an HR-approved Mobile review punch
        if (rev.punch_source === 'Mobile' && recon.attendanceRecordId) {
          await client.query('SAVEPOINT sp_approved_mobile_evt');
          try {
            const meta = rev.metadata || {};
            await client.query(
              `INSERT INTO public.attendance_punch_events (
                 idempotency_key, employee_id, attendance_record_id, punch_type,
                 punched_at, location_lat, location_lng, location_accuracy,
                 location_timestamp, company_id, punch_source
               ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $5, $9, 'Mobile')
               ON CONFLICT (idempotency_key) DO NOTHING`,
              [
                `hr-approved-review:${rev.id}`,
                emp.id,
                recon.attendanceRecordId,
                candidate.punchRole === 'OUT' ? 'OUT' : 'IN',
                punchInstant.toISOString(),
                typeof meta.locationLat === 'number' ? meta.locationLat : null,
                typeof meta.locationLng === 'number' ? meta.locationLng : null,
                typeof meta.accuracyMeters === 'number' ? meta.accuracyMeters : null,
                companyId,
              ]
            );
            await client.query('RELEASE SAVEPOINT sp_approved_mobile_evt');
          } catch {
            await client.query('ROLLBACK TO SAVEPOINT sp_approved_mobile_evt');
          }
        }

        await client.query(
          `UPDATE public.attendance_source_reviews
           SET status = 'APPROVED',
               attendance_record_id = $3,
               reviewed_by = $4,
               reviewed_at = NOW(),
               review_note = $5
           WHERE company_id = $1 AND id = $2`,
          [companyId, reviewId, recon.attendanceRecordId, actor, note || null]
        );

        return {
          id: reviewId,
          status: 'APPROVED',
          attendanceRecordId: recon.attendanceRecordId,
        };
      })
    );
  }

  // --------------------------------------------------------------------------
  // Part C Helpers called by Mobile recordPunch inside its own transaction
  // --------------------------------------------------------------------------

  async getEmployeeAllowedPunchSourceInTx(
    client: PoolClient,
    companyId: string,
    employeeUuid: string
  ): Promise<AllowedPunchSource> {
    await client.query('SAVEPOINT sp_allowed_punch_source');
    try {
      const res = await client.query<{ allowed_punch_source: AllowedPunchSource }>(
        `SELECT allowed_punch_source
         FROM public.biometric_employee_mappings
         WHERE company_id = $1 AND employee_id = $2 AND is_active = TRUE
         LIMIT 1`,
        [companyId, employeeUuid]
      );
      await client.query('RELEASE SAVEPOINT sp_allowed_punch_source');
      return res.rows[0]?.allowed_punch_source || 'BOTH';
    } catch {
      await client.query('ROLLBACK TO SAVEPOINT sp_allowed_punch_source');
      return 'BOTH';
    }
  }

  /**
   * Saves a disallowed Mobile punch (for a BIOMETRIC_ONLY employee) into
   * `attendance_source_reviews` in its own committed tenant transaction so the
   * review ticket is NEVER lost when the mobile API responds with HTTP 403.
   */
  async recordDisallowedMobilePunchForReview(params: {
    companyId: string;
    employeeUuid: string;
    punchType: 'IN' | 'OUT';
    punchTime: Date;
    shiftDate: string;
    locationLat?: number;
    locationLng?: number;
    accuracyMeters?: number;
    locationAddress?: string;
    inGeofence?: boolean;
  }): Promise<string | null> {
    try {
      return await runWithTenantContext(params.companyId, false, () =>
        withTenantTransaction(params.companyId, false, async (client) => {
          const ins = await client.query<{ id: string }>(
            `INSERT INTO public.attendance_source_reviews (
               company_id, employee_id, punch_source, punch_type, punch_time,
               shift_date, review_reason_code, review_reason, metadata
             ) VALUES (
               $1, $2, 'Mobile', $3, $4,
               $5::date, 'SOURCE_NOT_ALLOWED',
               'Employee punch source is set to Biometric only. Mobile punch saved for HR review.',
               $6::jsonb
             )
             RETURNING id`,
            [
              params.companyId,
              params.employeeUuid,
              params.punchType,
              params.punchTime.toISOString(),
              params.shiftDate,
              JSON.stringify({
                locationLat: params.locationLat ?? null,
                locationLng: params.locationLng ?? null,
                accuracyMeters: params.accuracyMeters ?? null,
                locationAddress: params.locationAddress || null,
                inGeofence: params.inGeofence ?? null,
              }),
            ]
          );
          return ins.rows[0]?.id || null;
        })
      );
    } catch (err) {
      console.error('[biometricSyncRepository] Failed to save disallowed mobile punch review:', err);
      return null;
    }
  }

  /**
   * High-throughput chunk processor for ADMS direct-push punches (up to 500/chunk).
   * Reuses all Part A & Part C rules (mapping, sync_start_date, double-tap gap,
   * provisional biometric check-out, night shift, shift/grace/late/OT, protected
   * records, and HR Review) while reconciling each unique (employee, shift_date)
   * once per chunk so 2,000+ offline backlog punches finish fast without stalling.
   */
  async ingestAdmsPunchChunk(params: {
    companyId: string;
    serialNumber: string;
    punches: ParsedAdmsPunch[];
    nowInstant?: Date;
  }): Promise<{
    received: number;
    inserted: number;
    duplicates: number;
    processed: number;
    unmatched: number;
    reviewRequired: number;
    clockWarnings: number;
    firstClockWarning: string | null;
    skippedProtected: number;
    skippedBeforeStartDate: number;
    skippedDoubleTap: number;
    skippedExempt: number;
  }> {
    const { companyId, serialNumber, punches, nowInstant = new Date() } = params;
    const summary = {
      received: punches.length,
      inserted: 0,
      duplicates: 0,
      processed: 0,
      unmatched: 0,
      reviewRequired: 0,
      clockWarnings: 0,
      firstClockWarning: null as string | null,
      skippedProtected: 0,
      skippedBeforeStartDate: 0,
      skippedDoubleTap: 0,
      skippedExempt: 0,
    };
    if (punches.length === 0) return summary;

    return runWithTenantContext(companyId, false, () =>
      withTenantTransaction(companyId, false, async (client) => {
        const settings = await this.ensureCompanySyncSettingsInTx(client, companyId);
        const runtimeConfig = await this.loadCompanyRuntimeConfigInTx(client, companyId);
        const activePolicies = await loadActiveLatePoliciesFromDb(client, companyId);
        const syncStartDate = normalizeDateStr(settings.sync_start_date);

        // 1. Vectorized multi-row insert (ON CONFLICT DO NOTHING catches BOTH source_log_id
        //    and the ADMS partial unique index on company + device + employee_code + punch_time!)
        const sourceTables = punches.map(() => 'ADMS_ATTLOG');
        const sourceLogIds = punches.map((p) => p.sourceLogId);
        const bioCodes = punches.map((p) => p.biometricCode);
        const punchTimes = punches.map((p) => p.punchInstant.toISOString());
        const punchDates = punches.map((p) => p.punchLocalDate);
        const directions = punches.map((p) => p.direction);
        const deviceIds = punches.map(() => serialNumber);
        const rawPayloads = punches.map((p) =>
          JSON.stringify({
            serialNumber,
            biometricCode: p.biometricCode,
            punchTime: p.punchTimeRaw,
            direction: p.direction,
            verifyMode: p.verifyMode,
          })
        );

        const insRes = await client.query<any>(
          `INSERT INTO public.biometric_raw_punches (
             company_id, source, source_table, source_log_id, biometric_code,
             punch_time, punch_local_date, direction, device_id, processing_status, raw_payload
           )
           SELECT
             $1, 'adms', t.source_table, t.source_log_id, t.biometric_code,
             t.punch_time, t.punch_local_date, t.direction, t.device_id, 'PENDING', t.raw_payload
           FROM UNNEST(
             $2::text[], $3::text[], $4::text[], $5::timestamptz[],
             $6::date[], $7::text[], $8::text[], $9::jsonb[]
           ) AS t(source_table, source_log_id, biometric_code, punch_time, punch_local_date, direction, device_id, raw_payload)
           ON CONFLICT DO NOTHING
           RETURNING *`,
          [
            companyId,
            sourceTables,
            sourceLogIds,
            bioCodes,
            punchTimes,
            punchDates,
            directions,
            deviceIds,
            rawPayloads,
          ]
        );

        const insertedRows = insRes.rows.sort(
          (a, b) => new Date(a.punch_time).getTime() - new Date(b.punch_time).getTime()
        );
        summary.inserted = insertedRows.length;
        summary.duplicates = punches.length - insertedRows.length;

        if (insertedRows.length === 0) return summary;

        // 2. Bulk load employee mappings for distinct biometric codes in this chunk
        const distinctCodes = Array.from(
          new Set(insertedRows.map((r) => String(r.biometric_code || '').trim().toLowerCase()).filter(Boolean))
        );
        const mapRes = await client.query<EmployeeContextRow & { code_lower: string }>(
          `SELECT e.id, e.employee_id, e.first_name, e.last_name, e.designation,
                  e.work_shift, e.attendance_method, e.status::text AS status,
                  d.name AS department_name,
                  COALESCE(m.allowed_punch_source, 'BOTH') AS allowed_punch_source,
                  m.biometric_code,
                  LOWER(TRIM(m.biometric_code)) AS code_lower
           FROM public.biometric_employee_mappings m
           JOIN public.employees e ON e.id = m.employee_id AND e.company_id = m.company_id
           LEFT JOIN public.departments d ON d.id = e.department_id
           WHERE m.company_id = $1
             AND m.is_active = TRUE
             AND m.biometric_code IS NOT NULL
             AND LOWER(TRIM(m.biometric_code)) = ANY($2::text[])`,
          [companyId, distinctCodes]
        );
        const empByCode = new Map<string, EmployeeContextRow>();
        for (const r of mapRes.rows) {
          empByCode.set(r.code_lower, r);
        }

        // 3. Classify punches cleanly and batch metadata updates
        const unmatchedIds: string[] = [];
        const unmatchedShiftDates: string[] = [];
        const unmatchedReasons: string[] = [];
        const exemptIds: string[] = [];
        const exemptEmpIds: string[] = [];
        const exemptShiftDates: string[] = [];
        const beforeStartIds: string[] = [];
        const beforeStartEmpIds: string[] = [];
        const beforeStartShiftDates: string[] = [];
        const beforeStartReasons: string[] = [];

        const validGroups = new Map<
          string,
          { employee: EmployeeContextRow; shiftDate: string; rawRows: any[] }
        >();

        for (const row of insertedRows) {
          const punchInstant = row.punch_time instanceof Date ? row.punch_time : new Date(row.punch_time);
          const localDate = normalizeDateStr(row.punch_local_date);
          const codeKey = String(row.biometric_code || '').trim().toLowerCase();
          const employee = empByCode.get(codeKey) || null;
          const clockEval = evaluateAdmsPunchClock(punchInstant, localDate, nowInstant);

          if (clockEval.flagged && clockEval.warningMessage) {
            summary.clockWarnings += 1;
            if (!summary.firstClockWarning) summary.firstClockWarning = clockEval.warningMessage;
          }

          if (!employee) {
            const fallbackShiftDate = resolveBiometricShiftDate({
              punchInstant,
              dayStartTime: runtimeConfig.dayStartTime,
              timeZone: runtimeConfig.timeZone,
            });
            unmatchedIds.push(row.id);
            unmatchedShiftDates.push(fallbackShiftDate);
            unmatchedReasons.push(
              clockEval.flagged && clockEval.warningMessage
                ? `${clockEval.warningMessage} Biometric code is also not mapped.`
                : 'Biometric code is not mapped to any HRMS employee.'
            );
            summary.unmatched += 1;
            continue;
          }

          const assignedShift = this.resolveShiftForEmployee(runtimeConfig.shifts, employee);
          const shiftDate = resolveBiometricShiftDate({
            punchInstant,
            assignedShiftToday: assignedShift,
            assignedShiftYesterday: assignedShift,
            dayStartTime: runtimeConfig.dayStartTime,
            timeZone: runtimeConfig.timeZone,
          });

          const empMethod = resolveAuthoritativeEmployeeAttendanceMethod(employee as any);
          if (
            empMethod.canonical === 'EXEMPT' ||
            isCeoOrOwnerEmployee({
              employeeId: employee.employee_id,
              designation: employee.designation,
              department_name: employee.department_name,
            })
          ) {
            exemptIds.push(row.id);
            exemptEmpIds.push(employee.id);
            exemptShiftDates.push(shiftDate);
            summary.skippedExempt += 1;
            continue;
          }

          // Clock warning (> 30 days old, future, or year < 2020) -> HR Review (checked BEFORE sync_start_date!)
          if (clockEval.flagged && clockEval.warningMessage) {
            await client.query(
              `UPDATE public.biometric_raw_punches
               SET employee_id = $3,
                   shift_date = $4::date,
                   processing_status = 'REVIEW_REQUIRED',
                   status_reason = $5,
                   processed_at = NOW()
               WHERE company_id = $1 AND id = $2`,
              [companyId, row.id, employee.id, shiftDate, clockEval.warningMessage]
            );
            await client.query(
              `INSERT INTO public.attendance_source_reviews (
                 company_id, employee_id, punch_source, punch_type, punch_time, shift_date,
                 review_reason_code, review_reason, biometric_raw_punch_id, metadata
               ) VALUES ($1, $2, 'Biometric', $3, $4, $5::date, 'CHECK_MACHINE_CLOCK', $6, $7, $8::jsonb)
               ON CONFLICT (company_id, biometric_raw_punch_id) WHERE biometric_raw_punch_id IS NOT NULL
               DO NOTHING`,
              [
                companyId,
                employee.id,
                row.direction || 'AUTO',
                punchInstant.toISOString(),
                shiftDate,
                clockEval.warningMessage,
                row.id,
                JSON.stringify({
                  sourceTable: row.source_table,
                  sourceLogId: row.source_log_id,
                  biometricCode: row.biometric_code,
                  deviceId: serialNumber,
                }),
              ]
            );
            summary.reviewRequired += 1;
            continue;
          }

          // Sync start date guard (valid clock within 30 days, older than company sync_start_date)
          if (isBeforeSyncStartDate(shiftDate, syncStartDate)) {
            beforeStartIds.push(row.id);
            beforeStartEmpIds.push(employee.id);
            beforeStartShiftDates.push(shiftDate);
            beforeStartReasons.push(
              `Skipped: Punch date (${shiftDate}) is before company sync start date (${syncStartDate}).`
            );
            summary.skippedBeforeStartDate += 1;
            continue;
          }

          // Employee MOBILE_ONLY -> HR Review
          if (employee.allowed_punch_source === 'MOBILE_ONLY') {
            const reason = `Disallowed source: ${employee.first_name || ''} ${employee.last_name || ''} (${employee.employee_id}) is set to Mobile only.`.trim();
            await client.query(
              `UPDATE public.biometric_raw_punches
               SET employee_id = $3,
                   shift_date = $4::date,
                   processing_status = 'REVIEW_REQUIRED',
                   status_reason = $5,
                   processed_at = NOW()
               WHERE company_id = $1 AND id = $2`,
              [companyId, row.id, employee.id, shiftDate, reason]
            );
            await client.query(
              `INSERT INTO public.attendance_source_reviews (
                 company_id, employee_id, punch_source, punch_type, punch_time, shift_date,
                 review_reason_code, review_reason, biometric_raw_punch_id, metadata
               ) VALUES ($1, $2, 'Biometric', $3, $4, $5::date, 'SOURCE_NOT_ALLOWED', $6, $7, $8::jsonb)
               ON CONFLICT (company_id, biometric_raw_punch_id) WHERE biometric_raw_punch_id IS NOT NULL
               DO NOTHING`,
              [
                companyId,
                employee.id,
                row.direction || 'AUTO',
                punchInstant.toISOString(),
                shiftDate,
                reason,
                row.id,
                JSON.stringify({
                  sourceTable: row.source_table,
                  sourceLogId: row.source_log_id,
                  biometricCode: row.biometric_code,
                  deviceId: serialNumber,
                }),
              ]
            );
            summary.reviewRequired += 1;
            continue;
          }

          const gKey = `${employee.id}|${shiftDate}`;
          let group = validGroups.get(gKey);
          if (!group) {
            group = { employee, shiftDate, rawRows: [] };
            validGroups.set(gKey, group);
          }
          group.rawRows.push(row);
        }

        // Bulk status updates for Unmatched, Exempt, and Before Start Date
        if (unmatchedIds.length > 0) {
          await client.query(
            `UPDATE public.biometric_raw_punches p
             SET processing_status = 'UNMATCHED',
                 shift_date = u.shift_date,
                 status_reason = u.reason,
                 processed_at = NOW()
             FROM UNNEST($2::uuid[], $3::date[], $4::text[]) AS u(id, shift_date, reason)
             WHERE p.company_id = $1 AND p.id = u.id`,
            [companyId, unmatchedIds, unmatchedShiftDates, unmatchedReasons]
          );
        }
        if (exemptIds.length > 0) {
          await client.query(
            `UPDATE public.biometric_raw_punches p
             SET employee_id = u.emp_id,
                 shift_date = u.shift_date,
                 processing_status = 'SKIPPED_EXEMPT',
                 status_reason = 'Employee is exempt from attendance tracking.',
                 processed_at = NOW()
             FROM UNNEST($2::uuid[], $3::uuid[], $4::date[]) AS u(id, emp_id, shift_date)
             WHERE p.company_id = $1 AND p.id = u.id`,
            [companyId, exemptIds, exemptEmpIds, exemptShiftDates]
          );
        }
        if (beforeStartIds.length > 0) {
          await client.query(
            `UPDATE public.biometric_raw_punches p
             SET employee_id = u.emp_id,
                 shift_date = u.shift_date,
                 processing_status = 'SKIPPED_BEFORE_START_DATE',
                 status_reason = u.reason,
                 processed_at = NOW()
             FROM UNNEST($2::uuid[], $3::uuid[], $4::date[], $5::text[]) AS u(id, emp_id, shift_date, reason)
             WHERE p.company_id = $1 AND p.id = u.id`,
            [companyId, beforeStartIds, beforeStartEmpIds, beforeStartShiftDates, beforeStartReasons]
          );
        }

        // 4. Attach employee_id + shift_date to valid candidate punches and reconcile ONCE per (employee, shiftDate)
        const allValidIds: string[] = [];
        const allValidEmpIds: string[] = [];
        const allValidShiftDates: string[] = [];
        for (const group of validGroups.values()) {
          for (const r of group.rawRows) {
            allValidIds.push(r.id);
            allValidEmpIds.push(group.employee.id);
            allValidShiftDates.push(group.shiftDate);
          }
        }
        if (allValidIds.length > 0) {
          await client.query(
            `UPDATE public.biometric_raw_punches p
             SET employee_id = u.emp_id,
                 shift_date = u.shift_date
             FROM UNNEST($2::uuid[], $3::uuid[], $4::date[]) AS u(id, emp_id, shift_date)
             WHERE p.company_id = $1 AND p.id = u.id`,
            [companyId, allValidIds, allValidEmpIds, allValidShiftDates]
          );
        }

        for (const group of validGroups.values()) {
          const { employee, shiftDate, rawRows } = group;
          const groupIds = rawRows.map((r) => r.id);

          const existingRes = await client.query(
            `SELECT *
             FROM public.attendance_records
             WHERE company_id = $1 AND employee_id = $2
               AND (shift_date = $3::date OR date = $3::date)
             ORDER BY
               CASE WHEN check_in IS NOT NULL AND check_out IS NULL THEN 0
                    WHEN check_in IS NOT NULL THEN 1
                    ELSE 2 END,
               check_in DESC NULLS LAST,
               updated_at DESC NULLS LAST
             LIMIT 1`,
            [companyId, employee.id, shiftDate]
          );
          const existingRow = existingRes.rows[0] || null;

          const protectedReason = await this.checkProtectedAttendanceInTx(
            client,
            companyId,
            employee.id,
            shiftDate,
            existingRow
          );
          if (protectedReason) {
            await client.query(
              `UPDATE public.biometric_raw_punches
               SET processing_status = 'SKIPPED_PROTECTED',
                   status_reason = $3,
                   attendance_record_id = $4,
                   processed_at = NOW()
               WHERE company_id = $1 AND id = ANY($2::uuid[])`,
              [companyId, groupIds, protectedReason, existingRow?.id || null]
            );
            summary.skippedProtected += groupIds.length;
            continue;
          }

          const nonWorking = await this.checkNonWorkingDayInTx(
            client,
            companyId,
            employee.id,
            shiftDate,
            existingRow,
            runtimeConfig
          );
          if (nonWorking) {
            await client.query(
              `UPDATE public.biometric_raw_punches
               SET processing_status = 'REVIEW_REQUIRED',
                   status_reason = $3,
                   processed_at = NOW()
               WHERE company_id = $1 AND id = ANY($2::uuid[])`,
              [companyId, groupIds, nonWorking.reason]
            );
            for (const r of rawRows) {
              const dt = r.punch_time instanceof Date ? r.punch_time : new Date(r.punch_time);
              await client.query(
                `INSERT INTO public.attendance_source_reviews (
                   company_id, employee_id, punch_source, punch_type, punch_time, shift_date,
                   review_reason_code, review_reason, biometric_raw_punch_id, metadata
                 ) VALUES ($1, $2, 'Biometric', $3, $4, $5::date, $6, $7, $8, $9::jsonb)
                 ON CONFLICT (company_id, biometric_raw_punch_id) WHERE biometric_raw_punch_id IS NOT NULL
                 DO NOTHING`,
                [
                  companyId,
                  employee.id,
                  r.direction || 'AUTO',
                  dt.toISOString(),
                  shiftDate,
                  nonWorking.code,
                  nonWorking.reason,
                  r.id,
                  JSON.stringify({
                    sourceTable: r.source_table,
                    sourceLogId: r.source_log_id,
                    biometricCode: r.biometric_code,
                    deviceId: serialNumber,
                  }),
                ]
              );
            }
            summary.reviewRequired += groupIds.length;
            continue;
          }

          // Reconcile this employee's shiftDate ONCE for all punches in the group
          const recon = await this.reconcileEmployeeShiftDateInTx({
            client,
            companyId,
            employee,
            shiftDate,
            settings,
            runtimeConfig,
            activePolicies,
          });
          const skippedInGroup = groupIds.filter((id) => recon.doubleTapSkippedIds.includes(id)).length;
          summary.skippedDoubleTap += skippedInGroup;
          summary.processed += groupIds.length - skippedInGroup;
        }

        // Update sync status telemetry on biometric_sync_settings too
        await client.query(
          `UPDATE public.biometric_sync_settings
           SET last_sync_at = NOW(),
               last_success_at = NOW(),
               last_source_type = 'essl_adms',
               last_batch_received = $2,
               last_batch_inserted = $3,
               last_batch_duplicates = $4,
               last_batch_unmatched = $5,
               last_batch_review = $6,
               last_batch_protected = $7,
               last_error = NULL,
               last_error_at = NULL,
               updated_at = NOW()
           WHERE company_id = $1`,
          [
            companyId,
            summary.received,
            summary.inserted,
            summary.duplicates,
            summary.unmatched,
            summary.reviewRequired,
            summary.skippedProtected,
          ]
        );

        return summary;
      })
    );
  }
}

export const biometricSyncRepository = new BiometricSyncRepository();
