import 'dart:convert';

import 'package:camera/camera.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:geolocator/geolocator.dart';
import 'package:intl/intl.dart';
import 'package:uuid/uuid.dart';

import '../../../app/providers.dart';
import '../../../core/theme/app_tokens.dart';
import '../../auth/application/auth_controller.dart';
import '../../tracking/application/duty_tracking_controller.dart';
import '../application/attendance_permissions.dart';

const _faceImageChannel = MethodChannel('com.businz.hrms/document_picker');

/// Compresses captured face attendance bytes natively on Android into a crisp
/// lightweight KB-sized JPEG (<= 55 KB, max 420px) before upload.
/// Falls back cleanly to raw bytes on non-Android/test environments.
Future<Uint8List> compressFacePhotoBytes(Uint8List rawBytes) async {
  if (rawBytes.length <= 40 * 1024) return rawBytes;
  try {
    final compressed = await _faceImageChannel.invokeMethod<Uint8List>(
      'compressImage',
      <String, dynamic>{
        'bytes': rawBytes,
        'maxDimension': 420,
        'quality': 62,
        'targetMaxBytes': 55 * 1024,
      },
    );
    if (compressed != null && compressed.isNotEmpty) {
      return compressed;
    }
  } catch (_) {
    // Fallback to raw bytes; backend sharp compressor still enforces KB storage.
  }
  return rawBytes;
}

/// Encodes captured camera image bytes into a browser- & API-compatible
/// `data:image/<mime>;base64,...` data URI so face attendance photos render
/// consistently on both Web and Mobile Attendance Logs.
String formatFacePhotoDataUri(Uint8List bytes) {
  var mime = 'image/jpeg';
  if (bytes.length >= 4 &&
      bytes[0] == 0x89 &&
      bytes[1] == 0x50 &&
      bytes[2] == 0x4E &&
      bytes[3] == 0x47) {
    mime = 'image/png';
  } else if (bytes.length >= 12 &&
      bytes[0] == 0x52 &&
      bytes[1] == 0x49 &&
      bytes[2] == 0x46 &&
      bytes[3] == 0x46 &&
      bytes[8] == 0x57 &&
      bytes[9] == 0x45 &&
      bytes[10] == 0x42 &&
      bytes[11] == 0x50) {
    mime = 'image/webp';
  } else if (bytes.length >= 3 &&
      bytes[0] == 0x47 &&
      bytes[1] == 0x49 &&
      bytes[2] == 0x46) {
    mime = 'image/gif';
  }
  return 'data:$mime;base64,${base64Encode(bytes)}';
}

/// Direct full-screen Front Camera Face Attendance screen.
/// When [autoPunch] is true (default), tapping Face Attendance checks Camera
/// and Location permissions/services immediately (prompting the user to Allow
/// or Turn On if either is off), opens the clean full-screen front camera
/// without an obstructing face oval, loads today's shift state & GPS in
/// parallel, captures the photo on shutter tap, submits verified Punch In /
/// Punch Out, and shows a crisp confirmation dialog before returning to Home.
class FaceCaptureScreen extends ConsumerStatefulWidget {
  const FaceCaptureScreen({super.key, this.autoPunch = false});

  final bool autoPunch;

  @override
  ConsumerState<FaceCaptureScreen> createState() => _FaceCaptureScreenState();
}

class _FaceCaptureScreenState extends ConsumerState<FaceCaptureScreen>
    with WidgetsBindingObserver {
  CameraController? _controller;
  bool _capturing = false;
  bool _initializingCamera = false;
  bool _promptingPermissions = false;
  bool _cameraPermissionBlocked = false;
  String? _statusStep;
  String? _error;

  // Auto-punch shift status & pre-warmed GPS
  Map<String, dynamic>? _shiftStatus;
  bool _loadingShift = false;
  Position? _prewarmedPosition;
  LocationReadiness _locationReadiness = LocationReadiness.ready;

  AttendancePermissionsService get _perms =>
      ref.read(attendancePermissionsServiceProvider);

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    if (widget.autoPunch) {
      _loadShiftStatus();
    }
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _bootstrapPermissionsAndCamera();
    });
  }

  Future<void> _bootstrapPermissionsAndCamera() async {
    if (_promptingPermissions) return;
    _promptingPermissions = true;
    try {
      // 1. Ensure Camera permission is granted; immediately prompt Allow if off.
      final cameraAllowed =
          await _perms.ensureCameraPermissionWithPrompt(context);
      if (!mounted) return;
      if (!cameraAllowed) {
        setState(() {
          _cameraPermissionBlocked = true;
          _error =
              'Camera access is turned off. Allow Camera to use Face Attendance.';
        });
      } else {
        // Start camera warm-up immediately without blocking Location prompt.
        _initialize();
      }

      // 2. Proactively check Location permission & GPS toggle immediately when
      //    opening Face Attendance so OFF location prompts Allow / Turn On
      //    right away instead of failing after capture.
      if (!mounted) return;
      final readiness = await _perms.ensureLocationReadyWithPrompt(context);
      if (!mounted) return;
      setState(() => _locationReadiness = readiness);
      if (readiness == LocationReadiness.ready) {
        _prewarmGps();
      }
    } finally {
      _promptingPermissions = false;
    }
  }

  Future<void> _loadShiftStatus() async {
    setState(() => _loadingShift = true);
    try {
      final user = ref.read(authControllerProvider).value ??
          await ref.read(authControllerProvider.future);
      if (user != null) {
        final raw =
            await ref.read(hrmsRepositoryProvider).shiftStatus(user.employeeId);
        final data = raw['data'] is Map
            ? Map<String, dynamic>.from(raw['data'] as Map)
            : Map<String, dynamic>.from(raw);
        if (mounted) {
          setState(() => _shiftStatus = data);
        }
      }
    } catch (_) {
      // If status fails to preload, we re-fetch on capture tap.
    } finally {
      if (mounted) setState(() => _loadingShift = false);
    }
  }

  Future<void> _prewarmGps() async {
    try {
      final readiness = await _perms.checkLocationReadiness();
      if (!mounted) return;
      setState(() => _locationReadiness = readiness);
      if (readiness != LocationReadiness.ready) return;
      final pos =
          await _perms.getCurrentPosition(timeLimit: const Duration(seconds: 12));
      if (mounted) _prewarmedPosition = pos;
    } catch (_) {
      // GPS will be fetched interactively when capturing if needed.
    }
  }

  Future<void> _initialize() async {
    if (_initializingCamera) return;
    _initializingCamera = true;
    try {
      final cameras = await availableCameras();
      if (cameras.isEmpty) {
        throw CameraException('NO_CAMERA', 'No camera was found.');
      }
      final selected = cameras.firstWhere(
        (camera) => camera.lensDirection == CameraLensDirection.front,
        orElse: () => cameras.first,
      );
      final controller = CameraController(
        selected,
        ResolutionPreset.medium,
        enableAudio: false,
        imageFormatGroup: ImageFormatGroup.jpeg,
      );
      await controller.initialize();
      if (!mounted) {
        await controller.dispose();
        return;
      }
      setState(() {
        _controller = controller;
        _error = null;
        _cameraPermissionBlocked = false;
      });
    } on CameraException catch (error) {
      final denied = error.code.toLowerCase().contains('denied') ||
          error.code.toLowerCase().contains('permission');
      if (mounted) {
        setState(() {
          _cameraPermissionBlocked = denied;
          _error = _friendly(error);
        });
      }
    } catch (error) {
      if (mounted) setState(() => _error = error.toString());
    } finally {
      _initializingCamera = false;
    }
  }

  Future<void> _recheckOnResume() async {
    // Re-check camera when returning from Settings (even if _controller is null).
    if (_controller == null || !_controller!.value.isInitialized) {
      final camState = await _perms.checkCameraPermission();
      if (!mounted) return;
      if (camState == CameraPermissionState.granted ||
          camState == CameraPermissionState.unknown) {
        setState(() {
          _error = null;
          _cameraPermissionBlocked = false;
        });
        await _initialize();
      }
    }

    // Re-check Location Services & Permission and auto-prewarm GPS.
    final readiness = await _perms.checkLocationReadiness();
    if (!mounted) return;
    setState(() => _locationReadiness = readiness);
    if (readiness == LocationReadiness.ready) {
      _prewarmGps();
    }

    // Refresh authoritative shift status on app resume so midnight / 05:00 AM transitions
    // immediately reflect the current attendance session (Punch Out vs fresh Punch In).
    if (widget.autoPunch) {
      await _loadShiftStatus();
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.inactive) {
      final controller = _controller;
      if (controller != null) {
        controller.dispose();
        _controller = null;
      }
    } else if (state == AppLifecycleState.resumed) {
      _recheckOnResume();
    }
  }

  Future<void> _promptForLocation() async {
    if (_promptingPermissions) return;
    _promptingPermissions = true;
    try {
      final readiness = await _perms.ensureLocationReadyWithPrompt(context);
      if (!mounted) return;
      setState(() => _locationReadiness = readiness);
      if (readiness == LocationReadiness.ready) {
        _prewarmGps();
      }
    } finally {
      _promptingPermissions = false;
    }
  }

  Future<void> _retryCameraPermission() async {
    setState(() => _error = null);
    final allowed = await _perms.ensureCameraPermissionWithPrompt(context);
    if (!mounted) return;
    if (!allowed) {
      setState(() {
        _cameraPermissionBlocked = true;
        _error =
            'Camera access is turned off. Allow Camera to use Face Attendance.';
      });
      return;
    }
    await _initialize();
  }

  Future<Position?> _resolvePosition() async {
    if (_prewarmedPosition != null) {
      final age = DateTime.now()
          .difference(_prewarmedPosition!.timestamp)
          .inSeconds
          .abs();
      if (age <= 45 && await _perms.isLocationServiceEnabled()) {
        return _prewarmedPosition!;
      }
    }

    var readiness = await _perms.checkLocationReadiness();
    if (readiness != LocationReadiness.ready) {
      if (!mounted) return null;
      readiness = await _perms.ensureLocationReadyWithPrompt(context);
      if (!mounted) return null;
      setState(() => _locationReadiness = readiness);
      if (readiness != LocationReadiness.ready) {
        return null;
      }
    }

    return _perms.getCurrentPosition(timeLimit: const Duration(seconds: 25));
  }

  Future<void> _capture() async {
    final controller = _controller;
    if (controller == null || !controller.value.isInitialized || _capturing) {
      return;
    }
    setState(() {
      _capturing = true;
      _statusStep = 'Capturing photo…';
    });
    try {
      // Ensure Location is ready before submitting punch (prompts Allow/Turn On if off)
      Position? location;
      if (widget.autoPunch) {
        if (mounted) setState(() => _statusStep = 'Checking location…');
        location = await _resolvePosition();
        if (location == null || !mounted) return;
      }

      if (mounted) setState(() => _statusStep = 'Capturing photo…');
      final file = await controller.takePicture();
      final rawBytes = await file.readAsBytes();
      final bytes = await compressFacePhotoBytes(rawBytes);
      final photoBase64 = formatFacePhotoDataUri(bytes);

      if (!widget.autoPunch) {
        if (mounted) Navigator.pop(context, photoBase64);
        return;
      }

      final user = ref.read(authControllerProvider).value ??
          await ref.read(authControllerProvider.future);
      if (user == null) {
        throw Exception('Please sign in again to record attendance.');
      }

      final repo = ref.read(hrmsRepositoryProvider);
      // Always refresh authoritative shift status right before punching so 05:00 AM day cutoffs
      // or expired sessions never submit a stale action/shiftDate.
      if (mounted) setState(() => _statusStep = 'Checking shift status…');
      var status = _shiftStatus;
      try {
        final raw = await repo.shiftStatus(
          user.employeeId,
          forceRefresh: true,
        );
        status = raw['data'] is Map
            ? Map<String, dynamic>.from(raw['data'] as Map)
            : Map<String, dynamic>.from(raw);
        if (mounted) _shiftStatus = status;
      } catch (_) {
        if (status == null) rethrow;
      }

      final canOut = status['canCheckOut'] == true;
      final canIn = status['canCheckIn'] == true;
      if (!canIn && !canOut) {
        final msg = (status['message'] ?? '').toString().trim();
        throw Exception(
          msg.isNotEmpty
              ? msg
              : 'Today\'s attendance shift is already completed.',
        );
      }

      if (mounted) setState(() => _statusStep = 'Verifying face…');
      await repo.verifyFace(user.employeeId, photoBase64);

      if (mounted) {
        setState(() => _statusStep =
            canOut ? 'Recording Punch Out…' : 'Recording Punch In…');
      }
      final gps = location!;
      final result = await repo.punch({
        'employeeId': user.employeeId,
        'type': canOut ? 'OUT' : 'IN',
        'method': 'Face Recognition',
        'locationLat': gps.latitude,
        'locationLng': gps.longitude,
        'accuracyMeters': gps.accuracy,
        'locationTimestamp': gps.timestamp.toUtc().toIso8601String(),
        'locationAddress': '',
        'photoBase64': photoBase64,
        'idempotencyKey': const Uuid().v4(),
        'gpsReadingAgeMs':
            DateTime.now().difference(gps.timestamp).inMilliseconds.abs(),
        'gpsSampleCount': 1,
        'browserDeviceCategory': 'Flutter Mobile',
        if (status['shiftDate'] != null) 'shiftDate': status['shiftDate'],
        if (status['assignedShift'] is Map &&
            status['assignedShift']['id'] != null)
          'shiftId': status['assignedShift']['id'],
      });

      if (!mounted) return;
      final data = result['data'];
      final record =
          data is Map ? Map<String, dynamic>.from(data) : <String, dynamic>{};
      final rawTime = canOut
          ? record['checkOut'] ?? record['check_out']
          : record['checkIn'] ?? record['check_in'];
      final formattedTime = rawTime == null
          ? DateFormat('hh:mm a').format(DateTime.now())
          : _formatTime(rawTime.toString());

      final resolvedMethod = (record['attendanceMethod'] ??
              status['attendanceMethod'] ??
              user.normalizedAttendanceMethod)
          .toString()
          .trim();
      final isTrackingField = resolvedMethod.toLowerCase() == 'tracking field' ||
          status['trackingRequired'] == true;
      final trackingSession = record['trackingSession'] is Map
          ? Map<String, dynamic>.from(record['trackingSession'] as Map)
          : null;
      final tripId = (trackingSession?['id'] ??
              record['trackingSessionId'] ??
              '')
          .toString()
          .trim();
      final travelKmRaw = trackingSession?['totalKm'] ?? record['travelKm'];
      final travelKm = travelKmRaw is num ? travelKmRaw.toDouble() : null;

      final confirmedAddress = (canOut
              ? (record['checkOutLocation'] ?? record['locationAddress'] ?? '')
              : (record['checkInLocation'] ?? record['locationAddress'] ?? ''))
          .toString()
          .trim();

      // Authoritative Tracking Field lifecycle: start on Punch In (automatically
      // acquiring the first live device GPS fix), stop on Punch Out.
      // Flexible & Face Attendance NEVER start continuous GPS tracking, though
      // Punch Out always stops any active assigned Field Duty session too.
      final trackingCtrl = ref.read(dutyTrackingControllerProvider.notifier);
      if (isTrackingField && !canOut && tripId.isNotEmpty) {
        await trackingCtrl.startForTrackingFieldDuty(
          tripId: tripId,
          employeeId: user.employeeId,
          initialTotalKm: travelKm ?? 0.0,
          initialValidFixCount: 1,
          initialDistancePending: true,
          punchInLatitude: gps.latitude,
          punchInLongitude: gps.longitude,
          punchInAddress: confirmedAddress,
          punchInRecordedAt: gps.timestamp,
          isTrackingAuthorized: true,
        );
      } else if (canOut &&
          (isTrackingField ||
              ref.read(dutyTrackingControllerProvider).hasSession)) {
        await trackingCtrl.stopForPunchOut(finalTotalKm: travelKm);
      }

      ref.read(attendanceSyncTickProvider.notifier).state++;
      ref.read(homeRefreshTickProvider.notifier).state++;

      final detailsLines = <String>[
        'Verified at $formattedTime · $resolvedMethod',
        if (confirmedAddress.isNotEmpty) confirmedAddress,
        if (isTrackingField && !canOut && tripId.isNotEmpty)
          'Duty GPS tracking active until Punch Out.',
        if (isTrackingField && canOut && travelKm != null)
          'Duty tracking stopped · Travel: ${travelKm.toStringAsFixed(2)} km',
      ];

      if (!mounted) return;
      await showDialog<void>(
        context: context,
        barrierDismissible: false,
        builder: (ctx) => AlertDialog(
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(AppTokens.radiusDialog),
          ),
          icon: Container(
            width: 64,
            height: 64,
            decoration: const BoxDecoration(
              color: AppTokens.successBg,
              shape: BoxShape.circle,
            ),
            child: const Icon(
              Icons.check_circle_rounded,
              color: AppTokens.brandEmerald,
              size: 42,
            ),
          ),
          title: Text(
            canOut ? 'Successfully Punched Out' : 'Successfully Punched In',
            textAlign: TextAlign.center,
            style: const TextStyle(fontWeight: FontWeight.w800),
          ),
          content: Text(
            detailsLines.join('\n'),
            textAlign: TextAlign.center,
          ),
          actionsAlignment: MainAxisAlignment.center,
          actions: [
            SizedBox(
              width: double.infinity,
              child: FilledButton(
                onPressed: () => Navigator.pop(ctx),
                child: const Text('Done'),
              ),
            ),
          ],
        ),
      );
      if (mounted) Navigator.pop(context, true);
    } on CameraException catch (error) {
      if (mounted) setState(() => _error = _friendly(error));
    } catch (error) {
      if (mounted) {
        final message = error.toString().replaceFirst('Exception: ', '');
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(message),
            backgroundColor: Theme.of(context).colorScheme.error,
          ),
        );
      }
    } finally {
      if (mounted) {
        setState(() {
          _capturing = false;
          _statusStep = null;
        });
      }
    }
  }

  static String _formatTime(String value) {
    final parsed = DateTime.tryParse(value);
    return parsed == null
        ? value
        : DateFormat('hh:mm a').format(parsed.toLocal());
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _controller?.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final authUser = ref.watch(authControllerProvider).value;
    // If Super Admin turns off Live Face Attendance while this screen is open,
    // smoothly return the employee to Home without showing a lock screen.
    if (authUser != null && !authUser.hasModule('face_attendance')) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (!mounted) return;
        Navigator.of(context).popUntil((route) => route.isFirst);
      });
      return const Scaffold(body: SizedBox.shrink());
    }
    final methodLabel = (_shiftStatus?['attendanceMethod'] ??
            authUser?.normalizedAttendanceMethod ??
            'Face Attendance')
        .toString()
        .trim();
    final controller = _controller;
    final canOut = _shiftStatus?['canCheckOut'] == true;
    final canIn = _shiftStatus?['canCheckIn'] == true;
    final isCompleted =
        widget.autoPunch && _shiftStatus != null && !canIn && !canOut;
    final actionBadge = !widget.autoPunch
        ? 'Face Verification'
        : _loadingShift
            ? 'Face Attendance'
            : canOut
                ? 'Punch Out'
                : isCompleted
                    ? 'Shift Completed'
                    : 'Punch In';

    return Scaffold(
      backgroundColor: Colors.black,
      body: _error != null
          ? _CameraError(
              message: _error!,
              isPermissionError: _cameraPermissionBlocked,
              onAllow: _retryCameraPermission,
              onOpenSettings: () => _perms.openAppSettings(),
            )
          : controller == null || !controller.value.isInitialized
              ? const Center(
                  child: CircularProgressIndicator(color: Colors.white),
                )
              : Stack(
                  fit: StackFit.expand,
                  children: [
                    ClipRect(
                      child: _FullScreenPreview(controller: controller),
                    ),
                    const DecoratedBox(
                      decoration: BoxDecoration(
                        gradient: LinearGradient(
                          begin: Alignment.topCenter,
                          end: Alignment.bottomCenter,
                          colors: [
                            Color(0x99000000),
                            Colors.transparent,
                            Colors.transparent,
                            Color(0xC8000000),
                          ],
                          stops: [0, .22, .64, 1],
                        ),
                      ),
                    ),
                    SafeArea(
                      child: Padding(
                        padding: const EdgeInsets.fromLTRB(16, 10, 16, 28),
                        child: Column(
                          children: [
                            Row(
                              children: [
                                IconButton.filledTonal(
                                  onPressed: _capturing
                                      ? null
                                      : () => Navigator.pop(context),
                                  style: IconButton.styleFrom(
                                    backgroundColor: const Color(0x73000000),
                                    foregroundColor: Colors.white,
                                  ),
                                  icon: const Icon(Icons.close_rounded),
                                  tooltip: 'Close camera',
                                ),
                                Expanded(
                                  child: Text(
                                    actionBadge,
                                    textAlign: TextAlign.center,
                                    style: const TextStyle(
                                      color: Colors.white,
                                      fontSize: 18,
                                      fontWeight: FontWeight.w800,
                                    ),
                                  ),
                                ),
                                const SizedBox(width: 48),
                              ],
                            ),
                            const SizedBox(height: 10),
                            if (_locationReadiness != LocationReadiness.ready)
                              InkWell(
                                onTap: _promptForLocation,
                                borderRadius: BorderRadius.circular(999),
                                child: Container(
                                  padding: const EdgeInsets.symmetric(
                                    horizontal: 14,
                                    vertical: 8,
                                  ),
                                  decoration: BoxDecoration(
                                    color: AppTokens.warning
                                        .withValues(alpha: 0.92),
                                    borderRadius: BorderRadius.circular(999),
                                  ),
                                  child: Row(
                                    mainAxisSize: MainAxisSize.min,
                                    children: [
                                      const Icon(
                                        Icons.location_off_rounded,
                                        color: Colors.white,
                                        size: 16,
                                      ),
                                      const SizedBox(width: 6),
                                      Text(
                                        _locationReadiness ==
                                                LocationReadiness
                                                    .serviceDisabled
                                            ? '${DateFormat('hh:mm a').format(DateTime.now())} · Location is off · Tap to Turn On'
                                            : '${DateFormat('hh:mm a').format(DateTime.now())} · Location permission off · Tap to Allow',
                                        style: const TextStyle(
                                          color: Colors.white,
                                          fontSize: 12,
                                          fontWeight: FontWeight.w700,
                                        ),
                                      ),
                                    ],
                                  ),
                                ),
                              )
                            else
                              Wrap(
                                alignment: WrapAlignment.center,
                                crossAxisAlignment: WrapCrossAlignment.center,
                                spacing: 8,
                                runSpacing: 6,
                                children: [
                                  Container(
                                    padding: const EdgeInsets.symmetric(
                                      horizontal: 14,
                                      vertical: 7,
                                    ),
                                    decoration: BoxDecoration(
                                      color: const Color(0x73000000),
                                      borderRadius: BorderRadius.circular(999),
                                      border: Border.all(
                                        color:
                                            Colors.white.withValues(alpha: 0.18),
                                      ),
                                    ),
                                    child: Row(
                                      mainAxisSize: MainAxisSize.min,
                                      children: [
                                        Icon(
                                          Icons.my_location_rounded,
                                          color: _prewarmedPosition != null
                                              ? AppTokens.brandEmerald
                                              : Colors.white70,
                                          size: 14,
                                        ),
                                        const SizedBox(width: 6),
                                        Text(
                                          _prewarmedPosition != null
                                              ? '$methodLabel · GPS ±${_prewarmedPosition!.accuracy.round()}m'
                                              : '$methodLabel · Checking GPS…',
                                          style: const TextStyle(
                                            color: Colors.white,
                                            fontSize: 12,
                                            fontWeight: FontWeight.w700,
                                          ),
                                        ),
                                      ],
                                    ),
                                  ),
                                  InkWell(
                                    onTap: _capturing ? null : _prewarmGps,
                                    borderRadius: BorderRadius.circular(999),
                                    child: Container(
                                      padding: const EdgeInsets.symmetric(
                                        horizontal: 10,
                                        vertical: 7,
                                      ),
                                      decoration: BoxDecoration(
                                        color: const Color(0x880E7490),
                                        borderRadius:
                                            BorderRadius.circular(999),
                                        border: Border.all(
                                          color: Colors.white
                                              .withValues(alpha: 0.25),
                                        ),
                                      ),
                                      child: const Row(
                                        mainAxisSize: MainAxisSize.min,
                                        children: [
                                          Icon(
                                            Icons.refresh_rounded,
                                            color: Colors.white,
                                            size: 13,
                                          ),
                                          SizedBox(width: 4),
                                          Text(
                                            'Retry GPS',
                                            style: TextStyle(
                                              color: Colors.white,
                                              fontSize: 11.5,
                                              fontWeight: FontWeight.w700,
                                            ),
                                          ),
                                        ],
                                      ),
                                    ),
                                  ),
                                ],
                              ),
                            const Spacer(),
                            Container(
                              padding: const EdgeInsets.symmetric(
                                horizontal: 16,
                                vertical: 8,
                              ),
                              decoration: BoxDecoration(
                                color: const Color(0x88000000),
                                borderRadius: BorderRadius.circular(999),
                              ),
                              child: Text(
                                _capturing
                                    ? (_statusStep ?? 'Verifying…')
                                    : isCompleted
                                        ? 'Today\'s shift is already completed'
                                        : widget.autoPunch
                                            ? (canOut
                                                ? 'Tap button to Punch Out'
                                                : 'Tap button to Punch In')
                                            : 'Tap button to capture photo',
                                style: const TextStyle(
                                  color: Colors.white,
                                  fontSize: 13,
                                  fontWeight: FontWeight.w700,
                                ),
                              ),
                            ),
                            const SizedBox(height: 18),
                            if (isCompleted)
                              FilledButton(
                                onPressed: () => Navigator.pop(context),
                                child: const Text('Back to Home'),
                              )
                            else
                              Semantics(
                                button: true,
                                label: canOut
                                    ? 'Capture & Punch Out'
                                    : 'Capture & Punch In',
                                child: InkWell(
                                  onTap: _capturing ? null : _capture,
                                  customBorder: const CircleBorder(),
                                  child: Container(
                                    width: 82,
                                    height: 82,
                                    padding: const EdgeInsets.all(5),
                                    decoration: BoxDecoration(
                                      shape: BoxShape.circle,
                                      border: Border.all(
                                        color: Colors.white,
                                        width: 3.5,
                                      ),
                                    ),
                                    child: DecoratedBox(
                                      decoration: BoxDecoration(
                                        shape: BoxShape.circle,
                                        gradient: _capturing
                                            ? null
                                            : LinearGradient(
                                                colors: canOut
                                                    ? const [
                                                        AppTokens.brandOcean,
                                                        AppTokens.brandPrimary,
                                                      ]
                                                    : const [
                                                        AppTokens.brandEmerald,
                                                        AppTokens.brandPrimary,
                                                      ],
                                              ),
                                        color:
                                            _capturing ? Colors.white54 : null,
                                      ),
                                      child: _capturing
                                          ? const Padding(
                                              padding: EdgeInsets.all(18),
                                              child: CircularProgressIndicator(
                                                strokeWidth: 3,
                                                color: Colors.white,
                                              ),
                                            )
                                          : const Icon(
                                              Icons.camera_alt_rounded,
                                              color: Colors.white,
                                              size: 32,
                                            ),
                                    ),
                                  ),
                                ),
                              ),
                          ],
                        ),
                      ),
                    ),
                  ],
                ),
    );
  }

  static String _friendly(CameraException error) {
    if (error.code.toLowerCase().contains('denied') ||
        error.code.toLowerCase().contains('permission')) {
      return 'Camera access is turned off. Allow Camera to use Face Attendance.';
    }
    return error.description ?? 'The camera could not be opened.';
  }
}

class _FullScreenPreview extends StatelessWidget {
  const _FullScreenPreview({required this.controller});

  final CameraController controller;

  @override
  Widget build(BuildContext context) {
    final screen = MediaQuery.sizeOf(context);
    var scale = screen.aspectRatio * controller.value.aspectRatio;
    if (scale < 1) scale = 1 / scale;
    return Transform.scale(
      scale: scale,
      child: Center(child: CameraPreview(controller)),
    );
  }
}

class _CameraError extends StatelessWidget {
  const _CameraError({
    required this.message,
    required this.isPermissionError,
    required this.onAllow,
    required this.onOpenSettings,
  });

  final String message;
  final bool isPermissionError;
  final VoidCallback onAllow;
  final VoidCallback onOpenSettings;

  @override
  Widget build(BuildContext context) => SafeArea(
        child: Center(
          child: Padding(
            padding: const EdgeInsets.all(28),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Container(
                  width: 68,
                  height: 68,
                  decoration: BoxDecoration(
                    color: AppTokens.brandPrimary.withValues(alpha: 0.22),
                    shape: BoxShape.circle,
                  ),
                  child: const Icon(
                    Icons.camera_alt_rounded,
                    color: Colors.white,
                    size: 34,
                  ),
                ),
                const SizedBox(height: 16),
                Text(
                  isPermissionError
                      ? 'Allow Camera Access'
                      : 'Camera Unavailable',
                  textAlign: TextAlign.center,
                  style: const TextStyle(
                    color: Colors.white,
                    fontSize: 18,
                    fontWeight: FontWeight.w800,
                  ),
                ),
                const SizedBox(height: 8),
                Text(
                  message,
                  textAlign: TextAlign.center,
                  style: const TextStyle(
                    color: Colors.white70,
                    fontSize: 14,
                  ),
                ),
                const SizedBox(height: 22),
                Wrap(
                  spacing: 10,
                  runSpacing: 10,
                  alignment: WrapAlignment.center,
                  children: [
                    FilledButton.icon(
                      onPressed: onAllow,
                      icon: const Icon(Icons.check_circle_outline_rounded,
                          size: 18),
                      label: Text(
                          isPermissionError ? 'Allow Camera' : 'Try Again'),
                    ),
                    if (isPermissionError)
                      OutlinedButton.icon(
                        onPressed: onOpenSettings,
                        style: OutlinedButton.styleFrom(
                          foregroundColor: Colors.white,
                          side: const BorderSide(color: Colors.white54),
                        ),
                        icon: const Icon(Icons.settings_rounded, size: 18),
                        label: const Text('Open Settings'),
                      ),
                    TextButton(
                      onPressed: () => Navigator.pop(context),
                      style: TextButton.styleFrom(
                        foregroundColor: Colors.white70,
                      ),
                      child: const Text('Close'),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ),
      );
}
