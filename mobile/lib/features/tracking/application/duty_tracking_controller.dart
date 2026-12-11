import 'dart:async';
import 'dart:convert';
import 'dart:math' as math;

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:geolocator/geolocator.dart';
import 'package:uuid/uuid.dart';

import '../../../app/providers.dart';
import '../../../core/storage/secure_session_store.dart';
import '../../../core/utils/attendance_day_engine.dart';
import '../../shared/data/hrms_repository.dart';

enum TrackingRecoveryAction {
  none,
  enableLocationService,
  requestLocationPermission,
  openAppSettings,
  retryFix,
}

extension TrackingRecoveryActionLabel on TrackingRecoveryAction {
  String get buttonLabel => switch (this) {
        TrackingRecoveryAction.none => '',
        TrackingRecoveryAction.enableLocationService => 'Turn On GPS',
        TrackingRecoveryAction.requestLocationPermission => 'Allow Location',
        TrackingRecoveryAction.openAppSettings => 'Open App Settings',
        TrackingRecoveryAction.retryFix => 'Retry GPS Fix',
      };
}

class DutyTrackingState {
  const DutyTrackingState({
    this.activeTripId,
    this.employeeId,
    this.assignmentId = '',
    this.isActivelyCollecting = false,
    this.isAcquiringFix = false,
    this.isInterrupted = false,
    this.isOffline = false,
    this.recoveryAction = TrackingRecoveryAction.none,
    this.statusMessage = 'Not tracking',
    this.lastFixAt,
    this.lastAccuracyMeters,
    this.lastLatitude,
    this.lastLongitude,
    this.pointsUploaded = 0,
    this.validFixCount = 0,
    this.distancePending = true,
    this.queuedOfflineCount = 0,
    this.totalKm = 0.0,
  });

  final String? activeTripId;
  final String? employeeId;
  final String assignmentId;
  final bool isActivelyCollecting;
  final bool isAcquiringFix;
  final bool isInterrupted;
  final bool isOffline;
  final TrackingRecoveryAction recoveryAction;
  final String statusMessage;
  final DateTime? lastFixAt;
  final double? lastAccuracyMeters;
  final double? lastLatitude;
  final double? lastLongitude;
  final int pointsUploaded;
  final int validFixCount;
  final bool distancePending;
  final int queuedOfflineCount;
  final double totalKm;

  bool get hasSession => activeTripId != null && activeTripId!.isNotEmpty;

  String get accuracyDisplayLabel {
    if (lastAccuracyMeters != null && lastAccuracyMeters!.isFinite) {
      return '±${lastAccuracyMeters!.round()} m';
    }
    if (isInterrupted) return 'Unavailable';
    if (isAcquiringFix || isActivelyCollecting) return 'Acquiring GPS…';
    return 'Waiting…';
  }

  String get distanceDisplayLabel {
    if (distancePending) return 'Distance pending';
    return '${totalKm.toStringAsFixed(2)} km';
  }

  DutyTrackingState copyWith({
    String? activeTripId,
    bool clearTrip = false,
    String? employeeId,
    String? assignmentId,
    bool? isActivelyCollecting,
    bool? isAcquiringFix,
    bool? isInterrupted,
    bool? isOffline,
    TrackingRecoveryAction? recoveryAction,
    String? statusMessage,
    DateTime? lastFixAt,
    double? lastAccuracyMeters,
    double? lastLatitude,
    double? lastLongitude,
    int? pointsUploaded,
    int? validFixCount,
    bool? distancePending,
    int? queuedOfflineCount,
    double? totalKm,
  }) {
    return DutyTrackingState(
      activeTripId: clearTrip ? null : (activeTripId ?? this.activeTripId),
      employeeId: clearTrip ? null : (employeeId ?? this.employeeId),
      assignmentId: clearTrip ? '' : (assignmentId ?? this.assignmentId),
      isActivelyCollecting: isActivelyCollecting ?? this.isActivelyCollecting,
      isAcquiringFix: isAcquiringFix ?? this.isAcquiringFix,
      isInterrupted: isInterrupted ?? this.isInterrupted,
      isOffline: isOffline ?? this.isOffline,
      recoveryAction: recoveryAction ?? this.recoveryAction,
      statusMessage: statusMessage ?? this.statusMessage,
      lastFixAt: clearTrip ? null : (lastFixAt ?? this.lastFixAt),
      lastAccuracyMeters:
          clearTrip ? null : (lastAccuracyMeters ?? this.lastAccuracyMeters),
      lastLatitude: clearTrip ? null : (lastLatitude ?? this.lastLatitude),
      lastLongitude: clearTrip ? null : (lastLongitude ?? this.lastLongitude),
      pointsUploaded: pointsUploaded ?? this.pointsUploaded,
      validFixCount: validFixCount ?? this.validFixCount,
      distancePending: distancePending ?? this.distancePending,
      queuedOfflineCount: queuedOfflineCount ?? this.queuedOfflineCount,
      totalKm: totalKm ?? this.totalKm,
    );
  }
}

/// App-level Riverpod controller for Tracking Field & authorized field duty GPS collection.
///
/// Design invariants:
/// - Survives screen navigation, screen lock (Android foreground service + wake lock),
///   and app reopen (locally persisted active session state).
/// - Starts ONLY for an active server-authorized Tracking Field / field duty
///   session — NEVER activates for Flexible or Face Attendance.
/// - Checks Location Services & permissions before claiming "Tracking Active";
///   reports exact reasons and actionable recovery actions on failure or timeout.
/// - Requests an immediate fresh GPS fix on session start (even while stationary)
///   and surfaces phone-reported accuracy (± m) and fix time right away, including offline.
/// - Queues offline points by stable ID, syncs each point once on reconnect, and
///   counts ONLY server-acknowledged points as synced.
/// - Stops immediately upon Punch Out, End Tracking Session, or session expiry.
class DutyTrackingController extends StateNotifier<DutyTrackingState> {
  DutyTrackingController({
    required HrmsRepository repository,
    required SecureSessionStore secureStore,
    Stream<Position> Function(LocationSettings settings)? positionStreamFactory,
    Future<Position> Function(LocationSettings settings)? currentPositionGetter,
    Future<bool> Function()? isLocationServiceEnabled,
    Future<LocationPermission> Function()? checkPermission,
    Future<LocationPermission> Function()? requestPermission,
    Future<bool> Function()? openLocationSettings,
    Future<bool> Function()? openAppSettings,
    Future<void> Function()? ensureNotificationPermission,
    Duration heartbeatInterval = const Duration(seconds: 60),
    Duration freshFixTimeout = const Duration(seconds: 20),
    Duration? streamBindWatchdogDelay,
    DateTime Function()? clock,
  })  : _repo = repository,
        _store = secureStore,
        _positionStreamFactory = positionStreamFactory ??
            ((settings) =>
                Geolocator.getPositionStream(locationSettings: settings)),
        // When a unit test injects only `positionStreamFactory` without explicit
        // Geolocator platform stubs, avoid calling unbound platform channels.
        _currentPositionGetter = currentPositionGetter ??
            (positionStreamFactory == null
                ? ((settings) =>
                    Geolocator.getCurrentPosition(locationSettings: settings))
                : null),
        _isLocationServiceEnabled = isLocationServiceEnabled ??
            (positionStreamFactory == null
                ? Geolocator.isLocationServiceEnabled
                : () async => true),
        _checkPermission = checkPermission ??
            (positionStreamFactory == null
                ? Geolocator.checkPermission
                : () async => LocationPermission.always),
        _requestPermission = requestPermission ??
            (positionStreamFactory == null
                ? Geolocator.requestPermission
                : () async => LocationPermission.always),
        _openLocationSettings = openLocationSettings ??
            (positionStreamFactory == null
                ? Geolocator.openLocationSettings
                : () async => true),
        _openAppSettings = openAppSettings ??
            (positionStreamFactory == null
                ? Geolocator.openAppSettings
                : () async => true),
        _ensureNotificationPermission = ensureNotificationPermission ??
            (positionStreamFactory == null
                ? _defaultRequestNotificationPermission
                : null),
        _heartbeatInterval = heartbeatInterval,
        _freshFixTimeout = freshFixTimeout,
        _streamBindWatchdogDelay = streamBindWatchdogDelay ??
            (positionStreamFactory == null
                ? const Duration(seconds: 4)
                : null),
        _clock = clock ?? DateTime.now,
        super(const DutyTrackingState());

  static const _permissionsChannel = MethodChannel('com.businz.hrms/permissions');

  static Future<void> _defaultRequestNotificationPermission() async {
    if (defaultTargetPlatform != TargetPlatform.android) return;
    try {
      await _permissionsChannel.invokeMethod<String>(
        'requestNotificationPermission',
      );
    } catch (_) {
      // Best-effort only: Android foreground location service still runs even if
      // notification permission is declined or unavailable on older OS versions.
    }
  }

  static const _queueKeyPrefix = 'businz_duty_tracking_queue';
  static const _gapQueueKeyPrefix = 'businz_duty_tracking_gap_queue';
  static const _sessionKeyPrefix = 'businz_active_duty_session';

  final HrmsRepository _repo;
  final SecureSessionStore _store;
  final Stream<Position> Function(LocationSettings settings)
      _positionStreamFactory;
  final Future<Position> Function(LocationSettings settings)?
      _currentPositionGetter;
  final Future<bool> Function() _isLocationServiceEnabled;
  final Future<LocationPermission> Function() _checkPermission;
  final Future<LocationPermission> Function() _requestPermission;
  final Future<bool> Function() _openLocationSettings;
  final Future<bool> Function() _openAppSettings;
  final Future<void> Function()? _ensureNotificationPermission;
  final Duration _heartbeatInterval;
  final Duration _freshFixTimeout;
  final Duration? _streamBindWatchdogDelay;
  final DateTime Function() _clock;

  StreamSubscription<Position>? _subscription;
  Timer? _heartbeatTimer;
  Timer? _streamBindWatchdogTimer;
  Position? _lastAcceptedPosition;
  DateTime? _lastGapReportedAt;
  String? _lastGapCause;
  bool _streamReceivedAnyPosition = false;
  bool _flushingQueue = false;
  bool _flushingGaps = false;
  bool _capturingFreshFix = false;
  Future<void> _uploadChain = Future<void>.value();

  bool get hasActiveStream => _subscription != null;

  String _queueKey(String empId) => '${_queueKeyPrefix}_$empId';
  String _gapQueueKey(String empId) => '${_gapQueueKeyPrefix}_$empId';
  String _sessionKey(String empId) => '${_sessionKeyPrefix}_$empId';

  static String canonicalCauseFor({
    required TrackingRecoveryAction recoveryAction,
    required String reason,
  }) {
    switch (recoveryAction) {
      case TrackingRecoveryAction.requestLocationPermission:
      case TrackingRecoveryAction.openAppSettings:
        return 'permission_denied';
      case TrackingRecoveryAction.enableLocationService:
        return 'gps_disabled';
      case TrackingRecoveryAction.retryFix:
        final low = reason.toLowerCase();
        if (low.contains('timeout') || low.contains('timed out')) {
          return 'fix_timeout';
        }
        if (low.contains('weak') || low.contains('accuracy')) {
          return 'low_accuracy';
        }
        return 'signal_interrupted';
      case TrackingRecoveryAction.none:
        final low = reason.toLowerCase();
        if (low.contains('permission') || low.contains('denied')) {
          return 'permission_denied';
        }
        if (low.contains('gps') && (low.contains('off') || low.contains('disabled'))) {
          return 'gps_disabled';
        }
        return 'signal_interrupted';
    }
  }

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
    if (!candidate.accuracy.isFinite || candidate.accuracy > 100.0) {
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
      // Suppress rapid duplicate bursts from the same device within 3s & 1.5m
      if (distMeters < 1.5 && dtSeconds <= 3.0) {
        return false;
      }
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
        distanceFilter: 5,
        intervalDuration: const Duration(seconds: 10),
        foregroundNotificationConfig: const ForegroundNotificationConfig(
          notificationChannelName: 'BUSINZ Field Tracking',
          notificationTitle: 'BUSINZ Field Tracking Active',
          notificationText:
              'Recording field duty GPS until your session ends.',
          enableWakeLock: true,
          enableWifiLock: true,
          setOngoing: true,
        ),
      );
    }
    if (defaultTargetPlatform == TargetPlatform.iOS) {
      return AppleSettings(
        accuracy: LocationAccuracy.high,
        activityType: ActivityType.otherNavigation,
        distanceFilter: 5,
        pauseLocationUpdatesAutomatically: false,
        showBackgroundLocationIndicator: true,
      );
    }
    return const LocationSettings(
      accuracy: LocationAccuracy.high,
      distanceFilter: 5,
    );
  }

  LocationSettings _freshFixSettings() {
    if (defaultTargetPlatform == TargetPlatform.android) {
      return AndroidSettings(
        accuracy: LocationAccuracy.high,
        timeLimit: _freshFixTimeout,
      );
    }
    return LocationSettings(
      accuracy: LocationAccuracy.high,
      timeLimit: _freshFixTimeout,
    );
  }

  Future<void> _persistSessionState() async {
    final empId = state.employeeId;
    final tripId = state.activeTripId;
    if (empId == null || empId.isEmpty || tripId == null || tripId.isEmpty) {
      return;
    }
    try {
      final payload = <String, dynamic>{
        'tripId': tripId,
        'employeeId': empId,
        'assignmentId': state.assignmentId,
        'totalKm': state.totalKm,
        'pointsUploaded': state.pointsUploaded,
        'validFixCount': state.validFixCount,
        'distancePending': state.distancePending,
        if (state.lastFixAt != null)
          'lastFixAt': state.lastFixAt!.toUtc().toIso8601String(),
        if (state.lastAccuracyMeters != null)
          'lastAccuracyMeters': state.lastAccuracyMeters,
        if (state.lastLatitude != null) 'lastLatitude': state.lastLatitude,
        if (state.lastLongitude != null) 'lastLongitude': state.lastLongitude,
        'savedAt': _clock().toUtc().toIso8601String(),
      };
      await _store.writeProtectedValue(_sessionKey(empId), jsonEncode(payload));
    } catch (_) {
      // Non-fatal local persistence error
    }
  }

  Future<void> _clearPersistedSession(String? employeeId) async {
    if (employeeId == null || employeeId.isEmpty) return;
    try {
      await _store.deleteProtectedValue(_sessionKey(employeeId));
    } catch (_) {
      // Non-fatal
    }
  }

  /// Restores the last locally persisted active session after app kill/reopen
  /// (including while offline), preserving the exact same `tripId` and queued points.
  Future<bool> restorePersistedSession(String employeeId) async {
    final empId = employeeId.trim();
    if (empId.isEmpty) return false;
    if (state.hasSession &&
        state.employeeId == empId &&
        state.isActivelyCollecting &&
        _subscription != null) {
      return true;
    }
    try {
      final raw = await _store.readProtectedValue(_sessionKey(empId));
      if (raw == null || raw.isEmpty) return false;
      final saved = Map<String, dynamic>.from(jsonDecode(raw) as Map);
      final tripId = (saved['tripId'] ?? '').toString().trim();
      if (tripId.isEmpty) return false;
      final lastFixAtRaw = saved['lastFixAt']?.toString();
      final lastFixAt = lastFixAtRaw != null && lastFixAtRaw.isNotEmpty
          ? DateTime.tryParse(lastFixAtRaw)?.toLocal()
          : null;
      final validFixCount = saved['validFixCount'] is num
          ? (saved['validFixCount'] as num).toInt()
          : (saved['pointsUploaded'] is num
              ? (saved['pointsUploaded'] as num).toInt()
              : 0);
      final totalKm =
          saved['totalKm'] is num ? (saved['totalKm'] as num).toDouble() : 0.0;
      final distancePending = saved['distancePending'] is bool
          ? saved['distancePending'] as bool
          : validFixCount < 2;
      final lastAccuracy = saved['lastAccuracyMeters'] is num
          ? (saved['lastAccuracyMeters'] as num).toDouble()
          : null;
      final lastLat = saved['lastLatitude'] is num
          ? (saved['lastLatitude'] as num).toDouble()
          : null;
      final lastLng = saved['lastLongitude'] is num
          ? (saved['lastLongitude'] as num).toDouble()
          : null;

      await startForTrackingFieldDuty(
        tripId: tripId,
        employeeId: empId,
        assignmentId: (saved['assignmentId'] ?? '').toString(),
        initialTotalKm: totalKm,
        initialValidFixCount: validFixCount,
        initialDistancePending: distancePending,
        initialLastFixAt: lastFixAt,
        initialLastAccuracyMeters: lastAccuracy,
        initialLastLatitude: lastLat,
        initialLastLongitude: lastLng,
        isTrackingAuthorized: true,
      );
      return true;
    } catch (_) {
      return false;
    }
  }

  /// Starts or adopts a server-created Tracking Field / field duty session.
  /// Strictly gated to `Tracking Field` or explicitly authorized field duties.
  Future<void> startForTrackingFieldDuty({
    required String tripId,
    required String employeeId,
    String assignmentId = '',
    double initialTotalKm = 0.0,
    int? initialValidFixCount,
    bool? initialDistancePending,
    DateTime? initialLastFixAt,
    double? initialLastAccuracyMeters,
    double? initialLastLatitude,
    double? initialLastLongitude,
    Position? initialPosition,
    bool isTrackingAuthorized = true,
  }) async {
    final cleanTripId = tripId.trim();
    final cleanEmpId = employeeId.trim();
    if (!isTrackingAuthorized || cleanTripId.isEmpty || cleanEmpId.isEmpty) {
      return;
    }

    final queuedCount = await _readQueuedCount(cleanEmpId);

    // If already actively collecting the exact same session, reconcile any fresher
    // server totals without restarting the GPS stream or losing local telemetry.
    if (state.activeTripId == cleanTripId &&
        state.isActivelyCollecting &&
        _subscription != null) {
      final reconciledValidCount = initialValidFixCount != null
          ? math.max(state.validFixCount, initialValidFixCount)
          : state.validFixCount;
      final reconciledKm =
          initialTotalKm > state.totalKm ? initialTotalKm : state.totalKm;
      final reconciledPending =
          initialDistancePending ?? (reconciledValidCount < 2);
      state = state.copyWith(
        assignmentId:
            assignmentId.isNotEmpty ? assignmentId : state.assignmentId,
        totalKm: reconciledKm,
        validFixCount: reconciledValidCount,
        pointsUploaded: math.max(state.pointsUploaded, reconciledValidCount),
        distancePending: reconciledPending,
        queuedOfflineCount: queuedCount,
      );
      await _persistSessionState();
      await flushOfflineQueue(employeeId: cleanEmpId);
      if (state.lastFixAt == null) {
        unawaited(captureFreshFixNow());
      }
      return;
    }

    await _subscription?.cancel();
    _subscription = null;
    _heartbeatTimer?.cancel();
    _heartbeatTimer = null;
    _streamBindWatchdogTimer?.cancel();
    _streamBindWatchdogTimer = null;
    _streamReceivedAnyPosition = false;
    if (state.activeTripId != cleanTripId) {
      _lastAcceptedPosition = null;
    }

    final isSameTrip = state.activeTripId == cleanTripId;
    final resolvedValidFixes = initialValidFixCount ??
        (isSameTrip ? state.validFixCount : 0);
    final resolvedPointsUploaded = initialValidFixCount ??
        (isSameTrip ? state.pointsUploaded : 0);
    final resolvedDistancePending =
        initialDistancePending ?? (resolvedValidFixes < 2);
    final resolvedTotalKm =
        isSameTrip ? math.max(state.totalKm, initialTotalKm) : initialTotalKm;
    final resolvedLastFixAt =
        initialLastFixAt ?? (isSameTrip ? state.lastFixAt : null);
    final resolvedLastAccuracy = initialLastAccuracyMeters ??
        (isSameTrip ? state.lastAccuracyMeters : null);
    final resolvedLastLat =
        initialLastLatitude ?? (isSameTrip ? state.lastLatitude : null);
    final resolvedLastLng =
        initialLastLongitude ?? (isSameTrip ? state.lastLongitude : null);

    // 1. Check Device Location Services (GPS toggle)
    final serviceEnabled = await _isLocationServiceEnabled();
    if (!serviceEnabled) {
      state = DutyTrackingState(
        activeTripId: cleanTripId,
        employeeId: cleanEmpId,
        assignmentId: assignmentId,
        isActivelyCollecting: false,
        isAcquiringFix: false,
        isInterrupted: true,
        recoveryAction: TrackingRecoveryAction.enableLocationService,
        statusMessage:
            'GPS is turned off. Turn on Location Services to resume field tracking.',
        lastFixAt: resolvedLastFixAt,
        lastAccuracyMeters: resolvedLastAccuracy,
        lastLatitude: resolvedLastLat,
        lastLongitude: resolvedLastLng,
        pointsUploaded: resolvedPointsUploaded,
        validFixCount: resolvedValidFixes,
        distancePending: resolvedDistancePending,
        queuedOfflineCount: queuedCount,
        totalKm: resolvedTotalKm,
      );
      await _persistSessionState();
      await reportInterruption(
        'Location services are turned off on device.',
        recoveryAction: TrackingRecoveryAction.enableLocationService,
      );
      return;
    }

    // 2. Check & request Location Permission before claiming "Tracking Active"
    var permission = await _checkPermission();
    if (permission == LocationPermission.denied) {
      permission = await _requestPermission();
    }
    if (permission == LocationPermission.denied) {
      state = DutyTrackingState(
        activeTripId: cleanTripId,
        employeeId: cleanEmpId,
        assignmentId: assignmentId,
        isActivelyCollecting: false,
        isAcquiringFix: false,
        isInterrupted: true,
        recoveryAction: TrackingRecoveryAction.requestLocationPermission,
        statusMessage:
            'Location permission is denied. Allow location access to track field duty.',
        lastFixAt: resolvedLastFixAt,
        lastAccuracyMeters: resolvedLastAccuracy,
        lastLatitude: resolvedLastLat,
        lastLongitude: resolvedLastLng,
        pointsUploaded: resolvedPointsUploaded,
        validFixCount: resolvedValidFixes,
        distancePending: resolvedDistancePending,
        queuedOfflineCount: queuedCount,
        totalKm: resolvedTotalKm,
      );
      await _persistSessionState();
      await reportInterruption(
        'Location permission denied by user.',
        recoveryAction: TrackingRecoveryAction.requestLocationPermission,
      );
      return;
    }
    if (permission == LocationPermission.deniedForever) {
      state = DutyTrackingState(
        activeTripId: cleanTripId,
        employeeId: cleanEmpId,
        assignmentId: assignmentId,
        isActivelyCollecting: false,
        isAcquiringFix: false,
        isInterrupted: true,
        recoveryAction: TrackingRecoveryAction.openAppSettings,
        statusMessage:
            'Location permission is permanently denied. Enable it in App Settings.',
        lastFixAt: resolvedLastFixAt,
        lastAccuracyMeters: resolvedLastAccuracy,
        lastLatitude: resolvedLastLat,
        lastLongitude: resolvedLastLng,
        pointsUploaded: resolvedPointsUploaded,
        validFixCount: resolvedValidFixes,
        distancePending: resolvedDistancePending,
        queuedOfflineCount: queuedCount,
        totalKm: resolvedTotalKm,
      );
      await _persistSessionState();
      await reportInterruption(
        'Location permission permanently denied on device.',
        recoveryAction: TrackingRecoveryAction.openAppSettings,
      );
      return;
    }

    // 3. Authorized and GPS enabled — enter active tracking state and persist session.
    // Request POST_NOTIFICATIONS best-effort on Android 13+ so the ongoing
    // foreground location notification stays visible on the lock screen.
    if (_ensureNotificationPermission != null) {
      await _ensureNotificationPermission();
    }

    state = DutyTrackingState(
      activeTripId: cleanTripId,
      employeeId: cleanEmpId,
      assignmentId: assignmentId,
      isActivelyCollecting: true,
      isAcquiringFix: resolvedLastFixAt == null && initialPosition == null,
      isInterrupted: false,
      isOffline: false,
      recoveryAction: TrackingRecoveryAction.none,
      statusMessage: resolvedLastFixAt == null && initialPosition == null
          ? 'Acquiring initial GPS fix…'
          : 'Duty tracking active (GPS recording until session ends)',
      lastFixAt: resolvedLastFixAt,
      lastAccuracyMeters: resolvedLastAccuracy,
      lastLatitude: resolvedLastLat,
      lastLongitude: resolvedLastLng,
      pointsUploaded: resolvedPointsUploaded,
      validFixCount: resolvedValidFixes,
      distancePending: resolvedDistancePending,
      queuedOfflineCount: queuedCount,
      totalKm: resolvedTotalKm,
    );
    await _persistSessionState();

    // Flush any queued offline points from prior connectivity drop first.
    await flushOfflineQueue(employeeId: cleanEmpId);

    // 4. Start continuous location stream (survives screen lock via Android foreground service).
    await _attachPositionStream(scheduleBindWatchdog: true);

    // 5. Start stationary heartbeat & offline queue retry timer (existing 60s check).
    _heartbeatTimer = Timer.periodic(_heartbeatInterval, (_) {
      unawaited(_onHeartbeatTick());
    });

    // 6. Immediately process supplied initialPosition OR request a fresh GPS fix
    //    automatically (even while stationary, so Accuracy & Last Fix Time update right away).
    if (initialPosition != null) {
      await _handlePosition(initialPosition);
    } else if (_currentPositionGetter != null) {
      unawaited(captureFreshFixNow());
    }
  }

  Future<void> _attachPositionStream({bool scheduleBindWatchdog = false}) async {
    await _subscription?.cancel();
    _subscription = null;
    _streamBindWatchdogTimer?.cancel();
    _streamBindWatchdogTimer = null;
    _streamReceivedAnyPosition = false;

    if (!state.hasSession || !state.isActivelyCollecting) return;

    _subscription = _positionStreamFactory(_locationSettings()).listen(
      (pos) {
        _streamReceivedAnyPosition = true;
        _streamBindWatchdogTimer?.cancel();
        _streamBindWatchdogTimer = null;
        unawaited(_handlePosition(pos));
      },
      onError: (Object error) => unawaited(_handleStreamError(error)),
      cancelOnError: false,
    );

    // Guard against geolocator_android's async bindService() race on cold start /
    // app reopen where StreamHandlerImpl.onListen silently returns if
    // foregroundLocationService is still null. If zero stream events arrive
    // within the bind check window, re-attach once automatically.
    final watchdogDelay = _streamBindWatchdogDelay;
    if (scheduleBindWatchdog && watchdogDelay != null) {
      _streamBindWatchdogTimer = Timer(watchdogDelay, () {
        if (!state.hasSession ||
            !state.isActivelyCollecting ||
            _streamReceivedAnyPosition) {
          return;
        }
        unawaited(_attachPositionStream(scheduleBindWatchdog: false));
      });
    }
  }

  /// Requests an immediate fresh GPS fix (automatically on session start /
  /// stationary check, and optionally when the employee taps "Refresh GPS Fix Now").
  Future<void> captureFreshFixNow() async {
    if (_capturingFreshFix) return;
    final getter = _currentPositionGetter;
    if (!state.hasSession || getter == null) return;
    _capturingFreshFix = true;
    try {
      state = state.copyWith(
        isAcquiringFix: true,
        statusMessage: state.lastFixAt == null
            ? 'Acquiring fresh GPS fix…'
            : state.statusMessage,
      );
      final pos = await getter(_freshFixSettings());
      if (!state.hasSession) return;
      await _handlePosition(pos);
    } on TimeoutException {
      if (!state.hasSession) return;
      state = state.copyWith(
        isAcquiringFix: false,
        recoveryAction: TrackingRecoveryAction.retryFix,
        statusMessage:
            'GPS fix timed out. Move near a window or outdoors and retry.',
      );
    } catch (err) {
      if (!state.hasSession) return;
      await _handleStreamError(err, fromFreshFix: true);
    } finally {
      _capturingFreshFix = false;
      if (state.isAcquiringFix) {
        state = state.copyWith(isAcquiringFix: false);
      }
    }
  }

  Future<void> _onHeartbeatTick() async {
    if (!state.hasSession) return;
    await flushOfflineQueue(employeeId: state.employeeId);
    if (!state.hasSession) return;

    // If tracking was paused by a transient GPS/service interruption (e.g.
    // tunnel, timeout, or toggled location setting while screen locked), check
    // silently on the stationary tick and auto-resume once GPS & permission
    // are healthy — without spamming duplicate interruption alerts.
    if (!state.isActivelyCollecting || state.isInterrupted) {
      final tripId = state.activeTripId;
      final empId = state.employeeId;
      if (tripId == null || empId == null) return;
      try {
        final serviceOn = await _isLocationServiceEnabled();
        if (!serviceOn) return;
        final perm = await _checkPermission();
        if (perm != LocationPermission.always &&
            perm != LocationPermission.whileInUse) {
          return;
        }
        await startForTrackingFieldDuty(
          tripId: tripId,
          employeeId: empId,
          assignmentId: state.assignmentId,
          initialTotalKm: state.totalKm,
          initialValidFixCount: state.validFixCount,
          initialDistancePending: state.distancePending,
          initialLastFixAt: state.lastFixAt,
          initialLastAccuracyMeters: state.lastAccuracyMeters,
          initialLastLatitude: state.lastLatitude,
          initialLastLongitude: state.lastLongitude,
          isTrackingAuthorized: true,
        );
      } catch (_) {
        // Keep paused state until next stationary check or manual recovery.
      }
      return;
    }

    // Self-heal foreground location stream if it was dropped or failed to bind.
    if (_subscription == null ||
        (!_streamReceivedAnyPosition && _streamBindWatchdogDelay != null)) {
      await _attachPositionStream(scheduleBindWatchdog: false);
    }

    // Existing stationary check: if distanceFilter did not emit while stationary
    // and no real device fix was captured recently, request a fresh device reading
    // so server & web stay live and verified.
    final lastFix = state.lastFixAt;
    final ageSeconds =
        lastFix == null ? 9999 : _clock().difference(lastFix).inSeconds.abs();
    if (ageSeconds >= (_heartbeatInterval.inSeconds - 5) &&
        _currentPositionGetter != null) {
      await captureFreshFixNow();
    }
  }

  /// Executes the user-initiated recovery action for the current GPS/permission issue.
  Future<void> performRecoveryAction() async {
    final action = state.recoveryAction;
    final tripId = state.activeTripId;
    final empId = state.employeeId;
    final assignmentId = state.assignmentId;

    switch (action) {
      case TrackingRecoveryAction.enableLocationService:
        await _openLocationSettings();
        if (tripId != null && empId != null) {
          await startForTrackingFieldDuty(
            tripId: tripId,
            employeeId: empId,
            assignmentId: assignmentId,
            initialTotalKm: state.totalKm,
            initialValidFixCount: state.validFixCount,
            initialDistancePending: state.distancePending,
            initialLastFixAt: state.lastFixAt,
            initialLastAccuracyMeters: state.lastAccuracyMeters,
            isTrackingAuthorized: true,
          );
        }
      case TrackingRecoveryAction.requestLocationPermission:
        if (tripId != null && empId != null) {
          await startForTrackingFieldDuty(
            tripId: tripId,
            employeeId: empId,
            assignmentId: assignmentId,
            initialTotalKm: state.totalKm,
            initialValidFixCount: state.validFixCount,
            initialDistancePending: state.distancePending,
            initialLastFixAt: state.lastFixAt,
            initialLastAccuracyMeters: state.lastAccuracyMeters,
            isTrackingAuthorized: true,
          );
        }
      case TrackingRecoveryAction.openAppSettings:
        await _openAppSettings();
      case TrackingRecoveryAction.retryFix:
        if (_subscription == null && tripId != null && empId != null) {
          await startForTrackingFieldDuty(
            tripId: tripId,
            employeeId: empId,
            assignmentId: assignmentId,
            initialTotalKm: state.totalKm,
            initialValidFixCount: state.validFixCount,
            initialDistancePending: state.distancePending,
            initialLastFixAt: state.lastFixAt,
            initialLastAccuracyMeters: state.lastAccuracyMeters,
            isTrackingAuthorized: true,
          );
        } else {
          await captureFreshFixNow();
        }
      case TrackingRecoveryAction.none:
        if (state.hasSession) {
          await flushOfflineQueue(employeeId: empId);
          await captureFreshFixNow();
        }
    }
  }

  Future<void> _handleStreamError(
    Object error, {
    bool fromFreshFix = false,
  }) async {
    final message = error.toString().replaceFirst('Exception: ', '').trim();
    final lower = message.toLowerCase();

    TrackingRecoveryAction action = TrackingRecoveryAction.retryFix;
    String friendly = message.isEmpty ? 'GPS signal interrupted' : message;

    if (error is LocationServiceDisabledException ||
        lower.contains('location service') ||
        lower.contains('gps disabled') ||
        lower.contains('disabled')) {
      action = TrackingRecoveryAction.enableLocationService;
      friendly =
          'GPS is turned off. Turn on Location Services to resume tracking.';
    } else if (error is PermissionDeniedException ||
        lower.contains('denied forever') ||
        lower.contains('permanently denied')) {
      action = lower.contains('forever') || lower.contains('permanently')
          ? TrackingRecoveryAction.openAppSettings
          : TrackingRecoveryAction.requestLocationPermission;
      friendly = action == TrackingRecoveryAction.openAppSettings
          ? 'Location permission is permanently denied. Enable it in App Settings.'
          : 'Location permission was denied. Allow location access to resume tracking.';
    } else if (error is TimeoutException || lower.contains('timeout')) {
      action = TrackingRecoveryAction.retryFix;
      friendly =
          'GPS fix timed out. Move near a window or outdoors and tap Retry GPS Fix.';
      if (fromFreshFix && _subscription != null) {
        state = state.copyWith(
          isAcquiringFix: false,
          recoveryAction: action,
          statusMessage: friendly,
        );
        return;
      }
    }

    await reportInterruption(friendly, recoveryAction: action);
  }

  Future<void> _handlePosition(Position position) async {
    final tripId = state.activeTripId;
    final empId = state.employeeId;
    if (tripId == null || empId == null) return;

    // Update Last Fix Time strictly from the real device reading timestamp
    // (never fabricate a fix timestamp from wall-clock or server metadata).
    final DateTime? deviceFixTime = position.timestamp.millisecondsSinceEpoch > 0
        ? position.timestamp.toLocal()
        : null;

    // If GPS chip returned a very poor accuracy fix (>100m), still display the
    // phone-reported accuracy and real device fix time with guidance, without
    // polluting server distance with noisy coordinates.
    if (position.latitude.isFinite &&
        position.longitude.isFinite &&
        !(position.latitude.abs() < 0.0001 &&
            position.longitude.abs() < 0.0001) &&
        position.accuracy.isFinite &&
        position.accuracy > 100.0) {
      state = state.copyWith(
        isAcquiringFix: false,
        lastFixAt: deviceFixTime,
        lastAccuracyMeters: position.accuracy,
        lastLatitude: position.latitude,
        lastLongitude: position.longitude,
        recoveryAction: TrackingRecoveryAction.retryFix,
        statusMessage:
            'Weak GPS signal (±${position.accuracy.round()} m). Move outdoors for an accurate fix.',
      );
      await _persistSessionState();
      return;
    }

    if (!isValidTrackingPoint(position, _lastAcceptedPosition)) {
      if (state.isAcquiringFix) {
        state = state.copyWith(isAcquiringFix: false);
      }
      return;
    }

    _lastAcceptedPosition = position;

    // Immediately show phone-reported accuracy & real device capture fix time (even offline!).
    state = state.copyWith(
      isActivelyCollecting: true,
      isAcquiringFix: false,
      isInterrupted: false,
      recoveryAction: TrackingRecoveryAction.none,
      lastFixAt: deviceFixTime,
      lastAccuracyMeters: position.accuracy,
      lastLatitude: position.latitude,
      lastLongitude: position.longitude,
    );
    await _persistSessionState();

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

    // Serialize network uploads in strict capture-time order so rapid locked-screen
    // walking fixes on slow cellular never overwrite server totals out of order.
    final uploadTask = _uploadChain.then((_) async {
      if (state.activeTripId != tripId) return;
      try {
        final resp = await _repo.sendTrackingPoints([point]);
        if (state.activeTripId != tripId) return;
        _applyServerAck(resp, fallbackBatchCount: 1);
        await _persistSessionState();
        await flushOfflineQueue(employeeId: empId);
      } catch (err) {
        if (AttendanceDayEngine.isSessionExpiredTrackingError(err)) {
          await stopForSessionExpired();
          return;
        }
        if (state.activeTripId != tripId) return;
        await _enqueueOfflinePoint(empId, {
          ...point,
          'syncedOffline': true,
        });
        state = state.copyWith(
          isActivelyCollecting: true,
          isAcquiringFix: false,
          isInterrupted: false,
          isOffline: true,
          recoveryAction: TrackingRecoveryAction.none,
          statusMessage:
              'Offline — GPS active (±${position.accuracy.round()} m), queued for sync',
          lastFixAt: deviceFixTime,
          lastAccuracyMeters: position.accuracy,
          lastLatitude: position.latitude,
          lastLongitude: position.longitude,
        );
        await _persistSessionState();
      }
    });
    _uploadChain = uploadTask.catchError((_) {});
    await uploadTask;
  }

  void _applyServerAck(
    Map<String, dynamic> resp, {
    required int fallbackBatchCount,
  }) {
    final data = resp['data'];
    if (data is! Map) {
      // Unexpected payload without acknowledgement fields: do not fabricate counts.
      state = state.copyWith(
        isActivelyCollecting: true,
        isAcquiringFix: false,
        isInterrupted: false,
        isOffline: false,
        recoveryAction: TrackingRecoveryAction.none,
        statusMessage: 'Duty tracking active',
      );
      return;
    }

    final confirmedKm = data['confirmedKm'] is num
        ? (data['confirmedKm'] as num).toDouble()
        : (data['totalKm'] is num
            ? (data['totalKm'] as num).toDouble()
            : state.totalKm);

    int nextValidFixCount = state.validFixCount;
    int nextPointsUploaded = state.pointsUploaded;

    if (data['validFixCount'] is num) {
      nextValidFixCount = (data['validFixCount'] as num).toInt();
      nextPointsUploaded = nextValidFixCount;
    } else {
      // Legacy API response fallback: count only explicitly acknowledged entries.
      final ackCount = data['acknowledgedIds'] is List
          ? (data['acknowledgedIds'] as List).length
          : data['batchAccepted'] is num
              ? (data['batchAccepted'] as num).toInt()
              : data['added'] is num
                  ? (data['added'] as num).toInt()
                  : data['accepted'] is num
                      ? (data['accepted'] as num).toInt()
                      : fallbackBatchCount;
      final safeAck = ackCount < 0 ? 0 : ackCount;
      nextValidFixCount = state.validFixCount + safeAck;
      nextPointsUploaded = state.pointsUploaded + safeAck;
    }

    final nextDistancePending = data['distancePending'] is bool
        ? data['distancePending'] as bool
        : nextValidFixCount < 2;

    state = state.copyWith(
      isActivelyCollecting: true,
      isAcquiringFix: false,
      isInterrupted: false,
      isOffline: false,
      recoveryAction: TrackingRecoveryAction.none,
      statusMessage: nextDistancePending
          ? 'Duty tracking active · Waiting for 2nd valid GPS fix'
          : 'Duty tracking active',
      pointsUploaded: nextPointsUploaded,
      validFixCount: nextValidFixCount,
      distancePending: nextDistancePending,
      totalKm: confirmedKm,
    );
  }

  Future<void> reportInterruption(
    String reason, {
    TrackingRecoveryAction recoveryAction = TrackingRecoveryAction.retryFix,
    String? cause,
    String? eventId,
  }) async {
    final tripId = state.activeTripId;
    final empId = state.employeeId;
    final cleanReason =
        reason.trim().isEmpty ? 'GPS signal interrupted' : reason.trim();
    final resolvedCause = (cause != null && cause.trim().isNotEmpty)
        ? cause.trim()
        : canonicalCauseFor(
            recoveryAction: recoveryAction,
            reason: cleanReason,
          );
    state = state.copyWith(
      isActivelyCollecting: false,
      isAcquiringFix: false,
      isInterrupted: true,
      recoveryAction: recoveryAction,
      statusMessage: cleanReason,
    );
    if (tripId == null || tripId.isEmpty) return;

    final now = _clock();
    // Guard only against sub-second duplicate bursts of the exact same cause;
    // distinct repeated interruptions (e.g. 7s apart) are reported with unique eventIds
    // and deduplicated on the server into one open alert row with updated repeatCount & lastSeenAt.
    if (eventId == null &&
        _lastGapReportedAt != null &&
        _lastGapCause == resolvedCause &&
        now.difference(_lastGapReportedAt!).inMilliseconds.abs() < 1000) {
      return;
    }
    _lastGapReportedAt = now;
    _lastGapCause = resolvedCause;

    final gapEvent = <String, dynamic>{
      'eventId': (eventId != null && eventId.trim().isNotEmpty)
          ? eventId.trim()
          : const Uuid().v4(),
      'tripId': tripId,
      'reason': cleanReason,
      'trackingSource': 'flutter_mobile',
      'cause': resolvedCause,
      'occurredAt': now.toUtc().toIso8601String(),
      if (state.lastLatitude != null) 'latitude': state.lastLatitude,
      if (state.lastLongitude != null) 'longitude': state.lastLongitude,
      if (state.lastAccuracyMeters != null)
        'accuracyMeters': state.lastAccuracyMeters,
    };

    try {
      await _repo.reportTrackingGap(
        tripId,
        reason: cleanReason,
        occurredAt: gapEvent['occurredAt'] as String,
        trackingSource: 'flutter_mobile',
        cause: resolvedCause,
        eventId: gapEvent['eventId'] as String,
        latitude: gapEvent['latitude'] as double?,
        longitude: gapEvent['longitude'] as double?,
        accuracyMeters: gapEvent['accuracyMeters'] as double?,
      );
      if (empId != null && empId.isNotEmpty) {
        await flushPendingGapReports(employeeId: empId);
      }
    } catch (_) {
      // Queue failed gap upload with its EXACT eventId so retries never double-count.
      if (empId != null && empId.isNotEmpty) {
        await _enqueuePendingGapReport(empId, gapEvent);
      }
    }
  }

  Future<List<Map<String, dynamic>>> _readGapQueue(String employeeId) async {
    final raw = await _store.readProtectedValue(_gapQueueKey(employeeId));
    if (raw == null || raw.isEmpty) return <Map<String, dynamic>>[];
    final decoded = jsonDecode(raw) as List;
    final list = <Map<String, dynamic>>[];
    final seen = <String>{};
    for (final item in decoded) {
      final map = item is String
          ? Map<String, dynamic>.from(jsonDecode(item) as Map)
          : Map<String, dynamic>.from(item as Map);
      final id = (map['eventId'] ?? '').toString().trim();
      if (id.isNotEmpty && !seen.add(id)) continue;
      list.add(map);
    }
    return list;
  }

  Future<void> _writeGapQueue(
    String employeeId,
    List<Map<String, dynamic>> items,
  ) async {
    final key = _gapQueueKey(employeeId);
    if (items.isEmpty) {
      await _store.deleteProtectedValue(key);
      return;
    }
    final trimmed =
        items.length > 100 ? items.sublist(items.length - 100) : items;
    await _store.writeProtectedValue(
      key,
      jsonEncode(trimmed.map(jsonEncode).toList(growable: false)),
    );
  }

  Future<void> _enqueuePendingGapReport(
    String employeeId,
    Map<String, dynamic> gapEvent,
  ) async {
    try {
      final existing = await _readGapQueue(employeeId);
      final id = (gapEvent['eventId'] ?? '').toString().trim();
      if (id.isNotEmpty &&
          existing.any((e) => (e['eventId'] ?? '').toString().trim() == id)) {
        return;
      }
      existing.add(gapEvent);
      await _writeGapQueue(employeeId, existing);
    } catch (_) {
      // Non-fatal
    }
  }

  Future<void> flushPendingGapReports({String? employeeId}) async {
    if (_flushingGaps) return;
    final empId = employeeId ?? state.employeeId;
    if (empId == null || empId.isEmpty) return;

    _flushingGaps = true;
    try {
      final queued = await _readGapQueue(empId);
      if (queued.isEmpty) return;
      final acknowledged = <String>{};
      for (final gap in queued) {
        final tId = (gap['tripId'] ?? '').toString().trim();
        final evId = (gap['eventId'] ?? '').toString().trim();
        if (tId.isEmpty) {
          if (evId.isNotEmpty) acknowledged.add(evId);
          continue;
        }
        try {
          await _repo.reportTrackingGap(
            tId,
            reason: (gap['reason'] ?? 'GPS signal interrupted').toString(),
            occurredAt: gap['occurredAt']?.toString(),
            trackingSource:
                (gap['trackingSource'] ?? 'flutter_mobile').toString(),
            cause: gap['cause']?.toString(),
            eventId: evId.isNotEmpty ? evId : null,
            latitude: gap['latitude'] is num
                ? (gap['latitude'] as num).toDouble()
                : null,
            longitude: gap['longitude'] is num
                ? (gap['longitude'] as num).toDouble()
                : null,
            accuracyMeters: gap['accuracyMeters'] is num
                ? (gap['accuracyMeters'] as num).toDouble()
                : null,
          );
          if (evId.isNotEmpty) acknowledged.add(evId);
        } catch (err) {
          if (AttendanceDayEngine.isSessionExpiredTrackingError(err)) {
            await _store.deleteProtectedValue(_gapQueueKey(empId));
            return;
          }
          break; // Still offline; keep exact eventId for next retry
        }
      }
      if (acknowledged.isNotEmpty) {
        final latest = await _readGapQueue(empId);
        final remaining = latest
            .where((g) => !acknowledged.contains((g['eventId'] ?? '').toString().trim()))
            .toList();
        await _writeGapQueue(empId, remaining);
      }
    } finally {
      _flushingGaps = false;
    }
  }

  Future<List<Map<String, dynamic>>> _readQueue(String employeeId) async {
    final raw = await _store.readProtectedValue(_queueKey(employeeId));
    if (raw == null || raw.isEmpty) return <Map<String, dynamic>>[];
    final decoded = jsonDecode(raw) as List;
    final points = <Map<String, dynamic>>[];
    final seenIds = <String>{};
    for (final item in decoded) {
      final map = item is String
          ? Map<String, dynamic>.from(jsonDecode(item) as Map)
          : Map<String, dynamic>.from(item as Map);
      final id = (map['id'] ?? '').toString().trim();
      if (id.isNotEmpty && !seenIds.add(id)) continue;
      points.add(map);
    }
    return points;
  }

  Future<int> _readQueuedCount(String employeeId) async {
    try {
      return (await _readQueue(employeeId)).length;
    } catch (_) {
      return 0;
    }
  }

  Future<void> _writeQueue(
    String employeeId,
    List<Map<String, dynamic>> points,
  ) async {
    final key = _queueKey(employeeId);
    if (points.isEmpty) {
      await _store.deleteProtectedValue(key);
      state = state.copyWith(queuedOfflineCount: 0);
      return;
    }
    final trimmed =
        points.length > 500 ? points.sublist(points.length - 500) : points;
    final encoded = trimmed.map(jsonEncode).toList(growable: false);
    await _store.writeProtectedValue(key, jsonEncode(encoded));
    state = state.copyWith(queuedOfflineCount: trimmed.length);
  }

  Future<void> _enqueueOfflinePoint(
    String employeeId,
    Map<String, dynamic> point,
  ) async {
    final existing = await _readQueue(employeeId);
    final id = (point['id'] ?? '').toString().trim();
    if (id.isNotEmpty &&
        existing.any((item) => (item['id'] ?? '').toString().trim() == id)) {
      state = state.copyWith(queuedOfflineCount: existing.length);
      return;
    }
    existing.add(point);
    await _writeQueue(employeeId, existing);
  }

  Future<void> flushOfflineQueue({String? employeeId}) async {
    if (_flushingQueue) return;
    final empId = employeeId ?? state.employeeId;
    if (empId == null || empId.isEmpty) return;

    _flushingQueue = true;
    try {
      // Flush any pending interruption gap events first (with stable eventIds) before newer fixes
      await flushPendingGapReports(employeeId: empId);

      final points = await _readQueue(empId);
      if (points.isEmpty) {
        if (state.queuedOfflineCount != 0) {
          state = state.copyWith(queuedOfflineCount: 0);
        }
        return;
      }

      // Sync in strict capture-time order so the server always processes sequentially.
      points.sort((a, b) {
        final ta = DateTime.tryParse('${a['recordedAt'] ?? ''}')
                ?.millisecondsSinceEpoch ??
            0;
        final tb = DateTime.tryParse('${b['recordedAt'] ?? ''}')
                ?.millisecondsSinceEpoch ??
            0;
        return ta.compareTo(tb);
      });

      final sentIds = points
          .map((p) => (p['id'] ?? '').toString().trim())
          .where((id) => id.isNotEmpty)
          .toSet();

      final resp = await _repo.sendTrackingPoints(points);

      // Remove only the acknowledged IDs so any newly captured offline points
      // appended while the network request was in flight remain safely queued.
      final latestQueue = await _readQueue(empId);
      final remaining = latestQueue
          .where((p) => !sentIds.contains((p['id'] ?? '').toString().trim()))
          .toList();
      await _writeQueue(empId, remaining);

      _applyServerAck(resp, fallbackBatchCount: points.length);
      await _persistSessionState();
    } catch (err) {
      if (AttendanceDayEngine.isSessionExpiredTrackingError(err)) {
        await _store.deleteProtectedValue(_queueKey(empId));
        await stopForSessionExpired();
        return;
      }
      // Keep points queued offline until connectivity returns; never mark synced.
      state = state.copyWith(isOffline: true);
    } finally {
      _flushingQueue = false;
    }
  }

  /// Stops active GPS collection immediately when the backend expires the attendance session
  /// (e.g. at 05:00 AM cutoff or Miss Punch Out) without retrying dead points.
  Future<void> stopForSessionExpired() async {
    final empId = state.employeeId;
    await _subscription?.cancel();
    _subscription = null;
    _heartbeatTimer?.cancel();
    _heartbeatTimer = null;
    _streamBindWatchdogTimer?.cancel();
    _streamBindWatchdogTimer = null;
    _streamReceivedAnyPosition = false;
    _lastAcceptedPosition = null;
    if (empId != null && empId.isNotEmpty) {
      await _store.deleteProtectedValue(_queueKey(empId));
      await _store.deleteProtectedValue(_gapQueueKey(empId));
      await _clearPersistedSession(empId);
    }
    state = DutyTrackingState(
      isActivelyCollecting: false,
      isAcquiringFix: false,
      isInterrupted: false,
      isOffline: false,
      recoveryAction: TrackingRecoveryAction.none,
      statusMessage: 'Tracking stopped — attendance session expired',
      totalKm: state.totalKm,
      pointsUploaded: state.pointsUploaded,
      validFixCount: state.validFixCount,
      distancePending: state.distancePending,
      queuedOfflineCount: 0,
    );
  }

  /// Stops active GPS collection immediately upon Punch Out or explicit End Session.
  /// Flushes any queued offline points first and clears persisted session state.
  /// Guarantees tracking NEVER continues after session end.
  Future<void> stopForPunchOut({
    double? finalTotalKm,
    bool flushPending = true,
  }) async {
    final empId = state.employeeId;
    await _subscription?.cancel();
    _subscription = null;
    _heartbeatTimer?.cancel();
    _heartbeatTimer = null;
    _streamBindWatchdogTimer?.cancel();
    _streamBindWatchdogTimer = null;
    _streamReceivedAnyPosition = false;
    _lastAcceptedPosition = null;
    if (flushPending && empId != null && empId.isNotEmpty) {
      await flushOfflineQueue(employeeId: empId);
    }
    await _clearPersistedSession(empId);
    state = DutyTrackingState(
      isActivelyCollecting: false,
      isAcquiringFix: false,
      isInterrupted: false,
      isOffline: false,
      recoveryAction: TrackingRecoveryAction.none,
      statusMessage: 'Tracking stopped after session ended',
      totalKm: finalTotalKm ?? state.totalKm,
      pointsUploaded: state.pointsUploaded,
      validFixCount: state.validFixCount,
      distancePending: finalTotalKm != null ? false : state.distancePending,
      queuedOfflineCount: 0,
    );
  }

  @override
  void dispose() {
    unawaited(_subscription?.cancel());
    _heartbeatTimer?.cancel();
    _streamBindWatchdogTimer?.cancel();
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
