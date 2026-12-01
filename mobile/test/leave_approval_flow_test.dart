import 'dart:convert';

import 'package:businz_hrms_mobile/app/providers.dart';
import 'package:businz_hrms_mobile/core/models/app_user.dart';
import 'package:businz_hrms_mobile/core/network/api_client.dart';
import 'package:businz_hrms_mobile/core/storage/secure_session_store.dart';
import 'package:businz_hrms_mobile/features/approvals/presentation/approvals_screen.dart';
import 'package:businz_hrms_mobile/features/auth/application/auth_controller.dart';
import 'package:businz_hrms_mobile/features/shared/data/hrms_repository.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

class _FakeSessionStore implements SecureSessionStore {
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

class _StaticAuth extends AuthController {
  _StaticAuth(this._user);
  final AppUser _user;
  @override
  Future<AppUser?> build() async => _user;
}

const _ceoUser = AppUser(
  id: 'u-ceo',
  employeeId: 'VRM-001',
  name: 'Velmurugan M',
  email: 'vel@vrm.in',
  role: 'CEO',
  department: 'Executive',
  designation: 'CEO',
);

void main() {
  testWidgets(
      'ApprovalsScreen displays real leaveType, calls PATCH /leaves/:id/decision on Approve, and removes approved card',
      (tester) async {
    final leaves = <Map<String, dynamic>>[
      {
        'id': 'b8ccddac-06e9-43e6-a08a-8f19745337e3',
        'employeeId': 'VRM-036',
        'employeeName': 'Purushothaman M',
        'leaveType': 'Earned Leave (EL)',
        'startDate': '2026-12-21',
        'endDate': '2026-12-25',
        'daysCount': 5,
        'reason': 'Going to Sabarimala',
        'status': 'Pending',
      },
    ];
    var patchCalls = 0;
    Map<String, dynamic>? lastPatchBody;

    final mockHttp = MockClient((req) async {
      final path = req.url.path;
      if (req.method == 'PATCH' &&
          path.endsWith('/leaves/b8ccddac-06e9-43e6-a08a-8f19745337e3/decision')) {
        patchCalls++;
        lastPatchBody = jsonDecode(req.body) as Map<String, dynamic>;
        leaves[0]['status'] = lastPatchBody!['decision'];
        leaves[0]['approvedBy'] = 'Velmurugan M (CEO)';
        return http.Response(
          jsonEncode({'success': true, 'data': leaves[0]}),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      if (req.method == 'GET' && path.endsWith('/leaves')) {
        return http.Response(
          jsonEncode({'success': true, 'data': leaves}),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      return http.Response(
        jsonEncode({'success': true, 'data': []}),
        200,
        headers: {'content-type': 'application/json'},
      );
    });

    final repo = HrmsRepository(
      ApiClient(
        sessionStore: _FakeSessionStore(),
        httpClient: mockHttp,
        baseUrl: 'https://hrms.businz.com/api/v1',
      ),
    );

    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          authControllerProvider.overrideWith(() => _StaticAuth(_ceoUser)),
          hrmsRepositoryProvider.overrideWithValue(repo),
        ],
        child: const MaterialApp(
          home: Scaffold(body: ApprovalsScreen()),
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('1 Pending Approvals'), findsOneWidget);
    expect(find.text('Purushothaman M'), findsOneWidget);
    expect(find.textContaining('Earned Leave (EL)'), findsOneWidget);

    await tester.tap(find.text('Approve'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));

    expect(patchCalls, 1);
    expect(lastPatchBody?['decision'], 'Approved');
    expect(find.text('All Caught Up'), findsOneWidget);
    expect(find.text('Zero pending approvals'), findsOneWidget);
    expect(find.text('Leave request approved.'), findsOneWidget);
    await tester.pumpAndSettle();
  });

  test('decideShiftRequest updates both shift_requests_vps_data and shift_requests_data',
      () async {
    final patchedKeys = <String>[];

    final mockHttp = MockClient((req) async {
      final path = req.url.path;
      final body = req.body.isNotEmpty
          ? jsonDecode(req.body) as Map<String, dynamic>
          : <String, dynamic>{};

      if (path.endsWith('/data-gateway/proxy')) {
        final resource = (body['path'] ?? '').toString();
        final method = (body['method'] ?? 'GET').toString().toUpperCase();
        if (method == 'GET' && resource.contains('company_settings')) {
          return http.Response(
            jsonEncode({
              'success': true,
              'data': [
                {
                  'setting_key': 'shift_requests_vps_data',
                  'setting_val': [
                    {'id': 'sr-1', 'status': 'Pending'},
                  ],
                },
                {
                  'setting_key': 'shift_requests_data',
                  'setting_val': [
                    {'id': 'sr-1', 'status': 'Pending'},
                  ],
                },
              ],
            }),
            200,
            headers: {'content-type': 'application/json'},
          );
        }
        if (method == 'PATCH' && resource.contains('setting_key=eq.')) {
          patchedKeys.add(resource.split('setting_key=eq.').last);
        }
        return http.Response(
          jsonEncode({'success': true, 'data': []}),
          200,
          headers: {'content-type': 'application/json'},
        );
      }
      return http.Response(
        jsonEncode({'success': true, 'data': []}),
        200,
        headers: {'content-type': 'application/json'},
      );
    });

    final repo = HrmsRepository(
      ApiClient(
        sessionStore: _FakeSessionStore(),
        httpClient: mockHttp,
        baseUrl: 'https://hrms.businz.com/api/v1',
      ),
    );

    await repo.decideShiftRequest(
      requestId: 'sr-1',
      status: 'Approved',
      decidedBy: 'Velmurugan M',
    );

    expect(
      patchedKeys,
      containsAll(['shift_requests_vps_data', 'shift_requests_data']),
    );
  });
}
