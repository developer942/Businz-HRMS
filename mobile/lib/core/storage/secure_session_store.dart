import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

class SecureSessionStore {
  const SecureSessionStore(
    this._storage, {
    MethodChannel? fallbackChannel,
  }) : _fallbackChannel = fallbackChannel ?? _defaultFallbackChannel;

  static const _accessKey = 'businz_access_token';
  static const _refreshKey = 'businz_refresh_token';
  static const _userKey = 'businz_session_user';
  static const MethodChannel _defaultFallbackChannel =
      MethodChannel('com.businz.hrms/session_storage');

  /// Process-local mirror so sign-in and active API calls never fail even if
  /// platform storage channels are temporarily unavailable.
  static final Map<String, String> _memoryMirror = <String, String>{};

  final FlutterSecureStorage _storage;
  final MethodChannel _fallbackChannel;

  Future<String?> _readKey(String key) async {
    try {
      final secureValue = await _storage.read(key: key);
      if (secureValue != null && secureValue.isNotEmpty) {
        _memoryMirror[key] = secureValue;
        return secureValue;
      }
    } on MissingPluginException {
      // Fall through to native SharedPreferences fallback channel.
    } on PlatformException {
      // Android Keystore / EncryptedSharedPreferences error: fall through safely.
    } catch (_) {
      // Unexpected storage failure: fall through safely.
    }

    try {
      final fallbackValue = await _fallbackChannel.invokeMethod<String>(
        'read',
        <String, dynamic>{'key': key},
      );
      if (fallbackValue != null && fallbackValue.isNotEmpty) {
        _memoryMirror[key] = fallbackValue;
        return fallbackValue;
      }
    } catch (_) {
      // Ignore if fallback channel is unavailable (e.g., unit tests).
    }

    final cached = _memoryMirror[key];
    return (cached != null && cached.isNotEmpty) ? cached : null;
  }

  Future<void> _writeKey(String key, String value) async {
    _memoryMirror[key] = value;
    var wroteToSecureStorage = false;
    try {
      await _storage.write(key: key, value: value);
      wroteToSecureStorage = true;
    } on MissingPluginException {
      wroteToSecureStorage = false;
    } on PlatformException {
      wroteToSecureStorage = false;
    } catch (_) {
      wroteToSecureStorage = false;
    }

    if (wroteToSecureStorage) {
      // Remove any stale fallback copy so secure storage remains the sole source.
      try {
        await _fallbackChannel.invokeMethod<void>(
          'delete',
          <String, dynamic>{'key': key},
        );
      } catch (_) {}
      return;
    }

    // Primary secure storage failed on this device: persist to app-private native storage.
    try {
      await _fallbackChannel.invokeMethod<void>(
        'write',
        <String, dynamic>{'key': key, 'value': value},
      );
    } catch (_) {
      // Process-local mirror already holds the session value.
    }
  }

  Future<void> _deleteKey(String key) async {
    _memoryMirror.remove(key);
    try {
      await _storage.delete(key: key);
    } catch (_) {}
    try {
      await _fallbackChannel.invokeMethod<void>(
        'delete',
        <String, dynamic>{'key': key},
      );
    } catch (_) {}
  }

  Future<String?> readAccessToken() => _readKey(_accessKey);
  Future<String?> readRefreshToken() => _readKey(_refreshKey);

  Future<String?> readProtectedValue(String key) => _readKey(key);

  Future<void> writeProtectedValue(String key, String value) =>
      _writeKey(key, value);

  Future<void> deleteProtectedValue(String key) => _deleteKey(key);

  Future<Map<String, dynamic>?> readUser() async {
    final raw = await _readKey(_userKey);
    if (raw == null || raw.isEmpty) return null;
    try {
      return Map<String, dynamic>.from(jsonDecode(raw) as Map);
    } catch (_) {
      return null;
    }
  }

  Future<void> save({
    required String accessToken,
    String? refreshToken,
    required Map<String, dynamic> user,
  }) async {
    await Future.wait([
      _writeKey(_accessKey, accessToken),
      if (refreshToken != null && refreshToken.isNotEmpty)
        _writeKey(_refreshKey, refreshToken),
      _writeKey(_userKey, jsonEncode(user)),
    ]);
  }

  Future<void> clear() async {
    await Future.wait([
      _deleteKey(_accessKey),
      _deleteKey(_refreshKey),
      _deleteKey(_userKey),
    ]);
  }
}
