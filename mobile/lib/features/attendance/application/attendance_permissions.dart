import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:geolocator/geolocator.dart';

import '../../../core/theme/app_tokens.dart';

enum CameraPermissionState {
  granted,
  denied,
  permanentlyDenied,
  unknown,
}

enum LocationReadiness {
  ready,
  serviceDisabled,
  permissionDenied,
  permissionDeniedForever,
}

/// Platform-backed service for checking/requesting Camera & Location permissions
/// and Location Services (GPS) before Face Attendance opens or submits a punch.
/// Injectable via [attendancePermissionsServiceProvider] for deterministic tests.
class AttendancePermissionsService {
  const AttendancePermissionsService();

  static const _channel = MethodChannel('com.businz.hrms/permissions');

  Future<CameraPermissionState> checkCameraPermission() async {
    try {
      final raw = await _channel.invokeMethod<String>('checkCameraPermission');
      return _parseCameraState(raw);
    } on MissingPluginException {
      return CameraPermissionState.unknown;
    } on PlatformException {
      return CameraPermissionState.unknown;
    }
  }

  Future<CameraPermissionState> requestCameraPermission() async {
    try {
      final raw =
          await _channel.invokeMethod<String>('requestCameraPermission');
      return _parseCameraState(raw);
    } on MissingPluginException {
      return CameraPermissionState.unknown;
    } on PlatformException {
      return CameraPermissionState.unknown;
    }
  }

  static CameraPermissionState _parseCameraState(String? raw) {
    switch ((raw ?? '').trim()) {
      case 'granted':
        return CameraPermissionState.granted;
      case 'denied':
        return CameraPermissionState.denied;
      case 'permanentlyDenied':
        return CameraPermissionState.permanentlyDenied;
      default:
        return CameraPermissionState.unknown;
    }
  }

  Future<bool> isLocationServiceEnabled() =>
      Geolocator.isLocationServiceEnabled();

  Future<LocationPermission> checkLocationPermission() =>
      Geolocator.checkPermission();

  Future<LocationPermission> requestLocationPermission() =>
      Geolocator.requestPermission();

  Future<bool> openLocationSettings() => Geolocator.openLocationSettings();

  Future<bool> openAppSettings() => Geolocator.openAppSettings();

  Future<Position> getCurrentPosition({
    Duration timeLimit = const Duration(seconds: 25),
  }) =>
      Geolocator.getCurrentPosition(
        locationSettings: LocationSettings(
          accuracy: LocationAccuracy.high,
          timeLimit: timeLimit,
        ),
      );

  /// Checks current Location Services + Location Permission state without
  /// launching any UI prompts.
  Future<LocationReadiness> checkLocationReadiness() async {
    final serviceOn = await isLocationServiceEnabled();
    if (!serviceOn) return LocationReadiness.serviceDisabled;
    final perm = await checkLocationPermission();
    if (perm == LocationPermission.always ||
        perm == LocationPermission.whileInUse) {
      return LocationReadiness.ready;
    }
    if (perm == LocationPermission.deniedForever) {
      return LocationReadiness.permissionDeniedForever;
    }
    return LocationReadiness.permissionDenied;
  }

  /// Proactively ensures Camera permission is granted; when denied or blocked,
  /// prompts the user with an interactive Allow / Open Settings dialog.
  Future<bool> ensureCameraPermissionWithPrompt(BuildContext context) async {
    final initial = await checkCameraPermission();
    if (initial == CameraPermissionState.granted ||
        initial == CameraPermissionState.unknown) {
      return true;
    }

    // Trigger native OS "Allow Camera" popup immediately.
    final requested = await requestCameraPermission();
    if (requested == CameraPermissionState.granted ||
        requested == CameraPermissionState.unknown) {
      return true;
    }

    if (!context.mounted) return false;
    final isPermanent = requested == CameraPermissionState.permanentlyDenied;
    final wantsAllow = await _showPermissionDialog(
      context: context,
      icon: Icons.camera_alt_rounded,
      title: 'Allow Camera Access',
      message: isPermanent
          ? 'Camera access is turned off in device settings. Open Settings and allow Camera to mark Face Attendance.'
          : 'Camera permission is required to capture your photo for Face Attendance.',
      primaryLabel: isPermanent ? 'Open Settings' : 'Allow Camera',
    );
    if (!wantsAllow) return false;

    if (isPermanent) {
      await openAppSettings();
      return false;
    }

    final retry = await requestCameraPermission();
    if (retry == CameraPermissionState.granted) return true;
    if (retry == CameraPermissionState.permanentlyDenied && context.mounted) {
      await openAppSettings();
    }
    return false;
  }

  /// Proactively ensures BOTH Location Permission and Device Location Services
  /// (GPS) are ON; if either is OFF/denied, immediately prompts the user with
  /// an Allow / Turn On dialog.
  Future<LocationReadiness> ensureLocationReadyWithPrompt(
    BuildContext context,
  ) async {
    // 1. Check Location Permission first so native OS "Allow Location" pops up
    //    immediately even if GPS toggle is also off.
    var perm = await checkLocationPermission();
    if (perm == LocationPermission.denied) {
      perm = await requestLocationPermission();
    }
    if (perm == LocationPermission.denied) {
      if (!context.mounted) return LocationReadiness.permissionDenied;
      final allow = await _showPermissionDialog(
        context: context,
        icon: Icons.my_location_rounded,
        title: 'Allow Location Access',
        message:
            'Location permission is required to verify your office/field location for Face Attendance.',
        primaryLabel: 'Allow Location',
      );
      if (allow) {
        perm = await requestLocationPermission();
        if (perm == LocationPermission.deniedForever) {
          await openAppSettings();
          return LocationReadiness.permissionDeniedForever;
        }
      }
      if (perm != LocationPermission.always &&
          perm != LocationPermission.whileInUse) {
        return LocationReadiness.permissionDenied;
      }
    } else if (perm == LocationPermission.deniedForever) {
      if (!context.mounted) return LocationReadiness.permissionDeniedForever;
      final open = await _showPermissionDialog(
        context: context,
        icon: Icons.location_off_rounded,
        title: 'Allow Location Access',
        message:
            'Location access is blocked in app settings. Open Settings and allow Location to mark Face Attendance.',
        primaryLabel: 'Open Settings',
      );
      if (open) {
        await openAppSettings();
      }
      return LocationReadiness.permissionDeniedForever;
    }

    // 2. Check Device Location Services (GPS toggle)
    final serviceEnabled = await isLocationServiceEnabled();
    if (!serviceEnabled) {
      if (!context.mounted) return LocationReadiness.serviceDisabled;
      final turnOn = await _showPermissionDialog(
        context: context,
        icon: Icons.location_on_rounded,
        title: 'Turn On Location',
        message:
            'Device location is turned off. Please allow and turn on Location Services to mark Face Attendance.',
        primaryLabel: 'Turn On Location',
      );
      if (turnOn) {
        await openLocationSettings();
      }
      final nowEnabled = await isLocationServiceEnabled();
      return nowEnabled
          ? LocationReadiness.ready
          : LocationReadiness.serviceDisabled;
    }

    return LocationReadiness.ready;
  }

  static Future<bool> _showPermissionDialog({
    required BuildContext context,
    required IconData icon,
    required String title,
    required String message,
    required String primaryLabel,
  }) async {
    final result = await showDialog<bool>(
      context: context,
      barrierDismissible: true,
      builder: (ctx) => AlertDialog(
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(AppTokens.radiusDialog),
        ),
        icon: Container(
          width: 56,
          height: 56,
          decoration: const BoxDecoration(
            color: AppTokens.pastelMint,
            shape: BoxShape.circle,
          ),
          child: Icon(
            icon,
            color: AppTokens.brandPrimary,
            size: 30,
          ),
        ),
        title: Text(
          title,
          textAlign: TextAlign.center,
          style: const TextStyle(fontWeight: FontWeight.w800),
        ),
        content: Text(
          message,
          textAlign: TextAlign.center,
        ),
        actionsAlignment: MainAxisAlignment.end,
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: const Text('Not Now'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: Text(primaryLabel),
          ),
        ],
      ),
    );
    return result == true;
  }
}

final attendancePermissionsServiceProvider =
    Provider<AttendancePermissionsService>(
  (ref) => const AttendancePermissionsService(),
);
