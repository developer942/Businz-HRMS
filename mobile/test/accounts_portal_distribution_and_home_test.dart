import 'package:businz_hrms_mobile/app/providers.dart';
import 'package:businz_hrms_mobile/core/models/app_user.dart';
import 'package:businz_hrms_mobile/core/storage/secure_session_store.dart';
import 'package:businz_hrms_mobile/core/theme/app_theme.dart';
import 'package:businz_hrms_mobile/features/auth/application/auth_controller.dart';
import 'package:businz_hrms_mobile/features/auth/data/auth_repository.dart';
import 'package:businz_hrms_mobile/features/dashboard/presentation/dashboard_screen.dart';
import 'package:businz_hrms_mobile/features/field_allowance/presentation/field_allowance_screen.dart';
import 'package:businz_hrms_mobile/features/modules/presentation/auxiliary_screens.dart';
import 'package:businz_hrms_mobile/features/payments/presentation/payment_disbursement_screen.dart';
import 'package:businz_hrms_mobile/features/payroll/presentation/payroll_screen.dart';
import 'package:businz_hrms_mobile/features/shared/data/hrms_repository.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

const _ajithAccounts = AppUser(
  id: 'emp-uuid-ajith',
  employeeId: 'VRM-032',
  name: 'Ajith',
  email: 'ajith@vrm.com',
  role: 'Accounts',
  department: 'Accounts',
  designation: 'Accounts Executive',
  companyId: 'company-a',
);

class _MemStore implements SecureSessionStore {
  final Map<String, String> _bag = {};
  @override
  Future<String?> readAccessToken() async => 'tok';
  @override
  Future<String?> readRefreshToken() async => 'ref';
  @override
  Future<String?> readProtectedValue(String key) async => _bag[key];
  @override
  Future<void> writeProtectedValue(String key, String value) async =>
      _bag[key] = value;
  @override
  Future<void> deleteProtectedValue(String key) async => _bag.remove(key);
  @override
  Future<Map<String, dynamic>?> readUser() async => _ajithAccounts.toJson();
  @override
  Future<void> save({
    required String accessToken,
    String? refreshToken,
    required Map<String, dynamic> user,
  }) async {}
  @override
  Future<void> clear() async => _bag.clear();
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

class _AccountsTestRepo implements HrmsRepository {
  String? lastPayrollRequestedEmployeeId;

  @override
  dynamic noSuchMethod(Invocation invocation) =>
      Future.value(<Map<String, dynamic>>[]);

  @override
  void invalidateCache() {}

  @override
  Future<Map<String, dynamic>> activePettyCashCustodian() async => const {};

  @override
  Future<Map<String, dynamic>> permissions() async => {
        'role': 'Finance Manager',
        'dataAccess': 'own',
      };

  @override
  Future<Map<String, dynamic>> shiftStatus(String employeeId) async => {
        'assignedShift': {
          'name': 'General Shift',
          'startTime': '10:00',
          'endTime': '19:00',
        },
        'isCheckedIn': false,
      };

  @override
  Future<Map<String, dynamic>> leaveBalances(String employeeId) async => {
        'earned': {'available': 2},
        'sick': {'available': 1},
      };

  @override
  Future<List<Map<String, dynamic>>> attendance({
    String? employeeId,
    String? date,
    String? fromDate,
    String? toDate,
  }) async {
    final now = DateTime.now();
    final y = now.year.toString().padLeft(4, '0');
    final m = now.month.toString().padLeft(2, '0');
    return [
      {'date': '$y-$m-01', 'status': 'Present'},
      {'date': '$y-$m-02', 'status': 'Present'},
      {'date': '$y-$m-03', 'status': 'Present'},
    ];
  }

  @override
  Future<List<Map<String, dynamic>>> fieldAllowanceRequests() async => [
        // Own claim (Ajith)
        {
          'id': 'fa-ajith',
          'trip_code': 'FA-AJITH-01',
          'employee_id': 'VRM-032',
          'employee_name': 'Ajith',
          'purpose': 'Bank Audit Visit',
          'destination': 'Guindy',
          'advance_required': false,
          'requested_amount': 0,
          'approved_amount': 0,
          'allocated_amount': 0,
          'total_spent': 450,
          'balance': -450,
          'status': 'CLAIM_SUBMITTED',
          'daily_reports': const [],
        },
        // Another employee's APPROVED claim -> must ONLY show in Distribution
        {
          'id': 'fa-other-approved',
          'trip_code': 'FA-MANOJ-APPROVED',
          'employee_id': 'VRM-002',
          'employee_name': 'Manoj Raj Selvaraj',
          'purpose': 'Client Site Visit',
          'destination': 'Trichy',
          'advance_required': true,
          'requested_amount': 3500,
          'approved_amount': 3500,
          'allocated_amount': 0,
          'total_spent': 0,
          'balance': 0,
          'status': 'APPROVED',
          'daily_reports': const [],
        },
        // Another employee's UNAPPROVED pending claim -> must NOT appear in Distribution OR Ajith's Claims
        {
          'id': 'fa-other-pending',
          'trip_code': 'FA-MOHITH-PENDING',
          'employee_id': 'VRM-019',
          'employee_name': 'Mohith JV',
          'purpose': 'Unapproved Site Visit',
          'destination': 'Salem',
          'advance_required': true,
          'requested_amount': 2000,
          'approved_amount': 0,
          'allocated_amount': 0,
          'total_spent': 0,
          'balance': 0,
          'status': 'PENDING_APPROVAL',
          'daily_reports': const [],
        },
      ];

  @override
  Future<List<Map<String, dynamic>>> fieldAllowanceDistributions() async =>
      const [];

  @override
  Future<List<Map<String, dynamic>>> expenses() async => const [];

  @override
  Future<List<Map<String, dynamic>>> pettyCashRequests() async => const [];

  @override
  Future<List<Map<String, dynamic>>> pettyCashDisbursements() async => const [];

  @override
  Future<List<Map<String, dynamic>>> loanRecords() async => [
        {
          'id': 'ADV-AJITH',
          'employeeId': 'VRM-032',
          'employeeName': 'Ajith',
          'requestType': 'Advance Salary',
          'purpose': 'Personal Emergency',
          'requestedAmount': 5000,
          'approvedAmount': 0,
          'status': 'Pending',
          'requestedDate': '2026-12-10',
        },
        {
          'id': 'ADV-OTHER-APPROVED',
          'employeeId': 'VRM-002',
          'employeeName': 'Manoj Raj Selvaraj',
          'requestType': 'Advance Salary',
          'purpose': 'Medical',
          'requestedAmount': 4000,
          'approvedAmount': 4000,
          'status': 'Approved',
          'requestedDate': '2026-12-11',
        },
        {
          'id': 'ADV-OTHER-PENDING',
          'employeeId': 'VRM-019',
          'employeeName': 'Mohith JV',
          'requestType': 'Advance Salary',
          'purpose': 'Travel',
          'requestedAmount': 2500,
          'approvedAmount': 0,
          'status': 'Pending',
          'requestedDate': '2026-12-11',
        },
      ];

  @override
  Future<Map<String, dynamic>> advanceSalaryBundle({
    String? department,
    String? requestType,
    String? search,
    String? status,
  }) async => {
        'records': await loanRecords(),
        'summary': {
          'totalRecords': 3,
          'pendingReviewsCount': 2,
          'approvedPendingDisbursementCount': 1,
        },
      };

  @override
  Future<List<Map<String, dynamic>>> payrollRecords({
    int? month,
    int? year,
    String? employeeId,
    bool forceRefresh = false,
  }) async {
    lastPayrollRequestedEmployeeId = employeeId;
    final now = DateTime.now();
    if (month != null && month != now.month) {
      return const [];
    }
    final all = [
      {
        'id': 'pay-ajith',
        'employeeId': 'VRM-032',
        'employeeName': 'Ajith',
        'department': 'Accounts',
        'designation': 'Accounts Executive',
        'payrollMonth': month ?? 12,
        'payrollYear': year ?? 2026,
        'grossSalary': 30000,
        'netSalary': 28500,
        'status': 'Processed',
      },
      {
        'id': 'pay-manoj-approved',
        'employeeId': 'VRM-002',
        'employeeName': 'Manoj Raj Selvaraj',
        'department': 'SALES',
        'designation': 'BDE-Manager',
        'payrollMonth': month ?? 12,
        'payrollYear': year ?? 2026,
        'grossSalary': 17742,
        'netSalary': 16358,
        'status': 'Sent to Accounts',
      },
      {
        'id': 'pay-mohith-draft',
        'employeeId': 'VRM-019',
        'employeeName': 'Mohith JV',
        'department': 'OPS',
        'designation': 'Engineer',
        'payrollMonth': month ?? 12,
        'payrollYear': year ?? 2026,
        'grossSalary': 25000,
        'netSalary': 23000,
        'status': 'Draft',
      },
    ];
    if (employeeId != null && employeeId.isNotEmpty) {
      return all
          .where((r) => r['employeeId'].toString() == employeeId)
          .toList();
    }
    return all;
  }

  @override
  Future<List<Map<String, dynamic>>> payrollAdjustments({
    int? month,
    String? status,
    int? year,
  }) async => const [];

  @override
  Future<List<Map<String, dynamic>>> leaves({
    String? employeeId,
    String? status,
  }) async =>
      const [];

  @override
  Future<List<Map<String, dynamic>>> tasks() async => const [];
}

void main() {
  group('Accounts Portal — Home 4 KPI Cards & Strict Distribution Isolation', () {
    testWidgets(
      'Accounts Home displays Attendance, Overtime Hrs, Leave Balance & Pending Distribution (and hides old company payroll/payout volume cards)',
      (tester) async {
        tester.view.physicalSize = const Size(390, 844);
        tester.view.devicePixelRatio = 1.0;
        addTearDown(() {
          tester.view.resetPhysicalSize();
          tester.view.resetDevicePixelRatio();
        });

        final repo = _AccountsTestRepo();
        final store = _MemStore();

        await tester.pumpWidget(
          ProviderScope(
            overrides: [
              authRepositoryProvider
                  .overrideWithValue(_StubAuthRepo(_ajithAccounts)),
              hrmsRepositoryProvider.overrideWithValue(repo),
              secureStoreProvider.overrideWithValue(store),
            ],
            child: MaterialApp(
              theme: AppTheme.light(),
              home: Scaffold(
                body: DashboardScreen(onNavigateTab: (_) {}),
              ),
            ),
          ),
        );
        for (var i = 0; i < 6; i++) {
          await tester.pump(const Duration(milliseconds: 50));
        }

        expect(find.text('Attendance'), findsOneWidget);
        expect(find.text('Overtime Hrs'), findsOneWidget);
        expect(find.text('Leave Balance'), findsOneWidget);
        expect(find.text('Pending Distribution'), findsOneWidget);
        expect(find.text('Pending Payouts'), findsNothing);
        expect(find.text('Pending Volume'), findsNothing);
        expect(find.text('Payroll Records'), findsNothing);
        // 3 CEO/HR-approved items waiting: 1 claim + 1 advance + 1 sent-to-accounts payroll
        expect(find.text('3 approved disbursements waiting'), findsOneWidget);
      },
    );

    testWidgets(
      'Finance & Claims, Advance Salary, and Payroll stay strictly self-service for Accounts while Payment Distribution holds all CEO/HR-approved payouts only',
      (tester) async {
        tester.view.physicalSize = const Size(390, 844);
        tester.view.devicePixelRatio = 1.0;
        addTearDown(() {
          tester.view.resetPhysicalSize();
          tester.view.resetDevicePixelRatio();
        });

        final repo = _AccountsTestRepo();
        final store = _MemStore();

        Widget wrap(Widget child) => ProviderScope(
              overrides: [
                authRepositoryProvider
                    .overrideWithValue(_StubAuthRepo(_ajithAccounts)),
                hrmsRepositoryProvider.overrideWithValue(repo),
                secureStoreProvider.overrideWithValue(store),
              ],
              child: MaterialApp(
                theme: AppTheme.light(),
                home: Scaffold(body: child),
              ),
            );

        // 1. Finance & Claims: ONLY Ajith's own claim; hides Manoj/Mohith & Distribute button
        await tester.pumpWidget(wrap(const FieldAllowanceScreen()));
        await tester.pumpAndSettle();
        expect(find.text('FA-AJITH-01'), findsOneWidget);
        expect(find.text('FA-MANOJ-APPROVED'), findsNothing);
        expect(find.text('FA-MOHITH-PENDING'), findsNothing);
        expect(find.text('Distribute Cash / Advance'), findsNothing);
        expect(find.text('New Claim'), findsOneWidget);

        // 2. Advance Salary: ONLY Ajith's own advance; hides Manoj/Mohith & Disburse Amount
        await tester.pumpWidget(wrap(const AdvanceSalaryScreen()));
        await tester.pumpAndSettle();
        expect(find.textContaining('Personal Emergency'), findsOneWidget);
        expect(find.textContaining('Manoj Raj Selvaraj'), findsNothing);
        expect(find.text('Disburse Amount'), findsNothing);

        // 3. Payroll & Payslips: queries ONLY Ajith's employeeId (My Payslips), never 114 employees
        await tester.pumpWidget(wrap(const PayrollScreen()));
        await tester.pumpAndSettle();
        expect(repo.lastPayrollRequestedEmployeeId, 'VRM-032');
        expect(find.textContaining('Manoj Raj Selvaraj'), findsNothing);
        expect(find.textContaining('Download Payroll Excel'), findsNothing);

        // 4. Payment Distribution (`accounts_payment`): shows ONLY CEO/HR-approved items across Claims, Advances & Payroll
        await tester.pumpWidget(wrap(const PaymentDisbursementScreen()));
        await tester.pumpAndSettle();
        expect(find.text('Pending (3)'), findsOneWidget);
        expect(find.textContaining('FA-MANOJ-APPROVED'), findsOneWidget);
        expect(find.textContaining('ADV-OTHER-APPROVED'), findsOneWidget);
        expect(find.textContaining('FA-MOHITH-PENDING'), findsNothing);
        expect(find.textContaining('FA-AJITH-01'), findsNothing);
        expect(find.textContaining('Mohith JV'), findsNothing);
      },
    );
  });
}
