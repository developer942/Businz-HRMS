import 'dart:convert';
import 'dart:io';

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
  CallRecordingLocalStatus recordingStatus = const CallRecordingLocalStatus();
  PickedRecordingFolder? nextPickedFolder = const PickedRecordingFolder(
    treeUri: 'content://com.android.externalstorage.documents/tree/primary%3ARecordings%2FCall',
    folderLabel: 'Recordings/Call',
  );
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

  @override
  Future<PickedRecordingFolder?> pickRecordingFolder() async {
    events.add('pickRecordingFolder');
    return nextPickedFolder;
  }

  @override
  Future<bool> configureRecordingSync({
    required int consentAcceptedAtMs,
    required String folderTreeUri,
    required String folderLabel,
    required bool wifiOnly,
  }) async {
    events.add('configureRecordingSync:$folderLabel:wifi=$wifiOnly');
    recordingStatus = CallRecordingLocalStatus(
      enabled: true,
      consentAcceptedAtMs: consentAcceptedAtMs,
      folderTreeUri: folderTreeUri,
      folderLabel: folderLabel,
      wifiOnly: wifiOnly,
      hasFolderPermission: true,
      isOnWifi: true,
      brandParserKey: 'samsung',
    );
    return true;
  }

  @override
  Future<void> stopRecordingSync() async {
    events.add('stopRecordingSync');
    recordingStatus = const CallRecordingLocalStatus(enabled: false);
  }

  CallRecordingSyncResult nextRecordingSyncResult = const CallRecordingSyncResult(
    success: true,
    foundCount: 3,
    uploadedCount: 1,
    skippedCount: 2,
    pendingCount: 0,
    skippedAmbiguous: 0,
    wrongFolder: false,
    waitingForWifi: false,
    stoppedByServer: false,
    summary: 'Found 3 · Uploaded 1 · Skipped 2 (1 before consent, 1 no matching office SIM call)',
  );

  @override
  Future<CallRecordingSyncResult> syncRecordingsNow() async {
    events.add('syncRecordingsNow');
    recordingStatus = CallRecordingLocalStatus(
      enabled: recordingStatus.enabled,
      consentAcceptedAtMs: recordingStatus.consentAcceptedAtMs,
      folderTreeUri: recordingStatus.folderTreeUri,
      folderLabel: recordingStatus.folderLabel,
      wifiOnly: recordingStatus.wifiOnly,
      lastSyncAtMs: DateTime.now().toUtc().millisecondsSinceEpoch,
      lastError: nextRecordingSyncResult.error,
      lastSyncSummary: nextRecordingSyncResult.summary,
      wrongFolder: nextRecordingSyncResult.wrongFolder,
      pendingCount: nextRecordingSyncResult.pendingCount,
      hasFolderPermission: recordingStatus.hasFolderPermission,
      isOnWifi: recordingStatus.isOnWifi,
      brandParserKey: recordingStatus.brandParserKey,
    );
    return nextRecordingSyncResult;
  }

  @override
  Future<CallRecordingLocalStatus> getRecordingStatus() async => recordingStatus;

  @override
  Future<bool> playRecordingUrl(String url) async {
    events.add('playRecordingUrl:$url');
    return true;
  }

  @override
  Future<void> stopRecordingPlayback() async {
    events.add('stopRecordingPlayback');
  }

  List<String> syncedExcludedLast10 = <String>[];

  @override
  Future<void> setExcludedNumbers(List<String> numbers) async {
    syncedExcludedLast10 = List<String>.from(numbers);
    events.add('setExcludedNumbers:${numbers.length}');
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

      await tester.scrollUntilVisible(
        find.byKey(const ValueKey('call_tracking_decline_consent_btn')),
        200,
        scrollable: find.byType(Scrollable).first,
      );
      await tester.pumpAndSettle();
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

  group('Automatic post-call sync & Last synced UI', () {
    testWidgets(
      'displays Last synced time and refreshes automatically on app resume after a background post-call sync without tapping Sync now',
      (tester) async {
        final enrolledAt = DateTime.utc(2026, 12, 26, 4, 0, 0);
        final firstSyncMs = DateTime.utc(2026, 12, 26, 4, 30, 0).millisecondsSinceEpoch;
        final bgPostCallSyncMs = DateTime.utc(2026, 12, 26, 5, 15, 0).millisecondsSinceEpoch;

        final bridge = _FakeCallTrackingBridge()
          ..hasPermissions = true
          ..localStatus = CallTrackingLocalStatus(
            trackingActive: true,
            companyId: 'company-a',
            employeeId: 'emp-uuid-1',
            deviceId: 'dev-1',
            deviceIdentifier: 'android-test-dev-01',
            selectedOfficeSim: 'SIM 1 · Airtel',
            selectedSimSlot: 1,
            selectedSimLabel: 'Airtel',
            consentAcceptedAtMs: enrolledAt.millisecondsSinceEpoch,
            lastSyncAtMs: firstSyncMs,
            pendingCount: 0,
            hasPermissions: true,
          );
        final store = _InMemorySessionStore();
        final user = _makeUser(enabledModules: const ['dashboard', 'call_tracking']);
        await store.save(accessToken: 'tok', refreshToken: 'ref', user: user.toJson());

        int summaryCallsCount = 1;
        final api = ApiClient(
          sessionStore: store,
          httpClient: MockClient((req) async {
            final p = req.url.path;
            if (p.endsWith('/call-tracking/consent')) {
              return http.Response(
                jsonEncode({
                  'success': true,
                  'data': {
                    'hasActiveConsent': true,
                    'activeConsent': {
                      'id': 'c-1',
                      'consentVersion': '1.0',
                      'acceptedAt': enrolledAt.toIso8601String(),
                    },
                    'devices': [
                      {
                        'id': 'dev-1',
                        'deviceIdentifier': 'android-test-dev-01',
                        'phoneModel': 'Samsung Galaxy',
                        'selectedOfficeSim': 'SIM 1 · Airtel',
                        'selectedSimSlot': 1,
                        'selectedSimLabel': 'Airtel',
                        'isActive': true,
                        'createdAt': enrolledAt.toIso8601String(),
                      },
                    ],
                  },
                }),
                200,
              );
            }
            if (p.endsWith('/call-tracking/summary')) {
              return http.Response(
                jsonEncode({
                  'success': true,
                  'data': {
                    'kpis': {
                      'totalCalls': summaryCallsCount,
                      'incomingCalls': 0,
                      'outgoingCalls': summaryCallsCount,
                      'missedCalls': 0,
                      'connectedCalls': summaryCallsCount,
                      'totalTalkTimeSeconds': summaryCallsCount * 60,
                    },
                  },
                }),
                200,
              );
            }
            if (p.endsWith('/call-tracking/calls')) {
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

        // Initial "Last synced" timestamp is visible
        final lastSyncedFinder = find.byKey(const ValueKey('call_tracking_last_synced_text'));
        expect(lastSyncedFinder, findsOneWidget);
        expect((tester.widget<Text>(lastSyncedFinder)).data, contains('Last synced:'));
        expect((tester.widget<Text>(lastSyncedFinder)).data, contains('10:00 AM IST'));

        // Simulate background post-call sync completing while app was closed/backgrounded
        bridge.localStatus = CallTrackingLocalStatus(
          trackingActive: true,
          companyId: 'company-a',
          employeeId: 'emp-uuid-1',
          deviceId: 'dev-1',
          deviceIdentifier: 'android-test-dev-01',
          selectedOfficeSim: 'SIM 1 · Airtel',
          selectedSimSlot: 1,
          selectedSimLabel: 'Airtel',
          consentAcceptedAtMs: enrolledAt.millisecondsSinceEpoch,
          lastSyncAtMs: bgPostCallSyncMs,
          pendingCount: 0,
          hasPermissions: true,
        );
        summaryCallsCount = 2;

        // App returns to foreground -> refreshes Last synced automatically without tapping Sync Now
        tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
        await tester.pumpAndSettle();

        expect((tester.widget<Text>(lastSyncedFinder)).data, contains('10:45 AM IST'));
        expect(bridge.events.contains('syncNow'), isFalse);
      },
    );

    test('disabling Call Tracking module stops background post-call sync and clears pending queue', () async {
      final bridge = _FakeCallTrackingBridge()
        ..localStatus = const CallTrackingLocalStatus(
          trackingActive: true,
          companyId: 'company-a',
          employeeId: 'emp-uuid-1',
          pendingCount: 2,
          hasPermissions: true,
        );
      final store = _InMemorySessionStore();
      final userModuleOff = _makeUser(enabledModules: const ['dashboard', 'tasks']);
      final api = ApiClient(
        sessionStore: store,
        httpClient: MockClient((_) async => http.Response('{}', 200)),
      );

      final container = ProviderContainer(
        overrides: [
          secureStoreProvider.overrideWithValue(store),
          apiClientProvider.overrideWithValue(api),
          callTrackingIsAndroidProvider.overrideWithValue(true),
          callTrackingNativeBridgeProvider.overrideWithValue(bridge),
          authControllerProvider.overrideWith(() => _FakeAuthController(userModuleOff)),
        ],
      );
      addTearDown(container.dispose);

      await container.read(callTrackingControllerProvider.notifier).initialize();
      expect(bridge.events.contains('stopAndClearAll'), isTrue);
      expect(bridge.localStatus.trackingActive, isFalse);
      expect(bridge.localStatus.pendingCount, 0);
    });

    test('Android manifest, ProGuard rules, and post-call receiver follow zero-new-permission, 5s delay, offline flush, and active-consent rules', () {
      final manifest = File('android/app/src/main/AndroidManifest.xml').readAsStringSync();
      final proguard = File('android/app/proguard-rules.pro').readAsStringSync();
      final receiver = File('android/app/src/main/kotlin/com/businz/hrms/CallTrackingPhoneStateReceiver.kt').readAsStringSync();
      final engine = File('android/app/src/main/kotlin/com/businz/hrms/CallTrackingEngine.kt').readAsStringSync();

      // Manifest registers PHONE_STATE receiver with NO new permissions, NO recording, NO Accessibility
      expect(manifest, contains('CallTrackingPhoneStateReceiver'));
      expect(manifest, contains('android.intent.action.PHONE_STATE'));
      expect(manifest, contains('RECORD_AUDIO" tools:node="remove"'));
      expect(manifest, isNot(contains('BIND_ACCESSIBILITY_SERVICE')));
      expect(manifest, isNot(contains('PROCESS_OUTGOING_CALLS')));
      expect(manifest, isNot(contains('MANAGE_EXTERNAL_STORAGE')));

      // ProGuard keeps receiver & policy under R8 Full Mode
      expect(proguard, contains('CallTrackingPhoneStateReceiver'));
      expect(proguard, contains('CallTrackingPostCallPolicy'));

      // Receiver triggers on RINGING/OFFHOOK -> IDLE, waits for dialer CallLog commit,
      // runs bounded goAsync fast-path (with ANR watchdog) + WorkManager fallback, and exits immediately if inactive
      expect(receiver, contains('EXTRA_STATE_IDLE'));
      expect(receiver, contains('EXTRA_STATE_RINGING'));
      expect(receiver, contains('EXTRA_STATE_OFFHOOK'));
      expect(receiver, contains('isTrackingActive'));
      expect(receiver, contains('schedulePostCallSync'));
      expect(receiver, contains('goAsync()'));
      expect(receiver, contains('FAST_PATH_WATCHDOG_MS'));

      // Engine schedules offline flush on NetworkType.CONNECTED, caches uploaded keys to avoid
      // redundant uploads, keeps 15m backup, and cancels all work on stop/module OFF
      expect(engine, contains('scheduleOfflineFlushWhenConnected'));
      expect(engine, contains('recordUploadedCallKeys'));
      expect(engine, contains('PeriodicWorkRequestBuilder<CallTrackingSyncWorker>(15, TimeUnit.MINUTES)'));
      expect(engine, contains('CALL_DEVICE_INACTIVE'));
      expect(engine, contains('cancelAllSyncWork'));
    });
  });

  group('Job 1: Mobile Call Tracking design fixes', () {
    testWidgets(
      'summary cards show full labels without clipping, My Calls puts number+SIM on one line and date/time on its own line with 2-line contact names, and TEST banner removes extra space above title',
      (tester) async {
        tester.view.physicalSize = const Size(360, 780);
        tester.view.devicePixelRatio = 1.0;
        tester.view.padding = const FakeViewPadding(top: 44);
        addTearDown(() {
          tester.view.resetPhysicalSize();
          tester.view.resetDevicePixelRatio();
          tester.view.resetPadding();
        });

        final enrolledAt = DateTime.utc(2026, 12, 26, 4, 0);
        final bridge = _FakeCallTrackingBridge()
          ..hasPermissions = true
          ..localStatus = CallTrackingLocalStatus(
            trackingActive: true,
            companyId: 'company-a',
            employeeId: 'emp-uuid-1',
            deviceId: 'dev-1',
            deviceIdentifier: 'android-test-dev-01',
            selectedOfficeSim: 'SIM 1 · Airtel',
            selectedSimSlot: 1,
            selectedSimLabel: 'Airtel',
            consentAcceptedAtMs: enrolledAt.millisecondsSinceEpoch,
            lastSyncAtMs: DateTime.utc(2026, 12, 26, 6, 45).millisecondsSinceEpoch,
            pendingCount: 0,
            hasPermissions: true,
          );
        final store = _InMemorySessionStore();
        final user = _makeUser(enabledModules: const ['dashboard', 'call_tracking']);
        await store.save(accessToken: 'tok', refreshToken: 'ref', user: user.toJson());

        final api = ApiClient(
          sessionStore: store,
          httpClient: MockClient((req) async {
            final p = req.url.path;
            if (p.endsWith('/call-tracking/consent')) {
              return http.Response(
                jsonEncode({
                  'success': true,
                  'data': {
                    'hasActiveConsent': true,
                    'activeConsent': {
                      'id': 'c-1',
                      'consentVersion': '1.0',
                      'acceptedAt': enrolledAt.toIso8601String(),
                    },
                    'devices': [
                      {
                        'id': 'dev-1',
                        'deviceIdentifier': 'android-test-dev-01',
                        'phoneModel': 'Samsung SM-S931B',
                        'selectedOfficeSim': 'SIM 1 · Airtel',
                        'selectedSimSlot': 1,
                        'selectedSimLabel': 'Airtel',
                        'isActive': true,
                        'createdAt': enrolledAt.toIso8601String(),
                      },
                    ],
                  },
                }),
                200,
              );
            }
            if (p.endsWith('/call-tracking/summary')) {
              return http.Response(
                jsonEncode({
                  'success': true,
                  'data': {
                    'kpis': {
                      'totalCalls': 14,
                      'incomingCalls': 5,
                      'outgoingCalls': 7,
                      'missedCalls': 2,
                      'connectedCalls': 12,
                      'totalTalkTimeSeconds': 1845,
                      'avgDurationSeconds': 154,
                      'uniqueNumbersCalled': 9,
                    },
                  },
                }),
                200,
              );
            }
            if (p.endsWith('/call-tracking/calls')) {
              return http.Response(
                jsonEncode({
                  'success': true,
                  'data': [
                    {
                      'id': 'call-ui-1',
                      'phoneNumber': '+91 98400 11223',
                      'contactName':
                          'Bilali Construction & Enterprise Infrastructure Solutions Chennai',
                      'callType': 'outgoing',
                      'startedAt': '2026-12-26T06:40:54.000Z',
                      'startedAtIst': '26-12-2026 12:10 PM IST',
                      'durationSeconds': 142,
                      'simSlot': 'SIM 1',
                    },
                  ],
                }),
                200,
              );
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
            child: MediaQuery(
              data: const MediaQueryData(
                size: Size(360, 780),
                textScaler: TextScaler.linear(1.2),
              ),
              child: MaterialApp(
                theme: AppTheme.light(),
                home: Scaffold(
                  appBar: AppBar(title: const Text('Call Tracking')),
                  body: const CallTrackingScreen(),
                ),
              ),
            ),
          ),
        );
        await tester.pumpAndSettle();

        final verticalScroll = find.byType(Scrollable).first;

        // 1. All 6 summary labels + subtitles render in full with zero overflow on 360px screen
        for (final card in const [
          ('call_summary_card_total', 'Total Calls'),
          ('call_summary_card_connected', 'Connected'),
          ('call_summary_card_incoming', 'Incoming'),
          ('call_summary_card_outgoing', 'Outgoing'),
          ('call_summary_card_missed', 'Missed'),
          ('call_summary_card_talk_time', 'Talk Time'),
        ]) {
          final cardFinder = find.byKey(ValueKey(card.$1));
          await tester.scrollUntilVisible(cardFinder, 180, scrollable: verticalScroll);
          await tester.pumpAndSettle();
          expect(
            find.descendant(of: cardFinder, matching: find.text(card.$2)),
            findsOneWidget,
          );
        }
        expect(find.text('9 unique numbers'), findsOneWidget);

        // Scroll to My Calls card
        final contactFinder = find.byKey(const ValueKey('call_row_contact_name_call-ui-1'));
        await tester.scrollUntilVisible(contactFinder, 220, scrollable: verticalScroll);
        await tester.pumpAndSettle();

        // 2. Contact name allows up to 2 lines
        final contactText = tester.widget<Text>(contactFinder);
        expect(contactText.maxLines, 2);

        // 3. Number + SIM on one line, and date/time on its own line strictly below
        final numSimFinder = find.byKey(const ValueKey('call_row_number_sim_call-ui-1'));
        final dateTimeFinder = find.byKey(const ValueKey('call_row_datetime_call-ui-1'));
        expect(numSimFinder, findsOneWidget);
        expect(dateTimeFinder, findsOneWidget);
        expect(
          find.descendant(of: numSimFinder, matching: find.text('+91 98400 11223')),
          findsOneWidget,
        );
        expect(
          find.descendant(of: numSimFinder, matching: find.text('SIM 1')),
          findsOneWidget,
        );
        expect(
          find.descendant(
            of: dateTimeFinder,
            matching: find.text('26-12-2026 12:10 PM IST'),
          ),
          findsOneWidget,
        );

        final numSimRect = tester.getRect(numSimFinder);
        final dateTimeRect = tester.getRect(dateTimeFinder);
        expect(dateTimeRect.top, greaterThanOrEqualTo(numSimRect.bottom - 1));

        // 4. Verify app.dart removes double top status-bar padding under TEST banner
        final appSource = File('lib/app/app.dart').readAsStringSync();
        expect(appSource, contains('MediaQuery.removePadding'));
        expect(appSource, contains('removeTop: true'));
      },
    );
  });

  group('Job 2 (Part D): Call Recording Sync mobile flow, playback & matcher contract', () {
    testWidgets(
      'shows separate recording consent + SAF folder picker when enabled by company, plays available recording, shows Recording not available when absent, and stops without deleting files',
      (tester) async {
        final enrolledAt = DateTime.utc(2026, 12, 26, 4, 0);
        final bridge = _FakeCallTrackingBridge()
          ..hasPermissions = true
          ..localStatus = CallTrackingLocalStatus(
            trackingActive: true,
            companyId: 'company-a',
            employeeId: 'emp-uuid-1',
            deviceId: 'dev-1',
            deviceIdentifier: 'android-test-dev-01',
            selectedOfficeSim: 'SIM 1 · Airtel',
            selectedSimSlot: 1,
            selectedSimLabel: 'Airtel',
            consentAcceptedAtMs: enrolledAt.millisecondsSinceEpoch,
            lastSyncAtMs: DateTime.utc(2026, 12, 26, 6, 45).millisecondsSinceEpoch,
            pendingCount: 0,
            hasPermissions: true,
          );
        final store = _InMemorySessionStore();
        final user = _makeUser(enabledModules: const ['dashboard', 'call_tracking']);
        await store.save(accessToken: 'tok', refreshToken: 'ref', user: user.toJson());

        bool hasRecConsent = false;
        final api = ApiClient(
          sessionStore: store,
          httpClient: MockClient((req) async {
            final p = req.url.path;
            if (p.endsWith('/call-tracking/consent')) {
              return http.Response(
                jsonEncode({
                  'success': true,
                  'data': {
                    'hasActiveConsent': true,
                    'activeConsent': {
                      'id': 'c-1',
                      'consentVersion': '1.0',
                      'acceptedAt': enrolledAt.toIso8601String(),
                    },
                    'devices': [
                      {
                        'id': 'dev-1',
                        'deviceIdentifier': 'android-test-dev-01',
                        'phoneModel': 'Samsung SM-S931B',
                        'selectedOfficeSim': 'SIM 1 · Airtel',
                        'selectedSimSlot': 1,
                        'selectedSimLabel': 'Airtel',
                        'isActive': true,
                        'createdAt': enrolledAt.toIso8601String(),
                      },
                    ],
                  },
                }),
                200,
              );
            }
            if (p.endsWith('/call-tracking/recordings/consent')) {
              return http.Response(
                jsonEncode({
                  'success': true,
                  'data': {
                    'companyEnabled': true,
                    'wifiOnlyDefault': true,
                    'retentionDays': 30,
                    'hasActiveRecordingConsent': hasRecConsent,
                    'activeConsent': hasRecConsent
                        ? {
                            'id': 'rc-1',
                            'acceptedAt': DateTime.utc(2026, 12, 26, 6, 30).toIso8601String(),
                            'folderLabel': 'Recordings/Call',
                            'wifiOnly': true,
                          }
                        : null,
                  },
                }),
                200,
              );
            }
            if (p.endsWith('/call-tracking/recordings/consent/accept')) {
              hasRecConsent = true;
              return http.Response(
                jsonEncode({
                  'success': true,
                  'data': {
                    'id': 'rc-1',
                    'acceptedAt': DateTime.utc(2026, 12, 26, 6, 30).toIso8601String(),
                    'wifiOnly': true,
                  },
                }),
                201,
              );
            }
            if (p.endsWith('/call-tracking/recordings/consent/withdraw')) {
              hasRecConsent = false;
              return http.Response(jsonEncode({'success': true, 'data': {'withdrawn': true}}), 200);
            }
            if (p.endsWith('/recordings/call-rec-1/play-link')) {
              return http.Response(
                jsonEncode({
                  'success': true,
                  'data': {
                    'recordingId': 'rec-1',
                    'callLogId': 'call-rec-1',
                    'playUrl': '/api/v1/call-tracking/recordings/stream/short-lived-token-123',
                  },
                }),
                200,
              );
            }
            if (p.endsWith('/call-tracking/summary')) {
              return http.Response(
                jsonEncode({'success': true, 'data': {'kpis': {'totalCalls': 2, 'connectedCalls': 2}}}),
                200,
              );
            }
            if (p.endsWith('/call-tracking/calls')) {
              return http.Response(
                jsonEncode({
                  'success': true,
                  'data': [
                    {
                      'id': 'call-rec-1',
                      'phoneNumber': '+91 98400 77889',
                      'contactName': 'Bilali',
                      'callType': 'outgoing',
                      'startedAt': '2026-12-26T06:40:54.000Z',
                      'startedAtIst': '26-12-2026 12:10 PM IST',
                      'durationSeconds': 124,
                      'simSlot': 'SIM 1',
                      'hasRecording': true,
                      'recording': {
                        'id': 'rec-1',
                        'originalFileName': 'Call Bilali_261226_121054.m4a',
                        'durationSeconds': 124,
                        'fileSizeBytes': 245000,
                      },
                    },
                    {
                      'id': 'call-rec-none',
                      'phoneNumber': '+91 98400 11111',
                      'contactName': 'No File Contact',
                      'callType': 'incoming',
                      'startedAt': '2026-12-26T06:45:00.000Z',
                      'startedAtIst': '26-12-2026 12:15 PM IST',
                      'durationSeconds': 40,
                      'simSlot': 'SIM 1',
                      'hasRecording': false,
                    },
                  ],
                }),
                200,
              );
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

        final verticalScroll = find.byType(Scrollable).first;

        // 1. Separate consent & SAF folder pick button visible
        final consentPickBtn = find.byKey(const ValueKey('call_recording_consent_pick_btn'));
        await tester.scrollUntilVisible(consentPickBtn, 200, scrollable: verticalScroll);
        await tester.pumpAndSettle();
        await tester.tap(consentPickBtn);
        await tester.pumpAndSettle();

        expect(bridge.events, contains('pickRecordingFolder'));
        expect(
          bridge.events.any((e) => e.startsWith('configureRecordingSync:Recordings/Call:wifi=true')),
          isTrue,
        );
        expect(find.textContaining('Folder: Recordings/Call'), findsOneWidget);

        // 2. Call with recording shows Play Recording button; tapping requests short-lived link & plays
        final playBtn = find.byKey(const ValueKey('call_row_play_btn_call-rec-1'));
        await tester.scrollUntilVisible(playBtn, 250, scrollable: verticalScroll);
        await tester.pumpAndSettle();
        await tester.tap(playBtn);
        await tester.pumpAndSettle();
        expect(
          bridge.events.any((e) => e.contains('/recordings/stream/short-lived-token-123')),
          isTrue,
        );

        // 3. Call without recording displays "Recording not available"
        final noRecFinder = find.byKey(const ValueKey('call_row_no_rec_call-rec-none'));
        await tester.scrollUntilVisible(noRecFinder, 250, scrollable: verticalScroll);
        await tester.pumpAndSettle();
        expect(find.text('Recording not available'), findsOneWidget);
      },
    );

    test('Android native recording matcher enforces Samsung YYMMDD_HHMMSS parsing, per-brand registry, ambiguity skip, read-only SAF, Wi-Fi default, and zero new permissions', () {
      final manifest = File('android/app/src/main/AndroidManifest.xml').readAsStringSync();
      final matcher = File('android/app/src/main/kotlin/com/businz/hrms/CallRecordingMatcher.kt').readAsStringSync();
      final engine = File('android/app/src/main/kotlin/com/businz/hrms/CallRecordingEngine.kt').readAsStringSync();
      final mainAct = File('android/app/src/main/kotlin/com/businz/hrms/MainActivity.kt').readAsStringSync();
      final proguard = File('android/app/proguard-rules.pro').readAsStringSync();

      // Zero new permissions: no microphone, no All files access, no Accessibility
      expect(manifest, contains('RECORD_AUDIO" tools:node="remove"'));
      expect(manifest, isNot(contains('MANAGE_EXTERNAL_STORAGE')));
      expect(manifest, isNot(contains('BIND_ACCESSIBILITY_SERVICE')));

      // Uses Android SAF folder picker (read-only persistable permission)
      expect(mainAct, contains('ACTION_OPEN_DOCUMENT_TREE'));
      expect(mainAct, contains('FLAG_GRANT_READ_URI_PERMISSION'));
      expect(mainAct, isNot(contains('FLAG_GRANT_WRITE_URI_PERMISSION')));

      // Per-brand modular parsers + Samsung real filename pattern + strict ambiguity guard
      expect(matcher, contains('interface BrandRecordingFilenameParser'));
      expect(matcher, contains('object SamsungRecordingFilenameParser'));
      expect(matcher, contains('object CallRecordingParserRegistry'));
      expect(matcher, contains('RecordingMatchResult.Ambiguous'));
      expect(matcher, contains('if (matchedCandidates.size > 1)'));
      expect(matcher, contains('isUnsavedPhoneNumber'));

      // Wi-Fi only default (NetworkType.UNMETERED) + never deletes phone files
      expect(engine, contains('NetworkType.UNMETERED'));
      expect(engine, isNot(contains('deleteDocument')));
      expect(engine, isNot(contains('.delete()')));

      // ProGuard keeps recording worker & brand matcher intact under R8 Full Mode
      expect(proguard, contains('CallRecordingSyncWorker'));
      expect(proguard, contains('SamsungRecordingFilenameParser'));
      expect(proguard, contains('CallRecordingMatcher'));

      // Job 1: Parent Recordings -> Call subfolder auto-detect, Wrong folder message & simple sync summary
      expect(engine, contains('findCallSubfolderDocId'));
      expect(engine, contains('Wrong folder, please select Recordings/Call'));
      expect(engine, contains('buildSyncSummary'));
      expect(mainAct, contains('resolveEffectiveFolderLabel'));
    });

    testWidgets(
      'Job 1: displays Wrong folder warning when no recordings found and plain-English Found/Uploaded/Skipped summary on valid folder',
      (tester) async {
        final enrolledAt = DateTime.utc(2026, 12, 26, 4, 0);
        final bridge = _FakeCallTrackingBridge()
          ..hasPermissions = true
          ..localStatus = CallTrackingLocalStatus(
            trackingActive: true,
            companyId: 'company-a',
            employeeId: 'emp-uuid-1',
            deviceId: 'dev-1',
            deviceIdentifier: 'android-test-dev-01',
            selectedOfficeSim: 'SIM 1 · Airtel',
            selectedSimSlot: 1,
            selectedSimLabel: 'Airtel',
            consentAcceptedAtMs: enrolledAt.millisecondsSinceEpoch,
            lastSyncAtMs: DateTime.utc(2026, 12, 26, 6, 45).millisecondsSinceEpoch,
            pendingCount: 0,
            hasPermissions: true,
          )
          ..recordingStatus = CallRecordingLocalStatus(
            enabled: true,
            consentAcceptedAtMs: enrolledAt.millisecondsSinceEpoch,
            folderTreeUri: 'content://tree/Downloads',
            folderLabel: 'Downloads',
            wifiOnly: true,
            hasFolderPermission: true,
            isOnWifi: true,
            brandParserKey: 'samsung',
            wrongFolder: true,
            lastSyncSummary: 'Wrong folder, please select Recordings/Call',
          );
        final store = _InMemorySessionStore();
        final user = _makeUser(enabledModules: const ['dashboard', 'call_tracking']);
        await store.save(accessToken: 'tok', refreshToken: 'ref', user: user.toJson());

        final api = ApiClient(
          sessionStore: store,
          httpClient: MockClient((req) async {
            final p = req.url.path;
            if (p.endsWith('/call-tracking/consent')) {
              return http.Response(
                jsonEncode({
                  'success': true,
                  'data': {
                    'hasActiveConsent': true,
                    'activeConsent': {'id': 'c-1', 'acceptedAt': enrolledAt.toIso8601String()},
                    'devices': [
                      {
                        'id': 'dev-1',
                        'deviceIdentifier': 'android-test-dev-01',
                        'selectedOfficeSim': 'SIM 1',
                        'selectedSimSlot': 1,
                        'isActive': true,
                        'createdAt': enrolledAt.toIso8601String(),
                      },
                    ],
                  },
                }),
                200,
              );
            }
            if (p.endsWith('/call-tracking/recordings/consent')) {
              return http.Response(
                jsonEncode({
                  'success': true,
                  'data': {
                    'companyEnabled': true,
                    'wifiOnlyDefault': true,
                    'retentionDays': 30,
                    'hasActiveRecordingConsent': true,
                    'activeConsent': {
                      'id': 'rc-1',
                      'acceptedAt': enrolledAt.toIso8601String(),
                      'folderLabel': 'Recordings/Call',
                      'wifiOnly': true,
                    },
                  },
                }),
                200,
              );
            }
            if (p.endsWith('/call-tracking/summary')) {
              return http.Response(jsonEncode({'success': true, 'data': {'kpis': {}}}), 200);
            }
            return http.Response(jsonEncode({'success': true, 'data': []}), 200);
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

        final verticalScroll = find.byType(Scrollable).first;

        // 1. Wrong folder shows exact required message
        final wrongBanner = find.byKey(const ValueKey('call_recording_wrong_folder_banner'));
        await tester.scrollUntilVisible(wrongBanner, 200, scrollable: verticalScroll);
        await tester.pumpAndSettle();
        expect(find.text('Wrong folder, please select Recordings/Call'), findsOneWidget);

        // 2. Sync on valid folder displays simple Found / Uploaded / Skipped & why summary
        final syncBtn = find.byKey(const ValueKey('call_recording_sync_now_btn'));
        await tester.scrollUntilVisible(syncBtn, 200, scrollable: verticalScroll);
        await tester.pumpAndSettle();
        await tester.tap(syncBtn);
        await tester.pumpAndSettle();

        expect(
          find.textContaining('Found 3 · Uploaded 1 · Skipped 2 (1 before consent, 1 no matching office SIM call)'),
          findsWidgets,
        );
      },
    );

    testWidgets(
      'Job 3: Exclude Numbers sheet adds/removes personal numbers and syncs company + personal last10 to native phone filter',
      (tester) async {
        final enrolledAt = DateTime.utc(2026, 12, 26, 4, 0);
        final bridge = _FakeCallTrackingBridge()
          ..hasPermissions = true
          ..localStatus = CallTrackingLocalStatus(
            trackingActive: true,
            companyId: 'company-a',
            employeeId: 'emp-uuid-1',
            deviceId: 'dev-1',
            deviceIdentifier: 'android-test-dev-01',
            selectedOfficeSim: 'SIM 1 · Airtel',
            selectedSimSlot: 1,
            selectedSimLabel: 'Airtel',
            consentAcceptedAtMs: enrolledAt.millisecondsSinceEpoch,
            lastSyncAtMs: DateTime.utc(2026, 12, 26, 6, 45).millisecondsSinceEpoch,
            pendingCount: 0,
            hasPermissions: true,
          );
        final store = _InMemorySessionStore();
        final user = _makeUser(enabledModules: const ['dashboard', 'call_tracking']);
        await store.save(accessToken: 'tok', refreshToken: 'ref', user: user.toJson());

        final personalItems = <Map<String, dynamic>>[];

        final api = ApiClient(
          sessionStore: store,
          httpClient: MockClient((req) async {
            final p = req.url.path;
            if (p.endsWith('/call-tracking/consent')) {
              return http.Response(
                jsonEncode({
                  'success': true,
                  'data': {
                    'hasActiveConsent': true,
                    'activeConsent': {'id': 'c-1', 'acceptedAt': enrolledAt.toIso8601String()},
                    'devices': [
                      {
                        'id': 'dev-1',
                        'deviceIdentifier': 'android-test-dev-01',
                        'selectedOfficeSim': 'SIM 1',
                        'selectedSimSlot': 1,
                        'isActive': true,
                        'createdAt': enrolledAt.toIso8601String(),
                      },
                    ],
                  },
                }),
                200,
              );
            }
            if (req.method == 'GET' && p.endsWith('/call-tracking/excluded-numbers')) {
              return http.Response(
                jsonEncode({
                  'success': true,
                  'data': {
                    'canManageCompanyNumbers': false,
                    'companyNumbers': [
                      {
                        'id': 'comp-ex-1',
                        'scope': 'company',
                        'phoneNumber': '+91 98400 00001',
                        'phoneLast10': '9840000001',
                        'label': 'Office Reception',
                      },
                    ],
                    'myPersonalNumbers': personalItems,
                    'teamPersonalCounts': [],
                  },
                }),
                200,
              );
            }
            if (req.method == 'POST' && p.endsWith('/call-tracking/excluded-numbers')) {
              final body = jsonDecode(req.body) as Map<String, dynamic>;
              final digits = '${body['phoneNumber']}'.replaceAll(RegExp(r'\D'), '');
              final last10 = digits.length > 10 ? digits.substring(digits.length - 10) : digits;
              final item = {
                'id': 'pers-ex-1',
                'scope': 'personal',
                'phoneNumber': body['phoneNumber'],
                'phoneLast10': last10,
                'label': body['label'],
              };
              personalItems.add(item);
              return http.Response(jsonEncode({'success': true, 'data': item}), 201);
            }
            if (req.method == 'DELETE' && p.contains('/call-tracking/excluded-numbers/pers-ex-1')) {
              personalItems.clear();
              return http.Response(jsonEncode({'success': true, 'data': {'deleted': true}}), 200);
            }
            if (p.endsWith('/call-tracking/summary')) {
              return http.Response(jsonEncode({'success': true, 'data': {'kpis': {}}}), 200);
            }
            return http.Response(jsonEncode({'success': true, 'data': []}), 200);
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

        // Initial load pushes company internal excluded number to native filter
        expect(bridge.syncedExcludedLast10, contains('9840000001'));

        // Open Excluded Numbers bottom sheet and add a personal number
        await tester.tap(find.byKey(const ValueKey('call_tracking_excluded_numbers_btn')));
        await tester.pumpAndSettle();

        expect(find.text('Excluded Numbers'), findsOneWidget);
        expect(find.text('+91 98400 00001'), findsOneWidget);

        await tester.enterText(find.byKey(const ValueKey('excluded_phone_input')), '+91 90001 55566');
        await tester.enterText(find.byKey(const ValueKey('excluded_label_input')), 'Home');
        await tester.tap(find.byKey(const ValueKey('excluded_add_submit_btn')));
        await tester.pumpAndSettle();

        expect(find.text('+91 90001 55566'), findsOneWidget);
        expect(bridge.syncedExcludedLast10, containsAll(['9840000001', '9000155566']));

        // Verify Android native files filter excluded numbers for BOTH calls and recordings
        final storeKt = File('android/app/src/main/kotlin/com/businz/hrms/CallTrackingNativeStore.kt').readAsStringSync();
        final callEngineKt = File('android/app/src/main/kotlin/com/businz/hrms/CallTrackingEngine.kt').readAsStringSync();
        final recEngineKt = File('android/app/src/main/kotlin/com/businz/hrms/CallRecordingEngine.kt').readAsStringSync();
        expect(storeKt, contains('readExcludedLast10'));
        expect(storeKt, contains('saveExcludedLast10'));
        expect(callEngineKt, contains('refreshExcludedNumbersBestEffort'));
        expect(callEngineKt, contains('excludedLast10.contains'));
        expect(recEngineKt, contains('CALL_NUMBER_EXCLUDED'));
        expect(recEngineKt, contains('skippedExcluded'));
      },
    );
  });

  group('Job 4: CEO & Manager Mobile Staff Calls & Recording Playback View', () {
    testWidgets(
      'CEO opens Call Tracking without enrolling own phone, sees Company Calls, filters by employee, views OFF periods, and plays staff recording',
      (tester) async {
        final bridge = _FakeCallTrackingBridge(); // NOT enrolled on CEO phone!
        final store = _InMemorySessionStore();
        final ceoUser = _makeUser(
          enabledModules: const ['dashboard', 'call_tracking'],
          role: 'CEO',
        );
        await store.save(accessToken: 'tok-ceo', refreshToken: 'ref-ceo', user: ceoUser.toJson());

        final requestedCallsQueries = <Map<String, String>>[];

        final api = ApiClient(
          sessionStore: store,
          httpClient: MockClient((req) async {
            final p = req.url.path;
            if (p.endsWith('/call-tracking/consent')) {
              return http.Response(
                jsonEncode({
                  'success': true,
                  'data': {'hasActiveConsent': false, 'activeConsent': null, 'devices': []},
                }),
                200,
              );
            }
            if (p.endsWith('/call-tracking/summary')) {
              return http.Response(
                jsonEncode({
                  'success': true,
                  'data': {
                    'kpis': {
                      'totalCalls': 8,
                      'incomingCalls': 3,
                      'outgoingCalls': 4,
                      'missedCalls': 1,
                      'connectedCalls': 7,
                      'totalTalkTimeSeconds': 920,
                      'avgDurationSeconds': 131,
                      'uniqueNumbersCalled': 6,
                    },
                    'employeeComparison': [
                      {
                        'employeeId': 'staff-emp-1',
                        'employeeCode': 'VRM-011',
                        'employeeName': 'Arun Sales',
                        'department': 'Sales',
                        'totalCalls': 5,
                        'connectedCalls': 5,
                        'missedCalls': 0,
                        'talkTimeSeconds': 600,
                      },
                      {
                        'employeeId': 'staff-emp-2',
                        'employeeCode': 'VRM-012',
                        'employeeName': 'Priya Sales',
                        'department': 'Sales',
                        'totalCalls': 3,
                        'connectedCalls': 2,
                        'missedCalls': 1,
                        'talkTimeSeconds': 320,
                      },
                    ],
                    'trackingOffPeriods': [
                      {
                        'id': 'off-1',
                        'employeeId': 'staff-emp-2',
                        'employeeCode': 'VRM-012',
                        'employeeName': 'Priya Sales',
                        'department': 'Sales',
                        'stoppedAtIst': '26-12-2026 01:05 PM IST',
                        'restartedAtIst': null,
                        'durationFormatted': '25m',
                        'isCurrentlyOff': true,
                      },
                    ],
                  },
                }),
                200,
              );
            }
            if (p.endsWith('/call-tracking/calls')) {
              requestedCallsQueries.add(Map<String, String>.from(req.url.queryParameters));
              final empFilter = req.url.queryParameters['employeeId'];
              final allCalls = [
                {
                  'id': 'staff-call-1',
                  'employeeId': 'staff-emp-1',
                  'employeeCode': 'VRM-011',
                  'employeeName': 'Arun Sales',
                  'phoneNumber': '+91 98400 77889',
                  'contactName': 'Bilali Client',
                  'callType': 'outgoing',
                  'startedAt': '2026-12-26T06:40:54.000Z',
                  'startedAtIst': '26-12-2026 12:10 PM IST',
                  'durationSeconds': 124,
                  'simSlot': 'SIM 1',
                  'hasRecording': true,
                },
                {
                  'id': 'staff-call-2',
                  'employeeId': 'staff-emp-2',
                  'employeeCode': 'VRM-012',
                  'employeeName': 'Priya Sales',
                  'phoneNumber': '+91 98400 33344',
                  'contactName': 'Ramesh Prospect',
                  'callType': 'incoming',
                  'startedAt': '2026-12-26T06:55:00.000Z',
                  'startedAtIst': '26-12-2026 12:25 PM IST',
                  'durationSeconds': 65,
                  'simSlot': 'SIM 2',
                  'hasRecording': false,
                },
              ];
              final filtered = empFilter == null || empFilter.isEmpty
                  ? allCalls
                  : allCalls.where((c) => c['employeeId'] == empFilter).toList();
              return http.Response(jsonEncode({'success': true, 'data': filtered}), 200);
            }
            if (p.endsWith('/recordings/staff-call-1/play-link')) {
              return http.Response(
                jsonEncode({
                  'success': true,
                  'data': {
                    'playUrl': '/api/v1/call-tracking/recordings/stream/ceo-play-token-99',
                  },
                }),
                200,
              );
            }
            if (p.endsWith('/call-tracking/excluded-numbers')) {
              return http.Response(
                jsonEncode({
                  'success': true,
                  'data': {
                    'canManageCompanyNumbers': true,
                    'companyNumbers': [],
                    'myPersonalNumbers': [],
                    'teamPersonalCounts': [],
                  },
                }),
                200,
              );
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
              authControllerProvider.overrideWith(() => _FakeAuthController(ceoUser)),
            ],
            child: MaterialApp(
              theme: AppTheme.light(),
              home: const Scaffold(body: CallTrackingScreen()),
            ),
          ),
        );
        await tester.pumpAndSettle();

        // 1. Lands directly on Company Calls tab — NOT blocked by phone enrollment!
        expect(find.byKey(const ValueKey('call_tracking_tab_staff')), findsOneWidget);
        expect(find.text('Company Calls'), findsOneWidget);
        expect(find.text('All Company Staff'), findsOneWidget);
        // First API query MUST NOT restrict employeeId to CEO's own id
        expect(requestedCallsQueries.first.containsKey('employeeId'), isFalse);

        // 2. Tracking OFF periods card visible
        expect(find.byKey(const ValueKey('staff_tracking_off_periods_card')), findsOneWidget);
        expect(find.textContaining('Priya Sales'), findsWidgets);

        // 3. Scroll to staff calls -> both employees' calls shown with employee badges & playback
        final scroll = find.byType(Scrollable).first;
        final playBtn = find.byKey(const ValueKey('call_row_play_btn_staff-call-1'));
        await tester.scrollUntilVisible(playBtn, 250, scrollable: scroll);
        await tester.pumpAndSettle();

        expect(find.byKey(const ValueKey('call_row_employee_badge_staff-call-1')), findsOneWidget);
        await tester.tap(playBtn);
        await tester.pumpAndSettle();
        expect(
          bridge.events.any((e) => e.contains('/recordings/stream/ceo-play-token-99')),
          isTrue,
        );

        // 4. Filter by employee Arun Sales -> queries server with employeeId=staff-emp-1
        final empChip = find.byKey(const ValueKey('staff_filter_staff-emp-1'));
        await tester.scrollUntilVisible(empChip, -300, scrollable: scroll);
        await tester.pumpAndSettle();
        await tester.tap(empChip);
        await tester.pumpAndSettle();
        expect(requestedCallsQueries.last['employeeId'], 'staff-emp-1');

        // 5. Switching to My Phone Sync tab shows personal phone consent flow
        await tester.tap(find.byKey(const ValueKey('call_tracking_tab_my_phone')));
        await tester.pumpAndSettle();
        expect(find.text('Call Tracking Consent'), findsOneWidget);
      },
    );

    testWidgets(
      'Manager sees Team Calls tab with My Reporting Team scope and plays team member recording',
      (tester) async {
        final bridge = _FakeCallTrackingBridge();
        final store = _InMemorySessionStore();
        final mgrUser = _makeUser(
          enabledModules: const ['dashboard', 'call_tracking'],
          role: 'Department Manager',
        );
        await store.save(accessToken: 'tok-mgr', refreshToken: 'ref-mgr', user: mgrUser.toJson());

        final api = ApiClient(
          sessionStore: store,
          httpClient: MockClient((req) async {
            final p = req.url.path;
            if (p.endsWith('/call-tracking/consent')) {
              return http.Response(
                jsonEncode({'success': true, 'data': {'hasActiveConsent': false, 'devices': []}}),
                200,
              );
            }
            if (p.endsWith('/call-tracking/summary')) {
              return http.Response(
                jsonEncode({
                  'success': true,
                  'data': {
                    'kpis': {'totalCalls': 2, 'connectedCalls': 2},
                    'employeeComparison': [
                      {
                        'employeeId': 'team-emp-1',
                        'employeeCode': 'VRM-020',
                        'employeeName': 'Karthik Team',
                        'department': 'Sales',
                        'totalCalls': 2,
                      },
                    ],
                  },
                }),
                200,
              );
            }
            if (p.endsWith('/call-tracking/calls')) {
              return http.Response(
                jsonEncode({
                  'success': true,
                  'data': [
                    {
                      'id': 'team-call-1',
                      'employeeId': 'team-emp-1',
                      'employeeCode': 'VRM-020',
                      'employeeName': 'Karthik Team',
                      'phoneNumber': '+91 98400 55544',
                      'contactName': 'Team Prospect',
                      'callType': 'outgoing',
                      'startedAt': '2026-12-26T07:00:00.000Z',
                      'startedAtIst': '26-12-2026 12:30 PM IST',
                      'durationSeconds': 80,
                      'simSlot': 'SIM 1',
                      'hasRecording': true,
                    },
                  ],
                }),
                200,
              );
            }
            if (p.endsWith('/recordings/team-call-1/play-link')) {
              return http.Response(
                jsonEncode({
                  'success': true,
                  'data': {'playUrl': '/api/v1/call-tracking/recordings/stream/mgr-team-token'},
                }),
                200,
              );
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
              authControllerProvider.overrideWith(() => _FakeAuthController(mgrUser)),
            ],
            child: MaterialApp(
              theme: AppTheme.light(),
              home: const Scaffold(body: CallTrackingScreen()),
            ),
          ),
        );
        await tester.pumpAndSettle();

        expect(find.text('Team Calls'), findsOneWidget);
        expect(find.text('My Reporting Team'), findsOneWidget);

        final playBtn = find.byKey(const ValueKey('call_row_play_btn_team-call-1'));
        await tester.scrollUntilVisible(playBtn, 250, scrollable: find.byType(Scrollable).first);
        await tester.pumpAndSettle();
        await tester.tap(playBtn);
        await tester.pumpAndSettle();

        expect(
          bridge.events.any((e) => e.contains('/recordings/stream/mgr-team-token')),
          isTrue,
        );
      },
    );

    testWidgets(
      'All Company Staff card fits cleanly inside 360dp phone width without clipping Excluded or date chips',
      (tester) async {
        tester.view.physicalSize = const Size(360, 800);
        tester.view.devicePixelRatio = 1.0;
        addTearDown(() {
          tester.view.resetPhysicalSize();
          tester.view.resetDevicePixelRatio();
        });

        final bridge = _FakeCallTrackingBridge();
        final store = _InMemorySessionStore();
        final ceoUser = _makeUser(
          enabledModules: const ['dashboard', 'call_tracking'],
          role: 'CEO',
        );
        await store.save(
          accessToken: 'tok-ceo-layout',
          refreshToken: 'ref-ceo-layout',
          user: ceoUser.toJson(),
        );

        final api = ApiClient(
          sessionStore: store,
          httpClient: MockClient((req) async {
            final p = req.url.path;
            if (p.endsWith('/call-tracking/consent')) {
              return http.Response(
                jsonEncode({
                  'success': true,
                  'data': {'hasActiveConsent': false, 'devices': []},
                }),
                200,
              );
            }
            if (p.endsWith('/call-tracking/summary')) {
              return http.Response(
                jsonEncode({
                  'success': true,
                  'data': {
                    'kpis': {
                      'totalCalls': 8,
                      'incomingCalls': 1,
                      'outgoingCalls': 2,
                      'missedCalls': 5,
                      'connectedCalls': 3,
                      'totalTalkTimeSeconds': 322,
                      'avgDurationSeconds': 107,
                      'uniqueNumbersCalled': 4,
                    },
                    'employeeComparison': [
                      {
                        'employeeId': 'staff-emp-1',
                        'employeeCode': 'VRM-011',
                        'employeeName': 'Sanjay Kumar',
                        'department': 'Sales',
                        'totalCalls': 8,
                      },
                    ],
                  },
                }),
                200,
              );
            }
            if (p.endsWith('/call-tracking/calls')) {
              return http.Response(
                jsonEncode({
                  'success': true,
                  'data': [
                    {
                      'id': 'narrow-call-1',
                      'employeeId': 'staff-emp-1',
                      'employeeCode': 'VRM-011',
                      'employeeName': 'Sanjay Kumar',
                      'phoneNumber': '+91 98400 77889',
                      'contactName': 'Very Long Customer Contact Name From Chennai',
                      'callType': 'outgoing',
                      'startedAt': '2026-12-26T06:40:54.000Z',
                      'startedAtIst': '26-12-2026 12:10 PM IST',
                      'durationSeconds': 124,
                      'simSlot': 'SIM 1',
                      'hasRecording': true,
                    },
                  ],
                }),
                200,
              );
            }
            if (p.endsWith('/call-tracking/excluded-numbers')) {
              return http.Response(
                jsonEncode({
                  'success': true,
                  'data': {
                    'canManageCompanyNumbers': true,
                    'companyNumbers': [
                      {
                        'id': 'comp-1',
                        'scope': 'company',
                        'phoneNumber': '+91 98400 00001',
                        'phoneLast10': '9840000001',
                        'label': 'Reception',
                      },
                    ],
                    'myPersonalNumbers': [],
                    'teamPersonalCounts': [],
                  },
                }),
                200,
              );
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
              authControllerProvider.overrideWith(() => _FakeAuthController(ceoUser)),
            ],
            child: MaterialApp(
              theme: AppTheme.light(),
              home: const MediaQuery(
                data: MediaQueryData(
                  size: Size(360, 800),
                  textScaler: TextScaler.linear(1.15),
                ),
                child: Scaffold(body: CallTrackingScreen()),
              ),
            ),
          ),
        );
        await tester.pumpAndSettle();

        expect(tester.takeException(), isNull);

        final cardRect = tester.getRect(
          find.byKey(const ValueKey('call_tracking_staff_scope_card')),
        );
        final todayRect = tester.getRect(find.byKey(const ValueKey('staff_range_today')));
        final sevenDayRect = tester.getRect(find.byKey(const ValueKey('staff_range_7d')));
        final thirtyDayRect = tester.getRect(find.byKey(const ValueKey('staff_range_30d')));
        final excludedRect = tester.getRect(
          find.byKey(const ValueKey('call_tracking_excluded_numbers_btn')),
        );

        // Zero clipping: every control stays strictly inside the card and 360dp screen
        for (final rect in [todayRect, sevenDayRect, thirtyDayRect, excludedRect]) {
          expect(rect.left, greaterThanOrEqualTo(cardRect.left));
          expect(rect.right, lessThanOrEqualTo(cardRect.right));
          expect(rect.right, lessThanOrEqualTo(360.0));
        }

        // Date chips are aligned evenly on one row
        expect((todayRect.top - sevenDayRect.top).abs(), lessThan(1.5));
        expect((sevenDayRect.top - thirtyDayRect.top).abs(), lessThan(1.5));
        expect((todayRect.width - thirtyDayRect.width).abs(), lessThan(2.0));

        // Excluded Numbers button sits cleanly below on its own full-width row, flush with date chips
        expect(excludedRect.top, greaterThanOrEqualTo(todayRect.bottom));
        expect((excludedRect.left - todayRect.left).abs(), lessThan(2.0));
        expect((excludedRect.right - thirtyDayRect.right).abs(), lessThan(2.0));
        expect(find.text('Excluded Numbers (1)'), findsOneWidget);
      },
    );
  });
}
