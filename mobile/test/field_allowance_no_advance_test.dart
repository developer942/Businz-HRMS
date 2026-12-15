import 'dart:convert';

import 'package:businz_hrms_mobile/app/providers.dart';
import 'package:businz_hrms_mobile/core/models/app_user.dart';
import 'package:businz_hrms_mobile/core/network/api_client.dart';
import 'package:businz_hrms_mobile/core/storage/secure_session_store.dart';
import 'package:businz_hrms_mobile/core/theme/app_theme.dart';
import 'package:businz_hrms_mobile/features/auth/application/auth_controller.dart';
import 'package:businz_hrms_mobile/features/auth/data/auth_repository.dart';
import 'package:businz_hrms_mobile/features/field_allowance/presentation/field_allowance_screen.dart';
import 'package:businz_hrms_mobile/features/shared/data/hrms_repository.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

// Minimal valid 1x1 transparent PNG
const _samplePngDataUrl =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

class _MemoryStore implements SecureSessionStore {
  @override
  Future<String?> readAccessToken() async => 'test-token';
  @override
  Future<String?> readRefreshToken() async => 'test-refresh';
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

class _StubAuthRepo implements AuthRepository {
  _StubAuthRepo(this.user);
  final AppUser user;

  @override
  Future<AppUser?> restore() async => user;
  @override
  Future<AppUser> login(String identifier, String password) async => user;
  @override
  Future<Map<String, dynamic>> otpConfig() async => const {};
  @override
  Future<({int expiresInSeconds, int resendCooldownSeconds})> requestEmailOtp(
          String email) async =>
      (expiresInSeconds: 300, resendCooldownSeconds: 30);
  @override
  Future<AppUser> verifyEmailOtp(String email, String otp) async => user;
  @override
  Future<void> logout() async {}
  @override
  Future<void> changePassword(
      {required String currentPassword, required String newPassword}) async {}
  @override
  Future<void> requestPasswordReset(String identifier) async {}
  @override
  Future<String> verifyResetOtp(String identifier, String otp) async => 'tok';
  @override
  Future<void> resetPassword(String resetToken, String password) async {}
}

void main() {
  group('Flutter Mobile Finance & Claims — No-Advance Initial Expense Claim', () {
    testWidgets(
      'shows Initial Expense Claim when Advance Required = NO, blocks missing proof/invalid amount, submits visit + initial expense in one atomic request with idempotency, and preserves Advance Required = YES flow',
      (tester) async {
        tester.view.physicalSize = const Size(390, 844);
        tester.view.devicePixelRatio = 1.0;
        addTearDown(() {
          tester.view.resetPhysicalSize();
          tester.view.resetDevicePixelRatio();
        });

        final employee = AppUser.fromJson({
          'id': 'emp-uuid-026',
          'employeeId': 'VRM-026',
          'name': 'Annamalaiyar AR',
          'email': 'emp@businz.com',
          'role': 'Employee',
        });

        final createdPayloads = <Map<String, dynamic>>[];
        final storedClaims = <Map<String, dynamic>>[];

        final mockHttp = MockClient((req) async {
          if (req.method == 'POST' &&
              req.url.path.endsWith('/field-allowance/requests')) {
            final body = Map<String, dynamic>.from(jsonDecode(req.body) as Map);
            createdPayloads.add(body);
            final initExp = body['initialExpense'] is Map
                ? Map<String, dynamic>.from(body['initialExpense'] as Map)
                : null;
            final spent =
                initExp != null ? (initExp['amount'] as num).toDouble() : 0.0;
            final record = <String, dynamic>{
              'id': 'fa-uuid-1',
              'trip_code': 'FA-2026-TEST0001',
              'employee_id': 'VRM-026',
              'employee_name': 'Annamalaiyar AR',
              'purpose': body['purpose'],
              'destination': body['destination'],
              'start_date': body['startDate'],
              'end_date': body['endDate'],
              'advance_required': body['advanceRequired'],
              'requested_amount': body['requestedAmount'],
              'allocated_amount': 0,
              'total_spent': spent,
              'balance': -spent,
              'status': body['advanceRequired'] == true
                  ? 'PENDING_ADVANCE_APPROVAL'
                  : 'CLAIM_SUBMITTED',
              'daily_reports': initExp != null
                  ? [
                      {
                        'id': 'rep-1',
                        'request_id': 'fa-uuid-1',
                        'category': initExp['category'],
                        'amount': spent,
                        'description': initExp['description'],
                        'expense_date': initExp['expenseDate'],
                        'attachment_path': initExp['attachmentPath'],
                      }
                    ]
                  : [],
            };
            storedClaims
              ..clear()
              ..add(record);
            return http.Response(
              jsonEncode({'success': true, 'data': record}),
              201,
              headers: {'content-type': 'application/json'},
            );
          }
          if (req.method == 'GET' &&
              req.url.path.endsWith('/field-allowance/requests')) {
            return http.Response(
              jsonEncode({'success': true, 'data': storedClaims}),
              200,
              headers: {'content-type': 'application/json'},
            );
          }
          return http.Response(
            jsonEncode({'success': true, 'data': {}}),
            200,
            headers: {'content-type': 'application/json'},
          );
        });

        final store = _MemoryStore();
        final repo = HrmsRepository(
          ApiClient(
            sessionStore: store,
            httpClient: mockHttp,
            baseUrl: 'https://hrms.businz.com/api/v1',
          ),
        );

        await tester.pumpWidget(
          ProviderScope(
            overrides: [
              authRepositoryProvider
                  .overrideWithValue(_StubAuthRepo(employee)),
              hrmsRepositoryProvider.overrideWithValue(repo),
              secureStoreProvider.overrideWithValue(store),
            ],
            child: MaterialApp(
              theme: AppTheme.light(),
              home: FieldAllowanceScreen(
                proofPickerOverride: (_) async =>
                    (_samplePngDataUrl, 'travel_bill.png'),
              ),
            ),
          ),
        );
        for (var i = 0; i < 5; i++) {
          await tester.pump(const Duration(milliseconds: 40));
        }

        // Open New Claim bottom sheet
        await tester.tap(find.text('New Claim'));
        await tester.pumpAndSettle();

        // Matches Web: Advance Required defaults to NO -> shows Initial Expense Claim immediately
        expect(find.byKey(const ValueKey('fa_initial_expense_section')),
            findsOneWidget);
        expect(find.byKey(const ValueKey('fa_advance_amount_field')),
            findsNothing);

        // Toggle Advance Required = YES -> shows Requested Advance Amount, hides Initial Expense Claim
        await tester.ensureVisible(find.byKey(const ValueKey('fa_advance_yes_btn')));
        await tester.tap(find.byKey(const ValueKey('fa_advance_yes_btn')));
        await tester.pumpAndSettle();
        expect(find.byKey(const ValueKey('fa_advance_amount_field')),
            findsOneWidget);
        expect(find.byKey(const ValueKey('fa_initial_expense_section')),
            findsNothing);

        // Select Purpose = Travel Expenses and enter Destination
        await tester.ensureVisible(find.byKey(const ValueKey('fa_purpose_dropdown')));
        await tester.tap(find.byKey(const ValueKey('fa_purpose_dropdown')));
        await tester.pumpAndSettle();
        await tester.tap(find.text('Travel Expenses').last);
        await tester.pumpAndSettle();

        await tester.enterText(
          find.byKey(const ValueKey('fa_destination_field')),
          'Chennai',
        );

        // Toggle Advance Required = NO -> Initial Expense Claim section re-appears
        await tester.ensureVisible(find.byKey(const ValueKey('fa_advance_no_btn')));
        await tester.tap(find.byKey(const ValueKey('fa_advance_no_btn')));
        await tester.pumpAndSettle();

        expect(find.byKey(const ValueKey('fa_advance_amount_field')),
            findsNothing);
        expect(find.byKey(const ValueKey('fa_initial_expense_section')),
            findsOneWidget);
        expect(find.text('Initial Expense Claim'), findsOneWidget);

        // Submit without proof & with invalid amount (0) -> MUST be blocked (0 API calls)
        await tester.enterText(
          find.byKey(const ValueKey('fa_initial_amount_field')),
          '0',
        );
        await tester.enterText(
          find.byKey(const ValueKey('fa_initial_description_field')),
          'Cab fare',
        );
        await tester.tap(find.byKey(const ValueKey('fa_submit_request_button')));
        await tester.pumpAndSettle();
        expect(createdPayloads, isEmpty);
        expect(find.textContaining('proof is mandatory'), findsOneWidget);

        // Enter valid amount ₹1000, upload receipt, test Remove & re-upload
        await tester.enterText(
          find.byKey(const ValueKey('fa_initial_amount_field')),
          '1000',
        );
        await tester.ensureVisible(
          find.byKey(const ValueKey('fa_initial_upload_button')),
        );
        await tester.tap(find.byKey(const ValueKey('fa_initial_upload_button')));
        await tester.pumpAndSettle();
        expect(find.text('travel_bill.png'), findsOneWidget);
        expect(find.text('Proof attached'), findsOneWidget);

        // Verify Remove button clears proof, then re-attach
        await tester.tap(find.byKey(const ValueKey('fa_initial_remove_proof_btn')));
        await tester.pumpAndSettle();
        expect(find.text('travel_bill.png'), findsNothing);

        await tester.tap(find.byKey(const ValueKey('fa_initial_upload_button')));
        await tester.pumpAndSettle();
        expect(find.text('travel_bill.png'), findsOneWidget);

        // Submit once -> single atomic payload with visit + initialExpense + idempotencyKey
        await tester.tap(find.byKey(const ValueKey('fa_submit_request_button')));
        await tester.pumpAndSettle();

        expect(createdPayloads.length, 1);
        final sent = createdPayloads.first;
        expect(sent['purpose'], 'Travel Expenses');
        expect(sent['destination'], 'Chennai');
        expect(sent['advanceRequired'], isFalse);
        expect(sent['requestedAmount'], 0);
        expect((sent['idempotencyKey'] as String).startsWith('fa_req_'), isTrue);
        final initExp = sent['initialExpense'] as Map<String, dynamic>;
        expect(initExp['category'], 'TRAVEL');
        expect(initExp['amount'], 1000.0);
        expect(initExp['description'], 'Cab fare');
        expect(initExp['attachmentPath'], _samplePngDataUrl);

        // Claim appears immediately in employee's list with Add Expense still available
        expect(find.text('FA-2026-TEST0001'), findsOneWidget);
        expect(find.text('Add Expense'), findsOneWidget);
        expect(find.text('Complete Visit'), findsNothing);
        expect(find.text('View Proof'), findsOneWidget);
      },
    );
  });
}
