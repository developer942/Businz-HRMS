import 'package:flutter_test/flutter_test.dart';
import 'package:businz_hrms_mobile/core/utils/overtime_calculator.dart';

void main() {
  group('BUSINZ HRMS Overtime Policy — Mobile Acceptance Tests', () {
    const acceptanceCases = <({
      String label,
      int workedMinutes,
      int expectedOffMins,
      int expectedOnMins,
    })>[
      (label: '9h 20m', workedMinutes: 560, expectedOffMins: 0, expectedOnMins: 0),
      (label: '9h 29m', workedMinutes: 569, expectedOffMins: 0, expectedOnMins: 0),
      (label: '9h 30m', workedMinutes: 570, expectedOffMins: 0, expectedOnMins: 0),
      (label: '9h 31m', workedMinutes: 571, expectedOffMins: 31, expectedOnMins: 30),
      (label: '9h 45m', workedMinutes: 585, expectedOffMins: 45, expectedOnMins: 30),
      (label: '10h 00m', workedMinutes: 600, expectedOffMins: 60, expectedOnMins: 60),
      (label: '11h 32m', workedMinutes: 692, expectedOffMins: 152, expectedOnMins: 150),
      (label: '11h 45m', workedMinutes: 705, expectedOffMins: 165, expectedOnMins: 150),
      (label: '11h 46m', workedMinutes: 706, expectedOffMins: 166, expectedOnMins: 180),
      (label: '11h 59m', workedMinutes: 719, expectedOffMins: 179, expectedOnMins: 180),
    ];

    test('matches all acceptance matrix cases with 9h paid hours & 9h 30m eligibility', () {
      for (final c in acceptanceCases) {
        final offRes = OvertimeCalculator.calculateDailyOvertimeFromWorkedMinutes(
          workedMinutes: c.workedMinutes,
          paidWorkingMinutes: 540,
          eligibilityMinutes: 570,
          roundToNearest30Minutes: false,
        );
        final onRes = OvertimeCalculator.calculateDailyOvertimeFromWorkedMinutes(
          workedMinutes: c.workedMinutes,
          paidWorkingMinutes: 540,
          eligibilityMinutes: 570,
          roundToNearest30Minutes: true,
        );

        expect(offRes.otMinutes, c.expectedOffMins, reason: '${c.label} OFF');
        expect(onRes.otMinutes, c.expectedOnMins, reason: '${c.label} ON');
      }
    });

    test('buildDailyEntries honors paid hours, eligibility threshold, rounding, dept & effectiveFrom', () {
      final employees = <Map<String, dynamic>>[
        {
          'id': 'emp-prod',
          'employeeId': 'VRM-003',
          'firstName': 'Kaleeshwari',
          'lastName': 'Perumal',
          'department': 'Production',
          'salaryDetails': {'monthlyCtc': 15000, 'grossSalary': 15000},
        },
        {
          'id': 'emp-sales',
          'employeeId': 'VRM-009',
          'firstName': 'Sanjay',
          'lastName': 'Kumar',
          'department': 'Sales',
          'salaryDetails': {'monthlyCtc': 20000, 'grossSalary': 20000},
        },
      ];

      final deptPolicies = <Map<String, dynamic>>[
        {'id': 'DOT-PROD', 'department': 'Production', 'otAllowed': true, 'standardShiftHours': 9},
        {'id': 'DOT-SALES', 'department': 'Sales', 'otAllowed': false, 'standardShiftHours': 9},
      ];

      final attendanceRecords = <Map<String, dynamic>>[
        // Before effectiveFrom -> excluded
        {'employeeId': 'VRM-003', 'date': '2026-10-31', 'workingHours': 12.0, 'status': 'Present'},
        // Non-eligible department -> excluded
        {'employeeId': 'VRM-009', 'date': '2026-11-05', 'workingHours': 12.0, 'status': 'Present'},
        // All 6 acceptance cases
        for (var i = 0; i < acceptanceCases.length; i++)
          {
            'employeeId': 'VRM-003',
            'date': '2026-11-${(i + 2).toString().padLeft(2, '0')}',
            'workingHours': acceptanceCases[i].workedMinutes / 60.0,
            'status': 'Present',
          },
      ];

      for (final roundOn in [false, true]) {
        final otPolicy = <String, dynamic>{
          'id': 'OTP-001',
          'enabled': true,
          'wageBase': 'GROSS',
          'divisorMode': 'CALENDAR_DAYS',
          'defaultDailyPaidHours': 9,
          'otEligibleAfterMinutes': 570,
          'roundOtToNearest30Mins': roundOn,
          'defaultMultiplier': '1x Salary',
          'regularMultiplier': 1.0,
          'effectiveFrom': '2026-11-01',
        };

        final entries = OvertimeCalculator.buildDailyEntries(
          attendanceRecords: attendanceRecords,
          overtimeRecords: const [],
          employees: employees,
          departmentOtPolicies: deptPolicies,
          employeeOtPolicies: const [],
          overtimePolicy: otPolicy,
          month: 11,
          year: 2026,
        );

        final expectedCases = acceptanceCases
            .where((c) => (roundOn ? c.expectedOnMins : c.expectedOffMins) > 0)
            .toList();
        expect(entries.length, expectedCases.length);
        // Sort ascending by date for deterministic comparison
        entries.sort((a, b) => a.dateIso.compareTo(b.dateIso));
        for (var i = 0; i < expectedCases.length; i++) {
          final expectedMins = roundOn
              ? expectedCases[i].expectedOnMins
              : expectedCases[i].expectedOffMins;
          expect(
            (entries[i].otHours * 60).round(),
            expectedMins,
            reason: '${expectedCases[i].label} roundOn=$roundOn',
          );
          expect(entries[i].employeeId, 'VRM-003');
        }
      }
    });

    test('separates Standard Working Hours (9h) and Rate Calc Hours (8h): ≤9h30m=0m, 9h31m=31m, 9h45m=45m, 10h=60m @ 62.50 = 62.50', () {
      final employee = <String, dynamic>{
        'id': 'emp-vrm-043',
        'employeeId': 'VRM-043',
        'firstName': 'Vijay',
        'lastName': 'E',
        'department': 'Production',
        'salaryDetails': {'monthlyCtc': 15000, 'grossSalary': 15000},
      };
      final deptPolicies = <Map<String, dynamic>>[
        {
          'id': 'DOT-PROD',
          'department': 'Production',
          'otAllowed': true,
          'standardShiftHours': 9,
          'rateCalculationHoursPerDay': 8,
        },
      ];
      final otPolicy = <String, dynamic>{
        'id': 'OTP-001',
        'enabled': true,
        'wageBase': 'GROSS',
        'divisorMode': 'CALENDAR_DAYS',
        'defaultDailyPaidHours': 9,
        'rateCalculationHoursPerDay': 8,
        'otEligibleAfterMinutes': 570,
        'roundOtToNearest30Mins': false,
        'defaultMultiplier': '1x Salary',
        'regularMultiplier': 1.0,
        'effectiveFrom': '2026-01-01',
      };

      final elig = OvertimeCalculator.resolveEligibility(
        employee: employee,
        departmentOtPolicies: deptPolicies,
        overtimePolicy: otPolicy,
        dateIso: '2026-11-12',
      );
      expect(elig.standardShiftHours, 9.0);
      expect(elig.paidWorkingMinutes, 540);
      expect(elig.rateCalculationHours, 8.0);
      expect(elig.otEligibleAfterMinutes, 570);

      final entries = OvertimeCalculator.buildDailyEntries(
        attendanceRecords: const [
          {
            'employeeId': 'VRM-043',
            'date': '2026-11-10',
            'checkIn': '09:00 AM',
            'checkOut': '06:30 PM',
            'workingHours': 9.5,
            'status': 'Present',
          },
          {
            'employeeId': 'VRM-043',
            'date': '2026-11-11',
            'checkIn': '09:00 AM',
            'checkOut': '06:45 PM',
            'workingHours': 9.75,
            'status': 'Present',
          },
          {
            'employeeId': 'VRM-043',
            'date': '2026-11-12',
            'checkIn': '09:00 AM',
            'checkOut': '07:00 PM',
            'workingHours': 10.0,
            'status': 'Present',
          },
        ],
        overtimeRecords: const [],
        employees: [employee],
        departmentOtPolicies: deptPolicies,
        employeeOtPolicies: const [],
        overtimePolicy: otPolicy,
        month: 11,
        year: 2026,
      );

      expect(entries.length, 2);
      entries.sort((a, b) => a.dateIso.compareTo(b.dateIso));
      expect(entries[0].otHours, 0.75);
      expect(entries[0].hourlyRate, 62.5);
      expect(entries[0].amount, 46.88);
      expect(entries[1].otHours, 1.0);
      expect(entries[1].hourlyRate, 62.5);
      expect(entries[1].amount, 62.5);
    });
  });
}
