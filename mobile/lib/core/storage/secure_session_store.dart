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
  static const _entitlementsPrefix = 'businz_company_entitlements_';
  static const _entitlementsIndexKey = 'businz_entitlements_company_index';
  static const MethodChannel _defaultFallbackChannel =
      MethodChannel('com.businz.hrms/session_storage');

  /// Process-local mirror keyed per storage instance so repeated token reads
  /// across concurrent API calls resolve in microseconds without hitting the
  /// Android Keystore platform channel on every request, while keeping separate
  /// test instances strictly isolated.
  static final Map<String, String> _memoryMirror = <String, String>{};

  final FlutterSecureStorage _storage;
  final MethodChannel _fallbackChannel;

  String _cacheKey(String key) => '${identityHashCode(_storage)}|$key';

  Future<String?> _readKey(String key) async {
    final cKey = _cacheKey(key);
    final cached = _memoryMirror[cKey];
    if (cached != null && cached.isNotEmpty) {
      return cached;
    }

    try {
      final secureValue = await _storage.read(key: key);
      if (secureValue != null && secureValue.isNotEmpty) {
        _memoryMirror[cKey] = secureValue;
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
        _memoryMirror[cKey] = fallbackValue;
        // Self-heal FlutterSecureStorage if Android Keystore reset after OS update
        try {
          await _storage.write(key: key, value: fallbackValue);
        } catch (_) {}
        return fallbackValue;
      }
    } catch (_) {
      // Ignore if fallback channel is unavailable (e.g., unit tests).
    }

    return null;
  }

  Future<void> _writeKey(String key, String value) async {
    _memoryMirror[_cacheKey(key)] = value;
    try {
      await _storage.write(key: key, value: value);
    } on MissingPluginException {
      // Fall through to native app-private mirror.
    } on PlatformException {
      // Fall through to native app-private mirror.
    } catch (_) {
      // Fall through to native app-private mirror.
    }

    // Also mirror into app-private storage (MODE_PRIVATE, allowBackup=false) so
    // Android Keystore / EncryptedSharedPreferences resets (`resetOnError: true`)
    // after OS security updates never silently wipe active refresh tokens and cause
    // unexpected weekly logouts. Both stores are wiped atomically on `_deleteKey`/`clear`.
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
    _memoryMirror.remove(_cacheKey(key));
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

  static String entitlementsCacheKey(String companyId) =>
      '$_entitlementsPrefix${companyId.trim()}';

  Future<void> clear() async {
    await clearCompanyEntitlements();
    await Future.wait([
      _deleteKey(_accessKey),
      _deleteKey(_refreshKey),
      _deleteKey(_userKey),
    ]);
  }
}

/// Extension on [SecureSessionStore] so per-company offline entitlement caching
/// works uniformly across both production [SecureSessionStore] and lightweight
/// in-memory test fakes implementing `readProtectedValue`/`writeProtectedValue`.
extension SecureSessionStoreEntitlementsExtension on SecureSessionStore {
  Future<void> saveCompanyEntitlements({
    required String companyId,
    required List<String> enabledModules,
    required bool isGrandfathered,
    String? subscriptionStatus,
  }) async {
    final cleanId = companyId.trim();
    if (cleanId.isEmpty) return;
    final payload = <String, dynamic>{
      'companyId': cleanId,
      'enabledModules': enabledModules,
      'isGrandfathered': isGrandfathered,
      if (subscriptionStatus != null && subscriptionStatus.trim().isNotEmpty)
        'subscriptionStatus': subscriptionStatus.trim(),
      'savedAt': DateTime.now().toUtc().toIso8601String(),
    };
    await writeProtectedValue(
      SecureSessionStore.entitlementsCacheKey(cleanId),
      jsonEncode(payload),
    );
    final indexRaw =
        await readProtectedValue(SecureSessionStore._entitlementsIndexKey);
    final ids = <String>{cleanId};
    if (indexRaw != null && indexRaw.isNotEmpty) {
      try {
        final parsed = jsonDecode(indexRaw);
        if (parsed is List) {
          for (final item in parsed) {
            final cid = item.toString().trim();
            if (cid.isNotEmpty) ids.add(cid);
          }
        }
      } catch (_) {}
    }
    await writeProtectedValue(
      SecureSessionStore._entitlementsIndexKey,
      jsonEncode(ids.toList(growable: false)),
    );
  }

  Future<
      ({
        List<String> enabledModules,
        bool isGrandfathered,
        String? subscriptionStatus,
      })?> readCompanyEntitlements(String companyId) async {
    final cleanId = companyId.trim();
    if (cleanId.isEmpty) return null;
    final raw =
        await readProtectedValue(SecureSessionStore.entitlementsCacheKey(cleanId));
    if (raw == null || raw.isEmpty) return null;
    try {
      final decoded = jsonDecode(raw);
      if (decoded is! Map) return null;
      final savedCid = (decoded['companyId'] ?? '').toString().trim();
      if (savedCid.isNotEmpty && savedCid != cleanId) return null;
      final rawMods = decoded['enabledModules'];
      final mods = rawMods is List
          ? rawMods
              .map((e) => e.toString().trim())
              .where((e) => e.isNotEmpty)
              .toList(growable: false)
          : const <String>[];
      final grandfathered = decoded['isGrandfathered'] == true;
      final status = decoded['subscriptionStatus']?.toString().trim();
      return (
        enabledModules: mods,
        isGrandfathered: grandfathered,
        subscriptionStatus: (status == null || status.isEmpty) ? null : status,
      );
    } catch (_) {
      return null;
    }
  }

  Future<void> clearCompanyEntitlements([String? companyId]) async {
    if (companyId != null && companyId.trim().isNotEmpty) {
      await deleteProtectedValue(
        SecureSessionStore.entitlementsCacheKey(companyId),
      );
      return;
    }
    final indexRaw =
        await readProtectedValue(SecureSessionStore._entitlementsIndexKey);
    final ids = <String>{};
    if (indexRaw != null && indexRaw.isNotEmpty) {
      try {
        final parsed = jsonDecode(indexRaw);
        if (parsed is List) {
          for (final item in parsed) {
            final cid = item.toString().trim();
            if (cid.isNotEmpty) ids.add(cid);
          }
        }
      } catch (_) {}
    }
    await Future.wait([
      for (final cid in ids)
        deleteProtectedValue(SecureSessionStore.entitlementsCacheKey(cid)),
      deleteProtectedValue(SecureSessionStore._entitlementsIndexKey),
    ]);
  }
}
