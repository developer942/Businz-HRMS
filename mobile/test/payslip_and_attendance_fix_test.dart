import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:businz_hrms_mobile/app/providers.dart';
import 'package:businz_hrms_mobile/core/models/app_user.dart';
import 'package:businz_hrms_mobile/core/network/api_client.dart';
import 'package:businz_hrms_mobile/core/storage/secure_session_store.dart';
import 'package:businz_hrms_mobile/core/utils/amount_in_words.dart';
import 'package:businz_hrms_mobile/core/utils/payroll_calculator.dart';
import 'package:businz_hrms_mobile/features/auth/application/auth_controller.dart';
import 'package:businz_hrms_mobile/features/payroll/presentation/payroll_screen.dart';
import 'package:businz_hrms_mobile/features/shared/data/hrms_repository.dart';

class _TestAuthController extends AuthController {
  _TestAuthController(this._user);
  final AppUser _user;
  @override
  Future<AppUser?> build() async => _user;
}

class _TestSessionStore implements SecureSessionStore {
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

    test(
      'Mobile payrollRecords & payslip match Web 100% for VRM-036 (Purushothaman M) & VRM-027 (Ahilesh K) even when legacy SQL payroll_records and /payroll/records hold stale partial gross (7212 / 4154)',
      () async {
        // Build Nov 2026 attendance matching Web screenshots:
        // VRM-036: 21.5 present, 1 Paid Holiday (Nov 9), 1 Paid Leave (Nov 10), 1 Absent (Nov 11), 1 Half Day (Nov 12) => 28.5/30 paid days
        // VRM-027: 22.5 present, 1 Paid Holiday (Nov 9), 1 Paid Leave (Nov 10), 1 Half Day (Nov 11) => 29.5/30 paid days
        final novAttendance = <Map<String, dynamic>>[];
        for (var d = 1; d <= 30; d++) {
          final dt = DateTime(2026, 11, d);
          final ds = '2026-11-${d.toString().padLeft(2, '0')}';
          if (dt.weekday == DateTime.sunday || d == 9 || d == 10) continue;
          if (d == 11) {
            novAttendance.add({
              'employee_id': 'VRM-036',
              'date': ds,
              'status': 'Absent',
            });
            novAttendance.add({
              'employee_id': 'VRM-027',
              'date': ds,
              'status': 'Half Day',
              'check_in': '09:00',
              'check_out': '13:30',
              'working_hours': 4.5,
            });
          } else if (d == 12) {
            novAttendance.add({
              'employee_id': 'VRM-036',
              'date': ds,
              'status': 'Half Day',
              'check_in': '09:00',
              'check_out': '13:30',
              'working_hours': 4.5,
            });
            novAttendance.add({
              'employee_id': 'VRM-027',
              'date': ds,
              'status': 'Present',
              'check_in': '09:00',
              'check_out': '18:00',
              'working_hours': 9.0,
            });
          } else {
            novAttendance.add({
              'employee_id': 'VRM-036',
              'date': ds,
              'status': 'Present',
              'check_in': '09:00',
              'check_out': '18:00',
              'working_hours': 9.0,
            });
            novAttendance.add({
              'employee_id': 'VRM-027',
              'date': ds,
              'status': 'Present',
              'check_in': '09:00',
              'check_out': '18:00',
              'working_hours': 9.0,
            });
          }
        }

        final mockClient = MockClient((req) async {
          // Simulate broken hybrid /api/v1/payroll/records returning stale SQL gross=7212/4154
          if (req.url.path.endsWith('/payroll/records')) {
            return http.Response(
              jsonEncode({
                'success': true,
                'data': [
                  {
                    'employeeId': 'VRM-036',
                    'employeeName': 'Purushothaman M',
                    'payrollMonth': 11,
                    'payrollYear': 2026,
                    'workingDays': 26,
                    'presentDays': 5,
                    'paidWeekOffDays': 5,
                    'paidHolidayDays': 0,
                    'paidLeaveDays': 0,
                    'lopDays': 0,
                    'totalPaidDays': 30,
                    'grossSalary': 7212,
                    'totalDeductions': 250,
                    'netSalary': 6962,
                    'earningsBreakdown': [
                      {'name': 'BASIC SALARY', 'description': '40% of CTC | Paid 28.5/30 days', 'amount': 14250},
                      {'name': 'House Rent Allowance', 'description': '35% of CTC | Paid 28.5/30 days', 'amount': 12469},
                      {'name': 'Dearness Allowance', 'description': '20% of CTC | Paid 28.5/30 days', 'amount': 7125},
                      {'name': 'Conveyance', 'description': '5% of CTC | Paid 28.5/30 days', 'amount': 1781},
                    ],
                  },
                ],
              }),
              200,
            );
          }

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
                          'id': 'web-vrm-036',
                          'employeeId': 'VRM-036',
                          'employeeName': 'Purushothaman M',
                          'department': 'Production Head',
                          'designation': 'Disptach Head',
                          'month': 'November',
                          'year': 2026,
                          'basicSalary': 14250,
                          'hra': 12469,
                          'da': 7125,
                          'conveyance': 1781,
                          'grossSalary': 35625,
                          'lateAttendanceDeduction': 250,
                          'totalDeductions': 250,
                          'netSalary': 35375,
                          'withPf': false,
                          'status': 'Processed',
                          'earningsBreakdown': [
                            {'name': 'BASIC SALARY', 'description': '40% of CTC | Paid 28.5/30 days', 'amount': 14250},
                            {'name': 'House Rent Allowance', 'description': '35% of CTC | Paid 28.5/30 days', 'amount': 12469},
                            {'name': 'Dearness Allowance', 'description': '20% of CTC | Paid 28.5/30 days', 'amount': 7125},
                            {'name': 'Conveyance', 'description': '5% of CTC | Paid 28.5/30 days', 'amount': 1781},
                          ],
                          'deductionsBreakdown': [
                            {'name': 'Late Attendance Deduction', 'description': '3 Free, 1 Half-Day penalty (4 late entries)', 'amount': 250},
                          ],
                        },
                        {
                          'id': 'web-vrm-027',
                          'employeeId': 'VRM-027',
                          'employeeName': 'Ahilesh K',
                          'department': 'DEVELOPER',
                          'designation': 'JUNIOR',
                          'month': 'November',
                          'year': 2026,
                          'basicSalary': 7080,
                          'hra': 6195,
                          'da': 3540,
                          'conveyance': 885,
                          'grossSalary': 17700,
                          'totalDeductions': 0,
                          'netSalary': 17700,
                          'withPf': false,
                          'status': 'Processed',
                          'earningsBreakdown': [
                            {'name': 'BASIC SALARY', 'description': '40% of CTC | Paid 29.5/30 days', 'amount': 7080},
                            {'name': 'House Rent Allowance', 'description': '35% of CTC | Paid 29.5/30 days', 'amount': 6195},
                            {'name': 'Dearness Allowance', 'description': '20% of CTC | Paid 29.5/30 days', 'amount': 3540},
                            {'name': 'Conveyance', 'description': '5% of CTC | Paid 29.5/30 days', 'amount': 885},
                          ],
                          'deductionsBreakdown': [],
                        },
                      ],
                    },
                    {
                      'setting_key': 'employee_profiles_data',
                      'setting_val': {
                        'VRM-036': {
                          'employeeId': 'VRM-036',
                          'salaryDetails': {'monthlyCtc': 37500, 'withPf': false, 'salaryScheme': 'WITHOUT_PF'},
                        },
                        'VRM-027': {
                          'employeeId': 'VRM-027',
                          'salaryDetails': {'monthlyCtc': 18000, 'withPf': false, 'salaryScheme': 'WITHOUT_PF'},
                        },
                      },
                    },
                    {
                      'setting_key': 'leave_requests_data',
                      'setting_val': [
                        {'id': 'lr-36', 'employeeId': 'VRM-036', 'leaveType': 'Paid Leave', 'startDate': '2026-11-10', 'endDate': '2026-11-10', 'daysCount': 1, 'status': 'Approved'},
                        {'id': 'lr-27', 'employeeId': 'VRM-027', 'leaveType': 'Paid Leave', 'startDate': '2026-11-10', 'endDate': '2026-11-10', 'daysCount': 1, 'status': 'Approved'},
                      ],
                    },
                    {
                      'setting_key': 'holiday_policies_data',
                      'setting_val': [
                        {'name': 'Nov Holiday', 'holidays': [{'date': '2026-11-09', 'name': 'Festival'}]},
                      ],
                    },
                    {'setting_key': 'company_info', 'setting_val': {'legalCompanyName': 'VRM STRUCTURES INDIA PRIVATE LIMITED'}},
                  ],
                }),
                200,
              );
            }

            // Simulate STALE legacy SQL public.payroll_records rows with working_days=26, present_days=5/6, gross=7212/4154
            if (path.startsWith('payroll_records?')) {
              return http.Response(
                jsonEncode({
                  'data': [
                    {
                      'id': 'sql-vrm-036',
                      'employee_id': 'uuid-036',
                      'payroll_month': '2026-11-01',
                      'basic_salary': 7212,
                      'allowances': 0,
                      'net_salary': 6962,
                      'working_days': 26,
                      'present_days': 5,
                      'paid_leaves': 0,
                      'unpaid_leaves': 0,
                      'status': 'Processed',
                      'employee': {'id': 'uuid-036', 'employee_id': 'VRM-036', 'first_name': 'Purushothaman', 'last_name': 'M', 'designation': 'Disptach Head', 'status': 'Active'},
                    },
                    {
                      'id': 'sql-vrm-027',
                      'employee_id': 'uuid-027',
                      'payroll_month': '2026-11-01',
                      'basic_salary': 4154,
                      'allowances': 0,
                      'net_salary': 4154,
                      'working_days': 26,
                      'present_days': 6,
                      'paid_leaves': 0,
                      'unpaid_leaves': 0,
                      'status': 'Processed',
                      'employee': {'id': 'uuid-027', 'employee_id': 'VRM-027', 'first_name': 'Ahilesh', 'last_name': 'K', 'designation': 'JUNIOR', 'status': 'Active'},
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
                    {'id': 'uuid-036', 'employee_id': 'VRM-036', 'first_name': 'Purushothaman', 'last_name': 'M', 'designation': 'Disptach Head', 'status': 'Active', 'joining_date': '2026-07-14', 'basic_salary': 15000},
                    {'id': 'uuid-027', 'employee_id': 'VRM-027', 'first_name': 'Ahilesh', 'last_name': 'K', 'designation': 'JUNIOR', 'status': 'Active', 'joining_date': '2026-08-01', 'basic_salary': 7200},
                  ],
                }),
                200,
              );
            }

            if (path.startsWith('attendance_records?')) {
              return http.Response(jsonEncode({'data': novAttendance}), 200);
            }

            return http.Response(jsonEncode({'data': []}), 200);
          }

          return http.Response(jsonEncode({'data': []}), 200);
        });

        final repo = HrmsRepository(
          ApiClient(sessionStore: _TestSessionStore(), httpClient: mockClient),
        );

        final records = await repo.payrollRecords(month: 11, year: 2026);
        expect(records.length, 2);

        final purush = records.firstWhere((r) => r['employeeId'] == 'VRM-036');
        expect(purush['grossSalary'], 35625.0);
        expect(purush['totalDeductions'], 250.0);
        expect(purush['netSalary'], 35375.0);
        expect(purush['workingDays'], 24.0);
        expect(purush['presentDays'], 21.5);
        expect(purush['paidWeekOffDays'], 5.0);
        expect(purush['paidHolidayDays'], 1.0);
        expect(purush['paidLeaveDays'], 1.0);
        expect(purush['lopDays'], 1.5);
        expect(purush['totalPaidDays'], 28.5);

        final purushSlip = await repo.payslip('VRM-036', month: 11, year: 2026, fallbackRecord: purush);
        expect((purushSlip['earnings'] as Map)['grossSalary'], 35625.0);
        expect(purushSlip['netSalary'], 35375.0);
        final purushDeds = (purushSlip['deductionsBreakdown'] as List).cast<Map<String, dynamic>>();
        expect(
          purushDeds.any((d) => d['description'].toString().contains('Without PF/ESIC Scheme')),
          isTrue,
        );
        expect(
          purushDeds.any((d) => d['description'].toString().contains('6 Months')),
          isFalse,
        );

        final ahilesh = records.firstWhere((r) => r['employeeId'] == 'VRM-027');
        expect(ahilesh['grossSalary'], 17700.0);
        expect(ahilesh['totalDeductions'], 0.0);
        expect(ahilesh['netSalary'], 17700.0);
        expect(ahilesh['workingDays'], 24.0);
        expect(ahilesh['presentDays'], 22.5);
        expect(ahilesh['paidWeekOffDays'], 5.0);
        expect(ahilesh['paidHolidayDays'], 1.0);
        expect(ahilesh['paidLeaveDays'], 1.0);
        expect(ahilesh['lopDays'], 0.5);
        expect(ahilesh['totalPaidDays'], 29.5);
      },
    );

    testWidgets(
      'PayrollScreen Official Payslip UI renders reconciled Gross ₹35,625 / Net ₹35,375 (never stale ₹7,212) and Web PF/ESIC exemption label',
      (tester) async {
        final now = DateTime.now();
        final monthNames = [
          'January', 'February', 'March', 'April', 'May', 'June',
          'July', 'August', 'September', 'October', 'November', 'December',
        ];
        final curMonthName = monthNames[now.month - 1];
        final curYear = now.year;
        final ym = '$curYear-${now.month.toString().padLeft(2, '0')}';

        final mockClient = MockClient((req) async {
          if (req.url.path.contains('/data-gateway/proxy')) {
            final body = jsonDecode(req.body) as Map<String, dynamic>;
            final path = (body['path'] ?? '').toString();
            if (path.contains('company_settings')) {
              return http.Response(
                jsonEncode({
                  'data': [
                    {
                      'setting_key': 'company_info',
                      'setting_val': {'legalCompanyName': 'VRM STRUCTURES INDIA PRIVATE LIMITED'},
                    },
                    {
                      'setting_key': 'payroll_records_data',
                      'setting_val': [
                        {
                          'id': 'web-vrm-036-ui',
                          'employeeId': 'VRM-036',
                          'employeeName': 'Purushothaman M',
                          'department': 'Production Head',
                          'designation': 'Disptach Head',
                          'month': curMonthName,
                          'year': curYear,
                          'calendarDays': 30,
                          'workingDays': 24,
                          'presentDays': 21.5,
                          'paidWeekOffDays': 5,
                          'paidHolidayDays': 1,
                          'paidLeaveDays': 1,
                          'lopDays': 1.5,
                          'totalPaidDays': 28.5,
                          'grossSalary': 35625,
                          'totalDeductions': 250,
                          'netSalary': 35375,
                          'withPf': false,
                          'status': 'Processed',
                          'earningsBreakdown': [
                            {'name': 'BASIC SALARY', 'description': '40% of CTC | Paid 28.5/30 days', 'amount': 14250},
                            {'name': 'House Rent Allowance', 'description': '35% of CTC | Paid 28.5/30 days', 'amount': 12469},
                            {'name': 'Dearness Allowance', 'description': '20% of CTC | Paid 28.5/30 days', 'amount': 7125},
                            {'name': 'Conveyance', 'description': '5% of CTC | Paid 28.5/30 days', 'amount': 1781},
                          ],
                          'deductionsBreakdown': [
                            {'name': 'Late Attendance Deduction', 'description': '3 Free, 1 Half-Day penalty (4 late entries)', 'amount': 250},
                          ],
                        },
                      ],
                    },
                  ],
                }),
                200,
              );
            }
            if (path.contains('payroll_records')) {
              return http.Response(
                jsonEncode({
                  'data': [
                    {
                      'id': 'sql-vrm-036-ui',
                      'employee_id': 'uuid-036',
                      'payroll_month': '$ym-01',
                      'basic_salary': 7212,
                      'net_salary': 6962,
                      'working_days': 26,
                      'present_days': 5,
                      'status': 'Processed',
                      'employee': {'id': 'uuid-036', 'employee_id': 'VRM-036', 'first_name': 'Purushothaman', 'last_name': 'M', 'status': 'Active'},
                    },
                  ],
                }),
                200,
              );
            }
            if (path.contains('employees')) {
              return http.Response(
                jsonEncode({
                  'data': [
                    {'id': 'uuid-036', 'employee_id': 'VRM-036', 'first_name': 'Purushothaman', 'last_name': 'M', 'status': 'Active', 'basic_salary': 15000},
                  ],
                }),
                200,
              );
            }
          }
          return http.Response(jsonEncode({'data': []}), 200);
        });

        final repo = HrmsRepository(
          ApiClient(sessionStore: _TestSessionStore(), httpClient: mockClient),
        );
        const ceoUser = AppUser(
          id: 'ceo-1',
          employeeId: 'VRM-001',
          name: 'Velmurugan M',
          email: 'ceo@businz.com',
          role: 'CEO',
          department: 'Management',
          designation: 'CEO',
          companyId: 'company-a',
        );

        await tester.pumpWidget(
          ProviderScope(
            overrides: [
              hrmsRepositoryProvider.overrideWithValue(repo),
              authControllerProvider.overrideWith(() => _TestAuthController(ceoUser)),
            ],
            child: const MaterialApp(home: Scaffold(body: PayrollScreen())),
          ),
        );
        await tester.pumpAndSettle();

        expect(find.text('Purushothaman M'), findsOneWidget);
        expect(find.textContaining('35,375'), findsWidgets);
        expect(find.textContaining('7,212'), findsNothing);

        await tester.tap(find.text('Purushothaman M'));
        await tester.pumpAndSettle();

        expect(find.text('Official Employee Payslip'), findsOneWidget);
        expect(find.textContaining('7,212'), findsNothing);
        expect(find.textContaining('6 Months'), findsNothing);

        final slipList = find.byType(ListView).last;
        await tester.drag(slipList, const Offset(0, -450));
        await tester.pumpAndSettle();
        expect(find.text('Gross Earnings'), findsOneWidget);
        expect(find.text('₹35,625.00'), findsOneWidget);

        await tester.drag(slipList, const Offset(0, -450));
        await tester.pumpAndSettle();
        expect(find.text('Total Deductions'), findsOneWidget);
        expect(
          find.text('Exempt (Without PF/ESIC Scheme — Employee Profile)'),
          findsNWidgets(2),
        );
        expect(find.text('₹35,375.00'), findsWidgets);
        expect(find.textContaining('6 Months'), findsNothing);
      },
    );
  });
}
