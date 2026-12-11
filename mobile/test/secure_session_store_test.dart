import 'package:businz_hrms_mobile/core/storage/secure_session_store.dart';
import 'package:flutter/services.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';

class _ThrowingSecureStorage extends FlutterSecureStorage {
  const _ThrowingSecureStorage(this.errorToThrow);

  final Object errorToThrow;

  @override
  Future<String?> read({
    required String key,
    IOSOptions? iOptions,
    AndroidOptions? aOptions,
    LinuxOptions? lOptions,
    WebOptions? webOptions,
    MacOsOptions? mOptions,
    WindowsOptions? wOptions,
  }) async {
    throw errorToThrow;
  }

  @override
  Future<void> write({
    required String key,
    required String? value,
    IOSOptions? iOptions,
    AndroidOptions? aOptions,
    LinuxOptions? lOptions,
    WebOptions? webOptions,
    MacOsOptions? mOptions,
    WindowsOptions? wOptions,
  }) async {
    throw errorToThrow;
  }

  @override
  Future<void> delete({
    required String key,
    IOSOptions? iOptions,
    AndroidOptions? aOptions,
    LinuxOptions? lOptions,
    WebOptions? webOptions,
    MacOsOptions? mOptions,
    WindowsOptions? wOptions,
  }) async {
    throw errorToThrow;
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  const fallbackChannel = MethodChannel('com.businz.hrms/session_storage_test');
  final Map<String, String> nativePrefs = <String, String>{};

  setUp(() {
    nativePrefs.clear();
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(fallbackChannel, (MethodCall call) async {
      final args = Map<String, dynamic>.from(
        (call.arguments as Map?) ?? const <String, dynamic>{},
      );
      final key = args['key']?.toString() ?? '';
      switch (call.method) {
        case 'read':
          return nativePrefs[key];
        case 'write':
          nativePrefs[key] = args['value']?.toString() ?? '';
          return null;
        case 'delete':
          nativePrefs.remove(key);
          return null;
        case 'deleteAll':
          nativePrefs.clear();
          return null;
        default:
          return null;
      }
    });
  });

  tearDown(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(fallbackChannel, null);
  });

  test('recovers seamlessly from MissingPluginException via native fallback',
      () async {
    final store = SecureSessionStore(
      _ThrowingSecureStorage(
        MissingPluginException(
          'No implementation found for method write on channel plugins.it_nomads.com/flutter_secure_storage',
        ),
      ),
      fallbackChannel: fallbackChannel,
    );

    await store.clear();
    await store.save(
      accessToken: 'jwt-access-123',
      refreshToken: 'jwt-refresh-456',
      user: const {
        'id': 'u-1',
        'employeeId': 'VRM-027',
        'name': 'Test User',
        'email': 'test@businz.com',
        'role': 'Employee',
      },
    );

    expect(nativePrefs['businz_access_token'], 'jwt-access-123');
    expect(nativePrefs['businz_refresh_token'], 'jwt-refresh-456');
    expect(await store.readAccessToken(), 'jwt-access-123');
    expect(await store.readRefreshToken(), 'jwt-refresh-456');
    final user = await store.readUser();
    expect(user?['employeeId'], 'VRM-027');

    await store.clear();
    expect(nativePrefs, isEmpty);
    expect(await store.readAccessToken(), isNull);
  });

  test('recovers seamlessly from Android Keystore PlatformException', () async {
    final store = SecureSessionStore(
      _ThrowingSecureStorage(
        PlatformException(
          code: 'Exception encountered',
          message: 'BadPaddingException: Keystore corrupted',
        ),
      ),
      fallbackChannel: fallbackChannel,
    );

    await store.clear();
    await store.save(
      accessToken: 'jwt-keystore-fallback',
      user: const {'id': 'u-2', 'role': 'CEO'},
    );

    expect(await store.readAccessToken(), 'jwt-keystore-fallback');
    expect((await store.readUser())?['role'], 'CEO');
    await store.clear();
  });
}
