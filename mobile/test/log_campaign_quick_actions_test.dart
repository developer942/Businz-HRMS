import 'package:businz_hrms_mobile/app/providers.dart';
import 'package:businz_hrms_mobile/core/models/app_user.dart';
import 'package:businz_hrms_mobile/core/models/permission_matrix.dart';
import 'package:businz_hrms_mobile/core/network/api_client.dart';
import 'package:businz_hrms_mobile/core/storage/secure_session_store.dart';
import 'package:businz_hrms_mobile/features/attendance_log/presentation/attendance_log_screen.dart';
import 'package:businz_hrms_mobile/features/auth/application/auth_controller.dart';
import 'package:businz_hrms_mobile/features/dashboard/application/quick_actions_controller.dart';
import 'package:businz_hrms_mobile/features/dashboard/presentation/dashboard_screen.dart';
import 'package:businz_hrms_mobile/features/shared/data/hrms_repository.dart';
import 'package:businz_hrms_mobile/features/whatsapp/presentation/whatsapp_crm_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:intl/intl.dart';

/// Valid 1x1 transparent PNG data URI for testing Face Attendance photo cards.
const _testPngDataUri =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

class _InMemoryStore implements SecureSessionStore {
  final Map<String, String> values = {};

  @override
  Future<String?> readAccessToken() async => 'test-token';
  @override
  Future<String?> readRefreshToken() async => null;
  @override
  Future<String?> readProtectedValue(String key) async => values[key];
  @override
  Future<void> writeProtectedValue(String key, String value) async {
    values[key] = value;
  }

  @override
  Future<void> deleteProtectedValue(String key) async {
    values.remove(key);
  }

  @override
  Future<Map<String, dynamic>?> readUser() async => null;
  @override
  Future<void> save({
    required String accessToken,
    String? refreshToken,
    required Map<String, dynamic> user,
  }) async {}
  @override
  Future<void> clear() async => values.clear();
}

class _StaticAuth extends AuthController {
  _StaticAuth(this._user);
  final AppUser _user;
  @override
  Future<AppUser?> build() async => _user;
}

class _FeatureStubRepo extends HrmsRepository {
  _FeatureStubRepo({
    this.attendanceRows = const [],
    this.photosById = const {},
    this.contacts = const [],
    this.staffForCampaign = const [],
  }) : super(ApiClient(sessionStore: _InMemoryStore()));

  final List<Map<String, dynamic>> attendanceRows;
  final Map<String, ({String checkInPhoto, String checkOutPhoto})> photosById;
  final List<Map<String, dynamic>> contacts;
  final List<Map<String, dynamic>> staffForCampaign;

  final List<String> fetchedPhotoIds = [];
  final List<Map<String, dynamic>> sentCampaignMessages = [];

  @override
  Future<List<Map<String, dynamic>>> attendance({
    String? employeeId,
    String? date,
    String? status,
  }) async =>
      attendanceRows;

  @override
  Future<({String checkInPhoto, String checkOutPhoto})> attendanceRecordPhotos(
    String recordId, {
    String? employeeId,
    String? dateIso,
  }) async {
    fetchedPhotoIds.add(recordId);
    return photosById[recordId] ?? (checkInPhoto: '', checkOutPhoto: '');
  }

  @override
  Future<List<Map<String, dynamic>>> crmTemplates() async => const [
        {
          'id': 'tmpl-1',
          'name': 'shift_announcement',
          'category': 'MARKETING',
          'language': 'en',
          'status': 'APPROVED',
          'headerType': 'NONE',
          'bodyText': 'Hello {{1}}, please check your updated schedule.',
          'bodyExampleValues': ['Ahilesh'],
        },
      ];

  @override
  Future<CrmContactsPage> crmContactsPage({
    String? search,
    String? category,
    int limit = 200,
    int offset = 0,
  }) async =>
      CrmContactsPage(
        items: offset == 0 ? contacts : const [],
        total: contacts.length,
      );

  @override
  Future<List<Map<String, dynamic>>> crmContacts({
    String? search,
    String? category,
    int limit = 300,
  }) async =>
      contacts;

  @override
  Future<List<Map<String, dynamic>>> campaignEmployees() async =>
      staffForCampaign;

  @override
  Future<Map<String, dynamic>> recordCrmConsent(
    String contactId, {
    String consentStatus = 'Opted In',
    String source = 'Mobile CRM Broadcast',
  }) async =>
      {'id': contactId, 'consentStatus': consentStatus};

  @override
  Future<Map<String, dynamic>> createCrmBroadcast(
    Map<String, dynamic> payload,
  ) async =>
      {
        'success': true,
        'data': {'id': 'bc-test-1'},
      };

  @override
  Future<Map<String, dynamic>> updateCrmBroadcastStatus(
    String id,
    String status,
  ) async =>
      {'success': true};

  @override
  Future<Map<String, dynamic>> sendCrmTemplate(
    Map<String, dynamic> payload,
  ) async {
    sentCampaignMessages.add(Map<String, dynamic>.from(payload));
    return {
      'success': true,
      'data': {'id': 'msg-${sentCampaignMessages.length}', 'status': 'sent'},
    };
  }

  // Dashboard minimal stubs
  @override
  Future<Map<String, dynamic>> shiftStatus(
    String employeeId, {
    bool forceRefresh = false,
  }) async =>
      const {
        'state': 'NOT_CHECKED_IN',
        'canCheckIn': true,
        'canCheckOut': false,
        'shiftStartDisplay': '09:30 AM',
        'shiftEndDisplay': '06:30 PM',
        'assignedShift': {'shiftName': 'General Shift'},
      };

  @override
  Future<Map<String, dynamic>> leaveBalances(
    String employeeId, {
    bool forceRefresh = false,
  }) async =>
      const {'totalPaidRemaining': 12};

  @override
  Future<List<Map<String, dynamic>>> leaves({String? employeeId}) async =>
      const [];

  @override
  Future<List<Map<String, dynamic>>> tasks() async => const [];

  @override
  Future<List<Map<String, dynamic>>> attendanceRecordsForOvertime() async =>
      const [];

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
        employees: const <Map<String, dynamic>>[],
        shifts: const <Map<String, dynamic>>[],
        shiftAssignments: const <Map<String, dynamic>>[],
        departmentOtPolicies: const <Map<String, dynamic>>[],
        employeeOtPolicies: const <Map<String, dynamic>>[],
        overtimePolicy: null,
        payrollConfig: null,
        settingsOtRequests: const <Map<String, dynamic>>[],
      );
}

void main() {
  const employee = AppUser(
    id: 'u-emp-1',
    employeeId: 'VRM-021',
    name: 'Ahilesh K',
    email: 'ahilesh@businz.com',
    role: 'Employee',
    department: 'DEVELOPER',
    designation: 'JUNIOR',
  );

  const hrUser = AppUser(
    id: 'u-hr-1',
    employeeId: 'VRM-002',
    name: 'Divya HR',
    email: 'divya@businz.com',
    role: 'HR',
    department: 'HR',
    designation: 'HR MANAGER',
  );

  const ceoUser = AppUser(
    id: 'u-ceo-1',
    employeeId: 'VRM-001',
    name: 'Arun CEO',
    email: 'ceo@businz.com',
    role: 'CEO',
    department: 'EXECUTIVE',
    designation: 'CEO',
  );

  group('Feature 1: Month-wise Attendance Log + Face Attendance Photos', () {
    testWidgets(
      'filters logs strictly by month and displays both Punch In & Punch Out photos on tap',
      (tester) async {
        final now = DateTime.now();
        final currentMonthDate = DateTime(now.year, now.month, 3);
        final prevMonthDate = DateTime(now.year, now.month - 1, 28);
        final curIso = DateFormat('yyyy-MM-dd').format(currentMonthDate);
        final prevIso = DateFormat('yyyy-MM-dd').format(prevMonthDate);
        final curDisplay = DateFormat('dd MMM yyyy').format(currentMonthDate);
        final prevDisplay = DateFormat('dd MMM yyyy').format(prevMonthDate);

        final repo = _FeatureStubRepo(
          attendanceRows: [
            {
              'id': 'att-cur-1',
              'employeeId': 'VRM-021',
              'employeeName': 'Ahilesh K',
              'date': curIso,
              'checkIn': '10:07',
              'checkOut': '19:20',
              'status': 'Present',
              'method': 'Face Recognition',
              'location': 'Kathirvedu, Chennai',
            },
            {
              'id': 'att-prev-1',
              'employeeId': 'VRM-021',
              'employeeName': 'Ahilesh K',
              'date': prevIso,
              'checkIn': '09:30',
              'checkOut': '18:30',
              'status': 'Late',
              'method': 'Face Recognition',
              'location': 'Head Office',
            },
          ],
          photosById: const {
            'att-cur-1': (
              checkInPhoto: _testPngDataUri,
              checkOutPhoto: _testPngDataUri,
            ),
          },
        );

        await tester.pumpWidget(
          ProviderScope(
            overrides: [
              authControllerProvider.overrideWith(() => _StaticAuth(employee)),
              hrmsRepositoryProvider.overrideWithValue(repo),
            ],
            child: const MaterialApp(
              home: Scaffold(body: AttendanceLogScreen()),
            ),
          ),
        );
        await tester.pumpAndSettle();

        // Month selector defaults to current month & hides previous month rows
        expect(find.text(DateFormat('MMMM yyyy').format(now)), findsOneWidget);
        expect(find.text(curDisplay), findsOneWidget);
        expect(find.text(prevDisplay), findsNothing);

        // 12-hour formatted times + Face Photos chip
        expect(find.text('10:07 AM'), findsOneWidget);
        expect(find.text('07:20 PM'), findsOneWidget);
        expect(find.text('Photos'), findsOneWidget);

        // Tap current month card -> opens detail sheet and lazily loads Punch In + Out photos
        await tester.tap(find.text(curDisplay));
        await tester.pumpAndSettle();

        expect(repo.fetchedPhotoIds, contains('att-cur-1'));
        expect(find.text('Face Attendance Photos'), findsOneWidget);
        expect(find.text('Punch In Photo'), findsOneWidget);
        expect(find.text('Punch Out Photo'), findsOneWidget);

        // Close bottom sheet and switch to previous month via '<' chevron
        Navigator.of(tester.element(find.text('Face Attendance Photos'))).pop();
        await tester.pumpAndSettle();

        await tester.tap(find.byIcon(Icons.chevron_left_rounded));
        await tester.pumpAndSettle();

        expect(
          find.text(DateFormat('MMMM yyyy').format(prevMonthDate)),
          findsOneWidget,
        );
        expect(find.text(prevDisplay), findsOneWidget);
        expect(find.text(curDisplay), findsNothing);
      },
    );
  });

  group('Feature 2: New Campaign — Select Employees + Select All -> Template -> Send',
      () {
    testWidgets(
      'places Employee selection & Select All before Template and sends to all selected employees',
      (tester) async {
        final repo = _FeatureStubRepo(
          staffForCampaign: const [
            {
              'id': 'emp-1',
              'name': 'Ahilesh K',
              'phone': '+91 98765 00001',
              'department': 'DEVELOPER',
              'designation': 'JUNIOR',
            },
            {
              'id': 'emp-2',
              'name': 'Velmurugan M',
              'phone': '+91 98765 00002',
              'department': 'ACCOUNTS',
              'designation': 'SENIOR',
            },
          ],
          contacts: const [
            {
              'id': 'ct-1',
              'name': 'Suresh Client',
              'phone': '+91 98765 99999',
              'companyName': 'Apex Solar',
            },
          ],
        );

        await tester.pumpWidget(
          ProviderScope(
            overrides: [
              authControllerProvider.overrideWith(() => _StaticAuth(hrUser)),
              hrmsRepositoryProvider.overrideWithValue(repo),
            ],
            child: const MaterialApp(
              home: WhatsAppCampaignBuilderScreen(),
            ),
          ),
        );
        await tester.pumpAndSettle();

        // Step 1 (Select Employees & Recipients) renders BEFORE Step 2 (Select Template & Details)
        final step1Finder = find.textContaining('Select Employees & Recipients');
        final step2Finder = find.text('Select Template & Details');
        expect(step1Finder, findsOneWidget);

        // Filter to Employees only
        await tester.tap(find.widgetWithText(FilterChip, 'Employees'));
        await tester.pumpAndSettle();

        // Tap prominent Select All (2) button
        expect(find.text('Select All (2)'), findsOneWidget);
        await tester.tap(find.text('Select All (2)'));
        await tester.pumpAndSettle();

        // Button updates to Clear Visible & sticky CTA reflects 2 selected
        expect(find.text('Clear Visible'), findsOneWidget);
        expect(find.text('Send Bulk (2)'), findsOneWidget);

        // Scroll down to verify Step 2 Template card sits below Step 1
        final step1Y = tester.getTopLeft(step1Finder).dy;
        await tester.scrollUntilVisible(
          step2Finder,
          240,
          scrollable: find.byType(Scrollable).first,
        );
        await tester.pumpAndSettle();
        expect(step2Finder, findsOneWidget);
        expect(step1Y, lessThan(tester.getTopLeft(step2Finder).dy + 300));

        // Send Bulk to both selected employees
        await tester.tap(find.text('Send Bulk (2)'));
        await tester.pumpAndSettle();

        expect(find.text('Send broadcast campaign?'), findsOneWidget);
        await tester.tap(find.text('Confirm send'));
        await tester.pumpAndSettle();

        expect(repo.sentCampaignMessages, hasLength(2));
        final names = repo.sentCampaignMessages
            .map((m) => m['recipientName'].toString())
            .toSet();
        expect(names, containsAll(['Ahilesh K', 'Velmurugan M']));
      },
    );
  });

  group('Feature 3: Customizable Home Quick Actions (+ Add Modules)', () {
    testWidgets(
      'Employee can add authorized modules via + Add picker and persist selection',
      (tester) async {
        final store = _InMemoryStore();
        final repo = _FeatureStubRepo();
        final matrix = PermissionMatrix.fallback('Employee');

        await tester.pumpWidget(
          ProviderScope(
            overrides: [
              secureStoreProvider.overrideWithValue(store),
              authControllerProvider.overrideWith(() => _StaticAuth(employee)),
              hrmsRepositoryProvider.overrideWithValue(repo),
              permissionProvider.overrideWith((_) async => matrix),
              unreadNotificationCountProvider.overrideWith((_) async => 0),
            ],
            child: MaterialApp(
              home: Scaffold(
                body: DashboardScreen(onNavigateTab: (_) {}),
              ),
            ),
          ),
        );
        await tester.pumpAndSettle();

        // Home Quick Actions shows + Add and never shows View All
        expect(find.text('Quick Actions'), findsOneWidget);
        expect(find.text('+ Add'), findsOneWidget);
        expect(find.text('View All ›'), findsNothing);
        expect(find.text('Holidays'), findsNothing);

        // Open Customize Quick Actions modal sheet
        await tester.tap(find.text('+ Add'));
        await tester.pumpAndSettle();

        expect(find.text('Customize Quick Actions'), findsOneWidget);
        expect(find.textContaining('Select modules to show on Home'), findsNothing);
        expect(find.text('My Overtime'), findsNothing);
        expect(find.textContaining('Your daily overtime hours'), findsNothing);
        // Employee must NOT see admin-only modules in picker
        expect(find.text('Approvals Center'), findsNothing);
        expect(find.text('Payment Disbursement'), findsNothing);

        // Select Holidays module and save
        final sheetList = find.byType(ListView).last;
        await tester.drag(sheetList, const Offset(0, -320));
        await tester.pumpAndSettle();
        final holidaysOption = find.text('Holidays');
        await tester.ensureVisible(holidaysOption);
        await tester.pumpAndSettle();
        expect(holidaysOption, findsOneWidget);
        await tester.tap(holidaysOption);
        await tester.pumpAndSettle();

        await tester.tap(find.textContaining('Save Quick Actions'));
        await tester.pumpAndSettle();

        // Holidays tile now appears directly inside Home Quick Actions
        expect(find.text('Holidays'), findsOneWidget);
        // Selection persisted in SecureSessionStore
        expect(
          store.values.values.any((raw) => raw.contains('"holidays"')),
          isTrue,
        );
      },
    );

    test('CEO available Quick Action modules strictly exclude Face Attendance', () {
      final ceoMatrix = PermissionMatrix.fallback('CEO');
      final ceoModules = availableQuickActionModules(ceoUser, ceoMatrix);
      final keys = ceoModules.map((m) => m.key).toSet();
      expect(keys, isNot(contains('face_attendance')));
      expect(keys, isNot(contains('attendance')));
      expect(keys, contains('approvals'));
      expect(keys, contains('reports'));
    });
  });
}
