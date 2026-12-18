import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:http/http.dart' as http;

import '../config/app_config.dart';
import '../storage/secure_session_store.dart';
import 'api_exception.dart';

enum _RefreshOutcome {
  refreshed,
  revoked,
  transientFailure,
}

class ApiClient {
  ApiClient({
    required SecureSessionStore sessionStore,
    http.Client? httpClient,
    String baseUrl = AppConfig.apiBaseUrl,
  })  : _sessionStore = sessionStore,
        _http = httpClient ?? http.Client(),
        baseUrl = baseUrl.replaceFirst(RegExp(r'/$'), '');

  final SecureSessionStore _sessionStore;
  final http.Client _http;
  final String baseUrl;
  Future<_RefreshOutcome>? _refreshInFlight;

  Future<String?> readAccessToken() => _sessionStore.readAccessToken();

  Future<Map<String, dynamic>> get(
    String path, {
    Map<String, dynamic>? query,
  }) =>
      _request('GET', path, query: query);

  Future<Map<String, dynamic>> post(
    String path, {
    Object? body,
    Map<String, dynamic>? query,
    Duration? timeout,
  }) =>
      _request('POST', path, body: body, query: query, timeout: timeout);

  Future<Map<String, dynamic>> put(String path, {Object? body}) =>
      _request('PUT', path, body: body);

  Future<Map<String, dynamic>> patch(
    String path, {
    Object? body,
    Map<String, dynamic>? query,
    Duration? timeout,
  }) =>
      _request('PATCH', path, body: body, query: query, timeout: timeout);

  Future<Map<String, dynamic>> delete(
    String path, {
    Object? body,
    Map<String, dynamic>? query,
    Duration? timeout,
  }) =>
      _request('DELETE', path, body: body, query: query, timeout: timeout);

  /// Safely decodes a JWT payload and checks whether `exp` is already expired
  /// or within [leeway] of expiring, so we proactively rotate before a burst of
  /// parallel requests hits 401 after overnight/weekend idle periods.
  static bool _isJwtNearExpiry(
    String token, {
    Duration leeway = const Duration(minutes: 5),
  }) {
    final parts = token.split('.');
    if (parts.length != 3) return false;
    try {
      var payload = parts[1].replaceAll('-', '+').replaceAll('_', '/');
      while (payload.length % 4 != 0) {
        payload += '=';
      }
      final decoded = jsonDecode(utf8.decode(base64Decode(payload)));
      if (decoded is! Map) return false;
      final exp = decoded['exp'];
      if (exp is! num) return false;
      final expiresAt = DateTime.fromMillisecondsSinceEpoch(
        exp.toInt() * 1000,
        isUtc: true,
      );
      return DateTime.now().toUtc().add(leeway).isAfter(expiresAt);
    } catch (_) {
      return false;
    }
  }

  Future<Map<String, dynamic>> _request(
    String method,
    String path, {
    Object? body,
    Map<String, dynamic>? query,
    bool retryAfterRefresh = true,
    bool authenticated = true,
    Duration? timeout,
  }) async {
    final normalizedPath = path.startsWith('/') ? path : '/$path';
    var uri = Uri.parse('$baseUrl$normalizedPath');
    if (query != null) {
      uri = uri.replace(
        queryParameters: query.map(
          (key, value) => MapEntry(key, value?.toString() ?? ''),
        ),
      );
    }

    var token = authenticated ? await _sessionStore.readAccessToken() : null;
    if (authenticated &&
        retryAfterRefresh &&
        token != null &&
        token.isNotEmpty &&
        _isJwtNearExpiry(token)) {
      final hasRefresh = (await _sessionStore.readRefreshToken())?.isNotEmpty == true;
      if (hasRefresh) {
        final proactive = await _singleFlightRefresh();
        if (proactive == _RefreshOutcome.refreshed) {
          token = await _sessionStore.readAccessToken();
        } else if (proactive == _RefreshOutcome.transientFailure) {
          // Offline or temporary server restart: keep session intact without logging out.
          throw const ApiException(
            'Unable to reach the HRMS server. Check your connection and try again.',
            statusCode: 503,
            code: 'REFRESH_TRANSIENT_FAILURE',
          );
        }
      }
    }

    final headers = <String, String>{
      'Accept': 'application/json',
      'X-Client-Platform': 'mobile',
      if (body != null) 'Content-Type': 'application/json',
      if (token != null && token.isNotEmpty) 'Authorization': 'Bearer $token',
    };

    try {
      final request = http.Request(method, uri)..headers.addAll(headers);
      if (body != null) request.body = jsonEncode(body);
      final streamed = await _http
          .send(request)
          .timeout(timeout ?? AppConfig.requestTimeout);
      final response = await http.Response.fromStream(streamed);

      if (response.statusCode == 401 && retryAfterRefresh && authenticated) {
        final outcome = await _singleFlightRefresh();
        if (outcome == _RefreshOutcome.refreshed) {
          return await _request(
            method,
            path,
            body: body,
            query: query,
            retryAfterRefresh: false,
            timeout: timeout,
          );
        }
        if (outcome == _RefreshOutcome.transientFailure) {
          // NEVER bubble up the expired-access-token 401 when refresh failed due
          // to a temporary network/5xx error; doing so would wipe the refresh token.
          throw const ApiException(
            'Unable to verify your session right now. Please try again.',
            statusCode: 503,
            code: 'REFRESH_TRANSIENT_FAILURE',
          );
        }
      }

      final decoded = _decode(response.body);
      if (response.statusCode < 200 || response.statusCode >= 300) {
        final error = decoded['error'];
        throw ApiException(
          error is Map && error['message'] != null
              ? error['message'].toString()
              : error is String && error.trim().isNotEmpty
                  ? error.trim()
                  : decoded['message']?.toString() ??
                      'The server rejected this request.',
          statusCode: response.statusCode,
          code: error is Map
              ? error['code']?.toString()
              : decoded['errorCode']?.toString(),
        );
      }
      return decoded;
    } on ApiException {
      rethrow;
    } on TimeoutException {
      throw const ApiException(
          'The server took too long to respond. Please try again.');
    } on SocketException {
      throw const ApiException(
          'No network connection. Check your internet and try again.');
    } on http.ClientException {
      throw const ApiException('Unable to reach the HRMS server.');
    } on FormatException {
      throw const ApiException('The server returned an unreadable response.');
    }
  }

  Future<Map<String, dynamic>> publicPost(String path, Object body) => _request(
        'POST',
        path,
        body: body,
        authenticated: false,
        retryAfterRefresh: false,
      );

  Future<Map<String, dynamic>> publicGet(
    String path, {
    Map<String, dynamic>? query,
  }) =>
      _request(
        'GET',
        path,
        query: query,
        authenticated: false,
        retryAfterRefresh: false,
      );

  Future<_RefreshOutcome> _singleFlightRefresh() {
    final current = _refreshInFlight;
    if (current != null) return current;
    final operation = _refresh();
    _refreshInFlight = operation;
    return operation.whenComplete(() => _refreshInFlight = null);
  }

  Future<_RefreshOutcome> _refresh() async {
    final refreshToken = await _sessionStore.readRefreshToken();
    if (refreshToken == null || refreshToken.isEmpty) {
      return _RefreshOutcome.revoked;
    }

    for (var attempt = 0; attempt < 2; attempt++) {
      try {
        final response = await _request(
          'POST',
          '/auth/refresh',
          body: {'refreshToken': refreshToken},
          authenticated: false,
          retryAfterRefresh: false,
        );
        final data = _dataMap(response);
        final access = data['accessToken']?.toString();
        final existingUser = await _sessionStore.readUser();
        final freshUserRaw = data['user'];
        final mergedUser = freshUserRaw is Map
            ? <String, dynamic>{
                ...?existingUser,
                ...Map<String, dynamic>.from(freshUserRaw),
              }
            : existingUser;
        if (access == null || access.isEmpty || mergedUser == null) {
          return _RefreshOutcome.transientFailure;
        }
        final nextRefresh = data['refreshToken']?.toString();
        await _sessionStore.save(
          accessToken: access,
          refreshToken:
              (nextRefresh != null && nextRefresh.isNotEmpty)
                  ? nextRefresh
                  : refreshToken,
          user: mergedUser,
        );
        final companyId =
            (mergedUser['companyId'] ?? mergedUser['company_id'] ?? '')
                .toString()
                .trim();
        final rawMods = mergedUser['enabledModules'];
        if (companyId.isNotEmpty && rawMods is List) {
          await _sessionStore.saveCompanyEntitlements(
            companyId: companyId,
            enabledModules: rawMods
                .map((e) => e.toString().trim())
                .where((e) => e.isNotEmpty)
                .toList(growable: false),
            isGrandfathered: mergedUser['isGrandfathered'] == true,
            subscriptionStatus: mergedUser['subscriptionStatus']?.toString(),
          );
        }
        return _RefreshOutcome.refreshed;
      } on ApiException catch (error) {
        if (error.isUnauthorized ||
            error.code == 'ACCOUNT_DEACTIVATED' ||
            error.code == 'COMPANY_SUSPENDED' ||
            error.code == 'COMPANY_ARCHIVED' ||
            error.code == 'REFRESH_TOKEN_EXPIRED' ||
            error.code == 'REFRESH_TOKEN_INVALID' ||
            error.code == 'REFRESH_TOKEN_MISSING' ||
            error.code == 'HRMS_TOKEN_REVOKED') {
          return _RefreshOutcome.revoked;
        }
        if (attempt == 0) {
          await Future<void>.delayed(const Duration(milliseconds: 500));
          continue;
        }
        return _RefreshOutcome.transientFailure;
      } catch (_) {
        if (attempt == 0) {
          await Future<void>.delayed(const Duration(milliseconds: 500));
          continue;
        }
        return _RefreshOutcome.transientFailure;
      }
    }
    return _RefreshOutcome.transientFailure;
  }

  static Map<String, dynamic> _decode(String body) {
    if (body.trim().isEmpty) return <String, dynamic>{};
    final value = jsonDecode(body);
    return value is Map
        ? Map<String, dynamic>.from(value)
        : <String, dynamic>{'data': value};
  }

  static Map<String, dynamic> _dataMap(Map<String, dynamic> response) {
    final data = response['data'];
    return data is Map ? Map<String, dynamic>.from(data) : response;
  }

  void close() => _http.close();
}
