import 'dart:ui';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../config/app_config.dart';

/// TEST-APK-ONLY Flutter error bridge.
/// Active strictly when `AppConfig.enableTestCrashScreen == true`
/// (`--dart-define=ENABLE_TEST_CRASH_SCREEN=true`). Never enabled in final staff APKs.
class TestCrashReporterBridge {
  const TestCrashReporterBridge._();

  static const MethodChannel _channel =
      MethodChannel('com.businz.hrms/test_crash');

  static bool _reporting = false;

  static String sanitizeCrashText(String input) {
    if (input.isEmpty) return '';
    var text = input;
    // 1. Redact JWTs
    text = text.replaceAll(
      RegExp(r'eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}'),
      '[REDACTED_TOKEN]',
    );
    // 2. Redact Bearer / Basic authorization tokens
    text = text.replaceAllMapped(
      RegExp(r'\b(Bearer|Basic)\s+[A-Za-z0-9._\-+/=]{8,}', caseSensitive: false),
      (m) => '${m.group(1)} [REDACTED]',
    );
    // 3. Redact password / token / secret / cookie key-value pairs
    text = text.replaceAllMapped(
      RegExp(
        r'''\b(password|passwd|pwd|access_?token|refresh_?token|auth_?token|token|secret|api_?key|authorization|cookie)\s*([:=])\s*["']?[^"'\s,;}\]]+["']?''',
        caseSensitive: false,
      ),
      (m) => '${m.group(1)}${m.group(2)}[REDACTED]',
    );
    // 4. Redact phone numbers (tel: URIs, phone fields, +country numbers, 10-digit Indian mobile numbers)
    text = text.replaceAll(
      RegExp(r'\btel:\+?[0-9\-\s().]{6,}', caseSensitive: false),
      'tel:[REDACTED_PHONE]',
    );
    text = text.replaceAllMapped(
      RegExp(
        r'''\b(phone|phone_?number|mobile|contact_?number)\s*([:=])\s*["']?[+\d\s\-().]{7,}["']?''',
        caseSensitive: false,
      ),
      (m) => '${m.group(1)}${m.group(2)}[REDACTED_PHONE]',
    );
    text = text.replaceAll(
      RegExp(r'(?<!\d)\+\d{1,3}[\s\-]?\d{4,5}[\s\-]?\d{4,6}(?!\d)'),
      '[REDACTED_PHONE]',
    );
    text = text.replaceAll(
      RegExp(r'(?<![\dA-Za-z:])[6-9]\d{9}(?![\dA-Za-z])'),
      '[REDACTED_PHONE]',
    );
    return text;
  }

  static void installFlutterErrorHooks() {
    if (!AppConfig.enableTestCrashScreen) return;

    final previousFlutterError = FlutterError.onError;
    FlutterError.onError = (FlutterErrorDetails details) {
      previousFlutterError?.call(details);
      reportFlutterCrash(
        details.exception,
        details.stack ?? StackTrace.current,
        contextHint: details.context?.toDescription(),
      );
    };

    PlatformDispatcher.instance.onError = (Object error, StackTrace stack) {
      reportFlutterCrash(error, stack);
      return true;
    };

    ErrorWidget.builder = (FlutterErrorDetails details) {
      final safe = sanitizeCrashText(details.exceptionAsString());
      return Material(
        color: const Color(0xFFFEF2F2),
        child: SafeArea(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: SingleChildScrollView(
              child: Text(
                'TEST BUILD ERROR:\n$safe',
                style: const TextStyle(
                  color: Color(0xFF991B1B),
                  fontSize: 13,
                  fontFamily: 'monospace',
                ),
              ),
            ),
          ),
        ),
      );
    };
  }

  static Future<void> reportFlutterCrash(
    Object error,
    StackTrace? stack, {
    String? contextHint,
  }) async {
    if (!AppConfig.enableTestCrashScreen) return;
    if (_reporting) return;
    _reporting = true;
    try {
      final header = contextHint != null && contextHint.trim().isNotEmpty
          ? '${error.runtimeType}: $error ($contextHint)'
          : '${error.runtimeType}: $error';
      final safeMain = sanitizeCrashText(header);
      final safeTrace = sanitizeCrashText((stack ?? StackTrace.current).toString());
      await _channel.invokeMethod<void>(
        'reportFlutterCrash',
        <String, dynamic>{
          'mainError': safeMain,
          'stackTrace': safeTrace,
        },
      );
    } catch (_) {
      // Ignore if native channel is unavailable
    } finally {
      _reporting = false;
    }
  }
}
