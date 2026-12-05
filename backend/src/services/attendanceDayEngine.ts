/**
 * Canonical Attendance Day Cycle Engine (Backend)
 *
 * Single source of truth for the configurable Attendance Day Cycle:
 * - Default Attendance Day Start: 05:00 AM (Asia/Kolkata)
 * - Default Attendance Day End:   Next calendar day 05:00 AM (Asia/Kolkata)
 *
 * Rules:
 * 1. Timestamps between 00:00:00 and 04:59:59 IST belong to the PREVIOUS attendance day.
 * 2. Day-shift / Flexible / Tracking-Field open sessions expire at next day's attendanceDayStartTime (05:00 AM),
 *    where unclosed records are marked Miss Punch Out (status = 'Missing Punch', check_out = NULL).
 * 3. Valid overnight shifts (endTime <= startTime, e.g. 22:00 -> 07:00) are NEVER closed at 05:00 AM;
 *    they stay active until their authorized shiftEnd + overnightGraceMinutes (capped by maxSessionMinutes).
 */

export const DEFAULT_ATTENDANCE_DAY_START_TIME = '05:00';
export const DEFAULT_ATTENDANCE_TIMEZONE = 'Asia/Kolkata';
export const OVERNIGHT_CHECKOUT_GRACE_MINUTES = 120; // 2 hours post-shift checkout buffer for overnight shifts
export const DEFAULT_MAX_SESSION_MINUTES = 18 * 60;

export interface ShiftWindowLike {
  startTime?: string | null;
  endTime?: string | null;
  start_time?: string | null;
  end_time?: string | null;
}

export interface AttendanceDayWindow {
  calendarDate: string;
  attendanceDate: string;
  previousAttendanceDate: string;
  nextAttendanceDate: string;
  dayStartTime: string;
  dayStartMinutes: number;
  isBeforeDayCutoff: boolean;
  dayStartWallClock: Date;
  dayEndWallClock: Date;
  dayStartInstant: Date;
  dayEndInstant: Date;
  wallClockNow: Date;
}

export interface OpenSessionCutoffResult {
  cutoffWallClock: Date;
  cutoffInstant: Date;
  dayEndWallClock: Date;
  dayEndInstant: Date;
  isNightShift: boolean;
  reason: 'attendance_day_cutoff' | 'overnight_shift_boundary';
}

export function addDaysToYmd(dateStr: string, days: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(dateStr || '').trim());
  if (!m) return dateStr;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + days));
  const y = d.getUTCFullYear();
  const mo = String(d.getUTCMonth() + 1).padStart(2, '0');
  const da = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${mo}-${da}`;
}

export function normalizeAttendanceDayStartTime(raw?: string | null): string {
  if (!raw || typeof raw !== 'string') return DEFAULT_ATTENDANCE_DAY_START_TIME;
  const s = raw.trim();
  const m24 = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(s);
  if (m24) {
    const h = Number(m24[1]);
    const mi = Number(m24[2]);
    if (h >= 0 && h <= 23 && mi >= 0 && mi <= 59) {
      return `${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}`;
    }
  }
  const m12 = /^(\d{1,2}):(\d{2})\s*(AM|PM)$/i.exec(s);
  if (m12) {
    let h = Number(m12[1]);
    const mi = Number(m12[2]);
    const ap = m12[3].toUpperCase();
    if (h >= 1 && h <= 12 && mi >= 0 && mi <= 59) {
      if (ap === 'PM' && h < 12) h += 12;
      if (ap === 'AM' && h === 12) h = 0;
      return `${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}`;
    }
  }
  return DEFAULT_ATTENDANCE_DAY_START_TIME;
}

export function parseAttendanceDayStartMinutes(raw?: string | null): number {
  const norm = normalizeAttendanceDayStartTime(raw);
  const [h, m] = norm.split(':').map(Number);
  return h * 60 + m;
}

export function formatTime24To12(hhmm: string): string {
  const norm = normalizeAttendanceDayStartTime(hhmm);
  const [h, m] = norm.split(':').map(Number);
  const period = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 || 12;
  return `${String(h12).padStart(2, '0')}:${String(m).padStart(2, '0')} ${period}`;
}

export function parseShiftClockToHM(raw?: string | null): { hours: number; minutes: number } | null {
  if (!raw || typeof raw !== 'string') return null;
  const clean = raw.trim().toUpperCase();
  const m12 = /^(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)$/.exec(clean);
  if (m12) {
    let h = Number(m12[1]);
    const mi = Number(m12[2]);
    if (m12[3] === 'PM' && h < 12) h += 12;
    if (m12[3] === 'AM' && h === 12) h = 0;
    if (h >= 0 && h <= 23 && mi >= 0 && mi <= 59) return { hours: h, minutes: mi };
    return null;
  }
  const m24 = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(clean);
  if (m24) {
    const h = Number(m24[1]);
    const mi = Number(m24[2]);
    if (h >= 0 && h <= 23 && mi >= 0 && mi <= 59) return { hours: h, minutes: mi };
  }
  return null;
}

/**
 * Convert a real Date instant to wall-clock Y/M/D H:M:S parts in the business timezone.
 */
export function getWallClockPartsInTimezone(
  instant: Date,
  timeZone: string = DEFAULT_ATTENDANCE_TIMEZONE
): { year: number; month: number; day: number; hour: number; minute: number; second: number } {
  try {
    const dtf = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    const parts = dtf.formatToParts(instant);
    const get = (type: string) => Number(parts.find(p => p.type === type)?.value || '0');
    const hour = get('hour');
    return {
      year: get('year'),
      month: get('month'),
      day: get('day'),
      hour: hour === 24 ? 0 : hour,
      minute: get('minute'),
      second: get('second'),
    };
  } catch {
    // Fallback to IST (+05:30) arithmetic if Intl fails
    const ist = new Date(instant.getTime() + 330 * 60_000);
    return {
      year: ist.getUTCFullYear(),
      month: ist.getUTCMonth() + 1,
      day: ist.getUTCDate(),
      hour: ist.getUTCHours(),
      minute: ist.getUTCMinutes(),
      second: ist.getUTCSeconds(),
    };
  }
}

/**
 * Build a real UTC Date instant corresponding to a wall-clock YYYY-MM-DD HH:MM:SS in the business timezone.
 * Uses exact +05:30 offset for Asia/Kolkata (no DST).
 */
export function buildBusinessInstant(
  dateStr: string,
  hours: number,
  minutes: number,
  seconds: number = 0,
  timeZone: string = DEFAULT_ATTENDANCE_TIMEZONE
): Date {
  const [y, mo, da] = dateStr.split('-').map(Number);
  if (timeZone === 'Asia/Kolkata' || timeZone === 'Asia/Calcutta') {
    const utcMs = Date.UTC(y, (mo || 1) - 1, da || 1, hours, minutes, seconds, 0) - 330 * 60_000;
    return new Date(utcMs);
  }
  // General IANA timezone instant solver (2-pass offset check)
  const approxUtc = new Date(Date.UTC(y, (mo || 1) - 1, da || 1, hours, minutes, seconds, 0));
  const p = getWallClockPartsInTimezone(approxUtc, timeZone);
  const pAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second, 0);
  const targetAsUtc = Date.UTC(y, (mo || 1) - 1, da || 1, hours, minutes, seconds, 0);
  const diff = pAsUtc - targetAsUtc;
  return new Date(approxUtc.getTime() - diff);
}

export function buildWallClockDate(dateStr: string, hours: number, minutes: number, seconds: number = 0): Date {
  const [y, mo, da] = dateStr.split('-').map(Number);
  return new Date(y, (mo || 1) - 1, da || 1, hours, minutes, seconds, 0);
}

/**
 * Resolve the Attendance Day window from a **wall-clock Date** (already expressed in business timezone,
 * as used by `evaluateBackendShiftAttendance` and unit tests).
 */
export function resolveAttendanceDayFromWallClock(
  wallClockNow: Date,
  dayStartTimeRaw?: string | null,
  timeZone: string = DEFAULT_ATTENDANCE_TIMEZONE
): AttendanceDayWindow {
  const dayStartTime = normalizeAttendanceDayStartTime(dayStartTimeRaw);
  const dayStartMinutes = parseAttendanceDayStartMinutes(dayStartTime);
  const startH = Math.floor(dayStartMinutes / 60);
  const startM = dayStartMinutes % 60;

  const y = wallClockNow.getFullYear();
  const mo = String(wallClockNow.getMonth() + 1).padStart(2, '0');
  const da = String(wallClockNow.getDate()).padStart(2, '0');
  const calendarDate = `${y}-${mo}-${da}`;

  const nowMinutes = wallClockNow.getHours() * 60 + wallClockNow.getMinutes();
  const isBeforeDayCutoff = nowMinutes < dayStartMinutes;
  const attendanceDate = isBeforeDayCutoff ? addDaysToYmd(calendarDate, -1) : calendarDate;
  const previousAttendanceDate = addDaysToYmd(attendanceDate, -1);
  const nextAttendanceDate = addDaysToYmd(attendanceDate, 1);

  const dayStartWallClock = buildWallClockDate(attendanceDate, startH, startM, 0);
  const dayEndWallClock = buildWallClockDate(nextAttendanceDate, startH, startM, 0);
  const dayStartInstant = buildBusinessInstant(attendanceDate, startH, startM, 0, timeZone);
  const dayEndInstant = buildBusinessInstant(nextAttendanceDate, startH, startM, 0, timeZone);

  return {
    calendarDate,
    attendanceDate,
    previousAttendanceDate,
    nextAttendanceDate,
    dayStartTime,
    dayStartMinutes,
    isBeforeDayCutoff,
    dayStartWallClock,
    dayEndWallClock,
    dayStartInstant,
    dayEndInstant,
    wallClockNow,
  };
}

/**
 * Resolve the Attendance Day window from a real UTC `Date` instant (e.g. `new Date()` on server).
 */
export function resolveAttendanceDayWindow(
  instant: Date = new Date(),
  dayStartTimeRaw?: string | null,
  timeZone: string = DEFAULT_ATTENDANCE_TIMEZONE
): AttendanceDayWindow {
  const parts = getWallClockPartsInTimezone(instant, timeZone);
  const wallClockNow = new Date(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second, 0);
  return resolveAttendanceDayFromWallClock(wallClockNow, dayStartTimeRaw, timeZone);
}

/**
 * Determine the exact expiration boundary for an open attendance session anchored on `recordDateStr`.
 *
 * - Standard day shift / Flexible / Tracking Field:
 *     Expires strictly at the end of its Attendance Day (`recordDateStr + 1 day` at `dayStartTime`, e.g., 05:00 AM).
 *     Employees working until 12:30 AM, 01:00 AM, or 02:00 AM remain active on `recordDateStr`.
 *     At 05:00 AM, unclosed sessions expire and become Miss Punch Out (NO fake check-out timestamp).
 *
 * - Valid overnight shift (`endTime <= startTime`, e.g., 22:00 -> 07:00):
 *     NOT closed merely because it crosses 05:00 AM.
 *     Stays active until `max(dayEnd, shiftEnd + overnightGraceMinutes)` so overnight workers can punch out cleanly
 *     after their shift ends (e.g., 07:00 AM + 2h grace = 09:00 AM).
 */
export function computeOpenSessionCutoff(params: {
  recordDateStr: string;
  assignedShift?: ShiftWindowLike | null;
  dayStartTime?: string | null;
  timeZone?: string;
  overnightGraceMinutes?: number;
  checkInWallClock?: Date | null;
  maxNightSessionMinutes?: number;
}): OpenSessionCutoffResult {
  const dayStartTime = normalizeAttendanceDayStartTime(params.dayStartTime);
  const dayStartMinutes = parseAttendanceDayStartMinutes(dayStartTime);
  const startH = Math.floor(dayStartMinutes / 60);
  const startM = dayStartMinutes % 60;
  const tz = params.timeZone || DEFAULT_ATTENDANCE_TIMEZONE;
  const nextDateStr = addDaysToYmd(params.recordDateStr, 1);

  const dayEndWallClock = buildWallClockDate(nextDateStr, startH, startM, 0);
  const dayEndInstant = buildBusinessInstant(nextDateStr, startH, startM, 0, tz);

  const rawStart = params.assignedShift?.startTime ?? params.assignedShift?.start_time ?? null;
  const rawEnd = params.assignedShift?.endTime ?? params.assignedShift?.end_time ?? null;
  const parsedStart = parseShiftClockToHM(rawStart);
  const parsedEnd = parseShiftClockToHM(rawEnd);

  if (parsedStart && parsedEnd) {
    const startMins = parsedStart.hours * 60 + parsedStart.minutes;
    const endMins = parsedEnd.hours * 60 + parsedEnd.minutes;
    const isNightShift = endMins <= startMins;

    if (isNightShift) {
      const graceMins = Math.max(0, params.overnightGraceMinutes ?? OVERNIGHT_CHECKOUT_GRACE_MINUTES);
      const shiftEndWallClock = buildWallClockDate(nextDateStr, parsedEnd.hours, parsedEnd.minutes, 0);
      const shiftEndInstant = buildBusinessInstant(nextDateStr, parsedEnd.hours, parsedEnd.minutes, 0, tz);

      let authorizedWallMs = Math.max(
        dayEndWallClock.getTime(),
        shiftEndWallClock.getTime() + graceMins * 60_000
      );
      let authorizedInstMs = Math.max(
        dayEndInstant.getTime(),
        shiftEndInstant.getTime() + graceMins * 60_000
      );

      if (params.checkInWallClock && !Number.isNaN(params.checkInWallClock.getTime())) {
        const maxMins = params.maxNightSessionMinutes ?? DEFAULT_MAX_SESSION_MINUTES;
        const maxWallMs = Math.max(
          shiftEndWallClock.getTime() + 60_000,
          params.checkInWallClock.getTime() + maxMins * 60_000
        );
        if (authorizedWallMs > maxWallMs) {
          const delta = authorizedWallMs - maxWallMs;
          authorizedWallMs = maxWallMs;
          authorizedInstMs -= delta;
        }
      }

      return {
        cutoffWallClock: new Date(authorizedWallMs),
        cutoffInstant: new Date(authorizedInstMs),
        dayEndWallClock,
        dayEndInstant,
        isNightShift: true,
        reason: 'overnight_shift_boundary',
      };
    }
  }

  return {
    cutoffWallClock: dayEndWallClock,
    cutoffInstant: dayEndInstant,
    dayEndWallClock,
    dayEndInstant,
    isNightShift: false,
    reason: 'attendance_day_cutoff',
  };
}

/**
 * Returns true if an open session (`check_in != null && check_out == null`) on `recordDateStr`
 * has crossed its authorized cutoff at `nowInstant` (real UTC Date).
 */
export function isOpenSessionExpiredAtInstant(params: {
  recordDateStr: string;
  nowInstant?: Date;
  assignedShift?: ShiftWindowLike | null;
  dayStartTime?: string | null;
  timeZone?: string;
  overnightGraceMinutes?: number;
}): boolean {
  const now = params.nowInstant || new Date();
  const cutoff = computeOpenSessionCutoff({
    recordDateStr: params.recordDateStr,
    assignedShift: params.assignedShift,
    dayStartTime: params.dayStartTime,
    timeZone: params.timeZone,
    overnightGraceMinutes: params.overnightGraceMinutes,
  });
  return now.getTime() >= cutoff.cutoffInstant.getTime();
}

/**
 * Wall-clock variant of `isOpenSessionExpiredAtInstant` (when `nowWallClock` is already in business TZ).
 */
export function isOpenSessionExpiredAtWallClock(params: {
  recordDateStr: string;
  nowWallClock: Date;
  assignedShift?: ShiftWindowLike | null;
  dayStartTime?: string | null;
  timeZone?: string;
  overnightGraceMinutes?: number;
  checkInWallClock?: Date | null;
}): boolean {
  const cutoff = computeOpenSessionCutoff({
    recordDateStr: params.recordDateStr,
    assignedShift: params.assignedShift,
    dayStartTime: params.dayStartTime,
    timeZone: params.timeZone,
    overnightGraceMinutes: params.overnightGraceMinutes,
    checkInWallClock: params.checkInWallClock,
  });
  return params.nowWallClock.getTime() >= cutoff.cutoffWallClock.getTime();
}
