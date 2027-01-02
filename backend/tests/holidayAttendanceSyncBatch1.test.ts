import { describe, expect, it, vi, beforeEach } from 'vitest';

const { mockQuery, mockGetAllEmployees } = vi.hoisted(() => ({
  mockQuery: vi.fn(),
  mockGetAllEmployees: vi.fn(),
}));

vi.mock('../src/config/database.js', () => ({
  query: mockQuery,
  withTransaction: vi.fn(),
  hasDatabaseColumn: vi.fn().mockResolvedValue(true),
}));

vi.mock('../src/repositories/employeeRepository.js', () => ({
  employeeRepository: {
    getAllEmployees: mockGetAllEmployees,
  },
}));

import {
  attendanceRepository,
  extractFlatHolidays,
  findHolidayForDate,
  isDateWeeklyOffForEmployee,
  matchesHolidayLocation,
  selectCompanyHolidaysFromRows,
} from '../src/repositories/attendanceRepository.js';

describe('Batch 1 — Holiday Location, Multi-Day Range, Week-Off & Attendance Summary Sync', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('matchesHolidayLocation accepts All Sites & HQ / Corporate / Company Wide for any employee branch', () => {
    const companyWideValues = [
      '',
      'All',
      'All Sites',
      'All Sites & HQ',
      'All Sites & Corporate',
      'Company Wide (All Sites)',
      'All Locations',
      'All Branches',
    ];
    for (const loc of companyWideValues) {
      expect(matchesHolidayLocation({ applicableLocation: loc }, 'CHENNAI')).toBe(true);
      expect(matchesHolidayLocation({ applicableLocation: loc }, 'Coimbatore Plant')).toBe(true);
    }

    expect(matchesHolidayLocation({ applicableLocation: 'Chennai HQ' }, 'CHENNAI')).toBe(true);
    expect(matchesHolidayLocation({ applicableLocation: 'Mumbai Branch' }, 'CHENNAI')).toBe(false);
  });

  it('selectCompanyHolidaysFromRows prioritizes holiday_policies_data and flattens nested holidays', () => {
    const livePayload = [
      {
        id: 'hp-1',
        date: '2027-01-01',
        name: 'Happy New Year',
        type: 'Local Holiday',
        daysCount: 1,
        applicableLocation: 'All Sites & HQ',
      },
    ];
    const selected = selectCompanyHolidaysFromRows([
      { setting_key: 'holidays_data', setting_val: [{ date: '2026-08-15', name: 'Old' }] },
      { setting_key: 'holiday_policies_data', setting_val: livePayload },
    ]);
    expect(selected).toHaveLength(1);
    expect(selected[0].name).toBe('Happy New Year');

    const nested = extractFlatHolidays([
      {
        name: 'Tamil Nadu Calendar',
        holidays: [{ date: '2027-01-14', name: 'Pongal', daysCount: 2, applicableLocation: 'All Sites & HQ' }],
      },
    ]);
    expect(nested).toHaveLength(1);
    expect(findHolidayForDate(nested, '2027-01-15', 'CHENNAI')).toEqual({
      isHoliday: true,
      holidayName: 'Pongal',
    });
  });

  it('isDateWeeklyOffForEmployee supports default Sunday, custom employee day, and ordinal Saturday rules', () => {
    // 2027-01-03 is Sunday, 2027-01-09 is 2nd Saturday, 2027-01-16 is 3rd Saturday
    expect(isDateWeeklyOffForEmployee('2027-01-03', null, [])).toBe(true);
    expect(isDateWeeklyOffForEmployee('2027-01-02', null, [])).toBe(false);
    expect(isDateWeeklyOffForEmployee('2027-01-01', 'Friday', [])).toBe(true);

    const schedules = [{ isDefault: true, offDays: 'Sunday, 2nd & 4th Saturday' }];
    expect(isDateWeeklyOffForEmployee('2027-01-09', null, schedules)).toBe(true);
    expect(isDateWeeklyOffForEmployee('2027-01-16', null, schedules)).toBe(false);
  });

  it('getTodaySummary reports 0 absent and isHoliday=true on Jan 1 Happy New Year (All Sites & HQ)', async () => {
    vi.spyOn(attendanceRepository, 'getAll').mockResolvedValue([]);
    vi.spyOn(attendanceRepository, 'getCompanyTimezone').mockResolvedValue('Asia/Kolkata');

    mockGetAllEmployees.mockResolvedValue([
      {
        id: 'emp-1',
        employeeId: 'VRM-010',
        role: 'Employee',
        status: 'Active',
        workLocation: 'CHENNAI',
        joiningDate: '2025-01-01',
      },
      {
        id: 'emp-2',
        employeeId: 'VRM-011',
        role: 'Employee',
        status: 'Active',
        workLocation: 'CHENNAI',
        joiningDate: '2025-01-01',
      },
      {
        id: 'ceo-1',
        employeeId: 'VRM-001',
        role: 'CEO',
        status: 'Active',
      },
    ]);

    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM public.company_settings')) {
        return {
          rows: [
            {
              setting_key: 'holiday_policies_data',
              setting_val: [
                {
                  id: 'hp-jan1',
                  date: '2027-01-01',
                  name: 'Happy New Year',
                  type: 'Local Holiday',
                  daysCount: 1,
                  applicableLocation: 'All Sites & HQ',
                },
              ],
            },
          ],
        };
      }
      if (sql.includes('FROM public.leave_requests')) {
        return { rows: [] };
      }
      return { rows: [] };
    });

    const summary = await attendanceRepository.getTodaySummary('2027-01-01', 'company-a');
    expect(summary.totalEmployees).toBe(2);
    expect(summary.presentCount).toBe(0);
    expect(summary.absentCount).toBe(0);
    expect(summary.holidayCount).toBe(2);
    expect(summary.isHoliday).toBe(true);
    expect(summary.holidayName).toBe('Happy New Year');
  });

  it('getTodaySummary excludes approved leave, employee custom week-off, and future joiners from absentCount', async () => {
    // 2027-01-02 is Saturday
    vi.spyOn(attendanceRepository, 'getAll').mockResolvedValue([
      {
        id: 'att-1',
        employeeId: 'VRM-010',
        date: '2027-01-02',
        checkIn: '09:05:00',
        status: 'Present',
        lateStatus: 'On Time',
        method: 'Face Scan',
      } as any,
    ]);
    vi.spyOn(attendanceRepository, 'getCompanyTimezone').mockResolvedValue('Asia/Kolkata');

    mockGetAllEmployees.mockResolvedValue([
      { id: 'u1', employeeId: 'VRM-010', role: 'Employee', status: 'Active', joiningDate: '2025-01-01' }, // Present
      { id: 'u2', employeeId: 'VRM-011', role: 'Employee', status: 'Active', joiningDate: '2025-01-01' }, // Approved Leave
      { id: 'u3', employeeId: 'VRM-012', role: 'Employee', status: 'Active', joiningDate: '2025-01-01', weeklyOff: 'Saturday' }, // Week Off
      { id: 'u4', employeeId: 'VRM-013', role: 'Employee', status: 'Active', joiningDate: '2027-01-10' }, // Future joiner
      { id: 'u5', employeeId: 'VRM-014', role: 'Employee', status: 'Active', joiningDate: '2025-01-01' }, // Truly Absent
    ]);

    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM public.company_settings')) {
        return { rows: [] };
      }
      if (sql.includes('FROM public.leave_requests')) {
        return { rows: [{ employee_id: 'u2', leave_type: 'Earned Leave (EL)' }] };
      }
      return { rows: [] };
    });

    const summary = await attendanceRepository.getTodaySummary('2027-01-02', 'company-a');
    expect(summary.totalEmployees).toBe(5);
    expect(summary.presentCount).toBe(1);
    expect(summary.onLeaveCount).toBe(1);
    expect(summary.weekOffCount).toBe(1);
    expect(summary.absentCount).toBe(1);
    expect(summary.isHoliday).toBe(false);
  });
});
