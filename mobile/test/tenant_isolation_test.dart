import 'dart:async';
import 'dart:convert';

import 'package:businz_hrms_mobile/core/network/api_client.dart';
import 'package:businz_hrms_mobile/core/storage/secure_session_store.dart';
import 'package:businz_hrms_mobile/features/auth/data/auth_repository.dart';
import 'package:businz_hrms_mobile/features/shared/data/hrms_repository.dart';
import 'package:businz_hrms_mobile/features/tracking/application/duty_tracking_controller.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:geolocator/geolocator.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

class _TenantMemoryStore implements SecureSessionStore {
  String? accessToken = 'tok-a';
  String? refreshToken = 'ref-a';
  Map<String, dynamic>? user = {
    'id': 'user-1',
    'email': 'multi@businz.com',
    'name': 'Multi User',
    'role': 'Employee',
    'employeeId': 'EMP-001',
    'companyId': 'company-a',
    'company_id': 'company-a',
  };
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
    this.refreshToken = refreshToken;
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

void main() {
  group('Flutter SaaS Phase 3 Tenant Isolation', () {
    test('AuthRepository.switchCompany updates stored token and company context', () async {
      final store = _TenantMemoryStore();
      String? requestedCompany;
      final client = ApiClient(
        sessionStore: store,
        httpClient: MockClient((req) async {
          if (req.url.path.endsWith('/auth/switch-company')) {
            final body = jsonDecode(req.body) as Map<String, dynamic>;
            requestedCompany = body['companyId']?.toString();
            return http.Response(
              jsonEncode({
                'success': true,
                'data': {
                  'accessToken': 'tok-b',
                  'refreshToken': 'ref-b',
                  'user': {
                    'id': 'user-1',
                    'email': 'multi@businz.com',
                    'name': 'Multi User',
                    'role': 'Employee',
                    'employeeId': 'EMP-001',
                    'companyId': 'company-b',
                    'company_id': 'company-b',
                  },
                },
              }),
              200,
              headers: {'content-type': 'application/json'},
            );
          }
          return http.Response('{}', 404);
        }),
      );

      final repo = AuthRepository(client, store);
      final switchedUser = await repo.switchCompany('company-b');

      expect(requestedCompany, 'company-b');
      expect(switchedUser.companyId, 'company-b');
      expect(await store.readAccessToken(), 'tok-b');
      expect((await store.readUser())?['companyId'], 'company-b');
    });

    test('DutyTrackingController isolates persisted sessions & offline queues between Company A and Company B for matching employeeId', () async {
      final store = _TenantMemoryStore();
      final posStream = StreamController<Position>.broadcast();
      var pointUploads = 0;

      final api = ApiClient(
        sessionStore: store,
        httpClient: MockClient((req) async {
          if (req.url.path.endsWith('/tracking/points')) {
            pointUploads++;
            return http.Response(jsonEncode({'error': 'Offline'}), 503);
          }
          return http.Response(jsonEncode({'success': true, 'data': {}}), 200);
        }),
      );

      final controller = DutyTrackingController(
        repository: HrmsRepository(api),
        secureStore: store,
        positionStreamFactory: (_) => posStream.stream,
        currentPositionGetter: (_) async => Position(
          latitude: 13.05,
          longitude: 80.15,
          timestamp: DateTime.utc(2026, 12, 12, 10, 0),
          accuracy: 8.0,
          altitude: 0,
          altitudeAccuracy: 0,
          heading: 0,
          headingAccuracy: 0,
          speed: 1.5,
          speedAccuracy: 0.5,
        ),
        isLocationServiceEnabled: () async => true,
        checkPermission: () async => LocationPermission.always,
        requestPermission: () async => LocationPermission.always,
        reverseGeocode: (_, __) async => 'Chennai',
        streamBindWatchdogDelay: null,
      );

      await controller.startForTrackingFieldDuty(
        tripId: 'trip-company-a',
        employeeId: 'EMP-001',
        isTrackingAuthorized: true,
      );
      await Future<void>.delayed(const Duration(milliseconds: 80));

      expect(pointUploads, greaterThanOrEqualTo(1));
      expect(
        store.values.keys.any((k) => k.contains('company-a_EMP-001')),
        isTrue,
      );

      // Switch user context to company-b (same employeeId EMP-001)
      store.user = {
        'id': 'user-1',
        'email': 'multi@businz.com',
        'name': 'Multi User',
        'role': 'Employee',
        'employeeId': 'EMP-001',
        'companyId': 'company-b',
        'company_id': 'company-b',
      };

      final restoredForB = await controller.restorePersistedSession('EMP-001');
      expect(restoredForB, isFalse);

      await posStream.close();
      controller.dispose();
    });

    test('AuthRepository.listCompanies, selectCompany, fetchWorkspaceEntitlements & AppUser subscription gating', () async {
      final store = _TenantMemoryStore();
      final client = ApiClient(
        sessionStore: store,
        httpClient: MockClient((req) async {
          if (req.url.path.endsWith('/auth/companies')) {
            return http.Response(
              jsonEncode({
                'success': true,
                'data': {
                  'activeCompanyId': 'company-a',
                  'memberships': [
                    {'companyId': 'company-a', 'companyName': 'VRM Structures', 'role': 'CEO'},
                    {'companyId': 'company-b', 'companyName': 'Beta Industries', 'role': 'HR Manager'},
                  ],
                },
              }),
              200,
              headers: {'content-type': 'application/json'},
            );
          }
          if (req.url.path.endsWith('/auth/select-company')) {
            return http.Response(
              jsonEncode({
                'success': true,
                'data': {
                  'accessToken': 'tok-c',
                  'refreshToken': 'ref-c',
                  'user': {
                    'id': 'user-c',
                    'email': 'expired@companyc.local',
                    'name': 'Expired CEO',
                    'role': 'CEO',
                    'employeeId': 'C-001',
                    'companyId': 'company-c',
                    'company_id': 'company-c',
                    'isGrandfathered': false,
                    'subscriptionStatus': 'SUSPENDED',
                    'enabledModules': ['employee_directory', 'attendance'],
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
                  'isGrandfathered': false,
                  'subscriptionStatus': 'ACTIVE',
                  'enabledModules': ['employee_directory', 'attendance', 'payroll'],
                },
              }),
              200,
              headers: {'content-type': 'application/json'},
            );
          }
          return http.Response('{}', 404);
        }),
      );

      final repo = AuthRepository(client, store);
      final companies = await repo.listCompanies();
      expect(companies.length, 2);
      expect(companies[0]['companyId'], 'company-a');
      expect(companies[1]['companyId'], 'company-b');

      final selectedUser = await repo.selectCompany('sel-tok-1', 'company-c');
      expect(selectedUser.companyId, 'company-c');
      expect(selectedUser.isSubscriptionRestricted, isTrue);
      expect(selectedUser.hasModule('attendance'), isTrue);
      expect(selectedUser.hasModule('ai_chatbot'), isFalse);

      final vrmUser = selectedUser.copyWith(
        isGrandfathered: true,
        subscriptionStatus: 'ACTIVE',
      );
      expect(vrmUser.isSubscriptionRestricted, isFalse);
      expect(vrmUser.hasModule('ai_chatbot'), isTrue);

      final entitlements = await repo.fetchWorkspaceEntitlements();
      expect(entitlements['subscriptionStatus'], 'ACTIVE');
      expect(entitlements['enabledModules'], contains('payroll'));
    });
  });
}
