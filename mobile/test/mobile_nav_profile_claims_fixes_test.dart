import 'dart:convert';

import 'package:businz_hrms_mobile/app/providers.dart';
import 'package:businz_hrms_mobile/core/models/app_user.dart';
import 'package:businz_hrms_mobile/core/network/api_client.dart';
import 'package:businz_hrms_mobile/core/storage/secure_session_store.dart';
import 'package:businz_hrms_mobile/core/theme/app_theme.dart';
import 'package:businz_hrms_mobile/features/auth/application/auth_controller.dart';
import 'package:businz_hrms_mobile/features/auth/data/auth_repository.dart';
import 'package:businz_hrms_mobile/features/employees/presentation/employees_screen.dart';
import 'package:businz_hrms_mobile/features/shared/data/hrms_repository.dart';
import 'package:businz_hrms_mobile/features/shell/presentation/home_shell.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

class _MemStore implements SecureSessionStore {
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

class _StubAuthRepo implements AuthRepository {
  _StubAuthRepo(this.user);
  final AppUser user;

  @override
  Future<AppUser?> restore() async => user;
  @override
  Future<AppUser> login(String identifier, String password) async => user;
  @override
  Future<Map<String, dynamic>> otpConfig() async => const {};
  @override
  Future<({int expiresInSeconds, int resendCooldownSeconds})> requestEmailOtp(
          String email) async =>
      (expiresInSeconds: 300, resendCooldownSeconds: 30);
  @override
  Future<AppUser> verifyEmailOtp(String email, String otp) async => user;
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

HrmsRepository _buildStubRepo({List<Map<String, dynamic>>? employees}) {
  final store = _MemStore();
  final empList = employees ?? const [];
  final mockHttp = MockClient((req) async {
    final p = req.url.path;
    if (p.endsWith('/employees') && req.method == 'GET') {
      return http.Response(
        jsonEncode({'success': true, 'data': empList}),
        200,
        headers: {'content-type': 'application/json'},
      );
    }
    if (p.contains('/employees/') && req.method == 'GET') {
      final id = p.split('/').last;
      final match = empList.firstWhere(
        (e) => e['id'] == id || e['employeeId'] == id,
        orElse: () => empList.isNotEmpty ? empList.first : <String, dynamic>{},
      );
      return http.Response(
        jsonEncode({'success': true, 'data': match}),
        200,
        headers: {'content-type': 'application/json'},
      );
    }
    if (p.endsWith('/auth/permissions')) {
      return http.Response(
        jsonEncode({'success': true, 'data': {'role': 'Employee'}}),
        200,
        headers: {'content-type': 'application/json'},
      );
    }
    return http.Response(
      jsonEncode({'success': true, 'data': const []}),
      200,
      headers: {'content-type': 'application/json'},
    );
  });
  return HrmsRepository(
    ApiClient(
      sessionStore: store,
      httpClient: mockHttp,
      baseUrl: 'https://hrms.businz.com/api/v1',
    ),
  );
}

void main() {
  group('Mobile UX Fixes — Nav Back Button, System Back & Employee Profile Email', () {
    testWidgets(
      'Bottom navigation tabs show a back button returning to Home, and system Back returns to Home instead of closing the app',
      (tester) async {
        tester.view.physicalSize = const Size(390, 844);
        tester.view.devicePixelRatio = 1.0;
        addTearDown(() {
          tester.view.resetPhysicalSize();
          tester.view.resetDevicePixelRatio();
        });

        const employee = AppUser(
          id: 'emp-1',
          employeeId: 'VRM-026',
          name: 'Ahilesh',
          email: 'ahilesh@vrm.com',
          role: 'Employee',
          companyId: 'company-a',
        );
        final repo = _buildStubRepo();
        final store = _MemStore();

        final router = GoRouter(routes: [
          GoRoute(path: '/', builder: (_, __) => const HomeShell()),
          GoRoute(
            path: '/module/:module',
            builder: (_, state) => Scaffold(
              appBar: AppBar(title: Text(state.pathParameters['module'] ?? '')),
              body: const SizedBox.shrink(),
            ),
          ),
        ]);

        await tester.pumpWidget(
          ProviderScope(
            overrides: [
              authRepositoryProvider.overrideWithValue(_StubAuthRepo(employee)),
              hrmsRepositoryProvider.overrideWithValue(repo),
              secureStoreProvider.overrideWithValue(store),
            ],
            child: MaterialApp.router(
              theme: AppTheme.light(),
              routerConfig: router,
            ),
          ),
        );
        for (var i = 0; i < 6; i++) {
          await tester.pump(const Duration(milliseconds: 50));
        }

        // Initially on Home tab (index 0): no tab back button; PopScope allows pop
        expect(find.byKey(const ValueKey('shell_tab_back_button')), findsNothing);
        final popScopeFinder =
            find.byKey(const ValueKey('home_shell_pop_scope'));
        expect(popScopeFinder, findsOneWidget);
        expect(tester.widget<PopScope<dynamic>>(popScopeFinder).canPop, isTrue);

        // Tap Leave in bottom navigation bar -> back button appears & PopScope blocks app close
        await tester.tap(find.text('Leave').last);
        for (var i = 0; i < 4; i++) {
          await tester.pump(const Duration(milliseconds: 50));
        }
        expect(find.text('Leave Request'), findsOneWidget);
        expect(find.byKey(const ValueKey('shell_tab_back_button')), findsOneWidget);
        expect(tester.widget<PopScope<dynamic>>(popScopeFinder).canPop, isFalse);

        // Tapping top-left Back button returns to Home
        await tester.tap(find.byKey(const ValueKey('shell_tab_back_button')));
        for (var i = 0; i < 4; i++) {
          await tester.pump(const Duration(milliseconds: 50));
        }
        expect(find.byKey(const ValueKey('shell_tab_back_button')), findsNothing);
        expect(tester.widget<PopScope<dynamic>>(popScopeFinder).canPop, isTrue);

        // Navigate to Tasks via bottom nav -> trigger Android system back -> returns to Home instead of exiting
        await tester.tap(find.text('Tasks').last);
        for (var i = 0; i < 4; i++) {
          await tester.pump(const Duration(milliseconds: 50));
        }
        expect(find.text('My Tasks'), findsOneWidget);
        expect(tester.widget<PopScope<dynamic>>(popScopeFinder).canPop, isFalse);

        final handled = await tester.binding.handlePopRoute();
        for (var i = 0; i < 4; i++) {
          await tester.pump(const Duration(milliseconds: 50));
        }
        expect(handled, isTrue);
        expect(find.byKey(const ValueKey('shell_tab_back_button')), findsNothing);
        expect(tester.widget<PopScope<dynamic>>(popScopeFinder).canPop, isTrue);
      },
    );

    testWidgets(
      'Employee Directory profile aligns Email on a single right-aligned line with zero mid-word wrapping or overflow',
      (tester) async {
        tester.view.physicalSize = const Size(360, 800);
        tester.view.devicePixelRatio = 1.0;
        addTearDown(() {
          tester.view.resetPhysicalSize();
          tester.view.resetDevicePixelRatio();
        });

        const hr = AppUser(
          id: 'hr-1',
          employeeId: 'VRM-003',
          name: 'HR Admin',
          email: 'hr@vrm.com',
          role: 'HR',
          companyId: 'company-a',
        );
        final repo = _buildStubRepo(employees: const [
          {
            'id': 'emp-vrm-002',
            'employeeId': 'VRM-002',
            'name': 'Manoj Raj Selvaraj',
            'status': 'Active',
            'department': 'SALES',
            'designation': 'BDE-Manager',
            'employmentType': 'Full-Time',
            'workLocation': 'CHENNAI',
            'joiningDate': '2022-09-26',
            'email': 's.manojj@gmail.com',
            'phone': '9566557489',
            'emergencyContact': 'Selavaraj',
          },
        ]);
        final store = _MemStore();

        await tester.pumpWidget(
          ProviderScope(
            overrides: [
              authRepositoryProvider.overrideWithValue(_StubAuthRepo(hr)),
              hrmsRepositoryProvider.overrideWithValue(repo),
              secureStoreProvider.overrideWithValue(store),
            ],
            child: MaterialApp(
              theme: AppTheme.light(),
              home: const Scaffold(body: EmployeesScreen()),
            ),
          ),
        );
        await tester.pumpAndSettle();

        await tester.tap(find.text('Manoj Raj Selvaraj'));
        await tester.pumpAndSettle();

        expect(find.text('Employee profile'), findsOneWidget);
        final emailFinder = find.text('s.manojj@gmail.com');
        expect(emailFinder, findsOneWidget);

        // Verify Email renders strictly single-line (softWrap: false, maxLines: 1) inside FittedBox
        final emailText = tester.widget<Text>(emailFinder);
        expect(emailText.maxLines, 1);
        expect(emailText.softWrap, isFalse);
        expect(emailText.textAlign, TextAlign.end);

        // Verify Email & Phone right edges are aligned cleanly on the card
        final emailRect = tester.getRect(emailFinder);
        final phoneRect = tester.getRect(find.text('9566557489'));
        expect((emailRect.right - phoneRect.right).abs(), lessThan(2.0));
        expect(emailRect.height, lessThan(28.0));
        expect(tester.takeException(), isNull);
      },
    );
  });
}
