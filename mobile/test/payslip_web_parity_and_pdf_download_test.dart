import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

import 'package:businz_hrms_mobile/app/providers.dart';
import 'package:businz_hrms_mobile/core/models/app_user.dart';
import 'package:businz_hrms_mobile/core/network/api_client.dart';
import 'package:businz_hrms_mobile/core/storage/secure_session_store.dart';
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
  TestWidgetsFlutterBinding.ensureInitialized();

  group('BUSINZ HRMS Mobile — Payslip Web Parity & Direct PDF Download', () {
    test(
      'Open Processed month recalculates LIVE from attendance instead of freezing stale saved snapshot (matches Web HRMSContext)',
      () async {
        // Stale Dec 11 saved snapshot had only 10 present + 1 week off = 11/31 days (Gross 6,387, Net 5,840.98).
        // Live Dec 18 attendance has 16 present days + 2 Sundays = 18/31 paid days:
        // CTC 18,000 -> Gross = round(18000 * 18 / 31) = 10,452
        // Basic 4,181 + HRA 3,658 + DA 2,090 + Conv 523 = 10,452
        // EPF = 12% of (4181 + 2090 + 523) = 815.28; ESIC = 0.75% of 10,452 = 78.39
        // Total Deductions = 893.67; Net = 9,558.33
        final decAttendance = <Map<String, dynamic>>[
          for (final d in const [
            1, 2, 3, 4, 5, 7, 8, 9, 10, 11, 12, 14, 15, 16, 17, 18,
          ])
            {
              'employee_id': 'uuid-022',
              'date': '2026-12-${d.toString().padLeft(2, '0')}',
              'status': 'Present',
              'check_in': '2026-12-${d.toString().padLeft(2, '0')}T04:20:00+00:00',
              'check_out': d == 18
                  ? null
                  : '2026-12-${d.toString().padLeft(2, '0')}T13:20:00+00:00',
              'working_hours': d == 18 ? 0 : 9.0,
              'method': 'Manual Punch',
            },
        ];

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
                          'id': 'stale-dec-022',
                          'employeeId': 'VRM-022',
                          'employeeName': 'Field Staff',
                          'month': 'December',
                          'year': 2026,
                          'calendarDays': 31,
                          'workingDays': 27,
                          'presentDays': 10,
                          'paidWeekOffDays': 1,
                          'paidHolidayDays': 0,
                          'paidLeaveDays': 0,
                          'lopDays': 0,
                          'totalPaidDays': 11,
                          'basicSalary': 2555,
                          'hra': 2235,
                          'da': 1277,
                          'conveyance': 320,
                          'grossSalary': 6387,
                          'epfDeduction': 498.12,
                          'esiDeduction': 47.90,
                          'totalDeductions': 546.02,
                          'netSalary': 5840.98,
                          'withPf': true,
                          'status': 'Processed',
                          'earningsBreakdown': [
                            {'name': 'BASIC SALARY', 'description': '40% of CTC | Paid 11/31 days', 'amount': 2555},
                            {'name': 'House Rent Allowance', 'description': '35% of CTC | Paid 11/31 days', 'amount': 2235},
                            {'name': 'Dearness Allowance', 'description': '20% of CTC | Paid 11/31 days', 'amount': 1277},
                            {'name': 'Conveyance', 'description': '5% of CTC | Paid 11/31 days', 'amount': 320},
                          ],
                          'deductionsBreakdown': [
                            {'name': "Employees' Provident Fund", 'amount': 498.12},
                            {'name': "Employees' State Insurance Corporation", 'amount': 47.90},
                          ],
                        },
                      ],
                    },
                    {
                      'setting_key': 'payroll_settings_config',
                      'setting_val': {
                        'pfPolicy': {'active': true, 'percentage': 12},
                        'esicPolicy': {'active': true, 'percentage': 0.75, 'grossSalaryLimit': 21000},
                        'enableProfessionalTax': true,
                        'standardPtAmount': 200,
                        'components': [
                          {'code': 'BASIC', 'name': 'BASIC SALARY', 'type': 'EARNING', 'active': true, 'calculationMethod': 'PERCENTAGE', 'percentageBase': 'CTC', 'defaultValue': 40},
                          {'code': 'HRA', 'name': 'House Rent Allowance', 'type': 'EARNING', 'active': true, 'calculationMethod': 'PERCENTAGE', 'percentageBase': 'CTC', 'defaultValue': 35},
                          {'code': 'DA', 'name': 'Dearness Allowance', 'type': 'EARNING', 'active': true, 'calculationMethod': 'PERCENTAGE', 'percentageBase': 'CTC', 'defaultValue': 20},
                          {'code': 'CONV', 'name': 'Conveyance', 'type': 'EARNING', 'active': true, 'calculationMethod': 'PERCENTAGE', 'percentageBase': 'CTC', 'defaultValue': 5},
                          {'code': 'EPF', 'name': "Employees' Provident Fund", 'type': 'DEDUCTION', 'active': true, 'calculationMethod': 'FORMULA', 'eligibilityType': 'ALL'},
                          {'code': 'ESIC', 'name': "Employees' State Insurance Corporation", 'type': 'DEDUCTION', 'active': true, 'calculationMethod': 'FORMULA', 'eligibilityType': 'SALARY_CONDITION', 'eligibilityBase': 'CTC', 'eligibilityOperator': '<=', 'eligibilityLimit': 21000},
                        ],
                      },
                    },
                    {
                      'setting_key': 'master_attendance_policies_data',
                      'setting_val': [
                        {
                          'status': 'Active',
                          'startTime': '09:30',
                          'graceTimeMinutes': 40,
                          'allowedLateCount': 3,
                          'halfDayRuleEnabled': true,
                          'halfDayThresholdCount': 4,
                          'lopRuleEnabled': true,
                          'lopThresholdCount': 6,
                        },
                      ],
                    },
                    {
                      'setting_key': 'company_info',
                      'setting_val': {'legalCompanyName': 'VRM STRUCTURES INDIA PRIVATE LIMITED'},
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
                      'id': 'sql-dec-022',
                      'employee_id': 'uuid-022',
                      'payroll_month': '2026-12-01',
                      'basic_salary': 2555,
                      'allowances': 3832,
                      'tax_deduction': 546.02,
                      'net_salary': 5840.98,
                      'status': 'Processed',
                      'employee': {'id': 'uuid-022', 'employee_id': 'VRM-022', 'first_name': 'Field', 'last_name': 'Staff', 'status': 'Active'},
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
                      'id': 'uuid-022',
                      'employee_id': 'VRM-022',
                      'first_name': 'Field',
                      'last_name': 'Staff',
                      'designation': 'Technician',
                      'status': 'Active',
                      'joining_date': '2025-10-01',
                      'basic_salary': 7200,
                      'pan_number': 'ABCDE1234F',
                      'uan_number': '101234567890',
                      'bank_name': 'HDFC Bank',
                      'account_number': '50100123456789',
                      'ifsc_code': 'HDFC0001234',
                      'profile_data': {
                        'salaryDetails': {'monthlyCtc': 18000, 'withPf': true, 'salaryScheme': 'WITH_PF'},
                      },
                    },
                  ],
                }),
                200,
              );
            }

            if (path.startsWith('attendance_records?')) {
              return http.Response(jsonEncode({'data': decAttendance}), 200);
            }
          }
          return http.Response(jsonEncode({'data': []}), 200);
        });

        final repo = HrmsRepository(
          ApiClient(sessionStore: _TestSessionStore(), httpClient: mockClient),
        );

        final rows = await repo.payrollRecords(
          month: 12,
          year: 2026,
          employeeId: 'VRM-022',
        );
        expect(rows, hasLength(1));
        final rec = rows.first;
        // Dynamically compute elapsed Sundays in Dec 2026 up to today (Dec 6, 13, 20, 27)
        // so this test stays deterministic across calendar dates.
        final nowIst = DateTime.now().toUtc().add(const Duration(hours: 5, minutes: 30));
        final cutoffDay = (nowIst.year == 2026 && nowIst.month == 12) ? nowIst.day : 31;
        var expectedSundays = 0;
        for (var d = 1; d <= cutoffDay; d++) {
          if (DateTime(2026, 12, d).weekday == DateTime.sunday) expectedSundays++;
        }
        final expectedPaidDays = 16.0 + expectedSundays;
        final expectedGross = ((18000.0 * expectedPaidDays) / 31.0).roundToDouble();
        expect(rec['presentDays'], 16.0);
        expect(rec['paidWeekOffDays'], expectedSundays.toDouble());
        expect(rec['totalPaidDays'], expectedPaidDays);
        expect(rec['grossSalary'], expectedGross);
        expect(rec['pfAmount'], greaterThan(0));
        expect(rec['esicAmount'], greaterThan(0));
        expect(rec['professionalTax'], 0.0);
        expect(
          rec['netSalary'],
          closeTo(expectedGross - (rec['totalDeductions'] as num).toDouble(), 0.02),
        );
        expect(rec['uanNumber'], '101234567890');
        expect(rec['panNumber'], 'ABCDE1234F');
      },
    );

    test(
      'Manual Punch override is not auto-converted to Half Day, IST UTC timestamps honor grace period, and Sandwich Policy converts flanked Sunday to LOP',
      () {
        final result = PayrollCalculator.recalculateRecord(
          record: {'employeeId': 'VRM-050', 'status': 'Processed'},
          employee: {
            'id': 'uuid-050',
            'employeeId': 'VRM-050',
            'basic_salary': 7200,
            'profile_data': {
              'salaryDetails': {'monthlyCtc': 18000, 'withPf': false, 'salaryScheme': 'WITHOUT_PF'},
            },
          },
          monthAttendance: [
            // Dec 1–4 Present (UTC 04:39 == 10:09 IST, within 09:30 + 40m grace => NOT late!)
            for (final d in const [1, 2, 3, 4])
              {
                'employee_id': 'VRM-050',
                'date': '2026-12-0$d',
                'status': 'Present',
                'check_in': '2026-12-0${d}T04:39:00+00:00',
                'check_out': '2026-12-0${d}T09:30:00+00:00', // 4.85h, but Manual Punch!
                'working_hours': 4.85,
                'method': 'Manual Punch',
              },
            // Dec 5 (Sat) Absent + Dec 7 (Mon) Absent => flanks Sunday Dec 6 -> Sandwich LOP!
            {'employee_id': 'VRM-050', 'date': '2026-12-05', 'status': 'Absent'},
            {'employee_id': 'VRM-050', 'date': '2026-12-07', 'status': 'Absent'},
            {'employee_id': 'VRM-050', 'date': '2026-12-08', 'status': 'Present', 'check_in': '09:30', 'check_out': '18:30', 'working_hours': 9},
          ],
          approvedLeaves: const [],
          holidayDates: const <String>{},
          month: 12,
          year: 2026,
          attendancePolicies: const [
            {
              'status': 'Active',
              'startTime': '09:30',
              'graceTimeMinutes': 40,
              'allowedLateCount': 3,
              'halfDayRuleEnabled': true,
              'halfDayThresholdCount': 4,
              'lopRuleEnabled': true,
              'lopThresholdCount': 6,
            },
          ],
          sandwichPolicies: const [
            {
              'status': 'Active',
              'sandwichRuleEnabled': true,
              'sandwichCondition': 'BOTH_SIDES_MANDATORY',
              'payType': 'SAME_AS_APPLIED_LEAVE',
              'countWeeklyOffAsLeave': true,
              'countPublicHolidayAsLeave': true,
            },
          ],
          todayOverride: DateTime(2026, 12, 8),
        );

        // Dec 1-4 Manual Punch (4 full days) + Dec 8 Present (1 day) = 5 present days (NO half-day penalty!)
        expect(result['presentDays'], 5.0);
        // Sunday Dec 6 sandwiched between Sat Dec 5 Absent and Mon Dec 7 Absent => 0 Paid Week Off, 3 LOP!
        expect(result['paidWeekOffDays'], 0.0);
        expect(result['lopDays'], 3.0);
        expect(result['totalPaidDays'], 5.0);
        // UTC 04:39 == 10:09 IST <= 10:10 IST grace => 0 late deduction
        expect(result['lateAttendanceDeduction'], 0.0);
      },
    );

    test(
      'buildOfficialPayslipPdfBytes produces a valid PDF document with sanitized filename',
      () async {
        // 1x1 transparent PNG data URI for logo & signature embedding verification
        const samplePngDataUri =
            'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
        final slip = <String, dynamic>{
          'company': {
            'companyName': 'VRM STRUCTURES INDIA PRIVATE LIMITED',
            'legalName': 'VRM STRUCTURES INDIA PRIVATE LIMITED',
            'logoUrl': samplePngDataUri,
            'signatureImageUrl': samplePngDataUri,
            'registeredAddress':
                '1427,GNT Road,Nagappa I ndustialn Estate,Puzhal,Chennai, Tamil Nadu-600066',
            'branchAddress': 'Chennai',
            'phone': '+91 9884720789',
            'website': 'https://www.vrmstructures.in',
            'gst': '33AAGCV426N1ZZ',
            'registrationNumber': 'ROC-CHENNAI-123456',
            'authorizedSignatoryName': 'Velmurugan M',
            'authorizedSignatoryDesignation': 'Managing Director',
          },
          'employee': {
            'employeeId': 'VRM-027',
            'fullName': 'Ahilesh K',
            'department': 'DEVELOPER',
            'designation': 'JUNIOR',
            'joiningDate': '2025-10-01',
            'monthlyCtc': 18000,
            'bankName': 'HDFC Bank',
            'accountNumber': '50100123456789',
            'ifscCode': 'HDFC0001234',
            'panNumber': 'ABCDE1234F',
            'uanNumber': '101234567890',
            'withPf': false,
          },
          'payroll': {
            'month': 12,
            'year': 2026,
            'monthName': 'December',
            'calendarDays': 31,
            'workingDays': 27,
            'presentDays': 16,
            'paidWeekOffDays': 2,
            'paidHolidayDays': 0,
            'paidLeaveDays': 0,
            'lopDays': 0,
            'totalPaidDays': 18,
            'withPf': false,
            'status': 'Processed',
          },
          'earnings': {
            'basicSalary': 4181,
            'hra': 3658,
            'da': 2090,
            'conveyance': 523,
            'grossSalary': 10452,
          },
          'deductions': {
            'pf': 0,
            'esic': 0,
            'professionalTax': 0,
            'totalDeductions': 0,
          },
          'earningsBreakdown': [
            {'name': 'BASIC SALARY', 'description': '40% of CTC | Paid 18/31 days', 'amount': 4181},
            {'name': 'House Rent Allowance', 'description': '35% of CTC | Paid 18/31 days', 'amount': 3658},
            {'name': 'Dearness Allowance', 'description': '20% of CTC | Paid 18/31 days', 'amount': 2090},
            {'name': 'Conveyance', 'description': '5% of CTC | Paid 18/31 days', 'amount': 523},
          ],
          'deductionsBreakdown': [
            {'name': 'EPF Employee Contribution', 'description': 'Exempt (Without PF/ESIC Scheme — Employee Profile)', 'amount': 0},
            {'name': 'ESIC Contribution', 'description': 'Exempt (Without PF/ESIC Scheme — Employee Profile)', 'amount': 0},
          ],
          'netSalary': 10452,
        };

        expect(
          officialPayslipFileName(slip),
          'Payslip_Ahilesh_K_December_2026.pdf',
        );

        final bytes = await buildOfficialPayslipPdfBytes(slip);
        final pdfAscii = latin1.decode(bytes);
        expect(pdfAscii.contains('PlusJakartaSans'), isTrue);
        expect(pdfAscii.contains('/Helvetica'), isFalse);
        expect(bytes.length, greaterThan(4000));
        // Real PDF magic header: %PDF-
        expect(String.fromCharCodes(bytes.sublist(0, 5)), '%PDF-');
      },
    );

    testWidgets(
      'Download Payslip PDF saves to Downloads & opens PDF directly (never invokes Printing.layoutPdf printer dialog)',
      (tester) async {
        final recordedCalls = <({String method, String? fileName, String? mimeType, int byteLen, String header})>[];
        const channel = MethodChannel('com.businz.hrms/document_picker');
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
            .setMockMethodCallHandler(channel, (call) async {
          final args = Map<String, dynamic>.from(call.arguments as Map);
          final bytes = args['bytes'] as Uint8List;
          recordedCalls.add((
            method: call.method,
            fileName: args['fileName']?.toString(),
            mimeType: args['mimeType']?.toString(),
            byteLen: bytes.length,
            header: String.fromCharCodes(bytes.sublist(0, 5)),
          ));
          return '/storage/emulated/0/Download/${args['fileName']}';
        });
        addTearDown(() {
          TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
              .setMockMethodCallHandler(channel, null);
        });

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
                    {'setting_key': 'company_info', 'setting_val': {'legalCompanyName': 'VRM STRUCTURES INDIA PRIVATE LIMITED'}},
                    {
                      'setting_key': 'payroll_records_data',
                      'setting_val': [
                        {
                          'id': 'rec-vrm-027',
                          'employeeId': 'VRM-027',
                          'employeeName': 'Ahilesh K',
                          'department': 'DEVELOPER',
                          'designation': 'JUNIOR',
                          'month': curMonthName,
                          'year': curYear,
                          'calendarDays': 31,
                          'workingDays': 27,
                          'presentDays': 16,
                          'paidWeekOffDays': 2,
                          'paidHolidayDays': 0,
                          'paidLeaveDays': 0,
                          'lopDays': 0,
                          'totalPaidDays': 18,
                          'basicSalary': 4181,
                          'hra': 3658,
                          'da': 2090,
                          'conveyance': 523,
                          'grossSalary': 10452,
                          'totalDeductions': 0,
                          'netSalary': 10452,
                          'withPf': false,
                          'status': 'Processed',
                          'earningsBreakdown': [
                            {'name': 'BASIC SALARY', 'description': '40% of CTC | Paid 18/31 days', 'amount': 4181},
                            {'name': 'House Rent Allowance', 'description': '35% of CTC | Paid 18/31 days', 'amount': 3658},
                            {'name': 'Dearness Allowance', 'description': '20% of CTC | Paid 18/31 days', 'amount': 2090},
                            {'name': 'Conveyance', 'description': '5% of CTC | Paid 18/31 days', 'amount': 523},
                          ],
                          'deductionsBreakdown': [],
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
                      'id': 'sql-vrm-027',
                      'employee_id': 'uuid-027',
                      'payroll_month': '$ym-01',
                      'basic_salary': 4181,
                      'allowances': 6271,
                      'net_salary': 10452,
                      'status': 'Processed',
                      'employee': {'id': 'uuid-027', 'employee_id': 'VRM-027', 'first_name': 'Ahilesh', 'last_name': 'K', 'status': 'Active'},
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
                    {
                      'id': 'uuid-027',
                      'employee_id': 'VRM-027',
                      'first_name': 'Ahilesh',
                      'last_name': 'K',
                      'status': 'Active',
                      'basic_salary': 7200,
                      'uan_number': '101999888777',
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
          ApiClient(sessionStore: _TestSessionStore(), httpClient: mockClient),
        );
        const empUser = AppUser(
          id: 'uuid-027',
          employeeId: 'VRM-027',
          name: 'Ahilesh K',
          email: 'ahilesh@example.com',
          role: 'Employee',
          department: 'DEVELOPER',
          designation: 'JUNIOR',
          companyId: 'company-a',
        );

        await tester.pumpWidget(
          ProviderScope(
            overrides: [
              hrmsRepositoryProvider.overrideWithValue(repo),
              authControllerProvider.overrideWith(() => _TestAuthController(empUser)),
            ],
            child: const MaterialApp(home: Scaffold(body: PayrollScreen())),
          ),
        );
        await tester.pumpAndSettle();

        // Tap direct Download Payslip PDF button on personal Payslip screen
        final downloadBtn = find.text('Download Payslip PDF');
        expect(downloadBtn, findsOneWidget);
        await tester.ensureVisible(downloadBtn);
        await tester.tap(downloadBtn);
        await tester.pumpAndSettle();

        expect(recordedCalls.map((c) => c.method).toList(), ['saveToDownloads', 'openFile']);
        expect(recordedCalls.first.mimeType, 'application/pdf');
        expect(recordedCalls.first.fileName, 'Payslip_Ahilesh_K_${curMonthName}_$curYear.pdf');
        expect(recordedCalls.first.header, '%PDF-');
        expect(recordedCalls.first.byteLen, greaterThan(4000));
        expect(find.textContaining('Payslip PDF saved to Downloads'), findsOneWidget);
      },
    );
  });
}
