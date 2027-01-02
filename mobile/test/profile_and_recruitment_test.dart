import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

import 'package:businz_hrms_mobile/app/providers.dart';
import 'package:businz_hrms_mobile/core/models/app_user.dart';
import 'package:businz_hrms_mobile/core/models/permission_matrix.dart';
import 'package:businz_hrms_mobile/core/network/api_client.dart';
import 'package:businz_hrms_mobile/core/storage/secure_session_store.dart';
import 'package:businz_hrms_mobile/core/theme/app_theme.dart';
import 'package:businz_hrms_mobile/core/theme/theme_controller.dart';
import 'package:businz_hrms_mobile/features/auth/application/auth_controller.dart';
import 'package:businz_hrms_mobile/features/dashboard/application/quick_actions_controller.dart';
import 'package:businz_hrms_mobile/features/modules/presentation/module_catalog.dart';
import 'package:businz_hrms_mobile/features/profile/presentation/profile_settings_screen.dart';
import 'package:businz_hrms_mobile/features/recruitment/presentation/recruitment_screen.dart';
import 'package:businz_hrms_mobile/features/shared/data/hrms_repository.dart';

class _TestAuthController extends AuthController {
  _TestAuthController(this._user);
  final AppUser _user;

  @override
  Future<AppUser?> build() async => _user;
}

class _InMemorySessionStore implements SecureSessionStore {
  _InMemorySessionStore([Map<String, String>? seed])
      : _values = Map<String, String>.from(seed ?? const {});

  final Map<String, String> _values;

  @override
  Future<String?> readAccessToken() async => 'test-token';

  @override
  Future<String?> readRefreshToken() async => 'test-refresh';

  @override
  Future<String?> readProtectedValue(String key) async => _values[key];

  @override
  Future<void> writeProtectedValue(String key, String value) async {
    _values[key] = value;
  }

  @override
  Future<void> deleteProtectedValue(String key) async {
    _values.remove(key);
  }

  @override
  Future<Map<String, dynamic>?> readUser() async => null;

  @override
  Future<void> save({
    required String accessToken,
    String? refreshToken,
    required Map<String, dynamic> user,
  }) async {}

  @override
  Future<void> clear() async => _values.clear();
}

const _employeeUser = AppUser(
  id: 'emp-041',
  employeeId: 'VRM-041',
  name: 'Shinodh Kurup',
  email: 'kurupshinodh@gmail.com',
  role: 'Employee',
  department: 'DESIGN',
  designation: 'JUNIOR',
);

const _hrUser = AppUser(
  id: 'hr-002',
  employeeId: 'VRM-002',
  name: 'Priya HR',
  email: 'hr@businz.com',
  role: 'HR Manager',
  department: 'HR',
  designation: 'HR Manager',
);

const _ceoUser = AppUser(
  id: 'ceo-001',
  employeeId: 'VRM-001',
  name: 'Velmurugan M',
  email: 'ceo@businz.com',
  role: 'CEO',
  department: 'Management',
  designation: 'CEO',
);

const _accountsUser = AppUser(
  id: 'acc-014',
  employeeId: 'VRM-014',
  name: 'Ajith R',
  email: 'accounts@businz.com',
  role: 'Finance Manager',
  department: 'Accounts',
  designation: 'Accountant',
);

MockClient _buildRecruitmentMockClient({
  required List<Map<String, dynamic>> capturedPayloads,
}) {
  const deptId = '11111111-2222-3333-4444-555555555555';
  const jobId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

  final jobs = <Map<String, dynamic>>[
    {
      'id': jobId,
      'title': 'Senior Flutter Developer',
      'department_id': deptId,
      'location': 'Chennai',
      'type': 'Full-Time',
      'status': 'Active',
      'description': 'Build BUSINZ HRMS mobile apps.',
      'posted_date': '2026-12-01',
    },
  ];

  final sqlCandidates = <Map<String, dynamic>>[
    {
      'id': 'cand-own-1',
      'name': 'Arjun Referral',
      'email': 'arjun.ref@example.com',
      'phone': '9876543210',
      'job_id': jobId,
      'stage': 'Screening',
      'applied_date': '2026-12-04',
      'experience': '4 yrs',
      'skills': ['Flutter', 'Dart'],
    },
    {
      'id': 'cand-other-2',
      'name': 'Karthik Other',
      'email': 'karthik.other@example.com',
      'phone': '9123456789',
      'job_id': jobId,
      'stage': 'Interview',
      'applied_date': '2026-12-03',
      'experience': '5 yrs',
      'skills': ['React'],
    },
  ];

  final settingsCandidates = <Map<String, dynamic>>[
    {
      'id': 'cand-own-1',
      'name': 'Arjun Referral',
      'email': 'arjun.ref@example.com',
      'phone': '9876543210',
      'jobId': jobId,
      'jobTitle': 'Senior Flutter Developer',
      'stage': 'Screening',
      'appliedDate': '2026-12-04',
      'experience': '4 yrs',
      'skills': ['Flutter', 'Dart'],
      'referrerEmployeeId': 'VRM-041',
      'referrerName': 'Shinodh Kurup',
      'referralStatus': 'Pending',
      'notes': 'Strong mobile engineer',
    },
    {
      'id': 'cand-other-2',
      'name': 'Karthik Other',
      'email': 'karthik.other@example.com',
      'phone': '9123456789',
      'jobId': jobId,
      'jobTitle': 'Senior Flutter Developer',
      'stage': 'Interview',
      'appliedDate': '2026-12-03',
      'experience': '5 yrs',
      'skills': ['React'],
      'referrerEmployeeId': 'VRM-099',
      'referrerName': 'Someone Else',
      'referralStatus': 'Accepted',
      'notes': 'Referred by another staff member',
    },
  ];

  return MockClient((request) async {
    final path = request.url.path;
    if (path.endsWith('/data-gateway/proxy')) {
      final body = jsonDecode(request.body) as Map<String, dynamic>;
      capturedPayloads.add(body);
      final gwPath = body['path']?.toString() ?? '';
      final method = (body['method']?.toString() ?? 'GET').toUpperCase();
      final payload = body['body'];

      if (gwPath.startsWith('/job_openings')) {
        if (method == 'GET') {
          return http.Response(jsonEncode({'data': jobs}), 200);
        }
        if (method == 'POST' && payload is Map) {
          final inserted = Map<String, dynamic>.from(payload);
          inserted['id'] = 'bbbbbbbb-cccc-dddd-eeee-ffffffffffff';
          jobs.insert(0, inserted);
          return http.Response(jsonEncode({'data': [inserted]}), 200);
        }
        return http.Response(jsonEncode({'data': const []}), 200);
      }

      if (gwPath.startsWith('/candidates')) {
        if (method == 'GET') {
          return http.Response(jsonEncode({'data': sqlCandidates}), 200);
        }
        if (method == 'POST' && payload is Map) {
          final inserted = Map<String, dynamic>.from(payload);
          inserted['id'] = 'cand-new-3';
          sqlCandidates.insert(0, inserted);
          return http.Response(jsonEncode({'data': [inserted]}), 200);
        }
        return http.Response(jsonEncode({'data': const []}), 200);
      }

      if (gwPath.startsWith('/departments')) {
        return http.Response(
          jsonEncode({
            'data': [
              {'id': deptId, 'name': 'Engineering'},
              {'id': '22222222-3333-4444-5555-666666666666', 'name': 'Design'},
            ],
          }),
          200,
        );
      }

      if (gwPath.startsWith('/company_settings')) {
        if (method == 'GET') {
          return http.Response(
            jsonEncode({
              'data': [
                {
                  'id': 'set-1',
                  'setting_key': 'candidates_data',
                  'setting_val': settingsCandidates,
                },
              ],
            }),
            200,
          );
        }
        if ((method == 'PATCH' || method == 'POST') && payload is Map) {
          final val = payload['setting_val'];
          if (val is List) {
            settingsCandidates
              ..clear()
              ..addAll(
                val.whereType<Map>().map((e) => Map<String, dynamic>.from(e)),
              );
          }
          return http.Response(jsonEncode({'data': [payload]}), 200);
        }
      }
    }

    if (path.endsWith('/departments')) {
      return http.Response(
        jsonEncode({
          'data': [
            {'id': deptId, 'name': 'Engineering'},
            {'id': '22222222-3333-4444-5555-666666666666', 'name': 'Design'},
          ],
        }),
        200,
      );
    }

    return http.Response(jsonEncode({'data': const []}), 200);
  });
}

void main() {
  group('Profile & Settings UI Fixes', () {
    testWidgets(
      'removes Server Environment, removes System theme, and aligns Work Email on a single line',
      (tester) async {
        tester.view.physicalSize = const Size(360, 800);
        tester.view.devicePixelRatio = 1.0;
        addTearDown(tester.view.resetPhysicalSize);
        addTearDown(tester.view.resetDevicePixelRatio);

        final store = _InMemorySessionStore({'businz_theme_mode': 'system'});
        late WidgetRef capturedRef;

        await tester.pumpWidget(
          ProviderScope(
            overrides: [
              secureStoreProvider.overrideWithValue(store),
              authControllerProvider
                  .overrideWith(() => _TestAuthController(_employeeUser)),
              permissionProvider.overrideWith(
                (_) async => PermissionMatrix.fallback('Employee'),
              ),
            ],
            child: MaterialApp(
              theme: AppTheme.light(),
              darkTheme: AppTheme.dark(),
              home: Scaffold(
                body: Consumer(
                  builder: (context, ref, _) {
                    capturedRef = ref;
                    return const ProfileSettingsScreen();
                  },
                ),
              ),
            ),
          ),
        );

        await tester.pumpAndSettle();

        // 1. Server Environment and server URL are completely removed.
        expect(find.text('Server Environment'), findsNothing);
        expect(find.textContaining('hrms.businz.com'), findsNothing);

        // 2. Theme Preference has ONLY Light and Dark (no System) and no redundant subtitles.
        expect(find.text('System'), findsNothing);
        expect(find.text('Light'), findsOneWidget);
        expect(find.text('Dark'), findsOneWidget);
        expect(
          find.text('Switch cleanly between Light and Dark workspaces.'),
          findsNothing,
        );
        expect(
          find.text('Update your HRMS login credentials'),
          findsNothing,
        );
        expect(
          find.text('Clear session tokens on this device'),
          findsNothing,
        );
        expect(capturedRef.read(themeModeProvider), ThemeMode.light);

        // Switching to Dark persists cleanly and never uses ThemeMode.system.
        await tester.tap(find.text('Dark'));
        await tester.pumpAndSettle();
        expect(capturedRef.read(themeModeProvider), ThemeMode.dark);

        await capturedRef
            .read(themeModeProvider.notifier)
            .setMode(ThemeMode.system);
        expect(capturedRef.read(themeModeProvider), ThemeMode.light);

        // 3. Work Email renders on a single line inside a scale-down FittedBox.
        final emailFinder = find.text('kurupshinodh@gmail.com');
        expect(emailFinder, findsOneWidget);
        final emailText = tester.widget<Text>(emailFinder);
        expect(emailText.maxLines, 1);
        expect(emailText.softWrap, isFalse);
        expect(
          find.ancestor(of: emailFinder, matching: find.byType(FittedBox)),
          findsOneWidget,
        );
      },
    );
  });

  group('Recruitment & Referral Portal Permissions & Catalog', () {
    test('exposes Recruitment & Referral Portal for HR/CEO and Referral Portal for staff', () {
      expect(
        PermissionMatrix.fallback('CEO')
            .canAccessModule('recruitment', _ceoUser),
        isTrue,
      );
      expect(
        PermissionMatrix.fallback('HR').canAccessModule('recruitment', _hrUser),
        isTrue,
      );
      expect(
        PermissionMatrix.fallback('Finance Manager')
            .canAccessModule('recruitment', _accountsUser),
        isTrue,
      );
      expect(
        PermissionMatrix.fallback('Employee')
            .canAccessModule('recruitment', _employeeUser),
        isTrue,
      );

      expect(
        definitionFor('recruitment', user: _ceoUser).title,
        'Recruitment & Referral Portal',
      );
      expect(
        definitionFor('recruitment', user: _hrUser).title,
        'Recruitment & Referral Portal',
      );
      expect(
        definitionFor('recruitment', user: _employeeUser).title,
        'Referral Portal',
      );
      expect(
        definitionFor('recruitment', user: _accountsUser).title,
        'Referral Portal',
      );
      expect(
        quickActionTileFor('recruitment', _hrUser).label,
        'Recruitment',
      );
      expect(
        quickActionTileFor('recruitment', _employeeUser).label,
        'Referrals',
      );
    });
  });

  group('Recruitment & Referral Portal Screen', () {
    testWidgets(
      'HR/CEO sees Pipeline, Referrals, Jobs, Post Job and Executive Review actions',
      (tester) async {
        tester.view.physicalSize = const Size(412, 915);
        tester.view.devicePixelRatio = 1.0;
        addTearDown(tester.view.resetPhysicalSize);
        addTearDown(tester.view.resetDevicePixelRatio);

        final captured = <Map<String, dynamic>>[];
        final client = _buildRecruitmentMockClient(capturedPayloads: captured);
        final store = _InMemorySessionStore();
        final repo = HrmsRepository(
          ApiClient(sessionStore: store, httpClient: client),
        );

        await tester.pumpWidget(
          ProviderScope(
            overrides: [
              secureStoreProvider.overrideWithValue(store),
              hrmsRepositoryProvider.overrideWithValue(repo),
              authControllerProvider
                  .overrideWith(() => _TestAuthController(_hrUser)),
              permissionProvider.overrideWith(
                (_) async => PermissionMatrix.fallback('HR'),
              ),
            ],
            child: MaterialApp(
              theme: AppTheme.light(),
              home: const Scaffold(body: RecruitmentScreen()),
            ),
          ),
        );

        await tester.pumpAndSettle();

        expect(find.text('Pipeline (2)'), findsOneWidget);
        expect(find.text('Referrals · 1'), findsOneWidget);
        expect(find.text('Jobs (1)'), findsOneWidget);
        expect(find.text('Post Job'), findsOneWidget);
        expect(find.text('Refer'), findsOneWidget);

        // Both candidates appear in full HR pipeline.
        expect(find.text('Arjun Referral'), findsOneWidget);
        expect(find.text('Karthik Other'), findsOneWidget);

        // Switch to Referrals tab and inspect Accept/Reject review actions.
        await tester.tap(find.text('Referrals · 1'));
        await tester.pumpAndSettle();
        expect(find.text('Accept'), findsOneWidget);
        expect(find.text('Reject'), findsOneWidget);

        // Switch to Jobs tab and verify open role card & management controls.
        await tester.tap(find.text('Jobs (1)'));
        await tester.pumpAndSettle();
        expect(find.text('Senior Flutter Developer'), findsOneWidget);
        expect(find.text('Refer for this Role'), findsOneWidget);
        expect(find.byTooltip('Close Job'), findsOneWidget);
      },
    );

    testWidgets(
      'Employee sees My Referrals and Open Jobs scoped to own referrals and can submit a referral',
      (tester) async {
        tester.view.physicalSize = const Size(412, 915);
        tester.view.devicePixelRatio = 1.0;
        addTearDown(tester.view.resetPhysicalSize);
        addTearDown(tester.view.resetDevicePixelRatio);

        final captured = <Map<String, dynamic>>[];
        final client = _buildRecruitmentMockClient(capturedPayloads: captured);
        final store = _InMemorySessionStore();
        final repo = HrmsRepository(
          ApiClient(sessionStore: store, httpClient: client),
        );

        await tester.pumpWidget(
          ProviderScope(
            overrides: [
              secureStoreProvider.overrideWithValue(store),
              hrmsRepositoryProvider.overrideWithValue(repo),
              authControllerProvider
                  .overrideWith(() => _TestAuthController(_employeeUser)),
              permissionProvider.overrideWith(
                (_) async => PermissionMatrix.fallback('Employee'),
              ),
            ],
            child: MaterialApp(
              theme: AppTheme.light(),
              home: const Scaffold(body: RecruitmentScreen()),
            ),
          ),
        );

        await tester.pumpAndSettle();

        // Employee sees Referral Portal tabs only (no Pipeline, no Post Job).
        expect(find.text('My Referrals (1)'), findsOneWidget);
        expect(find.text('Open Jobs (1)'), findsOneWidget);
        expect(find.textContaining('Pipeline'), findsNothing);
        expect(find.text('Post Job'), findsNothing);

        // Own referral is visible; other employee's referral is strictly hidden.
        expect(find.text('Arjun Referral'), findsOneWidget);
        expect(find.text('Karthik Other'), findsNothing);

        // Open Refer Candidate sheet and submit a new referral.
        await tester.tap(find.text('Refer'));
        await tester.pumpAndSettle();
        expect(find.text('Refer Candidate'), findsOneWidget);

        await tester.enterText(
          find.widgetWithText(TextField, 'Candidate Full Name *'),
          'Divya Menon',
        );
        await tester.enterText(
          find.widgetWithText(TextField, 'Candidate Email *'),
          'divya.menon@example.com',
        );
        await tester.enterText(
          find.widgetWithText(TextField, '10-Digit Mobile Number'),
          '9840123456',
        );

        await tester.ensureVisible(find.text('Submit Referral'));
        await tester.tap(find.text('Submit Referral'));
        await tester.pumpAndSettle();

        // Verified both SQL candidates insert and company_settings.candidates_data sync!
        expect(
          captured.any(
            (p) =>
                (p['path']?.toString() ?? '').startsWith('/candidates') &&
                (p['method']?.toString() ?? '').toUpperCase() == 'POST',
          ),
          isTrue,
        );
        expect(
          captured.any(
            (p) =>
                (p['path']?.toString() ?? '')
                    .contains('company_settings?setting_key=eq.candidates_data') &&
                (p['method']?.toString() ?? '').toUpperCase() == 'PATCH',
          ),
          isTrue,
        );
      },
    );
  });
}
