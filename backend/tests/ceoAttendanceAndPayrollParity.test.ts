import { describe, it, expect, vi, afterEach } from 'vitest';
import { attendanceRepository } from '../src/repositories/attendanceRepository.js';
import { employeeRepository } from '../src/repositories/employeeRepository.js';

describe('CEO Dashboard Active Headcount & Attendance Summary Parity', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('counts ONLY active non-CEO employees (36) and excludes 9 inactive + CEO, deduplicating today attendance', async () => {
    vi.spyOn(attendanceRepository, 'getCompanyTimezone').mockResolvedValue('Asia/Kolkata');

    // Simulate 36 active non-CEO staff + 1 CEO (getAllEmployees({ includeInactive: false }))
    const activeEmployees: any[] = [
      { id: 'uuid-ceo', employeeId: 'VRM-001', firstName: 'Velmurugan', lastName: 'M', designation: 'CEO', status: 'Active' },
      ...Array.from({ length: 36 }, (_, idx) => ({
        id: `uuid-emp-${idx + 2}`,
        employeeId: `VRM-${String(idx + 2).padStart(3, '0')}`,
        firstName: `ActiveStaff`,
        lastName: `${idx + 2}`,
        designation: 'Executive',
        status: 'Active',
      })),
      // Guard: even if a leaked inactive row somehow appears, getTodaySummary must exclude it
      { id: 'uuid-inactive-1', employeeId: 'VRM-040', firstName: 'Aminth', lastName: 'Rana', designation: 'Helper', status: 'Inactive' },
    ];

    const empSpy = vi.spyOn(employeeRepository, 'getAllEmployees').mockResolvedValue(activeEmployees);

    // 23 Present + 4 Late = 27 active present, PLUS 1 duplicate row for VRM-002, PLUS 1 stale row for inactive VRM-040
    const todayAttendance: any[] = [
      ...Array.from({ length: 23 }, (_, idx) => ({
        id: `att-p-${idx}`,
        employeeId: `VRM-${String(idx + 2).padStart(3, '0')}`,
        date: '2026-11-30',
        checkIn: '09:20 AM',
        status: 'Present',
        lateStatus: 'On Time',
        method: 'Face Scan',
      })),
      // Duplicate check-in row for VRM-002 should NOT double-count
      {
        id: 'att-dup-vrm2',
        employeeId: 'VRM-002',
        date: '2026-11-30',
        checkIn: '09:25 AM',
        status: 'Present',
        lateStatus: 'On Time',
        method: 'Face Scan',
      },
      ...Array.from({ length: 4 }, (_, idx) => ({
        id: `att-l-${idx}`,
        employeeId: `VRM-${String(idx + 25).padStart(3, '0')}`,
        date: '2026-11-30',
        checkIn: '10:25 AM',
        status: 'Late',
        lateStatus: 'Late (Warning 1/3)',
        lateDurationMinutes: 15,
        method: 'Face Scan',
      })),
      // Inactive employee attendance must be excluded
      {
        id: 'att-inactive-vrm40',
        employeeId: 'VRM-040',
        date: '2026-11-30',
        checkIn: '09:30 AM',
        status: 'Present',
        lateStatus: 'On Time',
        method: 'Face Scan',
      },
    ];

    vi.spyOn(attendanceRepository, 'getAll').mockResolvedValue(todayAttendance);

    const summary = await attendanceRepository.getTodaySummary('2026-11-30');

    expect(empSpy).toHaveBeenCalledWith(expect.objectContaining({ includeInactive: false, companyId: 'company-a' }));
    expect(summary.totalEmployees).toBe(36);
    expect(summary.presentCount).toBe(27);
    expect(summary.lateCount).toBe(4);
    expect(summary.onDutyCount).toBe(0);
    expect(summary.absentCount).toBe(9);
    expect(summary.attendancePercentage).toBe(75);
  });
});
