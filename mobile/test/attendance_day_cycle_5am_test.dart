import 'dart:async';
import 'dart:convert';

import 'package:businz_hrms_mobile/app/providers.dart';
import 'package:businz_hrms_mobile/core/models/app_user.dart';
import 'package:businz_hrms_mobile/core/models/permission_matrix.dart';
import 'package:businz_hrms_mobile/core/network/api_client.dart';
import 'package:businz_hrms_mobile/core/storage/secure_session_store.dart';
import 'package:businz_hrms_mobile/core/utils/attendance_day_engine.dart';
import 'package:businz_hrms_mobile/features/auth/application/auth_controller.dart';
import 'package:businz_hrms_mobile/features/dashboard/presentation/dashboard_screen.dart';
import 'package:businz_hrms_mobile/features/shared/data/hrms_repository.dart';
import 'package:businz_hrms_mobile/features/tracking/application/duty_tracking_controller.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:geolocator/geolocator.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

class _MemStore implements SecureSessionStore {
  final Map<String, String> _values = {};
  @override
  Future<String?> readAccessToken() async => 'test-token';
  @override
  Future<String?> readRefreshToken() async => null;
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

class _StaticAuth extends AuthController {
  _StaticAuth(this._user);
  final AppUser _user;
  @override
  Future<AppUser?> build() async => _user;
}

class _ShiftHeroTestRepo extends HrmsRepository {
  _ShiftHeroTestRepo(this._shiftStatusPayload)
      : super(ApiClient(sessionStore: _MemStore()));

  final Map<String, dynamic> _shiftStatusPayload;

  @override
  Future<List<Map<String, dynamic>>> leaves({String? employeeId}) async =>
      const [];
  @override
  Future<List<Map<String, dynamic>>> tasks() async => const [];
  @override
  Future<Map<String, dynamic>> shiftStatus(String employeeId) async =>
      _shiftStatusPayload;
  @override
  Future<Map<String, dynamic>> leaveBalances(String employeeId) async =>
      const {'totalPaidRemaining': 10};
  @override
  Future<List<Map<String, dynamic>>> attendance({
    String? employeeId,
    String? date,
  }) async =>
      const [];
  @override
  Future<List<Map<String, dynamic>>> attendanceRecordsForOvertime() async =>
      const [];
  @override
  Future<List<Map<String, dynamic>>> overtimeRecords() async => const [];
  @override
  Future<
      ({
        List<Map<String, dynamic>> employees,
        List<Map<String, dynamic>> shifts,
        List<Map<String, dynamic>> shiftAssignments,
        List<Map<String, dynamic>> departmentOtPolicies,
        List<Map<String, dynamic>> employeeOtPolicies,
        Map<String, dynamic>? overtimePolicy,
        Map<String, dynamic>? payrollConfig,
        List<Map<String, dynamic>> settingsOtRequests,
      })> overtimePolicyContext() async => (
        employees: const <Map<String, dynamic>>[],
        shifts: const <Map<String, dynamic>>[],
        shiftAssignments: const <Map<String, dynamic>>[],
        departmentOtPolicies: const <Map<String, dynamic>>[],
        employeeOtPolicies: const <Map<String, dynamic>>[],
        overtimePolicy: null,
        payrollConfig: null,
        settingsOtRequests: const <Map<String, dynamic>>[],
      );
}

Position _gpsPos(double lat, double lng) => Position(
      latitude: lat,
      longitude: lng,
      timestamp: DateTime.now().toUtc(),
      accuracy: 10,
      altitude: 0,
      altitudeAccuracy: 0,
      heading: 0,
      headingAccuracy: 0,
      speed: 5,
      speedAccuracy: 1,
    );

void main() {
  group('AttendanceDayEngine — 05:00 AM Asia/Kolkata Cycle', () {
    test('keeps 11:59 PM, 12:30 AM, 01:00 AM, 02:00 AM, and 04:59 AM linked to 05 Dec', () {
      // IST = UTC + 05:30
      final cases = <DateTime>[
        DateTime.utc(2026, 12, 5, 18, 29), // 05 Dec 23:59 IST
        DateTime.utc(2026, 12, 5, 19, 00), // 06 Dec 00:30 IST
        DateTime.utc(2026, 12, 5, 19, 30), // 06 Dec 01:00 IST
        DateTime.utc(2026, 12, 5, 20, 30), // 06 Dec 02:00 IST
        DateTime.utc(2026, 12, 5, 23, 29), // 06 Dec 04:59 IST
      ];
      for (final instant in cases) {
        final win = AttendanceDayEngine.resolveWindow(instant);
        expect(win.attendanceDate, '2026-12-05');
        expect(win.dayStartTime, '05:00');
      }
    });

    test('rolls over strictly at 05:00 AM IST to 06 Dec (and stays 06 Dec at 06:00 AM / 07:00 AM)', () {
      final at5Am = DateTime.utc(2026, 12, 5, 23, 30); // 06 Dec 05:00 IST
      final at6Am = DateTime.utc(2026, 12, 6, 0, 30); // 06 Dec 06:00 IST
      final at7Am = DateTime.utc(2026, 12, 6, 1, 30); // 06 Dec 07:00 IST

      expect(AttendanceDayEngine.resolveWindow(at5Am).attendanceDate, '2026-12-06');
      expect(AttendanceDayEngine.resolveWindow(at6Am).attendanceDate, '2026-12-06');
      expect(AttendanceDayEngine.resolveWindow(at7Am).attendanceDate, '2026-12-06');
    });

    test('supports configurable attendance day start time', () {
      final at430Am = DateTime.utc(2026, 12, 5, 23, 00); // 06 Dec 04:30 IST
      expect(
        AttendanceDayEngine.resolveWindow(at430Am, dayStartTime: '05:00').attendanceDate,
        '2026-12-05',
      );
      expect(
        AttendanceDayEngine.resolveWindow(at430Am, dayStartTime: '04:00').attendanceDate,
        '2026-12-06',
      );
    });

    test('detects server tracking session expiration errors so mobile GPS stops immediately', () {
      expect(
        AttendanceDayEngine.isSessionExpiredTrackingError(
          Exception('HTTP 409: TRACKING_SESSION_EXPIRED — Attendance session expired at day cutoff'),
        ),
        isTrue,
      );
      expect(
        AttendanceDayEngine.isSessionExpiredTrackingError(
          Exception('Auto Closed (Missing Punch Out)'),
        ),
        isTrue,
      );
      expect(
        AttendanceDayEngine.isSessionExpiredTrackingError(
          Exception('SocketException: Failed host lookup'),
        ),
        isFalse,
      );
    });
  });

  group('DutyTrackingController — 05:00 AM Session Expiration Stop', () {
    test('automatically stops GPS tracking & clears queue on HTTP 409 TRACKING_SESSION_EXPIRED', () async {
      final store = _MemStore();
      final mockHttp = MockClient((req) async {
        if (req.url.path.endsWith('/tracking/points')) {
          return http.Response(
            jsonEncode({
              'success': false,
              'error': {
                'code': 'TRACKING_SESSION_EXPIRED',
                'message': 'Attendance session expired at day cutoff. GPS tracking has been stopped automatically.',
              },
            }),
            409,
            headers: {'content-type': 'application/json'},
          );
        }
        return http.Response(jsonEncode({'success': true, 'data': {}}), 200);
      });

      final repo = HrmsRepository(
        ApiClient(
          sessionStore: store,
          httpClient: mockHttp,
          baseUrl: 'https://hrms.businz.com/api/v1',
        ),
      );
      final streamCtrl = StreamController<Position>.broadcast();
      final controller = DutyTrackingController(
        repository: repo,
        secureStore: store,
        positionStreamFactory: (_) => streamCtrl.stream,
      );

      await controller.startForTrackingFieldDuty(
        tripId: 'trip-expired-at-5am',
        employeeId: 'VRM-008',
        isTrackingAuthorized: true,
      );
      expect(controller.state.isActivelyCollecting, isTrue);

      // Push a GPS coordinate after 05:00 AM expiration -> server rejects with 409 -> controller stops cleanly!
      streamCtrl.add(_gpsPos(13.1710, 80.2086));
      await Future<void>.delayed(const Duration(milliseconds: 120));

      expect(controller.state.isActivelyCollecting, isFalse);
      expect(controller.state.activeTripId, isNull);
      await streamCtrl.close();
      controller.dispose();
    });
  });

  group('Mobile Dashboard Button Consistency (02:00 AM Active vs 06:00 AM After Miss Punch Out)', () {
    const empUser = AppUser(
      id: 'u-27',
      employeeId: 'VRM-027',
      name: 'Ahilesh K',
      email: 'ahilesh@businz.com',
      role: 'Employee',
      department: 'Production',
      designation: 'Engineer',
    );

    testWidgets('shows Tap to Punch Out during extended 02:00 AM session (05 Dec)', (tester) async {
      final repo = _ShiftHeroTestRepo(const {
        'state': 'CHECKED_IN',
        'canCheckIn': false,
        'canCheckOut': true,
        'shiftDate': '2026-12-05',
        'assignedShift': {'shiftName': 'General Day Shift', 'startTime': '09:00', 'endTime': '18:00'},
        'activeAttendance': {
          'id': 'att-05',
          'date': '2026-12-05',
          'checkIn': '09:00 AM',
          'checkOut': null,
          'status': 'Present',
        },
      });

      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            authControllerProvider.overrideWith(() => _StaticAuth(empUser)),
            hrmsRepositoryProvider.overrideWithValue(repo),
            permissionProvider.overrideWith((_) async => PermissionMatrix.fallback('Employee')),
            unreadNotificationCountProvider.overrideWith((_) async => 0),
          ],
          child: MaterialApp(
            home: Scaffold(body: DashboardScreen(onNavigateTab: (_) {})),
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.textContaining('Tap to Punch Out', findRichText: true), findsOneWidget);
      expect(find.textContaining('Tap to Punch In', findRichText: true), findsNothing);
    });

    testWidgets('shows Punch In (NOT previous Punch Out) at 06:00 AM after 05:00 AM Miss Punch Out', (tester) async {
      final repo = _ShiftHeroTestRepo(const {
        'state': 'CHECK_IN_AVAILABLE',
        'canCheckIn': true,
        'canCheckOut': false,
        'shiftDate': '2026-12-06',
        'assignedShift': {'shiftName': 'General Day Shift', 'startTime': '09:00', 'endTime': '18:00'},
        'activeAttendance': {
          'id': 'att-05-expired',
          'date': '2026-12-05',
          'checkIn': '09:00 AM',
          'checkOut': null,
          'status': 'Missing Punch',
        },
      });

      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            authControllerProvider.overrideWith(() => _StaticAuth(empUser)),
            hrmsRepositoryProvider.overrideWithValue(repo),
            permissionProvider.overrideWith((_) async => PermissionMatrix.fallback('Employee')),
            unreadNotificationCountProvider.overrideWith((_) async => 0),
          ],
          child: MaterialApp(
            home: Scaffold(body: DashboardScreen(onNavigateTab: (_) {})),
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.textContaining('Tap to Punch In', findRichText: true), findsOneWidget);
      expect(find.textContaining('Tap to Punch Out', findRichText: true), findsNothing);
    });
  });
}
