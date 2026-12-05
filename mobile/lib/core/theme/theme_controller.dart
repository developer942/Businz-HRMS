import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../app/providers.dart';

class ThemeController extends Notifier<ThemeMode> {
  static const _storageKey = 'businz_theme_mode';

  @override
  ThemeMode build() {
    _restore();
    return ThemeMode.light;
  }

  Future<void> _restore() async {
    try {
      final saved =
          await ref.read(secureStoreProvider).readProtectedValue(_storageKey);
      if (saved == 'dark') {
        state = ThemeMode.dark;
      } else {
        // System mode removed; normalize any legacy 'system' or 'light' preference to Light.
        state = ThemeMode.light;
      }
    } catch (_) {
      // Fall back safely to light mode.
    }
  }

  Future<void> setMode(ThemeMode mode) async {
    final normalized = mode == ThemeMode.dark ? ThemeMode.dark : ThemeMode.light;
    state = normalized;
    try {
      final value = normalized == ThemeMode.dark ? 'dark' : 'light';
      await ref
          .read(secureStoreProvider)
          .writeProtectedValue(_storageKey, value);
    } catch (_) {
      // Keep in-memory selection even if secure storage is unavailable.
    }
  }
}

final themeModeProvider = NotifierProvider<ThemeController, ThemeMode>(
  ThemeController.new,
);
