import 'package:businz_hrms_mobile/app/providers.dart';
import 'package:businz_hrms_mobile/core/models/app_user.dart';
import 'package:businz_hrms_mobile/core/models/permission_matrix.dart';
import 'package:businz_hrms_mobile/core/theme/app_theme.dart';
import 'package:businz_hrms_mobile/features/auth/application/auth_controller.dart';
import 'package:businz_hrms_mobile/features/auth/data/auth_repository.dart';
import 'package:businz_hrms_mobile/features/modules/presentation/module_catalog.dart';
import 'package:businz_hrms_mobile/features/settings/presentation/ceo_attendance_time_screen.dart';
import 'package:businz_hrms_mobile/features/settings/presentation/ceo_integrations_screen.dart';
import 'package:businz_hrms_mobile/features/settings/presentation/ceo_leave_settings_screen.dart';
import 'package:businz_hrms_mobile/features/settings/presentation/ceo_ot_management_screen.dart';
import 'package:businz_hrms_mobile/features/settings/presentation/ceo_payroll_settings_screen.dart';
import 'package:businz_hrms_mobile/features/shared/data/hrms_repository.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

class _StubAuthRepo implements AuthRepository {
  _StubAuthRepo(this._user);
  final AppUser _user;

  @override
  Future<AppUser?> restore() async => _user;

  @override
  Future<AppUser> login(String identifier, String password) async => _user;

  @override
  Future<Map<String, dynamic>> otpConfig() async => const {};

  @override
  Future<({int expiresInSeconds, int resendCooldownSeconds})> requestEmailOtp(
          String email) async =>
      (expiresInSeconds: 300, resendCooldownSeconds: 30);

  @override
  Future<AppUser> verifyEmailOtp(String email, String otp) async => _user;

  @override
  Future<void> logout() async {}

  @override
  Future<void> changePassword(
      {required String currentPassword, required String newPassword}) async {}

  @override
  Future<void> requestPasswordReset(String identifier) async {}

  @override
  Future<String> verifyResetOtp(String identifier, String otp) async => 'tok';

  @override
  Future<void> resetPassword(String resetToken, String password) async {}
}

class _CeoSettingsStubRepo implements HrmsRepository {
  final Map<String, dynamic> savedSettings = {};
  final List<String> approvedOtIds = [];
  Map<String, dynamic>? savedStatutory;
  Map<String, dynamic>? savedAttendanceCfg;

  @override
  dynamic noSuchMethod(Invocation invocation) =>
      Future.value(<Map<String, dynamic>>[]);

  @override
  void invalidatePayrollCache() {}

  @override
  void invalidateCache() {}

  @override
  Future<Map<String, dynamic>> getCompanySettings(List<String> keys) async => {
        'overtime_policy_data': {
          'id': 'OTP-001',
          'policyName': 'Company Overtime (OT) Policy',
          'enabled': true,
          'wageBase': 'GROSS',
          'divisorMode': 'CALENDAR_DAYS',
          'defaultDailyPaidHours': 9,
          'otEligibleAfterMinutes': 570,
          'defaultMultiplier': '2x Salary',
          'effectiveFrom': '2026-11-01',
          'version': 2,
        },
        'department_ot_policies_data': [
          {'id': 'DOT-FLOOR', 'department': 'Production', 'otAllowed': true},
        ],
        'employee_ot_policies_data': <Map<String, dynamic>>[],
        'master_leave_policies_data': [
          {
            'id': 'LP-1',
            'policyName': 'Casual Leave Policy',
            'status': 'Active',
            'monthlyFreeUnpaidLeaves': 1,
            'leaveTypes': [
              {
                'id': 'lt-1',
                'name': 'Casual Leave (CL)',
                'isPaid': true,
                'quotaPerYear': 12,
              }
            ],
          }
        ],
        'sandwich_policies_data': [
          {
            'id': 'SLP-DEFAULT',
            'policyName': 'Corporate Sandwich Leave Policy',
            'status': 'Active',
            'sandwichRuleEnabled': true,
            'countWeeklyOffAsLeave': true,
            'countPublicHolidayAsLeave': true,
            'sandwichCondition': 'BOTH_SIDES_MANDATORY',
            'payType': 'SAME_AS_APPLIED_LEAVE',
          }
        ],
        'master_attendance_policies_data': [
          {
            'id': 'AP-DEFAULT-001',
            'policyName': 'Standard Late Policy',
            'graceTimeMinutes': 10,
            'allowedLateCount': 3,
            'halfDayRuleEnabled': true,
            'halfDayThresholdCount': 4,
            'lopRuleEnabled': true,
            'lopThresholdCount': 6,
            'status': 'Active',
          }
        ],
        'holiday_policies_data': [
          {
            'id': 'hp-1',
            'name': 'Pongal',
            'date': '2026-01-14',
            'type': 'Festival',
            'applicableLocation': 'All Sites & HQ',
          }
        ],
        'weekly_schedules_data': [
          {
            'id': 'ws-default',
            'name': 'General Weekly Off',
            'workingDays': 'Monday, Tuesday, Wednesday, Thursday, Friday, Saturday',
            'offDays': 'Sunday',
            'isDefault': true,
          }
        ],
      };

  @override
  Future<dynamic> getCompanySetting(String key) async => null;

  @override
  Future<void> upsertCompanySetting(String key, dynamic value) async {
    savedSettings[key] = value;
  }

  @override
  Future<void> saveOvertimePolicies({
    required Map<String, dynamic> policy,
    required List<Map<String, dynamic>> departmentPolicies,
    required List<Map<String, dynamic>> employeePolicies,
  }) async {
    savedSettings['overtime_policy_data'] = policy;
    savedSettings['department_ot_policies_data'] = departmentPolicies;
    savedSettings['employee_ot_policies_data'] = employeePolicies;
  }

  @override
  Future<List<Map<String, dynamic>>> overtimeRecords() async => [
        {
          'id': 'ot-1',
          'employee_name': 'Ashok Kumar A',
          'date': '2026-12-09',
          'hours': 2.5,
          'status': 'Pending',
          'reason': 'Urgent dispatch',
        },
      ];

  @override
  Future<Map<String, dynamic>> approveOvertimeRecord(String id) async {
    approvedOtIds.add(id);
    return {'success': true};
  }

  @override
  Future<List<Map<String, dynamic>>> departments(
          {bool forceRefresh = false}) async =>
      [
        {'id': 'd1', 'name': 'Production'},
        {'id': 'd2', 'name': 'SALES'},
      ];

  @override
  Future<List<Map<String, dynamic>>> employees({
    bool activeOnly = false,
    bool forceRefresh = false,
  }) async =>
      [
        {
          'id': 'u1',
          'employeeId': 'VRM-024',
          'name': 'Ashok Kumar A',
          'department': 'Production',
          'role': 'Employee',
        },
      ];

  @override
  Future<List<Map<String, dynamic>>> leaves({String? employeeId}) async => [];

  @override
  Future<List<Map<String, dynamic>>> payrollComponents() async => [
        {
          'id': 'c-basic',
          'name': 'Basic Salary',
          'code': 'BASIC',
          'type': 'EARNING',
          'calculationMethod': 'PERCENTAGE',
          'defaultValue': 40,
          'percentageBase': 'CTC',
          'active': true,
        },
        {
          'id': 'c-pf',
          'name': 'Provident Fund',
          'code': 'ERF',
          'type': 'DEDUCTION',
          'calculationMethod': 'FORMULA',
          'formula': '(BASIC + DA + CONV) * 12 / 100',
          'active': true,
        },
      ];

  @override
  Future<Map<String, dynamic>> payrollStatutorySettings() async => {
        'pfEnabled': true,
        'pfRate': 12.0,
        'pfWageCeiling': 15000.0,
        'esicEnabled': true,
        'esicRate': 0.75,
        'esicSalaryThreshold': 21000.0,
        'professionalTaxEnabled': false,
        'professionalTaxAmount': 200,
        'lopEnabled': true,
        'attendanceBonusEnabled': false,
        'overtimeEnabled': true,
        'standardWorkingDays': 26,
        'payrollCycleDay': 1,
      };

  @override
  Future<Map<String, dynamic>> savePayrollStatutorySettings(
    Map<String, dynamic> payload,
  ) async {
    savedStatutory = payload;
    return {'success': true, 'data': payload};
  }

  @override
  Future<Map<String, dynamic>> attendanceSettings() async => {
        'attendanceDayStartTime': '05:00',
        'attendanceTimezone': 'Asia/Kolkata',
        'noAttendanceWithoutPunchOut': true,
        'autoPunchOutAfterHours': 12,
      };

  @override
  Future<Map<String, dynamic>> saveAttendanceSettings(
    Map<String, dynamic> payload,
  ) async {
    savedAttendanceCfg = payload;
    return {'success': true, 'data': payload};
  }

  @override
  Future<Map<String, dynamic>> geofenceSettings() async => {
        'officeName': 'Nagappa HQ',
        'address': 'Madhavaram, Chennai',
        'centerLat': 13.1490,
        'centerLng': 80.2310,
        'radiusMeters': 250,
        'enabled': true,
        'enforceStrictly': true,
      };

  @override
  Future<List<Map<String, dynamic>>> shifts() async => [
        {
          'id': 'sh-1',
          'shift_name': 'General Shift',
          'start_time': '09:30',
          'end_time': '18:30',
          'grace_period_mins': 15,
          'break_duration_mins': 45,
        },
      ];

  @override
  Future<Map<String, dynamic>> whatsappConfig() async => {
        'success': true,
        'data': {
          'isConfigured': true,
          'phoneNumberId': '104928374',
          'wabaId': '1705797794246527',
          'webhookSecret': '••••••••',
        },
      };

  @override
  Future<Map<String, dynamic>> smtpConfig() async => {
        'success': true,
        'data': {
          'configured': true,
          'smtpHost': 'smtp.gmail.com',
          'smtpPort': 587,
          'senderEmail': 'hr@businz.com',
          'hasPassword': true,
          'maskedPassword': '•••• •••• •••• ••••',
        },
      };

  @override
  Future<Map<String, dynamic>> aiStatus() async => {
        'success': true,
        'data': {
          'isConfigured': true,
          'hasKey': true,
          'maskedApiKey': 'AIzaSyAB...1234',
          'model': 'gemini-3.5-flash-lite',
        },
      };

  @override
  Future<Map<String, dynamic>> metaAdsConfig() async => {
        'success': true,
        'data': {'isConfigured': false},
      };

  @override
  Future<Map<String, dynamic>> accountingConfig() async => {
        'success': true,
        'data': {
          // Mirrors live backend default when NOT configured (must NOT count as Connected!)
          'accountingProvider': 'Tally Prime XML Server',
          'autoSyncFrequency': 'Monthly on Payroll Close',
          'isConfigured': false,
        },
      };

  @override
  Future<Map<String, dynamic>> biometricsConfig() async => {
        'success': true,
        'data': {'devicePort': 4370, 'isConfigured': false},
      };

  @override
  Future<Map<String, dynamic>> smsOtpConfig() async => {
        'success': true,
        'data': {'provider': 'MSG91', 'isConfigured': false},
      };
}

const _ceo = AppUser(
  id: 'u-ceo',
  employeeId: 'VRM-001',
  name: 'Velmurugan M',
  email: 'ceo@vrmstructures.in',
  role: 'CEO',
);

const _hr = AppUser(
  id: 'u-hr',
  employeeId: 'VRM-010',
  name: 'Pavithra Ravi',
  email: 'hr@vrmstructures.in',
  role: 'HR',
);

const _accounts = AppUser(
  id: 'u-acc',
  employeeId: 'VRM-014',
  name: 'Ajith R',
  email: 'accounts@vrmstructures.in',
  role: 'Accounts',
);

const _employee = AppUser(
  id: 'u-emp',
  employeeId: 'VRM-027',
  name: 'Ahilesh K',
  email: 'emp@vrmstructures.in',
  role: 'Employee',
);

Widget _wrapScreen(Widget screen, AppUser user, HrmsRepository repo) {
  return ProviderScope(
    key: ValueKey('scope-${user.id}'),
    overrides: [
      authRepositoryProvider.overrideWithValue(_StubAuthRepo(user)),
      hrmsRepositoryProvider.overrideWithValue(repo),
    ],
    child: MaterialApp(
      theme: AppTheme.dark(),
      home: Scaffold(body: screen),
    ),
  );
}

void main() {
  const ceoSettingKeys = [
    'ceo_ot_management',
    'ceo_integrations',
    'ceo_leave_settings',
    'ceo_payroll_settings',
    'ceo_attendance_time',
  ];

  group('Strict CEO-only RBAC for all 5 Settings Modules', () {
    test('Only CEO can access the 5 enterprise settings modules', () {
      final ceoMatrix = PermissionMatrix.fallback('CEO');
      final hrMatrix = PermissionMatrix.fallback('HR');
      final accMatrix = PermissionMatrix.fallback('Accounts');
      final empMatrix = PermissionMatrix.fallback('Employee');

      final ceoCatalogKeys =
          modulesForUser(_ceo, ceoMatrix).map((m) => m.key).toSet();
      final hrCatalogKeys =
          modulesForUser(_hr, hrMatrix).map((m) => m.key).toSet();
      final empCatalogKeys =
          modulesForUser(_employee, empMatrix).map((m) => m.key).toSet();

      for (final key in ceoSettingKeys) {
        expect(ceoMatrix.canAccessModule(key, _ceo), isTrue);
        expect(ceoCatalogKeys, contains(key));
        expect(hrMatrix.canAccessModule(key, _hr), isFalse);
        expect(hrCatalogKeys, isNot(contains(key)));
        expect(accMatrix.canAccessModule(key, _accounts), isFalse);
        expect(empMatrix.canAccessModule(key, _employee), isFalse);
        expect(empCatalogKeys, isNot(contains(key)));
      }
    });
  });

  group('CEO Settings Modules UI & Functional Persistence', () {
    testWidgets('OT Management renders policy, approves request, and guards non-CEO',
        (tester) async {
      final repo = _CeoSettingsStubRepo();
      await tester.pumpWidget(
        _wrapScreen(const CeoOtManagementScreen(), _ceo, repo),
      );
      await tester.pumpAndSettle();

      expect(find.text('Company Overtime (OT) Policy'), findsOneWidget);
      expect(find.text('Production'), findsOneWidget);

      await tester.tap(find.text('Requests'));
      await tester.pumpAndSettle();
      expect(find.text('Ashok Kumar A'), findsOneWidget);

      await tester.tap(find.text('Approve Overtime'));
      await tester.pumpAndSettle();
      expect(repo.approvedOtIds, contains('ot-1'));

      // Non-CEO restricted
      await tester.pumpWidget(
        _wrapScreen(const CeoOtManagementScreen(), _hr, repo),
      );
      await tester.pumpAndSettle();
      expect(find.text('Executive Access Only'), findsOneWidget);
    });

    testWidgets(
        'Integrations matches Web connected count (3/7) and displays saved credential banner',
        (tester) async {
      final repo = _CeoSettingsStubRepo();
      await tester.pumpWidget(
        _wrapScreen(const CeoIntegrationsScreen(), _ceo, repo),
      );
      await tester.pumpAndSettle();

      // Tally returns default accountingProvider with isConfigured:false -> must still be 3/7
      expect(find.text('3 / 7'), findsOneWidget);
      expect(find.text('WhatsApp Cloud API'), findsOneWidget);
      expect(find.text('Google Gemini AI'), findsOneWidget);
      expect(find.text('Gmail / SMTP Mail'), findsOneWidget);

      // Open WhatsApp Manage & Test sheet -> saved encrypted credentials banner shown
      await tester.tap(find.text('Manage & Test').first);
      await tester.pumpAndSettle();
      expect(find.text('Connected · Encrypted on Server'), findsOneWidget);
      expect(
        find.text('Access Token: •••••••••••••••• (Encrypted)'),
        findsOneWidget,
      );
    });

    testWidgets('Leave Management renders policies and saves Sandwich Leave rule',
        (tester) async {
      final repo = _CeoSettingsStubRepo();
      await tester.pumpWidget(
        _wrapScreen(const CeoLeaveSettingsScreen(), _ceo, repo),
      );
      await tester.pumpAndSettle();

      expect(find.text('Casual Leave Policy'), findsOneWidget);

      await tester.tap(find.text('Sandwich Rule'));
      await tester.pumpAndSettle();
      expect(find.text('Enable Sandwich Leave Rule'), findsOneWidget);

      await tester.scrollUntilVisible(
        find.text('Save Sandwich Rule'),
        200,
        scrollable: find.byType(Scrollable).last,
      );
      await tester.tap(find.text('Save Sandwich Rule'));
      await tester.pumpAndSettle();
      expect(repo.savedSettings.containsKey('sandwich_policies_data'), isTrue);
    });

    testWidgets('Payroll Settings displays components and saves statutory config',
        (tester) async {
      final repo = _CeoSettingsStubRepo();
      await tester.pumpWidget(
        _wrapScreen(const CeoPayrollSettingsScreen(), _ceo, repo),
      );
      await tester.pumpAndSettle();

      expect(find.text('Basic Salary'), findsOneWidget);
      expect(find.text('Provident Fund'), findsOneWidget);

      await tester.tap(find.text('Statutory & Cycle'));
      await tester.pumpAndSettle();

      final listScrollable = find
          .descendant(
            of: find.byType(RefreshIndicator),
            matching: find.byType(Scrollable),
          )
          .first;
      await tester.scrollUntilVisible(
        find.text('Save Payroll Settings'),
        300,
        scrollable: listScrollable,
      );
      await tester.tap(find.text('Save Payroll Settings'));
      await tester.pumpAndSettle();
      expect(repo.savedStatutory?['pfEnabled'], isTrue);
      expect(repo.savedSettings.containsKey('payroll_settings_config'), isTrue);
    });

    testWidgets('Attendance & Time renders cycle, late policy, holidays & shifts',
        (tester) async {
      final repo = _CeoSettingsStubRepo();
      await tester.pumpWidget(
        _wrapScreen(const CeoAttendanceTimeScreen(), _ceo, repo),
      );
      await tester.pumpAndSettle();

      expect(find.text('Attendance Day Cycle'), findsOneWidget);
      expect(find.text('Standard Late Policy'), findsOneWidget);

      await tester.tap(find.text('Save Cycle Rules'));
      await tester.pumpAndSettle();
      expect(repo.savedAttendanceCfg?['attendanceDayStartTime'], '05:00');

      await tester.tap(find.text('Week Off & Holidays'));
      await tester.pumpAndSettle();
      expect(find.text('Pongal'), findsOneWidget);

      await tester.drag(find.byType(Scrollable).first, const Offset(-300, 0));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Shifts'));
      await tester.pumpAndSettle();
      expect(find.text('General Shift'), findsOneWidget);
    });
  });
}
