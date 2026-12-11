import 'dart:async';
import 'dart:convert';
import 'dart:math' as math;

import 'package:businz_hrms_mobile/core/network/api_client.dart';
import 'package:businz_hrms_mobile/core/storage/secure_session_store.dart';
import 'package:businz_hrms_mobile/features/shared/data/hrms_repository.dart';
import 'package:businz_hrms_mobile/features/tracking/application/duty_tracking_controller.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:geolocator/geolocator.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

class _MemoryStore implements SecureSessionStore {
  final Map<String, String> values = {};

  @override
  Future<String?> readAccessToken() async => 'test-token';
  @override
  Future<String?> readRefreshToken() async => 'test-refresh';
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
  Future<Map<String, dynamic>?> readUser() async => null;
  @override
  Future<void> save({
    required String accessToken,
    String? refreshToken,
    required Map<String, dynamic> user,
  }) async {}
  @override
  Future<void> clear() async => values.clear();
}

const double _baseLat = 13.0529766;
const double _baseLng = 80.1543032;

Position _offsetPos(
  double northMeters,
  double eastMeters, {
  double accuracy = 8.0,
  required DateTime timestamp,
  double speed = 1.4,
}) {
  final dLat = northMeters / 111320.0;
  final dLng = eastMeters / (111320.0 * math.cos(_baseLat * math.pi / 180.0));
  return Position(
    latitude: _baseLat + dLat,
    longitude: _baseLng + dLng,
    timestamp: timestamp,
    accuracy: accuracy,
    altitude: 0,
    altitudeAccuracy: 0,
    heading: 0,
    headingAccuracy: 0,
    speed: speed,
    speedAccuracy: 0.5,
  );
}

/// Simulates the authoritative backend `/tracking/points` endpoint with
/// capture-time ordering, ID deduplication, stationary drift suppression,
/// and exact Haversine distance rounding to 2 decimals.
class _SimulatedTrackingServer {
  bool isOffline = false;
  final Map<String, Map<String, dynamic>> storedById = {};
  int uploadRequestsCount = 0;

  void seedPunchInPoint({
    required String tripId,
    required String employeeId,
    required DateTime recordedAt,
  }) {
    storedById['punch-in-1'] = {
      'id': 'punch-in-1',
      'tripId': tripId,
      'employeeId': employeeId,
      'recordedAt': recordedAt.toUtc().toIso8601String(),
      'latitude': _baseLat,
      'longitude': _baseLng,
      'accuracy': 10.0,
      'source': 'face_punch_in',
    };
  }

  Map<String, dynamic> recompute() {
    final ordered = storedById.values.toList()
      ..sort((a, b) => DateTime.parse(a['recordedAt'] as String)
          .compareTo(DateTime.parse(b['recordedAt'] as String)));

    int validFixCount = 0;
    double recordedMeters = 0.0;
    Map<String, dynamic>? prev;
    Map<String, dynamic>? anchor;

    for (final pt in ordered) {
      final acc = (pt['accuracy'] as num?)?.toDouble() ?? 15.0;
      final lat = (pt['latitude'] as num).toDouble();
      final lng = (pt['longitude'] as num).toDouble();
      if (acc > 100.0 || (lat.abs() < 0.0001 && lng.abs() < 0.0001)) continue;

      if (prev == null || anchor == null) {
        validFixCount = 1;
        prev = pt;
        anchor = pt;
        continue;
      }

      final distAnchor = DutyTrackingController.haversineMeters(
        (anchor['latitude'] as num).toDouble(),
        (anchor['longitude'] as num).toDouble(),
        lat,
        lng,
      );
      final minMove = acc > 35 ? 14.0 : 8.0;
      if (distAnchor < minMove) {
        validFixCount++;
        prev = pt;
        continue;
      }

      recordedMeters += distAnchor;
      validFixCount++;
      prev = pt;
      anchor = pt;
    }

    final confirmedKm = ((recordedMeters / 1000.0) * 100.0).round() / 100.0;
    return {
      'validFixCount': validFixCount,
      'distancePending': validFixCount < 2,
      'confirmedKm': confirmedKm,
      'totalKm': confirmedKm,
    };
  }

  HrmsRepository createRepo(_MemoryStore store) {
    final mockHttp = MockClient((req) async {
      if (req.url.path.endsWith('/tracking/points')) {
        uploadRequestsCount++;
        if (isOffline) {
          throw Exception('SocketException: Network unreachable');
        }
        final decoded = jsonDecode(req.body);
        final list = decoded is List ? decoded : [decoded];
        int added = 0;
        final ackIds = <String>[];
        for (final item in list) {
          final m = Map<String, dynamic>.from(item as Map);
          final id = (m['id'] ?? '').toString();
          ackIds.add(id);
          if (!storedById.containsKey(id)) {
            storedById[id] = m;
            added++;
          }
        }
        final summary = recompute();
        return http.Response(
          jsonEncode({
            'success': true,
            'data': {
              'added': added,
              'batchAccepted': list.length,
              'accepted': summary['validFixCount'],
              'validFixCount': summary['validFixCount'],
              'distancePending': summary['distancePending'],
              'totalKm': summary['totalKm'],
              'confirmedKm': summary['confirmedKm'],
              'acknowledgedIds': ackIds,
            },
          }),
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

    return HrmsRepository(
      ApiClient(
        sessionStore: store,
        httpClient: mockHttp,
        baseUrl: 'https://hrms.businz.com/api/v1',
      ),
    );
  }
}

void main() {
  group('Field Duty & GPS Tracking End-to-End Scenarios', () {
    test('stationary start immediately requests a fresh GPS fix and shows +-m accuracy, fix time, and 0.00 km once 2 valid fixes exist', () async {
      final store = _MemoryStore();
      final server = _SimulatedTrackingServer();
      final t0 = DateTime.utc(2026, 12, 11, 4, 18, 6);
      server.seedPunchInPoint(tripId: 'trip-stat-1', employeeId: 'VRM-042', recordedAt: t0);

      final streamCtrl = StreamController<Position>.broadcast();
      final controller = DutyTrackingController(
        repository: server.createRepo(store),
        secureStore: store,
        positionStreamFactory: (_) => streamCtrl.stream,
        currentPositionGetter: (_) async => _offsetPos(
          0.5,
          0.3,
          accuracy: 9.0,
          timestamp: t0.add(const Duration(seconds: 3)),
          speed: 0.0,
        ),
        isLocationServiceEnabled: () async => true,
        checkPermission: () async => LocationPermission.whileInUse,
        requestPermission: () async => LocationPermission.whileInUse,
      );

      await controller.startForTrackingFieldDuty(
        tripId: 'trip-stat-1',
        employeeId: 'VRM-042',
        initialValidFixCount: 1,
        initialDistancePending: true,
        isTrackingAuthorized: true,
      );
      await Future<void>.delayed(const Duration(milliseconds: 80));

      expect(controller.state.isActivelyCollecting, isTrue);
      expect(controller.state.lastAccuracyMeters, 9.0);
      expect(controller.state.accuracyDisplayLabel, '±9 m');
      expect(controller.state.lastFixAt, isNotNull);
      expect(controller.state.pointsUploaded, 2);
      expect(controller.state.distancePending, isFalse);
      expect(controller.state.distanceDisplayLabel, '0.00 km');

      await streamCtrl.close();
      controller.dispose();
    });

    test('surfaces truthful reason and recovery action when GPS is off, permission is missing, or fresh fix times out', () async {
      final store = _MemoryStore();
      final server = _SimulatedTrackingServer();
      final repo = server.createRepo(store);
      final streamCtrl = StreamController<Position>.broadcast();

      var gpsEnabled = false;
      var perm = LocationPermission.denied;
      var timeoutOnce = true;

      final controller = DutyTrackingController(
        repository: repo,
        secureStore: store,
        positionStreamFactory: (_) => streamCtrl.stream,
        isLocationServiceEnabled: () async => gpsEnabled,
        checkPermission: () async => perm,
        requestPermission: () async => perm,
        openLocationSettings: () async => true,
        openAppSettings: () async => true,
        currentPositionGetter: (_) async {
          if (timeoutOnce) {
            timeoutOnce = false;
            throw TimeoutException('GPS lock timed out');
          }
          return _offsetPos(0, 0, accuracy: 11.0, timestamp: DateTime.now().toUtc());
        },
      );

      // Case A: GPS Off
      await controller.startForTrackingFieldDuty(
        tripId: 'trip-rec-1',
        employeeId: 'VRM-042',
        isTrackingAuthorized: true,
      );
      expect(controller.state.isActivelyCollecting, isFalse);
      expect(controller.state.isInterrupted, isTrue);
      expect(controller.state.recoveryAction, TrackingRecoveryAction.enableLocationService);
      expect(controller.state.recoveryAction.buttonLabel, 'Turn On GPS');

      // Case B: GPS On, Permission Denied
      gpsEnabled = true;
      await controller.performRecoveryAction();
      expect(controller.state.isActivelyCollecting, isFalse);
      expect(controller.state.recoveryAction, TrackingRecoveryAction.requestLocationPermission);
      expect(controller.state.recoveryAction.buttonLabel, 'Allow Location');

      // Case C: Permission Denied Forever -> Open App Settings
      perm = LocationPermission.deniedForever;
      await controller.performRecoveryAction();
      expect(controller.state.recoveryAction, TrackingRecoveryAction.openAppSettings);
      expect(controller.state.recoveryAction.buttonLabel, 'Open App Settings');

      // Case D: Permission Granted, Fresh Fix Times Out -> Retry GPS Fix
      perm = LocationPermission.whileInUse;
      await controller.startForTrackingFieldDuty(
        tripId: 'trip-rec-1',
        employeeId: 'VRM-042',
        isTrackingAuthorized: true,
      );
      await Future<void>.delayed(const Duration(milliseconds: 50));
      expect(controller.state.recoveryAction, TrackingRecoveryAction.retryFix);
      expect(controller.state.statusMessage.toLowerCase(), contains('timed out'));

      // Recovery Retry succeeds and clears action
      await controller.performRecoveryAction();
      await Future<void>.delayed(const Duration(milliseconds: 50));
      expect(controller.state.recoveryAction, TrackingRecoveryAction.none);
      expect(controller.state.lastAccuracyMeters, 11.0);
      expect(controller.state.distanceDisplayLabel, 'Distance pending'); // only 1 fix

      await streamCtrl.close();
      controller.dispose();
    });

    test('measured outdoor walk with 90-degree turn across offline drop, app reopen (same session), single-sync on reconnect, and clean stop', () async {
      final store = _MemoryStore();
      final server = _SimulatedTrackingServer();
      final repo = server.createRepo(store);
      final t0 = DateTime.utc(2026, 12, 11, 5, 0, 0);
      server.seedPunchInPoint(tripId: 'trip-walk-1', employeeId: 'VRM-042', recordedAt: t0);

      final stream1 = StreamController<Position>.broadcast();
      final ctrl1 = DutyTrackingController(
        repository: repo,
        secureStore: store,
        positionStreamFactory: (_) => stream1.stream,
        currentPositionGetter: (_) async => _offsetPos(0, 0, accuracy: 8.0, timestamp: t0.add(const Duration(seconds: 5))),
        isLocationServiceEnabled: () async => true,
        checkPermission: () async => LocationPermission.always,
        requestPermission: () async => LocationPermission.always,
      );

      // Start session online (captures fresh stationary fix #2 -> 0.00 km)
      await ctrl1.startForTrackingFieldDuty(
        tripId: 'trip-walk-1',
        employeeId: 'VRM-042',
        initialValidFixCount: 1,
        initialDistancePending: true,
        isTrackingAuthorized: true,
      );
      await Future<void>.delayed(const Duration(milliseconds: 80));
      expect(ctrl1.state.pointsUploaded, 2);
      expect(ctrl1.state.distanceDisplayLabel, '0.00 km');

      // Go OFFLINE during outdoor walk: 200m North (two 100m fixes) + 90° turn + 150m East
      server.isOffline = true;
      stream1.add(_offsetPos(100, 0, accuracy: 7.0, timestamp: t0.add(const Duration(seconds: 75))));
      await Future<void>.delayed(const Duration(milliseconds: 40));
      stream1.add(_offsetPos(200, 0, accuracy: 6.0, timestamp: t0.add(const Duration(seconds: 145))));
      await Future<void>.delayed(const Duration(milliseconds: 40));
      stream1.add(_offsetPos(200, 150, accuracy: 8.0, timestamp: t0.add(const Duration(seconds: 250))));
      await Future<void>.delayed(const Duration(milliseconds: 60));

      // While offline: accuracy & fix time MUST show immediately, queued = 3,
      // and server-acknowledged pointsUploaded MUST stay at 2 (never count unacked offline points!)
      expect(ctrl1.state.isOffline, isTrue);
      expect(ctrl1.state.accuracyDisplayLabel, '±8 m');
      expect(ctrl1.state.lastFixAt, isNotNull);
      expect(ctrl1.state.queuedOfflineCount, 3);
      expect(ctrl1.state.pointsUploaded, 2);

      // Simulate screen lock / OS process kill & app reopen while STILL offline
      await stream1.close();
      ctrl1.dispose();

      final stream2 = StreamController<Position>.broadcast();
      final ctrl2 = DutyTrackingController(
        repository: repo,
        secureStore: store,
        positionStreamFactory: (_) => stream2.stream,
        currentPositionGetter: (_) async => _offsetPos(200, 150, accuracy: 8.0, timestamp: t0.add(const Duration(seconds: 260))),
        isLocationServiceEnabled: () async => true,
        checkPermission: () async => LocationPermission.always,
        requestPermission: () async => LocationPermission.always,
      );

      final restored = await ctrl2.restorePersistedSession('VRM-042');
      await Future<void>.delayed(const Duration(milliseconds: 60));
      expect(restored, isTrue);
      // MUST preserve exact same session ID and queued offline points
      expect(ctrl2.state.activeTripId, 'trip-walk-1');
      expect(ctrl2.state.pointsUploaded, 2);
      expect(ctrl2.state.queuedOfflineCount, greaterThanOrEqualTo(3));

      // Reconnect network -> flush offline queue ONCE and confirm exact 0.35 km parity with server
      server.isOffline = false;
      final beforeReqs = server.uploadRequestsCount;
      await ctrl2.flushOfflineQueue();
      // Calling flush again must NOT re-send already acknowledged points
      await ctrl2.flushOfflineQueue();

      expect(server.uploadRequestsCount, beforeReqs + 1);
      expect(ctrl2.state.queuedOfflineCount, 0);
      expect(ctrl2.state.isOffline, isFalse);
      expect(ctrl2.state.distancePending, isFalse);
      expect(ctrl2.state.totalKm, 0.35);
      expect(ctrl2.state.distanceDisplayLabel, '0.35 km');
      expect(ctrl2.state.pointsUploaded, server.recompute()['validFixCount']);

      // Stop session -> clears persisted session and stops collecting permanently
      await ctrl2.stopForPunchOut();
      expect(ctrl2.state.hasSession, isFalse);
      expect(ctrl2.state.isActivelyCollecting, isFalse);

      final countAfterStop = server.storedById.length;
      stream2.add(_offsetPos(500, 500, accuracy: 6.0, timestamp: t0.add(const Duration(seconds: 400))));
      await Future<void>.delayed(const Duration(milliseconds: 50));
      expect(server.storedById.length, countAfterStop);

      // Reopen after session ended -> MUST NOT restore ended session
      final restoredAfterEnd = await ctrl2.restorePersistedSession('VRM-042');
      expect(restoredAfterEnd, isFalse);

      await stream2.close();
      ctrl2.dispose();
    });
  });
}
