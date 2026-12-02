import 'dart:convert';
import 'dart:typed_data';

import 'package:businz_hrms_mobile/app/providers.dart';
import 'package:businz_hrms_mobile/core/models/app_user.dart';
import 'package:businz_hrms_mobile/core/network/api_client.dart';
import 'package:businz_hrms_mobile/core/storage/secure_session_store.dart';
import 'package:businz_hrms_mobile/features/auth/application/auth_controller.dart';
import 'package:businz_hrms_mobile/features/contacts/presentation/contacts_screen.dart';
import 'package:businz_hrms_mobile/features/contacts/utils/card_merge_engine.dart';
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

final Uint8List _validPngBytes = base64Decode(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
);

final CardCapturedImage _frontSample =
    CardCapturedImage.fromBytes(_validPngBytes, 'image/png');
final CardCapturedImage _backSample =
    CardCapturedImage.fromBytes(_validPngBytes, 'image/png');

Widget _wrapApp(Widget child, HrmsRepository repo) {
  return ProviderScope(
    overrides: [
      authControllerProvider.overrideWith(() => _StubAuthController(_ceoUser)),
      hrmsRepositoryProvider.overrideWithValue(repo),
    ],
    child: MaterialApp(home: child),
  );
}

void main() {
  group('CardMergeEngine pure Dart unit tests (Scenarios 1-7)', () {
    test('Merges details split across Front and Back & deduplicates phones/emails', () {
      final merged = mergeTwoSidedCardMaps(
        {
          'person_name': 'Rajesh Kumar',
          'designation': 'Managing Director',
          'company_name': 'Apex Solar Private Limited',
          'phone_numbers': ['9876543210'],
          'emails': ['Rajesh@ApexSolar.in'],
        },
        {
          'company_name': 'Apex Solar Pvt Ltd',
          'phone_numbers': ['+91 98765 43210', '044-24567890', '+91 98400 11223'],
          'emails': ['rajesh@apexsolar.in', 'sales@apexsolar.in'],
          'website': 'www.apexsolar.in',
          'address': 'Plot 42, Guindy Industrial Estate, Chennai 600032',
        },
      );

      expect(merged['customerName'], 'Rajesh Kumar');
      expect(merged['designation'], 'Managing Director');
      expect(merged['companyName'], 'Apex Solar Private Limited');
      expect(merged['phone_numbers'], [
        '+91 98765 43210',
        '+91 98400 11223',
        '044-24567890',
      ]);
      expect(merged['emails'], ['rajesh@apexsolar.in', 'sales@apexsolar.in']);
      expect(merged['address'], 'Plot 42, Guindy Industrial Estate, Chennai 600032');
      expect(merged['conflicts'], isEmpty);
      expect(merged['partialFailure'], isFalse);
    });

    test('Flags conflicting person names & preserves manual edits on later re-scan', () {
      final merged = mergeTwoSidedCardMaps(
        {'person_name': 'Rajesh Kumar', 'company_name': 'Apex Solar'},
        {'person_name': 'Suresh Nair', 'company_name': 'Zenith Power'},
      );
      expect(merged['customerName'], 'Rajesh Kumar');
      final conflicts = (merged['conflicts'] as List);
      expect(conflicts.length, 2);

      final withManual = extractConflictsWithManualEdits(
        currentValues: {
          'customerName': 'Rajesh K. (Manual)',
          'companyName': 'Apex Solar',
          'designation': '',
          'website': '',
          'address': '',
        },
        userEditedFields: {'customerName'},
        merged: merged,
      );
      final nameConflict =
          withManual.firstWhere((c) => c.field == 'customerName');
      expect(nameConflict.manualValue, 'Rajesh K. (Manual)');
      expect(nameConflict.frontValue, 'Rajesh Kumar');
      expect(nameConflict.backValue, 'Suresh Nair');
    });

    test('Reports partial failure truthfully while preserving successful Front data', () {
      final merged = mergeTwoSidedCardMaps(
        {'person_name': 'Karthik M', 'company_name': 'GreenGrid'},
        null,
        frontAttempted: true,
        backAttempted: true,
        backError: 'Card Back unreadable',
      );
      expect(merged['partialFailure'], isTrue);
      expect(merged['customerName'], 'Karthik M');
      expect(merged['sidesProcessed'], ['front']);
      expect((merged['sideResults'] as Map)['back']['status'], 'failed');
    });
  });

  group('ContactsScreen Flutter Mobile E2E Widget Tests (360x780 compact screen)', () {
    testWidgets(
      'Front+Back capture, partial failure retry, conflict resolution, single idempotent save & persistence with both images',
      (tester) async {
        tester.view.physicalSize = const Size(360, 780);
        tester.view.devicePixelRatio = 1.0;
        addTearDown(() {
          tester.view.resetPhysicalSize();
          tester.view.resetDevicePixelRatio();
        });

        final savedContacts = <Map<String, dynamic>>[];
        final ocrRequests = <Map<String, dynamic>>[];
        var ocrCall = 0;

        final mockClient = MockClient((request) async {
          final path = request.url.path;
          if (path.endsWith('/customers/ocr-scan')) {
            ocrCall += 1;
            final body = jsonDecode(request.body) as Map<String, dynamic>;
            ocrRequests.add(body);
            if (ocrCall == 1) {
              // Simulate recoverable partial failure: Front succeeds, Back fails
              return http.Response(
                jsonEncode({
                  'success': true,
                  'data': {
                    'customerName': 'Rajesh Kumar',
                    'companyName': 'Apex Solar Pvt Ltd',
                    'sidesProcessed': ['front'],
                    'partialFailure': true,
                    'conflicts': [],
                    'sideResults': {
                      'front': {
                        'side': 'front',
                        'status': 'success',
                        'extracted': {
                          'customerName': 'Rajesh Kumar',
                          'companyName': 'Apex Solar Pvt Ltd',
                        },
                      },
                      'back': {
                        'side': 'back',
                        'status': 'failed',
                        'error': 'Back photo blurred',
                      },
                    },
                  },
                }),
                200,
              );
            }
            // Retry Back succeeds with phone, email, address & conflicting person name!
            return http.Response(
              jsonEncode({
                'success': true,
                'data': {
                  'customerName': 'Suresh Nair',
                  'phone_numbers': ['+91 98765 43210', '044-24567890'],
                  'contactNumber': '+91 98765 43210',
                  'alternateContactNumber': '044-24567890',
                  'emails': ['rajesh@apexsolar.in', 'sales@apexsolar.in'],
                  'email': 'rajesh@apexsolar.in',
                  'address': 'Plot 42, Guindy, Chennai 600032',
                  'sidesProcessed': ['back'],
                  'partialFailure': false,
                  'conflicts': [],
                  'sideResults': {
                    'back': {
                      'side': 'back',
                      'status': 'success',
                      'extracted': {
                        'customerName': 'Suresh Nair',
                        'phone_numbers': ['+91 98765 43210', '044-24567890'],
                        'emails': ['rajesh@apexsolar.in', 'sales@apexsolar.in'],
                        'address': 'Plot 42, Guindy, Chennai 600032',
                      },
                    },
                  },
                },
              }),
              200,
            );
          }

          if (path.endsWith('/customers/check-duplicate')) {
            return http.Response(
              jsonEncode({'success': true, 'data': {'isDuplicate': false}}),
              200,
            );
          }

          if (path.endsWith('/customers') && request.method == 'POST') {
            final payload = jsonDecode(request.body) as Map<String, dynamic>;
            final saved = {
              ...payload,
              'id': 'cust-mob-${savedContacts.length + 1}',
              'customerId': 'CUST-2026-010${savedContacts.length + 1}',
              'collectedByName': 'Velmurugan M',
              'collectedDate': '2026-12-01',
            };
            savedContacts.insert(0, saved);
            return http.Response(
              jsonEncode({'success': true, 'data': saved}),
              201,
            );
          }

          if (path.endsWith('/customers') && request.method == 'GET') {
            return http.Response(
              jsonEncode({
                'success': true,
                'data': {
                  'customers': savedContacts,
                  'total': savedContacts.length,
                  'page': 1,
                  'pageSize': 500,
                  'totalPages': 1,
                },
              }),
              200,
            );
          }

          return http.Response(jsonEncode({'success': true, 'data': []}), 200);
        });

        final api = ApiClient(
          baseUrl: 'https://test.businz.local/api/v1',
          sessionStore: _InMemorySessionStore(),
          httpClient: mockClient,
        );
        final repo = HrmsRepository(api);

        await tester.pumpWidget(
          _wrapApp(
            ContactsScreen(
              imagePickerOverride: (source, side) async =>
                  side == 'back' ? _backSample : _frontSample,
            ),
            repo,
          ),
        );
        await tester.pumpAndSettle();

        // Open Two-Sided Scanner Sheet
        await tester.tap(find.text('Scan card'));
        await tester.pumpAndSettle();

        // Capture Front
        await tester.tap(find.byKey(const Key('mobile_front_camera_btn')));
        await tester.pumpAndSettle();
        expect(find.byKey(const Key('mobile_card_front_preview')), findsOneWidget);

        // Capture Back (Front preserved!)
        await tester.ensureVisible(
            find.byKey(const Key('mobile_back_gallery_btn')));
        await tester.tap(find.byKey(const Key('mobile_back_gallery_btn')));
        await tester.pumpAndSettle();
        expect(find.byKey(const Key('mobile_card_front_preview')), findsOneWidget);
        expect(find.byKey(const Key('mobile_card_back_preview')), findsOneWidget);

        // Extract Both Sides -> triggers partial failure (Back fails, Front preserved)
        await tester.ensureVisible(
            find.byKey(const Key('mobile_extract_contact_details_btn')));
        await tester.tap(
            find.byKey(const Key('mobile_extract_contact_details_btn')));
        await tester.pumpAndSettle();

        expect(ocrRequests.length, 1);
        expect(ocrRequests.first['imageBase64'], isNotEmpty);
        expect(ocrRequests.first['backImageBase64'], isNotEmpty);
        expect(find.byKey(const Key('mobile_partial_failure_banner')),
            findsOneWidget);
        expect(find.byKey(const Key('mobile_continue_front_only_btn')),
            findsOneWidget);

        // Retry Back Side ONLY -> succeeds, merges with Front, opens review form with conflict!
        await tester
            .ensureVisible(find.byKey(const Key('mobile_retry_back_btn')));
        await tester.tap(find.byKey(const Key('mobile_retry_back_btn')));
        await tester.pumpAndSettle();

        expect(find.text('Review scanned contact'), findsOneWidget);
        expect(find.byKey(const Key('mobile_conflicts_summary')), findsOneWidget);
        expect(find.byKey(const Key('mobile_conflict_customerName')),
            findsOneWidget);

        // Resolve conflict by tapping "Front: Rajesh Kumar"
        await tester.ensureVisible(find.text('Front: Rajesh Kumar'));
        await tester.tap(find.text('Front: Rajesh Kumar'));
        await tester.pumpAndSettle();
        expect(find.byKey(const Key('mobile_conflict_customerName')),
            findsNothing);

        // Save contact
        await tester
            .ensureVisible(find.byKey(const Key('mobile_save_contact_btn')));
        await tester.tap(find.byKey(const Key('mobile_save_contact_btn')));
        await tester.pumpAndSettle();

        // Exactly ONE contact saved with both Front + Back card URLs and additional details
        expect(savedContacts.length, 1);
        expect(savedContacts.first['customerName'], 'Rajesh Kumar');
        expect(savedContacts.first['contactNumber'], '+91 98765 43210');
        expect(savedContacts.first['alternateContactNumber'], '044-24567890');
        expect(savedContacts.first['visitingCardUrl'], startsWith('data:image/png;base64,'));
        expect(savedContacts.first['visitingCardBackUrl'], startsWith('data:image/png;base64,'));
        expect(
          (savedContacts.first['additionalContactDetails'] as Map)['extraEmails'],
          ['sales@apexsolar.in'],
        );

        // Reopen saved contact -> shows combined details AND both Card Front & Card Back!
        await tester.tap(find.text('Rajesh Kumar'));
        await tester.pumpAndSettle();
        expect(find.text('Card Front'), findsOneWidget);
        expect(find.text('Card Back'), findsOneWidget);
        expect(find.textContaining('sales@apexsolar.in'), findsOneWidget);
      },
    );

    testWidgets(
      'Front-only card capture & save works cleanly without requiring a back image',
      (tester) async {
        final savedContacts = <Map<String, dynamic>>[];
        final mockClient = MockClient((request) async {
          final path = request.url.path;
          if (path.endsWith('/customers/ocr-scan')) {
            final body = jsonDecode(request.body) as Map<String, dynamic>;
            expect(body.containsKey('backImageBase64'), isFalse);
            return http.Response(
              jsonEncode({
                'success': true,
                'data': {
                  'customerName': 'Ananya Sharma',
                  'companyName': 'Businz Tech',
                  'contactNumber': '+91 98846 30789',
                  'sidesProcessed': ['front'],
                  'partialFailure': false,
                  'conflicts': [],
                },
              }),
              200,
            );
          }
          if (path.endsWith('/customers/check-duplicate')) {
            return http.Response(
              jsonEncode({'success': true, 'data': {'isDuplicate': false}}),
              200,
            );
          }
          if (path.endsWith('/customers') && request.method == 'POST') {
            final payload = jsonDecode(request.body) as Map<String, dynamic>;
            final saved = {
              ...payload,
              'id': 'cust-single-1',
              'customerId': 'CUST-2026-0201',
              'collectedByName': 'Velmurugan M',
              'collectedDate': '2026-12-01',
            };
            savedContacts.insert(0, saved);
            return http.Response(
              jsonEncode({'success': true, 'data': saved}),
              201,
            );
          }
          return http.Response(
            jsonEncode({
              'success': true,
              'data': {
                'customers': savedContacts,
                'total': savedContacts.length,
                'page': 1,
                'pageSize': 500,
                'totalPages': 1,
              },
            }),
            200,
          );
        });

        final api = ApiClient(
          baseUrl: 'https://test.businz.local/api/v1',
          sessionStore: _InMemorySessionStore(),
          httpClient: mockClient,
        );
        final repo = HrmsRepository(api);

        await tester.pumpWidget(
          _wrapApp(
            ContactsScreen(
              imagePickerOverride: (source, side) async => _frontSample,
            ),
            repo,
          ),
        );
        await tester.pumpAndSettle();

        await tester.tap(find.text('Scan card'));
        await tester.pumpAndSettle();
        await tester.tap(find.byKey(const Key('mobile_front_camera_btn')));
        await tester.pumpAndSettle();

        // Skip Back Side directly -> tap "Extract Contact Details"
        await tester.ensureVisible(
            find.byKey(const Key('mobile_extract_contact_details_btn')));
        await tester.tap(
            find.byKey(const Key('mobile_extract_contact_details_btn')));
        await tester.pumpAndSettle();

        expect(find.text('Review scanned contact'), findsOneWidget);
        await tester
            .ensureVisible(find.byKey(const Key('mobile_save_contact_btn')));
        await tester.tap(find.byKey(const Key('mobile_save_contact_btn')));
        await tester.pumpAndSettle();

        expect(savedContacts.length, 1);
        expect(savedContacts.first['customerName'], 'Ananya Sharma');
        expect(savedContacts.first['visitingCardUrl'], isNotEmpty);
        expect(savedContacts.first.containsKey('visitingCardBackUrl'), isFalse);
      },
    );
  });
}
