import 'dart:convert';

import 'package:businz_hrms_mobile/app/providers.dart';
import 'package:businz_hrms_mobile/core/models/app_user.dart';
import 'package:businz_hrms_mobile/core/network/api_client.dart';
import 'package:businz_hrms_mobile/core/storage/secure_session_store.dart';
import 'package:businz_hrms_mobile/features/auth/application/auth_controller.dart';
import 'package:businz_hrms_mobile/features/contacts/presentation/contacts_screen.dart';
import 'package:businz_hrms_mobile/features/shared/data/hrms_repository.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

class _InMemorySessionStore implements SecureSessionStore {
  @override
  Future<String?> readAccessToken() async => 'test-jwt';

  @override
  Future<String?> readRefreshToken() async => null;

  @override
  Future<String?> readProtectedValue(String key) async => null;

  @override
  Future<void> writeProtectedValue(String key, String value) async {}

  @override
  Future<void> deleteProtectedValue(String key) async {}

  @override
  Future<Map<String, dynamic>?> readUser() async => null;

  @override
  Future<void> save({
    required String accessToken,
    String? refreshToken,
    required Map<String, dynamic> user,
  }) async {}

  @override
  Future<void> clear() async {}
}

class _StubAuthController extends AuthController {
  _StubAuthController(this._user);
  final AppUser _user;

  @override
  Future<AppUser?> build() async => _user;
}

const _ceoUser = AppUser(
  id: 'u-ceo',
  employeeId: 'VRM-001',
  name: 'Velmurugan M',
  email: 'ceo@businz.com',
  role: 'CEO',
  department: 'Management',
  designation: 'CEO',
);

void main() {
  testWidgets(
    'Contact Card Scanner deletes contact after confirmation from card icon and detail sheet',
    (tester) async {
      final contacts = <Map<String, dynamic>>[
        {
          'id': 'c-101',
          'customerId': 'CUST-2026-0017',
          'customerName': 'Suresh',
          'companyName': 'SUNLIGHT BATTERY SERVICE',
          'designation': 'Proprietor',
          'contactNumber': '+917299966499',
          'email': '',
          'collectedByName': 'Dhanasekar J',
          'collectedDate': '2026-12-02',
          'consentStatus': 'Unknown',
        },
        {
          'id': 'c-102',
          'customerId': 'CUST-2026-0016',
          'customerName': 'Abdul kareem',
          'companyName': 'GLOBAL VISION SOLAR',
          'designation': 'Sales Manager',
          'contactNumber': '+918189999997',
          'email': 'info@globalvisionsolar.com',
          'collectedByName': 'Dhanasekar J',
          'collectedDate': '2026-12-02',
          'consentStatus': 'Unknown',
        },
      ];

      final deletedPaths = <String>[];

      final client = MockClient((request) async {
        if (request.method == 'GET' && request.url.path.endsWith('/customers')) {
          return http.Response(
            jsonEncode({
              'success': true,
              'data': {
                'customers': contacts,
                'total': contacts.length,
                'page': 1,
                'pageSize': 100,
                'totalPages': 1,
              },
            }),
            200,
            headers: {'content-type': 'application/json'},
          );
        }

        if (request.method == 'DELETE' &&
            request.url.path.contains('/customers/')) {
          final targetId = Uri.decodeComponent(request.url.pathSegments.last);
          deletedPaths.add(targetId);
          contacts.removeWhere(
            (c) => c['id'] == targetId || c['customerId'] == targetId,
          );
          return http.Response(
            jsonEncode({
              'success': true,
              'data': {'deleted': true, 'id': targetId},
              'message': 'Contact deleted successfully',
            }),
            200,
            headers: {'content-type': 'application/json'},
          );
        }

        return http.Response(
          jsonEncode({'success': true, 'data': []}),
          200,
          headers: {'content-type': 'application/json'},
        );
      });

      final api = ApiClient(
        sessionStore: _InMemorySessionStore(),
        httpClient: client,
        baseUrl: 'https://hrms.businz.com/api/v1',
      );

      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            authControllerProvider.overrideWith(
              () => _StubAuthController(_ceoUser),
            ),
            hrmsRepositoryProvider.overrideWithValue(HrmsRepository(api)),
          ],
          child: const MaterialApp(
            home: Scaffold(body: ContactsScreen()),
          ),
        ),
      );

      await tester.pumpAndSettle();

      // Both contacts visible initially
      expect(find.text('Suresh'), findsOneWidget);
      expect(find.text('Abdul kareem'), findsOneWidget);

      // 1) Delete Suresh via card delete icon -> Cancel first
      await tester.tap(find.byKey(const Key('contact_card_delete_CUST-2026-0017')));
      await tester.pumpAndSettle();
      expect(find.text('Delete Contact?'), findsOneWidget);

      await tester.tap(find.byKey(const Key('contact_delete_cancel')));
      await tester.pumpAndSettle();
      expect(deletedPaths, isEmpty);
      expect(find.text('Suresh'), findsOneWidget);

      // 2) Delete Suresh via card delete icon -> Confirm
      await tester.tap(find.byKey(const Key('contact_card_delete_CUST-2026-0017')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('contact_delete_confirm')));
      await tester.pumpAndSettle();

      expect(deletedPaths, ['c-101']);
      expect(find.text('Suresh'), findsNothing);
      expect(find.text('Abdul kareem'), findsOneWidget);

      // 3) Open Abdul kareem detail sheet -> tap Delete Contact -> Confirm
      await tester.tap(find.text('Abdul kareem'));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('contact_detail_delete')), findsOneWidget);

      await tester.tap(find.byKey(const Key('contact_detail_delete')));
      await tester.pumpAndSettle();
      expect(find.text('Delete Contact?'), findsOneWidget);

      await tester.tap(find.byKey(const Key('contact_delete_confirm')));
      await tester.pumpAndSettle();

      expect(deletedPaths, ['c-101', 'c-102']);
      expect(find.text('Abdul kareem'), findsNothing);
      expect(find.text('No contacts found'), findsOneWidget);
    },
  );
}
