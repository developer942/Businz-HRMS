import 'dart:convert';
import 'dart:typed_data';

import 'package:businz_hrms_mobile/app/providers.dart';
import 'package:businz_hrms_mobile/core/models/app_user.dart';
import 'package:businz_hrms_mobile/core/network/api_client.dart';
import 'package:businz_hrms_mobile/core/storage/secure_session_store.dart';
import 'package:businz_hrms_mobile/features/attendance_log/presentation/attendance_log_screen.dart';
import 'package:businz_hrms_mobile/features/auth/application/auth_controller.dart';
import 'package:businz_hrms_mobile/features/auth/data/auth_repository.dart';
import 'package:businz_hrms_mobile/features/profile/presentation/profile_settings_screen.dart';
import 'package:businz_hrms_mobile/features/shared/data/hrms_repository.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

final Uint8List _tinyPng = base64Decode(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
);

class _MemStore implements SecureSessionStore {
  Map<String, dynamic>? savedUser;

  @override
  Future<String?> readAccessToken() async => 'test-jwt';
  @override
  Future<String?> readRefreshToken() async => null;
  @override
  Future<String?> readProtectedValue(String key) async => null;
  @override
  Future<void> writeProtectedValue(String key, String value) async {}
  @override
  Future<void> deleteProtectedValue(String key) async {}
  @override
  Future<Map<String, dynamic>?> readUser() async => savedUser;
  @override
  Future<void> save({
    required String accessToken,
    String? refreshToken,
    required Map<String, dynamic> user,
  }) async {
    savedUser = Map<String, dynamic>.from(user);
  }

  @override
  Future<void> clear() async => savedUser = null;
}

class _LiveAuthController extends AuthController {
  _LiveAuthController(this._initial);
  final AppUser _initial;

  @override
  Future<AppUser?> build() async => _initial;
}

class _AttendanceStubRepo extends HrmsRepository {
  _AttendanceStubRepo(this._rows) : super(ApiClient(sessionStore: _MemStore()));
  final List<Map<String, dynamic>> _rows;

  @override
  Future<List<Map<String, dynamic>>> attendance({
    String? employeeId,
    String? date,
    String? status,
  }) async =>
      _rows;
}

void main() {
  testWidgets(
    'Attendance Log replaces Logs & Half/Abs with Present, Absent, Late, Half Day in exact order',
    (tester) async {
      tester.view.physicalSize = const Size(360, 780);
      tester.view.devicePixelRatio = 1.0;
      addTearDown(() {
        tester.view.resetPhysicalSize();
        tester.view.resetDevicePixelRatio();
      });

      final now = DateTime.now();
      final ym = '${now.year}-${now.month.toString().padLeft(2, '0')}';

      final rows = <Map<String, dynamic>>[
        {'id': 'a1', 'employeeId': 'VRM-027', 'date': '$ym-01', 'status': 'Present'},
        {'id': 'a2', 'employeeId': 'VRM-027', 'date': '$ym-02', 'status': 'Present'},
        {'id': 'a3', 'employeeId': 'VRM-027', 'date': '$ym-03', 'status': 'Present'},
        {'id': 'a4', 'employeeId': 'VRM-027', 'date': '$ym-04', 'status': 'Absent'},
        {'id': 'a5', 'employeeId': 'VRM-027', 'date': '$ym-05', 'status': 'Absent'},
        {'id': 'a6', 'employeeId': 'VRM-027', 'date': '$ym-06', 'status': 'Late'},
        {'id': 'a7', 'employeeId': 'VRM-027', 'date': '$ym-07', 'status': 'Half Day'},
      ];

      const emp = AppUser(
        id: 'u-27',
        employeeId: 'VRM-027',
        name: 'Ahilesh K',
        email: 'ahilesh@vrm.local',
        role: 'Employee',
        department: 'DEVELOPER',
        designation: 'JUNIOR',
      );

      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            authControllerProvider.overrideWith(() => _LiveAuthController(emp)),
            hrmsRepositoryProvider.overrideWithValue(_AttendanceStubRepo(rows)),
          ],
          child: const MaterialApp(home: Scaffold(body: AttendanceLogScreen())),
        ),
      );
      await tester.pumpAndSettle();

      // Old labels removed
      expect(find.text('Logs'), findsNothing);
      expect(find.text('Half/Abs'), findsNothing);

      // Summary counts visible
      expect(find.text('3'), findsOneWidget);
      expect(find.text('2'), findsOneWidget);
      expect(find.text('1'), findsNWidgets(2)); // Late=1, Half Day=1

      // Verify Present, Absent, Late, Half Day left-to-right order in summary strip
      final presentX = tester.getTopLeft(find.text('Present').first).dx;
      final absentX = tester.getTopLeft(find.text('Absent').first).dx;
      final lateX = tester.getTopLeft(find.text('Late').first).dx;
      final halfDayX = tester.getTopLeft(find.text('Half Day').first).dx;

      expect(presentX, lessThan(absentX));
      expect(absentX, lessThan(lateX));
      expect(lateX, lessThan(halfDayX));
    },
  );

  testWidgets(
    'Profile & Settings uploads employee photo to PUT /auth/me/avatar and supports removing it',
    (tester) async {
      final avatarPutPayloads = <Map<String, dynamic>>[];

      final mockClient = MockClient((req) async {
        if (req.url.path.endsWith('/auth/me/avatar') && req.method == 'PUT') {
          final body = jsonDecode(req.body) as Map<String, dynamic>;
          avatarPutPayloads.add(body);
          return http.Response(
            jsonEncode({
              'success': true,
              'data': {
                'avatarUrl': body['avatarUrl'],
                'avatar': body['avatarUrl'],
              },
            }),
            200,
          );
        }
        return http.Response(jsonEncode({'success': true, 'data': []}), 200);
      });

      final store = _MemStore();
      const emp = AppUser(
        id: 'u-27',
        employeeId: 'VRM-027',
        name: 'Ahilesh K',
        email: 'ahilesh@vrm.local',
        role: 'Employee',
        department: 'DEVELOPER',
        designation: 'JUNIOR',
      );
      store.savedUser = emp.toJson();

      final api = ApiClient(
        baseUrl: 'https://test.businz.local/api/v1',
        sessionStore: store,
        httpClient: mockClient,
      );

      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            secureStoreProvider.overrideWithValue(store),
            apiClientProvider.overrideWithValue(api),
            authRepositoryProvider.overrideWithValue(AuthRepository(api, store)),
            hrmsRepositoryProvider.overrideWithValue(HrmsRepository(api)),
            authControllerProvider.overrideWith(() => _LiveAuthController(emp)),
          ],
          child: MaterialApp(
            home: Scaffold(
              body: ProfileSettingsScreen(
                imagePickerOverride: (_) async =>
                    (bytes: _tinyPng, mimeType: 'image/png'),
              ),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('AK'), findsOneWidget);
      expect(find.text('Upload photo'), findsOneWidget);

      // Tap avatar -> pick Gallery -> uploads to PUT /auth/me/avatar
      await tester.tap(find.byKey(const Key('profile_avatar_upload_btn')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('profile_avatar_gallery_btn')));
      await tester.pumpAndSettle();

      expect(avatarPutPayloads.length, 1);
      expect(
        avatarPutPayloads.first['avatarUrl'],
        startsWith('data:image/png;base64,'),
      );
      expect(find.text('Change photo'), findsOneWidget);
      expect(store.savedUser?['avatarUrl'], startsWith('data:image/png;base64,'));

      // Tap avatar again -> Remove Photo
      await tester.tap(find.byKey(const Key('profile_avatar_upload_btn')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('profile_avatar_remove_btn')));
      await tester.pumpAndSettle();

      expect(avatarPutPayloads.length, 2);
      expect(avatarPutPayloads.last['avatarUrl'], isNull);
      expect(find.text('Upload photo'), findsOneWidget);
      expect(store.savedUser?.containsKey('avatarUrl'), isFalse);
    },
  );
}
