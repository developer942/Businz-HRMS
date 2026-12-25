import 'package:businz_hrms_mobile/app/providers.dart';
import 'package:businz_hrms_mobile/core/models/app_user.dart';
import 'package:businz_hrms_mobile/core/models/permission_matrix.dart';
import 'package:businz_hrms_mobile/core/network/api_client.dart';
import 'package:businz_hrms_mobile/core/storage/secure_session_store.dart';
import 'package:businz_hrms_mobile/core/utils/overtime_calculator.dart';
import 'package:businz_hrms_mobile/core/utils/payroll_calculator.dart';
import 'package:businz_hrms_mobile/features/attendance/presentation/attendance_screen.dart';
import 'package:businz_hrms_mobile/features/attendance_log/presentation/attendance_log_screen.dart';
import 'package:businz_hrms_mobile/features/auth/application/auth_controller.dart';
import 'package:businz_hrms_mobile/features/dashboard/presentation/dashboard_screen.dart';
import 'package:businz_hrms_mobile/features/overtime/presentation/overtime_screen.dart';
import 'package:businz_hrms_mobile/features/settings/presentation/ceo_ot_management_screen.dart';
import 'package:businz_hrms_mobile/features/shared/data/hrms_repository.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

class _MemStore implements SecureSessionStore {
  final Map<String, String> _kv = {};
  @override
  Future<String?> readAccessToken() async => 'test-token';
  @override
  Future<String?> readRefreshToken() async => null;
  @override
  Future<String?> readProtectedValue(String key) async => _kv[key];
  @override
  Future<void> writeProtectedValue(String key, String value) async =>
      _kv[key] = value;
  @override
  Future<void> deleteProtectedValue(String key) async => _kv.remove(key);
  @override
  Future<Map<String, dynamic>?> readUser() async => null;
  @override
  Future<void> save({
    required String accessToken,
    String? refreshToken,
    required Map<String, dynamic> user,
  }) async {}
  @override
  Future<void> clear() async => _kv.clear();
}

class _StaticAuth extends AuthController {
  _StaticAuth(this._user);
  final AppUser _user;
  @override
  Future<AppUser?> build() async => _user;
}

const _liveVrmOvertimePolicy = <String, dynamic>{
  'id': 'OTP-001',
  'enabled': true,
  'version': 2,
  'wageBase': 'GROSS',
  'divisorMode': 'CALENDAR_DAYS',
  'defaultDailyPaidHours': 9,
  'otEligibleAfterMinutes': 570,
  'roundOtToNearest30Mins': true,
  'defaultMultiplier': '1x Salary',
  'regularMultiplier': 1.0,
  'effectiveFrom': '2026-01-01',
};

const _liveVrmDeptPolicies = <Map<String, dynamic>>[
  {
    'department': 'Production',
    'otAllowed': true,
    'standardShiftHours': 9,
    'otEligibleAfterMinutes': 570,
    'roundOtToNearest30Mins': true,
    'defaultMultiplier': '1x Salary',
    'effectiveFrom': '2026-01-01',
  },
  {
    'department': 'Dispatch',
    'otAllowed': true,
    'standardShiftHours': 9,
    'otEligibleAfterMinutes': 570,
    'roundOtToNearest30Mins': true,
    'defaultMultiplier': '1x Salary',
    'effectiveFrom': '2026-01-01',
  },
  {
    'department': 'SALES',
    'otAllowed': false,
    'standardShiftHours': 9,
    'otEligibleAfterMinutes': 570,
    'roundOtToNearest30Mins': true,
    'defaultMultiplier': '1x Salary',
    'effectiveFrom': '2026-01-01',
  },
  {
    'department': 'Accounts',
    'otAllowed': false,
    'standardShiftHours': 9,
    'otEligibleAfterMinutes': 570,
    'roundOtToNearest30Mins': true,
    'defaultMultiplier': '1x Salary',
    'effectiveFrom': '2026-01-01',
  },
];

class _ParityRepo extends HrmsRepository {
  _ParityRepo({
    this.employeesList = const [],
    this.attendanceList = const [],
    this.shiftStatusResponse = const {},
    this.settingsMap = const {},
  }) : super(ApiClient(sessionStore: _MemStore()));

  final List<Map<String, dynamic>> employeesList;
  final List<Map<String, dynamic>> attendanceList;
  final Map<String, dynamic> shiftStatusResponse;
  final Map<String, dynamic> settingsMap;

  @override
  Future<Map<String, dynamic>> shiftStatus(String employeeId) async =>
      shiftStatusResponse;

  @override
  Future<List<Map<String, dynamic>>> attendance({
    String? employeeId,
    String? date,
  }) async =>
      attendanceList;

  @override
  Future<List<Map<String, dynamic>>> attendanceRecordsForOvertime() async =>
      attendanceList;

  @override
  Future<List<Map<String, dynamic>>> leaves({String? employeeId}) async =>
      const [];

  @override
  Future<List<Map<String, dynamic>>> holidays({bool forceRefresh = false}) async =>
      const [];

  @override
  Future<List<Map<String, dynamic>>> weeklySchedules({
    bool forceRefresh = false,
  }) async =>
      const [];

  @override
  Future<Map<String, dynamic>> leaveBalances(String employeeId) async =>
      const {'totalPaidRemaining': 8};

  @override
  Future<List<Map<String, dynamic>>> tasks() async => const [];

  @override
  Future<List<Map<String, dynamic>>> employees({
    bool activeOnly = false,
    bool forceRefresh = false,
  }) async =>
      employeesList;

  @override
  Future<Map<String, dynamic>> employee(String id) async {
    final norm = id.trim().toLowerCase();
    for (final e in employeesList) {
      final ec = (e['employeeId'] ?? e['employee_id'] ?? '').toString().toLowerCase();
      final eu = (e['id'] ?? '').toString().toLowerCase();
      if (ec == norm || eu == norm) return e;
    }
    return const {};
  }

  @override
  Future<List<Map<String, dynamic>>> departments({
    bool forceRefresh = false,
  }) async =>
      const [
        {'name': 'Production'},
        {'name': 'Dispatch'},
        {'name': 'SALES'},
      ];

  @override
  Future<List<Map<String, dynamic>>> overtimeRecords() async => const [];

  @override
  Future<Map<String, dynamic>> getCompanySettings(List<String> keys) async =>
      settingsMap;

  @override
  Future<
      ({
        List<Map<String, dynamic>> shifts,
        List<Map<String, dynamic>> shiftAssignments,
      })> overtimeShiftContext() async => (
        shifts: const <Map<String, dynamic>>[],
        shiftAssignments: const <Map<String, dynamic>>[],
      );

  @override
  Future<
      ({
        List<Map<String, dynamic>> employees,
        List<Map<String, dynamic>> shifts,
        List<Map<String, dynamic>> shiftAssignments,
        List<Map<String, dynamic>> departmentOtPolicies,
        List<Map<String, dynamic>> employeeOtPolicies,
        Map<String, dynamic>? overtimePolicy,
        Map<String, dynamic>? payrollConfig,
        List<Map<String, dynamic>> settingsOtRequests,
      })> overtimePolicyContext() async => (
        employees: employeesList,
        shifts: const <Map<String, dynamic>>[],
        shiftAssignments: const <Map<String, dynamic>>[],
        departmentOtPolicies: _liveVrmDeptPolicies,
        employeeOtPolicies: const <Map<String, dynamic>>[],
        overtimePolicy: _liveVrmOvertimePolicy,
        payrollConfig: const {'salaryDivisorMode': 'CALENDAR_DAYS'},
        settingsOtRequests: const <Map<String, dynamic>>[],
      );

  @override
  Future<
      ({
        List<Map<String, dynamic>> employees,
        List<Map<String, dynamic>> attendanceRecords,
        List<Map<String, dynamic>> overtimeRecords,
        List<Map<String, dynamic>> departmentOtPolicies,
        List<Map<String, dynamic>> employeeOtPolicies,
        Map<String, dynamic>? overtimePolicy,
        Map<String, dynamic>? payrollConfig,
      })> overtimeBundle({
    required int month,
    required int year,
    String? employeeId,
  }) async =>
      (
        employees: employeesList,
        attendanceRecords: attendanceList,
        overtimeRecords: const <Map<String, dynamic>>[],
        departmentOtPolicies: _liveVrmDeptPolicies,
        employeeOtPolicies: const <Map<String, dynamic>>[],
        overtimePolicy: _liveVrmOvertimePolicy,
        payrollConfig: const {'salaryDivisorMode': 'CALENDAR_DAYS'},
      );
}

void main() {
  group('All-Module Mobile OT Parity with Web (Live VRM Rules)', () {
    test(
        'Manual Punch with 45m break deducted in working_hours uses exact checkIn/checkOut elapsed minutes (Web parity)',
        () {
      final prodEmp = {
        'id': 'u-prod-1',
        'employeeId': 'VRM-003',
        'name': 'Production Staff',
        'department': 'Production',
        'salaryDetails': {'monthlyCtc': 15000, 'basicSalary': 6000},
      };
      final dispatchEmp = {
        'id': 'u-disp-1',
        'employeeId': 'VRM-023',
        'name': 'Dispatch Staff',
        'department': 'Dispatch',
        'salaryDetails': {'monthlyCtc': 18000, 'basicSalary': 7200},
      };
      final salesEmp = {
        'id': 'u-sales-1',
        'employeeId': 'VRM-009',
        'name': 'Sales Staff',
        'department': 'SALES',
        'salaryDetails': {'monthlyCtc': 25000, 'basicSalary': 10000},
      };

      final entries = OvertimeCalculator.buildDailyEntries(
        month: 12,
        year: 2026,
        employees: [prodEmp, dispatchEmp, salesEmp],
        attendanceRecords: const [
          // Live Dec 18 Manual Punch: 09:07 -> 19:05 IST = 598m, stored break-adjusted working_hours=9.23 (554m <= 570m -> 0m OT, matches Web AttendanceReportsView)
          {
            'employee_id': 'u-prod-1',
            'date': '2026-12-18',
            'check_in': '2026-12-18T03:37:00.000Z', // 09:07:00 IST
            'check_out': '2026-12-18T13:35:33.000Z', // 19:05:33 IST
            'working_hours': 9.23,
            'calculated_ot_hours': 0,
            'ot_status': 'None',
            'status': 'Present',
            'method': 'Manual Punch',
          },
          // Live Dec 19 Manual Punch: 09:07 -> 19:21 IST = 614m, stored break-adjusted working_hours=9.98 (599m > 570m -> 59m -> rounded 60m = 1.0h)
          {
            'employee_id': 'u-prod-1',
            'date': '2026-12-19',
            'check_in': '2026-12-19T03:37:00.000Z',
            'check_out': '2026-12-19T13:51:00.000Z',
            'working_hours': 9.98,
            'calculated_ot_hours': 0,
            'ot_status': 'None',
            'status': 'Present',
            'method': 'Manual Punch',
          },
          // Live Dec 18 Dispatch Face Scan: 09:56:49 -> 19:06:29 = 550 mins (<=570m -> 0h OT!)
          // Even though stale calculated_ot_hours = 0.16!
          {
            'employee_id': 'u-disp-1',
            'date': '2026-12-18',
            'check_in': '2026-12-18T04:26:49.000Z',
            'check_out': '2026-12-18T13:36:29.000Z',
            'working_hours': 9.16,
            'calculated_ot_hours': 0.16,
            'ot_status': 'None',
            'status': 'Present',
            'method': 'Face Scan',
          },
          // Live Dec 12 Overnight Face Scan: 09:53 -> next day 01:58 = 965 mins (raw OT 425m -> rounded 420m = 7.0h)
          {
            'employee_id': 'u-disp-1',
            'date': '2026-12-12',
            'check_in': '2026-12-12T04:23:00.000Z',
            'check_out': '2026-12-12T20:28:00.000Z',
            'working_hours': 16.07,
            'calculated_ot_hours': 6.5,
            'ot_status': 'None',
            'status': 'Present',
            'method': 'Face Scan',
          },
          // SALES ineligible employee with huge stale calculated_ot_hours=3.38 -> MUST be 0 entries
          {
            'employee_id': 'u-sales-1',
            'date': '2026-12-18',
            'check_in': '2026-12-18T04:45:43.000Z',
            'check_out': '2026-12-18T17:08:47.000Z',
            'working_hours': 12.38,
            'calculated_ot_hours': 3.38,
            'ot_status': 'None',
            'status': 'Present',
            'method': 'Face Scan',
          },
          // Rejected OT request date -> must NOT resurrect via attendance!
          {
            'employee_id': 'u-prod-1',
            'date': '2026-12-10',
            'check_in': '09:00 AM',
            'check_out': '09:00 PM',
            'working_hours': 12.0,
            'status': 'Present',
          },
        ],
        overtimeRecords: const [
          {
            'id': 'OTR-REJ',
            'employeeId': 'VRM-003',
            'date': '2026-12-10',
            'requestedOtHours': 3.0,
            'status': 'Rejected',
          },
        ],
        departmentOtPolicies: _liveVrmDeptPolicies,
        overtimePolicy: _liveVrmOvertimePolicy,
        payrollConfig: const {'salaryDivisorMode': 'CALENDAR_DAYS'},
      );

      expect(entries, hasLength(2));
      final prodEntry = entries.firstWhere((e) => e.employeeId == 'VRM-003');
      expect(prodEntry.dateIso, '2026-12-19');
      expect(prodEntry.otHours, 1.0);
      expect(prodEntry.status, 'Logged'); // 'None' normalized to 'Logged'
      // Top-level salaryDetails GROSS 15000 / 31 days / 9 hrs = 53.76/hr * 1h = 53.76
      expect(prodEntry.amount, closeTo(53.76, 0.02));

      final dispEntry = entries.firstWhere((e) => e.employeeId == 'VRM-023');
      expect(dispEntry.dateIso, '2026-12-12');
      expect(dispEntry.otHours, 7.0);
    });

    test(
        'Payroll OT strictly includes ONLY Approved OT requests (unapproved raw attendance OT never inflates Gross/Net)',
        () {
      final prodEmp = {
        'id': 'u-prod-1',
        'employeeId': 'VRM-003',
        'name': 'Kaleeshwari',
        'department': 'Production',
        'basic_salary': 6000.0,
        'withPf': true,
        'profile_data': {
          'salaryDetails': {'monthlyCtc': 15000.0, 'basicSalary': 6000.0},
        },
      };

      const attRows = [
        {
          'employee_id': 'u-prod-1',
          'date': '2026-12-18',
          'check_in': '09:00 AM',
          'check_out': '09:00 PM', // 12h worked = 3h attendance OT, NOT approved!
          'working_hours': 12.0,
          'ot_status': 'None',
          'status': 'Present',
        },
      ];

      // 1. With 0 approved OT requests (matching live Dec 2026 VRM DB):
      final approvedNone = OvertimeCalculator.calculateApprovedPayrollOtTotals(
        month: 12,
        year: 2026,
        employees: [prodEmp],
        attendanceRecords: attRows,
        overtimeRecords: const [
          {
            'id': 'OTR-PEND',
            'employeeId': 'VRM-003',
            'date': '2026-12-18',
            'requestedOtHours': 3.0,
            'status': 'Pending Approval',
          },
        ],
        departmentOtPolicies: _liveVrmDeptPolicies,
        overtimePolicy: _liveVrmOvertimePolicy,
      );
      expect(approvedNone, isEmpty);

      // Recalculate open Payroll record passing liveOvertimeHours: 0.0 -> clears any stale OT!
      final payrollNoApprovedOt = PayrollCalculator.recalculateRecord(
        record: {
          'employeeId': 'VRM-003',
          'employeeName': 'Kaleeshwari',
          'status': 'Processed',
          'overtimeHours': 9.0, // stale old value must be cleared!
          'overtimeAmount': 500.0,
        },
        employee: prodEmp,
        monthAttendance: attRows,
        approvedLeaves: const [],
        holidayDates: const <String>{},
        month: 12,
        year: 2026,
        liveOvertimeHours: 0.0,
        liveOvertimeAmount: 0.0,
        todayOverride: DateTime(2026, 12, 18),
      );
      expect(payrollNoApprovedOt['overtimeHours'], 0.0);
      expect(payrollNoApprovedOt['overtimeAmount'], 0.0);

      // 2. With 1 Approved OT request (2.5 hrs):
      final approvedSome = OvertimeCalculator.calculateApprovedPayrollOtTotals(
        month: 12,
        year: 2026,
        employees: [prodEmp],
        attendanceRecords: attRows,
        overtimeRecords: const [
          {
            'id': 'OTR-APP',
            'employeeId': 'VRM-003',
            'date': '2026-12-18',
            'approvedOtHours': 2.5,
            'status': 'Approved',
          },
        ],
        departmentOtPolicies: _liveVrmDeptPolicies,
        overtimePolicy: _liveVrmOvertimePolicy,
      );
      expect(approvedSome['vrm-003']?.hours, 2.5);
      // 15000 / 31 / 9 * 2.5 = 134.41
      expect(approvedSome['vrm-003']?.amount, closeTo(134.41, 0.02));
    });

    testWidgets(
        'AttendanceScreen shows policy-accurate OT for eligible employee and Not eligible for SALES',
        (tester) async {
      const prodUser = AppUser(
        id: 'u-prod-1',
        employeeId: 'VRM-003',
        name: 'Kaleeshwari',
        email: 'prod@vrm.in',
        role: 'Employee',
        department: 'Production',
      );
      final prodRepo = _ParityRepo(
        employeesList: const [
          {
            'id': 'u-prod-1',
            'employeeId': 'VRM-003',
            'name': 'Kaleeshwari',
            'department': 'Production',
            'salaryDetails': {'monthlyCtc': 15000},
          },
        ],
        shiftStatusResponse: const {
          'canCheckIn': false,
          'canCheckOut': false,
          'state': 'WAITING_FOR_NEXT_SHIFT',
          'assignedShift': {
            'shiftName': '9 AM Shift',
            'startTime': '09:00 AM',
            'endTime': '06:00 PM',
            'workingHours': 9,
          },
          'todayRecord': {
            'date': '2026-12-18',
            'checkIn': '2026-12-18T03:30:00.000Z', // 09:00 IST
            'checkOut': '2026-12-18T14:00:00.000Z', // 19:30 IST = 10h 30m (1h 30m OT)
            'workingHours': 10.5,
            'calculatedOtHours': 0, // stale 0
          },
        },
      );

      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            authControllerProvider.overrideWith(() => _StaticAuth(prodUser)),
            hrmsRepositoryProvider.overrideWithValue(prodRepo),
          ],
          child: const MaterialApp(
            home: Scaffold(body: AttendanceScreen(key: ValueKey('prod'))),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('10h 30m'), findsOneWidget);
      expect(find.text('1h 30m'), findsOneWidget);

      // Now verify SALES employee with stale calculatedOtHours=3.38 shows '--' & 'Not eligible'
      const salesUser = AppUser(
        id: 'u-sales-1',
        employeeId: 'VRM-009',
        name: 'Sales Exec',
        email: 'sales@vrm.in',
        role: 'Employee',
        department: 'SALES',
      );
      final salesRepo = _ParityRepo(
        employeesList: const [
          {
            'id': 'u-sales-1',
            'employeeId': 'VRM-009',
            'name': 'Sales Exec',
            'department': 'SALES',
          },
        ],
        shiftStatusResponse: const {
          'canCheckIn': false,
          'canCheckOut': false,
          'state': 'WAITING_FOR_NEXT_SHIFT',
          'todayRecord': {
            'date': '2026-12-18',
            'checkIn': '2026-12-18T04:45:00.000Z',
            'checkOut': '2026-12-18T17:08:00.000Z',
            'workingHours': 12.38,
            'calculatedOtHours': 3.38,
          },
        },
      );

      await tester.pumpWidget(
        ProviderScope(
          key: const ValueKey('scope-sales'),
          overrides: [
            authControllerProvider.overrideWith(() => _StaticAuth(salesUser)),
            hrmsRepositoryProvider.overrideWithValue(salesRepo),
          ],
          child: const MaterialApp(
            home: Scaffold(body: AttendanceScreen(key: ValueKey('sales'))),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('Not eligible'), findsOneWidget);
      expect(find.textContaining('3.38'), findsNothing);
    });

    testWidgets(
        'AttendanceLogScreen hides stale calculated_ot_hours for SALES and displays policy-rounded OT for Production Manual Punch',
        (tester) async {
      final nowIst = OvertimeCalculator.istNow();
      final dIso =
          '${nowIst.year}-${nowIst.month.toString().padLeft(2, '0')}-${nowIst.day.toString().padLeft(2, '0')}';

      const hrUser = AppUser(
        id: 'u-hr',
        employeeId: 'VRM-010',
        name: 'HR Admin',
        email: 'hr@vrm.in',
        role: 'HR Manager',
        department: 'HR',
      );
      final repo = _ParityRepo(
        employeesList: const [
          {
            'id': 'u-sales-1',
            'employeeId': 'VRM-009',
            'name': 'Sales Staff',
            'department': 'SALES',
            'salaryDetails': {'monthlyCtc': 25000},
          },
          {
            'id': 'u-prod-1',
            'employeeId': 'VRM-003',
            'name': 'Prod Staff',
            'department': 'Production',
            'salaryDetails': {'monthlyCtc': 15000},
          },
        ],
        attendanceList: [
          {
            'id': 'att-sales',
            'employee_id': 'u-sales-1',
            'date': dIso,
            'check_in': '${dIso}T04:45:00.000Z',
            'check_out': '${dIso}T17:08:00.000Z',
            'working_hours': 12.38,
            'calculated_ot_hours': 3.38,
            'status': 'Present',
            'method': 'Face Scan',
          },
          {
            'id': 'att-prod',
            'employee_id': 'u-prod-1',
            'date': dIso,
            'check_in': '${dIso}T03:37:00.000Z', // 09:07 IST
            'check_out': '${dIso}T13:35:33.000Z', // 19:05 IST = 9h 58m -> 1h 00m OT (rounded)
            'working_hours': 9.97,
            'calculated_ot_hours': 0,
            'status': 'Present',
            'method': 'Manual Punch',
          },
        ],
      );

      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            authControllerProvider.overrideWith(() => _StaticAuth(hrUser)),
            hrmsRepositoryProvider.overrideWithValue(repo),
          ],
          child: const MaterialApp(home: Scaffold(body: AttendanceLogScreen())),
        ),
      );
      await tester.pumpAndSettle();

      // List shows OT 1h 00m badge ONLY for Production Manual Punch, never 3.38 for SALES
      expect(find.text('OT 1h 00m'), findsOneWidget);
      expect(find.textContaining('3.38'), findsNothing);

      // Tap SALES record -> detail shows 'Not Eligible' instead of '3.38 hrs'
      await tester.tap(find.text('Sales Staff'));
      await tester.pumpAndSettle();
      expect(find.text('Not Eligible'), findsOneWidget);
      expect(find.textContaining('3.38'), findsNothing);
      Navigator.of(tester.element(find.text('Not Eligible'))).pop();
      await tester.pumpAndSettle();

      // Tap Production Manual Punch -> detail shows '9h 58m' working hours & '1h 00m (1.0 hrs)' OT
      await tester.tap(find.text('Prod Staff'));
      await tester.pumpAndSettle();
      expect(find.text('9h 58m'), findsOneWidget);
      expect(find.text('1h 00m (1.0 hrs)'), findsOneWidget);
      expect(find.text('Overtime Pay'), findsOneWidget);
    });

    testWidgets(
        'DashboardScreen computes exact Web OT for Production Manual Punch (1.0 h, never 0.0 h)',
        (tester) async {
      final nowIst = OvertimeCalculator.istNow();
      final dIso =
          '${nowIst.year}-${nowIst.month.toString().padLeft(2, '0')}-${nowIst.day.toString().padLeft(2, '0')}';

      const prodUser = AppUser(
        id: 'u-prod-1',
        employeeId: 'VRM-003',
        name: 'Kaleeshwari',
        email: 'prod@vrm.in',
        role: 'Employee',
        department: 'Production',
      );
      final repo = _ParityRepo(
        employeesList: const [
          {
            'id': 'u-prod-1',
            'employeeId': 'VRM-003',
            'name': 'Kaleeshwari',
            'department': 'Production',
            'salaryDetails': {'monthlyCtc': 15000},
          },
        ],
        attendanceList: [
          {
            'employee_id': 'u-prod-1',
            'date': dIso,
            'check_in': '${dIso}T03:37:00.000Z',
            'check_out': '${dIso}T13:35:33.000Z',
            'working_hours': 9.97,
            'calculated_ot_hours': 0,
            'status': 'Present',
            'method': 'Manual Punch',
          },
        ],
        shiftStatusResponse: const {
          'canCheckIn': true,
          'canCheckOut': false,
        },
      );

      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            authControllerProvider.overrideWith(() => _StaticAuth(prodUser)),
            hrmsRepositoryProvider.overrideWithValue(repo),
            secureStoreProvider.overrideWithValue(_MemStore()),
            permissionProvider
                .overrideWith((_) async => PermissionMatrix.fallback('Employee')),
            unreadNotificationCountProvider.overrideWith((_) async => 0),
          ],
          child: MaterialApp(
            home: Scaffold(body: DashboardScreen(onNavigateTab: (_) {})),
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('Overtime Hrs'), findsOneWidget);
      expect(find.text('1.0 h', findRichText: true), findsOneWidget);
    });

    testWidgets(
        'OvertimeScreen scopes Department Manager strictly to their own department',
        (tester) async {
      final nowIst = OvertimeCalculator.istNow();
      final dIso =
          '${nowIst.year}-${nowIst.month.toString().padLeft(2, '0')}-06';

      const mgrUser = AppUser(
        id: 'u-mgr',
        employeeId: 'VRM-050',
        name: 'Prod Manager',
        email: 'mgr@vrm.in',
        role: 'Department Manager',
        department: 'Production',
      );
      final repo = _ParityRepo(
        employeesList: const [
          {
            'id': 'u-prod-1',
            'employeeId': 'VRM-003',
            'name': 'Prod Worker',
            'department': 'Production',
            'salaryDetails': {'monthlyCtc': 15000},
          },
          {
            'id': 'u-disp-1',
            'employeeId': 'VRM-023',
            'name': 'Dispatch Worker',
            'department': 'Dispatch',
            'salaryDetails': {'monthlyCtc': 18000},
          },
        ],
        attendanceList: [
          {
            'employee_id': 'u-prod-1',
            'date': dIso,
            'check_in': '09:00 AM',
            'check_out': '08:00 PM',
            'status': 'Present',
          },
          {
            'employee_id': 'u-disp-1',
            'date': dIso,
            'check_in': '09:00 AM',
            'check_out': '08:00 PM',
            'status': 'Present',
          },
        ],
      );

      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            authControllerProvider.overrideWith(() => _StaticAuth(mgrUser)),
            hrmsRepositoryProvider.overrideWithValue(repo),
          ],
          child: const MaterialApp(home: Scaffold(body: OvertimeScreen())),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.text('Prod Worker'), findsOneWidget);
      expect(find.text('Dispatch Worker'), findsNothing);
    });

    testWidgets(
        'CeoOtManagementScreen displays Web Pending Approval requests with requestedOtHours and calculatedAmount',
        (tester) async {
      const ceoUser = AppUser(
        id: 'u-ceo',
        employeeId: 'VRM-001',
        name: 'Velmurugan M',
        email: 'ceo@vrm.in',
        role: 'CEO',
        department: 'CEO',
      );
      final repo = _ParityRepo(
        employeesList: const [
          {
            'id': 'u-prod-1',
            'employeeId': 'VRM-003',
            'name': 'Kaleeshwari',
            'department': 'Production',
          },
        ],
        settingsMap: {
          'overtime_policy_data': _liveVrmOvertimePolicy,
          'department_ot_policies_data': _liveVrmDeptPolicies,
          'employee_ot_policies_data': const <Map<String, dynamic>>[],
          'overtime_records_data': const [
            {
              'id': 'OTR-WEB-1',
              'employeeId': 'VRM-003',
              'employeeName': 'Kaleeshwari',
              'department': 'Production',
              'date': '2026-12-18',
              'requestedOtHours': 2.5,
              'approvedOtHours': 0,
              'calculatedAmount': 350,
              'status': 'Pending Approval',
              'reason': 'Urgent dispatch order',
            },
          ],
        },
      );

      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            authControllerProvider.overrideWith(() => _StaticAuth(ceoUser)),
            hrmsRepositoryProvider.overrideWithValue(repo),
          ],
          child: const MaterialApp(
            home: Scaffold(body: CeoOtManagementScreen()),
          ),
        ),
      );
      await tester.pumpAndSettle();

      // Switch to Requests tab
      await tester.tap(find.text('Requests'));
      await tester.pumpAndSettle();

      expect(find.text('Kaleeshwari'), findsOneWidget);
      expect(find.textContaining('2h 30m (2.5h)'), findsOneWidget);
      expect(find.textContaining('₹350'), findsOneWidget);
      expect(find.text('Approve Overtime'), findsOneWidget);
    });
  });
}
