import 'dart:async';
import 'dart:convert';
import 'dart:math' as math;

import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:geolocator/geolocator.dart';
import 'package:uuid/uuid.dart';

import '../../../app/providers.dart';
import '../../../core/storage/secure_session_store.dart';
import '../../../core/utils/attendance_day_engine.dart';
import '../../shared/data/hrms_repository.dart';

class DutyTrackingState {
  const DutyTrackingState({
    this.activeTripId,
    this.employeeId,
    this.assignmentId = '',
    this.isActivelyCollecting = false,
    this.isInterrupted = false,
    this.statusMessage = 'Not tracking',
    this.lastFixAt,
    this.lastAccuracyMeters,
    this.pointsUploaded = 0,
    this.queuedOfflineCount = 0,
    this.totalKm = 0.0,
  });

  final String? activeTripId;
  final String? employeeId;
  final String assignmentId;
  final bool isActivelyCollecting;
  final bool isInterrupted;
  final String statusMessage;
  final DateTime? lastFixAt;
  final double? lastAccuracyMeters;
  final int pointsUploaded;
  final int queuedOfflineCount;
  final double totalKm;

  bool get hasSession => activeTripId != null && activeTripId!.isNotEmpty;

  DutyTrackingState copyWith({
    String? activeTripId,
    bool clearTrip = false,
    String? employeeId,
    String? assignmentId,
    bool? isActivelyCollecting,
    bool? isInterrupted,
    String? statusMessage,
    DateTime? lastFixAt,
    double? lastAccuracyMeters,
    int? pointsUploaded,
    int? queuedOfflineCount,
    double? totalKm,
  }) {
    return DutyTrackingState(
      activeTripId: clearTrip ? null : (activeTripId ?? this.activeTripId),
      employeeId: clearTrip ? null : (employeeId ?? this.employeeId),
      assignmentId: clearTrip ? '' : (assignmentId ?? this.assignmentId),
      isActivelyCollecting: isActivelyCollecting ?? this.isActivelyCollecting,
      isInterrupted: isInterrupted ?? this.isInterrupted,
      statusMessage: statusMessage ?? this.statusMessage,
      lastFixAt: clearTrip ? null : (lastFixAt ?? this.lastFixAt),
      lastAccuracyMeters:
          clearTrip ? null : (lastAccuracyMeters ?? this.lastAccuracyMeters),
      pointsUploaded: pointsUploaded ?? this.pointsUploaded,
      queuedOfflineCount: queuedOfflineCount ?? this.queuedOfflineCount,
      totalKm: totalKm ?? this.totalKm,
    );
  }
}

/// App-level Riverpod controller for Tracking Field duty GPS collection.
///
/// Design invariants:
/// - Survives screen navigation (never cancelled when leaving TrackingScreen).
/// - Starts ONLY for an active server-authorized Tracking Field / field duty
///   session after Punch In — NEVER activates for Flexible or Face Attendance.
/// - Stops immediately upon Punch Out and flushes any offline queued fixes.
/// - Filters poor accuracy (>100m), Null Island (0,0), and impossible jumps
///   (>140 km/h or >50 km) without fabricating coordinates.
/// - Reports GPS interruptions/errors truthfully (never claims "Tracking Active"
///   when location collection has stopped or errored).
class DutyTrackingController extends StateNotifier<DutyTrackingState> {
  DutyTrackingController({
    required HrmsRepository repository,
    required SecureSessionStore secureStore,
    Stream<Position> Function(LocationSettings settings)? positionStreamFactory,
  })  : _repo = repository,
        _store = secureStore,
        _positionStreamFactory = positionStreamFactory ??
            ((settings) =>
                Geolocator.getPositionStream(locationSettings: settings)),
        super(const DutyTrackingState());

  static const _queueKeyPrefix = 'businz_duty_tracking_queue';

  final HrmsRepository _repo;
  final SecureSessionStore _store;
  final Stream<Position> Function(LocationSettings settings)
      _positionStreamFactory;

  StreamSubscription<Position>? _subscription;
  Position? _lastAcceptedPosition;
  DateTime? _lastGapReportedAt;

  String _queueKey(String empId) => '${_queueKeyPrefix}_$empId';

  static double haversineMeters(
    double lat1,
    double lng1,
    double lat2,
    double lng2,
  ) {
    const earthRadius = 6371000.0;
    const toRad = math.pi / 180.0;
    final dLat = (lat2 - lat1) * toRad;
    final dLng = (lng2 - lng1) * toRad;
    final a = math.sin(dLat / 2) * math.sin(dLat / 2) +
        math.cos(lat1 * toRad) *
            math.cos(lat2 * toRad) *
            math.sin(dLng / 2) *
            math.sin(dLng / 2);
    final c = 2 * math.atan2(math.sqrt(a), math.sqrt(1 - a));
    return earthRadius * c;
  }

  /// Validates a candidate GPS reading before uploading to the server.
  static bool isValidTrackingPoint(
    Position candidate,
    Position? previousAccepted,
  ) {
    if (!candidate.latitude.isFinite || !candidate.longitude.isFinite) {
      return false;
    }
    if (candidate.latitude.abs() < 0.0001 &&
        candidate.longitude.abs() < 0.0001) {
      return false;
    }
    if (candidate.accuracy > 100.0) {
      return false;
    }
    if (previousAccepted != null) {
      final distMeters = haversineMeters(
        previousAccepted.latitude,
        previousAccepted.longitude,
        candidate.latitude,
        candidate.longitude,
      );
      final dtSeconds = candidate.timestamp
          .difference(previousAccepted.timestamp)
          .inMilliseconds
          .abs() /
          1000.0;
      if (distMeters > 50000.0) return false;
      if (dtSeconds > 0 && dtSeconds < 120) {
        final speedKmh = (distMeters / dtSeconds) * 3.6;
        if (speedKmh > 140.0) return false;
      }
    }
    return true;
  }

  LocationSettings _locationSettings() {
    if (defaultTargetPlatform == TargetPlatform.android) {
      return AndroidSettings(
        accuracy: LocationAccuracy.high,
        distanceFilter: 15,
        intervalDuration: const Duration(seconds: 15),
        foregroundNotificationConfig: const ForegroundNotificationConfig(
          notificationTitle: 'BUSINZ Duty Tracking Active',
          notificationText:
              'Recording field duty route until Punch Out.',
          enableWakeLock: true,
        ),
      );
    }
    if (defaultTargetPlatform == TargetPlatform.iOS) {
      return AppleSettings(
        accuracy: LocationAccuracy.high,
        activityType: ActivityType.automotiveNavigation,
        distanceFilter: 15,
        pauseLocationUpdatesAutomatically: false,
        showBackgroundLocationIndicator: true,
      );
    }
    return const LocationSettings(
      accuracy: LocationAccuracy.high,
      distanceFilter: 15,
    );
  }

  /// Starts or adopts a server-created Tracking Field duty session.
  /// Strictly gated to `Tracking Field` or explicitly authorized field duties.
  Future<void> startForTrackingFieldDuty({
    required String tripId,
    required String employeeId,
    String assignmentId = '',
    double initialTotalKm = 0.0,
    bool isTrackingAuthorized = true,
  }) async {
    if (!isTrackingAuthorized || tripId.trim().isEmpty) {
      return;
    }
    // Idempotent adoption if already actively collecting the same session.
    if (state.activeTripId == tripId &&
        state.isActivelyCollecting &&
        _subscription != null) {
      return;
    }

    await _subscription?.cancel();
    _subscription = null;
    _lastAcceptedPosition = null;

    state = DutyTrackingState(
      activeTripId: tripId,
      employeeId: employeeId,
      assignmentId: assignmentId,
      isActivelyCollecting: true,
      isInterrupted: false,
      statusMessage: 'Duty tracking active (GPS recording until Punch Out)',
      totalKm: initialTotalKm,
    );

    await flushOfflineQueue(employeeId: employeeId);

    _subscription = _positionStreamFactory(_locationSettings()).listen(
      (pos) => unawaited(_handlePosition(pos)),
      onError: (Object error) => unawaited(
        reportInterruption(
          error.toString().replaceFirst('Exception: ', ''),
        ),
      ),
      cancelOnError: false,
    );
  }

  Future<void> _handlePosition(Position position) async {
    final tripId = state.activeTripId;
    final empId = state.employeeId;
    if (tripId == null || empId == null) return;

    if (!isValidTrackingPoint(position, _lastAcceptedPosition)) {
      return;
    }

    _lastAcceptedPosition = position;
    final point = <String, dynamic>{
      'id': const Uuid().v4(),
      'tripId': tripId,
      'assignmentId': state.assignmentId,
      'employeeId': empId,
      'recordedAt': position.timestamp.toUtc().toIso8601String(),
      'latitude': position.latitude,
      'longitude': position.longitude,
      'accuracy': position.accuracy,
      'speed': position.speed < 0 ? 0 : position.speed,
      'heading': position.heading,
      'altitude': position.altitude,
      'source': 'flutter_mobile',
      'syncedOffline': false,
    };

    try {
      final resp = await _repo.sendTrackingPoints([point]);
      final data = resp['data'];
      final nextKm = data is Map && data['totalKm'] is num
          ? (data['totalKm'] as num).toDouble()
          : state.totalKm;
      state = state.copyWith(
        isActivelyCollecting: true,
        isInterrupted: false,
        statusMessage: 'Duty tracking active',
        lastFixAt: DateTime.now(),
        lastAccuracyMeters: position.accuracy,
        pointsUploaded: state.pointsUploaded + 1,
        totalKm: nextKm,
      );
      await flushOfflineQueue(employeeId: empId);
    } catch (err) {
      if (AttendanceDayEngine.isSessionExpiredTrackingError(err)) {
        await stopForSessionExpired();
        return;
      }
      await _enqueueOfflinePoint(empId, point);
      state = state.copyWith(
        isActivelyCollecting: true,
        isInterrupted: false,
        statusMessage: 'Offline — route point queued securely',
        lastFixAt: DateTime.now(),
        lastAccuracyMeters: position.accuracy,
      );
    }
  }

  Future<void> reportInterruption(String reason) async {
    final tripId = state.activeTripId;
    final cleanReason =
        reason.trim().isEmpty ? 'GPS signal interrupted' : reason.trim();
    state = state.copyWith(
      isActivelyCollecting: false,
      isInterrupted: true,
      statusMessage: 'GPS interrupted — tracking gap recorded ($cleanReason)',
    );
    if (tripId == null || tripId.isEmpty) return;

    final now = DateTime.now();
    if (_lastGapReportedAt != null &&
        now.difference(_lastGapReportedAt!).inSeconds < 60) {
      return;
    }
    _lastGapReportedAt = now;
    try {
      await _repo.reportTrackingGap(tripId, reason: cleanReason);
    } catch (_) {
      // Non-blocking gap telemetry
    }
  }

  Future<void> _enqueueOfflinePoint(
    String employeeId,
    Map<String, dynamic> point,
  ) async {
    final key = _queueKey(employeeId);
    final raw = await _store.readProtectedValue(key);
    final list = raw == null || raw.isEmpty
        ? <String>[]
        : List<String>.from(jsonDecode(raw) as List);
    list.add(jsonEncode(point));
    if (list.length > 500) {
      list.removeRange(0, list.length - 500);
    }
    await _store.writeProtectedValue(key, jsonEncode(list));
    state = state.copyWith(queuedOfflineCount: list.length);
  }

  Future<void> flushOfflineQueue({String? employeeId}) async {
    final empId = employeeId ?? state.employeeId;
    if (empId == null || empId.isEmpty) return;
    final key = _queueKey(empId);
    final raw = await _store.readProtectedValue(key);
    if (raw == null || raw.isEmpty) return;
    final stored = List<String>.from(jsonDecode(raw) as List);
    if (stored.isEmpty) return;
    final points = stored
        .map((item) => Map<String, dynamic>.from(jsonDecode(item) as Map))
        .toList();
    try {
      await _repo.sendTrackingPoints(points);
      await _store.deleteProtectedValue(key);
      state = state.copyWith(
        queuedOfflineCount: 0,
        pointsUploaded: state.pointsUploaded + points.length,
      );
    } catch (err) {
      if (AttendanceDayEngine.isSessionExpiredTrackingError(err)) {
        await _store.deleteProtectedValue(key);
        await stopForSessionExpired();
        return;
      }
      // Keep queued offline until connectivity is restored
    }
  }

  /// Stops active GPS collection immediately when the backend expires the attendance session
  /// (e.g. at 05:00 AM cutoff or Miss Punch Out) without retrying dead points.
  Future<void> stopForSessionExpired() async {
    final empId = state.employeeId;
    await _subscription?.cancel();
    _subscription = null;
    _lastAcceptedPosition = null;
    if (empId != null && empId.isNotEmpty) {
      await _store.deleteProtectedValue(_queueKey(empId));
    }
    state = DutyTrackingState(
      isActivelyCollecting: false,
      isInterrupted: false,
      statusMessage: 'Tracking stopped — attendance session expired',
      totalKm: state.totalKm,
      pointsUploaded: state.pointsUploaded,
      queuedOfflineCount: 0,
    );
  }

  /// Stops active GPS collection immediately upon Punch Out.
  /// Guarantees tracking NEVER continues after Punch Out.
  Future<void> stopForPunchOut({double? finalTotalKm}) async {
    final empId = state.employeeId;
    await _subscription?.cancel();
    _subscription = null;
    _lastAcceptedPosition = null;
    if (empId != null) {
      await flushOfflineQueue(employeeId: empId);
    }
    state = DutyTrackingState(
      isActivelyCollecting: false,
      isInterrupted: false,
      statusMessage: 'Tracking stopped after Punch Out',
      totalKm: finalTotalKm ?? state.totalKm,
    );
  }

  @override
  void dispose() {
    unawaited(_subscription?.cancel());
    super.dispose();
  }
}

final dutyTrackingControllerProvider =
    StateNotifierProvider<DutyTrackingController, DutyTrackingState>((ref) {
  return DutyTrackingController(
    repository: ref.read(hrmsRepositoryProvider),
    secureStore: ref.read(secureStoreProvider),
  );
});
