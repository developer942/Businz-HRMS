import 'dart:async';
import 'dart:convert';

import 'package:businz_hrms_mobile/app/providers.dart';
import 'package:businz_hrms_mobile/core/models/app_user.dart';
import 'package:businz_hrms_mobile/core/models/permission_matrix.dart';
import 'package:businz_hrms_mobile/core/network/api_client.dart';
import 'package:businz_hrms_mobile/core/storage/secure_session_store.dart';
import 'package:businz_hrms_mobile/core/theme/app_theme.dart';
import 'package:businz_hrms_mobile/features/auth/application/auth_controller.dart';
import 'package:businz_hrms_mobile/features/auth/data/auth_repository.dart';
import 'package:businz_hrms_mobile/features/dashboard/application/quick_actions_controller.dart';
import 'package:businz_hrms_mobile/features/dashboard/presentation/dashboard_screen.dart';
import 'package:businz_hrms_mobile/features/modules/presentation/module_catalog.dart';
import 'package:businz_hrms_mobile/features/profile/presentation/profile_settings_screen.dart';
import 'package:businz_hrms_mobile/features/shared/data/hrms_repository.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

const _ceoUser = AppUser(
  id: 'u-ceo-perf',
  employeeId: 'VRM-CEO',
  name: 'Narasimman',
  email: 'ceo@vrm.com',
  role: 'CEO',
  department: 'Executive',
  designation: 'CEO',
  companyId: 'company-a',
);

class _CountingSecureStorage extends FlutterSecureStorage {
  _CountingSecureStorage();

  final Map<String, String> backing = <String, String>{};
  int readCalls = 0;

  @override
  Future<String?> read({
    required String key,
    IOSOptions? iOptions,
    AndroidOptions? aOptions,
    LinuxOptions? lOptions,
    WebOptions? webOptions,
    MacOsOptions? mOptions,
    WindowsOptions? wOptions,
  }) async {
    readCalls++;
    return backing[key];
  }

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
  }) async {
    if (value == null) {
      backing.remove(key);
    } else {
      backing[key] = value;
    }
  }

  @override
  Future<void> delete({
    required String key,
    IOSOptions? iOptions,
    AndroidOptions? aOptions,
    LinuxOptions? lOptions,
    WebOptions? webOptions,
    MacOsOptions? mOptions,
    WindowsOptions? wOptions,
  }) async {
    backing.remove(key);
  }
}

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

class _ProgressiveHomeStubRepo implements HrmsRepository {
  _ProgressiveHomeStubRepo(this.trendCompleter);

  final Completer<List<Map<String, dynamic>>> trendCompleter;
  int payrollCalls = 0;

  @override
  dynamic noSuchMethod(Invocation invocation) =>
      Future.value(<Map<String, dynamic>>[]);

  @override
  void invalidateCache() {}

  @override
  Future<Map<String, dynamic>> permissions() async => {
        'role': 'CEO',
        'canApproveLeaves': true,
        'canApproveExpenses': true,
        'canApproveAdvances': true,
        'canManageEmployees': true,
        'canManagePayroll': true,
      };

  @override
  Future<Map<String, dynamic>> attendanceSummary() async => {
        'totalEmployees': 48,
        'presentCount': 42,
        'lateCount': 2,
        'absentCount': 4,
        'onLeaveCount': 0,
      };

  @override
  Future<List<Map<String, dynamic>>> leaves({
    String? employeeId,
    String? status,
  }) async =>
      const [
        {'id': 'l1', 'status': 'Pending', 'employeeId': 'VRM-001'},
      ];

  @override
  Future<List<Map<String, dynamic>>> tasks() async => const [
        {'id': 't1', 'status': 'In Progress', 'title': 'Review Q4 Budget'},
      ];

  @override
  Future<List<Map<String, dynamic>>> fieldAllowanceRequests() async => const [];

  @override
  Future<List<Map<String, dynamic>>> pettyCashRequests() async => const [];

  @override
  Future<List<Map<String, dynamic>>> loanRecords() async => const [];

  @override
  Future<List<Map<String, dynamic>>> payrollRecords({
    int? month,
    int? year,
    String? employeeId,
  }) async {
    payrollCalls++;
    return const [];
  }

  @override
  Future<List<Map<String, dynamic>>> shiftRequests() async => const [];

  @override
  Future<List<Map<String, dynamic>>> gatewayList(
    String table, {
    String query = '',
  }) =>
      table == 'attendance_records'
          ? trendCompleter.future
          : Future.value(const []);
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  group('Mobile CEO Integrations Removal & Fast Home Verification', () {
    test('CEO Integrations is removed from mobile RBAC, catalog, and quick actions',
        () {
      final ceoMatrix = PermissionMatrix.fallback('CEO');

      expect(ceoMatrix.canAccessModule('ceo_integrations', _ceoUser), isFalse);
      expect(ceoMatrix.canAccessModule('integrations', _ceoUser), isFalse);

      final catalogKeys =
          modulesForUser(_ceoUser, ceoMatrix).map((m) => m.key).toSet();
      expect(catalogKeys, isNot(contains('ceo_integrations')));
      expect(catalogKeys, contains('ceo_ot_management'));
      expect(catalogKeys, contains('ceo_leave_settings'));
      expect(catalogKeys, contains('ceo_payroll_settings'));
      expect(catalogKeys, contains('ceo_attendance_time'));

      final quickActionKeys = availableQuickActionModules(_ceoUser, ceoMatrix)
          .map((m) => m.key)
          .toSet();
      expect(quickActionKeys, isNot(contains('ceo_integrations')));
    });

    testWidgets('Profile Settings CEO section hides Integrations on mobile',
        (tester) async {
      final trendCompleter = Completer<List<Map<String, dynamic>>>();
      final repo = _ProgressiveHomeStubRepo(trendCompleter);
      final store = SecureSessionStore(_CountingSecureStorage());

      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            secureStoreProvider.overrideWithValue(store),
            authRepositoryProvider.overrideWithValue(_StubAuthRepo(_ceoUser)),
            hrmsRepositoryProvider.overrideWithValue(repo),
          ],
          child: MaterialApp(
            theme: AppTheme.light(),
            home: const Scaffold(body: ProfileSettingsScreen()),
          ),
        ),
      );
      await tester.pumpAndSettle();

      await tester.scrollUntilVisible(
        find.text('OT Management'),
        200,
        scrollable: find.byType(Scrollable).first,
      );
      expect(find.text('OT Management'), findsOneWidget);
      expect(find.text('Leave Management Settings'), findsOneWidget);
      expect(find.text('Payroll Settings'), findsOneWidget);
      expect(find.text('Attendance & Time'), findsOneWidget);
      expect(find.text('Integrations'), findsNothing);
    });

    test('SecureSessionStore reads token from memory mirror after first load',
        () async {
      final storage = _CountingSecureStorage();
      storage.backing['businz_access_token'] = 'jwt-fast-token';
      final store = SecureSessionStore(storage);

      expect(await store.readAccessToken(), 'jwt-fast-token');
      expect(await store.readAccessToken(), 'jwt-fast-token');
      expect(await store.readAccessToken(), 'jwt-fast-token');
      expect(storage.readCalls, 1);

      await store.clear();
      expect(await store.readAccessToken(), isNull);
    });

    testWidgets(
        'CEO Dashboard paints Phase 1 immediately without waiting on slow 7-day trend',
        (tester) async {
      final trendCompleter = Completer<List<Map<String, dynamic>>>();
      final repo = _ProgressiveHomeStubRepo(trendCompleter);
      final store = SecureSessionStore(_CountingSecureStorage());
      DashboardScreen.clearAllCachedSnapshots(store);

      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            secureStoreProvider.overrideWithValue(store),
            authRepositoryProvider.overrideWithValue(_StubAuthRepo(_ceoUser)),
            hrmsRepositoryProvider.overrideWithValue(repo),
          ],
          child: MaterialApp(
            theme: AppTheme.light(),
            home: Scaffold(
              body: DashboardScreen(onNavigateTab: (_) {}),
            ),
          ),
        ),
      );

      // Pump microtasks & frames while Phase 2 (trendCompleter) is STILL pending!
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 50));
      await tester.pump(const Duration(milliseconds: 50));

      // CEO Home is already painted with real Phase 1 data while Phase 2 is pending!
      expect(find.textContaining('Narasimman'), findsWidgets);
      expect(find.textContaining('42', findRichText: true), findsWidgets);
      expect(repo.payrollCalls, 0); // Heavy payroll skipped on CEO Home

      // Complete Phase 2 cleanly so no pending timer/future remains.
      trendCompleter.complete(const []);
      await tester.pumpAndSettle();
      DashboardScreen.clearAllCachedSnapshots(store);
    });

    testWidgets(
        'CEO Dashboard renders Workforce Present cleanly with real HrmsRepository',
        (tester) async {
      final storage = _CountingSecureStorage();
      storage.backing['businz_access_token'] = 'tok-real';
      final store = SecureSessionStore(storage);
      DashboardScreen.clearAllCachedSnapshots(store);
      final requestedPaths = <String>[];
      final mockClient = MockClient((req) async {
        requestedPaths.add('${req.method} ${req.url.path}');
        if (req.url.path.endsWith('/attendance/summary')) {
          return http.Response(
            jsonEncode({
              'data': {
                'presentCount': 24,
                'absentCount': 9,
                'lateCount': 5,
                'totalEmployees': 33,
              }
            }),
            200,
          );
        }
        return http.Response(jsonEncode({'data': []}), 200);
      });
      final repo = HrmsRepository(
        ApiClient(sessionStore: store, httpClient: mockClient),
      );
      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            authRepositoryProvider.overrideWithValue(_StubAuthRepo(_ceoUser)),
            hrmsRepositoryProvider.overrideWithValue(repo),
            permissionProvider.overrideWith(
              (_) async => PermissionMatrix.fallback('CEO'),
            ),
            unreadNotificationCountProvider.overrideWith((_) async => 0),
          ],
          child: MaterialApp(
            home: Scaffold(body: DashboardScreen(onNavigateTab: (_) {})),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('Workforce Present'), findsOneWidget);
      expect(find.text('Pending Approvals'), findsOneWidget);
      expect(find.textContaining('24', findRichText: true), findsWidgets);

      // Verify attendanceSummary short TTL cache prevents redundant duplicate fetches
      final beforeCount =
          requestedPaths.where((p) => p.endsWith('/attendance/summary')).length;
      await repo.attendanceSummary();
      final afterCount =
          requestedPaths.where((p) => p.endsWith('/attendance/summary')).length;
      expect(afterCount, beforeCount);

      DashboardScreen.clearAllCachedSnapshots(store);
    });
  });
}
