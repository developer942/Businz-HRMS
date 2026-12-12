import 'dart:async';
import 'dart:convert';
import 'dart:math' as math;

import 'package:businz_hrms_mobile/app/providers.dart';
import 'package:businz_hrms_mobile/core/models/app_user.dart';
import 'package:businz_hrms_mobile/core/network/api_client.dart';
import 'package:businz_hrms_mobile/core/storage/secure_session_store.dart';
import 'package:businz_hrms_mobile/core/theme/app_theme.dart';
import 'package:businz_hrms_mobile/features/auth/application/auth_controller.dart';
import 'package:businz_hrms_mobile/features/auth/data/auth_repository.dart';
import 'package:businz_hrms_mobile/features/shared/data/hrms_repository.dart';
import 'package:businz_hrms_mobile/features/tracking/application/duty_tracking_controller.dart';
import 'package:businz_hrms_mobile/features/tracking/application/live_tracking_map_helpers.dart';
import 'package:businz_hrms_mobile/features/tracking/presentation/live_employee_tracking_map.dart';
import 'package:businz_hrms_mobile/features/tracking/presentation/tracking_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:geolocator/geolocator.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

const double _baseLat = 13.14940;
const double _baseLng = 80.23140;

Position _offsetPos(
  double northMeters,
  double eastMeters, {
  double accuracy = 18.0,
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

class _StubAuthRepo implements AuthRepository {
  _StubAuthRepo(this.user);
  final AppUser user;

  @override
  Future<AppUser?> restore() async => user;
  @override
  Future<AppUser> login(String identifier, String password) async => user;
  @override
  Future<Map<String, dynamic>> otpConfig() async => const {};
  @override
  Future<({int expiresInSeconds, int resendCooldownSeconds})> requestEmailOtp(
          String email) async =>
      (expiresInSeconds: 300, resendCooldownSeconds: 30);
  @override
  Future<AppUser> verifyEmailOtp(String email, String otp) async => user;
  @override
  Future<void> logout() async {}
  @override
  Future<void> changePassword(
      {required String currentPassword, required String newPassword}) async {}
  @override
  Future<void> requestPasswordReset(String identifier) async {}
  @override
  Future<String> verifyResetOtp(String identifier, String otp) async => 'tok';
  @override
  Future<void> resetPassword(String resetToken, String password) async {}
}

/// Authoritative backend/web distance calculation mirror (same rules as
/// `gpsAccuracyEngine.recomputeSessionMetricsFromPoints` on backend & web).
double _computeAuthoritativeWebKm(List<Map<String, dynamic>> points) {
  final ordered = points.toList()
    ..sort((a, b) => DateTime.parse(a['recordedAt'] as String)
        .compareTo(DateTime.parse(b['recordedAt'] as String)));
  double recordedMeters = 0.0;
  Map<String, dynamic>? prev;
  Map<String, dynamic>? anchor;
  for (final pt in ordered) {
    final acc = (pt['accuracy'] as num?)?.toDouble() ?? 15.0;
    final lat = (pt['latitude'] as num).toDouble();
    final lng = (pt['longitude'] as num).toDouble();
    if (acc > 100.0 || !isValidRouteCoordinate(lat, lng)) continue;
    if (prev == null || anchor == null) {
      prev = pt;
      anchor = pt;
      continue;
    }
    final dtSec = DateTime.parse(pt['recordedAt'] as String)
            .difference(DateTime.parse(prev['recordedAt'] as String))
            .inMilliseconds /
        1000.0;
    final distAnchor = routeHaversineMeters(
      (anchor['latitude'] as num).toDouble(),
      (anchor['longitude'] as num).toDouble(),
      lat,
      lng,
    );
    final minMove = acc > 35 ? 14.0 : 8.0;
    if (distAnchor < minMove) {
      prev = pt;
      continue;
    }
    if (isRouteTrackingGap(dtSec < 0 ? 0 : dtSec, distAnchor)) {
      prev = pt;
      anchor = pt;
      continue;
    }
    recordedMeters += distAnchor;
    prev = pt;
    anchor = pt;
  }
  return ((recordedMeters / 1000.0) * 100.0).round() / 100.0;
}

void main() {
  group('Live Tracking Map Helpers (Route Gaps, Address, Staleness)', () {
    test('splits verified route into separate segments wherever GPS data is missing and filters invalid/jump fixes', () {
      final t0 = DateTime.utc(2026, 12, 11, 9, 0, 0);
      final points = <TrackedRoutePoint>[
        // Segment 1: 3 contiguous walking points
        TrackedRoutePoint(
          id: 'p1',
          latitude: _baseLat,
          longitude: _baseLng,
          recordedAt: t0,
          accuracyMeters: 10,
        ),
        TrackedRoutePoint(
          id: 'p2',
          latitude: _baseLat + 50 / 111320.0,
          longitude: _baseLng,
          recordedAt: t0.add(const Duration(seconds: 35)),
          accuracyMeters: 12,
        ),
        // Invalid Null Island + low accuracy (>100m) + rejected flag + teleport jump -> MUST be ignored
        TrackedRoutePoint(
          id: 'bad-null',
          latitude: 0,
          longitude: 0,
          recordedAt: t0.add(const Duration(seconds: 40)),
          accuracyMeters: 8,
        ),
        TrackedRoutePoint(
          id: 'bad-acc',
          latitude: _baseLat + 70 / 111320.0,
          longitude: _baseLng,
          recordedAt: t0.add(const Duration(seconds: 45)),
          accuracyMeters: 160,
        ),
        TrackedRoutePoint(
          id: 'bad-jump',
          latitude: _baseLat + 1.5,
          longitude: _baseLng,
          recordedAt: t0.add(const Duration(seconds: 50)),
          accuracyMeters: 10,
        ),
        TrackedRoutePoint(
          id: 'p3',
          latitude: _baseLat + 100 / 111320.0,
          longitude: _baseLng,
          recordedAt: t0.add(const Duration(seconds: 70)),
          accuracyMeters: 11,
        ),
        // 6-minute missing GPS gap (+400m north) -> MUST break into Segment 2!
        TrackedRoutePoint(
          id: 'p4',
          latitude: _baseLat + 500 / 111320.0,
          longitude: _baseLng,
          recordedAt: t0.add(const Duration(minutes: 7, seconds: 10)),
          accuracyMeters: 9,
        ),
        TrackedRoutePoint(
          id: 'p5',
          latitude: _baseLat + 580 / 111320.0,
          longitude: _baseLng,
          recordedAt: t0.add(const Duration(minutes: 7, seconds: 55)),
          accuracyMeters: 9,
        ),
      ];

      final segments = buildVerifiedRouteSegments(points);
      expect(segments.length, 2);
      expect(segments[0].length, 3);
      expect(segments[1].length, 2);
    });

    test('formats area and city cleanly, falls back to coordinates when lookup fails, and detects stale Last known fixes', () {
      final addr = formatAreaAndCityAddress(
        'Nagappa Industrial Estate, Ward 25, Zone 3, Madhavaram, Chennai, Chennai District, Tamil Nadu, 600066, India',
        latitude: _baseLat,
        longitude: _baseLng,
      );
      expect(addr.headline, 'Nagappa Industrial Estate');
      expect(addr.subtitle, 'Madhavaram, Chennai');
      expect(addr.isCoordinatesFallback, isFalse);

      final fallback = formatAreaAndCityAddress(
        null,
        latitude: 13.15642,
        longitude: 80.23415,
      );
      expect(fallback.headline, '13.15642, 80.23415');
      expect(fallback.isCoordinatesFallback, isTrue);

      final genericFallback = formatAreaAndCityAddress(
        'Regular Field Duty',
        latitude: 13.15642,
        longitude: 80.23415,
      );
      expect(genericFallback.headline, '13.15642, 80.23415');
      expect(genericFallback.isCoordinatesFallback, isTrue);

      final now = DateTime(2026, 12, 11, 15, 45, 0);
      expect(isStaleFix(now.subtract(const Duration(minutes: 5)), now: now), isFalse);
      expect(isStaleFix(now.subtract(const Duration(minutes: 16)), now: now), isTrue);
    });
  });

  group('Employee Field Tracking Live Map Widget & Stream E2E', () {
    testWidgets('shows only signed-in employee session, updates pin/route/address automatically during walk without Refresh, splits route gaps, matches web KM, handles coordinate fallback on 360x640 phone', (tester) async {
      // Simulate a small Android phone screen (360 x 640 logical px)
      tester.view.physicalSize = const Size(360, 640);
      tester.view.devicePixelRatio = 1.0;
      addTearDown(() {
        tester.view.resetPhysicalSize();
        tester.view.resetDevicePixelRatio();
      });

      final signedInUser = AppUser.fromJson({
        'id': 'emp-uuid-042',
        'employeeId': 'VRM-042',
        'name': 'Dhanasekar J',
        'email': 'dhanasekar@businz.com',
        'role': 'Employee',
        'attendanceMethod': 'Tracking Field',
      });

      final store = _MemoryStore();
      final storedServerPoints = <String, Map<String, dynamic>>{};
      final t0 = DateTime.now().toUtc().subtract(const Duration(minutes: 9));
      storedServerPoints['punch-in-1'] = {
        'id': 'punch-in-1',
        'tripId': 'trip-live-42',
        'employeeId': 'VRM-042',
        'recordedAt': t0.toIso8601String(),
        'latitude': _baseLat,
        'longitude': _baseLng,
        'accuracy': 12.0,
        'source': 'face_punch_in',
      };

      var failReverseGeocode = false;
      var pointUploadRequests = 0;
      final mockHttp = MockClient((req) async {
        if (req.url.path.endsWith('/tracking/points')) {
          pointUploadRequests++;
          final decoded = jsonDecode(req.body);
          final list = decoded is List ? decoded : [decoded];
          for (final raw in list) {
            final m = Map<String, dynamic>.from(raw as Map);
            storedServerPoints['${m['id']}'] = m;
          }
          final confirmedKm =
              _computeAuthoritativeWebKm(storedServerPoints.values.toList());
          final validCount = storedServerPoints.length;
          return http.Response(
            jsonEncode({
              'success': true,
              'data': {
                'added': list.length,
                'batchAccepted': list.length,
                'accepted': validCount,
                'validFixCount': validCount,
                'distancePending': validCount < 2,
                'totalKm': confirmedKm,
                'confirmedKm': confirmedKm,
                'acknowledgedIds': list.map((e) => e['id']).toList(),
              },
            }),
            200,
            headers: {'content-type': 'application/json'},
          );
        }
        if (req.url.path.endsWith('/tracking/trips')) {
          return http.Response(
            jsonEncode({
              'success': true,
              'data': [
                {
                  'id': 'trip-other-999',
                  'employeeId': 'VRM-999',
                  'status': 'Active',
                  'customerSiteName': 'Other Employee Duty',
                },
                {
                  'id': 'trip-live-42',
                  'employeeId': 'VRM-042',
                  'status': 'Active',
                  'customerSiteName': 'Regular Field Duty',
                  'startLat': _baseLat,
                  'startLng': _baseLng,
                  'startAddress': 'Nagappa Industrial Estate, Madhavaram, Chennai',
                  'confirmedKm': _computeAuthoritativeWebKm(
                      storedServerPoints.values.toList()),
                  'validFixCount': storedServerPoints.length,
                  'distancePending': storedServerPoints.length < 2,
                  'locationPoints': storedServerPoints.values.toList(),
                },
              ],
            }),
            200,
            headers: {'content-type': 'application/json'},
          );
        }
        if (req.url.path.endsWith('/tracking/assignments')) {
          return http.Response(
            jsonEncode({'success': true, 'data': []}),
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
          sessionStore: store,
          httpClient: mockHttp,
          baseUrl: 'https://hrms.businz.com/api/v1',
        ),
      );

      final gpsStream = StreamController<Position>.broadcast();
      addTearDown(gpsStream.close);
      final controller = DutyTrackingController(
        repository: repo,
        secureStore: store,
        positionStreamFactory: (_) => gpsStream.stream,
        isLocationServiceEnabled: () async => true,
        checkPermission: () async => LocationPermission.always,
        requestPermission: () async => LocationPermission.always,
        reverseGeocode: (lat, lng) async {
          if (failReverseGeocode) return null;
          return 'Nagappa Industrial Estate, Madhavaram, Chennai, Tamil Nadu';
        },
      );

      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            authRepositoryProvider.overrideWithValue(_StubAuthRepo(signedInUser)),
            hrmsRepositoryProvider.overrideWithValue(repo),
            secureStoreProvider.overrideWithValue(store),
            dutyTrackingControllerProvider.overrideWith((_) => controller),
          ],
          child: MaterialApp(
            theme: AppTheme.light(),
            home: const Scaffold(
              body: TrackingScreen(enableMapTiles: false),
            ),
          ),
        ),
      );
      // Allow async auth restore + _restoreActiveSession + hydrateSessionRoute microtasks to settle
      for (var i = 0; i < 6; i++) {
        await tester.pump(const Duration(milliseconds: 40));
      }

      // 1. Strict ownership: should show VRM-042's "Regular Field Duty", NEVER VRM-999's duty
      expect(find.text('Other Employee Duty'), findsNothing);
      expect(find.text('Live Field Tracking Active'), findsOneWidget);
      expect(find.text('Regular Field Duty'), findsOneWidget);

      // 2. Before first real device fix -> shows "Waiting for GPS" below duty title, above GPS details
      expect(find.text('Waiting for GPS'), findsAtLeastNWidgets(1));
      expect(find.byKey(const ValueKey('current_location_section')), findsOneWidget);
      expect(find.byKey(const ValueKey('live_tracking_map_container')), findsOneWidget);
      expect(find.byKey(const ValueKey('punch_in_marker')), findsOneWidget);

      // Verify vertical ordering: Duty Title < Current Location < Live Map < GPS Accuracy
      final dutyY = tester.getTopLeft(find.text('Regular Field Duty')).dy;
      final locY = tester
          .getTopLeft(find.byKey(const ValueKey('current_location_section')))
          .dy;
      final mapY = tester
          .getTopLeft(find.byKey(const ValueKey('live_tracking_map_container')))
          .dy;
      final accY = tester.getTopLeft(find.text('GPS Accuracy')).dy;
      expect(dutyY, lessThan(locY));
      expect(locY, lessThan(mapY));
      expect(mapY, lessThan(accY));

      // 3. Walk via automatic GPS stream WITHOUT tapping Refresh:
      //    200m North (two 100m steps) + 90-degree turn + 150m East = 0.35 km
      final walk1 = _offsetPos(100, 0, accuracy: 18, timestamp: t0.add(const Duration(seconds: 30)));
      final walk2 = _offsetPos(200, 0, accuracy: 16, timestamp: t0.add(const Duration(seconds: 60)));
      final walk3 = _offsetPos(200, 150, accuracy: 20, timestamp: t0.add(const Duration(seconds: 85)));
      gpsStream.add(walk1);
      await tester.pump(const Duration(milliseconds: 60));
      gpsStream.add(walk2);
      await tester.pump(const Duration(milliseconds: 60));
      gpsStream.add(walk3);
      for (var i = 0; i < 6; i++) {
        await tester.pump(const Duration(milliseconds: 50));
      }

      // Verify Current Location shows area & city automatically
      expect(find.text('Nagappa Industrial Estate'), findsOneWidget);
      expect(find.text('Madhavaram, Chennai'), findsOneWidget);
      expect(find.text('±20 m'), findsOneWidget);

      // Verify employee live marker moved to walk3 coordinates and accuracy circle + route polyline rendered
      final liveMarkerFinder = find.byKey(const ValueKey('employee_live_marker'));
      expect(liveMarkerFinder, findsOneWidget);
      final markerLayers = tester.widgetList<MarkerLayer>(find.byType(MarkerLayer)).toList();
      final liveMarker = markerLayers.first.markers
          .firstWhere((m) => m.key == const ValueKey('employee_live_marker'));
      expect(liveMarker.point.latitude, closeTo(walk3.latitude, 1e-6));
      expect(liveMarker.point.longitude, closeTo(walk3.longitude, 1e-6));

      final circleLayers = tester.widgetList<CircleLayer>(find.byType(CircleLayer)).toList();
      expect(circleLayers.first.circles.length, 1);
      expect(circleLayers.first.circles.first.useRadiusInMeter, isTrue);
      expect(circleLayers.first.circles.first.radius, 20.0);

      final polylineLayers = tester.widgetList<PolylineLayer>(find.byType(PolylineLayer)).toList();
      expect(polylineLayers.first.polylines.length, 1);
      expect(polylineLayers.first.polylines.first.points.length, greaterThanOrEqualTo(4));

      // Tap Centre on employee button -> map positioning ONLY (must NOT trigger GPS/API sync)
      final uploadsBeforeRecenter = pointUploadRequests;
      await tester.tap(find.byKey(const ValueKey('center_map_button')));
      await tester.pump();
      expect(pointUploadRequests, uploadsBeforeRecenter);

      // Verify Server Distance matches web dashboard authoritative calculation (0.35 km)
      final expectedWebKm = _computeAuthoritativeWebKm(storedServerPoints.values.toList());
      expect(expectedWebKm, 0.35);
      expect(find.text('0.35 km'), findsOneWidget);

      // Verify ONLY "End Tracking Session" exists below Server Distance;
      // "Refresh GPS Fix Now" and manual sync/retry buttons are completely removed.
      await tester.scrollUntilVisible(
        find.text('End Tracking Session'),
        120,
        scrollable: find.descendant(
          of: find.byType(ListView),
          matching: find.byType(Scrollable),
        ),
      );
      await tester.pump();
      expect(find.text('Server Distance'), findsOneWidget);
      expect(find.text('Refresh GPS Fix Now'), findsNothing);
      expect(find.text('Sync Offline Points & Refresh GPS'), findsNothing);
      expect(find.text('Retry GPS Fix'), findsNothing);
      expect(find.byType(OutlinedButton), findsNothing);
      expect(find.byType(FilledButton), findsOneWidget);
      expect(find.text('End Tracking Session'), findsOneWidget);
      // Confirm tight layout directly below Server Distance (no empty space from removed button)
      final serverDistBottom = tester.getBottomLeft(find.text('Server Distance')).dy;
      final endBtnTop = tester.getTopLeft(find.byType(FilledButton)).dy;
      expect(endBtnTop - serverDistBottom, lessThan(40.0));

      // 4. Reverse geocode fails after moving >= 75m -> falls back to coordinates,
      //    and a 6-minute missing GPS gap (+350m) leaves a visible break in route polylines.
      failReverseGeocode = true;
      final afterGap1 = _offsetPos(550, 150, accuracy: 15, timestamp: t0.add(const Duration(minutes: 7, seconds: 30)));
      final afterGap2 = _offsetPos(630, 150, accuracy: 14, timestamp: t0.add(const Duration(minutes: 8, seconds: 10)));
      gpsStream.add(afterGap1);
      await tester.pump(const Duration(milliseconds: 60));
      gpsStream.add(afterGap2);
      for (var i = 0; i < 6; i++) {
        await tester.pump(const Duration(milliseconds: 50));
      }
      await tester.scrollUntilVisible(
        find.byKey(const ValueKey('current_location_section')),
        -120,
        scrollable: find.descendant(
          of: find.byType(ListView),
          matching: find.byType(Scrollable),
        ),
      );
      await tester.pump();
      expect(find.text(formatCoordinatesPair(afterGap2.latitude, afterGap2.longitude)), findsOneWidget);

      // Verify the 6-minute missing GPS gap split the route into 2 separate polylines
      final splitPolylines = tester.widgetList<PolylineLayer>(find.byType(PolylineLayer)).toList();
      expect(splitPolylines.first.polylines.length, 2);
      // Verify server/web KM parity still matches after the gap (+0.08 km post-gap segment = 0.43 km)
      final expectedPostGapWebKm = _computeAuthoritativeWebKm(storedServerPoints.values.toList());
      expect(expectedPostGapWebKm, 0.43);
      expect(controller.state.totalKm, closeTo(expectedPostGapWebKm, 0.001));

      // Unmount widget tree cleanly — ProviderScope disposes controller (cancelling stream + timers)
      // and TrackingScreen disposes its staleness timer.
      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pump();
    });

    testWidgets('labels an old fix (>15 min) as Last known with its time in CurrentLocationBanner', (tester) async {
      final oldTime = DateTime(2026, 12, 11, 15, 0, 0);
      final now = DateTime(2026, 12, 11, 15, 25, 0);
      final staleState = DutyTrackingState(
        activeTripId: 'trip-stale-1',
        employeeId: 'VRM-042',
        isActivelyCollecting: true,
        lastFixAt: oldTime,
        lastAccuracyMeters: 20,
        lastLatitude: _baseLat,
        lastLongitude: _baseLng,
        currentAddress: 'Nagappa Industrial Estate, Madhavaram, Chennai',
      );

      await tester.pumpWidget(
        MaterialApp(
          theme: AppTheme.light(),
          home: Scaffold(
            body: Padding(
              padding: const EdgeInsets.all(16),
              child: CurrentLocationBanner(dutyState: staleState, now: now),
            ),
          ),
        ),
      );

      expect(find.textContaining('Last known'), findsAtLeastNWidgets(1));
      expect(find.textContaining('03:00:00 PM'), findsAtLeastNWidgets(1));
      expect(find.text('Nagappa Industrial Estate'), findsOneWidget);
    });

    testWidgets('never displays another employee session in TrackingScreen live map', (tester) async {
      final signedInUser = AppUser.fromJson({
        'id': 'emp-uuid-042',
        'employeeId': 'VRM-042',
        'name': 'Dhanasekar J',
        'email': 'dhanasekar@businz.com',
        'role': 'Employee',
        'attendanceMethod': 'Tracking Field',
      });
      final store = _MemoryStore();
      final mockHttp = MockClient((req) async {
        return http.Response(
          jsonEncode({'success': true, 'data': []}),
          200,
          headers: {'content-type': 'application/json'},
        );
      });
      final repo = HrmsRepository(
        ApiClient(
          sessionStore: store,
          httpClient: mockHttp,
          baseUrl: 'https://hrms.businz.com/api/v1',
        ),
      );
      final gpsStream = StreamController<Position>.broadcast();
      addTearDown(gpsStream.close);
      final controller = DutyTrackingController(
        repository: repo,
        secureStore: store,
        positionStreamFactory: (_) => gpsStream.stream,
        isLocationServiceEnabled: () async => true,
        checkPermission: () async => LocationPermission.always,
        requestPermission: () async => LocationPermission.always,
      );
      // Pre-load another employee's session into controller state
      await controller.startForTrackingFieldDuty(
        tripId: 'trip-other-999',
        employeeId: 'VRM-999',
        punchInLatitude: _baseLat,
        punchInLongitude: _baseLng,
        initialCurrentAddress: 'Secret Other Employee Address, Chennai',
        isTrackingAuthorized: true,
      );

      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            authRepositoryProvider.overrideWithValue(_StubAuthRepo(signedInUser)),
            hrmsRepositoryProvider.overrideWithValue(repo),
            secureStoreProvider.overrideWithValue(store),
            dutyTrackingControllerProvider.overrideWith((_) => controller),
          ],
          child: MaterialApp(
            theme: AppTheme.light(),
            home: const Scaffold(
              body: TrackingScreen(enableMapTiles: false),
            ),
          ),
        ),
      );
      for (var i = 0; i < 6; i++) {
        await tester.pump(const Duration(milliseconds: 40));
      }

      expect(find.byKey(const ValueKey('live_tracking_map_container')), findsNothing);
      expect(find.text('Secret Other Employee Address'), findsNothing);
      expect(find.text('Live Field Tracking Active'), findsNothing);

      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pump();
    });
  });

  group('Automatic Tracking Reliability (No Duplicate Subscriptions & Auto-Recovery)', () {
    test('prevents duplicate GPS subscriptions under concurrent starts and app resumes', () async {
      final store = _MemoryStore();
      var streamAttachCount = 0;
      final gpsStream = StreamController<Position>.broadcast();
      final serviceStream = StreamController<ServiceStatus>.broadcast();
      addTearDown(() async {
        await gpsStream.close();
        await serviceStream.close();
      });

      final mockHttp = MockClient((req) async {
        return http.Response(
          jsonEncode({'success': true, 'data': {'validFixCount': 1, 'confirmedKm': 0.0, 'distancePending': true}}),
          200,
          headers: {'content-type': 'application/json'},
        );
      });
      final repo = HrmsRepository(
        ApiClient(
          sessionStore: store,
          httpClient: mockHttp,
          baseUrl: 'https://hrms.businz.com/api/v1',
        ),
      );

      final ctrl = DutyTrackingController(
        repository: repo,
        secureStore: store,
        positionStreamFactory: (_) {
          streamAttachCount++;
          return gpsStream.stream;
        },
        serviceStatusStreamFactory: () => serviceStream.stream,
        isLocationServiceEnabled: () async {
          await Future<void>.delayed(const Duration(milliseconds: 15));
          return true;
        },
        checkPermission: () async => LocationPermission.always,
        requestPermission: () async => LocationPermission.always,
      );
      addTearDown(ctrl.dispose);

      // Fire 3 concurrent starts + app resume at the same time (e.g. HomeShell + TrackingScreen)
      await Future.wait([
        ctrl.startForTrackingFieldDuty(
          tripId: 'trip-dedup-1',
          employeeId: 'VRM-042',
          isTrackingAuthorized: true,
        ),
        ctrl.startForTrackingFieldDuty(
          tripId: 'trip-dedup-1',
          employeeId: 'VRM-042',
          isTrackingAuthorized: true,
        ),
        ctrl.startForTrackingFieldDuty(
          tripId: 'trip-dedup-1',
          employeeId: 'VRM-042',
          isTrackingAuthorized: true,
        ),
        ctrl.onAppResumed(),
      ]);

      expect(streamAttachCount, 1);
      expect(ctrl.hasActiveStream, isTrue);

      await ctrl.stopForPunchOut(flushPending: false);
      expect(ctrl.hasActiveStream, isFalse);
    });

    test('automatically reconnects on GPS service recovery and auto-syncs pending points + Current Location address when internet returns', () async {
      final store = _MemoryStore();
      final storedServerPoints = <String, Map<String, dynamic>>{};
      final t0 = DateTime.now().toUtc().subtract(const Duration(minutes: 4));
      storedServerPoints['punch-in-auto'] = {
        'id': 'punch-in-auto',
        'tripId': 'trip-auto-1',
        'employeeId': 'VRM-042',
        'recordedAt': t0.toIso8601String(),
        'latitude': _baseLat,
        'longitude': _baseLng,
        'accuracy': 10.0,
        'source': 'face_punch_in',
      };

      var gpsEnabled = false;
      var isOffline = false;
      var stationaryTickCalls = 0;
      final gpsStream = StreamController<Position>.broadcast();
      final serviceStream = StreamController<ServiceStatus>.broadcast();
      addTearDown(() async {
        await gpsStream.close();
        await serviceStream.close();
      });

      final mockHttp = MockClient((req) async {
        if (isOffline) {
          throw Exception('SocketException: Network unreachable');
        }
        if (req.url.path.endsWith('/tracking/points')) {
          final decoded = jsonDecode(req.body);
          final list = decoded is List ? decoded : [decoded];
          for (final raw in list) {
            final m = Map<String, dynamic>.from(raw as Map);
            storedServerPoints['${m['id']}'] = m;
          }
          final confirmedKm =
              _computeAuthoritativeWebKm(storedServerPoints.values.toList());
          return http.Response(
            jsonEncode({
              'success': true,
              'data': {
                'added': list.length,
                'batchAccepted': list.length,
                'accepted': storedServerPoints.length,
                'validFixCount': storedServerPoints.length,
                'distancePending': storedServerPoints.length < 2,
                'totalKm': confirmedKm,
                'confirmedKm': confirmedKm,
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

      final repo = HrmsRepository(
        ApiClient(
          sessionStore: store,
          httpClient: mockHttp,
          baseUrl: 'https://hrms.businz.com/api/v1',
        ),
      );

      final ctrl = DutyTrackingController(
        repository: repo,
        secureStore: store,
        positionStreamFactory: (_) => gpsStream.stream,
        serviceStatusStreamFactory: () => serviceStream.stream,
        currentPositionGetter: (_) async {
          stationaryTickCalls++;
          return _offsetPos(
            120,
            0,
            accuracy: 12,
            timestamp: t0.add(Duration(seconds: 60 + stationaryTickCalls * 20)),
          );
        },
        isLocationServiceEnabled: () async => gpsEnabled,
        checkPermission: () async => LocationPermission.always,
        requestPermission: () async => LocationPermission.always,
        reverseGeocode: (lat, lng) async {
          if (isOffline) throw Exception('Offline');
          return 'Madhavaram Milk Colony, Chennai, Tamil Nadu';
        },
        heartbeatInterval: const Duration(milliseconds: 120),
        offlineRetryInterval: const Duration(milliseconds: 60),
      );
      addTearDown(ctrl.dispose);

      // 1. Start while GPS is OFF -> paused, waiting for automatic GPS recovery
      await ctrl.startForTrackingFieldDuty(
        tripId: 'trip-auto-1',
        employeeId: 'VRM-042',
        initialValidFixCount: 1,
        initialDistancePending: true,
        punchInLatitude: _baseLat,
        punchInLongitude: _baseLng,
        isTrackingAuthorized: true,
      );
      expect(ctrl.state.isInterrupted, isTrue);
      expect(ctrl.state.isActivelyCollecting, isFalse);

      // 2. Employee turns GPS back ON -> ServiceStatus.enabled auto-reconnects WITHOUT any button tap
      gpsEnabled = true;
      serviceStream.add(ServiceStatus.enabled);
      await Future<void>.delayed(const Duration(milliseconds: 140));
      expect(ctrl.state.isInterrupted, isFalse);
      expect(ctrl.state.isActivelyCollecting, isTrue);
      expect(ctrl.hasActiveStream, isTrue);
      expect(ctrl.state.lastFixAt, isNotNull);
      expect(ctrl.state.pointsUploaded, greaterThanOrEqualTo(2));

      // 3. Internet drops while moving 250m further -> points queued offline, stale address cleared
      isOffline = true;
      gpsStream.add(
        _offsetPos(370, 0, accuracy: 11, timestamp: t0.add(const Duration(minutes: 2, seconds: 30))),
      );
      await Future<void>.delayed(const Duration(milliseconds: 80));
      expect(ctrl.state.isOffline, isTrue);
      expect(ctrl.state.queuedOfflineCount, greaterThanOrEqualTo(1));
      expect(ctrl.state.currentAddress, isNull);

      // 4. Internet recovers -> offlineRetryInterval automatically syncs queued points & restores address
      isOffline = false;
      await Future<void>.delayed(const Duration(milliseconds: 220));
      expect(ctrl.state.isOffline, isFalse);
      expect(ctrl.state.queuedOfflineCount, 0);
      expect(ctrl.state.currentAddress, 'Madhavaram Milk Colony, Chennai, Tamil Nadu');
      expect(ctrl.state.totalKm, greaterThanOrEqualTo(0.35));

      // 5. Stop on Punch Out / End Tracking Session -> permanently stops collection
      await ctrl.stopForPunchOut(flushPending: false);
      expect(ctrl.state.hasSession, isFalse);
      expect(ctrl.hasActiveStream, isFalse);
      final countAfterStop = storedServerPoints.length;
      gpsStream.add(
        _offsetPos(900, 0, accuracy: 10, timestamp: t0.add(const Duration(minutes: 4))),
      );
      await Future<void>.delayed(const Duration(milliseconds: 120));
      expect(storedServerPoints.length, countAfterStop);
    });
  });
}
