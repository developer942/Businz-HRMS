import 'package:businz_hrms_mobile/app/providers.dart';
import 'package:businz_hrms_mobile/core/models/app_user.dart';
import 'package:businz_hrms_mobile/core/models/permission_matrix.dart';
import 'package:businz_hrms_mobile/core/network/api_client.dart';
import 'package:businz_hrms_mobile/core/storage/secure_session_store.dart';
import 'package:businz_hrms_mobile/core/utils/overtime_calculator.dart';
import 'package:businz_hrms_mobile/features/attendance/application/attendance_permissions.dart';
import 'package:businz_hrms_mobile/features/attendance/presentation/face_capture_screen.dart';
import 'package:businz_hrms_mobile/features/auth/application/auth_controller.dart';
import 'package:businz_hrms_mobile/features/dashboard/presentation/dashboard_screen.dart';
import 'package:businz_hrms_mobile/features/shared/data/hrms_repository.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:geolocator/geolocator.dart';

class _MemStore implements SecureSessionStore {
  @override
  Future<String?> readAccessToken() async => 'test-token';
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

class _StaticAuth extends AuthController {
  _StaticAuth(this._user);
  final AppUser _user;
  @override
  Future<AppUser?> build() async => _user;
}

class _FakePermissionsService extends AttendancePermissionsService {
  _FakePermissionsService({
    this.cameraState = CameraPermissionState.granted,
    this.cameraRequestResult,
    this.locationServiceEnabled = true,
    this.locationPermission = LocationPermission.whileInUse,
  });

  CameraPermissionState cameraState;
  CameraPermissionState? cameraRequestResult;
  bool locationServiceEnabled;
  LocationPermission locationPermission;

  int cameraRequestCalls = 0;
  int locationRequestCalls = 0;
  int openLocationSettingsCalls = 0;
  int openAppSettingsCalls = 0;

  @override
  Future<CameraPermissionState> checkCameraPermission() async => cameraState;

  @override
  Future<CameraPermissionState> requestCameraPermission() async {
    cameraRequestCalls++;
    final next = cameraRequestResult ?? cameraState;
    cameraState = next;
    return next;
  }

  @override
  Future<bool> isLocationServiceEnabled() async => locationServiceEnabled;

  @override
  Future<LocationPermission> checkLocationPermission() async =>
      locationPermission;

  @override
  Future<LocationPermission> requestLocationPermission() async {
    locationRequestCalls++;
    return locationPermission;
  }

  @override
  Future<bool> openLocationSettings() async {
    openLocationSettingsCalls++;
    return true;
  }

  @override
  Future<bool> openAppSettings() async {
    openAppSettingsCalls++;
    return true;
  }

  @override
  Future<Position> getCurrentPosition({
    Duration timeLimit = const Duration(seconds: 25),
  }) async =>
      Position(
        longitude: 80.2707,
        latitude: 13.0827,
        timestamp: DateTime.now(),
        accuracy: 10,
        altitude: 0,
        altitudeAccuracy: 1,
        heading: 0,
        headingAccuracy: 1,
        speed: 0,
        speedAccuracy: 1,
      );
}

class _DashboardOtRepo extends HrmsRepository {
  _DashboardOtRepo({
    required this.rawAttRows,
    required this.deptPolicies,
    required this.empList,
  }) : super(ApiClient(sessionStore: _MemStore()));

  final List<Map<String, dynamic>> rawAttRows;
  final List<Map<String, dynamic>> deptPolicies;
  final List<Map<String, dynamic>> empList;

  @override
  Future<List<Map<String, dynamic>>> leaves({String? employeeId}) async =>
      const [];

  @override
  Future<List<Map<String, dynamic>>> tasks() async => const [];

  @override
  Future<Map<String, dynamic>> shiftStatus(String employeeId) async => const {
        'canCheckIn': true,
        'canCheckOut': false,
        'assignedShift': {'shiftName': '9:30AM SHIFT', 'workingHours': 9},
      };

  @override
  Future<Map<String, dynamic>> leaveBalances(String employeeId) async =>
      const {'totalPaidRemaining': 10};

  @override
  Future<List<Map<String, dynamic>>> attendance({
    String? employeeId,
    String? date,
  }) async =>
      const [];

  @override
  Future<List<Map<String, dynamic>>> attendanceRecordsForOvertime() async =>
      rawAttRows;

  @override
  Future<List<Map<String, dynamic>>> overtimeRecords() async => const [];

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
        employees: empList,
        shifts: const <Map<String, dynamic>>[],
        shiftAssignments: const <Map<String, dynamic>>[],
        departmentOtPolicies: deptPolicies,
        employeeOtPolicies: const <Map<String, dynamic>>[],
        overtimePolicy: const <String, dynamic>{
          'enabled': true,
          'wageBase': 'GROSS',
          'divisorMode': 'CALENDAR_DAYS',
          'defaultMultiplier': '1x Salary',
        },
        payrollConfig: null,
        settingsOtRequests: const <Map<String, dynamic>>[],
      );
}

void main() {
  group('Web-Parity Overtime Hours Engine', () {
    test(
        'computes autoExcessHrs from working_hours - assigned shift hours when calculated_ot_hours is 0 (Manual Punch parity with Web)',
        () {
      final prodEmp = {
        'id': 'u-prod-3',
        'employeeId': 'VRM-003',
        'name': 'Kaleeshwari',
        'department': 'Production',
        'gross_salary': 18000,
      };
      final entries = OvertimeCalculator.buildDailyEntries(
        month: 11,
        year: 2026,
        employees: [prodEmp],
        shifts: const [
          {'id': 'sh-85', 'shift_name': '9:30-6', 'working_hours': 8.5},
        ],
        shiftAssignments: const [
          {'employee_id': 'u-prod-3', 'shift_id': 'sh-85'},
        ],
        attendanceRecords: const [
          // Manual punch where calculated_ot_hours=0 but working_hours=10.5 (excess = 2.0h on 8.5h shift)
          {
            'employee_id': 'u-prod-3',
            'date': '2026-11-18',
            'check_in': '09:30 AM',
            'check_out': '08:00 PM',
            'working_hours': 10.5,
            'calculated_ot_hours': 0,
            'method': 'Manual Punch',
          },
          // Duplicate row on same date: Face Scan with lower priority must lose to Manual Punch above
          {
            'employee_id': 'u-prod-3',
            'date': '2026-11-18',
            'check_in': '09:30 AM',
            'check_out': '06:00 PM',
            'working_hours': 8.5,
            'calculated_ot_hours': 0,
            'method': 'Face Scan',
          },
          // Explicit calculated_ot_hours > 0 is preserved
          {
            'employee_id': 'u-prod-3',
            'date': '2026-11-19',
            'check_in': '09:30 AM',
            'check_out': '07:30 PM',
            'working_hours': 10.0,
            'calculated_ot_hours': 1.5,
            'method': 'Face Scan',
          },
        ],
        overtimeRecords: const [
          // Pending OT request must NOT be counted in Web approved OT total
          {
            'employeeId': 'VRM-003',
            'date': '2026-11-20',
            'hours': 3.0,
            'status': 'Pending',
          },
          // Approved OT request overrides attendance on that date
          {
            'employeeId': 'VRM-003',
            'date': '2026-11-21',
            'approvedOtHours': 2.25,
            'status': 'Approved',
          },
        ],
        departmentOtPolicies: const [
          {
            'department': 'Production',
            'otAllowed': true,
          },
        ],
        overtimePolicy: const {
          'enabled': true,
          'wageBase': 'GROSS',
          'divisorMode': 'CALENDAR_DAYS',
          'defaultMultiplier': '1x Salary',
        },
      );

      expect(entries, hasLength(3));
      final byDate = {for (final e in entries) e.dateIso: e};
      expect(byDate['2026-11-18']?.otHours, 2.0);
      expect(byDate['2026-11-19']?.otHours, 1.5);
      expect(byDate['2026-11-21']?.otHours, 2.25);
      expect(byDate.containsKey('2026-11-20'), isFalse);
      expect(OvertimeCalculator.formatHoursAndMinutes(2.25), '2h 15m');
      expect(OvertimeCalculator.formatKpiHours(5.75), '5.75');
    });

    testWidgets(
        'DashboardScreen strictly filters OT by logged-in employee and respects Web OT policy (no cross-employee leak)',
        (tester) async {
      final now = DateTime.now();
      final d1 = '${now.year}-${now.month.toString().padLeft(2, '0')}-05';
      final d2 = '${now.year}-${now.month.toString().padLeft(2, '0')}-06';

      const devUser = AppUser(
        id: 'u-27',
        employeeId: 'VRM-027',
        name: 'Ahilesh K',
        email: 'ahilesh@businz.com',
        role: 'Employee',
        department: 'DEVELOPER',
        designation: 'JUNIOR',
      );

      final repo = _DashboardOtRepo(
        empList: const [
          {
            'id': 'u-27',
            'employeeId': 'VRM-027',
            'name': 'Ahilesh K',
            'department': 'DEVELOPER',
          },
          {
            'id': 'u-23',
            'employeeId': 'VRM-023',
            'name': 'Ramu',
            'department': 'Dispatch',
          },
        ],
        deptPolicies: const [
          {'department': 'DEVELOPER', 'otAllowed': false},
          {'department': 'Dispatch', 'otAllowed': true},
        ],
        rawAttRows: [
          // Another employee's huge OT must NEVER leak onto Ahilesh's dashboard
          {
            'employee_id': 'u-23',
            'date': d1,
            'working_hours': 13.0,
            'calculated_ot_hours': 4.0,
            'status': 'Present',
          },
          // Ahilesh's own stale calculated_ot_hours in non-eligible DEVELOPER dept -> 0.0 on Web
          {
            'employee_id': 'u-27',
            'date': d2,
            'working_hours': 9.68,
            'calculated_ot_hours': 0.68,
            'status': 'Present',
          },
        ],
      );

      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            authControllerProvider.overrideWith(() => _StaticAuth(devUser)),
            hrmsRepositoryProvider.overrideWithValue(repo),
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
      expect(find.text('0.0 h', findRichText: true), findsOneWidget);
      expect(find.text('4.0 h', findRichText: true), findsNothing);
    });
  });

  group('Face Attendance: Oval Removal & Proactive Location/Camera Allow Prompts',
      () {
    testWidgets(
        'immediately prompts Turn On Location dialog when GPS is OFF upon opening Face Attendance',
        (tester) async {
      final fakePerms = _FakePermissionsService(
        cameraState: CameraPermissionState.granted,
        locationServiceEnabled: false,
        locationPermission: LocationPermission.whileInUse,
      );

      const testUser = AppUser(
        id: 'u-face',
        employeeId: 'VRM-020',
        name: 'Test Staff',
        email: 'staff@businz.com',
        role: 'Employee',
      );
      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            authControllerProvider.overrideWith(() => _StaticAuth(testUser)),
            attendancePermissionsServiceProvider.overrideWithValue(fakePerms),
          ],
          child: const MaterialApp(
            home: FaceCaptureScreen(autoPunch: false),
          ),
        ),
      );
      await tester.pump();
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 300));

      // Immediate Turn On Location dialog must appear on opening Face Attendance
      expect(find.text('Turn On Location'), findsWidgets);
      expect(
        find.textContaining('Device location is turned off'),
        findsOneWidget,
      );
      // No oval text anywhere
      expect(find.textContaining('oval'), findsNothing);

      // Tapping Turn On Location invokes openLocationSettings()
      await tester.tap(find.widgetWithText(FilledButton, 'Turn On Location'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 300));
      expect(fakePerms.openLocationSettingsCalls, 1);
    });

    testWidgets(
        'immediately prompts Allow Camera Access when Camera permission is OFF and offers Open Settings when blocked',
        (tester) async {
      final fakePerms = _FakePermissionsService(
        cameraState: CameraPermissionState.denied,
        cameraRequestResult: CameraPermissionState.permanentlyDenied,
        locationServiceEnabled: true,
        locationPermission: LocationPermission.whileInUse,
      );

      const testUser = AppUser(
        id: 'u-face',
        employeeId: 'VRM-020',
        name: 'Test Staff',
        email: 'staff@businz.com',
        role: 'Employee',
      );
      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            authControllerProvider.overrideWith(() => _StaticAuth(testUser)),
            attendancePermissionsServiceProvider.overrideWithValue(fakePerms),
          ],
          child: const MaterialApp(
            home: FaceCaptureScreen(autoPunch: false),
          ),
        ),
      );
      await tester.pump();
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 300));

      expect(fakePerms.cameraRequestCalls, 1);
      expect(find.text('Allow Camera Access'), findsWidgets);
      expect(find.widgetWithText(FilledButton, 'Open Settings'), findsOneWidget);

      await tester.tap(find.widgetWithText(FilledButton, 'Open Settings'));
      await tester.pump();
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 300));
      expect(fakePerms.openAppSettingsCalls, 1);

      // Fallback screen also shows Allow Camera + Open Settings recovery buttons
      expect(find.text('Allow Camera'), findsOneWidget);
      expect(find.text('Open Settings'), findsOneWidget);
    });

    testWidgets(
        'immediately prompts Allow Location Access when Location permission is deniedForever',
        (tester) async {
      final fakePerms = _FakePermissionsService(
        cameraState: CameraPermissionState.granted,
        locationServiceEnabled: true,
        locationPermission: LocationPermission.deniedForever,
      );

      const testUser = AppUser(
        id: 'u-face',
        employeeId: 'VRM-020',
        name: 'Test Staff',
        email: 'staff@businz.com',
        role: 'Employee',
      );
      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            authControllerProvider.overrideWith(() => _StaticAuth(testUser)),
            attendancePermissionsServiceProvider.overrideWithValue(fakePerms),
          ],
          child: const MaterialApp(
            home: FaceCaptureScreen(autoPunch: false),
          ),
        ),
      );
      await tester.pump();
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 300));

      expect(find.text('Allow Location Access'), findsOneWidget);
      expect(find.widgetWithText(FilledButton, 'Open Settings'), findsOneWidget);

      await tester.tap(find.widgetWithText(FilledButton, 'Open Settings'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 300));
      expect(fakePerms.openAppSettingsCalls, 1);
    });
  });
}
