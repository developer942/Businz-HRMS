import { createHash, randomBytes } from 'crypto';
import type { ShiftRecord } from '../types/hrms.js';
import {
  DEFAULT_ATTENDANCE_DAY_START_TIME,
  DEFAULT_ATTENDANCE_TIMEZONE,
  addDaysToYmd,
  buildBusinessInstant,
  computeOpenSessionCutoff,
  normalizeAttendanceDayStartTime,
  resolveAttendanceDayWindow,
} from './attendanceDayEngine.js';
import { toTimezoneWallClockDate, toDateStr } from './shiftAttendanceEngine.js';

export const BIOMETRIC_SYNC_KEY_PREFIX = 'bhrm_bio_';
export const BIOMETRIC_SYNC_KEY_RANDOM_BYTES = 32; // Strictly >= 32 bytes (256-bit entropy)

export type PunchSourceType = 'Mobile' | 'Biometric' | 'Manual';

export interface GeneratedSyncKey {
  rawKey: string;
  keyHash: string;
  keyPrefix: string;
}

/**
 * Generates a high-entropy (>= 32 random bytes) per-company biometric sync key.
 * Only `keyHash` (SHA-256) and `keyPrefix` are persisted; `rawKey` is returned once.
 */
export function generateBiometricSyncSecretKey(): GeneratedSyncKey {
  const randomHex = randomBytes(BIOMETRIC_SYNC_KEY_RANDOM_BYTES).toString('hex');
  const rawKey = `${BIOMETRIC_SYNC_KEY_PREFIX}${randomHex}`;
  const keyHash = hashBiometricSyncSecretKey(rawKey);
  const keyPrefix = rawKey.slice(0, 16);
  return { rawKey, keyHash, keyPrefix };
}

export function hashBiometricSyncSecretKey(rawKey: string): string {
  return createHash('sha256').update(String(rawKey || '').trim()).digest('hex');
}

export interface ParsedPunchTimestamp {
  instant: Date;
  localDateStr: string;
  wallClockDate: Date;
}

/**
 * Parses an incoming punch timestamp.
 * - If an explicit timezone offset or 'Z' is present, parses that exact UTC instant.
 * - If naive (typical SQL Server / MS Access eTimeTrackLite timestamp such as
 *   "2026-12-26 09:05:12" or "2026-12-26T09:05:12"), interprets it strictly in
 *   `timeZone` (default Asia/Kolkata / +05:30).
 */
export function parsePunchTimeAsiaKolkata(
  raw: string,
  timeZone: string = DEFAULT_ATTENDANCE_TIMEZONE
): ParsedPunchTimestamp {
  const cleaned = String(raw || '').trim();
  if (!cleaned) {
    throw new Error('Punch timestamp is empty');
  }

  let instant: Date;
  const hasExplicitOffset = /(Z|[+-]\d{2}:?\d{2})$/i.test(cleaned);
  if (hasExplicitOffset) {
    instant = new Date(cleaned);
  } else {
    // Support YYYY-MM-DD[T ]HH:mm(:ss(.SSS)?)? and DD-MM-YYYY / DD/MM/YYYY HH:mm(:ss)?
    const isoLike = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.(\d{1,3}))?$/.exec(cleaned);
    const dmyLike = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})[T ](\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(cleaned);
    if (isoLike) {
      const ymd = `${isoLike[1]}-${isoLike[2]}-${isoLike[3]}`;
      const h = Number(isoLike[4]);
      const m = Number(isoLike[5]);
      const s = Number(isoLike[6] || '0');
      const ms = Number((isoLike[7] || '0').padEnd(3, '0'));
      if (h > 23 || m > 59 || s > 59) throw new Error(`Invalid punch time value: ${cleaned}`);
      const base = buildBusinessInstant(ymd, h, m, s, timeZone);
      instant = new Date(base.getTime() + ms);
    } else if (dmyLike) {
      const ymd = `${dmyLike[3]}-${dmyLike[2].padStart(2, '0')}-${dmyLike[1].padStart(2, '0')}`;
      const h = Number(dmyLike[4]);
      const m = Number(dmyLike[5]);
      const s = Number(dmyLike[6] || '0');
      if (h > 23 || m > 59 || s > 59) throw new Error(`Invalid punch time value: ${cleaned}`);
      instant = buildBusinessInstant(ymd, h, m, s, timeZone);
    } else {
      throw new Error(`Unsupported punch timestamp format: ${cleaned}`);
    }
  }

  if (Number.isNaN(instant.getTime())) {
    throw new Error(`Invalid punch timestamp: ${cleaned}`);
  }

  const wallClockDate = toTimezoneWallClockDate(instant, timeZone);
  const localDateStr = toDateStr(wallClockDate);
  return { instant, localDateStr, wallClockDate };
}

/**
 * Resolves the authoritative attendance shift_date (YYYY-MM-DD) for a punch instant.
 * Handles:
 * 1. Configurable Attendance Day Cycle (default 05:00 AM Asia/Kolkata -> 00:00..04:59 belongs to yesterday).
 * 2. Overnight night shifts (endTime <= startTime, e.g., 22:00 -> 07:00), where a morning punch
 *    after 05:00 AM (e.g., 07:10 AM) still falls within yesterday's overnight shift boundary.
 * 3. Late-arriving punches (computed strictly from `punchInstant`, never `NOW()`).
 */
export function resolveBiometricShiftDate(params: {
  punchInstant: Date;
  assignedShiftToday?: ShiftRecord | null;
  assignedShiftYesterday?: ShiftRecord | null;
  dayStartTime?: string | null;
  timeZone?: string;
}): string {
  const tz = params.timeZone || DEFAULT_ATTENDANCE_TIMEZONE;
  const dayStartTime = normalizeAttendanceDayStartTime(
    params.dayStartTime || DEFAULT_ATTENDANCE_DAY_START_TIME
  );
  const dayWindow = resolveAttendanceDayWindow(params.punchInstant, dayStartTime, tz);

  // If before day start (e.g. 00:00..04:59 IST), dayWindow.attendanceDate is already yesterday.
  if (dayWindow.isBeforeDayCutoff) {
    return dayWindow.attendanceDate;
  }

  // After day start (e.g. 05:00..23:59 IST): check whether yesterday's assigned shift
  // was an overnight shift whose checkout window extends past 05:00 AM (e.g. 22:00 -> 07:00 + 2h grace = 09:00).
  const yesterdayStr = dayWindow.previousAttendanceDate;
  const yShift = params.assignedShiftYesterday || params.assignedShiftToday || null;
  if (yShift) {
    const prevCutoff = computeOpenSessionCutoff({
      recordDateStr: yesterdayStr,
      assignedShift: yShift,
      dayStartTime,
      timeZone: tz,
    });
    if (
      prevCutoff.isNightShift &&
      params.punchInstant.getTime() <= prevCutoff.cutoffInstant.getTime()
    ) {
      return yesterdayStr;
    }
  }

  return dayWindow.attendanceDate;
}

export interface CandidateDayPunch {
  id?: string;
  source: 'Mobile' | 'Biometric';
  /**
   * Mobile punches explicitly declare 'IN' or 'OUT'.
   * Biometric punches default to 'AUTO' because many Indian eSSL terminals record
   * both check-in and check-out on the same scanner without reliable direction flags.
   */
  punchRole: 'IN' | 'OUT' | 'AUTO';
  instant: Date;
}

export interface MergedDayPunchesResult {
  checkIn: Date | null;
  checkInSource: 'Mobile' | 'Biometric' | null;
  checkOut: Date | null;
  checkOutSource: 'Mobile' | 'Biometric' | null;
  /**
   * True whenever the current checkOut came from a Biometric scan.
   * A provisional biometric check-out must NEVER block a later mobile Punch Out
   * or trigger a final checkout alert — any later valid punch (Mobile or Biometric)
   * continues to advance checkOut.
   */
  checkOutProvisional: boolean;
  hasMobilePunch: boolean;
  hasBiometricPunch: boolean;
  /** Biometric punch IDs ignored as accidental double-taps within doubleTapGapMinutes */
  doubleTapSkippedIds: string[];
  /** Biometric punch IDs actively participating in this day's attendance */
  appliedBiometricIds: string[];
}

/**
 * Pure punch-merging engine for Part C #3 + Answer #3:
 * - Earliest punch on the shift date is Check-In.
 * - Latest valid punch on the shift date is Check-Out.
 * - Accidental biometric double-taps within `doubleTapGapMinutes` of Check-In are
 *   not promoted to Check-Out (kept in audit table with SKIPPED_DOUBLE_TAP).
 * - An explicit Mobile 'IN' punch only competes for Check-In, never as Check-Out
 *   (so if an employee scans Biometric at 09:00 and Mobile IN at 09:04 before sync,
 *   the 09:04 Mobile IN does not fabricate a 4-minute checkout).
 * - A Biometric Check-Out is always provisional (`checkOutProvisional = true`),
 *   allowing any later Mobile or Biometric punch to update Check-Out.
 */
export function computeMergedDayPunches(params: {
  punches: CandidateDayPunch[];
  doubleTapGapMinutes?: number;
}): MergedDayPunchesResult {
  const gapMins = Math.max(0, Math.min(60, Math.round(params.doubleTapGapMinutes ?? 2)));
  const gapMs = gapMins * 60_000;

  const validPunches = [...params.punches]
    .filter((p) => p && p.instant instanceof Date && !Number.isNaN(p.instant.getTime()))
    .sort((a, b) => a.instant.getTime() - b.instant.getTime());

  if (validPunches.length === 0) {
    return {
      checkIn: null,
      checkInSource: null,
      checkOut: null,
      checkOutSource: null,
      checkOutProvisional: false,
      hasMobilePunch: false,
      hasBiometricPunch: false,
      doubleTapSkippedIds: [],
      appliedBiometricIds: [],
    };
  }

  const first = validPunches[0];
  const checkIn = first.instant;
  const checkInSource = first.source;

  const doubleTapSkippedIds: string[] = [];
  const appliedBiometricIds: string[] = [];
  if (first.source === 'Biometric' && first.id) {
    appliedBiometricIds.push(first.id);
  }

  let checkOut: Date | null = null;
  let checkOutSource: 'Mobile' | 'Biometric' | null = null;
  let hasMobilePunch = first.source === 'Mobile';
  let hasBiometricPunch = first.source === 'Biometric';

  for (let i = 1; i < validPunches.length; i++) {
    const p = validPunches[i];
    if (p.source === 'Mobile') hasMobilePunch = true;
    if (p.source === 'Biometric') hasBiometricPunch = true;

    const deltaFromInMs = p.instant.getTime() - checkIn.getTime();

    // Explicit Mobile IN only competes for earliest Check-In, never creates a Check-Out.
    if (p.source === 'Mobile' && p.punchRole === 'IN') {
      continue;
    }

    // Accidental biometric double-tap within configured doubleTapGapMinutes of Check-In
    if (p.source === 'Biometric' && deltaFromInMs < gapMs) {
      if (p.id) doubleTapSkippedIds.push(p.id);
      continue;
    }

    if (p.source === 'Biometric' && p.id) {
      appliedBiometricIds.push(p.id);
    }

    if (!checkOut || p.instant.getTime() >= checkOut.getTime()) {
      checkOut = p.instant;
      checkOutSource = p.source;
    }
  }

  // Re-check whether any non-skipped biometric punch actually contributed
  const checkOutProvisional = Boolean(checkOut && checkOutSource === 'Biometric');

  return {
    checkIn,
    checkInSource,
    checkOut,
    checkOutSource,
    checkOutProvisional,
    hasMobilePunch,
    hasBiometricPunch,
    doubleTapSkippedIds,
    appliedBiometricIds,
  };
}

export function formatPunchSourceDisplay(params: {
  checkInSource?: string | null;
  checkOutSource?: string | null;
  method?: string | null;
}): 'Mobile' | 'Biometric' | 'Mobile + Biometric' | 'Manual' {
  const inSrc = normalizeSinglePunchSource(params.checkInSource);
  const outSrc = normalizeSinglePunchSource(params.checkOutSource);

  if (inSrc && outSrc) {
    if (inSrc === outSrc) return inSrc;
    if (
      (inSrc === 'Mobile' && outSrc === 'Biometric') ||
      (inSrc === 'Biometric' && outSrc === 'Mobile')
    ) {
      return 'Mobile + Biometric';
    }
    return outSrc;
  }
  if (inSrc) return inSrc;
  if (outSrc) return outSrc;

  const methodLow = String(params.method || '').trim().toLowerCase();
  if (methodLow.includes('biometric') && (methodLow.includes('mobile') || methodLow.includes('face'))) {
    return 'Mobile + Biometric';
  }
  if (methodLow.includes('biometric')) return 'Biometric';
  if (methodLow.includes('manual') || methodLow === 'holiday' || methodLow === 'unpaid leave') {
    return 'Manual';
  }
  return 'Mobile';
}

function normalizeSinglePunchSource(raw?: string | null): 'Mobile' | 'Biometric' | 'Manual' | null {
  const low = String(raw || '').trim().toLowerCase();
  if (!low) return null;
  if (low === 'biometric' || low.includes('biometric') || low.includes('essl')) return 'Biometric';
  if (low === 'mobile' || low.includes('face') || low.includes('gps') || low.includes('field')) return 'Mobile';
  if (low === 'manual') return 'Manual';
  return null;
}

/**
 * Helper to check if a given YYYY-MM-DD is before a company's syncStartDate.
 */
export function isBeforeSyncStartDate(shiftDate: string, syncStartDate?: string | null): boolean {
  if (!syncStartDate || !/^\d{4}-\d{2}-\d{2}$/.test(syncStartDate)) return false;
  if (!shiftDate || !/^\d{4}-\d{2}-\d{2}$/.test(shiftDate)) return false;
  return shiftDate < syncStartDate;
}

/**
 * Extracts the machine-side biometric number from an HRMS employee code by taking
 * the trailing digits and stripping leading zeros (e.g. "VRM-012" -> "12",
 * "VRM-001" -> "1"). Returns null when no positive number exists (e.g. "EMP-000").
 * Never modifies the HRMS employee code.
 */
export function extractSuggestedBiometricCode(employeeCode?: string | null): string | null {
  const cleaned = String(employeeCode || '').trim();
  if (!cleaned) return null;
  const match = /(\d+)$/.exec(cleaned);
  if (!match) return null;
  const stripped = match[1].replace(/^0+/, '');
  if (!stripped) return null; // All zeros (e.g., EMP-000) -> skip
  return stripped;
}

export interface AutoMatchCandidateEmployee {
  employeeId: string;
  employeeCode: string;
  fullName: string;
  department: string;
  isExempt?: boolean;
  existingBiometricCode: string | null;
}

export interface AutoMatchReadyItem {
  employeeId: string;
  employeeCode: string;
  fullName: string;
  department: string;
  suggestedBiometricCode: string;
  unmatchedPunchCount: number;
}

export interface AutoMatchConflictGroup {
  suggestedBiometricCode: string;
  unmatchedPunchCount: number;
  employees: Array<{
    employeeId: string;
    employeeCode: string;
    fullName: string;
    department: string;
  }>;
}

export interface AutoMatchPreviewResult {
  readyToMap: AutoMatchReadyItem[];
  conflicts: AutoMatchConflictGroup[];
  alreadyMapped: Array<{
    employeeId: string;
    employeeCode: string;
    fullName: string;
    department: string;
    biometricCode: string;
  }>;
  skipped: Array<{
    employeeId: string;
    employeeCode: string;
    fullName: string;
    department: string;
    reason: string;
  }>;
}

/**
 * Pure Auto-Match preview builder for HR confirmation:
 * - Suggests numeric biometric codes without leading zeros (e.g., 12 = VRM-012).
 * - Never overwrites existing mappings.
 * - Never guesses when 2+ employees share the same number (places them in `conflicts`).
 * - Never alters employee codes.
 */
export function buildBiometricAutoMatchPreview(
  employees: AutoMatchCandidateEmployee[],
  unmatchedPunchCountsByCode: Map<string, number> = new Map()
): AutoMatchPreviewResult {
  const alreadyMapped: AutoMatchPreviewResult['alreadyMapped'] = [];
  const skipped: AutoMatchPreviewResult['skipped'] = [];
  const existingCodeOwner = new Map<string, { employeeCode: string; fullName: string }>();

  for (const emp of employees) {
    const existing = String(emp.existingBiometricCode || '').trim();
    if (existing) {
      alreadyMapped.push({
        employeeId: emp.employeeId,
        employeeCode: emp.employeeCode,
        fullName: emp.fullName,
        department: emp.department,
        biometricCode: existing,
      });
      existingCodeOwner.set(existing.toLowerCase(), {
        employeeCode: emp.employeeCode,
        fullName: emp.fullName,
      });
    }
  }

  const groupedBySuggested = new Map<string, AutoMatchCandidateEmployee[]>();

  for (const emp of employees) {
    if (String(emp.existingBiometricCode || '').trim()) continue;
    if (emp.isExempt) {
      skipped.push({
        employeeId: emp.employeeId,
        employeeCode: emp.employeeCode,
        fullName: emp.fullName,
        department: emp.department,
        reason: 'Exempt from attendance tracking',
      });
      continue;
    }

    const suggested = extractSuggestedBiometricCode(emp.employeeCode);
    if (!suggested) {
      skipped.push({
        employeeId: emp.employeeId,
        employeeCode: emp.employeeCode,
        fullName: emp.fullName,
        department: emp.department,
        reason: 'Employee code has no positive numeric suffix',
      });
      continue;
    }

    const existingOwner = existingCodeOwner.get(suggested.toLowerCase());
    if (existingOwner) {
      skipped.push({
        employeeId: emp.employeeId,
        employeeCode: emp.employeeCode,
        fullName: emp.fullName,
        department: emp.department,
        reason: `Biometric code ${suggested} is already mapped to ${existingOwner.employeeCode} (${existingOwner.fullName})`,
      });
      continue;
    }

    const list = groupedBySuggested.get(suggested) || [];
    list.push(emp);
    groupedBySuggested.set(suggested, list);
  }

  const readyToMap: AutoMatchReadyItem[] = [];
  const conflicts: AutoMatchConflictGroup[] = [];

  for (const [suggestedCode, group] of groupedBySuggested.entries()) {
    const unmatchedPunchCount = unmatchedPunchCountsByCode.get(suggestedCode.toLowerCase()) || 0;
    if (group.length === 1) {
      const emp = group[0];
      readyToMap.push({
        employeeId: emp.employeeId,
        employeeCode: emp.employeeCode,
        fullName: emp.fullName,
        department: emp.department,
        suggestedBiometricCode: suggestedCode,
        unmatchedPunchCount,
      });
    } else {
      conflicts.push({
        suggestedBiometricCode: suggestedCode,
        unmatchedPunchCount,
        employees: group.map((e) => ({
          employeeId: e.employeeId,
          employeeCode: e.employeeCode,
          fullName: e.fullName,
          department: e.department,
        })),
      });
    }
  }

  readyToMap.sort((a, b) => Number(a.suggestedBiometricCode) - Number(b.suggestedBiometricCode) || a.employeeCode.localeCompare(b.employeeCode));
  conflicts.sort((a, b) => Number(a.suggestedBiometricCode) - Number(b.suggestedBiometricCode));

  return { readyToMap, conflicts, alreadyMapped, skipped };
}

export interface ProvisionalBiometricDisplayResult {
  /** True while check-out is a temporary mid-shift biometric scan and assigned shift has not ended yet. */
  isProvisionalPending: boolean;
  /** Exact shift end instant (Asia/Kolkata, handling overnight night shifts). */
  shiftEndInstant: Date | null;
  /** Formatted/raw last punch time to display as "Last punch: <time>" while shift is running; null once shift ends. */
  lastPunchTime: string | null;
  /** Effective display check-out: null while shift is running, final checkOut once shift ends. */
  displayCheckOut: string | null;
  /** Effective display status override: 'Checked In' while shift is running, null to use normal status once shift ends. */
  displayStatusOverride: 'Checked In' | null;
  /** True while shift is running so temporary working hours never trigger Half Day display or reports. */
  suppressHalfDay: boolean;
}

function parseShiftHm(raw?: string | null): { hours: number; minutes: number } | null {
  const s = String(raw || '').trim();
  if (!s) return null;
  const m12 = /^(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)$/i.exec(s);
  if (m12) {
    let h = Number(m12[1]);
    const m = Number(m12[2]);
    const mer = m12[3].toUpperCase();
    if (mer === 'PM' && h !== 12) h += 12;
    if (mer === 'AM' && h === 12) h = 0;
    if (h >= 0 && h <= 23 && m >= 0 && m <= 59) return { hours: h, minutes: m };
    return null;
  }
  const m24 = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(s);
  if (m24) {
    const h = Number(m24[1]);
    const m = Number(m24[2]);
    if (h >= 0 && h <= 23 && m >= 0 && m <= 59) return { hours: h, minutes: m };
  }
  return null;
}

/**
 * Pure server-side rule for provisional biometric check-out presentation:
 * - While the employee's shift is still running (`now < shiftEndInstant`),
 *   a provisional biometric check-out (e.g., midday lunch scan) is hidden as final
 *   check-out and does NOT show "Half Day"; UI shows "Checked In" + "Last punch: time".
 * - After shift end time (`now >= shiftEndInstant`), the latest punch of the shift day
 *   is shown as final check-out (whether early leave, normal end, or later overtime).
 * - Night shifts (`endTime <= startTime`) resolve shiftEndInstant on `shiftDate + 1 day`.
 * - Mobile check-outs (`checkOutProvisional = false`) and manual corrections are never hidden.
 */
export function evaluateProvisionalBiometricCheckout(params: {
  shiftDate: string;
  checkIn?: string | Date | null;
  checkOut?: string | Date | null;
  checkOutProvisional?: boolean | null;
  method?: string | null;
  status?: string | null;
  isCorrected?: boolean | null;
  shift?: (Pick<ShiftRecord, 'startTime' | 'endTime' | 'workingHours'> & { shiftType?: string | null }) | null;
  now?: Date;
  timeZone?: string;
}): ProvisionalBiometricDisplayResult {
  const tz = params.timeZone || DEFAULT_ATTENDANCE_TIMEZONE;
  const checkOutStr =
    params.checkOut instanceof Date
      ? params.checkOut.toISOString()
      : String(params.checkOut || '').trim() || null;

  const finalResult = (shiftEndInstant: Date | null): ProvisionalBiometricDisplayResult => ({
    isProvisionalPending: false,
    shiftEndInstant,
    lastPunchTime: null,
    displayCheckOut: checkOutStr,
    displayStatusOverride: null,
    suppressHalfDay: false,
  });

  if (!params.checkOutProvisional) return finalResult(null);
  if (!params.checkIn || !checkOutStr || checkOutStr === '--:--') return finalResult(null);

  const methodNorm = String(params.method || '').toLowerCase().trim();
  const isManual =
    Boolean(params.isCorrected) ||
    methodNorm === 'manual' ||
    methodNorm === 'manual punch' ||
    methodNorm === 'manual correction';
  if (isManual) return finalResult(null);

  const statusNorm = String(params.status || 'Present').toLowerCase().trim();
  if (statusNorm !== 'present' && statusNorm !== 'late' && statusNorm !== 'checked in') {
    return finalResult(null);
  }

  const ymd = String(params.shiftDate || '').trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return finalResult(null);

  const isFlexible = String(params.shift?.shiftType || '').toUpperCase() === 'FLEXIBLE';
  const startHm = !isFlexible ? parseShiftHm(params.shift?.startTime) : null;
  const endHm = !isFlexible ? parseShiftHm(params.shift?.endTime) : null;

  let shiftEndInstant: Date;
  if (startHm && endHm) {
    const startMins = startHm.hours * 60 + startHm.minutes;
    const endMins = endHm.hours * 60 + endHm.minutes;
    const endYmd = endMins <= startMins ? addDaysToYmd(ymd, 1) : ymd;
    shiftEndInstant = buildBusinessInstant(endYmd, endHm.hours, endHm.minutes, 0, tz);
  } else {
    const reqHrs = Number(params.shift?.workingHours || 9) || 9;
    const checkInInstant =
      params.checkIn instanceof Date
        ? params.checkIn
        : new Date(String(params.checkIn));
    shiftEndInstant = !Number.isNaN(checkInInstant.getTime())
      ? new Date(checkInInstant.getTime() + reqHrs * 3_600_000)
      : buildBusinessInstant(ymd, 18, 0, 0, tz);
  }

  const now = params.now || new Date();
  if (now.getTime() < shiftEndInstant.getTime()) {
    return {
      isProvisionalPending: true,
      shiftEndInstant,
      lastPunchTime: checkOutStr,
      displayCheckOut: null,
      displayStatusOverride: 'Checked In',
      suppressHalfDay: true,
    };
  }

  return finalResult(shiftEndInstant);
}

export { addDaysToYmd };
