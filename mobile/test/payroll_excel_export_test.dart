import 'dart:convert';

import 'package:businz_hrms_mobile/features/payroll/presentation/payroll_screen.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('buildPayrollExcelBytes produces valid Excel SpreadsheetML with Late Deduction and TOTAL row', () {
    final bytes = buildPayrollExcelBytes(
      [
        {
          'employeeId': 'VRM-010',
          'employeeName': 'Pavithra Ravi',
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
    expect(xml, contains('Late Deduction'));
    expect(xml, contains('Pavithra Ravi'));
    expect(xml, contains('28820.88'));
    expect(xml, contains('471.00'));
    expect(xml, contains('Ahilesh K'));
    expect(xml, contains('TOTAL'));
    expect(xml, contains('49470.00'));
    expect(xml, contains('46520.88'));
  });
}
