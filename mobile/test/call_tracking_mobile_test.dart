import 'dart:convert';

import 'package:businz_hrms_mobile/app/app.dart';
import 'package:businz_hrms_mobile/app/providers.dart';
import 'package:businz_hrms_mobile/core/config/app_config.dart';
import 'package:businz_hrms_mobile/core/diagnostics/test_crash_reporter.dart';
import 'package:businz_hrms_mobile/core/models/app_user.dart';
import 'package:businz_hrms_mobile/core/models/permission_matrix.dart';
import 'package:businz_hrms_mobile/core/network/api_client.dart';
import 'package:businz_hrms_mobile/core/storage/secure_session_store.dart';
import 'package:businz_hrms_mobile/core/theme/app_theme.dart';
import 'package:businz_hrms_mobile/features/auth/application/auth_controller.dart';
import 'package:businz_hrms_mobile/features/auth/data/auth_repository.dart';
import 'package:businz_hrms_mobile/features/auth/presentation/login_screen.dart';
import 'package:businz_hrms_mobile/features/call_tracking/application/call_tracking_controller.dart';
import 'package:businz_hrms_mobile/features/call_tracking/data/call_tracking_models.dart';
import 'package:businz_hrms_mobile/features/call_tracking/data/call_tracking_platform_channel.dart';
import 'package:businz_hrms_mobile/features/call_tracking/presentation/call_tracking_screen.dart';
import 'package:businz_hrms_mobile/features/modules/presentation/module_catalog.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

class _InMemorySessionStore implements SecureSessionStore {
  String? accessToken = 'test-access-token';
  String? refreshToken = 'test-refresh-token';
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
    accessToken = null;
    refreshToken = null;
    user = null;
    values.clear();
  }
}

class _FakeAuthController extends AuthController {
  _FakeAuthController(this._initialUser);
  final AppUser? _initialUser;

  @override
  Future<AppUser?> build() async => _initialUser;
}

class _FakeCallTrackingBridge implements CallTrackingNativeBridge {
  final List<String> events = <String>[];
  bool hasPermissions = false;
  String requestPermissionOutcome = 'granted';
  List<SimOption> activeSims = const [
    SimOption(
      slot: 1,
      simSlotLabel: 'SIM 1',
      carrierName: 'Airtel',
      displayName: 'Airtel Office',
      subscriptionId: '11',
      iccId: '8991000011111111',
    ),
    SimOption(
      slot: 2,
      simSlotLabel: 'SIM 2',
      carrierName: 'Jio',
      displayName: 'Jio Personal',
      subscriptionId: '22',
      iccId: '8991000022222222',
    ),
  ];
  CallTrackingLocalStatus localStatus = const CallTrackingLocalStatus();
  int nextSyncUploaded = 2;

  @override
  Future<bool> checkPermissions() async {
    events.add('checkPermissions');
    return hasPermissions;
  }

  @override
  Future<String> requestPermissions() async {
    events.add('requestPermissions');
    if (requestPermissionOutcome == 'granted') {
      hasPermissions = true;
    }
    return requestPermissionOutcome;
  }

  @override
  Future<List<SimOption>> getActiveSims() async {
    events.add('getActiveSims');
    return activeSims;
  }

  @override
  Future<CallTrackingDeviceInfo> getDeviceInfo() async {
    events.add('getDeviceInfo');
    return const CallTrackingDeviceInfo(
      deviceIdentifier: 'android-test-dev-01',
      phoneModel: 'Vivo V30',
      androidVersion: 'Android 14',
      manufacturer: 'vivo',
    );
  }

  @override
  Future<bool> configureAndStartSync({
    required String companyId,
    required String employeeId,
    required String userEmail,
    required String apiBaseUrl,
    required String accessToken,
    required String refreshToken,
    required String deviceId,
    required String selectedOfficeSim,
    required int selectedSimSlot,
    required String selectedSimSubId,
    required String selectedSimIccId,
    required String selectedSimLabel,
    required int consentAcceptedAtMs,
  }) async {
    events.add('configureAndStartSync:slot=$selectedSimSlot');
    localStatus = CallTrackingLocalStatus(
      trackingActive: true,
      companyId: companyId,
      employeeId: employeeId,
      deviceId: deviceId,
      deviceIdentifier: 'android-test-dev-01',
      selectedOfficeSim: selectedOfficeSim,
      selectedSimSlot: selectedSimSlot,
      selectedSimLabel: selectedSimLabel,
      consentAcceptedAtMs: consentAcceptedAtMs,
      lastSyncAtMs: DateTime.now().toUtc().millisecondsSinceEpoch,
      pendingCount: 0,
      hasPermissions: true,
    );
    return true;
  }

  @override
  Future<void> updateAuthTokens({
    required String companyId,
    required String employeeId,
    required String accessToken,
    String? refreshToken,
  }) async {
    events.add('updateAuthTokens');
  }

  @override
  Future<CallSyncResult> syncNow() async {
    events.add('syncNow');
    final nowMs = DateTime.now().toUtc().millisecondsSinceEpoch;
    localStatus = CallTrackingLocalStatus(
      trackingActive: localStatus.trackingActive,
      companyId: localStatus.companyId,
      employeeId: localStatus.employeeId,
      deviceId: localStatus.deviceId,
      deviceIdentifier: localStatus.deviceIdentifier,
      selectedOfficeSim: localStatus.selectedOfficeSim,
      selectedSimSlot: localStatus.selectedSimSlot,
      selectedSimLabel: localStatus.selectedSimLabel,
      consentAcceptedAtMs: localStatus.consentAcceptedAtMs,
      lastSyncAtMs: nowMs,
      pendingCount: 0,
      hasPermissions: localStatus.hasPermissions,
    );
    return CallSyncResult(
      success: true,
      uploadedCount: nextSyncUploaded,
      pendingCount: 0,
      skippedUnidentifiedSim: 0,
      skippedOtherSim: 1,
      lastSyncAtMs: nowMs,
    );
  }

  @override
  Future<void> stopAndClearAll() async {
    events.add('stopAndClearAll');
    localStatus = const CallTrackingLocalStatus(
      trackingActive: false,
      pendingCount: 0,
      hasPermissions: true,
    );
  }

  @override
  Future<CallTrackingLocalStatus> getLocalStatus() async => localStatus;

  @override
  Future<void> openBatterySettings() async {
    events.add('openBatterySettings');
  }

  @override
  Future<void> openAppSettings() async {
    events.add('openAppSettings');
  }
}

AppUser _makeUser({
  required List<String> enabledModules,
  bool isGrandfathered = false,
  String role = 'Employee',
  String companyId = 'company-a',
}) =>
    AppUser(
      id: 'emp-uuid-1',
      employeeId: 'VRM-010',
      name: 'Arun Sales',
      email: 'ct.sales1@vrm.local',
      role: role,
      companyId: companyId,
      isGrandfathered: isGrandfathered,
      enabledModules: enabledModules,
      entitlementsLoaded: true,
    );

void main() {
  group('Call Tracking opt-in module visibility & VRM legacy safety', () {
    test('hidden when call_tracking is OFF even for VRM grandfathered, while existing modules stay ON', () {
      final vrmLegacyWithoutCt = _makeUser(
        isGrandfathered: true,
        enabledModules: const ['dashboard', 'face_attendance', 'tasks', 'payroll', 'whatsapp_crm'],
      );
      final matrix = PermissionMatrix.fallback(vrmLegacyWithoutCt.role);
      final keys = modulesForUser(vrmLegacyWithoutCt, matrix).map((m) => m.key).toSet();

      expect(vrmLegacyWithoutCt.hasModule('call_tracking'), isFalse);
      expect(keys.contains('call_tracking'), isFalse);
      // All existing VRM modules remain untouched
      expect(vrmLegacyWithoutCt.hasModule('face_attendance'), isTrue);
      expect(vrmLegacyWithoutCt.hasModule('tasks'), isTrue);
      expect(vrmLegacyWithoutCt.hasModule('whatsapp_crm'), isTrue);
      expect(vrmLegacyWithoutCt.hasModule('tracking'), isTrue);
    });

    test('shown when call_tracking is explicitly ON in server enabledModules', () {
      final userWithCt = _makeUser(
        isGrandfathered: true,
        enabledModules: const ['dashboard', 'tasks', 'call_tracking'],
      );
      final matrix = PermissionMatrix.fallback(userWithCt.role);
      final keys = modulesForUser(userWithCt, matrix).map((m) => m.key).toSet();

      expect(userWithCt.hasModule('call_tracking'), isTrue);
      expect(keys.contains('call_tracking'), isTrue);
    });
  });

  group('Call Tracking iOS guard', () {
    testWidgets('shows Available on Android only on iOS and invokes zero native calls', (tester) async {
      final bridge = _FakeCallTrackingBridge();
      final store = _InMemorySessionStore();
      final user = _makeUser(enabledModules: const ['dashboard', 'call_tracking']);
      final api = ApiClient(
        sessionStore: store,
        httpClient: MockClient((_) async => http.Response('{}', 200)),
      );

      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            secureStoreProvider.overrideWithValue(store),
            apiClientProvider.overrideWithValue(api),
            callTrackingIsAndroidProvider.overrideWithValue(false),
            callTrackingNativeBridgeProvider.overrideWithValue(bridge),
            authControllerProvider.overrideWith(() => _FakeAuthController(user)),
          ],
          child: MaterialApp(
            theme: AppTheme.light(),
            home: const Scaffold(body: CallTrackingScreen()),
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('Available on Android only'), findsOneWidget);
      expect(bridge.events, isEmpty);
    });
  });

  group('Call Tracking consent -> permission -> SIM picker -> Battery Help -> Stop Tracking order', () {
    testWidgets('declining consent asks zero permissions and leaves app working', (tester) async {
      final bridge = _FakeCallTrackingBridge();
      final store = _InMemorySessionStore();
      final user = _makeUser(enabledModules: const ['dashboard', 'call_tracking']);
      final api = ApiClient(
        sessionStore: store,
        httpClient: MockClient((req) async {
          if (req.url.path.endsWith('/call-tracking/consent')) {
            return http.Response(
              jsonEncode({
                'success': true,
                'data': {
                  'hasActiveConsent': false,
                  'activeConsent': null,
                  'history': [],
                  'devices': [],
                },
              }),
              200,
            );
          }
          return http.Response('{}', 200);
        }),
      );

      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            secureStoreProvider.overrideWithValue(store),
            apiClientProvider.overrideWithValue(api),
            callTrackingIsAndroidProvider.overrideWithValue(true),
            callTrackingNativeBridgeProvider.overrideWithValue(bridge),
            authControllerProvider.overrideWith(() => _FakeAuthController(user)),
          ],
          child: MaterialApp(
            theme: AppTheme.light(),
            home: Builder(
              builder: (ctx) => Scaffold(
                body: Center(
                  child: ElevatedButton(
                    onPressed: () => Navigator.of(ctx).push(
                      MaterialPageRoute<void>(
                        builder: (_) => const Scaffold(body: CallTrackingScreen()),
                      ),
                    ),
                    child: const Text('Open Call Tracking'),
                  ),
                ),
              ),
            ),
          ),
        ),
      );

      await tester.tap(find.text('Open Call Tracking'));
      await tester.pumpAndSettle();

      expect(find.text('Call Tracking Consent'), findsOneWidget);
      expect(bridge.events.contains('requestPermissions'), isFalse);

      await tester.ensureVisible(find.byKey(const ValueKey('call_tracking_decline_consent_btn')));
      await tester.tap(find.byKey(const ValueKey('call_tracking_decline_consent_btn')));
      await tester.pumpAndSettle();

      // Returned cleanly to HRMS without ever prompting for call permissions
      expect(find.text('Open Call Tracking'), findsOneWidget);
      expect(bridge.events.contains('requestPermissions'), isFalse);
      expect(bridge.events.any((e) => e.startsWith('configureAndStartSync')), isFalse);
    });

    testWidgets('full flow: consent -> permission -> SIM 1 -> active dashboard -> battery help -> Stop uploads before withdraw & clear', (tester) async {
      final bridge = _FakeCallTrackingBridge();
      final store = _InMemorySessionStore();
      final user = _makeUser(enabledModules: const ['dashboard', 'call_tracking']);
      final timeline = <String>[];
      bool serverHasConsent = false;
      String? savedNoteText;

      final api = ApiClient(
        sessionStore: store,
        httpClient: MockClient((req) async {
          final path = req.url.path;
          if (req.method == 'GET' && path.endsWith('/call-tracking/consent')) {
            return http.Response(
              jsonEncode({
                'success': true,
                'data': {
                  'hasActiveConsent': serverHasConsent,
                  'activeConsent': serverHasConsent
                      ? {
                          'id': 'consent-1',
                          'consentVersion': '1.0',
                          'acceptedAt': '2026-12-25T10:00:00.000Z',
                        }
                      : null,
                  'history': [],
                  'devices': [],
                },
              }),
              200,
            );
          }
          if (req.method == 'POST' && path.endsWith('/call-tracking/consent/accept')) {
            timeline.add('POST:/call-tracking/consent/accept');
            serverHasConsent = true;
            return http.Response(
              jsonEncode({
                'success': true,
                'data': {
                  'id': 'consent-1',
                  'consentVersion': '1.0',
                  'acceptedAt': '2026-12-25T10:00:00.000Z',
                },
              }),
              201,
            );
          }
          if (req.method == 'POST' && path.endsWith('/call-tracking/devices/register')) {
            timeline.add('POST:/call-tracking/devices/register');
            final body = jsonDecode(req.body) as Map<String, dynamic>;
            return http.Response(
              jsonEncode({
                'success': true,
                'data': {
                  'id': 'device-uuid-1',
                  'deviceIdentifier': body['deviceIdentifier'],
                  'phoneModel': body['phoneModel'],
                  'selectedOfficeSim': body['selectedOfficeSim'],
                  'selectedSimSlot': body['selectedSimSlot'],
                  'selectedSimLabel': body['selectedSimLabel'],
                  'isActive': true,
                },
              }),
              200,
            );
          }
          if (req.method == 'GET' && path.endsWith('/call-tracking/summary')) {
            return http.Response(
              jsonEncode({
                'success': true,
                'data': {
                  'kpis': {
                    'totalCalls': 6,
                    'incomingCalls': 2,
                    'outgoingCalls': 3,
                    'missedCalls': 1,
                    'rejectedCalls': 0,
                    'connectedCalls': 5,
                    'totalTalkTimeSeconds': 540,
                    'avgDurationSeconds': 108,
                    'uniqueNumbersCalled': 4,
                  },
                },
              }),
              200,
            );
          }
          if (req.method == 'GET' && path.endsWith('/call-tracking/calls')) {
            return http.Response(
              jsonEncode({
                'success': true,
                'data': [
                  {
                    'id': 'call-1',
                    'phoneNumber': '+91 98400 12345',
                    'contactName': 'Karthik Buyer',
                    'callType': 'outgoing',
                    'startedAt': '2026-12-25T10:05:00.000Z',
                    'startedAtIst': '25-12-2026 03:35 PM IST',
                    'durationSeconds': 135,
                    'simSlot': 'SIM 1',
                    'leadName': 'Karthik Steel',
                    'latestNote': savedNoteText,
                  },
                ],
              }),
              200,
            );
          }
          if (req.method == 'POST' && path.endsWith('/call-tracking/calls/call-1/notes')) {
            final body = jsonDecode(req.body) as Map<String, dynamic>;
            savedNoteText = body['note']?.toString();
            return http.Response(jsonEncode({'success': true, 'data': {}}), 201);
          }
          if (req.method == 'POST' && path.endsWith('/call-tracking/consent/withdraw')) {
            timeline.add('POST:/call-tracking/consent/withdraw');
            bridge.events.add('SERVER:withdrawConsent');
            serverHasConsent = false;
            return http.Response(
              jsonEncode({'success': true, 'data': {'withdrawn': true}}),
              200,
            );
          }
          return http.Response('{}', 200);
        }),
      );

      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            secureStoreProvider.overrideWithValue(store),
            apiClientProvider.overrideWithValue(api),
            callTrackingIsAndroidProvider.overrideWithValue(true),
            callTrackingNativeBridgeProvider.overrideWithValue(bridge),
            authControllerProvider.overrideWith(() => _FakeAuthController(user)),
          ],
          child: MaterialApp(
            theme: AppTheme.light(),
            home: const Scaffold(body: CallTrackingScreen()),
          ),
        ),
      );
      await tester.pumpAndSettle();

      // 1. Consent screen shown FIRST before any permission prompt
      expect(find.text('Call Tracking Consent'), findsOneWidget);
      expect(bridge.events.contains('requestPermissions'), isFalse);

      // 2. Accept consent -> asks permission -> opens Office SIM picker
      await tester.ensureVisible(find.byKey(const ValueKey('call_tracking_accept_consent_btn')));
      await tester.tap(find.byKey(const ValueKey('call_tracking_accept_consent_btn')));
      await tester.pumpAndSettle();

      expect(timeline.contains('POST:/call-tracking/consent/accept'), isTrue);
      expect(bridge.events.contains('requestPermissions'), isTrue);
      expect(find.text('Select Your Office SIM'), findsOneWidget);
      expect(find.text('SIM 1 — Airtel Office'), findsOneWidget);
      expect(find.text('SIM 2 — Jio Personal'), findsOneWidget);

      // 3. Confirm SIM 1 -> Active Dashboard with Today's Summary & My Calls
      await tester.ensureVisible(find.byKey(const ValueKey('call_tracking_confirm_sim_btn')));
      await tester.tap(find.byKey(const ValueKey('call_tracking_confirm_sim_btn')));
      await tester.pumpAndSettle();

      expect(bridge.events.contains('configureAndStartSync:slot=1'), isTrue);
      expect(find.text('Call Tracking Active'), findsOneWidget);
      expect(find.text("TODAY'S SUMMARY (IST)"), findsOneWidget);

      // Scroll down to My Calls list and verify synced call row & note saving
      await tester.scrollUntilVisible(
        find.text('Karthik Buyer'),
        250,
        scrollable: find.byType(Scrollable).first,
      );
      await tester.pumpAndSettle();
      expect(find.text('Karthik Buyer'), findsOneWidget);

      await tester.tap(find.text('Karthik Buyer'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Interested'));
      await tester.enterText(find.byType(TextField).last, 'Requested quotation');
      await tester.tap(find.text('Save Call Note'));
      await tester.pumpAndSettle();
      expect(savedNoteText, 'Requested quotation');

      // Scroll back up to Tracking Status actions
      await tester.scrollUntilVisible(
        find.byKey(const ValueKey('call_tracking_battery_help_btn')),
        -300,
        scrollable: find.byType(Scrollable).first,
      );
      await tester.pumpAndSettle();

      // 4. Open Battery Help -> verify Vivo, Oppo, Redmi, Realme, Samsung
      await tester.ensureVisible(find.byKey(const ValueKey('call_tracking_battery_help_btn')));
      await tester.tap(find.byKey(const ValueKey('call_tracking_battery_help_btn')));
      await tester.pumpAndSettle();

      expect(find.text('Battery Settings Help'), findsOneWidget);
      await tester.tap(find.text('Battery Settings'));
      await tester.pumpAndSettle();
      expect(bridge.events.contains('openBatterySettings'), isTrue);
      for (final brand in const ['Vivo', 'Oppo', 'Redmi', 'Realme', 'Samsung']) {
        await tester.scrollUntilVisible(
          find.textContaining(brand),
          250,
          scrollable: find.byType(Scrollable).last,
        );
        expect(find.textContaining(brand), findsWidgets);
      }
      await tester.pageBack();
      await tester.pumpAndSettle();

      // 5. Tap Stop Tracking -> confirm -> verify EXACT order:
      //    syncNow (upload pre-stop calls) -> withdrawConsent -> stopAndClearAll
      bridge.events.clear();
      await tester.ensureVisible(find.byKey(const ValueKey('call_tracking_stop_btn')));
      await tester.tap(find.byKey(const ValueKey('call_tracking_stop_btn')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Stop Tracking').last);
      await tester.pumpAndSettle();

      final idxSync = bridge.events.indexOf('syncNow');
      final idxWithdraw = bridge.events.indexOf('SERVER:withdrawConsent');
      final idxClear = bridge.events.indexOf('stopAndClearAll');
      expect(idxSync, greaterThanOrEqualTo(0));
      expect(idxWithdraw, greaterThan(idxSync));
      expect(idxClear, greaterThan(idxWithdraw));
      expect(find.text('Call Tracking Consent'), findsOneWidget);
    });
  });

  group('Logout & Account Switch stops call sync immediately', () {
    test('AuthController.logout invokes stopAndClearAll on native Call Tracking bridge', () async {
      final bridge = _FakeCallTrackingBridge();
      final store = _InMemorySessionStore();
      final user = _makeUser(enabledModules: const ['dashboard', 'call_tracking']);
      await store.save(accessToken: 'tok', refreshToken: 'ref', user: user.toJson());
      final api = ApiClient(
        sessionStore: store,
        httpClient: MockClient((_) async => http.Response(jsonEncode({'success': true}), 200)),
      );

      final container = ProviderContainer(
        overrides: [
          secureStoreProvider.overrideWithValue(store),
          apiClientProvider.overrideWithValue(api),
          authRepositoryProvider.overrideWithValue(AuthRepository(api, store)),
          callTrackingIsAndroidProvider.overrideWithValue(true),
          callTrackingNativeBridgeProvider.overrideWithValue(bridge),
        ],
      );
      addTearDown(container.dispose);

      await container.read(authControllerProvider.notifier).logout();
      expect(bridge.events.contains('stopAndClearAll'), isTrue);
    });
  });

  group('Test-only Crash Reporter sanitizer & TEST banner startup safety', () {
    test('redacts passwords, JWTs, Bearer tokens, and phone numbers while preserving error details', () {
      const raw =
          'RuntimeException: Cannot create WorkDatabase_Impl at WorkDatabase.kt:42\n'
          'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJpZCI6IjEifQ.abc123signature\n'
          'password=MySecret@2026 refreshToken="tok_99887766"\n'
          'phoneNumber=+91 98400 44556 mobile=9876543210 tel:+919840011223';
      final clean = TestCrashReporterBridge.sanitizeCrashText(raw);

      expect(clean, contains('RuntimeException: Cannot create WorkDatabase_Impl'));
      expect(clean, contains('WorkDatabase.kt:42'));
      expect(clean, isNot(contains('MySecret@2026')));
      expect(clean, isNot(contains('eyJhbGciOiJIUzI1NiJ9')));
      expect(clean, isNot(contains('tok_99887766')));
      expect(clean, isNot(contains('98400 44556')));
      expect(clean, isNot(contains('9876543210')));
      expect(clean, isNot(contains('9840011223')));
    });

    testWidgets('BusinzHrmsApp boots cleanly to Login screen without crashing under TEST build', (tester) async {
      final store = _InMemorySessionStore()
        ..accessToken = null
        ..refreshToken = null
        ..user = null;
      final api = ApiClient(
        sessionStore: store,
        httpClient: MockClient((_) async => http.Response('{}', 200)),
      );

      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            secureStoreProvider.overrideWithValue(store),
            apiClientProvider.overrideWithValue(api),
            authRepositoryProvider.overrideWithValue(AuthRepository(api, store)),
            callTrackingIsAndroidProvider.overrideWithValue(true),
            callTrackingNativeBridgeProvider.overrideWithValue(_FakeCallTrackingBridge()),
          ],
          child: const BusinzHrmsApp(),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.byType(LoginScreen), findsOneWidget);
      if (AppConfig.isTestBuild) {
        expect(find.byKey(const ValueKey('app_test_build_banner')), findsOneWidget);
      }
    });
  });

  group('New phone privacy guard — never pull pre-enrollment call history', () {
    testWidgets(
      'shows Consent screen on a new phone and arms sync from new device createdAt instead of an older consent from another device',
      (tester) async {
        final bridge = _FakeCallTrackingBridge();
        final store = _InMemorySessionStore();
        final user = _makeUser(enabledModules: const ['dashboard', 'call_tracking']);
        await store.save(accessToken: 'tok-new', refreshToken: 'ref-new', user: user.toJson());

        final oldConsentDate = DateTime.now().toUtc().subtract(const Duration(days: 30));
        final newDeviceCreatedAt = DateTime.now().toUtc();

        final api = ApiClient(
          sessionStore: store,
          httpClient: MockClient((req) async {
            final path = req.url.path;
            if (path.endsWith('/call-tracking/consent')) {
              // Server already has a 30-day-old consent from a DIFFERENT phone
              return http.Response(
                jsonEncode({
                  'success': true,
                  'data': {
                    'hasActiveConsent': true,
                    'activeConsent': {
                      'id': 'old-consent-id',
                      'consentVersion': '1.0',
                      'acceptedAt': oldConsentDate.toIso8601String(),
                      'deviceId': 'other-phone-db-id',
                    },
                    'devices': [
                      {
                        'id': 'other-phone-db-id',
                        'deviceIdentifier': 'local-demo-other-phone',
                        'phoneModel': 'Old Demo Phone',
                        'selectedOfficeSim': 'SIM 1',
                        'selectedSimSlot': 1,
                        'selectedSimLabel': 'Airtel',
                        'isActive': true,
                        'createdAt': oldConsentDate.toIso8601String(),
                      },
                    ],
                  },
                }),
                200,
              );
            }
            if (path.endsWith('/call-tracking/consent/accept')) {
              return http.Response(
                jsonEncode({
                  'success': true,
                  'data': {
                    'id': 'old-consent-id',
                    'consentVersion': '1.0',
                    'acceptedAt': oldConsentDate.toIso8601String(),
                  },
                }),
                201,
              );
            }
            if (path.endsWith('/call-tracking/devices/register')) {
              return http.Response(
                jsonEncode({
                  'success': true,
                  'data': {
                    'id': 'brand-new-samsung-db-id',
                    'deviceIdentifier': 'android-test-device-1',
                    'phoneModel': 'Samsung Galaxy',
                    'selectedOfficeSim': 'SIM 1 · Airtel',
                    'selectedSimSlot': 1,
                    'selectedSimLabel': 'Airtel (Office)',
                    'isActive': true,
                    'createdAt': newDeviceCreatedAt.toIso8601String(),
                  },
                }),
                200,
              );
            }
            if (path.endsWith('/call-tracking/summary')) {
              return http.Response(
                jsonEncode({
                  'success': true,
                  'data': {
                    'kpis': {
                      'totalCalls': 0,
                      'incomingCalls': 0,
                      'outgoingCalls': 0,
                      'missedCalls': 0,
                      'connectedCalls': 0,
                      'totalTalkTimeSeconds': 0,
                    },
                  },
                }),
                200,
              );
            }
            if (path.endsWith('/call-tracking/calls')) {
              return http.Response(jsonEncode({'success': true, 'data': []}), 200);
            }
            return http.Response(jsonEncode({'success': true, 'data': {}}), 200);
          }),
        );

        await tester.pumpWidget(
          ProviderScope(
            overrides: [
              secureStoreProvider.overrideWithValue(store),
              apiClientProvider.overrideWithValue(api),
              callTrackingIsAndroidProvider.overrideWithValue(true),
              callTrackingNativeBridgeProvider.overrideWithValue(bridge),
              authControllerProvider.overrideWith(() => _FakeAuthController(user)),
            ],
            child: MaterialApp(
              theme: AppTheme.light(),
              home: const Scaffold(body: CallTrackingScreen()),
            ),
          ),
        );
        await tester.pumpAndSettle();

        // 1. Brand-new phone MUST show Consent screen first (must NOT skip past consent!)
        expect(find.text('Call Tracking Consent'), findsOneWidget);
        expect(bridge.events.contains('configureAndStartSync'), isFalse);

        // 2. Accept consent -> SIM picker -> Confirm SIM 1
        final acceptBtn = find.byKey(const ValueKey('call_tracking_accept_consent_btn'));
        await tester.ensureVisible(acceptBtn);
        await tester.tap(acceptBtn);
        await tester.pumpAndSettle();

        final simBtn = find.byKey(const ValueKey('call_tracking_confirm_sim_btn'));
        await tester.ensureVisible(simBtn);
        await tester.tap(simBtn);
        await tester.pumpAndSettle();

        // 3. Native engine MUST be armed with >= newDeviceCreatedAt (NEVER the 30-day-old consent!)
        expect(bridge.localStatus.trackingActive, isTrue);
        expect(
          bridge.localStatus.consentAcceptedAtMs,
          greaterThanOrEqualTo(newDeviceCreatedAt.millisecondsSinceEpoch),
        );
        expect(
          bridge.localStatus.consentAcceptedAtMs,
          greaterThan(oldConsentDate.millisecondsSinceEpoch),
        );
      },
    );

    testWidgets(
      'Employee B logging in on a phone used earlier by Employee A wipes A pending calls, shows Consent screen to B, and arms strictly from B enrolment time',
      (tester) async {
        final empAConsentMs = DateTime.now()
            .toUtc()
            .subtract(const Duration(days: 10))
            .millisecondsSinceEpoch;
        final bridge = _FakeCallTrackingBridge()
          ..localStatus = CallTrackingLocalStatus(
            trackingActive: true,
            companyId: 'company-a',
            employeeId: 'emp-uuid-A',
            deviceId: 'emp-a-device-db-id',
            deviceIdentifier: 'android-test-device-1',
            selectedOfficeSim: 'SIM 1 · Airtel',
            selectedSimSlot: 1,
            selectedSimLabel: 'Airtel',
            consentAcceptedAtMs: empAConsentMs,
            pendingCount: 4,
            hasPermissions: true,
          );
        final store = _InMemorySessionStore();
        final employeeB = AppUser(
          id: 'emp-uuid-B',
          employeeId: 'VRM-020',
          name: 'Deepa B',
          email: 'empb@vrm.local',
          role: 'Employee',
          companyId: 'company-a',
          enabledModules: const ['dashboard', 'call_tracking'],
          entitlementsLoaded: true,
        );
        await store.save(
          accessToken: 'tok-emp-b',
          refreshToken: 'ref-emp-b',
          user: employeeB.toJson(),
        );

        final empBConsentAt = DateTime.now().toUtc();
        final empBDeviceCreatedAt = empBConsentAt.add(const Duration(seconds: 2));

        final api = ApiClient(
          sessionStore: store,
          httpClient: MockClient((req) async {
            final path = req.url.path;
            if (path.endsWith('/call-tracking/consent')) {
              return http.Response(
                jsonEncode({
                  'success': true,
                  'data': {
                    'hasActiveConsent': false,
                    'activeConsent': null,
                    'devices': [],
                  },
                }),
                200,
              );
            }
            if (path.endsWith('/call-tracking/consent/accept')) {
              return http.Response(
                jsonEncode({
                  'success': true,
                  'data': {
                    'id': 'emp-b-consent-id',
                    'consentVersion': '1.0',
                    'acceptedAt': empBConsentAt.toIso8601String(),
                  },
                }),
                201,
              );
            }
            if (path.endsWith('/call-tracking/devices/register')) {
              return http.Response(
                jsonEncode({
                  'success': true,
                  'data': {
                    'id': 'emp-b-shared-phone-db-id',
                    'deviceIdentifier': 'android-test-device-1',
                    'phoneModel': 'Samsung Galaxy',
                    'selectedOfficeSim': 'SIM 1 · Airtel',
                    'selectedSimSlot': 1,
                    'selectedSimLabel': 'Airtel (Office)',
                    'isActive': true,
                    'createdAt': empBDeviceCreatedAt.toIso8601String(),
                  },
                }),
                200,
              );
            }
            if (path.endsWith('/call-tracking/summary')) {
              return http.Response(
                jsonEncode({
                  'success': true,
                  'data': {
                    'kpis': {
                      'totalCalls': 0,
                      'incomingCalls': 0,
                      'outgoingCalls': 0,
                      'missedCalls': 0,
                      'connectedCalls': 0,
                      'totalTalkTimeSeconds': 0,
                    },
                  },
                }),
                200,
              );
            }
            if (path.endsWith('/call-tracking/calls')) {
              return http.Response(jsonEncode({'success': true, 'data': []}), 200);
            }
            return http.Response(jsonEncode({'success': true, 'data': {}}), 200);
          }),
        );

        await tester.pumpWidget(
          ProviderScope(
            overrides: [
              secureStoreProvider.overrideWithValue(store),
              apiClientProvider.overrideWithValue(api),
              callTrackingIsAndroidProvider.overrideWithValue(true),
              callTrackingNativeBridgeProvider.overrideWithValue(bridge),
              authControllerProvider.overrideWith(() => _FakeAuthController(employeeB)),
            ],
            child: MaterialApp(
              theme: AppTheme.light(),
              home: const Scaffold(body: CallTrackingScreen()),
            ),
          ),
        );
        await tester.pumpAndSettle();

        // 1. Employee A's tracking & 4 pending calls MUST be cleared immediately
        expect(bridge.events.contains('stopAndClearAll'), isTrue);
        expect(bridge.localStatus.pendingCount, 0);
        expect(bridge.localStatus.trackingActive, isFalse);

        // 2. Employee B MUST see the Consent Screen before any sync can start
        expect(find.text('Call Tracking Consent'), findsOneWidget);
        expect(bridge.events.contains('configureAndStartSync'), isFalse);

        // 3. Employee B accepts consent & selects SIM 1
        final acceptBtn = find.byKey(const ValueKey('call_tracking_accept_consent_btn'));
        await tester.ensureVisible(acceptBtn);
        await tester.tap(acceptBtn);
        await tester.pumpAndSettle();

        final simBtn = find.byKey(const ValueKey('call_tracking_confirm_sim_btn'));
        await tester.ensureVisible(simBtn);
        await tester.tap(simBtn);
        await tester.pumpAndSettle();

        // 4. Native sync is armed ONLY for Employee B starting >= empBDeviceCreatedAt
        expect(bridge.localStatus.trackingActive, isTrue);
        expect(bridge.localStatus.employeeId, 'emp-uuid-B');
        expect(bridge.localStatus.pendingCount, 0);
        expect(
          bridge.localStatus.consentAcceptedAtMs,
          greaterThanOrEqualTo(empBDeviceCreatedAt.millisecondsSinceEpoch),
        );
      },
    );
  });
}
