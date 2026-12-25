import 'package:flutter/services.dart';

import 'call_tracking_models.dart';

/// Platform abstraction over Android's native Call Tracking engine
/// (`com.businz.hrms/call_tracking`), allowing full unit/widget testability
/// without invoking Android channels on iOS or VM tests.
abstract class CallTrackingNativeBridge {
  Future<bool> checkPermissions();
  Future<String> requestPermissions();
  Future<List<SimOption>> getActiveSims();
  Future<CallTrackingDeviceInfo> getDeviceInfo();
  Future<bool> configureAndStartSync({
    required String companyId,
    required String employeeId,
    required String userEmail,
    required String apiBaseUrl,
    required String accessToken,
    required String refreshToken,
    required String deviceId,
    required String selectedOfficeSim,
    required int selectedSimSlot,
    required String selectedSimSubId,
    required String selectedSimIccId,
    required String selectedSimLabel,
    required int consentAcceptedAtMs,
  });
  Future<void> updateAuthTokens({
    required String companyId,
    required String employeeId,
    required String accessToken,
    String? refreshToken,
  });
  Future<CallSyncResult> syncNow();
  Future<void> stopAndClearAll();
  Future<CallTrackingLocalStatus> getLocalStatus();
  Future<void> openBatterySettings();
  Future<void> openAppSettings();
}

class MethodChannelCallTrackingBridge implements CallTrackingNativeBridge {
  const MethodChannelCallTrackingBridge([
    this._channel = const MethodChannel('com.businz.hrms/call_tracking'),
  ]);

  final MethodChannel _channel;

  @override
  Future<bool> checkPermissions() async {
    try {
      final res = await _channel.invokeMethod<bool>('checkPermissions');
      return res == true;
    } on MissingPluginException {
      return false;
    } catch (_) {
      return false;
    }
  }

  @override
  Future<String> requestPermissions() async {
    try {
      final res = await _channel.invokeMethod<String>('requestPermissions');
      return (res ?? 'denied').trim();
    } on MissingPluginException {
      return 'denied';
    } catch (_) {
      return 'denied';
    }
  }

  @override
  Future<List<SimOption>> getActiveSims() async {
    try {
      final raw = await _channel.invokeMethod<List<dynamic>>('getActiveSims');
      if (raw == null) return const <SimOption>[];
      return raw
          .whereType<Map>()
          .map(SimOption.fromMap)
          .where((s) => s.slot == 1 || s.slot == 2)
          .toList(growable: false);
    } on MissingPluginException {
      return const <SimOption>[];
    } catch (_) {
      return const <SimOption>[];
    }
  }

  @override
  Future<CallTrackingDeviceInfo> getDeviceInfo() async {
    try {
      final raw = await _channel.invokeMethod<Map<dynamic, dynamic>>('getDeviceInfo');
      if (raw != null) return CallTrackingDeviceInfo.fromMap(raw);
    } on MissingPluginException {
      // Fallback for non-Android / unit tests
    } catch (_) {}
    return const CallTrackingDeviceInfo(
      deviceIdentifier: 'android-unknown',
      phoneModel: 'Android Phone',
      androidVersion: 'Android',
      manufacturer: '',
    );
  }

  @override
  Future<bool> configureAndStartSync({
    required String companyId,
    required String employeeId,
    required String userEmail,
    required String apiBaseUrl,
    required String accessToken,
    required String refreshToken,
    required String deviceId,
    required String selectedOfficeSim,
    required int selectedSimSlot,
    required String selectedSimSubId,
    required String selectedSimIccId,
    required String selectedSimLabel,
    required int consentAcceptedAtMs,
  }) async {
    try {
      final res = await _channel.invokeMethod<bool>(
        'configureAndStartSync',
        <String, dynamic>{
          'companyId': companyId,
          'employeeId': employeeId,
          'userEmail': userEmail,
          'apiBaseUrl': apiBaseUrl,
          'accessToken': accessToken,
          'refreshToken': refreshToken,
          'deviceId': deviceId,
          'selectedOfficeSim': selectedOfficeSim,
          'selectedSimSlot': selectedSimSlot,
          'selectedSimSubId': selectedSimSubId,
          'selectedSimIccId': selectedSimIccId,
          'selectedSimLabel': selectedSimLabel,
          'consentAcceptedAtMs': consentAcceptedAtMs,
        },
      );
      return res == true;
    } on MissingPluginException {
      return false;
    }
  }

  @override
  Future<void> updateAuthTokens({
    required String companyId,
    required String employeeId,
    required String accessToken,
    String? refreshToken,
  }) async {
    try {
      await _channel.invokeMethod<void>(
        'updateAuthTokens',
        <String, dynamic>{
          'companyId': companyId,
          'employeeId': employeeId,
          'accessToken': accessToken,
          if (refreshToken != null && refreshToken.isNotEmpty)
            'refreshToken': refreshToken,
        },
      );
    } catch (_) {}
  }

  @override
  Future<CallSyncResult> syncNow() async {
    try {
      final raw = await _channel.invokeMethod<Map<dynamic, dynamic>>('syncNow');
      if (raw != null) return CallSyncResult.fromMap(raw);
    } on MissingPluginException {
      return const CallSyncResult(
        success: false,
        uploadedCount: 0,
        pendingCount: 0,
        skippedUnidentifiedSim: 0,
        skippedOtherSim: 0,
        lastSyncAtMs: 0,
        error: 'Native call sync is available on Android devices.',
      );
    } catch (e) {
      return CallSyncResult(
        success: false,
        uploadedCount: 0,
        pendingCount: 0,
        skippedUnidentifiedSim: 0,
        skippedOtherSim: 0,
        lastSyncAtMs: 0,
        error: e.toString(),
      );
    }
    return const CallSyncResult(
      success: false,
      uploadedCount: 0,
      pendingCount: 0,
      skippedUnidentifiedSim: 0,
      skippedOtherSim: 0,
      lastSyncAtMs: 0,
      error: 'Unable to sync calls right now.',
    );
  }

  @override
  Future<void> stopAndClearAll() async {
    try {
      await _channel.invokeMethod<void>('stopAndClearAll');
    } catch (_) {}
  }

  @override
  Future<CallTrackingLocalStatus> getLocalStatus() async {
    try {
      final raw = await _channel.invokeMethod<Map<dynamic, dynamic>>('getLocalStatus');
      if (raw != null) return CallTrackingLocalStatus.fromMap(raw);
    } catch (_) {}
    return const CallTrackingLocalStatus();
  }

  @override
  Future<void> openBatterySettings() async {
    try {
      await _channel.invokeMethod<void>('openBatterySettings');
    } catch (_) {}
  }

  @override
  Future<void> openAppSettings() async {
    try {
      await _channel.invokeMethod<void>('openAppSettings');
    } catch (_) {}
  }
}
