import 'dart:async';
import 'dart:convert';

import 'package:businz_hrms_mobile/app/app.dart';
import 'package:businz_hrms_mobile/app/providers.dart';
import 'package:businz_hrms_mobile/core/models/app_user.dart';
import 'package:businz_hrms_mobile/core/models/module_entitlements.dart';
import 'package:businz_hrms_mobile/core/models/permission_matrix.dart';
import 'package:businz_hrms_mobile/core/network/api_client.dart';
import 'package:businz_hrms_mobile/core/network/api_exception.dart';
import 'package:businz_hrms_mobile/core/storage/secure_session_store.dart';
import 'package:businz_hrms_mobile/core/theme/app_theme.dart';
import 'package:businz_hrms_mobile/features/auth/application/auth_controller.dart';
import 'package:businz_hrms_mobile/features/auth/data/auth_repository.dart';
import 'package:businz_hrms_mobile/features/modules/presentation/more_screen.dart';
import 'package:businz_hrms_mobile/features/notifications/presentation/notifications_screen.dart';
import 'package:businz_hrms_mobile/features/shared/data/hrms_repository.dart';
import 'package:businz_hrms_mobile/features/shared/presentation/async_content.dart';
import 'package:businz_hrms_mobile/features/shell/presentation/home_shell.dart';
import 'package:businz_hrms_mobile/features/tracking/application/duty_tracking_controller.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:geolocator/geolocator.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

class _MemorySessionStore implements SecureSessionStore {
  String? accessToken;
  String? refreshToken;
  Map<String, dynamic>? user;
  final Map<String, String> values = {};

  @override
  Future<String?> readAccessToken() async => accessToken;

  @override
  Future<String?> readRefreshToken() async => refreshToken;

  @override
  Future<Map<String, dynamic>?> readUser() async =>
      user == null ? null : Map<String, dynamic>.from(user!);

  @override
  Future<String?> readProtectedValue(String key) async => values[key];

  @override
  Future<void> writeProtectedValue(String key, String value) async {
    values[key] = value;
  }

  @override
  Future<void> deleteProtectedValue(String key) async {
    values.remove(key);
  }

  @override
  Future<void> save({
    required String accessToken,
    String? refreshToken,
    required Map<String, dynamic> user,
  }) async {
    this.accessToken = accessToken;
    if (refreshToken != null && refreshToken.isNotEmpty) {
      this.refreshToken = refreshToken;
    }
    this.user = Map<String, dynamic>.from(user);
  }

  @override
  Future<void> clear() async {
    await clearCompanyEntitlements();
    accessToken = null;
    refreshToken = null;
    user = null;
  }
}

class _NullReturningSecureStorage extends FlutterSecureStorage {
  _NullReturningSecureStorage();

  @override
  Future<String?> read({
    required String key,
    IOSOptions? iOptions,
    AndroidOptions? aOptions,
    LinuxOptions? lOptions,
    WebOptions? webOptions,
    MacOsOptions? mOptions,
    WindowsOptions? wOptions,
  }) async =>
      null;

  @override
  Future<void> write({
    required String key,
    required String? value,
    IOSOptions? iOptions,
    AndroidOptions? aOptions,
    LinuxOptions? lOptions,
    WebOptions? webOptions,
    MacOsOptions? mOptions,
    WindowsOptions? wOptions,
  }) async {}

  @override
  Future<void> delete({
    required String key,
    IOSOptions? iOptions,
    AndroidOptions? aOptions,
    LinuxOptions? lOptions,
    WebOptions? webOptions,
    MacOsOptions? mOptions,
    WindowsOptions? wOptions,
  }) async {}
}

String _makeJwt({required int expSeconds}) {
  String b64(Map<String, dynamic> obj) =>
      base64Url.encode(utf8.encode(jsonEncode(obj))).replaceAll('=', '');
  return '${b64({'alg': 'HS256', 'typ': 'JWT'})}.${b64({'id': 'u-1', 'exp': expSeconds})}.sig';
}

const _basicPlanModules = [
  'dashboard',
  'employees',
  'face_attendance',
  'attendance_log',
  'attendance',
  'leave',
  'shift',
  'tasks',
  'payroll',
  'notifications',
  'settings',
];

const _standardPlanModules = [
  ..._basicPlanModules,
  'overtime',
  'tracking',
  'performance',
  'recruitment',
  'ai_chatbot',
];

const _advancedPlanModules = [
  ..._standardPlanModules,
  'customer_data',
  'whatsapp_crm',
  'accounts_payment',
  'finance_claims',
  'advance_salary',
  'petty_cash',
  'assets',
];

const _customMinimalModules = [
  'dashboard',
  'employees',
  'notifications',
  'settings',
  'leave',
  'whatsapp_crm',
];

class _StubHrmsRepo implements HrmsRepository {
  _StubHrmsRepo({this.notifications = const []});
  final List<Map<String, dynamic>> notifications;

  @override
  dynamic noSuchMethod(Invocation invocation) =>
      Future.value(<Map<String, dynamic>>[]);

  @override
  void invalidateCache() {}

  @override
  Future<Map<String, dynamic>> permissions() async => const {'data': []};

  @override
  Future<Map<String, dynamic>> attendanceSummary() async => const {
        'totalEmployees': 12,
        'presentCount': 10,
        'absentCount': 1,
        'lateCount': 1,
        'onDutyCount': 0,
      };

  @override
  Future<Map<String, dynamic>> shiftStatus(String employeeId) async => const {
        'shiftName': 'General Shift',
        'canCheckIn': true,
        'canCheckOut': false,
      };

  @override
  Future<Map<String, dynamic>> leaveBalances(String employeeId) async =>
      const {'totalPaidRemaining': 6};

  @override
  Future<Map<String, dynamic>> notificationFeed(
          {int limit = 50, int offset = 0}) async =>
      {
        'data': notifications,
        'meta': {'unread': notifications.length}
      };

  @override
  Future<Map<String, dynamic>> activePettyCashCustodian() async =>
      const <String, dynamic>{};

  @override
  Future<List<Map<String, dynamic>>> attendance(
          {String? employeeId, String? date}) async =>
      const [];

  @override
  Future<List<Map<String, dynamic>>> leaves({String? employeeId}) async =>
      const [];

  @override
  Future<List<Map<String, dynamic>>> tasks() async => const [];

  @override
  Future<List<Map<String, dynamic>>> fieldAllowanceRequests() async => const [];

  @override
  Future<List<Map<String, dynamic>>> pettyCashRequests() async => const [];

  @override
  Future<List<Map<String, dynamic>>> loanRecords() async => const [];

  @override
  Future<List<Map<String, dynamic>>> payrollRecords(
          {int? month, int? year, String? employeeId}) async =>
      const [];

  @override
  Future<List<Map<String, dynamic>>> shiftRequests() async => const [];

  @override
  Future<List<Map<String, dynamic>>> trackingTrips() async => const [];

  @override
  Future<List<Map<String, dynamic>>> employees(
          {bool activeOnly = false, bool forceRefresh = false}) async =>
      const [];

  @override
  Future<List<Map<String, dynamic>>> attendanceRecordsForOvertime() async =>
      const [];

  @override
  Future<List<Map<String, dynamic>>> overtimeRecords() async => const [];
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  group('Dynamic Company Module Entitlements & Role Intersection', () {
    test('Fail-closed: non-grandfathered company with empty enabledModules NEVER shows optional modules', () {
      const user = AppUser(
        id: 'u-b',
        employeeId: 'B-001',
        name: 'Company B CEO',
        email: 'ceo@companyb.test',
        role: 'CEO',
        companyId: 'company-b',
        isGrandfathered: false,
        enabledModules: [],
        entitlementsLoaded: false,
      );
      final matrix = PermissionMatrix.fallback(user.role);

      expect(user.effectiveGrandfathered, isFalse);
      expect(user.hasModule('whatsapp_crm'), isFalse);
      expect(user.hasModule('tracking'), isFalse);
      expect(user.hasModule('payroll'), isFalse);
      expect(user.hasModule('leave'), isFalse);
      expect(user.hasModule('tasks'), isFalse);
      expect(matrix.canAccessModule('whatsapp_crm', user), isFalse);
      expect(matrix.canAccessModule('payroll', user), isFalse);
      expect(user.hasModule('profile'), isTrue);
      expect(user.hasModule('dashboard'), isTrue);
    });

    test('VRM Structures (company-a) stays grandfathered and preserves ALL existing modules & roles', () {
      const vrmCeo = AppUser(
        id: 'u-vrm-ceo',
        employeeId: 'VRM-001',
        name: 'VRM CEO',
        email: 'ceo@vrm.local',
        role: 'CEO',
        companyId: 'company-a',
        isGrandfathered: true,
        enabledModules: [],
      );
      const vrmEmp = AppUser(
        id: 'u-vrm-emp',
        employeeId: 'VRM-027',
        name: 'VRM Employee',
        email: 'emp@vrm.local',
        role: 'Employee',
        companyId: 'company-a',
        isGrandfathered: true,
        enabledModules: [],
      );

      final ceoMatrix = PermissionMatrix.fallback(vrmCeo.role);
      final empMatrix = PermissionMatrix.fallback(vrmEmp.role);

      expect(ceoMatrix.canAccessModule('whatsapp_crm', vrmCeo), isTrue);
      expect(ceoMatrix.canAccessModule('tracking', vrmCeo), isTrue);
      expect(ceoMatrix.canAccessModule('ai_chatbot', vrmCeo), isTrue);
      expect(ceoMatrix.canAccessModule('ceo_ot_management', vrmCeo), isTrue);
      expect(ceoMatrix.canAccessModule('face_attendance', vrmCeo), isFalse);
      expect(ceoMatrix.canAccessModule('accounts_payment', vrmCeo), isFalse);

      expect(empMatrix.canAccessModule('whatsapp_crm', vrmEmp), isTrue);
      expect(empMatrix.canAccessModule('leave', vrmEmp), isTrue);
      expect(empMatrix.canAccessModule('employees', vrmEmp), isFalse);
    });

    test('Enforces BOTH company plan AND role across BASIC, STANDARD, ADVANCED, and CUSTOM plans', () {
      AppUser mkUser(String role, List<String> planMods) => AppUser(
            id: 'u-$role',
            employeeId: 'EMP-$role',
            name: 'User $role',
            email: '$role@tenant.test',
            role: role,
            companyId: 'company-plan-test',
            isGrandfathered: false,
            enabledModules: planMods,
            entitlementsLoaded: true,
          );

      // BASIC plan: has leave/tasks/payroll/shifts, does NOT have whatsapp_crm/tracking/overtime/finance_claims/petty_cash/advance_salary/assets/ai_chatbot/recruitment
      for (final role in ['CEO', 'HR Manager', 'Manager', 'Employee']) {
        final u = mkUser(role, _basicPlanModules);
        final m = PermissionMatrix.fallback(role);
        expect(m.canAccessModule('leave', u), isTrue, reason: '$role BASIC leave');
        expect(m.canAccessModule('tasks', u), isTrue, reason: '$role BASIC tasks');
        expect(m.canAccessModule('payroll', u), isTrue, reason: '$role BASIC payroll');
        expect(m.canAccessModule('whatsapp_crm', u), isFalse, reason: '$role BASIC whatsapp_crm');
        expect(m.canAccessModule('tracking', u), isFalse, reason: '$role BASIC tracking');
        expect(m.canAccessModule('overtime', u), isFalse, reason: '$role BASIC overtime');
        expect(m.canAccessModule('field_allowance', u), isFalse, reason: '$role BASIC finance_claims');
        expect(m.canAccessModule('petty_cash', u), isFalse, reason: '$role BASIC petty_cash');
        expect(m.canAccessModule('advance_salary', u), isFalse, reason: '$role BASIC advance_salary');
        expect(m.canAccessModule('assets', u), isFalse, reason: '$role BASIC assets');
        expect(m.canAccessModule('ai_chatbot', u), isFalse, reason: '$role BASIC ai_chatbot');
        expect(m.canAccessModule('contact_scanner', u), isFalse, reason: '$role BASIC customer_data');
      }
      // CEO policy screen follows underlying module: OT Management hidden on BASIC, Payroll Settings visible on BASIC
      final basicCeo = mkUser('CEO', _basicPlanModules);
      final basicCeoM = PermissionMatrix.fallback('CEO');
      expect(basicCeoM.canAccessModule('ceo_ot_management', basicCeo), isFalse);
      expect(basicCeoM.canAccessModule('ceo_payroll_settings', basicCeo), isTrue);

      // STANDARD plan: adds overtime, tracking, recruitment, ai_chatbot (for CEO only), still blocks whatsapp_crm & finance_claims
      final stdCeo = mkUser('CEO', _standardPlanModules);
      final stdEmp = mkUser('Employee', _standardPlanModules);
      expect(PermissionMatrix.fallback('CEO').canAccessModule('ai_chatbot', stdCeo), isTrue);
      expect(PermissionMatrix.fallback('Employee').canAccessModule('ai_chatbot', stdEmp), isFalse);
      expect(PermissionMatrix.fallback('Employee').canAccessModule('tracking', stdEmp), isTrue);
      expect(PermissionMatrix.fallback('CEO').canAccessModule('whatsapp_crm', stdCeo), isFalse);
      expect(PermissionMatrix.fallback('CEO').canAccessModule('field_allowance', stdCeo), isFalse);

      // ADVANCED plan: enables all modules, role restrictions still apply (Employee cannot open Employee Directory or CEO settings)
      final advEmp = mkUser('Employee', _advancedPlanModules);
      final advEmpM = PermissionMatrix.fallback('Employee');
      expect(advEmpM.canAccessModule('whatsapp_crm', advEmp), isTrue);
      expect(advEmpM.canAccessModule('field_allowance', advEmp), isTrue);
      expect(advEmpM.canAccessModule('employees', advEmp), isFalse);
      expect(advEmpM.canAccessModule('ceo_ot_management', advEmp), isFalse);

      // CUSTOM minimal plan: only leave + whatsapp_crm enabled
      final customHr = mkUser('HR Manager', _customMinimalModules);
      final customHrM = PermissionMatrix.fallback('HR Manager');
      expect(customHrM.canAccessModule('leave', customHr), isTrue);
      expect(customHrM.canAccessModule('whatsapp_crm', customHr), isTrue);
      expect(customHrM.canAccessModule('tasks', customHr), isFalse);
      expect(customHrM.canAccessModule('face_attendance', customHr), isFalse);
      expect(customHrM.canAccessModule('payroll', customHr), isFalse);
    });

    test('Offline cache is company-scoped and cleared on logout and company switch', () async {
      final store = _MemorySessionStore();
      final client = ApiClient(
        sessionStore: store,
        httpClient: MockClient((req) async {
          if (req.url.path.endsWith('/auth/login')) {
            return http.Response(
              jsonEncode({
                'success': true,
                'data': {
                  'accessToken': 'tok-b',
                  'refreshToken': 'ref-b',
                  'user': {
                    'id': 'u-1',
                    'employeeId': 'B-001',
                    'name': 'Beta CEO',
                    'email': 'ceo@beta.test',
                    'role': 'CEO',
                    'companyId': 'company-b',
                    'isGrandfathered': false,
                    'enabledModules': _basicPlanModules,
                  },
                },
              }),
              200,
              headers: {'content-type': 'application/json'},
            );
          }
          if (req.url.path.endsWith('/auth/switch-company')) {
            return http.Response(
              jsonEncode({
                'success': true,
                'data': {
                  'accessToken': 'tok-c',
                  'refreshToken': 'ref-c',
                  'user': {
                    'id': 'u-1',
                    'employeeId': 'C-001',
                    'name': 'Gamma CEO',
                    'email': 'ceo@beta.test',
                    'role': 'CEO',
                    'companyId': 'company-c',
                    'isGrandfathered': false,
                    'enabledModules': _customMinimalModules,
                  },
                },
              }),
              200,
              headers: {'content-type': 'application/json'},
            );
          }
          return http.Response(jsonEncode({'success': true}), 200);
        }),
      );

      final repo = AuthRepository(client, store);
      await repo.login('ceo@beta.test', 'Pass@123');
      expect(await store.readCompanyEntitlements('company-b'), isNotNull);

      // Offline boot restores company-b's exact saved list
      final offlineUser = await repo.readCachedSessionUser();
      expect(offlineUser?.companyId, 'company-b');
      expect(offlineUser?.hasModule('payroll'), isTrue);
      expect(offlineUser?.hasModule('whatsapp_crm'), isFalse);

      // Company switch clears company-b cache and stores company-c cache
      await repo.switchCompany('company-c');
      expect(await store.readCompanyEntitlements('company-b'), isNull);
      final cachedC = await store.readCompanyEntitlements('company-c');
      expect(cachedC?.enabledModules, contains('whatsapp_crm'));
      expect(cachedC?.enabledModules, isNot(contains('payroll')));

      // Logout clears all cached entitlements
      await repo.logout();
      expect(await store.readCompanyEntitlements('company-c'), isNull);
    });

    test('Live refresh updates modules WITHOUT logout & stops active GPS tracking when tracking is disabled', () async {
      final store = _MemorySessionStore();
      var serverModules = List<String>.from(_standardPlanModules);
      final posStream = StreamController<Position>.broadcast();

      final client = ApiClient(
        sessionStore: store,
        httpClient: MockClient((req) async {
          if (req.url.path.endsWith('/auth/login')) {
            return http.Response(
              jsonEncode({
                'success': true,
                'data': {
                  'accessToken': _makeJwt(
                    expSeconds:
                        DateTime.now().toUtc().millisecondsSinceEpoch ~/ 1000 +
                            3600,
                  ),
                  'refreshToken': 'ref-live-1',
                  'user': {
                    'id': 'u-field',
                    'employeeId': 'STD-009',
                    'name': 'Field Staff',
                    'email': 'field@std.test',
                    'role': 'Employee',
                    'companyId': 'company-std',
                    'isGrandfathered': false,
                    'enabledModules': serverModules,
                  },
                },
              }),
              200,
              headers: {'content-type': 'application/json'},
            );
          }
          if (req.url.path.endsWith('/saas/workspace/entitlements')) {
            return http.Response(
              jsonEncode({
                'success': true,
                'data': {
                  'companyId': 'company-std',
                  'isGrandfathered': false,
                  'subscriptionStatus': 'ACTIVE',
                  'enabledModules': serverModules,
                },
              }),
              200,
              headers: {'content-type': 'application/json'},
            );
          }
          return http.Response(jsonEncode({'success': true, 'data': {}}), 200);
        }),
      );

      final trackingCtrl = DutyTrackingController(
        repository: HrmsRepository(client),
        secureStore: store,
        positionStreamFactory: (_) => posStream.stream,
        currentPositionGetter: (_) async => Position(
          latitude: 13.08,
          longitude: 80.27,
          timestamp: DateTime.now().toUtc(),
          accuracy: 8.0,
          altitude: 0,
          altitudeAccuracy: 0,
          heading: 0,
          headingAccuracy: 0,
          speed: 1.0,
          speedAccuracy: 0.5,
        ),
        isLocationServiceEnabled: () async => true,
        checkPermission: () async => LocationPermission.always,
        requestPermission: () async => LocationPermission.always,
        reverseGeocode: (_, __) async => 'Chennai',
        streamBindWatchdogDelay: null,
      );

      final container = ProviderContainer(
        overrides: [
          secureStoreProvider.overrideWithValue(store),
          apiClientProvider.overrideWithValue(client),
          authRepositoryProvider.overrideWithValue(AuthRepository(client, store)),
          hrmsRepositoryProvider.overrideWithValue(_StubHrmsRepo()),
          dutyTrackingControllerProvider.overrideWith((_) => trackingCtrl),
        ],
      );
      addTearDown(() async {
        container.dispose();
        await posStream.close();
      });

      await container.read(authControllerProvider.future);
      final loggedIn = await container
          .read(authControllerProvider.notifier)
          .login('field@std.test', 'Pass@123');
      expect(loggedIn, isTrue);
      // Let login's background refreshEntitlements settle cleanly
      await Future<void>.delayed(const Duration(milliseconds: 20));
      expect(container.read(authControllerProvider).value?.hasModule('tracking'), isTrue);

      // Start active GPS tracking
      await trackingCtrl.startForTrackingFieldDuty(
        tripId: 'trip-1',
        employeeId: 'STD-009',
        isTrackingAuthorized: true,
      );
      expect(trackingCtrl.state.isActivelyCollecting, isTrue);
      expect(trackingCtrl.hasActiveStream, isTrue);

      // Super Admin disables tracking & tasks while employee stays logged in
      serverModules = _basicPlanModules.where((m) => m != 'tasks').toList();
      await container
          .read(authControllerProvider.notifier)
          .refreshEntitlements(force: true);

      final updatedUser = container.read(authControllerProvider).value;
      expect(updatedUser, isNotNull); // NO logout!
      expect(updatedUser!.hasModule('tracking'), isFalse);
      expect(updatedUser.hasModule('tasks'), isFalse);
      expect(trackingCtrl.state.isActivelyCollecting, isFalse);
      expect(trackingCtrl.hasActiveStream, isFalse);
    });

    testWidgets('Hides disabled modules in HomeShell bottom nav, MoreScreen, Search, Notifications & shows plan message on 403', (tester) async {
      final store = _MemorySessionStore();
      const basicEmp = AppUser(
        id: 'u-b-emp',
        employeeId: 'B-010',
        name: 'Basic Employee',
        email: 'emp@basic.test',
        role: 'Employee',
        companyId: 'company-basic',
        isGrandfathered: false,
        enabledModules: _customMinimalModules, // ONLY leave + whatsapp_crm
        entitlementsLoaded: true,
      );
      store.accessToken = 'tok';
      store.user = basicEmp.toJson();

      final client = ApiClient(
        sessionStore: store,
        httpClient: MockClient((req) async => http.Response(
              jsonEncode({
                'success': true,
                'data': {
                  'companyId': 'company-basic',
                  'isGrandfathered': false,
                  'subscriptionStatus': 'ACTIVE',
                  'enabledModules': _customMinimalModules,
                },
              }),
              200,
              headers: {'content-type': 'application/json'},
            )),
      );

      final stubRepo = _StubHrmsRepo(
        notifications: const [
          {
            'id': 'n-1',
            'title': 'Leave Approved',
            'message': 'Your leave is approved',
            'category': 'Leave',
            'link': '/leave',
            'read': false,
          },
          {
            'id': 'n-2',
            'title': 'GPS Alert',
            'message': 'Tracking interruption',
            'category': 'Tracking',
            'link': '/tracking',
            'read': false,
          },
        ],
      );

      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            secureStoreProvider.overrideWithValue(store),
            apiClientProvider.overrideWithValue(client),
            authRepositoryProvider
                .overrideWithValue(AuthRepository(client, store)),
            hrmsRepositoryProvider.overrideWithValue(stubRepo),
          ],
          child: MaterialApp(
            theme: AppTheme.light(),
            home: const HomeShell(),
          ),
        ),
      );
      await tester.pumpAndSettle();

      // Bottom nav shows Home, Leave, More — hides Tasks and Attendance!
      expect(find.text('Home'), findsWidgets);
      expect(find.text('Leave'), findsWidgets);
      expect(find.text('More'), findsWidgets);
      expect(find.text('Tasks'), findsNothing);
      expect(find.text('Attendance'), findsNothing);

      // MoreScreen hides disabled modules (Payroll, Tracking, Finance & Claims)
      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            secureStoreProvider.overrideWithValue(store),
            apiClientProvider.overrideWithValue(client),
            authRepositoryProvider
                .overrideWithValue(AuthRepository(client, store)),
            hrmsRepositoryProvider.overrideWithValue(stubRepo),
          ],
          child: MaterialApp(
            theme: AppTheme.light(),
            home: const Scaffold(body: MoreScreen()),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('WhatsApp CRM'), findsOneWidget);
      expect(find.text('Leave Request'), findsOneWidget);
      expect(find.text('Field Tracking'), findsNothing);
      expect(find.text('Finance & Claims'), findsNothing);
      expect(find.text('My Payslips'), findsNothing);

      // NotificationsScreen hides disabled module notification ('GPS Alert')
      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            secureStoreProvider.overrideWithValue(store),
            apiClientProvider.overrideWithValue(client),
            authRepositoryProvider
                .overrideWithValue(AuthRepository(client, store)),
            hrmsRepositoryProvider.overrideWithValue(stubRepo),
          ],
          child: MaterialApp(
            theme: AppTheme.light(),
            home: const Scaffold(body: NotificationsScreen()),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('Leave Approved'), findsOneWidget);
      expect(find.text('GPS Alert'), findsNothing);

      // AppErrorView renders exact "This module is not in your plan" for 403 MODULE_NOT_ENABLED
      await tester.pumpWidget(
        MaterialApp(
          theme: AppTheme.light(),
          home: Scaffold(
            body: AppErrorView(
              error: const ApiException(
                kModuleNotInPlanMessage,
                statusCode: 403,
                code: 'MODULE_NOT_ENABLED',
              ),
              onRetry: () {},
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('This module is not in your plan'), findsOneWidget);
    });
  });

  group('Weekly Logout Fix — Resilient Refresh & Dual-Store Persistence', () {
    test('Transient 503 during /auth/refresh NEVER wipes stored session or logs user out', () async {
      final store = _MemorySessionStore()
        ..accessToken = _makeJwt(expSeconds: 1000) // expired access JWT
        ..refreshToken = 'valid-refresh-token-xyz'
        ..user = const {
          'id': 'u-1',
          'employeeId': 'VRM-027',
          'name': 'Ahilesh',
          'email': 'emp@vrm.local',
          'role': 'Employee',
          'companyId': 'company-a',
          'isGrandfathered': true,
        };

      final client = ApiClient(
        sessionStore: store,
        httpClient: MockClient((req) async {
          if (req.url.path.endsWith('/auth/refresh')) {
            return http.Response(
              jsonEncode({'success': false, 'error': {'message': 'Temporarily unavailable'}}),
              503,
            );
          }
          return http.Response(
            jsonEncode({'success': false, 'error': {'code': 'HRMS_TOKEN_EXPIRED'}}),
            401,
          );
        }),
      );

      final repo = AuthRepository(client, store);
      final silent = await repo.verifySessionSilently();
      expect(silent.sessionRevoked, isFalse);
      expect(await store.readRefreshToken(), 'valid-refresh-token-xyz');
      expect(await store.readUser(), isNotNull);

      final restored = await repo.restore();
      expect(restored?.employeeId, 'VRM-027');
      expect(await store.readRefreshToken(), 'valid-refresh-token-xyz');
    });

    test('Proactively refreshes near-expiry JWT and persists refreshed user + enabledModules', () async {
      final store = _MemorySessionStore()
        ..accessToken = _makeJwt(
          expSeconds:
              DateTime.now().toUtc().millisecondsSinceEpoch ~/ 1000 + 60, // < 5 min
        )
        ..refreshToken = 'rt-old'
        ..user = const {
          'id': 'u-1',
          'employeeId': 'B-002',
          'name': 'Staff',
          'email': 'staff@b.test',
          'role': 'Employee',
          'companyId': 'company-b',
          'isGrandfathered': false,
          'enabledModules': ['dashboard'],
        };

      var refreshCalls = 0;
      String? authHeaderOnMe;
      final freshJwt = _makeJwt(
        expSeconds:
            DateTime.now().toUtc().millisecondsSinceEpoch ~/ 1000 + 43200,
      );

      final client = ApiClient(
        sessionStore: store,
        httpClient: MockClient((req) async {
          if (req.url.path.endsWith('/auth/refresh')) {
            refreshCalls++;
            return http.Response(
              jsonEncode({
                'success': true,
                'data': {
                  'accessToken': freshJwt,
                  'refreshToken': 'rt-new',
                  'user': {
                    'id': 'u-1',
                    'employeeId': 'B-002',
                    'name': 'Staff',
                    'email': 'staff@b.test',
                    'role': 'Employee',
                    'companyId': 'company-b',
                    'isGrandfathered': false,
                    'enabledModules': _basicPlanModules,
                  },
                },
              }),
              200,
              headers: {'content-type': 'application/json'},
            );
          }
          authHeaderOnMe = req.headers['authorization'];
          return http.Response(jsonEncode({'success': true, 'data': {}}), 200);
        }),
      );

      await client.get('/employees');
      expect(refreshCalls, 1);
      expect(authHeaderOnMe, 'Bearer $freshJwt');
      expect(await store.readRefreshToken(), 'rt-new');
      final cachedEnt = await store.readCompanyEntitlements('company-b');
      expect(cachedEnt?.enabledModules, contains('payroll'));
    });

    test('Dual-store SecureSessionStore survives Android Keystore wipe (resetOnError)', () async {
      const channel = MethodChannel('com.businz.hrms/session_storage_dual_test');
      final prefs = <String, String>{};
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(channel, (call) async {
        final args = Map<String, dynamic>.from((call.arguments as Map?) ?? {});
        final k = args['key']?.toString() ?? '';
        switch (call.method) {
          case 'read':
            return prefs[k];
          case 'write':
            prefs[k] = args['value']?.toString() ?? '';
            return null;
          case 'delete':
            prefs.remove(k);
            return null;
          default:
            return null;
        }
      });
      addTearDown(() {
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
            .setMockMethodCallHandler(channel, null);
      });

      final writerStore = SecureSessionStore(
        _NullReturningSecureStorage(),
        fallbackChannel: channel,
      );
      await writerStore.save(
        accessToken: 'acc-1',
        refreshToken: 'ref-survives-keystore-reset',
        user: const {'id': 'u-1', 'companyId': 'company-a', 'role': 'Employee'},
      );

      // Simulate cold app restart with a brand new SecureSessionStore instance whose
      // FlutterSecureStorage returns null (as after Android EncryptedSharedPreferences resetOnError).
      final freshRestartStore = SecureSessionStore(
        _NullReturningSecureStorage(),
        fallbackChannel: channel,
      );
      expect(await freshRestartStore.readRefreshToken(), 'ref-survives-keystore-reset');

      await freshRestartStore.clear();
      expect(prefs, isEmpty);
    });
  });

  group('Periodic foreground refresh & automatic return to Home (no lock screen)', () {
    testWidgets(
        'HomeShell periodic refresh removes disabled tab and returns user from Tasks to Home immediately',
        (tester) async {
      final store = _MemorySessionStore();
      var enabledMods = <String>[
        'dashboard',
        'employees',
        'notifications',
        'settings',
        'face_attendance',
        'attendance_log',
        'leave',
        'tasks',
      ];
      var entitlementPollCount = 0;

      final client = ApiClient(
        sessionStore: store,
        httpClient: MockClient((req) async {
          if (req.url.path.endsWith('/saas/workspace/entitlements')) {
            entitlementPollCount++;
            return http.Response(
              jsonEncode({
                'success': true,
                'data': {
                  'companyId': 'company-b',
                  'isGrandfathered': false,
                  'subscriptionStatus': 'ACTIVE',
                  'enabledModules': enabledMods,
                },
              }),
              200,
              headers: {'content-type': 'application/json'},
            );
          }
          return http.Response(
            jsonEncode({'success': true, 'data': const []}),
            200,
            headers: {'content-type': 'application/json'},
          );
        }),
      );

      final initialUser = AppUser(
        id: 'emp-periodic-1',
        employeeId: 'B-004',
        name: 'Periodic Test Employee',
        email: 'emp@b.test',
        role: 'Employee',
        companyId: 'company-b',
        isGrandfathered: false,
        enabledModules: enabledMods,
        entitlementsLoaded: true,
      );
      await store.save(
        accessToken: _makeJwt(
          expSeconds:
              DateTime.now().add(const Duration(hours: 2)).millisecondsSinceEpoch ~/
                  1000,
        ),
        refreshToken: 'rt-periodic',
        user: initialUser.toJson(),
      );

      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            secureStoreProvider.overrideWithValue(store),
            apiClientProvider.overrideWithValue(client),
            authRepositoryProvider.overrideWithValue(AuthRepository(client, store)),
            hrmsRepositoryProvider.overrideWithValue(HrmsRepository(client)),
            permissionProvider.overrideWith(
              (ref) async => PermissionMatrix.fallback('Employee'),
            ),
            unreadNotificationCountProvider.overrideWith((ref) async => 0),
          ],
          child: MaterialApp(
            theme: AppTheme.light(),
            home: const HomeShell(
              entitlementRefreshInterval: Duration(milliseconds: 220),
            ),
          ),
        ),
      );

      await tester.pump(const Duration(milliseconds: 320));
      // Employee sees Tasks tab initially and taps it to open Tasks page
      expect(find.text('Tasks'), findsWidgets);
      await tester.tap(find.text('Tasks').last);
      await tester.pump(const Duration(milliseconds: 120));
      // AppBar shows Tasks title while user is on the Tasks tab
      expect(find.byKey(const ValueKey('shell_tab_back_button')), findsOneWidget);

      // Super Admin now disables Tasks on the plan!
      enabledMods = <String>[
        'dashboard',
        'employees',
        'notifications',
        'settings',
        'face_attendance',
        'attendance_log',
        'leave',
      ];

      // Wait for periodic foreground timer to poll /saas/workspace/entitlements
      await tester.pump(const Duration(milliseconds: 300));
      await tester.pump(const Duration(milliseconds: 150));

      expect(entitlementPollCount, greaterThanOrEqualTo(2));
      // User is automatically returned to Home (shell_tab_back_button gone) and NO lock screen appears!
      expect(find.byKey(const ValueKey('shell_tab_back_button')), findsNothing);
      expect(find.text('Module not available'), findsNothing);
      expect(find.text('This module is not in your plan'), findsNothing);
      // Tasks disappeared from the bottom navigation bar
      expect(find.widgetWithText(InkWell, 'Tasks'), findsNothing);
    });

    testWidgets(
        'Opening /module/whatsapp_crm redirects smoothly to Home (no lock screen) when disabled',
        (tester) async {
      final store = _MemorySessionStore();
      const basicUser = AppUser(
        id: 'ceo-redirect-1',
        employeeId: 'B-001',
        name: 'Basic CEO',
        email: 'ceo@b.test',
        role: 'CEO',
        companyId: 'company-b',
        isGrandfathered: false,
        enabledModules: _basicPlanModules,
        entitlementsLoaded: true,
      );
      await store.save(
        accessToken: _makeJwt(
          expSeconds:
              DateTime.now().add(const Duration(hours: 2)).millisecondsSinceEpoch ~/
                  1000,
        ),
        refreshToken: 'rt-redirect',
        user: basicUser.toJson(),
      );
      final client = ApiClient(
        sessionStore: store,
        httpClient: MockClient((req) async {
          if (req.url.path.endsWith('/saas/workspace/entitlements')) {
            return http.Response(
              jsonEncode({
                'success': true,
                'data': {
                  'companyId': 'company-b',
                  'isGrandfathered': false,
                  'subscriptionStatus': 'ACTIVE',
                  'enabledModules': _basicPlanModules,
                },
              }),
              200,
              headers: {'content-type': 'application/json'},
            );
          }
          return http.Response(
            jsonEncode({'success': true, 'data': const []}),
            200,
            headers: {'content-type': 'application/json'},
          );
        }),
      );

      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            secureStoreProvider.overrideWithValue(store),
            apiClientProvider.overrideWithValue(client),
            authRepositoryProvider.overrideWithValue(AuthRepository(client, store)),
            hrmsRepositoryProvider.overrideWithValue(HrmsRepository(client)),
            permissionProvider.overrideWith(
              (ref) async => PermissionMatrix.fallback('CEO'),
            ),
            unreadNotificationCountProvider.overrideWith((ref) async => 0),
          ],
          child: const BusinzHrmsApp(),
        ),
      );

      await tester.pump(const Duration(milliseconds: 300));
      // Navigate directly to a disabled module route /module/whatsapp_crm
      final router =
          (tester.widget<MaterialApp>(find.byType(MaterialApp)).routerConfig!)
              as dynamic;
      router.go('/module/whatsapp_crm');
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 250));

      // Must redirect cleanly back to Home ('/') — NEVER show a lock screen!
      expect(find.text('Module not available'), findsNothing);
      expect(find.text('This module is not in your plan'), findsNothing);
      expect(find.byType(HomeShell), findsOneWidget);
      // Let HomeShell's 250ms post-frame boot timer settle cleanly before teardown
      await tester.pump(const Duration(milliseconds: 300));
    });

    test('Persistent Mobile Login: sends X-Client-Platform header and recovers automatically from a transient 503 blip during /auth/refresh', () async {
      final store = _MemorySessionStore()
        ..accessToken = _makeJwt(expSeconds: 1000) // expired access JWT
        ..refreshToken = 'persistent-mobile-rt-1234567890'
        ..user = const {
          'id': 'u-mob-1',
          'employeeId': 'VRM-027',
          'name': 'Ahilesh',
          'email': 'emp@vrm.local',
          'role': 'Employee',
          'companyId': 'company-a',
          'isGrandfathered': true,
        };

      var refreshAttempts = 0;
      String? capturedPlatformHeader;
      final freshJwt = _makeJwt(
        expSeconds:
            DateTime.now().toUtc().millisecondsSinceEpoch ~/ 1000 + 7 * 86400,
      );

      final client = ApiClient(
        sessionStore: store,
        httpClient: MockClient((req) async {
          capturedPlatformHeader = req.headers['X-Client-Platform'];
          if (req.url.path.endsWith('/auth/refresh')) {
            refreshAttempts++;
            if (refreshAttempts == 1) {
              // First attempt hits transient server restart 503
              return http.Response(
                jsonEncode({'success': false, 'error': {'message': 'Restarting'}}),
                503,
              );
            }
            // Retry succeeds and keeps same persistent refresh token
            return http.Response(
              jsonEncode({
                'success': true,
                'data': {
                  'accessToken': freshJwt,
                  'refreshToken': 'persistent-mobile-rt-1234567890',
                  'user': store.user,
                },
              }),
              200,
              headers: {'content-type': 'application/json'},
            );
          }
          if (req.url.path.endsWith('/auth/me')) {
            return http.Response(
              jsonEncode({'success': true, 'data': store.user}),
              200,
              headers: {'content-type': 'application/json'},
            );
          }
          return http.Response(jsonEncode({'success': true, 'data': {}}), 200);
        }),
      );

      final repo = AuthRepository(client, store);
      final silent = await repo.verifySessionSilently();
      expect(silent.sessionRevoked, isFalse);
      expect(silent.user?.employeeId, 'VRM-027');
      expect(refreshAttempts, 2);
      expect(capturedPlatformHeader, 'mobile');
      expect(await store.readAccessToken(), freshJwt);
      expect(await store.readRefreshToken(), 'persistent-mobile-rt-1234567890');
    });
  });
}
