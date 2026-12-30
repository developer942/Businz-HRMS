import type { AttendanceRecord, Employee, Shift } from '../types/hrms';
import { formatTimeDisplay } from './dateUtils';

export interface ProvisionalBiometricCheckoutState {
  /** True when the current check-out is a temporary mid-shift biometric scan and shift has not ended yet. */
  isProvisionalPending: boolean;
  /** Formatted last biometric punch time (e.g. "01:15 PM") while shift is still running; null once shift ends. */
  lastPunchDisplay: string | null;
  /** Exact shift end instant in UTC (computed in Asia/Kolkata IST, handling overnight night shifts). */
  shiftEndInstant: Date | null;
}

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000; // Asia/Kolkata UTC+05:30

function parseHm(raw?: string | null): { hours: number; minutes: number } | null {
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

function normalizeYmd(raw?: string | null): string | null {
  const s = String(raw || '').trim();
  if (!s) return null;
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(s);
  return m ? m[1] : null;
}

function addDaysYmd(ymd: string, deltaDays: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + deltaDays));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

function buildIstInstant(ymd: string, hours: number, minutes: number): Date {
  const [y, m, d] = ymd.split('-').map(Number);
  const wallUtcMs = Date.UTC(y, (m || 1) - 1, d || 1, hours, minutes, 0, 0);
  return new Date(wallUtcMs - IST_OFFSET_MS);
}

/**
 * Resolves the employee's assigned shift for a given attendance record.
 */
export function resolveShiftForAttendanceRecord(
  rec: Partial<AttendanceRecord> & Record<string, any>,
  shifts: Shift[] = [],
  employee?: Partial<Employee> | null
): Shift | null {
  if (!Array.isArray(shifts) || shifts.length === 0) return null;

  const shiftId = String(rec?.shiftId || rec?.shift_id || '').trim().toLowerCase();
  if (shiftId) {
    const byId = shifts.find((s) => String(s.id || '').trim().toLowerCase() === shiftId);
    if (byId) return byId;
  }

  const empCode = String(employee?.employeeId || rec?.employeeId || '').trim().toLowerCase();
  const empUuid = String(employee?.id || '').trim().toLowerCase();
  const workShift = String(employee?.workShift || rec?.shiftName || '').trim().toLowerCase();

  if (empCode || empUuid) {
    const byAssign = shifts.find(
      (s) =>
        Array.isArray((s as any).assignments) &&
        (s as any).assignments.some((a: any) => {
          const aId = String(typeof a === 'string' ? a : a?.employeeId || '').trim().toLowerCase();
          const isAct = typeof a === 'string' || a?.status !== 'INACTIVE';
          return isAct && Boolean(aId) && (aId === empCode || (empUuid && aId === empUuid));
        })
    );
    if (byAssign) return byAssign;
  }

  if (workShift) {
    const byName = shifts.find(
      (s) =>
        String(s.id || '').trim().toLowerCase() === workShift ||
        String(s.shiftName || '').trim().toLowerCase() === workShift
    );
    if (byName) return byName;
  }

  return shifts[0] || null;
}

/**
 * Computes the exact shift end instant (in Asia/Kolkata IST) for `shiftDate`.
 * Properly handles:
 * - Normal day shifts (e.g., 09:30 -> 18:30 on same date)
 * - Overnight night shifts (e.g., 22:00 -> 07:00 -> next calendar day 07:00 IST)
 * - Flexible shifts without fixed endTime (uses checkIn + shift workingHours)
 */
export type ShiftTimingLike = {
  startTime?: string | null;
  endTime?: string | null;
  workingHours?: number | null;
  shiftType?: string | null;
};

export function computeShiftEndInstantIst(params: {
  shiftDate: string;
  shift?: ShiftTimingLike | null;
  checkIn?: string | null;
}): Date | null {
  const ymd = normalizeYmd(params.shiftDate);
  if (!ymd) return null;

  const isFlexible = String(params.shift?.shiftType || '').toUpperCase() === 'FLEXIBLE';
  const startHm = !isFlexible ? parseHm(params.shift?.startTime) : null;
  const endHm = !isFlexible ? parseHm(params.shift?.endTime) : null;

  if (startHm && endHm) {
    const startMins = startHm.hours * 60 + startHm.minutes;
    const endMins = endHm.hours * 60 + endHm.minutes;
    const endYmd = endMins <= startMins ? addDaysYmd(ymd, 1) : ymd;
    return buildIstInstant(endYmd, endHm.hours, endHm.minutes);
  }

  // Flexible shift or shift missing endTime: compute checkIn + required shift workingHours (default 9h)
  const requiredHrs = Number(params.shift?.workingHours || 9) || 9;
  const rawIn = String(params.checkIn || '').trim();
  if (rawIn) {
    const parsedIso = rawIn.includes('T') ? new Date(rawIn) : null;
    if (parsedIso && !Number.isNaN(parsedIso.getTime())) {
      return new Date(parsedIso.getTime() + requiredHrs * 3_600_000);
    }
    const inHm = parseHm(rawIn);
    if (inHm) {
      return new Date(buildIstInstant(ymd, inHm.hours, inHm.minutes).getTime() + requiredHrs * 3_600_000);
    }
  }

  // Fallback standard day shift end: 18:00 IST on shiftDate
  return buildIstInstant(ymd, 18, 0);
}

/**
 * Determines whether a biometric record's check-out is still provisional because
 * the employee's assigned shift has not ended yet:
 * - While shift is running: hide temporary check-out and "Half Day"; show "Checked In" + "Last punch: <time>".
 * - Once shift end time passes: show final check-out (including early leaves and overtime updates) and normal status.
 * - Mobile check-outs (`checkOutProvisional === false`) and HR manual corrections are NEVER hidden.
 */
export function resolveProvisionalBiometricCheckout(
  rec: (Partial<AttendanceRecord> & Record<string, any>) | null | undefined,
  options?: {
    shifts?: Shift[];
    shift?: ShiftTimingLike | null;
    employee?: Partial<Employee> | null;
    now?: Date;
  }
): ProvisionalBiometricCheckoutState {
  if (!rec) {
    return { isProvisionalPending: false, lastPunchDisplay: null, shiftEndInstant: null };
  }

  const isProvisional = Boolean(rec.checkOutProvisional ?? rec.check_out_provisional ?? false);
  if (!isProvisional) {
    return { isProvisionalPending: false, lastPunchDisplay: null, shiftEndInstant: null };
  }

  const checkInRaw = String(rec.checkIn ?? rec.check_in ?? '').trim();
  const checkOutRaw = String(rec.checkOut ?? rec.check_out ?? '').trim();
  const hasIn = Boolean(checkInRaw && checkInRaw !== '--:--');
  const hasOut = Boolean(
    checkOutRaw &&
      checkOutRaw !== '--:--' &&
      !checkOutRaw.toLowerCase().includes('progress')
  );
  if (!hasIn || !hasOut) {
    return { isProvisionalPending: false, lastPunchDisplay: null, shiftEndInstant: null };
  }

  // Never hide explicit HR / CEO manual corrections or non-working / fixed statuses
  const methodNorm = String(rec.method || '').toLowerCase().trim();
  const reasonNorm = String(rec.reason || '').toLowerCase();
  const isManualOverride =
    Boolean(rec.isCorrected ?? rec.is_corrected) ||
    methodNorm === 'manual punch' ||
    methodNorm === 'manual' ||
    methodNorm === 'manual correction' ||
    reasonNorm.includes('manual attendance') ||
    reasonNorm.includes('regularized from muster roll');
  if (isManualOverride) {
    return { isProvisionalPending: false, lastPunchDisplay: null, shiftEndInstant: null };
  }

  const statusNorm = String(rec.status || 'Present').toLowerCase().trim();
  if (statusNorm !== 'present' && statusNorm !== 'late' && statusNorm !== 'checked in') {
    return { isProvisionalPending: false, lastPunchDisplay: null, shiftEndInstant: null };
  }

  const shiftDate = normalizeYmd(rec.shiftDate || rec.shift_date || rec.date);
  if (!shiftDate) {
    return { isProvisionalPending: false, lastPunchDisplay: null, shiftEndInstant: null };
  }

  const resolvedShift =
    options?.shift ||
    resolveShiftForAttendanceRecord(rec, options?.shifts || [], options?.employee);

  const shiftEndInstant = computeShiftEndInstantIst({
    shiftDate,
    shift: resolvedShift,
    checkIn: checkInRaw,
  });

  if (!shiftEndInstant) {
    return { isProvisionalPending: false, lastPunchDisplay: null, shiftEndInstant: null };
  }

  const now = options?.now || new Date();
  if (now.getTime() < shiftEndInstant.getTime()) {
    const formatted = formatTimeDisplay(checkOutRaw, checkOutRaw);
    return {
      isProvisionalPending: true,
      lastPunchDisplay: formatted && formatted !== '--:--' ? formatted : checkOutRaw,
      shiftEndInstant,
    };
  }

  return {
    isProvisionalPending: false,
    lastPunchDisplay: null,
    shiftEndInstant,
  };
}
