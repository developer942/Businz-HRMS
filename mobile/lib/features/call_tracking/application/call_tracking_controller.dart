import 'dart:io' show Platform;

import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../app/providers.dart';
import '../../../core/config/app_config.dart';
import '../../../core/models/app_user.dart';
import '../../auth/application/auth_controller.dart';
import '../data/call_tracking_models.dart';
import '../data/call_tracking_platform_channel.dart';
import '../data/call_tracking_repository.dart';

enum CallTrackingViewStep {
  loading,
  iosUnsupported,
  consent,
  permission,
  simPicker,
  active,
}

class CallTrackingState {
  const CallTrackingState({
    this.step = CallTrackingViewStep.loading,
    this.isBusy = false,
    this.isSyncing = false,
    this.isStopping = false,
    this.error,
    this.notice,
    this.consentStatus = const CallConsentStatusModel(),
    this.localStatus = const CallTrackingLocalStatus(),
    this.deviceInfo,
    this.permissionState = 'unknown',
    this.availableSims = const <SimOption>[],
    this.todaySummary = const CallTodaySummaryModel(),
    this.myCalls = const <CallLogEntryModel>[],
    this.callTypeFilter = 'all',
    this.searchQuery = '',
    this.recordingConsent = const CallRecordingConsentStatusModel(),
    this.recordingLocal = const CallRecordingLocalStatus(),
    this.isRecordingBusy = false,
    this.isRecordingSyncing = false,
    this.playingCallId,
    this.loadingPlayCallId,
    this.excludedNumbers = const CallExcludedNumbersData(),
    this.isExcludedBusy = false,
    this.canViewStaffCalls = false,
    this.isCompanyWideScope = false,
    this.activeTab = 'staff',
    this.staffDateRange = '7d',
    this.selectedStaffEmployeeId,
    this.staffSummary = const CallTodaySummaryModel(),
    this.staffCalls = const <CallLogEntryModel>[],
    this.staffCallTypeFilter = 'all',
    this.staffSearchQuery = '',
    this.isStaffLoading = false,
  });

  final CallTrackingViewStep step;
  final bool isBusy;
  final bool isSyncing;
  final bool isStopping;
  final String? error;
  final String? notice;
  final CallConsentStatusModel consentStatus;
  final CallTrackingLocalStatus localStatus;
  final CallTrackingDeviceInfo? deviceInfo;
  final String permissionState;
  final List<SimOption> availableSims;
  final CallTodaySummaryModel todaySummary;
  final List<CallLogEntryModel> myCalls;
  final String callTypeFilter;
  final String searchQuery;
  final CallRecordingConsentStatusModel recordingConsent;
  final CallRecordingLocalStatus recordingLocal;
  final bool isRecordingBusy;
  final bool isRecordingSyncing;
  final String? playingCallId;
  final String? loadingPlayCallId;
  final CallExcludedNumbersData excludedNumbers;
  final bool isExcludedBusy;
  final bool canViewStaffCalls;
  final bool isCompanyWideScope;
  final String activeTab; // 'staff' | 'my_phone'
  final String staffDateRange; // 'today' | '7d' | '30d'
  final String? selectedStaffEmployeeId;
  final CallTodaySummaryModel staffSummary;
  final List<CallLogEntryModel> staffCalls;
  final String staffCallTypeFilter;
  final String staffSearchQuery;
  final bool isStaffLoading;

  CallTrackingState copyWith({
    CallTrackingViewStep? step,
    bool? isBusy,
    bool? isSyncing,
    bool? isStopping,
    String? error,
    bool clearError = false,
    String? notice,
    bool clearNotice = false,
    CallConsentStatusModel? consentStatus,
    CallTrackingLocalStatus? localStatus,
    CallTrackingDeviceInfo? deviceInfo,
    String? permissionState,
    List<SimOption>? availableSims,
    CallTodaySummaryModel? todaySummary,
    List<CallLogEntryModel>? myCalls,
    String? callTypeFilter,
    String? searchQuery,
    CallRecordingConsentStatusModel? recordingConsent,
    CallRecordingLocalStatus? recordingLocal,
    bool? isRecordingBusy,
    bool? isRecordingSyncing,
    String? playingCallId,
    bool clearPlayingCallId = false,
    String? loadingPlayCallId,
    bool clearLoadingPlayCallId = false,
    CallExcludedNumbersData? excludedNumbers,
    bool? isExcludedBusy,
    bool? canViewStaffCalls,
    bool? isCompanyWideScope,
    String? activeTab,
    String? staffDateRange,
    String? selectedStaffEmployeeId,
    bool clearSelectedStaffEmployeeId = false,
    CallTodaySummaryModel? staffSummary,
    List<CallLogEntryModel>? staffCalls,
    String? staffCallTypeFilter,
    String? staffSearchQuery,
    bool? isStaffLoading,
  }) {
    return CallTrackingState(
      step: step ?? this.step,
      isBusy: isBusy ?? this.isBusy,
      isSyncing: isSyncing ?? this.isSyncing,
      isStopping: isStopping ?? this.isStopping,
      error: clearError ? null : (error ?? this.error),
      notice: clearNotice ? null : (notice ?? this.notice),
      consentStatus: consentStatus ?? this.consentStatus,
      localStatus: localStatus ?? this.localStatus,
      deviceInfo: deviceInfo ?? this.deviceInfo,
      permissionState: permissionState ?? this.permissionState,
      availableSims: availableSims ?? this.availableSims,
      todaySummary: todaySummary ?? this.todaySummary,
      myCalls: myCalls ?? this.myCalls,
      callTypeFilter: callTypeFilter ?? this.callTypeFilter,
      searchQuery: searchQuery ?? this.searchQuery,
      recordingConsent: recordingConsent ?? this.recordingConsent,
      recordingLocal: recordingLocal ?? this.recordingLocal,
      isRecordingBusy: isRecordingBusy ?? this.isRecordingBusy,
      isRecordingSyncing: isRecordingSyncing ?? this.isRecordingSyncing,
      playingCallId:
          clearPlayingCallId ? null : (playingCallId ?? this.playingCallId),
      loadingPlayCallId: clearLoadingPlayCallId
          ? null
          : (loadingPlayCallId ?? this.loadingPlayCallId),
      excludedNumbers: excludedNumbers ?? this.excludedNumbers,
      isExcludedBusy: isExcludedBusy ?? this.isExcludedBusy,
      canViewStaffCalls: canViewStaffCalls ?? this.canViewStaffCalls,
      isCompanyWideScope: isCompanyWideScope ?? this.isCompanyWideScope,
      activeTab: activeTab ?? this.activeTab,
      staffDateRange: staffDateRange ?? this.staffDateRange,
      selectedStaffEmployeeId: clearSelectedStaffEmployeeId
          ? null
          : (selectedStaffEmployeeId ?? this.selectedStaffEmployeeId),
      staffSummary: staffSummary ?? this.staffSummary,
      staffCalls: staffCalls ?? this.staffCalls,
      staffCallTypeFilter: staffCallTypeFilter ?? this.staffCallTypeFilter,
      staffSearchQuery: staffSearchQuery ?? this.staffSearchQuery,
      isStaffLoading: isStaffLoading ?? this.isStaffLoading,
    );
  }
}

final callTrackingIsAndroidProvider = Provider<bool>((_) {
  if (kIsWeb) return false;
  return Platform.isAndroid;
});

final callTrackingNativeBridgeProvider = Provider<CallTrackingNativeBridge>(
  (_) => const MethodChannelCallTrackingBridge(),
);

final callTrackingRepositoryProvider = Provider<CallTrackingRepository>(
  (ref) => CallTrackingRepository(ref.read(apiClientProvider)),
);

final callTrackingControllerProvider =
    NotifierProvider<CallTrackingController, CallTrackingState>(
  CallTrackingController.new,
);

class CallTrackingController extends Notifier<CallTrackingState> {
  static const String currentConsentVersion = '1.0';
  static const String currentAppVersion = '1.2.46+62';

  static bool isStaffOversightUser(AppUser user) =>
      user.isCeo || user.isHr || user.isManager;

  @override
  CallTrackingState build() {
    return const CallTrackingState();
  }

  CallTrackingNativeBridge get _bridge =>
      ref.read(callTrackingNativeBridgeProvider);
  CallTrackingRepository get _repo => ref.read(callTrackingRepositoryProvider);

  String _employeeKey(AppUser user) =>
      user.id.trim().isNotEmpty ? user.id.trim() : user.employeeId.trim();

  String _companyKey(AppUser user) => (user.companyId ?? '').trim();

  Future<void> initialize() async {
    final isAndroid = ref.read(callTrackingIsAndroidProvider);
    final user =
        ref.read(authControllerProvider).value ??
        await ref.read(authControllerProvider.future);
    if (user == null || !user.hasModule('call_tracking')) {
      if (!isAndroid) {
        state = state.copyWith(
          step: CallTrackingViewStep.iosUnsupported,
          isBusy: false,
          clearError: true,
        );
        return;
      }
      await stopForModuleDisabled();
      state = state.copyWith(
        step: CallTrackingViewStep.consent,
        isBusy: false,
        error: user == null
            ? 'Please sign in to access Call Tracking.'
            : 'Call Tracking is not enabled for your company.',
      );
      return;
    }

    final oversight = isStaffOversightUser(user);
    final companyWide = user.isCeo || user.isHr;

    if (!isAndroid && !oversight) {
      state = state.copyWith(
        step: CallTrackingViewStep.iosUnsupported,
        isBusy: false,
        clearError: true,
      );
      return;
    }

    state = state.copyWith(
      step: isAndroid
          ? CallTrackingViewStep.loading
          : CallTrackingViewStep.iosUnsupported,
      isBusy: true,
      canViewStaffCalls: oversight,
      isCompanyWideScope: companyWide,
      activeTab: oversight ? 'staff' : 'my_phone',
      clearError: true,
      clearNotice: true,
    );

    if (oversight) {
      // CEO / HR / Manager can immediately inspect and play allowed staff calls
      // without being forced to enroll their own phone first.
      await refreshStaffView();
      if (!isAndroid) {
        state = state.copyWith(
          step: CallTrackingViewStep.iosUnsupported,
          isBusy: false,
        );
        return;
      }
    }

    try {
      final local = await _bridge.getLocalStatus();
      final devInfo = await _bridge.getDeviceInfo();

      // Account safety: if local native store holds ANY data belonging to a
      // different employee or company (even if paused), wipe it immediately so
      // Employee B on a phone used earlier by Employee A NEVER inherits A's
      // consent, SIM selection, or pending offline calls.
      final curComp = _companyKey(user);
      final curEmp = _employeeKey(user);
      final mismatchedLocalOwner =
          (local.companyId.isNotEmpty &&
              curComp.isNotEmpty &&
              local.companyId != curComp) ||
          (local.employeeId.isNotEmpty &&
              curEmp.isNotEmpty &&
              local.employeeId != curEmp);
      var effectiveLocal = local;
      if (mismatchedLocalOwner) {
        await _bridge.stopAndClearAll();
        effectiveLocal = await _bridge.getLocalStatus();
      }

      final consent = await _repo.getConsentStatus();
      // Check whether THIS specific phone is ACTIVELY enrolled for THIS employee
      CallDeviceRecordModel? matchingDevice;
      for (final d in consent.devices) {
        if (d.deviceIdentifier == devInfo.deviceIdentifier &&
            d.isActive &&
            d.selectedSimSlot != null &&
            (d.selectedSimSlot == 1 || d.selectedSimSlot == 2)) {
          matchingDevice = d;
          break;
        }
      }

      // Enrolment is strictly per employee AND per phone:
      // If there is no active consent OR this phone is not actively enrolled on the
      // server for this employee (e.g., new phone, deactivated device, or phone
      // previously used by another employee), ALWAYS clear stale local state and
      // show the Consent Screen first.
      if (!consent.hasActiveConsent || matchingDevice == null) {
        if (effectiveLocal.trackingActive || effectiveLocal.pendingCount > 0) {
          await _bridge.stopAndClearAll();
        }
        state = state.copyWith(
          step: CallTrackingViewStep.consent,
          isBusy: false,
          consentStatus: consent,
          localStatus: await _bridge.getLocalStatus(),
          deviceInfo: devInfo,
          clearError: !oversight,
        );
        return;
      }

      final hasPerm = await _bridge.checkPermissions();
      if (!hasPerm) {
        state = state.copyWith(
          step: CallTrackingViewStep.permission,
          isBusy: false,
          consentStatus: consent,
          localStatus: local,
          deviceInfo: devInfo,
          permissionState: 'denied',
          clearError: true,
        );
        return;
      }

      final sims = await _bridge.getActiveSims();
      final refreshedLocal = await _bridge.getLocalStatus();

      // If server knows THIS active phone & SIM (e.g. after reinstall or app update),
      // re-arm native sync strictly from max(consent.acceptedAt, thisDevice.createdAt)
      // so pre-enrolment call history can never be uploaded.
      if (!refreshedLocal.trackingActive) {
        SimOption? simMatch;
        for (final s in sims) {
          if (s.slot == matchingDevice.selectedSimSlot) {
            simMatch = s;
            break;
          }
        }
        final consentMs = consent.acceptedAt?.millisecondsSinceEpoch ?? 0;
        final deviceCreatedMs =
            matchingDevice.createdAt?.millisecondsSinceEpoch ?? 0;
        final nowMs = DateTime.now().toUtc().millisecondsSinceEpoch;
        final effectiveStartMs = deviceCreatedMs > 0
            ? (consentMs > deviceCreatedMs ? consentMs : deviceCreatedMs)
            : (consentMs > nowMs ? consentMs : nowMs);

        await _armNativeSync(
          user: user,
          deviceId: matchingDevice.id,
          selectedOfficeSim: matchingDevice.selectedOfficeSim ??
              simMatch?.officeSimValue ??
              'SIM ${matchingDevice.selectedSimSlot}',
          selectedSimSlot: matchingDevice.selectedSimSlot!,
          selectedSimSubId: simMatch?.subscriptionId ?? '',
          selectedSimIccId: simMatch?.iccId ?? '',
          selectedSimLabel: matchingDevice.selectedSimLabel ??
              simMatch?.displayName ??
              'SIM ${matchingDevice.selectedSimSlot}',
          consentAcceptedAtMs: effectiveStartMs,
        );
      } else {
        await syncAuthTokensIfActive(user);
      }

      state = state.copyWith(
        step: CallTrackingViewStep.active,
        isBusy: false,
        consentStatus: consent,
        localStatus: await _bridge.getLocalStatus(),
        deviceInfo: devInfo,
        permissionState: 'granted',
        availableSims: sims,
        clearError: true,
      );

      await refreshDashboardData();
    } catch (e) {
      final fallbackLocal = await _bridge.getLocalStatus();
      // If offline but tracking is already configured locally for this user,
      // stay on active view with clear offline status instead of locking out.
      final curEmp = _employeeKey(user);
      if (fallbackLocal.trackingActive && fallbackLocal.employeeId == curEmp) {
        state = state.copyWith(
          step: CallTrackingViewStep.active,
          isBusy: false,
          localStatus: fallbackLocal,
          error:
              'Unable to reach server right now. Offline calls are saved on this phone and will sync automatically when online.',
        );
      } else {
        state = state.copyWith(
          step: CallTrackingViewStep.consent,
          isBusy: false,
          localStatus: fallbackLocal,
          error: e.toString(),
        );
      }
    }
  }

  /// Step 1 of onboarding: User reads consent screen and taps Accept.
  /// ONLY after consent is recorded on the server do we ask Android call permissions.
  Future<void> acceptConsentAndRequestPermission() async {
    state = state.copyWith(isBusy: true, clearError: true, clearNotice: true);
    try {
      final devInfo = state.deviceInfo ?? await _bridge.getDeviceInfo();
      final accepted = await _repo.acceptConsent(
        consentVersion: currentConsentVersion,
        deviceIdentifier: devInfo.deviceIdentifier,
      );
      final updatedConsent = CallConsentStatusModel(
        hasActiveConsent: true,
        consentId: accepted.id,
        consentVersion: accepted.consentVersion,
        acceptedAt: accepted.acceptedAt,
        devices: state.consentStatus.devices,
      );

      final permResult = await _bridge.requestPermissions();
      if (permResult == 'granted') {
        final sims = await _bridge.getActiveSims();
        state = state.copyWith(
          step: CallTrackingViewStep.simPicker,
          isBusy: false,
          consentStatus: updatedConsent,
          deviceInfo: devInfo,
          permissionState: 'granted',
          availableSims: sims,
          clearError: true,
        );
      } else {
        state = state.copyWith(
          step: CallTrackingViewStep.permission,
          isBusy: false,
          consentStatus: updatedConsent,
          deviceInfo: devInfo,
          permissionState: permResult,
          clearError: true,
        );
      }
    } catch (e) {
      state = state.copyWith(isBusy: false, error: e.toString());
    }
  }

  Future<void> requestPermissionsAgain() async {
    state = state.copyWith(isBusy: true, clearError: true, clearNotice: true);
    final permResult = await _bridge.requestPermissions();
    if (permResult == 'granted') {
      final sims = await _bridge.getActiveSims();
      state = state.copyWith(
        step: CallTrackingViewStep.simPicker,
        isBusy: false,
        permissionState: 'granted',
        availableSims: sims,
      );
    } else {
      state = state.copyWith(
        step: CallTrackingViewStep.permission,
        isBusy: false,
        permissionState: permResult,
      );
    }
  }

  Future<void> refreshAvailableSims() async {
    state = state.copyWith(isBusy: true, clearError: true);
    final sims = await _bridge.getActiveSims();
    state = state.copyWith(isBusy: false, availableSims: sims);
  }

  void openSimPicker() {
    state = state.copyWith(
      step: CallTrackingViewStep.simPicker,
      clearError: true,
      clearNotice: true,
    );
    refreshAvailableSims();
  }

  /// Step 2 of onboarding: Employee selects the Office SIM.
  /// Registers the device on the server, arms 15-min background WorkManager sync,
  /// and runs an initial sync strictly for calls after consentAcceptedAt.
  Future<void> selectOfficeSimAndActivate(SimOption sim) async {
    final user = ref.read(authControllerProvider).value;
    if (user == null) return;
    state = state.copyWith(isBusy: true, clearError: true, clearNotice: true);
    try {
      final devInfo = state.deviceInfo ?? await _bridge.getDeviceInfo();
      final registered = await _repo.registerDevice(
        deviceIdentifier: devInfo.deviceIdentifier,
        phoneModel: devInfo.phoneModel,
        androidVersion: devInfo.androidVersion,
        appVersion: currentAppVersion,
        selectedOfficeSim: sim.officeSimValue,
        selectedSimSlot: sim.slot,
        selectedSimLabel: sim.displayName,
      );

      final consentMs =
          state.consentStatus.acceptedAt?.millisecondsSinceEpoch ?? 0;
      final deviceCreatedMs = registered.createdAt?.millisecondsSinceEpoch ?? 0;
      final nowMs = DateTime.now().toUtc().millisecondsSinceEpoch;
      // Never pull historical calls made before THIS phone was enrolled, even if
      // the account had an older consent from another device.
      final effectiveStartMs = deviceCreatedMs > 0
          ? (consentMs > deviceCreatedMs ? consentMs : deviceCreatedMs)
          : (consentMs > nowMs ? consentMs : nowMs);

      await _armNativeSync(
        user: user,
        deviceId: registered.id,
        selectedOfficeSim: sim.officeSimValue,
        selectedSimSlot: sim.slot,
        selectedSimSubId: sim.subscriptionId,
        selectedSimIccId: sim.iccId,
        selectedSimLabel: sim.displayName,
        consentAcceptedAtMs: effectiveStartMs,
      );

      final local = await _bridge.getLocalStatus();
      state = state.copyWith(
        step: CallTrackingViewStep.active,
        isBusy: false,
        localStatus: local,
        notice:
            'Office SIM set to ${sim.simSlotLabel} (${sim.displayName}). Only calls made after consent on this SIM will sync.',
      );

      await syncNow(silentNotice: true);
    } catch (e) {
      state = state.copyWith(isBusy: false, error: e.toString());
    }
  }

  Future<void> _armNativeSync({
    required AppUser user,
    required String deviceId,
    required String selectedOfficeSim,
    required int selectedSimSlot,
    required String selectedSimSubId,
    required String selectedSimIccId,
    required String selectedSimLabel,
    required int consentAcceptedAtMs,
  }) async {
    final store = ref.read(secureStoreProvider);
    final accessToken = (await store.readAccessToken()) ?? '';
    final refreshToken = (await store.readRefreshToken()) ?? '';
    await _bridge.configureAndStartSync(
      companyId: _companyKey(user),
      employeeId: _employeeKey(user),
      userEmail: user.email,
      apiBaseUrl: AppConfig.apiBaseUrl,
      accessToken: accessToken,
      refreshToken: refreshToken,
      deviceId: deviceId,
      selectedOfficeSim: selectedOfficeSim,
      selectedSimSlot: selectedSimSlot,
      selectedSimSubId: selectedSimSubId,
      selectedSimIccId: selectedSimIccId,
      selectedSimLabel: selectedSimLabel,
      consentAcceptedAtMs: consentAcceptedAtMs,
    );
  }

  Future<void> syncAuthTokensIfActive(AppUser user) async {
    if (!ref.read(callTrackingIsAndroidProvider)) return;
    final store = ref.read(secureStoreProvider);
    final access = await store.readAccessToken();
    if (access == null || access.isEmpty) return;
    final refresh = await store.readRefreshToken();
    await _bridge.updateAuthTokens(
      companyId: _companyKey(user),
      employeeId: _employeeKey(user),
      accessToken: access,
      refreshToken: refresh,
    );
  }

  Future<void> syncNow({bool silentNotice = false}) async {
    if (state.isSyncing) return;
    final user = ref.read(authControllerProvider).value;
    state = state.copyWith(isSyncing: true, clearError: true);
    try {
      if (user != null) {
        await syncAuthTokensIfActive(user);
      }
      final result = await _bridge.syncNow();
      final local = await _bridge.getLocalStatus();

      if (result.stoppedByServer) {
        state = state.copyWith(
          step: CallTrackingViewStep.consent,
          isSyncing: false,
          localStatus: local,
          consentStatus: const CallConsentStatusModel(hasActiveConsent: false),
          notice: 'Call tracking was stopped by server policy or consent withdrawal.',
        );
        return;
      }

      String? noticeMsg;
      if (!silentNotice) {
        if (result.success) {
          noticeMsg = result.uploadedCount > 0
              ? 'Synced ${result.uploadedCount} office SIM call(s).'
              : 'Up to date — no new office SIM calls to sync.';
        } else {
          noticeMsg = result.error ??
              'Offline — ${result.pendingCount} call(s) saved locally and will sync later.';
        }
      }

      state = state.copyWith(
        isSyncing: false,
        localStatus: local,
        notice: noticeMsg,
        error: result.success ? null : result.error,
        clearError: result.success,
      );

      await refreshDashboardData();
    } catch (e) {
      state = state.copyWith(isSyncing: false, error: e.toString());
    }
  }

  Future<void> refreshDashboardData() async {
    final user = ref.read(authControllerProvider).value;
    if (user == null) return;
    final todayIst = todayIstYyyyMmDd();
    final sevenDaysAgoIst = todayIstYyyyMmDd(
      DateTime.now().toUtc().subtract(const Duration(days: 6)),
    );
    final empFilter = user.id.trim().isNotEmpty ? user.id.trim() : null;

    try {
      final results = await Future.wait<dynamic>([
        _repo.getTodaySummary(istDate: todayIst, employeeId: empFilter),
        _repo.listMyCalls(
          dateFrom: sevenDaysAgoIst,
          dateTo: todayIst,
          employeeId: empFilter,
          callType: state.callTypeFilter,
          search: state.searchQuery,
        ),
        _bridge.getLocalStatus(),
        _repo
            .getRecordingConsentStatus()
            .catchError((_) => const CallRecordingConsentStatusModel()),
        _bridge.getRecordingStatus(),
        _repo
            .getExcludedNumbers()
            .catchError((_) => const CallExcludedNumbersData()),
      ]);

      final recConsent = results[3] as CallRecordingConsentStatusModel;
      var recLocal = results[4] as CallRecordingLocalStatus;
      final exclData = results[5] as CallExcludedNumbersData;

      // Keep phone-side excluded number cache synchronized for offline & post-call filtering
      if (ref.read(callTrackingIsAndroidProvider)) {
        await _bridge.setExcludedNumbers(exclData.effectiveLast10List);
      }

      // If company turned OFF recording sync or consent was withdrawn on server,
      // stop local recording sync immediately without deleting any phone files.
      if ((!recConsent.companyEnabled || !recConsent.hasActiveRecordingConsent) &&
          recLocal.enabled) {
        await _bridge.stopRecordingSync();
        recLocal = await _bridge.getRecordingStatus();
      }

      state = state.copyWith(
        todaySummary: results[0] as CallTodaySummaryModel,
        myCalls: results[1] as List<CallLogEntryModel>,
        localStatus: results[2] as CallTrackingLocalStatus,
        recordingConsent: recConsent,
        recordingLocal: recLocal,
        excludedNumbers: exclData,
        clearError: true,
      );
    } catch (e) {
      state = state.copyWith(error: e.toString());
    }
  }

  /// Called when the app returns to foreground so any automatic background
  /// post-call sync immediately reflects its updated "Last synced" time & calls.
  Future<void> refreshOnAppResume() async {
    if (state.isBusy || state.isStopping) {
      return;
    }
    final user = ref.read(authControllerProvider).value;
    if (user == null || !user.hasModule('call_tracking')) {
      await stopForModuleDisabled();
      return;
    }
    if (state.canViewStaffCalls && state.activeTab == 'staff') {
      await refreshStaffView();
      return;
    }
    if (state.step != CallTrackingViewStep.active) {
      return;
    }
    try {
      final latestLocal = await _bridge.getLocalStatus();
      if (!latestLocal.trackingActive) {
        state = state.copyWith(
          step: CallTrackingViewStep.consent,
          localStatus: latestLocal,
        );
        return;
      }
      state = state.copyWith(localStatus: latestLocal);
      await syncAuthTokensIfActive(user);
      await refreshDashboardData();
    } catch (_) {
      // Non-blocking refresh on resume
    }
  }

  // ===========================================================================
  // CEO / HR / MANAGER STAFF CALLS VIEW (SAME SERVER ROLE RULES)
  // ===========================================================================

  ({String dateFrom, String dateTo}) _resolveStaffDateBounds(String range) {
    final nowUtc = DateTime.now().toUtc();
    final todayIst = todayIstYyyyMmDd(nowUtc);
    final daysBack = switch (range) {
      'today' => 0,
      '30d' => 29,
      _ => 6,
    };
    final fromIst = todayIstYyyyMmDd(
      nowUtc.subtract(Duration(days: daysBack)),
    );
    return (dateFrom: fromIst, dateTo: todayIst);
  }

  void setActiveTab(String tab) {
    if (tab != 'staff' && tab != 'my_phone') return;
    state = state.copyWith(activeTab: tab, clearError: true);
    if (tab == 'staff' && state.canViewStaffCalls) {
      refreshStaffView();
    }
  }

  Future<void> setStaffDateRange(String range) async {
    state = state.copyWith(staffDateRange: range);
    await refreshStaffView();
  }

  Future<void> setSelectedStaffEmployee(String? employeeId) async {
    state = state.copyWith(
      selectedStaffEmployeeId: employeeId,
      clearSelectedStaffEmployeeId: employeeId == null || employeeId.isEmpty,
    );
    await refreshStaffView();
  }

  Future<void> setStaffCallTypeFilter(String callType) async {
    state = state.copyWith(staffCallTypeFilter: callType);
    await refreshStaffView();
  }

  Future<void> setStaffSearchQuery(String query) async {
    state = state.copyWith(staffSearchQuery: query);
    await refreshStaffView();
  }

  Future<void> refreshStaffView() async {
    final user = ref.read(authControllerProvider).value;
    if (user == null || !isStaffOversightUser(user)) return;

    final bounds = _resolveStaffDateBounds(state.staffDateRange);
    state = state.copyWith(isStaffLoading: true, clearError: true);
    try {
      // NOTE: Do NOT force employeeId = user.id here!
      // When selectedStaffEmployeeId is null, the backend strictly enforces:
      //   CEO / HR -> all employees in their own company
      //   Manager  -> only their own reporting team + own calls
      final results = await Future.wait<dynamic>([
        _repo.getSummaryRange(
          dateFrom: bounds.dateFrom,
          dateTo: bounds.dateTo,
          employeeId: state.selectedStaffEmployeeId,
        ),
        _repo.listMyCalls(
          dateFrom: bounds.dateFrom,
          dateTo: bounds.dateTo,
          employeeId: state.selectedStaffEmployeeId,
          callType: state.staffCallTypeFilter,
          search: state.staffSearchQuery,
          page: 1,
          pageSize: 60,
        ),
        _repo
            .getExcludedNumbers()
            .catchError((_) => const CallExcludedNumbersData()),
      ]);

      final exclData = results[2] as CallExcludedNumbersData;
      if (ref.read(callTrackingIsAndroidProvider)) {
        await _bridge.setExcludedNumbers(exclData.effectiveLast10List);
      }

      state = state.copyWith(
        isStaffLoading: false,
        staffSummary: results[0] as CallTodaySummaryModel,
        staffCalls: results[1] as List<CallLogEntryModel>,
        excludedNumbers: exclData,
        clearError: true,
      );
    } catch (e) {
      state = state.copyWith(isStaffLoading: false, error: e.toString());
    }
  }

  Future<void> setCallTypeFilter(String callType) async {
    state = state.copyWith(callTypeFilter: callType);
    await refreshDashboardData();
  }

  Future<void> setSearchQuery(String query) async {
    state = state.copyWith(searchQuery: query);
    await refreshDashboardData();
  }

  Future<void> addNoteToCall({
    required String callId,
    required String note,
    String? callResult,
    String? followUpDate,
  }) async {
    await _repo.addCallNote(
      callId: callId,
      note: note,
      callResult: callResult,
      followUpDate: followUpDate,
    );
    final updatedMine = state.myCalls.map((c) {
      if (c.id != callId) return c;
      return c.copyWith(
        latestNote: note.trim().isNotEmpty ? note.trim() : c.latestNote,
        latestResult: callResult ?? c.latestResult,
        latestFollowUpDate: followUpDate ?? c.latestFollowUpDate,
      );
    }).toList(growable: false);
    final updatedStaff = state.staffCalls.map((c) {
      if (c.id != callId) return c;
      return c.copyWith(
        latestNote: note.trim().isNotEmpty ? note.trim() : c.latestNote,
        latestResult: callResult ?? c.latestResult,
        latestFollowUpDate: followUpDate ?? c.latestFollowUpDate,
      );
    }).toList(growable: false);
    state = state.copyWith(
      myCalls: updatedMine,
      staffCalls: updatedStaff,
      notice: followUpDate != null && followUpDate.isNotEmpty
          ? 'Call note saved and follow-up reminder created.'
          : 'Call note saved.',
    );
  }

  /// MANDATORY STOP TRACKING ORDER:
  /// 1. First try to upload calls made BEFORE the stop (while server consent is still active).
  /// 2. Then withdraw consent on the server so no future calls can upload.
  /// 3. Finally stop periodic sync AND clear the pending offline queue + local tokens.
  Future<void> stopTracking() async {
    if (state.isStopping) return;
    state = state.copyWith(isStopping: true, clearError: true, clearNotice: true);
    int uploadedBeforeStop = 0;

    try {
      final user = ref.read(authControllerProvider).value;
      if (user != null) {
        await syncAuthTokensIfActive(user);
      }

      // Step 1: Try uploading any calls made before tapping Stop
      try {
        final flushResult = await _bridge.syncNow();
        uploadedBeforeStop = flushResult.uploadedCount;
      } catch (_) {
        // Offline flush attempt is best-effort; proceed to stop & clear
      }

      // Step 2: Withdraw consent on server
      await _repo.withdrawConsent(
        reason: 'Stopped by employee from BUSINZ HRMS mobile app',
      );

      // Step 3: Cancel periodic background sync and wipe local pending queue
      await _bridge.stopAndClearAll();

      final local = await _bridge.getLocalStatus();
      state = state.copyWith(
        step: CallTrackingViewStep.consent,
        isStopping: false,
        consentStatus: const CallConsentStatusModel(hasActiveConsent: false),
        localStatus: local,
        myCalls: const <CallLogEntryModel>[],
        todaySummary: const CallTodaySummaryModel(),
        notice: uploadedBeforeStop > 0
            ? 'Uploaded $uploadedBeforeStop call(s) made before stop, stopped tracking, and cleared pending queue.'
            : 'Call tracking stopped and pending queue cleared.',
      );
    } catch (e) {
      // Even if server withdrawal encountered a network error, still honor
      // the employee's intent locally by stopping background sync and clearing queue.
      await _bridge.stopAndClearAll();
      final local = await _bridge.getLocalStatus();
      state = state.copyWith(
        step: CallTrackingViewStep.consent,
        isStopping: false,
        localStatus: local,
        error:
            'Stopped syncing locally and cleared pending calls, but could not notify server: ${e.toString()}',
      );
    }
  }

  /// Called on Logout / Company Switch / Session Revoked.
  /// Immediately stops periodic sync and wipes local pending calls & credentials
  /// so calls can NEVER be uploaded under another employee's login.
  Future<void> stopAndClearForLogout() async {
    if (ref.read(callTrackingIsAndroidProvider)) {
      try {
        await _bridge.stopAndClearAll();
      } catch (_) {}
    }
    state = const CallTrackingState();
  }

  /// Called whenever Super Admin turns OFF the `call_tracking` module for the company.
  Future<void> stopForModuleDisabled() async {
    if (ref.read(callTrackingIsAndroidProvider)) {
      try {
        await _bridge.stopAndClearAll();
      } catch (_) {}
    }
    state = const CallTrackingState();
  }

  Future<void> openBatterySettings() => _bridge.openBatterySettings();
  Future<void> openAppSettings() => _bridge.openAppSettings();

  // ===========================================================================
  // PART D: CALL RECORDING SYNC (SEPARATE CONSENT + SAF FOLDER + PLAYBACK)
  // ===========================================================================

  /// Separate employee consent flow for uploading existing dialer audio files.
  /// Opens Android's Storage Access Framework folder picker (no All files access),
  /// saves separate recording consent on the server, and starts Wi-Fi-only auto sync.
  Future<void> acceptRecordingConsentAndPickFolder({bool? wifiOnly}) async {
    if (state.isRecordingBusy) return;
    state = state.copyWith(
      isRecordingBusy: true,
      clearError: true,
      clearNotice: true,
    );
    try {
      final picked = await _bridge.pickRecordingFolder();
      if (picked == null || picked.treeUri.isEmpty) {
        state = state.copyWith(
          isRecordingBusy: false,
          notice: 'Recording folder selection cancelled. Recording sync remains off.',
        );
        return;
      }

      final devInfo = state.deviceInfo ?? await _bridge.getDeviceInfo();
      final effectiveWifiOnly = wifiOnly ?? state.recordingConsent.wifiOnlyDefault;
      final accepted = await _repo.acceptRecordingConsent(
        consentVersion: currentConsentVersion,
        deviceIdentifier: devInfo.deviceIdentifier,
        folderLabel: picked.folderLabel,
        wifiOnly: effectiveWifiOnly,
      );

      await _bridge.configureRecordingSync(
        consentAcceptedAtMs: accepted.acceptedAt.millisecondsSinceEpoch,
        folderTreeUri: picked.treeUri,
        folderLabel: picked.folderLabel,
        wifiOnly: accepted.wifiOnly,
      );

      final recConsent = await _repo.getRecordingConsentStatus();
      // Immediately scan the newly selected folder so wrong-folder warnings or
      // simple found/uploaded/skipped status appear right away.
      final scanOutcome = await _bridge.syncRecordingsNow();
      final recLocal = await _bridge.getRecordingStatus();
      state = state.copyWith(
        isRecordingBusy: false,
        recordingConsent: recConsent,
        recordingLocal: recLocal,
        notice: scanOutcome.wrongFolder
            ? null
            : 'Call Recording Sync enabled for "${recLocal.folderLabel.isNotEmpty ? recLocal.folderLabel : picked.folderLabel}" (${accepted.wifiOnly ? 'Wi-Fi only' : 'Wi-Fi & Mobile Data'}).',
        error: scanOutcome.wrongFolder
            ? 'Wrong folder, please select Recordings/Call'
            : null,
        clearError: !scanOutcome.wrongFolder,
      );
    } catch (e) {
      state = state.copyWith(
        isRecordingBusy: false,
        error: e.toString(),
      );
    }
  }

  Future<void> toggleRecordingWifiOnly(bool wifiOnly) async {
    if (state.isRecordingBusy) return;
    final local = state.recordingLocal;
    if (!local.enabled || local.folderTreeUri.isEmpty) return;
    state = state.copyWith(isRecordingBusy: true, clearError: true);
    try {
      final devInfo = state.deviceInfo ?? await _bridge.getDeviceInfo();
      final accepted = await _repo.acceptRecordingConsent(
        consentVersion: currentConsentVersion,
        deviceIdentifier: devInfo.deviceIdentifier,
        folderLabel: local.folderLabel,
        wifiOnly: wifiOnly,
      );
      await _bridge.configureRecordingSync(
        consentAcceptedAtMs: local.consentAcceptedAtMs > 0
            ? local.consentAcceptedAtMs
            : accepted.acceptedAt.millisecondsSinceEpoch,
        folderTreeUri: local.folderTreeUri,
        folderLabel: local.folderLabel,
        wifiOnly: wifiOnly,
      );
      final recConsent = await _repo.getRecordingConsentStatus();
      final recLocal = await _bridge.getRecordingStatus();
      state = state.copyWith(
        isRecordingBusy: false,
        recordingConsent: recConsent,
        recordingLocal: recLocal,
        notice: wifiOnly
            ? 'Recordings will upload on Wi-Fi only.'
            : 'Recordings will upload on Wi-Fi or mobile data.',
      );
    } catch (e) {
      state = state.copyWith(isRecordingBusy: false, error: e.toString());
    }
  }

  Future<void> syncRecordingsNow() async {
    if (state.isRecordingSyncing) return;
    state = state.copyWith(
      isRecordingSyncing: true,
      clearError: true,
      clearNotice: true,
    );
    try {
      final user = ref.read(authControllerProvider).value;
      if (user != null) {
        await syncAuthTokensIfActive(user);
      }
      final result = await _bridge.syncRecordingsNow();
      final recLocal = await _bridge.getRecordingStatus();

      String? notice;
      if (result.wrongFolder) {
        notice = null;
      } else if (result.stoppedByServer) {
        notice = 'Call recording sync was turned off by your company or withdrawn.';
      } else if (result.summary.isNotEmpty) {
        notice = result.summary;
      } else if (result.waitingForWifi) {
        notice = 'Waiting for Wi-Fi to upload call recordings.';
      } else if (result.success) {
        notice =
            'Found ${result.foundCount} · Uploaded ${result.uploadedCount} · Skipped ${result.skippedCount}';
      }

      state = state.copyWith(
        isRecordingSyncing: false,
        recordingLocal: recLocal,
        notice: notice,
        error: result.wrongFolder
            ? 'Wrong folder, please select Recordings/Call'
            : (result.success || result.waitingForWifi ? null : result.error),
        clearError: !result.wrongFolder && (result.success || result.waitingForWifi),
      );
      await refreshDashboardData();
    } catch (e) {
      state = state.copyWith(isRecordingSyncing: false, error: e.toString());
    }
  }

  Future<void> stopRecordingSync() async {
    if (state.isRecordingBusy) return;
    state = state.copyWith(
      isRecordingBusy: true,
      clearError: true,
      clearNotice: true,
    );
    try {
      try {
        await _repo.withdrawRecordingConsent();
      } catch (_) {}
      await _bridge.stopRecordingSync();
      await _bridge.stopRecordingPlayback();
      final recConsent = await _repo
          .getRecordingConsentStatus()
          .catchError((_) => const CallRecordingConsentStatusModel());
      final recLocal = await _bridge.getRecordingStatus();
      state = state.copyWith(
        isRecordingBusy: false,
        recordingConsent: recConsent,
        recordingLocal: recLocal,
        clearPlayingCallId: true,
        notice: 'Call recording sync stopped. No files were deleted from your phone.',
      );
    } catch (e) {
      state = state.copyWith(isRecordingBusy: false, error: e.toString());
    }
  }

  String _resolveStreamUrl(String playPath) {
    if (playPath.startsWith('http://') || playPath.startsWith('https://')) {
      return playPath;
    }
    final parsed = Uri.tryParse(AppConfig.apiBaseUrl);
    if (parsed == null || parsed.host.isEmpty) return playPath;
    final origin =
        '${parsed.scheme}://${parsed.host}${parsed.hasPort ? ':${parsed.port}' : ''}';
    return '$origin$playPath';
  }

  Future<void> togglePlayRecording(CallLogEntryModel entry) async {
    if (!entry.hasRecording) return;
    if (state.playingCallId == entry.id) {
      await _bridge.stopRecordingPlayback();
      state = state.copyWith(clearPlayingCallId: true);
      return;
    }

    state = state.copyWith(
      loadingPlayCallId: entry.id,
      clearError: true,
    );
    try {
      final playPath = await _repo.createRecordingPlayLink(entry.id);
      final fullUrl = _resolveStreamUrl(playPath);
      final ok = await _bridge.playRecordingUrl(fullUrl);
      if (!ok) {
        state = state.copyWith(
          clearLoadingPlayCallId: true,
          clearPlayingCallId: true,
          error: 'Recording not available',
        );
        return;
      }
      state = state.copyWith(
        clearLoadingPlayCallId: true,
        playingCallId: entry.id,
      );
    } catch (e) {
      state = state.copyWith(
        clearLoadingPlayCallId: true,
        clearPlayingCallId: true,
        error: e.toString().contains('Recording not available')
            ? 'Recording not available'
            : e.toString(),
      );
    }
  }

  Future<void> stopRecordingPlayback() async {
    await _bridge.stopRecordingPlayback();
    state = state.copyWith(clearPlayingCallId: true);
  }

  // ===========================================================================
  // EXCLUDED NUMBERS (COMPANY INTERNAL + EMPLOYEE PERSONAL)
  // ===========================================================================

  Future<void> refreshExcludedNumbers() async {
    try {
      final data = await _repo.getExcludedNumbers();
      if (ref.read(callTrackingIsAndroidProvider)) {
        await _bridge.setExcludedNumbers(data.effectiveLast10List);
      }
      state = state.copyWith(excludedNumbers: data);
    } catch (e) {
      state = state.copyWith(error: e.toString());
    }
  }

  Future<void> addExcludedNumber({
    required String scope,
    required String phoneNumber,
    String? label,
  }) async {
    state = state.copyWith(isExcludedBusy: true, clearError: true);
    try {
      await _repo.addExcludedNumber(
        scope: scope,
        phoneNumber: phoneNumber,
        label: label,
      );
      final data = await _repo.getExcludedNumbers();
      if (ref.read(callTrackingIsAndroidProvider)) {
        await _bridge.setExcludedNumbers(data.effectiveLast10List);
      }
      state = state.copyWith(
        isExcludedBusy: false,
        excludedNumbers: data,
        notice: scope == 'company'
            ? 'Company internal number excluded from calls and recordings.'
            : 'Personal number excluded. Its calls and recordings will never upload.',
      );
    } catch (e) {
      state = state.copyWith(isExcludedBusy: false, error: e.toString());
      rethrow;
    }
  }

  Future<void> deleteExcludedNumber(String id) async {
    state = state.copyWith(isExcludedBusy: true, clearError: true);
    try {
      await _repo.deleteExcludedNumber(id);
      final data = await _repo.getExcludedNumbers();
      if (ref.read(callTrackingIsAndroidProvider)) {
        await _bridge.setExcludedNumbers(data.effectiveLast10List);
      }
      state = state.copyWith(
        isExcludedBusy: false,
        excludedNumbers: data,
        notice: 'Excluded number removed.',
      );
    } catch (e) {
      state = state.copyWith(isExcludedBusy: false, error: e.toString());
      rethrow;
    }
  }
}
