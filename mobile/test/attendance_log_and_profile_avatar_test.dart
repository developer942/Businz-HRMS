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
  _AttendanceStubRepo(
    this._rows, {
    List<Map<String, dynamic>> holidays = const [],
    List<Map<String, dynamic>> weeklySchedules = const [],
    Map<String, dynamic> selfProfile = const {},
  })  : _holidays = holidays,
        _weeklySchedules = weeklySchedules,
        _selfProfile = selfProfile,
        super(ApiClient(sessionStore: _MemStore()));

  final List<Map<String, dynamic>> _rows;
  final List<Map<String, dynamic>> _holidays;
  final List<Map<String, dynamic>> _weeklySchedules;
  final Map<String, dynamic> _selfProfile;

  @override
  Future<List<Map<String, dynamic>>> attendance({
    String? employeeId,
    String? date,
    String? status,
  }) async =>
      _rows;

  @override
  Future<List<Map<String, dynamic>>> holidays() async => _holidays;

  @override
  Future<List<Map<String, dynamic>>> weeklySchedules() async =>
      _weeklySchedules;

  @override
  Future<Map<String, dynamic>> employee(String id) async => _selfProfile;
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

  test(
    'mergeAttendanceWithCalendarDays fills missing Holiday (including multi-day) & Week Off days in descending order without duplicating worked days',
    () {
      // December 2026: Sundays are 6, 13, 20, 27. Today = 18 Dec 2026.
      // Employee worked on Dec 1..5, Dec 7..12, Dec 14..18, and worked Sunday Dec 6!
      // Missing days up to Dec 18:
      //   - Dec 10 & Dec 11 (2-day company holiday, wait: if Dec 10 has no punch, Dec 10 = Holiday!)
      //   - Dec 13 (Sunday Week Off)
      //   - Dec 25 (Christmas — upcoming, hidden in All, shown when includeUpcomingHolidays=true)
      final records = <Map<String, dynamic>>[
        {'id': 'r1', 'employeeId': 'VRM-027', 'date': '2026-12-06', 'status': 'Present'}, // worked Sunday!
        {'id': 'r2', 'employeeId': 'VRM-027', 'date': '2026-12-12', 'status': 'Present'},
        {'id': 'r3', 'employeeId': 'VRM-027', 'date': '2026-12-14', 'status': 'Present'},
        {'id': 'r4', 'employeeId': 'VRM-027', 'date': '2026-12-18', 'status': 'Present'},
      ];
      final holidays = <Map<String, dynamic>>[
        {
          'id': 'h1',
          'name': 'Company Foundation Day',
          'date': '2026-12-09',
          'daysCount': 2, // Dec 9 & Dec 10
          'type': 'Mandatory',
        },
        {
          'id': 'h2',
          'name': 'Christmas',
          'date': '2026-12-25',
          'daysCount': 1,
          'type': 'Festival',
        },
      ];

      final mergedAll = mergeAttendanceWithCalendarDays(
        monthRecords: records,
        year: 2026,
        month: 12,
        holidays: holidays,
        weeklySchedules: const [
          {'id': 'ws1', 'name': 'Standard', 'offDays': 'Sunday', 'isDefault': true},
        ],
        isManagement: false,
        employeeId: 'VRM-027',
        employeeName: 'Ahilesh K',
        todayOverride: DateTime(2026, 12, 18),
      );

      final byDate = {for (final r in mergedAll) r['date'].toString(): r};
      // Worked Sunday Dec 6 preserved as Present (not replaced or duplicated)
      expect(mergedAll.where((r) => r['date'] == '2026-12-06').length, 1);
      expect(byDate['2026-12-06']?['status'], 'Present');

      // Multi-day holiday Dec 9 & Dec 10 synthesized as Holiday
      expect(byDate['2026-12-09']?['status'], 'Holiday');
      expect(byDate['2026-12-09']?['holidayName'], 'Company Foundation Day');
      expect(byDate['2026-12-10']?['status'], 'Holiday');
      expect(byDate['2026-12-10']?['holidayName'], 'Company Foundation Day');

      // Missing Sunday Dec 13 synthesized as Week Off
      expect(byDate['2026-12-13']?['status'], 'Week Off');
      expect(byDate['2026-12-13']?['dayName'], 'Sunday');

      // Future Dec 20 / Dec 25 / Dec 27 NOT injected in default All view
      expect(byDate.containsKey('2026-12-20'), isFalse);
      expect(byDate.containsKey('2026-12-25'), isFalse);
      expect(byDate.containsKey('2026-12-27'), isFalse);

      // Sorted newest-first: Dec 18 -> Dec 14 -> Dec 13 (Week Off) -> Dec 12 -> Dec 10 (Holiday) -> Dec 9 (Holiday) -> Dec 6 (Present)
      expect(
        mergedAll.map((r) => r['date']).toList(),
        [
          '2026-12-18',
          '2026-12-14',
          '2026-12-13',
          '2026-12-12',
          '2026-12-10',
          '2026-12-09',
          '2026-12-06',
        ],
      );

      // Holiday filter mode includes upcoming Christmas (Dec 25) marked upcoming
      final mergedHolidayFilter = mergeAttendanceWithCalendarDays(
        monthRecords: records,
        year: 2026,
        month: 12,
        holidays: holidays,
        weeklySchedules: const [],
        isManagement: false,
        employeeId: 'VRM-027',
        employeeName: 'Ahilesh K',
        includeUpcomingHolidays: true,
        todayOverride: DateTime(2026, 12, 18),
      );
      final xmas = mergedHolidayFilter.firstWhere((r) => r['date'] == '2026-12-25');
      expect(xmas['status'], 'Holiday');
      expect(xmas['holidayName'], 'Christmas');
      expect(xmas['isUpcoming'], isTrue);
    },
  );

  testWidgets(
    'Attendance Log displays Holiday & Week Off cards and supports Holiday / Week Off filter chips',
    (tester) async {
      tester.view.physicalSize = const Size(390, 844);
      tester.view.devicePixelRatio = 1.0;
      addTearDown(() {
        tester.view.resetPhysicalSize();
        tester.view.resetDevicePixelRatio();
      });

      final now = DateTime.now();
      final ym = '${now.year}-${now.month.toString().padLeft(2, '0')}';

      // Pick a non-Sunday elapsed date in current month (day 1 or 2) for a company holiday
      final d1 = DateTime(now.year, now.month, 1);
      final holidayDay = d1.weekday == DateTime.sunday ? 2 : 1;
      final holidayIso = '$ym-${holidayDay.toString().padLeft(2, '0')}';
      final workDay = holidayDay == 1 ? 2 : 1;
      final workIso = '$ym-${workDay.toString().padLeft(2, '0')}';

      final rows = <Map<String, dynamic>>[
        {'id': 'w1', 'employeeId': 'VRM-027', 'date': workIso, 'status': 'Present'},
      ];
      final holidays = <Map<String, dynamic>>[
        {
          'id': 'hol-1',
          'name': 'Festival Holiday',
          'date': holidayIso,
          'daysCount': 1,
          'type': 'Public Holiday',
        },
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
            hrmsRepositoryProvider.overrideWithValue(
              _AttendanceStubRepo(
                rows,
                holidays: holidays,
                weeklySchedules: const [
                  {'id': 'ws1', 'name': 'Standard', 'offDays': 'Sunday', 'isDefault': true},
                ],
              ),
            ),
          ],
          child: const MaterialApp(home: Scaffold(body: AttendanceLogScreen())),
        ),
      );
      await tester.pumpAndSettle();

      // Holiday & Week Off filter chips exist
      expect(find.widgetWithText(FilterChip, 'Holiday'), findsOneWidget);
      expect(find.widgetWithText(FilterChip, 'Week Off'), findsOneWidget);

      // Summary Present count stays 1 (not inflated by Holiday or Week Off)
      expect(find.text('1'), findsOneWidget);

      // Filter to Holiday -> Festival Holiday card shown and opens clean detail sheet
      final holidayChip = find.widgetWithText(FilterChip, 'Holiday');
      await tester.ensureVisible(holidayChip);
      await tester.tap(holidayChip);
      await tester.pumpAndSettle();
      expect(find.textContaining('Festival Holiday'), findsOneWidget);

      await tester.tap(find.textContaining('Festival Holiday').first);
      await tester.pumpAndSettle();
      expect(find.text('No punch required'), findsOneWidget);
      expect(find.text('Face Attendance Photos'), findsNothing);
      Navigator.of(tester.element(find.text('No punch required'))).pop();
      await tester.pumpAndSettle();

      // Filter to Week Off -> Sunday Weekly Off cards shown
      final weekOffChip = find.widgetWithText(FilterChip, 'Week Off');
      await tester.ensureVisible(weekOffChip);
      await tester.tap(weekOffChip);
      await tester.pumpAndSettle();
      expect(find.textContaining('Scheduled Weekly Off'), findsWidgets);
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
