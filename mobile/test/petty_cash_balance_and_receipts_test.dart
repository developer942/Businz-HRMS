import 'package:businz_hrms_mobile/app/providers.dart';
import 'package:businz_hrms_mobile/core/models/app_user.dart';
import 'package:businz_hrms_mobile/core/network/api_client.dart';
import 'package:businz_hrms_mobile/core/storage/secure_session_store.dart';
import 'package:businz_hrms_mobile/features/auth/application/auth_controller.dart';
import 'package:businz_hrms_mobile/features/petty_cash/presentation/petty_cash_screen.dart';
import 'package:businz_hrms_mobile/features/shared/data/hrms_repository.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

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

class _FixedAuthController extends AuthController {
  _FixedAuthController(this._user);
  final AppUser _user;

  @override
  Future<AppUser?> build() async => _user;
}

class _FakePettyCashRepo extends HrmsRepository {
  _FakePettyCashRepo() : super(ApiClient(sessionStore: _MemStore()));

  @override
  Future<Map<String, dynamic>> activePettyCashCustodian() async => {
        'id': 'acc-2',
        'custodian_id': 'emp-032',
        'custodian_employee_id': 'VRM-032',
        'custodian_name': 'Vaishnavi V',
        'current_balance': 844.94,
        'total_cash_received': 85000.0,
        'total_spent': 84155.06,
        'pending_receipt_amount': 104555.0,
        'pending_receipt_count': 3,
      };

  @override
  Future<List<Map<String, dynamic>>> pettyCashRequests() async => [
        {
          'id': 'req-5',
          'request_number': 'PCR-2026-0005',
          'purpose': 'Customer payment',
          'requested_amount': 30208.0,
          'approved_amount': 30208.0,
          'status': 'DISBURSED_PENDING_RECEIPT',
        },
      ];

  @override
  Future<List<Map<String, dynamic>>> pettyCashDisbursements() async => [
        // Legacy direct-credit disbursement on older account (must NOT show Confirm button)
        {
          'id': 'disb-1',
          'account_id': 'acc-1',
          'disbursed_amount': 35000.0,
          'status': 'DISBURSED',
          'is_credited': true,
          'payment_mode': 'UPI',
          'payment_reference': 'REF-1',
          'payment_date': '2026-11-06',
        },
        // Active unconfirmed disbursement on active account (MUST show Confirm button for custodian)
        {
          'id': 'disb-3',
          'account_id': 'acc-2',
          'disbursed_amount': 30208.0,
          'status': 'DISBURSED',
          'is_credited': false,
          'payment_mode': 'Bank Transfer',
          'payment_reference': 'REF-3',
          'payment_date': '2026-12-18',
        },
        {
          'id': 'disb-4',
          'account_id': 'acc-2',
          'disbursed_amount': 26668.0,
          'status': 'DISBURSED',
          'is_credited': false,
          'payment_mode': 'Bank Transfer',
          'payment_reference': 'REF-4',
          'payment_date': '2026-12-18',
        },
        {
          'id': 'disb-5',
          'account_id': 'acc-2',
          'disbursed_amount': 47679.0,
          'status': 'DISBURSED',
          'is_credited': false,
          'payment_mode': 'Bank Transfer',
          'payment_reference': 'REF-5',
          'payment_date': '2026-12-18',
        },
      ];

  @override
  Future<List<Map<String, dynamic>>> pettyCashExpenses() async => const [];

  @override
  Future<List<Map<String, dynamic>>> pettyCashLedger() async => const [];

  @override
  Future<List<Map<String, dynamic>>> pettyCashCategories() async => const [];
}

void main() {
  testWidgets(
      'PettyCashScreen shows Available Petty Cash, pending receipt callout, confirmed allocated/spent, and hides Confirm on legacy credited disbursements',
      (tester) async {
    const custodianUser = AppUser(
      id: 'emp-032',
      employeeId: 'VRM-032',
      name: 'Vaishnavi V',
      email: 'custodian@example.com',
      role: 'Finance Manager',
      department: 'Accounts',
      designation: 'Accounts Executive',
      companyId: 'company-a',
      isGrandfathered: true,
    );

    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          hrmsRepositoryProvider.overrideWithValue(_FakePettyCashRepo()),
          authControllerProvider
              .overrideWith(() => _FixedAuthController(custodianUser)),
        ],
        child: const MaterialApp(home: PettyCashScreen()),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('Available Petty Cash'), findsOneWidget);
    expect(find.textContaining('844.94'), findsWidgets);
    expect(find.textContaining('1,04,555.00 pending receipt (3)'),
        findsOneWidget);
    expect(find.text('Confirmed Allocated'), findsOneWidget);
    expect(find.text('Total Spent'), findsOneWidget);
    expect(find.textContaining('85,000.00'), findsOneWidget);
    expect(find.textContaining('84,155.06'), findsOneWidget);

    // Scroll down to Disbursements & Receipts and verify exactly 3 Confirm buttons (NOT 4 — legacy disb-1 is excluded!)
    await tester.drag(find.byType(ListView), const Offset(0, -450));
    await tester.pumpAndSettle();

    expect(find.text('Confirm'), findsNWidgets(3));
    expect(find.byIcon(Icons.check_circle_rounded), findsOneWidget);
  });
}
