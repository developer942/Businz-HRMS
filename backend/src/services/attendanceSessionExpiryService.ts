import { PoolClient, QueryResultRow } from 'pg';
import { query } from '../config/database.js';
import { settingsRepository } from '../repositories/settingsRepository.js';
import { shiftRepository } from '../repositories/shiftRepository.js';
import {
  DEFAULT_ATTENDANCE_DAY_START_TIME,
  DEFAULT_ATTENDANCE_TIMEZONE,
  computeOpenSessionCutoff,
  normalizeAttendanceDayStartTime,
  resolveAttendanceDayWindow,
} from './attendanceDayEngine.js';

export interface ExpireOverdueSessionsResult {
  checkedCount: number;
  expiredAttendanceIds: string[];
  closedTrackingTripIds: string[];
  attendanceDayDate: string;
  dayStartTime: string;
}

const NON_OPEN_STATUSES_SQL = `('Missing Punch', 'Absent', 'On Leave', 'Holiday', 'Week Off')`;
const LOOKBACK_DAYS = 14;

// Lightweight throttle for global sweeps (single-employee checks always run immediately)
let lastGlobalSweepAt = 0;

function formatYmd(raw: unknown): string {
  if (!raw) return '';
  if (raw instanceof Date) {
    const ist = new Date(raw.getTime() + 330 * 60_000);
    return `${ist.getUTCFullYear()}-${String(ist.getUTCMonth() + 1).padStart(2, '0')}-${String(ist.getUTCDate()).padStart(2, '0')}`;
  }
  const s = String(raw).trim();
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(s);
  return m ? m[1] : s.slice(0, 10);
}

/**
 * Marks expired unclosed attendance sessions (`check_in IS NOT NULL AND check_out IS NULL`)
 * as Miss Punch Out (`status = 'Missing Punch'`, `check_out = NULL` — NEVER fabricates a check-out time),
 * and auto-closes any linked active GPS tracking sessions (`status = 'Auto Closed'`, `check_out_time = NULL`).
 *
 * Respects:
 * - Configurable attendance day start time (default 05:00 AM Asia/Kolkata).
 * - Authorized overnight shifts (endTime <= startTime): NEVER closed merely because they cross 05:00 AM.
 * - Bounded 14-day lookback: NEVER modifies historical attendance records unnecessarily.
 */
export async function expireOverdueAttendanceSessions(params?: {
  employeeUuid?: string;
  companyId?: string;
  nowInstant?: Date;
  dayStartTime?: string;
  timeZone?: string;
  client?: PoolClient;
  forceGlobal?: boolean;
}): Promise<ExpireOverdueSessionsResult> {
  const nowInstant = params?.nowInstant || new Date();
  const isGlobal = !params?.employeeUuid;
  const scopedCompany = params?.companyId ? String(params.companyId).trim() : '';

  if (isGlobal && !params?.forceGlobal && Date.now() - lastGlobalSweepAt < 45_000) {
    const cfg = await settingsRepository.getAttendanceConfig(scopedCompany || 'company-a').catch(() => ({
      attendanceDayStartTime: DEFAULT_ATTENDANCE_DAY_START_TIME,
      attendanceTimezone: DEFAULT_ATTENDANCE_TIMEZONE,
    }));
    const dayWin = resolveAttendanceDayWindow(
      nowInstant,
      params?.dayStartTime || cfg.attendanceDayStartTime,
      params?.timeZone || cfg.attendanceTimezone
    );
    return {
      checkedCount: 0,
      expiredAttendanceIds: [],
      closedTrackingTripIds: [],
      attendanceDayDate: dayWin.attendanceDate,
      dayStartTime: dayWin.dayStartTime,
    };
  }

  const cfg = await settingsRepository.getAttendanceConfig(scopedCompany || 'company-a').catch(() => ({
    attendanceDayStartTime: DEFAULT_ATTENDANCE_DAY_START_TIME,
    attendanceTimezone: DEFAULT_ATTENDANCE_TIMEZONE,
  }));
  const dayStartTime = normalizeAttendanceDayStartTime(params?.dayStartTime || cfg.attendanceDayStartTime);
  const timeZone = params?.timeZone || cfg.attendanceTimezone || DEFAULT_ATTENDANCE_TIMEZONE;
  const dayWindow = resolveAttendanceDayWindow(nowInstant, dayStartTime, timeZone);

  if (isGlobal) {
    lastGlobalSweepAt = Date.now();
  }

  const runSql = async <T extends QueryResultRow = any>(sql: string, values?: any[]) => {
    if (params?.client) {
      return params.client.query<T>(sql, values);
    }
    return query<T>(sql, values);
  };

  const expiredAttendanceIds: string[] = [];
  const closedTrackingTripIds: string[] = [];
  let checkedCount = 0;

  try {
    // Only consider open sessions from previous attendance days (strictly < active attendanceDate)
    // within the bounded LOOKBACK_DAYS window so historical rows are untouched.
    const sqlParams: any[] = [dayWindow.attendanceDate];
    let empClause = '';
    if (params?.employeeUuid) {
      sqlParams.push(params.employeeUuid);
      empClause += ` AND ar.employee_id = $${sqlParams.length}::uuid`;
    }
    if (scopedCompany) {
      sqlParams.push(scopedCompany);
      empClause += ` AND COALESCE(ar.company_id, e.company_id, 'company-a') = $${sqlParams.length}`;
    }

    const openRes = await runSql<{
      id: string;
      company_id: string | null;
      employee_id: string;
      date: any;
      shift_date: any;
      shift_id: string | null;
      check_in: any;
      status: string | null;
      tracking_session_id: string | null;
      employee_code: string | null;
      work_shift: string | null;
    }>(
      `SELECT ar.id, COALESCE(ar.company_id, e.company_id, 'company-a') AS company_id,
              ar.employee_id, ar.date, ar.shift_date, ar.shift_id, ar.check_in, ar.status,
              ar.tracking_session_id, e.employee_id AS employee_code, e.work_shift
         FROM public.attendance_records ar
         JOIN public.employees e ON e.id = ar.employee_id
        WHERE ar.check_in IS NOT NULL
          AND ar.check_out IS NULL
          AND COALESCE(ar.status::text, 'Present') NOT IN ${NON_OPEN_STATUSES_SQL}
          AND COALESCE(ar.shift_date, ar.date) < $1::date
          AND COALESCE(ar.shift_date, ar.date) >= ($1::date - INTERVAL '${LOOKBACK_DAYS} days')
          ${empClause}
        ORDER BY COALESCE(ar.shift_date, ar.date) ASC`,
      sqlParams
    );

    const rows = openRes.rows || [];
    checkedCount = rows.length;

    if (rows.length > 0) {
      const shiftsByCompany = new Map<string, any[]>();
      const cfgByCompany = new Map<string, { dayStart: string; tz: string }>();

      for (const row of rows) {
        const recordDateStr = formatYmd(row.shift_date || row.date);
        if (!recordDateStr) continue;
        const rowCompanyId = String(row.company_id || scopedCompany || 'company-a').trim() || 'company-a';

        let companyCfg = cfgByCompany.get(rowCompanyId);
        if (!companyCfg) {
          const c = await settingsRepository.getAttendanceConfig(rowCompanyId).catch(() => ({
            attendanceDayStartTime: DEFAULT_ATTENDANCE_DAY_START_TIME,
            attendanceTimezone: DEFAULT_ATTENDANCE_TIMEZONE,
          }));
          companyCfg = {
            dayStart: normalizeAttendanceDayStartTime(params?.dayStartTime || c.attendanceDayStartTime),
            tz: params?.timeZone || c.attendanceTimezone || DEFAULT_ATTENDANCE_TIMEZONE,
          };
          cfgByCompany.set(rowCompanyId, companyCfg);
        }

        let allShifts = shiftsByCompany.get(rowCompanyId);
        if (!allShifts) {
          allShifts = await shiftRepository.getShifts(rowCompanyId).catch(() => []);
          shiftsByCompany.set(rowCompanyId, allShifts);
        }

        const matchedShiftById = row.shift_id
          ? allShifts.find((s: any) => String(s.id) === String(row.shift_id))
          : null;
        const assignedShift =
          matchedShiftById ||
          (await shiftRepository
            .resolveEmployeeShift(
              {
                id: row.employee_id,
                employeeId: row.employee_code || row.employee_id,
                workShift: row.work_shift || undefined,
              },
              recordDateStr,
              rowCompanyId
            )
            .catch(() => null));

        const cutoff = computeOpenSessionCutoff({
          recordDateStr,
          assignedShift,
          dayStartTime: companyCfg.dayStart,
          timeZone: companyCfg.tz,
        });

        // Do NOT close valid overnight shifts whose authorized shift window + grace has not ended yet!
        if (nowInstant.getTime() < cutoff.cutoffInstant.getTime()) {
          continue;
        }

        // Expire attendance record as Miss Punch Out (Missing Punch) — NEVER fabricate check_out!
        const updAtt = await runSql<{ id: string }>(
          `UPDATE public.attendance_records
              SET status = 'Missing Punch'::hr_attendance_status,
                  working_hours = 0,
                  calculated_ot_hours = 0,
                  updated_at = NOW()
            WHERE id = $1::uuid
              AND check_out IS NULL
              AND COALESCE(status::text, 'Present') NOT IN ${NON_OPEN_STATUSES_SQL}
            RETURNING id`,
          [row.id]
        ).catch(() => ({ rows: [] as { id: string }[] }));

        if (updAtt.rows && updAtt.rows.length > 0) {
          expiredAttendanceIds.push(row.id);
        }

        // Auto-close any active GPS tracking session linked to this expired attendance session (check_out_time = NULL)
        const updTrip = await runSql<{ id: string }>(
          `UPDATE public.field_trip_sessions
              SET status = 'Auto Closed',
                  tracking_status = 'Auto Closed (Missing Punch Out)',
                  gps_status = 'GPS Off',
                  check_out_time = NULL,
                  trip_end_time = COALESCE(trip_end_time, last_gps_update, $2::timestamptz),
                  updated_at = NOW()
            WHERE status = 'Active'
              AND (
                attendance_record_id = $1::uuid
                OR ($3::uuid IS NOT NULL AND id = $3::uuid)
                OR (employee_id = $4::uuid AND trip_start_time < $2::timestamptz)
              )
            RETURNING id`,
          [row.id, cutoff.cutoffInstant.toISOString(), row.tracking_session_id || null, row.employee_id]
        ).catch(() => ({ rows: [] as { id: string }[] }));

        for (const t of updTrip.rows || []) {
          if (t.id) closedTrackingTripIds.push(t.id);
        }
      }
    }

    // Also close any orphan active GPS trips started before the active attendance day start
    // that have no valid ongoing overnight attendance record.
    const orphanParams: any[] = [dayWindow.dayStartInstant.toISOString()];
    let orphanEmpClause = '';
    if (params?.employeeUuid) {
      orphanParams.push(params.employeeUuid);
      orphanEmpClause = ` AND fts.employee_id = $2::uuid`;
    }

    const orphanTrips = await runSql<{ id: string; employee_id: string; attendance_record_id: string | null }>(
      `SELECT fts.id, fts.employee_id, fts.attendance_record_id
         FROM public.field_trip_sessions fts
        WHERE fts.status = 'Active'
          AND fts.trip_start_time < $1::timestamptz
          ${orphanEmpClause}`,
      orphanParams
    ).catch(() => ({ rows: [] as any[] }));

    for (const orphan of orphanTrips.rows || []) {
      // Skip if linked to a still-open attendance record (e.g., valid overnight shift past 05:00 AM)
      if (orphan.attendance_record_id) {
        const linkedOpen = await runSql<{ id: string }>(
          `SELECT id FROM public.attendance_records
            WHERE id = $1::uuid
              AND check_in IS NOT NULL
              AND check_out IS NULL
              AND COALESCE(status::text, 'Present') NOT IN ${NON_OPEN_STATUSES_SQL}
            LIMIT 1`,
          [orphan.attendance_record_id]
        ).catch(() => ({ rows: [] as any[] }));
        if (linkedOpen.rows && linkedOpen.rows.length > 0) {
          continue;
        }
      }

      const closed = await runSql<{ id: string }>(
        `UPDATE public.field_trip_sessions
            SET status = 'Auto Closed',
                tracking_status = 'Auto Closed (Missing Punch Out)',
                gps_status = 'GPS Off',
                check_out_time = NULL,
                trip_end_time = COALESCE(trip_end_time, last_gps_update, $2::timestamptz),
                updated_at = NOW()
          WHERE id = $1::uuid AND status = 'Active'
          RETURNING id`,
        [orphan.id, dayWindow.dayStartInstant.toISOString()]
      ).catch(() => ({ rows: [] as any[] }));

      if (closed.rows && closed.rows.length > 0) {
        closedTrackingTripIds.push(orphan.id);
      }
    }

    // Auto-close any open GPS alerts tied to auto-closed sessions and preserve event history
    if (closedTrackingTripIds.length > 0) {
      await runSql(
        `WITH closed_alerts AS (
           UPDATE public.field_tracking_alerts
              SET status = 'Resolved',
                  issue_end_time = NOW(),
                  duration_minutes = GREATEST(0, ROUND(EXTRACT(EPOCH FROM (NOW() - issue_start_time)) / 60.0)::int),
                  resolved_reason = 'Duty session auto-closed at day cutoff',
                  updated_at = NOW()
            WHERE status = 'Open'
              AND trip_id = ANY($1::uuid[])
            RETURNING id, trip_id, employee_id, COALESCE(company_id, 'company-a') AS company_id, tracking_source, cause
         )
         INSERT INTO public.field_tracking_alert_events (
           alert_id, trip_id, employee_id, company_id, event_kind, tracking_source, cause, reason, occurred_at
         )
         SELECT id, trip_id, employee_id, company_id, 'session_closed', COALESCE(tracking_source, 'unknown'), COALESCE(cause, 'signal_interrupted'), 'Duty session auto-closed at day cutoff', NOW()
         FROM closed_alerts`,
        [closedTrackingTripIds]
      ).catch(() => {});
    }
  } catch (err: any) {
    // Non-fatal in test environments without full DB schema
    if (process.env.NODE_ENV !== 'test' && process.env.VITEST !== 'true') {
      console.warn('[attendanceSessionExpiryService] Sweep notice:', err?.message || err);
    }
  }

  return {
    checkedCount,
    expiredAttendanceIds,
    closedTrackingTripIds,
    attendanceDayDate: dayWindow.attendanceDate,
    dayStartTime,
  };
}
