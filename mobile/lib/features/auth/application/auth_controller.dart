import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../app/providers.dart';
import '../../../core/models/app_user.dart';
import '../../dashboard/presentation/dashboard_screen.dart';
import '../../tracking/application/duty_tracking_controller.dart';
import '../data/auth_repository.dart';

class AuthController extends AsyncNotifier<AppUser?> {
  @override
  Future<AppUser?> build() async {
    final repo = ref.read(authRepositoryProvider);
    // Zero-latency cache-first boot on real AuthRepository: paint Home immediately
    // from locally cached session while silently revalidating /auth/me in background.
    if (repo.runtimeType == AuthRepository) {
      final cached = await repo.readCachedSessionUser();
      if (cached != null) {
        unawaited(_revalidateSessionInBackground(repo, cached));
        return cached;
      }
    }
    return repo.restore();
  }

  Future<void> _revalidateSessionInBackground(
    AuthRepository repo,
    AppUser cached,
  ) async {
    final result = await repo.verifySessionSilently();
    if (result.sessionRevoked) {
      DashboardScreen.clearAllCachedSnapshots(ref.read(secureStoreProvider));
      ref.read(hrmsRepositoryProvider).invalidateCache();
      state = const AsyncData(null);
      return;
    }
    final fresh = result.user;
    if (fresh == null) return;
    // Only emit a state update if authoritative identity/entitlements changed,
    // avoiding an unnecessary full HomeShell rebuild on every boot.
    final changed = fresh.id != cached.id ||
        fresh.role != cached.role ||
        fresh.name != cached.name ||
        fresh.companyId != cached.companyId ||
        fresh.mustChangePassword != cached.mustChangePassword ||
        fresh.subscriptionStatus != cached.subscriptionStatus ||
        fresh.isGrandfathered != cached.isGrandfathered ||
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
    return state.hasValue && state.value != null;
  }

  Future<bool> verifyEmailOtp(String email, String otp) async {
    state = const AsyncLoading();
    state = await AsyncValue.guard(
      () => ref.read(authRepositoryProvider).verifyEmailOtp(email, otp),
    );
    return state.hasValue && state.value != null;
  }

  Future<void> logout() async {
    try {
      await ref
          .read(dutyTrackingControllerProvider.notifier)
          .stopForPunchOut();
    } catch (_) {
      // Never block logout if tracking controller was idle
    }
    DashboardScreen.clearAllCachedSnapshots(ref.read(secureStoreProvider));
    ref.read(hrmsRepositoryProvider).invalidateCache();
    await ref.read(authRepositoryProvider).logout();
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

  Future<bool> switchCompany(String companyId) async {
    try {
      await ref
          .read(dutyTrackingControllerProvider.notifier)
          .stopForPunchOut();
    } catch (_) {}
    DashboardScreen.clearAllCachedSnapshots(ref.read(secureStoreProvider));
    ref.read(hrmsRepositoryProvider).invalidateCache();
    state = const AsyncLoading();
    state = await AsyncValue.guard(
      () => ref.read(authRepositoryProvider).switchCompany(companyId),
    );
    return state.hasValue && state.value != null;
  }

  Future<void> refreshEntitlements() async {
    final current = state.value;
    if (current == null) return;
    try {
      final ent =
          await ref.read(authRepositoryProvider).fetchWorkspaceEntitlements();
      final status = ent['subscriptionStatus']?.toString();
      final isGrandfathered = ent['isGrandfathered'] is bool
          ? ent['isGrandfathered'] as bool
          : current.isGrandfathered;
      final mods = ent['enabledModules'] is List
          ? (ent['enabledModules'] as List).map((e) => e.toString()).toList()
          : current.enabledModules;
      state = AsyncData(current.copyWith(
        isGrandfathered: isGrandfathered,
        subscriptionStatus: status ?? current.subscriptionStatus,
        enabledModules: mods,
      ));
    } catch (_) {
      // Non-fatal in offline mode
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
