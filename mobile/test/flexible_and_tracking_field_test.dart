import 'dart:async';
import 'dart:convert';

import 'package:businz_hrms_mobile/core/models/app_user.dart';
import 'package:businz_hrms_mobile/core/network/api_client.dart';
import 'package:businz_hrms_mobile/core/storage/secure_session_store.dart';
import 'package:businz_hrms_mobile/features/shared/data/hrms_repository.dart';
import 'package:businz_hrms_mobile/features/tracking/application/duty_tracking_controller.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:geolocator/geolocator.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

class _InMemoryStore implements SecureSessionStore {
  final Map<String, String> _values = {};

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

Position _pos(
  double lat,
  double lng, {
  double accuracy = 12,
  DateTime? timestamp,
}) {
  return Position(
    latitude: lat,
    longitude: lng,
    timestamp: timestamp ?? DateTime.now().toUtc(),
    accuracy: accuracy,
    altitude: 0,
    altitudeAccuracy: 0,
    heading: 0,
    headingAccuracy: 0,
    speed: 8,
    speedAccuracy: 1,
  );
}

void main() {
  group('AppUser Attendance Method Normalization', () {
    test('parses Face Attendance, Biometric, Flexible, and Tracking Field cleanly', () {
      final faceUser = AppUser.fromJson({
        'id': 'u1',
        'employeeId': 'VRM-010',
        'name': 'Office Staff',
        'email': 'office@businz.com',
        'role': 'Employee',
        'attendanceMethod': 'Face Scan',
      });
      expect(faceUser.normalizedAttendanceMethod, 'Face Attendance');
      expect(faceUser.allowAnyValidGps, isFalse);
      expect(faceUser.isTrackingFieldAttendance, isFalse);

      final flexUser = AppUser.fromJson({
        'id': 'u2',
        'employeeId': 'VRM-011',
        'name': 'Flexible Staff',
        'email': 'flex@businz.com',
        'role': 'Employee',
        'attendanceMethod': 'Flexible',
      });
      expect(flexUser.normalizedAttendanceMethod, 'Flexible');
      expect(flexUser.isFlexibleAttendance, isTrue);
      expect(flexUser.allowAnyValidGps, isTrue);
      expect(flexUser.isTrackingFieldAttendance, isFalse);

      final trackUser = AppUser.fromJson({
        'id': 'u3',
        'employeeId': 'VRM-008',
        'name': 'Field Staff',
        'email': 'field@businz.com',
        'role': 'Employee',
        'attendanceMethod': 'Tracking Field',
      });
      expect(trackUser.normalizedAttendanceMethod, 'Tracking Field');
      expect(trackUser.isTrackingFieldAttendance, isTrue);
      expect(trackUser.allowAnyValidGps, isTrue);
    });
  });

  group('DutyTrackingController Lifecycle & GPS Filtering', () {
    test('starts on Tracking Field Punch In, filters jumps/null-island, reports gaps truthfully, and stops on Punch Out', () async {
      final uploadedPoints = <Map<String, dynamic>>[];
      final gapCalls = <Map<String, dynamic>>[];

      final mockHttp = MockClient((req) async {
        if (req.url.path.endsWith('/tracking/points')) {
          final body = jsonDecode(req.body) as List;
          uploadedPoints.addAll(
            body.map((e) => Map<String, dynamic>.from(e as Map)),
          );
          return http.Response(
            jsonEncode({
              'success': true,
              'data': {'added': body.length, 'accepted': body.length, 'totalKm': 1.25},
            }),
            200,
            headers: {'content-type': 'application/json'},
          );
        }
        if (req.url.path.contains('/gap')) {
          gapCalls.add(Map<String, dynamic>.from(jsonDecode(req.body) as Map));
          return http.Response(
            jsonEncode({'success': true, 'data': {'gpsStatus': 'GPS Interrupted'}}),
            200,
            headers: {'content-type': 'application/json'},
          );
        }
        return http.Response(
          jsonEncode({'success': true, 'data': {}}),
          200,
          headers: {'content-type': 'application/json'},
        );
      });

      final repo = HrmsRepository(
        ApiClient(
          sessionStore: _InMemoryStore(),
          httpClient: mockHttp,
          baseUrl: 'https://hrms.businz.com/api/v1',
        ),
      );
      final streamCtrl = StreamController<Position>.broadcast();
      final controller = DutyTrackingController(
        repository: repo,
        secureStore: _InMemoryStore(),
        positionStreamFactory: (_) => streamCtrl.stream,
      );

      // 1. Flexible employee MUST NOT start tracking when unauthorized
      await controller.startForTrackingFieldDuty(
        tripId: 'trip-flex-blocked',
        employeeId: 'VRM-011',
        isTrackingAuthorized: false,
      );
      expect(controller.state.isActivelyCollecting, isFalse);
      expect(controller.state.activeTripId, isNull);

      // 2. Tracking Field employee starts tracking with canonical server tripId
      await controller.startForTrackingFieldDuty(
        tripId: 'trip-track-001',
        employeeId: 'VRM-008',
        isTrackingAuthorized: true,
      );
      expect(controller.state.isActivelyCollecting, isTrue);
      expect(controller.state.activeTripId, 'trip-track-001');

      final t0 = DateTime.now().toUtc();
      // Valid first point
      streamCtrl.add(_pos(13.1647, 80.2086, accuracy: 12, timestamp: t0));
      // Null island -> rejected locally
      streamCtrl.add(_pos(0.0, 0.0, accuracy: 10, timestamp: t0.add(const Duration(seconds: 15))));
      // Low accuracy (>100m) -> rejected locally
      streamCtrl.add(_pos(13.1660, 80.2086, accuracy: 180, timestamp: t0.add(const Duration(seconds: 30))));
      // Impossible 90 km teleport -> rejected locally
      streamCtrl.add(_pos(14.0000, 80.2086, accuracy: 10, timestamp: t0.add(const Duration(seconds: 40))));
      // Valid second point (~700m north in 60s)
      streamCtrl.add(_pos(13.1710, 80.2086, accuracy: 10, timestamp: t0.add(const Duration(seconds: 60))));

      await Future<void>.delayed(const Duration(milliseconds: 80));
      expect(uploadedPoints.length, 2);
      expect(controller.state.totalKm, 1.25);

      // 3. GPS interrupted -> truthfully marks isActivelyCollecting = false & reports gap (no fake points)
      streamCtrl.addError(Exception('GPS disabled by user'));
      await Future<void>.delayed(const Duration(milliseconds: 50));
      expect(controller.state.isActivelyCollecting, isFalse);
      expect(controller.state.isInterrupted, isTrue);
      expect(gapCalls.length, 1);
      expect(uploadedPoints.length, 2);

      // 4. Punch Out stops tracking completely — further GPS emissions MUST NOT upload
      await controller.stopForPunchOut(finalTotalKm: 1.25);
      expect(controller.state.isActivelyCollecting, isFalse);
      expect(controller.state.activeTripId, isNull);

      streamCtrl.add(_pos(13.1800, 80.2086, accuracy: 10, timestamp: t0.add(const Duration(minutes: 5))));
      await Future<void>.delayed(const Duration(milliseconds: 50));
      expect(uploadedPoints.length, 2);

      await streamCtrl.close();
      controller.dispose();
    });
  });
}
