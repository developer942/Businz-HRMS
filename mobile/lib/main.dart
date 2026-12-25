import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'app/app.dart';
import 'app/providers.dart';
import 'core/config/app_config.dart';
import 'core/diagnostics/test_crash_reporter.dart';

void main() {
  if (!AppConfig.enableTestCrashScreen) {
    WidgetsFlutterBinding.ensureInitialized();
    runApp(
      ProviderScope(overrides: appOverrides(), child: const BusinzHrmsApp()),
    );
    return;
  }

  runZonedGuarded(
    () {
      WidgetsFlutterBinding.ensureInitialized();
      TestCrashReporterBridge.installFlutterErrorHooks();
      runApp(
        ProviderScope(overrides: appOverrides(), child: const BusinzHrmsApp()),
      );
    },
    (Object error, StackTrace stack) {
      TestCrashReporterBridge.reportFlutterCrash(error, stack);
    },
  );
}
