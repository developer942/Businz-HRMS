import { describe, it, expect, vi, afterEach } from 'vitest';
import jwt from 'jsonwebtoken';
import { env } from '../src/config/env.js';
import { app } from '../src/app.js';
import {
  DEFAULT_ATTENDANCE_DAY_START_TIME,
  computeOpenSessionCutoff,
  isOpenSessionExpiredAtInstant,
  normalizeAttendanceDayStartTime,
  resolveAttendanceDayWindow,
} from '../src/services/attendanceDayEngine.js';
import {
  evaluateBackendShiftAttendance,
  resolveOvernightAttendanceSession,
} from '../src/services/shiftAttendanceEngine.js';
import { expireOverdueAttendanceSessions } from '../src/services/attendanceSessionExpiryService.js';
import { shiftRepository } from '../src/repositories/shiftRepository.js';
import { settingsRepository } from '../src/repositories/settingsRepository.js';
import { evaluateShiftAttendance } from '../../frontend/src/services/shiftAttendanceEngine.js';
import {
  resolveAttendanceDayWindow as resolveWebDayWindow,
  isOpenSessionExpiredAtInstant as isWebSessionExpired,
} from '../../frontend/src/services/attendanceDayEngine.js';
import { buildPagarBookMusterRollExcelData } from '../../frontend/src/utils/pagarBookMusterRollExporter.js';
import type { AttendanceLogRecord, ShiftRecord } from '../src/types/hrms.js';

const DAY_SHIFT_9_TO_6: ShiftRecord = {
  id: 'SH-DAY-9-6',
  shiftName: 'General Day Shift (09:00 AM - 06:00 PM)',
  startTime: '09:00',
  endTime: '18:00',
  breakDurationMins: 0,
  workingHours: 9.0,
  gracePeriodMins: 15,
  color: '#0E7490',
};

const OVERNIGHT_SHIFT_10PM_TO_7AM: ShiftRecord = {
  id: 'SH-NIGHT-22-07',
  shiftName: 'Night Shift (10:00 PM - 07:00 AM)',
  startTime: '22:00',
  endTime: '07:00',
  breakDurationMins: 60,
  workingHours: 9.0,
  gracePeriodMins: 15,
  color: '#1E293B',
};

// Include all 7 days in workingDays when testing 05 Dec 2026 (Sat) -> 06 Dec 2026 (Sun)
// so weekly-off filtering does not mask the 05:00 AM day rollover behavior.
const WEB_EMPLOYEE: any = {
  id: 'emp-uuid-027',
  employeeId: 'VRM-027',
  firstName: 'Ahilesh',
  lastName: 'K',
  department: 'Production',
  designation: 'Engineer',
  workShift: DAY_SHIFT_9_TO_6.shiftName,
  workingDays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
  status: 'Active',
};

const WEB_STANDARD_WEEKDAY_EMPLOYEE: any = {
  ...WEB_EMPLOYEE,
  id: 'emp-uuid-028',
  employeeId: 'VRM-028',
  workingDays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
};

const WEB_NIGHT_EMPLOYEE: any = {
  ...WEB_EMPLOYEE,
  id: 'emp-uuid-099',
  employeeId: 'VRM-099',
  workShift: OVERNIGHT_SHIFT_10PM_TO_7AM.shiftName,
};

function makeOpenDayPunch(dateStr = '2026-12-05', checkIn = '09:00', empId = 'VRM-027'): AttendanceLogRecord {
  return {
    id: `att-${empId}-${dateStr}`,
    employeeId: empId,
    date: dateStr,
    shiftDate: dateStr,
    shiftId: DAY_SHIFT_9_TO_6.id,
    checkIn,
    workingHours: 0,
    status: 'Present',
    method: 'Face Scan',
    inGeofence: true,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('BUSINZ HRMS — 05:00 AM Attendance Day Cycle (Asia/Kolkata) Mandatory Suite', () => {
  it('1. Attendance Day Window runs 05:00 AM -> Next Day 05:00 AM IST (Backend & Web parity)', () => {
    // 05 Dec 23:59 IST -> still 05 Dec
    const dec05_2359 = new Date('2026-12-05T23:59:00+05:30');
    expect(resolveAttendanceDayWindow(dec05_2359).attendanceDate).toBe('2026-12-05');
    expect(resolveWebDayWindow(dec05_2359).attendanceDate).toBe('2026-12-05');

    // 06 Dec 00:30, 01:00, 02:00, 04:59 IST -> STILL 05 Dec (no midnight reset!)
    for (const iso of [
      '2026-12-06T00:30:00+05:30',
      '2026-12-06T01:00:00+05:30',
      '2026-12-06T02:00:00+05:30',
      '2026-12-06T04:59:59+05:30',
    ]) {
      const inst = new Date(iso);
      expect(resolveAttendanceDayWindow(inst).attendanceDate).toBe('2026-12-05');
      expect(resolveWebDayWindow(inst).attendanceDate).toBe('2026-12-05');
    }

    // 06 Dec 05:00:00 IST -> rolls cleanly to 06 Dec!
    const dec06_0500 = new Date('2026-12-06T05:00:00+05:30');
    expect(resolveAttendanceDayWindow(dec06_0500).attendanceDate).toBe('2026-12-06');
    expect(resolveWebDayWindow(dec06_0500).attendanceDate).toBe('2026-12-06');
  });

  it('2. Punch Out at 11:59 PM, 12:30 AM, 01:00 AM, and 02:00 AM remain linked to 05 Dec (Backend + Web consistent)', () => {
    const openLog = makeOpenDayPunch('2026-12-05', '09:00');
    const scenarios = [
      { label: '11:59 PM', wall: new Date(2026, 11, 5, 23, 59, 0), outIso: '2026-12-05T23:59:00+05:30', expectedMins: 14 * 60 + 59 },
      { label: '12:30 AM', wall: new Date(2026, 11, 6, 0, 30, 0), outIso: '2026-12-06T00:30:00+05:30', expectedMins: 15 * 60 + 30 },
      { label: '01:00 AM', wall: new Date(2026, 11, 6, 1, 0, 0), outIso: '2026-12-06T01:00:00+05:30', expectedMins: 16 * 60 },
      { label: '02:00 AM', wall: new Date(2026, 11, 6, 2, 0, 0), outIso: '2026-12-06T02:00:00+05:30', expectedMins: 17 * 60 },
    ];

    for (const sc of scenarios) {
      // Backend shift-status evaluation
      const backendEval = evaluateBackendShiftAttendance({
        employeeId: 'VRM-027',
        assignedShift: DAY_SHIFT_9_TO_6,
        attendanceLogs: [openLog],
        now: sc.wall,
        attendanceDayStartTime: DEFAULT_ATTENDANCE_DAY_START_TIME,
      });
      expect(backendEval.state, `Backend state at ${sc.label}`).toBe('CHECKED_IN');
      expect(backendEval.canCheckOut, `Backend canCheckOut at ${sc.label}`).toBe(true);
      expect(backendEval.canCheckIn, `Backend canCheckIn at ${sc.label}`).toBe(false);
      expect(backendEval.shiftDate, `Backend shiftDate at ${sc.label}`).toBe('2026-12-05');

      // Web frontend evaluation (must match backend button state!)
      const webEval = evaluateShiftAttendance({
        employee: WEB_EMPLOYEE,
        shifts: [DAY_SHIFT_9_TO_6 as any],
        attendanceRecords: [openLog as any],
        now: sc.wall,
        attendanceDayStartTime: DEFAULT_ATTENDANCE_DAY_START_TIME,
      });
      expect(webEval.state, `Web state at ${sc.label}`).toBe('CHECKED_IN');
      expect(webEval.canCheckOut, `Web canCheckOut at ${sc.label}`).toBe(true);
      expect(webEval.canCheckIn, `Web canCheckIn at ${sc.label}`).toBe(false);
      expect(webEval.shiftDate, `Web shiftDate at ${sc.label}`).toBe('2026-12-05');

      // Exact elapsed duration & OT calculation (05 Dec 09:00 AM -> Punch Out)
      const calc = resolveOvernightAttendanceSession({
        attendanceDate: '2026-12-05',
        checkIn: '2026-12-05T09:00:00+05:30',
        checkOut: sc.outIso,
        unpaidBreakMinutes: 0,
        otThresholdHours: 9,
        otEligible: true,
        otEligibleAfterMinutes: 30,
        roundToNearest30Minutes: true,
        timeZone: 'Asia/Kolkata',
      });
      expect(calc.isValid, `Session valid at ${sc.label}`).toBe(true);
      expect(calc.attendanceDate).toBe('2026-12-05');
      expect(calc.elapsedMinutes).toBe(sc.expectedMins);
      if (sc.label === '02:00 AM') {
        expect(calc.workingHours).toBe(17);
        expect(calc.otHours).toBe(8); // 17h - 9h threshold = 8h OT
        expect(calc.isOvernight).toBe(true);
      }
    }
  });

  it('3. Miss Punch Out at 05:00 AM: expires unclosed 05 Dec session without fake checkout, does NOT show previous Punch Out', () => {
    const openLog = makeOpenDayPunch('2026-12-05', '09:00');
    const at5AmInst = new Date('2026-12-06T05:00:00+05:30');
    const at5AmWall = new Date(2026, 11, 6, 5, 0, 0);

    // Cutoff check triggers right at 05:00 AM (NOT at 04:59:59 AM)
    expect(
      isOpenSessionExpiredAtInstant({
        recordDateStr: '2026-12-05',
        nowInstant: new Date('2026-12-06T04:59:59+05:30'),
        assignedShift: DAY_SHIFT_9_TO_6,
      })
    ).toBe(false);
    expect(
      isOpenSessionExpiredAtInstant({
        recordDateStr: '2026-12-05',
        nowInstant: at5AmInst,
        assignedShift: DAY_SHIFT_9_TO_6,
      })
    ).toBe(true);
    expect(
      isWebSessionExpired({
        recordDateStr: '2026-12-05',
        nowInstant: at5AmInst,
        assignedShift: DAY_SHIFT_9_TO_6,
      })
    ).toBe(true);

    // Backend evaluation at 05:00 AM: previous session expired, NEVER shows Punch Out!
    const backendAt5 = evaluateBackendShiftAttendance({
      employeeId: 'VRM-027',
      assignedShift: DAY_SHIFT_9_TO_6,
      attendanceLogs: [openLog],
      now: at5AmWall,
    });
    expect(backendAt5.canCheckOut).toBe(false);
    expect(backendAt5.state).toBe('UPCOMING'); // 09:00 AM shift opens at 06:00 AM
    expect(backendAt5.shiftDate).toBe('2026-12-06');
    expect(backendAt5.expiredPreviousSession?.id).toBe(openLog.id);
    expect(backendAt5.expiredPreviousSession?.checkOut).toBeUndefined(); // No fake check-out timestamp!

    // Web evaluation at 05:00 AM: matches backend (canCheckOut = false, UPCOMING for 06 Dec)
    const webAt5 = evaluateShiftAttendance({
      employee: WEB_EMPLOYEE,
      shifts: [DAY_SHIFT_9_TO_6 as any],
      attendanceRecords: [openLog as any],
      now: at5AmWall,
    });
    expect(webAt5.canCheckOut).toBe(false);
    expect(webAt5.state).toBe('UPCOMING');
    expect(webAt5.shiftDate).toBe('2026-12-06');

    // Also verify standard Mon-Sat employee on Mon Dec 7 -> Tue Dec 8 at 05:00 AM
    const monOpenLog = makeOpenDayPunch('2026-12-07', '09:00', 'VRM-028');
    const webTueAt5 = evaluateShiftAttendance({
      employee: WEB_STANDARD_WEEKDAY_EMPLOYEE,
      shifts: [DAY_SHIFT_9_TO_6 as any],
      attendanceRecords: [monOpenLog as any],
      now: new Date(2026, 11, 8, 5, 0, 0),
    });
    expect(webTueAt5.canCheckOut).toBe(false);
    expect(webTueAt5.state).toBe('UPCOMING');
    expect(webTueAt5.shiftDate).toBe('2026-12-08');
  });

  it('4. New Punch In at 06:00 AM and 07:00 AM (9 AM shift early check-in preserved even after Miss Punch Out)', () => {
    const expiredPrevLog: AttendanceLogRecord = {
      ...makeOpenDayPunch('2026-12-05', '09:00'),
      status: 'Missing Punch',
      checkOut: undefined,
    };

    for (const [hour, label] of [
      [6, '06:00 AM'],
      [7, '07:00 AM'],
    ] as const) {
      const nowWall = new Date(2026, 11, 6, hour, 0, 0);

      const backendEval = evaluateBackendShiftAttendance({
        employeeId: 'VRM-027',
        assignedShift: DAY_SHIFT_9_TO_6,
        attendanceLogs: [expiredPrevLog],
        now: nowWall,
      });
      expect(backendEval.state, `Backend at ${label}`).toBe('CHECK_IN_AVAILABLE');
      expect(backendEval.canCheckIn, `Backend canCheckIn at ${label}`).toBe(true);
      expect(backendEval.canCheckOut, `Backend canCheckOut at ${label}`).toBe(false);
      expect(backendEval.shiftDate, `Backend shiftDate at ${label}`).toBe('2026-12-06');
      expect(backendEval.expectedStatus).toBe('Present');

      const webEval = evaluateShiftAttendance({
        employee: WEB_EMPLOYEE,
        shifts: [DAY_SHIFT_9_TO_6 as any],
        attendanceRecords: [expiredPrevLog as any],
        now: nowWall,
      });
      expect(webEval.state, `Web at ${label}`).toBe('CHECK_IN_AVAILABLE');
      expect(webEval.canCheckIn, `Web canCheckIn at ${label}`).toBe(true);
      expect(webEval.canCheckOut, `Web canCheckOut at ${label}`).toBe(false);
      expect(webEval.shiftDate, `Web shiftDate at ${label}`).toBe('2026-12-06');
    }

    // Standard Mon-Sat employee on Tue Dec 8 at 06:00 AM & 07:00 AM after Mon Miss Punch Out
    const monMissPunch: AttendanceLogRecord = {
      ...makeOpenDayPunch('2026-12-07', '09:00', 'VRM-028'),
      status: 'Missing Punch',
      checkOut: undefined,
    };
    for (const hour of [6, 7]) {
      const webTue = evaluateShiftAttendance({
        employee: WEB_STANDARD_WEEKDAY_EMPLOYEE,
        shifts: [DAY_SHIFT_9_TO_6 as any],
        attendanceRecords: [monMissPunch as any],
        now: new Date(2026, 11, 8, hour, 0, 0),
      });
      expect(webTue.state).toBe('CHECK_IN_AVAILABLE');
      expect(webTue.canCheckIn).toBe(true);
      expect(webTue.canCheckOut).toBe(false);
      expect(webTue.shiftDate).toBe('2026-12-08');
    }
  });

  it('5. Valid overnight shift (10:00 PM - 07:00 AM) is NOT closed at 05:00 AM and allows Punch Out at 07:05 AM', () => {
    const nightOpenLog: AttendanceLogRecord = {
      id: 'att-night-05',
      employeeId: 'VRM-099',
      date: '2026-12-05',
      shiftDate: '2026-12-05',
      shiftId: OVERNIGHT_SHIFT_10PM_TO_7AM.id,
      checkIn: '22:00',
      workingHours: 0,
      status: 'Present',
      method: 'Face Scan',
      inGeofence: true,
    };

    // At 06 Dec 05:00 AM, 06:30 AM, AND 07:05 AM: MUST remain CHECKED_IN (NOT expired!)
    for (const [h, m, iso] of [
      [5, 0, '2026-12-06T05:00:00+05:30'],
      [6, 30, '2026-12-06T06:30:00+05:30'],
      [7, 5, '2026-12-06T07:05:00+05:30'],
    ] as const) {
      expect(
        isOpenSessionExpiredAtInstant({
          recordDateStr: '2026-12-05',
          nowInstant: new Date(iso),
          assignedShift: OVERNIGHT_SHIFT_10PM_TO_7AM,
        })
      ).toBe(false);

      const wall = new Date(2026, 11, 6, h, m, 0);
      const bEval = evaluateBackendShiftAttendance({
        employeeId: 'VRM-099',
        assignedShift: OVERNIGHT_SHIFT_10PM_TO_7AM,
        attendanceLogs: [nightOpenLog],
        now: wall,
      });
      expect(bEval.state).toBe('CHECKED_IN');
      expect(bEval.canCheckOut).toBe(true);
      expect(bEval.canCheckIn).toBe(false);
      expect(bEval.shiftDate).toBe('2026-12-05');

      const wEval = evaluateShiftAttendance({
        employee: WEB_NIGHT_EMPLOYEE,
        shifts: [OVERNIGHT_SHIFT_10PM_TO_7AM as any],
        attendanceRecords: [nightOpenLog as any],
        now: wall,
      });
      expect(wEval.state).toBe('CHECKED_IN');
      expect(wEval.canCheckOut).toBe(true);
      expect(wEval.shiftDate).toBe('2026-12-05');
    }

    // Past shift end (07:00 AM) + 2h grace (= 09:00 AM) -> expires cleanly at 09:01 AM!
    const cutoff = computeOpenSessionCutoff({
      recordDateStr: '2026-12-05',
      assignedShift: OVERNIGHT_SHIFT_10PM_TO_7AM,
    });
    expect(cutoff.isNightShift).toBe(true);
    expect(
      isOpenSessionExpiredAtInstant({
        recordDateStr: '2026-12-05',
        nowInstant: new Date('2026-12-06T09:01:00+05:30'),
        assignedShift: OVERNIGHT_SHIFT_10PM_TO_7AM,
      })
    ).toBe(true);
  });

  it('6. Configurable Attendance Day Start Time (default 05:00, custom 04:00 or 06:00)', () => {
    expect(normalizeAttendanceDayStartTime(undefined)).toBe('05:00');
    expect(normalizeAttendanceDayStartTime('04:00')).toBe('04:00');
    expect(normalizeAttendanceDayStartTime('06:00 AM')).toBe('06:00');
    expect(normalizeAttendanceDayStartTime('invalid')).toBe('05:00');

    // Custom 04:00 AM cutoff: 03:59 AM -> 05 Dec; 04:00 AM -> 06 Dec
    expect(resolveAttendanceDayWindow(new Date('2026-12-06T03:59:00+05:30'), '04:00').attendanceDate).toBe('2026-12-05');
    expect(resolveAttendanceDayWindow(new Date('2026-12-06T04:00:00+05:30'), '04:00').attendanceDate).toBe('2026-12-06');

    // Custom 06:00 AM cutoff: 05:30 AM -> still 05 Dec; 06:00 AM -> 06 Dec
    expect(resolveAttendanceDayWindow(new Date('2026-12-06T05:30:00+05:30'), '06:00').attendanceDate).toBe('2026-12-05');
    expect(resolveAttendanceDayWindow(new Date('2026-12-06T06:00:00+05:30'), '06:00').attendanceDate).toBe('2026-12-06');
  });

  it('7. expireOverdueAttendanceSessions DB sweep marks day-shift Miss Punch Out at 05:00 AM (check_out = NULL), auto-closes GPS trip, and preserves active overnight shift', async () => {
    vi.spyOn(settingsRepository, 'getAttendanceConfig').mockResolvedValue({
      attendanceDayStartTime: '05:00',
      attendanceTimezone: 'Asia/Kolkata',
    });
    vi.spyOn(shiftRepository, 'getShifts').mockResolvedValue([
      DAY_SHIFT_9_TO_6 as any,
      OVERNIGHT_SHIFT_10PM_TO_7AM as any,
    ]);

    const attRows = [
      {
        id: '11111111-1111-4111-8111-111111111111',
        employee_id: 'aaaa1111-1111-4111-8111-111111111111',
        date: '2026-12-05',
        shift_date: '2026-12-05',
        shift_id: DAY_SHIFT_9_TO_6.id,
        check_in: '2026-12-05T09:00:00+05:30',
        check_out: null as string | null,
        status: 'Present',
        tracking_session_id: '22222222-2222-4222-8222-222222222222',
        employee_code: 'VRM-027',
        work_shift: DAY_SHIFT_9_TO_6.shiftName,
      },
      {
        id: '33333333-3333-4333-8333-333333333333',
        employee_id: 'bbbb1111-1111-4111-8111-111111111111',
        date: '2026-12-05',
        shift_date: '2026-12-05',
        shift_id: OVERNIGHT_SHIFT_10PM_TO_7AM.id,
        check_in: '2026-12-05T22:00:00+05:30',
        check_out: null as string | null,
        status: 'Present',
        tracking_session_id: '44444444-4444-4444-8444-444444444444',
        employee_code: 'VRM-099',
        work_shift: OVERNIGHT_SHIFT_10PM_TO_7AM.shiftName,
      },
    ];
    const trips = [
      {
        id: '22222222-2222-4222-8222-222222222222',
        employee_id: 'aaaa1111-1111-4111-8111-111111111111',
        attendance_record_id: '11111111-1111-4111-8111-111111111111',
        status: 'Active',
        tracking_status: 'Travelling',
        gps_status: 'GPS Active',
        check_out_time: null as string | null,
        trip_start_time: '2026-12-05T09:00:00+05:30',
      },
      {
        id: '44444444-4444-4444-8444-444444444444',
        employee_id: 'bbbb1111-1111-4111-8111-111111111111',
        attendance_record_id: '33333333-3333-4333-8333-333333333333',
        status: 'Active',
        tracking_status: 'Travelling',
        gps_status: 'GPS Active',
        check_out_time: null as string | null,
        trip_start_time: '2026-12-05T22:00:00+05:30',
      },
    ];

    const mockClient: any = {
      query: vi.fn(async (sql: string, params: any[] = []) => {
        const s = sql.replace(/\s+/g, ' ').trim();
        if (s.includes('FROM public.attendance_records ar')) {
          const activeDay = params[0];
          const open = attRows.filter((r) => r.check_in && !r.check_out && r.status !== 'Missing Punch' && r.shift_date < activeDay);
          return { rows: open };
        }
        if (s.startsWith('UPDATE public.attendance_records')) {
          const rec = attRows.find((r) => r.id === params[0] && !r.check_out);
          if (!rec) return { rows: [] };
          // Assert SQL NEVER sets a fake check_out timestamp!
          expect(s).not.toContain('check_out =');
          rec.status = 'Missing Punch';
          return { rows: [{ id: rec.id }] };
        }
        if (s.startsWith('UPDATE public.field_trip_sessions')) {
          const matched = trips.filter(
            (t) =>
              t.status === 'Active' &&
              (t.attendance_record_id === params[0] || t.id === params[2] || t.id === params[0])
          );
          for (const t of matched) {
            expect(s).toContain('check_out_time = NULL');
            t.status = 'Auto Closed';
            t.tracking_status = 'Auto Closed (Missing Punch Out)';
            t.gps_status = 'GPS Off';
            t.check_out_time = null;
          }
          return { rows: matched.map((t) => ({ id: t.id })) };
        }
        if (s.includes('FROM public.field_trip_sessions fts')) {
          const cutoffIso = params[0];
          const openTrips = trips.filter((t) => t.status === 'Active' && new Date(t.trip_start_time) < new Date(cutoffIso));
          return { rows: openTrips };
        }
        if (s.includes('SELECT id FROM public.attendance_records')) {
          const rec = attRows.find((r) => r.id === params[0] && r.check_in && !r.check_out && r.status !== 'Missing Punch');
          return { rows: rec ? [{ id: rec.id }] : [] };
        }
        return { rows: [] };
      }),
    };

    // At 06 Dec 04:59 AM IST -> attendanceDate is still 05 Dec, ZERO sessions expired!
    const resBefore5 = await expireOverdueAttendanceSessions({
      nowInstant: new Date('2026-12-06T04:59:00+05:30'),
      client: mockClient,
      forceGlobal: true,
    });
    expect(resBefore5.attendanceDayDate).toBe('2026-12-05');
    expect(resBefore5.expiredAttendanceIds).toEqual([]);
    expect(resBefore5.closedTrackingTripIds).toEqual([]);
    expect(attRows[0].status).toBe('Present');
    expect(trips[0].status).toBe('Active');

    // At 06 Dec 05:00 AM IST -> Day shift expires to Missing Punch (check_out STILL NULL!) & its GPS trip Auto Closed;
    // Overnight shift (22:00 - 07:00) AND its GPS trip stay ACTIVE!
    const resAt5 = await expireOverdueAttendanceSessions({
      nowInstant: new Date('2026-12-06T05:00:00+05:30'),
      client: mockClient,
      forceGlobal: true,
    });
    expect(resAt5.attendanceDayDate).toBe('2026-12-06');
    expect(resAt5.expiredAttendanceIds).toEqual(['11111111-1111-4111-8111-111111111111']);
    expect(resAt5.closedTrackingTripIds).toEqual(['22222222-2222-4222-8222-222222222222']);

    // Day shift assertions: Miss Punch Out, ZERO fake check_out, GPS trip stopped
    expect(attRows[0].status).toBe('Missing Punch');
    expect(attRows[0].check_out).toBeNull();
    expect(trips[0].status).toBe('Auto Closed');
    expect(trips[0].gps_status).toBe('GPS Off');
    expect(trips[0].check_out_time).toBeNull();

    // Overnight shift assertions: untouched at 05:00 AM!
    expect(attRows[1].status).toBe('Present');
    expect(attRows[1].check_out).toBeNull();
    expect(trips[1].status).toBe('Active');
    expect(trips[1].gps_status).toBe('GPS Active');
  });

  it('8. Completed 02:00 AM Punch Out advances cleanly to 06 Dec next shift (Backend + Web parity, no skipped day)', () => {
    const completed05Dec: AttendanceLogRecord = {
      ...makeOpenDayPunch('2026-12-05', '09:00'),
      checkOut: '2026-12-06T02:00:00+05:30',
      workingHours: 17,
      otHours: 8,
      status: 'Present',
    };
    const at0205AmWall = new Date(2026, 11, 6, 2, 5, 0);

    const bEval = evaluateBackendShiftAttendance({
      employeeId: 'VRM-027',
      assignedShift: DAY_SHIFT_9_TO_6,
      attendanceLogs: [completed05Dec],
      now: at0205AmWall,
    });
    expect(bEval.canCheckIn).toBe(false);
    expect(bEval.canCheckOut).toBe(false);
    expect(bEval.shiftDate).toBe('2026-12-06');

    const wEval = evaluateShiftAttendance({
      employee: WEB_EMPLOYEE,
      shifts: [DAY_SHIFT_9_TO_6 as any],
      attendanceRecords: [completed05Dec as any],
      now: at0205AmWall,
    });
    expect(wEval.canCheckIn).toBe(false);
    expect(wEval.canCheckOut).toBe(false);
    expect(wEval.shiftDate).toBe('2026-12-06');
  });

  it('9. Attendance Settings API (GET / PUT /api/v1/settings/attendance) enforces RBAC, validation, and 05:00 default', async () => {
    let savedConfig = { attendanceDayStartTime: '05:00', attendanceTimezone: 'Asia/Kolkata' };
    vi.spyOn(settingsRepository, 'getAttendanceConfig').mockImplementation(async () => ({ ...savedConfig }));
    vi.spyOn(settingsRepository, 'updateAttendanceConfig').mockImplementation(async (cfg: any) => {
      savedConfig = {
        attendanceDayStartTime: normalizeAttendanceDayStartTime(cfg.attendanceDayStartTime),
        attendanceTimezone: cfg.attendanceTimezone || 'Asia/Kolkata',
      };
      return { ...savedConfig };
    });

    const hrToken = jwt.sign(
      { id: 'hr-1', employeeId: 'VRM-002', email: 'hr@businz.com', role: 'HR Manager', name: 'HR' },
      env.JWT_SECRET,
      { expiresIn: '1h' }
    );
    const empToken = jwt.sign(
      { id: 'emp-1', employeeId: 'VRM-027', email: 'emp@businz.com', role: 'Employee', name: 'Emp' },
      env.JWT_SECRET,
      { expiresIn: '1h' }
    );

    const server = app.listen(0);
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    try {
      // GET works for employee and returns default 05:00 Asia/Kolkata
      const getRes = await fetch(`http://127.0.0.1:${port}/api/v1/settings/attendance`, {
        headers: { Authorization: `Bearer ${empToken}` },
      });
      const getBody = await getRes.json();
      expect(getRes.status).toBe(200);
      expect(getBody.data.attendanceDayStartTime).toBe('05:00');
      expect(getBody.data.attendanceTimezone).toBe('Asia/Kolkata');

      // Non-admin Employee cannot PUT settings (403)
      const denyRes = await fetch(`http://127.0.0.1:${port}/api/v1/settings/attendance`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${empToken}` },
        body: JSON.stringify({ attendanceDayStartTime: '04:30' }),
      });
      expect(denyRes.status).toBe(403);

      // Invalid HH:MM rejected with 400
      const badRes = await fetch(`http://127.0.0.1:${port}/api/v1/settings/attendance`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${hrToken}` },
        body: JSON.stringify({ attendanceDayStartTime: '29:99' }),
      });
      expect(badRes.status).toBe(400);

      // HR can update attendanceDayStartTime -> persisted & reflected in GET
      const putRes = await fetch(`http://127.0.0.1:${port}/api/v1/settings/attendance`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${hrToken}` },
        body: JSON.stringify({ attendanceDayStartTime: '04:30', attendanceTimezone: 'Asia/Kolkata' }),
      });
      const putBody = await putRes.json();
      expect(putRes.status).toBe(200);
      expect(putBody.data.attendanceDayStartTime).toBe('04:30');
    } finally {
      server.close();
    }
  });

  it('10. Muster Roll Excel Export computes 17h 00m & 8h 00m OT for 05 Dec 09:00 AM -> 06 Dec 02:00 AM (never 5h or false HD/MU)', async () => {
    const res = await buildPagarBookMusterRollExcelData(
      [
        {
          id: 'emp-uuid-027',
          employeeId: 'VRM-027',
          firstName: 'Ahilesh',
          lastName: 'K',
          department: 'Floor',
          designation: 'Operator',
          workShift: DAY_SHIFT_9_TO_6.shiftName,
          status: 'Active',
          salary: 27000,
        } as any,
      ],
      [
        {
          id: 'att-dec05',
          employeeId: 'VRM-027',
          date: '2026-12-05',
          shiftDate: '2026-12-05',
          checkIn: '2026-12-05T09:00:00+05:30',
          checkOut: '2026-12-06T02:00:00+05:30',
          workingHours: 17,
          otHours: 8,
          status: 'Present',
          method: 'Face Scan',
        } as any,
      ],
      [],
      '2026-12-05',
      '2026-12-05',
      'BUSINZ',
      [DAY_SHIFT_9_TO_6 as any],
      [],
      {
        overtimePolicy: {
          enabled: true,
          wageBase: 'GROSS',
          divisorMode: 'CALENDAR_DAYS',
          defaultMultiplier: '1x Salary',
          roundToNearest30Minutes: true,
          otEligibleAfterMinutes: 30,
        } as any,
        departmentOtPolicies: [{ department: 'Floor', otAllowed: true } as any],
      }
    );

    // Status row must be 1P (Full Present), WH row must be 17h 00m, OT row must be 8h 00m
    const statusRow = res.aoaRows.find((r) => r[7] === 'Attendance Status');
    const whRow = res.aoaRows.find((r) => r[7] === 'WH (Working Hrs)');
    const otRow = res.aoaRows.find((r) => r[7] === 'OT (Overtime Hrs)');
    expect(statusRow?.[8]).toBe('1P');
    expect(whRow?.[8]).toBe('17h 00m');
    expect(otRow?.[8]).toBe('8h 00m');
  });
});
