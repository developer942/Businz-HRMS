import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

import 'package:businz_hrms_mobile/core/network/api_client.dart';
import 'package:businz_hrms_mobile/core/storage/secure_session_store.dart';
import 'package:businz_hrms_mobile/core/utils/payroll_calculator.dart';
import 'package:businz_hrms_mobile/features/shared/data/hrms_repository.dart';

class _MemSessionStore implements SecureSessionStore {
  @override
  Future<String?> readAccessToken() async => 'test-token';
  @override
  Future<String?> readRefreshToken() async => 'test-refresh';
  @override
  Future<String?> readProtectedValue(String key) async => null;
  @override
  Future<void> writeProtectedValue(String key, String value) async {}
  @override
  Future<void> deleteProtectedValue(String key) async {}
  @override
  Future<Map<String, dynamic>?> readUser() async => null;
  @override
  Future<void> save({
    required String accessToken,
    String? refreshToken,
    required Map<String, dynamic> user,
  }) async {}
  @override
  Future<void> clear() async {}
}

void main() {
  group('Mobile CEO & Payroll Web-Parity Fixes', () {
    test(
        'HrmsRepository.payrollRecords excludes SQL-Inactive employees even when stale profile_data & employee_profiles_data say Active, aligns roster with relational payroll_records, and merges leave_requests_data',
        () async {
      final mockClient = MockClient((req) async {
        if (req.url.path.contains('/data-gateway/proxy')) {
          final body = jsonDecode(req.body) as Map<String, dynamic>;
          final rawPath = (body['path'] ?? '').toString();
          final path = rawPath.startsWith('/') ? rawPath.substring(1) : rawPath;

          if (path.startsWith('company_settings?')) {
            return http.Response(
              jsonEncode({
                'data': [
                  {
                    'setting_key': 'payroll_records_data',
                    'setting_val': [
                      {
                        'id': 'cs-vrm-044',
                        'employeeId': 'VRM-044',
                        'employeeName': 'Shinodh G kurup',
                        'month': 'November',
                        'year': 2026,
                        'grossSalary': 18000,
                        'netSalary': 18000,
                        'status': 'Processed',
                      },
                      {
                        'id': 'cs-vrm-040',
                        'employeeId': 'VRM-040',
                        'employeeName': 'Aminth Rana',
                        'month': 'November',
                        'year': 2026,
                        'grossSalary': 15000,
                        'netSalary': 13717.5,
                        'status': 'Processed',
                      },
                      {
                        // Present in settings only, NOT in relational payroll_records
                        'id': 'cs-vrm-045',
                        'employeeId': 'VRM-045',
                        'employeeName': 'Mumtazsulthana A',
                        'month': 'November',
                        'year': 2026,
                        'grossSalary': 35000,
                        'netSalary': 26353.52,
                        'status': 'Processed',
                      },
                    ],
                  },
                  {
                    'setting_key': 'employee_profiles_data',
                    'setting_val': {
                      'VRM-040': {
                        'employeeId': 'VRM-040',
                        // Stale legacy JSON still says Active while SQL says Inactive!
                        'status': 'Active',
                        'salaryDetails': {'monthlyCtc': 15000},
                      },
                      'VRM-044': {
                        'employeeId': 'VRM-044',
                        'status': 'Active',
                        'salaryDetails': {
                          'monthlyCtc': 18000,
                          'withPf': false,
                          'salaryScheme': 'WITHOUT_PF',
                        },
                      },
                    },
                  },
                  {
                    'setting_key': 'leave_requests_data',
                    'setting_val': [
                      {
                        'id': 'lr-shinodh-nov24',
                        'employeeId': 'VRM-044',
                        'employeeName': 'Shinodh G kurup',
                        'leaveType': 'Paid Leave',
                        'startDate': '2026-11-24',
                        'endDate': '2026-11-24',
                        'daysCount': 1,
                        'status': 'Approved',
                      },
                    ],
                  },
                  {
                    'setting_key': 'holiday_policies_data',
                    'setting_val': [
                      {
                        'name': 'Diwali',
                        'holidays': [
                          {'date': '2026-11-09', 'name': 'Diwali'},
                        ],
                      },
                    ],
                  },
                  {
                    'setting_key': 'master_attendance_policies_data',
                    'setting_val': [],
                  },
                  {
                    'setting_key': 'payroll_settings_config',
                    'setting_val': {'components': []},
                  },
                ],
              }),
              200,
            );
          }

          if (path.startsWith('payroll_records?')) {
            return http.Response(
              jsonEncode({
                'data': [
                  {
                    'id': 'rel-vrm-044',
                    'employee_id': 'uuid-044',
                    'payroll_month': '2026-11-01',
                    'basic_salary': 7200,
                    'net_salary': 16200,
                    'status': 'Processed',
                    'employee': {
                      'id': 'uuid-044',
                      'employee_id': 'VRM-044',
                      'first_name': 'Shinodh',
                      'last_name': 'G kurup',
                      'designation': 'Designer',
                      'status': 'Active',
                    },
                  },
                  {
                    'id': 'rel-vrm-040',
                    'employee_id': 'uuid-040',
                    'payroll_month': '2026-11-01',
                    'basic_salary': 6000,
                    'net_salary': 13717.5,
                    'status': 'Processed',
                    'employee': {
                      'id': 'uuid-040',
                      'employee_id': 'VRM-040',
                      'first_name': 'Aminth',
                      'last_name': 'Rana',
                      'designation': 'Helper',
                      'status': 'Inactive',
                    },
                  },
                ],
              }),
              200,
            );
          }

          if (path.startsWith('employees?')) {
            return http.Response(
              jsonEncode({
                'data': [
                  {
                    'id': 'uuid-044',
                    'employee_id': 'VRM-044',
                    'first_name': 'Shinodh',
                    'last_name': 'G kurup',
                    'designation': 'Designer',
                    'status': 'Active',
                    'basic_salary': 7200,
                    'joining_date': '2026-10-27',
                    'company_id': 'company-a',
                    'profile_data': {
                      'status': 'Active',
                      'salaryDetails': {
                        'monthlyCtc': 18000,
                        'withPf': false,
                        'salaryScheme': 'WITHOUT_PF',
                      },
                    },
                  },
                  {
                    'id': 'uuid-040',
                    'employee_id': 'VRM-040',
                    'first_name': 'Aminth',
                    'last_name': 'Rana',
                    'designation': 'Helper',
                    // Authoritative SQL says Inactive; stale profile_data says Active!
                    'status': 'Inactive',
                    'basic_salary': 6000,
                    'joining_date': '2026-10-26',
                    'company_id': 'company-a',
                    'profile_data': {
                      'status': 'Active',
                      'salaryDetails': {'monthlyCtc': 15000},
                    },
                  },
                  {
                    'id': 'uuid-045',
                    'employee_id': 'VRM-045',
                    'first_name': 'Mumtazsulthana',
                    'last_name': 'A',
                    'designation': 'HR',
                    'status': 'Active',
                    'basic_salary': 14000,
                    'joining_date': '2026-11-03',
                    'company_id': 'company-a',
                    'profile_data': {
                      'status': 'Active',
                      'salaryDetails': {'monthlyCtc': 35000},
                    },
                  },
                ],
              }),
              200,
            );
          }

          if (path.startsWith('attendance_records?')) {
            return http.Response(
              jsonEncode({
                'data': [
                  // 20 full working days for VRM-044 (missing Nov 24 which is Approved PL in leave_requests_data!)
                  for (final d in const [
                    '2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06',
                    '2026-11-07', '2026-11-10', '2026-11-11', '2026-11-12', '2026-11-13',
                    '2026-11-14', '2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19',
                    '2026-11-20', '2026-11-21', '2026-11-23', '2026-11-26', '2026-11-27',
                  ])
                    {
                      'employee_id': 'uuid-044',
                      'date': d,
                      'status': 'Present',
                      'working_hours': 9,
                    },
                  // Stale attendance for inactive VRM-040
                  {
                    'employee_id': 'uuid-040',
                    'date': '2026-11-02',
                    'status': 'Present',
                    'working_hours': 9,
                  },
                ],
              }),
              200,
            );
          }
        }
        return http.Response(jsonEncode({'data': []}), 200);
      });

      final repo = HrmsRepository(
        ApiClient(sessionStore: _MemSessionStore(), httpClient: mockClient),
      );

      final records = await repo.payrollRecords(month: 11, year: 2026);
      // Both active employees survive: VRM-044 (in relational payroll_records) AND
      // VRM-045 Mumtazsulthana A (active in employees + present in payroll_records_data,
      // even if her relational payroll_records row was missing), while Inactive VRM-040
      // and CEO VRM-001 remain strictly excluded.
      expect(records.length, 2);
      final ids = records.map((r) => r['employeeId']).toSet();
      expect(ids, containsAll(<String>['VRM-044', 'VRM-045']));
      expect(ids, isNot(contains('VRM-040')));
      expect(ids, isNot(contains('VRM-001')));
      final vrm044 = records.firstWhere((r) => r['employeeId'] == 'VRM-044');
      // Paid Leave on 2026-11-24 from leave_requests_data is merged -> paidLeaveDays == 1!
      expect(vrm044['paidLeaveDays'], 1.0);
    });

    test(
        'PayrollCalculator resolves employee shift start time (10:30 shift gets ₹0 late penalty at 10:45 AM) and honors ESIC CTC <= 21000 eligibility',
        () {
      final shifts = [
        {
          'id': 'shift-1030',
          'shift_name': '10:30 To 07:30',
          'start_time': '10:30:00',
          'end_time': '19:30:00',
        },
        {
          'id': 'shift-1000',
          'shift_name': "10'o Clock Shift",
          'start_time': '10:00:00',
          'end_time': '19:00:00',
        },
      ];
      final shiftAssignments = [
        {'employee_id': 'uuid-pavi', 'shift_id': 'shift-1030', 'status': 'ACTIVE'},
      ];
      final attendancePolicies = [
        {
          'id': 'AP-1',
          'status': 'Active',
          'startTime': '09:30',
          'graceTimeMinutes': 40,
          'allowedLateCount': 3,
          'halfDayRuleEnabled': true,
          'halfDayThresholdCount': 4,
          'lopRuleEnabled': true,
          'lopThresholdCount': 6,
        },
      ];
      final payrollConfig = {
        'pfPolicy': {'active': true, 'percentage': 12},
        'esicPolicy': {'active': true, 'percentage': 0.75, 'grossSalaryLimit': 21000},
        'enableProfessionalTax': true,
        'standardPtAmount': 200,
        'components': [
          {
            'code': 'ERF',
            'name': "Employees' Provident Fund",
            'type': 'DEDUCTION',
            'active': true,
            'calculationMethod': 'FORMULA',
            'eligibilityType': 'ALL',
          },
          {
            'code': 'ESIC',
            'name': "Employees' State Insurance Corporation",
            'type': 'DEDUCTION',
            'active': true,
            'calculationMethod': 'FORMULA',
            'isStatutory': false,
            'eligibilityType': 'SALARY_CONDITION',
            'eligibilityBase': 'CTC',
            'eligibilityOperator': '<=',
            'eligibilityLimit': 21000,
          },
        ],
      };

      // Case 1: 10:30 shift employee punching in at 10:45 AM (15 mins after 10:30, well within 40-min grace!)
      // Previously hardcoded 09:30 treated ALL 15 punches as late -> ₹5,000+ bogus deduction!
      final paviAtt = [
        for (var d = 2; d <= 20; d++)
          if (DateTime(2026, 11, d).weekday != DateTime.sunday && d != 9)
            {
              'employee_id': 'VRM-010',
              'date': '2026-11-${d.toString().padLeft(2, '0')}',
              'check_in': '10:45 AM',
              'check_out': '07:45 PM',
              'working_hours': 9,
              'status': 'Present',
            },
      ];
      final paviResult = PayrollCalculator.recalculateRecord(
        record: {'employeeId': 'VRM-010', 'employeeName': 'Pavithra Ravi', 'status': 'Processed'},
        employee: {
          'id': 'uuid-pavi',
          'employeeId': 'VRM-010',
          'basic_salary': 14000,
          'profile_data': {
            'salaryDetails': {'monthlyCtc': 35000, 'withPf': true, 'salaryScheme': 'WITH_PF'},
          },
        },
        monthAttendance: paviAtt,
        approvedLeaves: const [],
        holidayDates: const {'2026-11-09'},
        month: 11,
        year: 2026,
        payrollConfig: payrollConfig,
        attendancePolicies: attendancePolicies,
        shifts: shifts,
        shiftAssignments: shiftAssignments,
        todayOverride: DateTime(2026, 11, 30),
      );
      expect(paviResult['lateAttendanceDeduction'], 0.0);

      // Case 2: Keerthana K (CTC = ₹26,000 > ₹21,000 ESIC ceiling, 17/30 paid days -> prorated Gross ₹14,733 <= ₹21,000)
      // Must have EPF = ₹1,149.24 and ESIC = ₹0.00 (matches Web screenshot!)
      final keerthanaAtt = [
        for (final d in const [
          '2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06',
          '2026-11-07', '2026-11-10', '2026-11-11', '2026-11-12', '2026-11-13',
          '2026-11-14',
        ])
          {
            'employee_id': 'VRM-041',
            'date': d,
            'check_in': '10:05 AM',
            'check_out': '07:05 PM',
            'working_hours': 9,
            'status': 'Present',
          },
      ];
      final keerthanaResult = PayrollCalculator.recalculateRecord(
        record: {'employeeId': 'VRM-041', 'employeeName': 'Keerthana K', 'status': 'Processed'},
        employee: {
          'id': 'uuid-041',
          'employeeId': 'VRM-041',
          'work_shift': "10'o Clock Shift",
          'basic_salary': 10400,
          'joining_date': '2026-10-26',
          'profile_data': {
            'salaryDetails': {'monthlyCtc': 26000, 'withPf': true, 'salaryScheme': 'WITH_PF'},
          },
        },
        monthAttendance: keerthanaAtt,
        approvedLeaves: const [],
        holidayDates: const {'2026-11-09'},
        month: 11,
        year: 2026,
        payrollConfig: payrollConfig,
        attendancePolicies: attendancePolicies,
        shifts: shifts,
        todayOverride: DateTime(2026, 11, 30),
      );
      expect(keerthanaResult['totalPaidDays'], 17.0);
      expect(keerthanaResult['grossSalary'], 14733.0);
      expect(keerthanaResult['epfDeduction'], 1149.24);
      expect(keerthanaResult['esiDeduction'], 0.0);
      expect(keerthanaResult['lateAttendanceDeduction'], 0.0);
      expect(keerthanaResult['netSalary'], 13583.76);
    });
  });
}
