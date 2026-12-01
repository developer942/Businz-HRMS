import 'dart:convert';

import 'package:businz_hrms_mobile/core/network/api_client.dart';
import 'package:businz_hrms_mobile/core/storage/secure_session_store.dart';
import 'package:businz_hrms_mobile/features/auth/data/auth_repository.dart';
import 'package:businz_hrms_mobile/features/shared/data/hrms_repository.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

class _InMemorySessionStore implements SecureSessionStore {
  String? accessToken;
  String? refreshToken;
  Map<String, dynamic>? user;
  final Map<String, String> kv = {};

  @override
  Future<String?> readAccessToken() async => accessToken;

  @override
  Future<String?> readRefreshToken() async => refreshToken;

  @override
  Future<Map<String, dynamic>?> readUser() async => user;

  @override
  Future<void> save({
    required String accessToken,
    String? refreshToken,
    required Map<String, dynamic> user,
  }) async {
    this.accessToken = accessToken;
    if (refreshToken != null) this.refreshToken = refreshToken;
    this.user = user;
  }

  @override
  Future<void> clear() async {
    accessToken = null;
    refreshToken = null;
    user = null;
  }

  @override
  Future<String?> readProtectedValue(String key) async => kv[key];

  @override
  Future<void> writeProtectedValue(String key, String value) async {
    kv[key] = value;
  }

  @override
  Future<void> deleteProtectedValue(String key) async {
    kv.remove(key);
  }
}

void main() {
  test('AuthRepository.restore preserves newly refreshed access token after 401 rotation', () async {
    final store = _InMemorySessionStore()
      ..accessToken = 'expired-access-token'
      ..refreshToken = 'valid-refresh-token'
      ..user = {
        'id': 'u-1',
        'employeeId': 'VRM-011',
        'name': 'Flexible Worker',
        'email': 'flex@businz.com',
        'role': 'Employee',
      };

    final mockHttp = MockClient((request) async {
      if (request.url.path.endsWith('/auth/me')) {
        if (request.headers['Authorization'] == 'Bearer expired-access-token') {
          return http.Response(
            jsonEncode({'success': false, 'error': {'code': 'HRMS_TOKEN_EXPIRED', 'message': 'Expired'}}),
            401,
          );
        }
        return http.Response(
          jsonEncode({
            'success': true,
            'data': {
              'id': 'u-1',
              'employeeId': 'VRM-011',
              'name': 'Flexible Worker',
              'email': 'flex@businz.com',
              'role': 'Employee',
              'attendanceMethod': 'Flexible',
            },
          }),
          200,
        );
      }
      if (request.url.path.endsWith('/auth/refresh')) {
        return http.Response(
          jsonEncode({
            'success': true,
            'data': {
              'accessToken': 'fresh-rotated-access-token',
              'refreshToken': 'fresh-rotated-refresh-token',
            },
          }),
          200,
        );
      }
      return http.Response('{}', 404);
    });

    final api = ApiClient(sessionStore: store, httpClient: mockHttp, baseUrl: 'https://hrms.businz.com/api/v1');
    final authRepo = AuthRepository(api, store);

    final restored = await authRepo.restore();
    expect(restored, isNotNull);
    expect(restored!.employeeId, 'VRM-011');
    expect(restored.attendanceMethod, 'Flexible');
    // Must NEVER overwrite the rotated token with 'expired-access-token'
    expect(store.accessToken, 'fresh-rotated-access-token');
    expect(store.refreshToken, 'fresh-rotated-refresh-token');
  });

  test('HrmsRepository.assets routes strictly through authenticated data-gateway and never calls /rest/v1 directly on 403', () async {
    final store = _InMemorySessionStore()..accessToken = 'valid-token';
    final requestedPaths = <String>[];

    final mockHttp = MockClient((request) async {
      requestedPaths.add(request.url.path);
      return http.Response(
        jsonEncode({'success': false, 'error': {'code': 'FORBIDDEN', 'message': 'Forbidden'}}),
        403,
      );
    });

    final api = ApiClient(sessionStore: store, httpClient: mockHttp, baseUrl: 'https://hrms.businz.com/api/v1');
    final repo = HrmsRepository(api);

    await expectLater(repo.assets(), throwsA(anything));
    expect(requestedPaths.any((p) => p.contains('/rest/v1')), isFalse);
    expect(requestedPaths.every((p) => p.contains('/data-gateway/proxy')), isTrue);
  });

  test('HrmsRepository.reviewLoanRequest throws instead of returning fake success when record missing', () async {
    final store = _InMemorySessionStore()..accessToken = 'valid-token';
    final mockHttp = MockClient((request) async {
      return http.Response(jsonEncode({'success': true, 'data': []}), 200);
    });

    final api = ApiClient(sessionStore: store, httpClient: mockHttp, baseUrl: 'https://hrms.businz.com/api/v1');
    final repo = HrmsRepository(api);

    await expectLater(
      repo.reviewLoanRequest(id: 'NON-EXISTENT', status: 'Approved', reviewedBy: 'CEO'),
      throwsA(anything),
    );
  });
}
