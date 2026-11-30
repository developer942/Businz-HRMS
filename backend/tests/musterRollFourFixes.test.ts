import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockQuery, mockGetEmployeeById, mockRecordLog } = vi.hoisted(() => ({
  mockQuery: vi.fn(),
  mockGetEmployeeById: vi.fn(),
  mockRecordLog: vi.fn(),
}));

vi.mock('../src/config/database.js', () => ({
  query: mockQuery,
}));

vi.mock('../src/repositories/employeeRepository.js', () => ({
  employeeRepository: {
    getEmployeeById: mockGetEmployeeById,
  },
}));

vi.mock('../src/repositories/auditRepository.js', () => ({
  auditRepository: {
    recordLog: mockRecordLog,
  },
}));

import {
  correctAttendance,
  mapCorrectionStatusToDbEnum,
} from '../src/controllers/attendanceController.js';
import { calculateCalendarDayPayrollAttendance as backendCalc } from '../src/services/calculationEngine.js';
import { calculateCalendarDayPayrollAttendance as frontendCalc } from '../../frontend/src/services/attendanceCalculationEngine';

function makeMockRes() {
  const res: any = {
    statusCode: 200,
    body: null,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: any) {
      this.body = payload;
      return this;
    },
  };
  return res;
}

describe('Muster Roll 4 Fixes — Backend & Payroll Engine Verification', () => {
  const empUuid = '1d48e994-b05e-437d-9b6a-4a56cc5f3b93';
  const existingRowId = 'b62a8169-774c-4e38-b93b-6c0f7970a0ad';
  const dupRowId = 'c73b9270-885d-4f49-c04c-7d1a8a81b1be';

  beforeEach(() => {
    vi.clearAllMocks();
    mockGetEmployeeById.mockResolvedValue({
      id: empUuid,
      employeeId: 'VRM-047',
      firstName: 'Sherlin',
      lastName: 'R',
    });
    mockRecordLog.mockResolvedValue(undefined);
  });

  it('1. Persists Missed Punch-In (checkIn=null, checkOut=07:00 PM) without wiping checkOut', async () => {
    expect(mapCorrectionStatusToDbEnum('Missed Punch-In').dbStatus).toBe('Missing Punch');
    expect(mapCorrectionStatusToDbEnum('Missed Punch').dbStatus).toBe('Missing Punch');

    mockQuery
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({
        rows: [
          {
            id: existingRowId,
            employee_id: empUuid,
            date: '2026-11-20',
            shift_date: '2026-11-20',
            status: 'Missing Punch',
            check_in: null,
            check_out: '2026-11-20T13:30:00.000Z',
            working_hours: 0,
            calculated_ot_hours: 0,
            late_status: 'N/A',
            method: 'Manual Punch',
          },
        ],
      });

    const req: any = {
      user: { email: 'hr@businz.com', role: 'HR Manager', employeeId: 'VRM-028' },
      body: {
        employeeId: 'VRM-047',
        date: '2026-11-20',
        status: 'Missed Punch-In',
        checkIn: null,
        checkOut: '07:00 PM',
        reason: 'Missed Punch-In',
      },
    };
    const res = makeMockRes();
    const next = vi.fn();

    await correctAttendance(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    const [insertSql, insertParams] = mockQuery.mock.calls[1];
    expect(insertSql).toContain('INSERT INTO public.attendance_records');
    expect(insertParams[2]).toBe('Missing Punch');
    expect(insertParams[3]).toBeNull(); // check_in is null (Missed In)
    expect(insertParams[4]).toBe('2026-11-20T13:30:00.000Z'); // 07:00 PM IST preserved!
  });

  it('2. Cleans up duplicate attendance rows when overriding a Holiday row to Absent', async () => {
    mockQuery
      .mockResolvedValueOnce({
        rows: [
          { id: existingRowId, employee_id: empUuid, date: '2026-11-15', status: 'Holiday' },
          { id: dupRowId, employee_id: empUuid, date: '2026-11-15', status: 'Holiday' },
        ],
      })
      .mockResolvedValueOnce({
        rows: [
          {
            id: existingRowId,
            employee_id: empUuid,
            date: '2026-11-15',
            shift_date: '2026-11-15',
            status: 'Absent',
            check_in: null,
            check_out: null,
            working_hours: 0,
            calculated_ot_hours: 0,
            late_status: 'N/A',
            method: 'Manual Punch',
          },
        ],
      })
      .mockResolvedValueOnce({ rows: [] }); // duplicate cleanup DELETE

    const req: any = {
      user: { email: 'hr@businz.com', role: 'HR Manager', employeeId: 'VRM-028' },
      body: {
        employeeId: 'VRM-047',
        date: '2026-11-15',
        status: 'Absent',
        checkIn: null,
        checkOut: null,
        reason: 'Regularized from Muster Roll: A',
      },
    };
    const res = makeMockRes();
    const next = vi.fn();

    await correctAttendance(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(200);
    expect(mockQuery).toHaveBeenCalledTimes(3);
    expect(mockQuery.mock.calls[1][1][0]).toBe('Absent');
    expect(mockQuery.mock.calls[2][0]).toContain('DELETE FROM public.attendance_records');
  });

  it('3. Honors manual Holiday/Sunday -> Absent override as 1 LOP (not Paid Holiday) in both backend & frontend payroll engines', () => {
    const commonParams = {
      month: 11,
      year: 2026,
      employeeId: 'VRM-028',
      joiningDate: '2025-01-01',
      weeklyOff: 'Sunday',
      holidays: [{ date: '2026-11-10', name: 'Company Holiday' }],
      evaluationCutoffDate: '2026-11-30',
      attendanceRecords: [
        // Manually mark Sunday 2026-11-15 as Absent
        { employeeId: 'VRM-028', date: '2026-11-15', status: 'Absent', method: 'Manual Punch' },
        // Manually mark Public Holiday 2026-11-10 as Absent
        { employeeId: 'VRM-028', date: '2026-11-10', status: 'Absent', method: 'Manual Punch' },
        // Present on all 24 other working days (Nov 2-7, 9, 11-14, 16-21, 23-28, 30)
        ...[2, 3, 4, 5, 6, 7, 9, 11, 12, 13, 14, 16, 17, 18, 19, 20, 21, 23, 24, 25, 26, 27, 28, 30].map(d => ({
          employeeId: 'VRM-028',
          date: `2026-11-${String(d).padStart(2, '0')}`,
          status: 'Present',
          checkIn: '09:30 AM',
          checkOut: '06:30 PM',
          workingHours: 9,
        })),
      ],
      leaveRequests: [],
    };

    const be = backendCalc(commonParams);
    const fe = frontendCalc(commonParams);

    // Nov 2026 has 5 Sundays (1, 8, 15, 22, 29) and 1 weekday holiday (Nov 10)
    // With Nov 15 (Sun) and Nov 10 (Holiday) manually marked Absent:
    // paidWeekOffDays = 4 (not 5), paidHolidayDays = 0 (not 1), lopDays = 2, paidDays = 28
    expect(be.paidWeekOffDays).toBe(4);
    expect(be.paidHolidayDays).toBe(0);
    expect(be.lopDays).toBe(2);
    expect(be.totalPaidDays).toBe(28);

    expect(fe.paidWeekOffDays).toBe(4);
    expect(fe.paidHolidayDays).toBe(0);
    expect(fe.lopDays).toBe(2);
    expect(fe.totalPaidDays).toBe(28);
  });

  it('4. Excludes unmarked pre-joining days from LOP/Holidays for month-end joiner, while honoring explicit pre-joining Present override', () => {
    const baseParams = {
      month: 11,
      year: 2026,
      employeeId: 'VRM-047',
      joiningDate: '2026-11-30',
      weeklyOff: 'Sunday',
      holidays: [],
      evaluationCutoffDate: '2026-11-30',
      attendanceRecords: [
        { employeeId: 'VRM-047', date: '2026-11-30', status: 'Present', checkIn: '09:30 AM', checkOut: '06:30 PM', workingHours: 9 },
      ],
      leaveRequests: [],
    };

    const beDefault = backendCalc(baseParams);
    const feDefault = frontendCalc(baseParams);

    expect(beDefault.eligibleDays).toBe(1);
    expect(beDefault.presentDays).toBe(1);
    expect(beDefault.lopDays).toBe(0);
    expect(beDefault.paidWeekOffDays).toBe(0);
    expect(feDefault.eligibleDays).toBe(1);
    expect(feDefault.presentDays).toBe(1);
    expect(feDefault.lopDays).toBe(0);

    // Now HR manually overrides pre-joining 2026-11-28 to Present
    const withOverride = {
      ...baseParams,
      attendanceRecords: [
        ...baseParams.attendanceRecords,
        { employeeId: 'VRM-047', date: '2026-11-28', status: 'Present', checkIn: '09:30 AM', checkOut: '06:30 PM', workingHours: 9, method: 'Manual Punch' },
      ],
    };
    const beOver = backendCalc(withOverride);
    const feOver = frontendCalc(withOverride);

    expect(beOver.eligibleDays).toBe(2);
    expect(beOver.presentDays).toBe(2);
    expect(beOver.lopDays).toBe(0);
    expect(feOver.eligibleDays).toBe(2);
    expect(feOver.presentDays).toBe(2);
    expect(feOver.lopDays).toBe(0);
  });
});
