import 'dart:convert';

import 'package:businz_hrms_mobile/features/payroll/presentation/payroll_screen.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('buildPayrollExcelBytes produces neatly aligned 23-column sheet with Bank Details, OT-eligible-only OT, and TOTAL row', () {
    final bytes = buildPayrollExcelBytes(
      [
        {
          'employeeId': 'VRM-010',
          'employeeName': 'Pavithra Ravi',
          'bankName': 'HDFC Bank',
          'accountNumber': '50100123456789',
          'ifscCode': 'HDFC0001234',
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
          'otEligible': false,
          'attendanceOtHours': 10.0,
          'attendanceOtAmount': 900.0,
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
          'employeeId': 'VRM-003',
          'employeeName': 'Kaleeshwari Perumal',
          'bankName': 'State Bank of India',
          'accountNumber': '1233153000006279',
          'ifscCode': 'SBIN0002063',
          'monthlyCtc': 15000,
          'department': 'Production',
          'designation': 'Machine operator',
          'calendarDays': 30,
          'workingDays': 24,
          'presentDays': 24,
          'paidWeekOffDays': 5,
          'paidHolidayDays': 1,
          'paidLeaveDays': 0,
          'lopDays': 0,
          'totalPaidDays': 30,
          'otEligible': true,
          'attendanceOtHours': 10.5,
          'attendanceOtAmount': 583.33,
          'basicSalary': 6000,
          'hra': 5250,
          'da': 3000,
          'conveyance': 750,
          'overtimeHours': 0,
          'overtimeAmount': 0,
          'grossSalary': 15000,
          'epfDeduction': 1170,
          'esiDeduction': 112.5,
          'professionalTax': 0,
          'lateAttendanceDeduction': 0,
          'advanceDeduction': 0,
          'totalDeductions': 1282.5,
          'netSalary': 13717.5,
          'status': 'Processed',
        },
      ],
      'November 2026',
    );

    final xml = utf8.decode(bytes);
    expect(xml, contains('BUSINZ HRMS — Payroll Register (November 2026)'));
    const expectedHeaders = [
      'Employee Name',
      'Bank Name',
      'Account Number',
      'IFSC Code',
      'Employee CTC',
      'Overall Working Days',
      'Present Days',
      'Absent Days',
      'Week Off',
      'Holiday',
      'Paid Leave',
      'Salary Days',
      'OT Total Time',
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
    // Overall Working Days shows 30 (month calendar days), Salary Days shows 27 & 30 (sum = 57)
    expect(xml, contains('<Data ss:Type="String">30</Data>'));
    expect(xml, contains('<Data ss:Type="String">27</Data>'));
    expect(xml, contains('<Data ss:Type="String">57</Data>'));
    // Bank details & formatted numbers
    expect(xml, contains('HDFC Bank'));
    expect(xml, contains('50100123456789'));
    expect(xml, contains('HDFC0001234'));
    expect(xml, contains('State Bank of India'));
    expect(xml, contains('1233153000006279'));
    expect(xml, contains('SBIN0002063'));
    // OT-eligible employee gets formatted time + amount; non-eligible gets em-dash
    expect(xml, contains('10h 30m'));
    expect(xml, contains('583.33'));
    expect(xml, isNot(contains('900.00')));
    // Alignment & TOTAL row styling
    expect(xml, contains('TotalLeft'));
    expect(xml, contains('TotalRight'));
    expect(xml, contains('TOTAL (2 Employees)'));
    expect(xml, contains('50,000.00'));
    expect(xml, contains('46,770.00'));
    expect(xml, contains('42,538.38'));
  });
}
