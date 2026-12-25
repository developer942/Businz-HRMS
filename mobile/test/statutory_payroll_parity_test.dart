import 'package:flutter_test/flutter_test.dart';
import 'package:businz_hrms_mobile/core/utils/payroll_calculator.dart';
import 'package:businz_hrms_mobile/core/utils/statutory_formula_engine.dart';

void main() {
  final liveStyleComponents = <Map<String, dynamic>>[
    {
      'id': 'c-basic',
      'code': 'BASIC',
      'name': 'BASIC SALARY',
      'type': 'EARNING',
      'active': true,
      'calculationMethod': 'PERCENTAGE',
      'percentageBase': 'CTC',
      'defaultValue': 40,
    },
    {
      'id': 'c-hra',
      'code': 'HRA',
      'name': 'House Rent Allowance',
      'type': 'EARNING',
      'active': true,
      'calculationMethod': 'PERCENTAGE',
      'percentageBase': 'CTC',
      'defaultValue': 35,
    },
    {
      'id': 'c-da',
      'code': 'DA',
      'name': 'Dearness Allowance',
      'type': 'EARNING',
      'active': true,
      'calculationMethod': 'PERCENTAGE',
      'percentageBase': 'CTC',
      'defaultValue': 20,
    },
    {
      'id': 'c-conv',
      'code': 'CONV',
      'name': 'Conveyance',
      'type': 'EARNING',
      'active': true,
      'calculationMethod': 'PERCENTAGE',
      'percentageBase': 'CTC',
      'defaultValue': 5,
    },
    {
      'id': 'c-epf',
      'code': 'EPF',
      'name': "Employees' Provident Fund",
      'type': 'DEDUCTION',
      'active': true,
      'calculationMethod': 'FORMULA',
      'formula': 'MIN(WAGES,EPF_LIMIT)*EPF_RATE/100',
      'eligibilityType': 'ALL',
      'eligibilityBase': 'CTC',
      'eligibilityLimitMode': 'FIXED',
      'eligibilityLimit': 21000,
    },
    {
      'id': 'c-esic',
      'code': 'ESIC',
      'name': "Employees' State Insurance Corporation",
      'type': 'DEDUCTION',
      'active': true,
      'calculationMethod': 'FORMULA',
      'formula': 'CEIL(WAGES*ESIC_RATE/100)',
      'eligibilityType': 'SALARY_CONDITION',
      'eligibilityBase': 'WAGES',
      'eligibilityOperator': '<=',
      'eligibilityLimitMode': 'SETTING',
      'eligibilityLimitSettingKey': 'ESIC_LIMIT',
      'eligibilityLimit': 0,
    },
  ];

  Map<String, dynamic> fullMonthPayroll({
    required double ctc,
    double otAmount = 0,
    int month = 12,
    int year = 2026,
    List<Map<String, dynamic>>? components,
    List<Map<String, dynamic>>? statutoryHistory,
    List<Map<String, dynamic>>? priorPayrollRecords,
  }) {
    final calDays = DateTime(year, month + 1, 0).day;
    final att = <Map<String, dynamic>>[];
    for (var d = 1; d <= calDays; d++) {
      final dt = DateTime(year, month, d);
      if (dt.weekday == DateTime.sunday) continue;
      final iso =
          '$year-${month.toString().padLeft(2, '0')}-${d.toString().padLeft(2, '0')}';
      att.add({
        'employee_id': 'VRM-003',
        'date': iso,
        'check_in': '09:00 AM',
        'check_out': '06:00 PM',
        'working_hours': 9.0,
        'status': 'Present',
      });
    }
    return PayrollCalculator.recalculateRecord(
      record: {
        'id': 'PR-1',
        'employeeId': 'VRM-003',
        'employeeName': 'Test Staff',
        'status': 'Processed',
        'payrollMonth': month,
        'payrollYear': year,
        'monthlyCtc': ctc,
      },
      employee: {
        'id': 'uuid-003',
        'employeeId': 'VRM-003',
        'name': 'Test Staff',
        'status': 'Active',
        'withPf': true,
        'joining_date': '2025-01-01',
        'profile_data': {
          'salaryDetails': {'monthlyCtc': ctc, 'withPf': true},
        },
      },
      monthAttendance: att,
      approvedLeaves: const [],
      holidayDates: const <String>{},
      month: month,
      year: year,
      payrollConfig: {
        'components': components ?? liveStyleComponents,
      },
      statutorySettingsHistory: statutoryHistory,
      priorPayrollRecords: priorPayrollRecords,
      liveOvertimeHours: otAmount > 0 ? 10.0 : 0.0,
      liveOvertimeAmount: otAmount,
      todayOverride: DateTime(year, month, calDays),
    );
  }

  group('Dynamic Statutory Payroll Engine Parity (Web <-> Mobile)', () {
    test('Structure A (40/35/20/5) matches exact WAGES, EPF, and CEIL ESIC rules', () {
      // CTC 15,000, OT 0 -> WAGES 9,000, EPF 1,080, ESIC 68
      final r1 = fullMonthPayroll(ctc: 15000);
      expect(r1['epfDeduction'], 1080.0);
      expect(r1['esiDeduction'], 68.0);

      // CTC 15,000, OT 5,000 -> WAGES 10,000, EPF 1,200, ESIC 75
      final r2 = fullMonthPayroll(ctc: 15000, otAmount: 5000);
      expect(r2['epfDeduction'], 1200.0);
      expect(r2['esiDeduction'], 75.0);

      // CTC 35,000, OT 0 -> WAGES 21,000, EPF 2,520, ESIC 158
      final r3 = fullMonthPayroll(ctc: 35000);
      expect(r3['epfDeduction'], 2520.0);
      expect(r3['esiDeduction'], 158.0);

      // CTC 36,000, OT 0 -> WAGES 21,600, EPF 2,592, ESIC 0
      final r4 = fullMonthPayroll(ctc: 36000);
      expect(r4['epfDeduction'], 2592.0);
      expect(r4['esiDeduction'], 0.0);

      // CTC 50,000, OT 0 -> WAGES 30,000, EPF capped at 25,000 * 12% = 3,000, ESIC 0
      final r5 = fullMonthPayroll(ctc: 50000);
      expect(r5['epfDeduction'], 3000.0);
      expect(r5['esiDeduction'], 0.0);
    });

    test('Structure B (BASIC 30, DA 10, HRA 60) applies 50% WAGES floor', () {
      final structB = liveStyleComponents.map((c) {
        final copy = Map<String, dynamic>.from(c);
        if (copy['code'] == 'BASIC') copy['defaultValue'] = 30;
        if (copy['code'] == 'DA') copy['defaultValue'] = 10;
        if (copy['code'] == 'HRA') copy['defaultValue'] = 60;
        if (copy['code'] == 'CONV') copy['active'] = false;
        return copy;
      }).toList();

      final r = fullMonthPayroll(ctc: 40000, components: structB);
      expect(r['epfDeduction'], 2400.0);
      expect(r['esiDeduction'], 150.0);
    });

    test('Future effective-dated EPF_LIMIT (30,000 from 2027-04-01) switches by payroll month end', () {
      final historyWithFuture = [
        ...kDefaultStatutorySettingHistory,
        {
          'id': 'future-epf-limit',
          'sequenceNo': 99,
          'settingKey': 'EPF_LIMIT',
          'value': 30000.0,
          'unit': 'INR',
          'effectiveFrom': '2027-04-01',
          'createdAt': '2026-12-22T00:00:00.000Z',
        },
      ];

      final march2027 = fullMonthPayroll(
        ctc: 50000,
        month: 3,
        year: 2027,
        statutoryHistory: historyWithFuture,
      );
      expect(march2027['epfDeduction'], 3000.0);

      final april2027 = fullMonthPayroll(
        ctc: 50000,
        month: 4,
        year: 2027,
        statutoryHistory: historyWithFuture,
      );
      expect(april2027['epfDeduction'], 3600.0);
    });

    test('ESIC continues through Apr-Sep / Oct-Mar period when prior month had ESIC', () {
      final continued = fullMonthPayroll(
        ctc: 36000, // WAGES = 21,600 > 21,000
        month: 12,
        year: 2026,
        priorPayrollRecords: const [
          {
            'employeeId': 'VRM-003',
            'payrollMonth': 10,
            'payrollYear': 2026,
            'esiDeduction': 158.0,
          },
        ],
      );
      // CEIL(21600 * 0.75 / 100) = CEIL(162) = 162
      expect(continued['esiDeduction'], 162.0);
    });

    test('Legacy formula (BASIC+DA)*12/100 at CTC 15,000 gives 1,080 unchanged', () {
      final legacyComps = liveStyleComponents.map((c) {
        final copy = Map<String, dynamic>.from(c);
        if (copy['code'] == 'EPF') {
          copy['formula'] = '(BASIC+DA)*12/100';
        }
        return copy;
      }).toList();

      final r = fullMonthPayroll(ctc: 15000, components: legacyComps);
      expect(r['epfDeduction'], 1080.0);
    });
  });
}
