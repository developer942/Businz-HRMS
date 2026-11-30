import 'package:flutter_test/flutter_test.dart';
import 'package:businz_hrms_mobile/core/utils/payroll_calculator.dart';

void main() {
  group('Muster Roll Holiday->Absent & Pre-Joining Parity in Mobile PayrollCalculator', () {
    test('Manual Holiday/Sunday Absent override counts as LOP instead of Paid Holiday', () {
      final workingDates = [
        2, 3, 4, 5, 6, 7, 9, 11, 12, 13, 14, 16, 17, 18, 19, 20, 21, 23, 24, 25, 26, 27, 28, 30
      ];
      final attendance = <Map<String, dynamic>>[
        {'employee_id': 'VRM-028', 'date': '2026-11-15', 'status': 'Absent', 'method': 'Manual Punch'},
        {'employee_id': 'VRM-028', 'date': '2026-11-10', 'status': 'Absent', 'method': 'Manual Punch'},
        for (final d in workingDates)
          {
            'employee_id': 'VRM-028',
            'date': '2026-11-${d.toString().padLeft(2, '0')}',
            'status': 'Present',
            'check_in': '09:30 AM',
            'check_out': '06:30 PM',
            'working_hours': 9,
          },
      ];

      final res = PayrollCalculator.recalculateRecord(
        record: {'employeeId': 'VRM-028', 'employeeName': 'Pavithra G', 'status': 'Processed'},
        employee: {
          'id': 'uuid-028',
          'employeeId': 'VRM-028',
          'basic_salary': 12000,
          'joining_date': '2025-01-01',
          'profile_data': {
            'salaryDetails': {'monthlyCtc': 30000, 'withPf': true, 'salaryScheme': 'WITH_PF'},
          },
        },
        monthAttendance: attendance,
        approvedLeaves: const [],
        holidayDates: const {'2026-11-10'},
        month: 11,
        year: 2026,
        todayOverride: DateTime(2026, 11, 30),
      );

      expect(res['paidWeekOffDays'], 4.0);
      expect(res['paidHolidayDays'], 0.0);
      expect(res['lopDays'], 2.0);
      expect(res['totalPaidDays'], 28.0);
    });

    test('Month-end joiner has 0 pre-joining LOP by default and honors explicit pre-joining Present override', () {
      final emp = {
        'id': 'uuid-047',
        'employeeId': 'VRM-047',
        'basic_salary': 8000,
        'joining_date': '2026-11-30',
        'profile_data': {
          'salaryDetails': {'monthlyCtc': 20000, 'withPf': false, 'salaryScheme': 'WITHOUT_PF'},
        },
      };

      final base = PayrollCalculator.recalculateRecord(
        record: {'employeeId': 'VRM-047', 'employeeName': 'Sherlin R', 'status': 'Processed'},
        employee: emp,
        monthAttendance: const [
          {
            'employee_id': 'VRM-047',
            'date': '2026-11-30',
            'status': 'Present',
            'check_in': '09:30 AM',
            'check_out': '06:30 PM',
            'working_hours': 9,
          },
        ],
        approvedLeaves: const [],
        holidayDates: const <String>{},
        month: 11,
        year: 2026,
        todayOverride: DateTime(2026, 11, 30),
      );

      expect(base['workingDays'], 1.0);
      expect(base['presentDays'], 1.0);
      expect(base['lopDays'], 0.0);
      expect(base['totalPaidDays'], 1.0);

      final overridden = PayrollCalculator.recalculateRecord(
        record: {'employeeId': 'VRM-047', 'employeeName': 'Sherlin R', 'status': 'Processed'},
        employee: emp,
        monthAttendance: const [
          {
            'employee_id': 'VRM-047',
            'date': '2026-11-30',
            'status': 'Present',
            'check_in': '09:30 AM',
            'check_out': '06:30 PM',
            'working_hours': 9,
          },
          {
            'employee_id': 'VRM-047',
            'date': '2026-11-28',
            'status': 'Present',
            'check_in': '09:30 AM',
            'check_out': '06:30 PM',
            'working_hours': 9,
          },
        ],
        approvedLeaves: const [],
        holidayDates: const <String>{},
        month: 11,
        year: 2026,
        todayOverride: DateTime(2026, 11, 30),
      );

      expect(overridden['workingDays'], 2.0);
      expect(overridden['presentDays'], 2.0);
      expect(overridden['lopDays'], 0.0);
      expect(overridden['totalPaidDays'], 2.0);
    });
  });
}
