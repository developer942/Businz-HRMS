import 'package:flutter_test/flutter_test.dart';
import 'package:businz_hrms_mobile/core/utils/amount_in_words.dart';
import 'package:businz_hrms_mobile/core/utils/payroll_calculator.dart';

void main() {
  group('BUSINZ HRMS Mobile — Payslip Words, OT & ERF Breakdown Fixes', () {
    test('IndianAmountWords preserves exact paise matching Web & Backend', () {
      expect(
        IndianAmountWords.format(28820.88),
        'INR Twenty Eight Thousand Eight Hundred Twenty and Eighty Eight Paise only',
      );
      expect(
        IndianAmountWords.format(15912.30),
        'INR Fifteen Thousand Nine Hundred Twelve and Thirty Paise only',
      );
      expect(
        IndianAmountWords.format(15000.00),
        'INR Fifteen Thousand only',
      );
      expect(
        IndianAmountWords.format(0.0),
        'INR Zero only',
      );
    });

    test('Locked/Paid payroll breakdown preserves Overtime (OT) & Late Attendance Deduction', () {
      final paidRecord = <String, dynamic>{
        'employeeId': 'EMP-OT',
        'status': 'Paid',
        'isLocked': true,
        'monthlySalary': 15000.0,
        'basicSalary': 6000.0,
        'hra': 5250.0,
        'da': 3000.0,
        'conveyance': 750.0,
        'overtimeHours': 10.0,
        'overtimeAmount': 555.56,
        'grossSalary': 15555.56,
        'pfAmount': 1170.0,
        'esicAmount': 116.67,
        'lateAttendanceDeduction': 120.0,
        'latePolicyDetails': '3 Free, 1 Half-Day penalty (4 late entries)',
        'totalDeductions': 1406.67,
        'netSalary': 14148.89,
        'calendarDays': 30,
        'totalPaidDays': 30,
      };

      final hydrated = PayrollCalculator.recalculateRecord(
        record: paidRecord,
        employee: const {'employeeId': 'EMP-OT', 'withPf': true},
        monthAttendance: const [],
        approvedLeaves: const [],
        holidayDates: const <String>{},
        month: 11,
        year: 2026,
      );

      final earnings = (hydrated['earningsBreakdown'] as List).cast<Map<String, dynamic>>();
      final deductions = (hydrated['deductionsBreakdown'] as List).cast<Map<String, dynamic>>();

      expect(
        earnings.any((e) => e['name'].toString().contains('Overtime') && e['amount'] == 555.56),
        isTrue,
      );
      expect(
        deductions.any((d) => d['name'].toString().contains('Late Attendance') && d['amount'] == 120.0),
        isTrue,
      );
      // Ensure no raw ₹ glyph breaks Helvetica PDF descriptions
      for (final d in deductions) {
        expect(d['description'].toString().contains('₹'), isFalse);
      }
    });

    test('Vaishnavi Half-Day LOP is NOT double-charged as Late Deduction on Mobile', () {
      final shifts = [
        {'id': 'shift-10am', 'shift_name': "10'o Clock Shift", 'start_time': '10:00', 'end_time': '19:00', 'working_hours': 9},
      ];
      final policies = [
        {
          'status': 'Active',
          'applicableTo': 'ALL',
          'graceTimeMinutes': 40,
          'allowedLateCount': 3,
          'halfDayRuleEnabled': true,
          'halfDayThresholdCount': 4,
          'lopRuleEnabled': true,
          'lopThresholdCount': 6,
        },
      ];
      final att = <Map<String, dynamic>>[];
      for (var d = 1; d <= 30; d++) {
        final ds = '2026-11-${d.toString().padLeft(2, '0')}';
        final dt = DateTime(2026, 11, d);
        if (dt.weekday == DateTime.sunday || ds == '2026-11-09') continue;
        if (ds == '2026-11-10' || ds == '2026-11-13' || ds == '2026-11-24') {
          att.add({'employee_id': 'VRM-032', 'date': ds, 'shift_id': 'shift-10am', 'status': 'Late', 'check_in': '11:32', 'check_out': '19:30'});
        } else if (ds == '2026-11-30') {
          att.add({'employee_id': 'VRM-032', 'date': ds, 'shift_id': 'shift-10am', 'status': 'Half Day', 'check_in': '14:42', 'check_out': '20:11', 'working_hours': 5.48});
        } else {
          att.add({'employee_id': 'VRM-032', 'date': ds, 'shift_id': 'shift-10am', 'status': 'Present', 'check_in': '10:15', 'check_out': '19:15', 'working_hours': 9.0});
        }
      }
      final res = PayrollCalculator.recalculateRecord(
        record: {'employeeId': 'VRM-032', 'status': 'Processed', 'monthlySalary': 28000.0},
        employee: {'employeeId': 'VRM-032', 'withPf': true, 'work_shift': "10'o Clock Shift", 'joining_date': '2026-08-03'},
        monthAttendance: att,
        approvedLeaves: const [],
        holidayDates: const {'2026-11-09'},
        month: 11,
        year: 2026,
        attendancePolicies: policies,
        shifts: shifts,
        todayOverride: DateTime(2026, 12, 1),
      );
      expect(res['totalPaidDays'], 29.5);
      expect(res['lopDays'], 0.5);
      expect(res['lateAttendanceDeduction'], 0.0);
      expect(res['grossSalary'], 27533.0);
      expect(res['pfAmount'], 2147.64);
      expect(res['netSalary'], 25385.36);
    });

    test('WITHOUT_PF label never says "< 6 Months" and WITH_PF < 6mo employee is NOT auto-exempted', () {
      final ramu = PayrollCalculator.recalculateRecord(
        record: {'employeeId': 'VRM-023', 'status': 'Processed', 'monthlySalary': 18000.0},
        employee: {'employeeId': 'VRM-023', 'salary_scheme': 'WITHOUT_PF', 'with_pf': false, 'joining_date': '2026-06-11'},
        monthAttendance: [
          for (var d = 1; d <= 30; d++)
            if (DateTime(2026, 11, d).weekday != DateTime.sunday && d != 9)
              {'employee_id': 'VRM-023', 'date': '2026-11-${d.toString().padLeft(2, '0')}', 'status': 'Present', 'check_in': '09:00', 'check_out': '18:00'},
        ],
        approvedLeaves: const [],
        holidayDates: const {'2026-11-09'},
        month: 11,
        year: 2026,
        todayOverride: DateTime(2026, 12, 1),
      );
      expect(ramu['pfAmount'], 0.0);
      expect(ramu['esicAmount'], 0.0);
      expect(ramu['netSalary'], 18000.0);
      final deds = (ramu['deductionsBreakdown'] as List).cast<Map<String, dynamic>>();
      for (final d in deds) {
        expect(d['description'].toString().contains('6 Months'), isFalse);
      }

      // New employee (< 6 months) with NO explicit WITHOUT_PF scheme should still follow Payroll Settings (WITH_PF)
      final newEmp = PayrollCalculator.recalculateRecord(
        record: {'employeeId': 'VRM-NEW', 'status': 'Processed', 'monthlySalary': 18000.0},
        employee: {'employeeId': 'VRM-NEW', 'joining_date': '2026-10-24'},
        monthAttendance: [
          for (var d = 1; d <= 30; d++)
            if (DateTime(2026, 11, d).weekday != DateTime.sunday && d != 9)
              {'employee_id': 'VRM-NEW', 'date': '2026-11-${d.toString().padLeft(2, '0')}', 'status': 'Present', 'check_in': '09:00', 'check_out': '18:00'},
        ],
        approvedLeaves: const [],
        holidayDates: const {'2026-11-09'},
        month: 11,
        year: 2026,
        todayOverride: DateTime(2026, 12, 1),
      );
      expect(newEmp['pfAmount'], 1404.0);
      expect(newEmp['esicAmount'], 135.0);
    });
  });
}
