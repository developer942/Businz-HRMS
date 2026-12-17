import 'dart:convert';

import 'package:businz_hrms_mobile/app/providers.dart';
import 'package:businz_hrms_mobile/core/models/app_user.dart';
import 'package:businz_hrms_mobile/core/network/api_client.dart';
import 'package:businz_hrms_mobile/core/storage/secure_session_store.dart';
import 'package:businz_hrms_mobile/features/auth/application/auth_controller.dart';
import 'package:businz_hrms_mobile/features/contacts/presentation/contacts_screen.dart';
import 'package:businz_hrms_mobile/features/shared/data/hrms_repository.dart';
import 'package:businz_hrms_mobile/features/whatsapp/presentation/whatsapp_crm_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

class _MemStore implements SecureSessionStore {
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

class _StubAuth extends AuthController {
  _StubAuth(this._user);
  final AppUser _user;
  @override
  Future<AppUser?> build() async => _user;
}

const _ceo = AppUser(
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
    'WhatsApp Campaigns renders all 5 metrics aligned on a single horizontal baseline on 360px phone',
    (tester) async {
      tester.view.physicalSize = const Size(360, 780);
      tester.view.devicePixelRatio = 1.0;
      addTearDown(() {
        tester.view.resetPhysicalSize();
        tester.view.resetDevicePixelRatio();
      });

      final mockClient = MockClient((req) async {
        final p = req.url.path;
        if (p.endsWith('/crm/broadcasts')) {
          return http.Response(
            jsonEncode({
              'success': true,
              'data': [
                {
                  'id': 'b-1',
                  'name': 'Broadcast 8/12/2026',
                  'templateName': 'expo_vrmstructures1',
                  'status': 'sent',
                  'totalRecipients': 137,
                  'sentCount': 90,
                  'deliveredCount': 88,
                  'readCount': 68,
                  'failedCount': 47,
                },
              ],
            }),
            200,
          );
        }
        return http.Response(jsonEncode({'success': true, 'data': []}), 200);
      });

      final api = ApiClient(
        baseUrl: 'https://test.businz.local/api/v1',
        sessionStore: _MemStore(),
        httpClient: mockClient,
      );
      final repo = HrmsRepository(api);

      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            authControllerProvider.overrideWith(() => _StubAuth(_ceo)),
            hrmsRepositoryProvider.overrideWithValue(repo),
          ],
          child: const MaterialApp(home: WhatsAppCrmScreen()),
        ),
      );
      await tester.pumpAndSettle();

      // Switch to Campaigns tab
      await tester.ensureVisible(find.text('Campaigns'));
      await tester.tap(find.text('Campaigns'));
      await tester.pumpAndSettle();

      expect(find.text('Broadcast 8/12/2026'), findsOneWidget);
      expect(find.text('Recipients'), findsOneWidget);
      expect(find.text('Sent'), findsOneWidget);
      expect(find.text('Delivered'), findsOneWidget);
      expect(find.text('Read'), findsOneWidget);
      expect(find.text('Failed'), findsOneWidget);

      // Every metric number and label must share the exact same horizontal row baseline
      final recipientsY = tester.getTopLeft(find.text('137')).dy;
      final sentY = tester.getTopLeft(find.text('90')).dy;
      final deliveredY = tester.getTopLeft(find.text('88')).dy;
      final readY = tester.getTopLeft(find.text('68')).dy;
      final failedY = tester.getTopLeft(find.text('47')).dy;

      expect((sentY - recipientsY).abs(), lessThanOrEqualTo(1.5));
      expect((deliveredY - recipientsY).abs(), lessThanOrEqualTo(1.5));
      expect((readY - recipientsY).abs(), lessThanOrEqualTo(1.5));
      expect((failedY - recipientsY).abs(), lessThanOrEqualTo(1.5));

      // Labels must stay single-line (height < 22px, never wrapped onto 2 lines)
      expect(tester.getSize(find.text('Recipients')).height, lessThan(22));
      expect(tester.getSize(find.text('Delivered')).height, lessThan(22));
    },
  );

  testWidgets(
    'Contact Scanner uses icon-only Download on same row and simplified Front/Back capture sheet',
    (tester) async {
      tester.view.physicalSize = const Size(360, 780);
      tester.view.devicePixelRatio = 1.0;
      addTearDown(() {
        tester.view.resetPhysicalSize();
        tester.view.resetDevicePixelRatio();
      });

      final mockClient = MockClient((req) async {
        if (req.url.path.endsWith('/customers')) {
          return http.Response(
            jsonEncode({
              'success': true,
              'data': {
                'customers': [
                  {
                    'id': 'c-1',
                    'customerId': 'CUST-2026-0231',
                    'customerName': 'N. S. VENKATESH',
                    'companyName': 'VENS A TO Z SOLAR',
                    'designation': 'CEO',
                    'contactNumber': '+919941251624',
                    'collectedDate': '2026-12-16',
                    'consentStatus': 'Opted In',
                  },
                ],
                'total': 1,
                'page': 1,
                'pageSize': 500,
              },
            }),
            200,
          );
        }
        return http.Response(jsonEncode({'success': true, 'data': []}), 200);
      });

      final api = ApiClient(
        baseUrl: 'https://test.businz.local/api/v1',
        sessionStore: _MemStore(),
        httpClient: mockClient,
      );
      final repo = HrmsRepository(api);

      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            authControllerProvider.overrideWith(() => _StubAuth(_ceo)),
            hrmsRepositoryProvider.overrideWithValue(repo),
          ],
          child: const MaterialApp(home: ContactsScreen()),
        ),
      );
      await tester.pumpAndSettle();

      // Download button is icon-only and sits on the SAME row as Contacts count and Date
      final dateBtn = find.byKey(const Key('contacts_date_filter_button'));
      final dlBtn = find.byKey(const Key('contacts_download_button'));
      expect(dateBtn, findsOneWidget);
      expect(dlBtn, findsOneWidget);
      expect(
        find.descendant(of: dlBtn, matching: find.byIcon(Icons.download_rounded)),
        findsOneWidget,
      );
      expect(
        find.descendant(of: dlBtn, matching: find.text('Download')),
        findsNothing,
      );
      expect(
        (tester.getTopLeft(dlBtn).dy - tester.getTopLeft(dateBtn).dy).abs(),
        lessThanOrEqualTo(4.0),
      );

      // Open Scan Card sheet -> verify clean, concise wording
      await tester.tap(find.text('Scan card'));
      await tester.pumpAndSettle();

      expect(find.text('Scan Card'), findsOneWidget);
      expect(find.text('Front'), findsOneWidget);
      expect(find.text('Required'), findsOneWidget);
      expect(find.text('Back'), findsOneWidget);
      expect(find.text('Optional'), findsOneWidget);
      expect(find.text('Camera'), findsNWidgets(2));
      expect(find.text('Gallery'), findsNWidgets(2));
      expect(find.text('Extract Details'), findsOneWidget);

      // Verbose old strings are completely removed
      expect(find.textContaining('Capture the front of the card'), findsNothing);
      expect(find.text('Skip if single-sided'), findsNothing);
      expect(find.textContaining('Add Back Side if phone'), findsNothing);
      expect(find.text('Add Back (Camera)'), findsNothing);
      expect(find.text('Add Back (Gallery)'), findsNothing);
    },
  );
}
