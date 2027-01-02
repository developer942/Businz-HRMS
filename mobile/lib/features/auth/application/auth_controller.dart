import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../app/providers.dart';
import '../../../core/models/app_user.dart';
import '../../call_tracking/application/call_tracking_controller.dart';
import '../../dashboard/presentation/dashboard_screen.dart';
import '../../tracking/application/duty_tracking_controller.dart';
import '../data/auth_repository.dart';

class AuthController extends AsyncNotifier<AppUser?> {
  DateTime? _lastEntitlementRefreshAt;
  Future<void>? _entitlementRefreshInFlight;

  @override
  Future<AppUser?> build() async {
    final repo = ref.read(authRepositoryProvider);
    // Zero-latency cache-first boot on real AuthRepository: paint Home immediately
    // from locally cached session while silently revalidating /auth/me in background.
    if (repo.runtimeType == AuthRepository) {
      final cached = await repo.readCachedSessionUser();
      if (cached != null) {
        unawaited(_enforceTrackingEntitlement(cached));
        unawaited(_revalidateSessionInBackground(repo, cached));
        return cached;
      }
    }
    final restored = await repo.restore();
    if (restored != null) {
      unawaited(_enforceTrackingEntitlement(restored));
    }
    return restored;
  }

  Future<void> _enforceTrackingEntitlement(AppUser user) async {
    if (!user.hasModule('tracking')) {
      try {
        await ref
            .read(dutyTrackingControllerProvider.notifier)
            .stopForModuleDisabled();
      } catch (_) {
        // Never block auth updates if tracking controller is uninitialized.
      }
    }
    if (!user.hasModule('call_tracking')) {
      try {
        await ref
            .read(callTrackingControllerProvider.notifier)
            .stopForModuleDisabled();
      } catch (_) {}
    } else {
      try {
        await ref
            .read(callTrackingControllerProvider.notifier)
            .syncAuthTokensIfActive(user);
      } catch (_) {}
    }
  }

  Future<void> _revalidateSessionInBackground(
    AuthRepository repo,
    AppUser cached,
  ) async {
    final result = await repo.verifySessionSilently();
    if (result.sessionRevoked) {
      try {
        await ref
            .read(dutyTrackingControllerProvider.notifier)
            .stopForPunchOut(flushPending: false);
      } catch (_) {}
      try {
        await ref
            .read(callTrackingControllerProvider.notifier)
            .stopAndClearForLogout();
      } catch (_) {}
      DashboardScreen.clearAllCachedSnapshots(ref.read(secureStoreProvider));
      ref.read(hrmsRepositoryProvider).invalidateCache();
      state = const AsyncData(null);
      return;
    }
    final fresh = result.user;
    if (fresh == null) {
      // Still try live entitlements endpoint when available.
      unawaited(refreshEntitlements(force: false));
      return;
    }
    await _enforceTrackingEntitlement(fresh);
    // Only emit a state update if authoritative identity/entitlements changed,
    // avoiding an unnecessary full HomeShell rebuild on every boot.
    final changed = fresh.id != cached.id ||
        fresh.employeeId != cached.employeeId ||
        fresh.email != cached.email ||
        fresh.role != cached.role ||
        fresh.name != cached.name ||
        fresh.department != cached.department ||
        fresh.designation != cached.designation ||
        fresh.attendanceMethod != cached.attendanceMethod ||
        fresh.canonicalAttendanceMethod != cached.canonicalAttendanceMethod ||
        fresh.avatarUrl != cached.avatarUrl ||
        fresh.companyId != cached.companyId ||
        fresh.mustChangePassword != cached.mustChangePassword ||
        fresh.subscriptionStatus != cached.subscriptionStatus ||
        fresh.isGrandfathered != cached.isGrandfathered ||
        fresh.entitlementsLoaded != cached.entitlementsLoaded ||
        fresh.enabledModules.join(',') != cached.enabledModules.join(',');
    if (changed) {
      state = AsyncData(fresh);
    }
  }

  Future<bool> login(String identifier, String password) async {
    state = const AsyncLoading();
    state = await AsyncValue.guard(
      () => ref.read(authRepositoryProvider).login(identifier, password),
    );
    final signedIn = state.value;
    if (signedIn != null) {
      await _enforceTrackingEntitlement(signedIn);
      unawaited(refreshEntitlements(force: true));
    }
    return state.hasValue && signedIn != null;
  }

  Future<bool> verifyEmailOtp(String email, String otp) async {
    state = const AsyncLoading();
    state = await AsyncValue.guard(
      () => ref.read(authRepositoryProvider).verifyEmailOtp(email, otp),
    );
    final signedIn = state.value;
    if (signedIn != null) {
      await _enforceTrackingEntitlement(signedIn);
      unawaited(refreshEntitlements(force: true));
    }
    return state.hasValue && signedIn != null;
  }

  Future<void> logout() async {
    try {
      await ref
          .read(dutyTrackingControllerProvider.notifier)
          .stopForPunchOut();
    } catch (_) {
      // Never block logout if tracking controller was idle
    }
    try {
      await ref
          .read(callTrackingControllerProvider.notifier)
          .stopAndClearForLogout();
    } catch (_) {
      // Never block logout if call tracking controller was idle
    }
    DashboardScreen.clearAllCachedSnapshots(ref.read(secureStoreProvider));
    ref.read(hrmsRepositoryProvider).invalidateCache();
    await ref.read(authRepositoryProvider).logout();
    _lastEntitlementRefreshAt = null;
    state = const AsyncData(null);
  }

  Future<void> changePassword(
      String currentPassword, String newPassword) async {
    await ref.read(authRepositoryProvider).changePassword(
          currentPassword: currentPassword,
          newPassword: newPassword,
        );
    final user = state.value;
    if (user != null) {
      state = AsyncData(user.copyWith(mustChangePassword: false));
    }
  }

  Future<String?> updateMyAvatar(String? avatarUrl) async {
    final saved = await ref.read(authRepositoryProvider).updateMyAvatar(avatarUrl);
    final user = state.value;
    if (user != null) {
      state = AsyncData(
        saved == null
            ? user.copyWith(clearAvatar: true)
            : user.copyWith(avatarUrl: saved),
      );
    }
    ref.read(hrmsRepositoryProvider).invalidateCache();
    return saved;
  }

  Future<bool> switchCompany(String companyId) async {
    try {
      await ref
          .read(dutyTrackingControllerProvider.notifier)
          .stopForPunchOut();
    } catch (_) {}
    try {
      await ref
          .read(callTrackingControllerProvider.notifier)
          .stopAndClearForLogout();
    } catch (_) {}
    DashboardScreen.clearAllCachedSnapshots(ref.read(secureStoreProvider));
    ref.read(hrmsRepositoryProvider).invalidateCache();
    _lastEntitlementRefreshAt = null;
    state = const AsyncLoading();
    state = await AsyncValue.guard(
      () => ref.read(authRepositoryProvider).switchCompany(companyId),
    );
    final switched = state.value;
    if (switched != null) {
      await _enforceTrackingEntitlement(switched);
      unawaited(refreshEntitlements(force: true));
    }
    return state.hasValue && switched != null;
  }

  /// Fetches the authoritative company module list from `/saas/workspace/entitlements`
  /// (same source as the website), persists it to the company-scoped offline cache,
  /// updates the live UI without logout, and stops background GPS tracking if
  /// `tracking` was disabled.
  Future<void> refreshEntitlements({bool force = false}) {
    final inFlight = _entitlementRefreshInFlight;
    if (inFlight != null) return inFlight;
    if (!force &&
        _lastEntitlementRefreshAt != null &&
        DateTime.now().difference(_lastEntitlementRefreshAt!) <
            const Duration(seconds: 3)) {
      return Future<void>.value();
    }
    final op = _refreshEntitlementsInternal();
    _entitlementRefreshInFlight = op;
    return op.whenComplete(() => _entitlementRefreshInFlight = null);
  }

  Future<void> _refreshEntitlementsInternal() async {
    final current = state.value;
    if (current == null) return;
    final repo = ref.read(authRepositoryProvider);
    // Avoid throwing UnimplementedError on minimal unit-test stub repos.
    if (repo.runtimeType != AuthRepository) {
      try {
        await repo.fetchWorkspaceEntitlements();
      } catch (_) {
        return;
      }
    }
    try {
      final ent = await repo.fetchWorkspaceEntitlements();
      if (ent.isEmpty) return;
      final latestCurrent = state.value;
      if (latestCurrent == null ||
          latestCurrent.companyId != current.companyId ||
          latestCurrent.id != current.id) {
        return;
      }
      final status = ent['subscriptionStatus']?.toString();
      final isGrandfathered = ent['isGrandfathered'] is bool
          ? ent['isGrandfathered'] as bool
          : latestCurrent.isGrandfathered;
      final hasModsField = ent['enabledModules'] is List;
      final mods = hasModsField
          ? (ent['enabledModules'] as List)
              .map((e) => e.toString().trim())
              .where((e) => e.isNotEmpty)
              .toList(growable: false)
          : latestCurrent.enabledModules;

      final updated = latestCurrent.copyWith(
        isGrandfathered: isGrandfathered,
        subscriptionStatus: status ?? latestCurrent.subscriptionStatus,
        enabledModules: mods,
        entitlementsLoaded: hasModsField || latestCurrent.entitlementsLoaded,
      );
      _lastEntitlementRefreshAt = DateTime.now();

      await repo.persistRefreshedUser(updated);
      await _enforceTrackingEntitlement(updated);

      final changed = updated.isGrandfathered != latestCurrent.isGrandfathered ||
          updated.subscriptionStatus != latestCurrent.subscriptionStatus ||
          updated.entitlementsLoaded != latestCurrent.entitlementsLoaded ||
          updated.enabledModules.join(',') !=
              latestCurrent.enabledModules.join(',');
      if (changed) {
        state = AsyncData(updated);
      }
    } catch (_) {
      // Non-fatal in offline mode: keep the company's last saved entitlement list.
    }
  }

  /// Refreshes the signed-in user profile (`attendanceMethod`, `role`,
  /// `department`, `designation`, `name`, `avatarUrl`) from `/auth/me` on app
  /// resume so HR updates made on Web take effect without an app restart.
  Future<void> refreshSessionUser() async {
    final current = state.value;
    if (current == null) return;
    final repo = ref.read(authRepositoryProvider);
    if (repo.runtimeType != AuthRepository) return;
    try {
      await _revalidateSessionInBackground(repo, current);
    } catch (_) {
      // Non-fatal on offline resume.
    }
  }
}

final authRepositoryProvider = Provider<AuthRepository>(
  (ref) => throw UnimplementedError(
      'AuthRepository is initialized in app providers.'),
);

final authControllerProvider = AsyncNotifierProvider<AuthController, AppUser?>(
  AuthController.new,
);
