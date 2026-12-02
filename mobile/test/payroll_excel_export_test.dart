import 'dart:convert';

import 'package:businz_hrms_mobile/features/payroll/presentation/payroll_screen.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('buildPayrollExcelBytes produces exact 20 requested columns and TOTAL row', () {
    final bytes = buildPayrollExcelBytes(
      [
        {
          'employeeId': 'VRM-010',
          'employeeName': 'Pavithra Ravi',
          'monthlyCtc': 35000,
          'department': 'HR',
          'designation': 'HR Manager',
          'calendarDays': 30,
          'workingDays': 24,
          'presentDays': 20,
          'paidWeekOffDays': 5,
          'paidHolidayDays': 1,
          'paidLeaveDays': 1,
          'lopDays': 3,
          'totalPaidDays': 27,
          'basicSalary': 12708,
          'hra': 11119,
          'da': 6354,
          'conveyance': 1589,
          'overtimeHours': 0,
          'overtimeAmount': 0,
          'grossSalary': 31770,
          'epfDeduction': 2478.12,
          'esiDeduction': 0,
          'professionalTax': 0,
          'lateAttendanceDeduction': 471,
          'advanceDeduction': 0,
          'totalDeductions': 2949.12,
          'netSalary': 28820.88,
          'status': 'Processed',
        },
        {
          'employeeId': 'VRM-027',
          'employeeName': 'Ahilesh K',
          'monthlyCtc': 18000,
          'department': 'DEVELOPER',
          'designation': 'JUNIOR',
          'calendarDays': 30,
          'workingDays': 24,
          'presentDays': 22.5,
          'paidWeekOffDays': 5,
          'paidHolidayDays': 1,
          'paidLeaveDays': 1,
          'lopDays': 0.5,
          'totalPaidDays': 29.5,
          'basicSalary': 7080,
          'hra': 6195,
          'da': 3540,
          'conveyance': 885,
          'overtimeHours': 0,
          'overtimeAmount': 0,
          'grossSalary': 17700,
          'epfDeduction': 0,
          'esiDeduction': 0,
          'professionalTax': 0,
          'lateAttendanceDeduction': 0,
          'advanceDeduction': 0,
          'totalDeductions': 0,
          'netSalary': 17700,
          'status': 'Processed',
        },
      ],
      'November 2026',
    );

    final xml = utf8.decode(bytes);
    expect(xml, contains('BUSINZ HRMS — Payroll Register (November 2026)'));
    const expectedHeaders = [
      'Employee Name',
      'Employee CTC',
      'Overall Working Days',
      'Present Days',
      'Absent Days',
      'Holiday',
      'Paid Leave',
      'OT Hrs',
      'OT Amount',
      'Basic',
      'DA',
      'Conv',
      'HRA',
      'Gross',
      'ESIC',
      'PF',
      'Late Ded',
      'Salary Advance / EMI',
      'Total Overall Ded',
      'Net Salary',
    ];
    var lastIdx = -1;
    for (final h in expectedHeaders) {
      final idx = xml.indexOf('<Data ss:Type="String">$h</Data>');
      expect(idx, greaterThan(lastIdx), reason: 'Header "$h" missing or out of order');
      lastIdx = idx;
    }
    expect(xml, contains('Pavithra Ravi'));
    expect(xml, contains('35000.00'));
    expect(xml, contains('28820.88'));
    expect(xml, contains('471.00'));
    expect(xml, contains('Ahilesh K'));
    expect(xml, contains('18000.00'));
    expect(xml, contains('TOTAL (2 Employees)'));
    expect(xml, contains('53000.00'));
    expect(xml, contains('49470.00'));
    expect(xml, contains('46520.88'));
  });
}
