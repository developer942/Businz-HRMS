import 'package:businz_hrms_mobile/app/providers.dart';
import 'package:businz_hrms_mobile/core/models/app_user.dart';
import 'package:businz_hrms_mobile/core/models/permission_matrix.dart';
import 'package:businz_hrms_mobile/core/theme/app_theme.dart';
import 'package:businz_hrms_mobile/core/widgets/businz_design_system.dart';
import 'package:businz_hrms_mobile/features/auth/application/auth_controller.dart';
import 'package:businz_hrms_mobile/features/auth/data/auth_repository.dart';
import 'package:businz_hrms_mobile/features/chatbot/application/chatbot_engine.dart';
import 'package:businz_hrms_mobile/features/chatbot/presentation/chatbot_screen.dart';
import 'package:businz_hrms_mobile/features/shared/data/hrms_repository.dart';
import 'package:businz_hrms_mobile/features/shell/presentation/home_shell.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

class _StubAuthRepo implements AuthRepository {
  _StubAuthRepo(this._user);
  final AppUser _user;

  @override
  Future<AppUser?> restore() async => _user;

  @override
  Future<AppUser> login(String identifier, String password) async => _user;

  @override
  Future<Map<String, dynamic>> otpConfig() async =>
      const {'emailOtpEnabled': true};

  @override
  Future<({int expiresInSeconds, int resendCooldownSeconds})> requestEmailOtp(
          String email) async =>
      (expiresInSeconds: 300, resendCooldownSeconds: 30);

  @override
  Future<AppUser> verifyEmailOtp(String email, String otp) async => _user;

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

class _ChatStubRepo implements HrmsRepository {
  final List<String> generatedPrompts = [];
  final List<String?> generatedFacts = [];

  @override
  dynamic noSuchMethod(Invocation invocation) =>
      Future.value(<Map<String, dynamic>>[]);

  @override
  Future<List<Map<String, dynamic>>> employees({
    bool activeOnly = false,
    bool forceRefresh = false,
  }) async =>
      [
        // CEO should be excluded by excludeCeoEmployees
        {
          'id': 'u-ceo',
          'employeeId': 'VRM-001',
          'name': 'Velmurugan M',
          'role': 'CEO',
          'department': 'Management',
          'status': 'Active',
        },
        // Present on time (matched by employeeId code)
        {
          'id': 'u-emp-1',
          'employeeId': 'VRM-027',
          'name': 'Ahilesh K',
          'role': 'Employee',
          'department': 'DEVELOPER',
          'status': 'Active',
        },
        // Late (matched by UUID)
        {
          'id': 'u-emp-2',
          'employeeId': 'VRM-013',
          'name': 'Arun Boopathi M',
          'role': 'Employee',
          'department': 'SALES',
          'status': 'Active',
        },
        // No punch row today -> must be detected as Absent
        {
          'id': 'u-emp-3',
          'employeeId': 'VRM-004',
          'name': 'Parasakthi M',
          'role': 'Employee',
          'department': 'Production',
          'status': 'Active',
        },
        // No punch row today -> must be detected as Absent
        {
          'id': 'u-emp-4',
          'employeeId': 'VRM-010',
          'name': 'Pavithra Ravi',
          'role': 'HR',
          'department': 'HR',
          'status': 'Active',
        },
      ];

  @override
  Future<List<Map<String, dynamic>>> fetchAttendanceRange({
    required String fromIso,
    required String toIso,
    bool descending = false,
    int limit = 4000,
  }) async =>
      [
        {
          'employee_id': 'VRM-027',
          'date': fromIso,
          'status': 'present',
          'check_in': '09:30:00',
        },
        {
          'employee_id': 'u-emp-2',
          'date': fromIso,
          'status': 'late',
          'late_status': 'Late',
          'check_in': '10:22:00',
        },
      ];

  @override
  Future<List<Map<String, dynamic>>> leaves({String? employeeId}) async => [
        {
          'id': 'lv-1',
          'employee_id': 'VRM-027',
          'employee_name': 'Ahilesh K',
          'leave_type': 'Casual Leave',
          'start_date': '2026-12-15',
          'end_date': '2026-12-16',
          'status': 'Pending',
        },
      ];

  @override
  Future<List<Map<String, dynamic>>> fieldAllowanceRequests() async => [
        {
          'id': 'fa-1',
          'employee_name': 'Arun Boopathi M',
          'amount': 1250,
          'status': 'Pending',
        },
      ];

  @override
  Future<List<Map<String, dynamic>>> pettyCashRequests() async => [
        {
          'id': 'pc-1',
          'employee_name': 'Vaishnavi V',
          'amount': 5000,
          'status': 'Pending CEO Approval',
        },
      ];

  @override
  Future<List<Map<String, dynamic>>> loanRecords() async => [];

  @override
  Future<List<Map<String, dynamic>>> tasks() async => [
        {
          'id': 't-1',
          'title': 'Complete GST Reconciliation',
          'assigned_to_name': 'Ajith R',
          'due_date': '2025-01-10',
          'overall_status': 'OPEN',
        },
        {
          'id': 't-2',
          'title': 'Prepare Monthly MIS',
          'assigned_to_name': 'Pavithra Ravi',
          'due_date': '2029-12-30',
          'overall_status': 'COMPLETED',
        },
      ];

  @override
  Future<List<Map<String, dynamic>>> payrollRecords({
    String? employeeId,
    int? month,
    int? year,
  }) async =>
      [
        {
          'id': 'pay-1',
          'employee_name': 'Ahilesh K',
          'employee_id': 'VRM-027',
          'net_salary': 45000,
          'status': 'Processed',
        },
        {
          'id': 'pay-2',
          'employee_name': 'Arun Boopathi M',
          'employee_id': 'VRM-013',
          'net_salary': 38000,
          'status': 'Processed',
        },
      ];

  @override
  Future<Map<String, dynamic>> aiStatus() async => {
        'success': true,
        'data': {'isConfigured': true, 'hasKey': true},
      };

  @override
  Future<Map<String, dynamic>> aiGenerate({
    required String prompt,
    String? verifiedFacts,
    String? language,
    List<Map<String, String>> history = const [],
  }) async {
    generatedPrompts.add(prompt);
    generatedFacts.add(verifiedFacts);
    return {
      'success': true,
      'data': {
        'text': 'Gemini reply for: $prompt',
        'modelUsed': 'gemini-3.5-flash-lite',
      },
    };
  }

  @override
  Future<Map<String, dynamic>> attendanceSummary() async => const {
        'totalEmployees': 4,
        'presentCount': 1,
        'lateCount': 1,
        'absentCount': 2,
        'onDutyCount': 0,
      };

  @override
  Future<Map<String, dynamic>> shiftStatus(String employeeId) async => const {
        'shiftName': 'General Shift',
        'canCheckIn': true,
        'canCheckOut': false,
      };

  @override
  Future<Map<String, dynamic>> leaveBalances(String employeeId) async => const {
        'casual': {'remaining': 8, 'total': 12},
      };

  @override
  Future<Map<String, dynamic>> notificationFeed({
    int limit = 50,
    int offset = 0,
  }) async =>
      const {'data': [], 'meta': {'unread': 0}};

  @override
  Future<Map<String, dynamic>> companyInfo() async => const {};
}

const _ceoUser = AppUser(
  id: 'u-ceo',
  employeeId: 'VRM-001',
  name: 'Velmurugan M',
  email: 'ceo@vrmstructures.in',
  role: 'CEO',
  department: 'Management',
  designation: 'CEO',
);

const _hrUser = AppUser(
  id: 'u-hr',
  employeeId: 'VRM-010',
  name: 'Pavithra Ravi',
  email: 'hr@vrmstructures.in',
  role: 'HR',
  department: 'HR',
  designation: 'HR Manager',
);

const _employeeUser = AppUser(
  id: 'u-emp',
  employeeId: 'VRM-027',
  name: 'Ahilesh K',
  email: 'emp@vrmstructures.in',
  role: 'Employee',
  department: 'DEVELOPER',
  designation: 'Developer',
);

Future<void> _setPhone(WidgetTester tester) async {
  tester.view.physicalSize = const Size(390, 844);
  tester.view.devicePixelRatio = 1.0;
  addTearDown(() {
    tester.view.resetPhysicalSize();
    tester.view.resetDevicePixelRatio();
  });
}

void main() {
  group('ChatBotEngine intent detection & live HRMS computation', () {
    test('detects English, Tanglish, Tamil intents and employee codes', () {
      expect(
        ChatBotEngine.detectQuery('today absent').intent,
        'GET_ABSENT_EMPLOYEES',
      );
      expect(
        ChatBotEngine.detectQuery('inniku absent yaru?').intent,
        'GET_ABSENT_EMPLOYEES',
      );
      expect(
        ChatBotEngine.detectQuery('inniku absent yaru?').language,
        'tanglish',
      );
      expect(
        ChatBotEngine.detectQuery('Who is late today?').intent,
        'GET_LATE_EMPLOYEES',
      );
      expect(
        ChatBotEngine.detectQuery('Show overdue tasks').intent,
        'GET_OVERDUE_TASKS',
      );
      expect(
        ChatBotEngine.detectQuery('Total employees evlo peru?').intent,
        'GET_EMPLOYEE_COUNT',
      );
      expect(
        ChatBotEngine.detectQuery('Pending approvals').intent,
        'GET_PENDING_APPROVALS',
      );
      expect(
        ChatBotEngine.detectQuery('Payroll summary').intent,
        'GET_PAYROLL',
      );
      final emp = ChatBotEngine.detectQuery('Find VRM-010 details');
      expect(emp.intent, 'GET_EMPLOYEE_LIST');
      expect(emp.entities['employeeId'], 'VRM-010');
      expect(
        ChatBotEngine.detectQuery('Write a Diwali holiday greeting').intent,
        'GENERAL_AI',
      );
    });

    test('computes live absent, late, approvals, tasks, and payroll accurately',
        () async {
      final repo = _ChatStubRepo();

      final absentReply = await ChatBotEngine.processQuery(
        prompt: 'Today absent',
        repository: repo,
        history: const [],
      );
      expect(absentReply.payload?.items.map((e) => e.title), [
        'Parasakthi M',
        'Pavithra Ravi',
      ]);
      expect(
        absentReply.payload?.metrics
            .firstWhere((m) => m.label == 'Absent')
            .value,
        '2',
      );
      expect(
        absentReply.payload?.metrics
            .firstWhere((m) => m.label == 'Total Staff')
            .value,
        '4',
      );

      final lateReply = await ChatBotEngine.processQuery(
        prompt: 'Who is late today?',
        repository: repo,
        history: const [],
      );
      expect(lateReply.payload?.items.map((e) => e.title), ['Arun Boopathi M']);

      final approvalsReply = await ChatBotEngine.processQuery(
        prompt: 'Pending approvals',
        repository: repo,
        history: const [],
      );
      expect(approvalsReply.payload?.items.length, 3);

      final overdueReply = await ChatBotEngine.processQuery(
        prompt: 'Show overdue tasks',
        repository: repo,
        history: const [],
      );
      expect(
        overdueReply.payload?.items.map((e) => e.title),
        ['Complete GST Reconciliation'],
      );
    });
  });

  group('CEO-only Mobile Chat Bot Bottom Tab & Functionality', () {
    testWidgets(
      'CEO bottom bar has exact 5 tabs and Chat Bot renders clean live UI',
      (tester) async {
        await _setPhone(tester);
        final repo = _ChatStubRepo();
        await tester.pumpWidget(
          ProviderScope(
            overrides: [
              authRepositoryProvider.overrideWithValue(_StubAuthRepo(_ceoUser)),
              hrmsRepositoryProvider.overrideWithValue(repo),
              permissionProvider
                  .overrideWith((_) async => PermissionMatrix.fallback('CEO')),
              unreadNotificationCountProvider.overrideWith((_) async => 0),
            ],
            child: MaterialApp(
              theme: AppTheme.dark(),
              home: const HomeShell(),
            ),
          ),
        );
        await tester.pumpAndSettle();

        final nav = find.byType(BusinzFloatingNavigation);
        expect(nav, findsOneWidget);
        final labels = ['Home', 'Tasks', 'Chat Bot', 'Reports', 'More'];
        final xs = <double>[];
        for (final label in labels) {
          final item = find.descendant(of: nav, matching: find.text(label));
          expect(item, findsOneWidget);
          xs.add(tester.getCenter(item).dx);
        }
        // Verify strict left-to-right order: Home < Tasks < Chat Bot < Reports < More
        for (var i = 0; i < xs.length - 1; i++) {
          expect(xs[i], lessThan(xs[i + 1]));
        }
        expect(
          find.descendant(of: nav, matching: find.text('Attendance')),
          findsNothing,
        );

        // Tap Chat Bot tab -> clean Welcome Hub appears
        await tester.tap(
          find.descendant(of: nav, matching: find.text('Chat Bot')),
        );
        await tester.pumpAndSettle();

        expect(find.text('BUSINZ Chat Bot'), findsWidgets);
        expect(find.text('Executive Assistant'), findsOneWidget);
        expect(find.text('Quick Executive Queries'), findsOneWidget);

        // Verify composer sits cleanly ~10px above the floating bottom dock (no dead gap)
        final composerFinder = find.byKey(const Key('chatbot-composer-bar'));
        expect(composerFinder, findsOneWidget);
        final composerRectClosed = tester.getRect(composerFinder);
        final navRect = tester.getRect(nav);
        final gapAboveDock = navRect.top - composerRectClosed.bottom;
        expect(gapAboveDock, greaterThanOrEqualTo(6));
        expect(gapAboveDock, lessThanOrEqualTo(18));
        // Compact single-line composer height (<= 56px)
        expect(composerRectClosed.height, lessThanOrEqualTo(56));

        // Simulate keyboard opening (300px tall) -> dock hides & composer hugs keyboard (~10px gap)
        tester.view.viewInsets = const FakeViewPadding(bottom: 300);
        addTearDown(() => tester.view.resetViewInsets());
        await tester.pumpAndSettle();
        expect(find.byType(BusinzFloatingNavigation), findsNothing);
        final composerRectKeyboard = tester.getRect(composerFinder);
        final gapAboveKeyboard = (844.0 - 300.0) - composerRectKeyboard.bottom;
        expect(gapAboveKeyboard, greaterThanOrEqualTo(6));
        expect(gapAboveKeyboard, lessThanOrEqualTo(18));

        // Close keyboard before continuing interaction
        tester.view.resetViewInsets();
        await tester.pumpAndSettle();

        // Tap 'Today Absent' quick tile -> live unpunched absent list rendered
        await tester.tap(find.text('Today Absent'));
        await tester.pumpAndSettle();

        expect(find.text('Live HRMS Connected'), findsOneWidget);
        expect(find.text('Parasakthi M'), findsOneWidget);
        expect(find.text('Pavithra Ravi'), findsOneWidget);

        // Send a free-form AI prompt via composer -> passes live facts to Gemini
        await tester.enterText(
          find.byKey(const Key('chatbot-input-field')),
          'Give me a motivation quote for the team',
        );
        await tester.pump();
        await tester.tap(find.byKey(const Key('chatbot-send-btn')));
        await tester.pumpAndSettle();

        expect(
          repo.generatedPrompts,
          contains('Give me a motivation quote for the team'),
        );
        expect(repo.generatedFacts.last, contains('Parasakthi M'));
        expect(
          find.text('Gemini reply for: Give me a motivation quote for the team'),
          findsOneWidget,
        );

        // Tap New Chat -> returns cleanly to Welcome Hub
        await tester.tap(find.byKey(const Key('chatbot-reset-btn')));
        await tester.pumpAndSettle();
        expect(find.text('Quick Executive Queries'), findsOneWidget);
      },
    );

    testWidgets('HR and Employee bottom bars do NOT show Chat Bot tab',
        (tester) async {
      await _setPhone(tester);
      for (final nonCeo in [_hrUser, _employeeUser]) {
        await tester.pumpWidget(
          ProviderScope(
            overrides: [
              authRepositoryProvider.overrideWithValue(_StubAuthRepo(nonCeo)),
              hrmsRepositoryProvider.overrideWithValue(_ChatStubRepo()),
              permissionProvider.overrideWith(
                (_) async => PermissionMatrix.fallback(nonCeo.role),
              ),
              unreadNotificationCountProvider.overrideWith((_) async => 0),
            ],
            child: MaterialApp(
              theme: AppTheme.dark(),
              home: const HomeShell(),
            ),
          ),
        );
        await tester.pumpAndSettle();
        final nav = find.byType(BusinzFloatingNavigation);
        expect(
          find.descendant(of: nav, matching: find.text('Chat Bot')),
          findsNothing,
        );
        expect(
          find.descendant(of: nav, matching: find.text('Attendance')),
          findsOneWidget,
        );
      }
    });

    testWidgets('ChatBotScreen restricts non-CEO users directly',
        (tester) async {
      await _setPhone(tester);
      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            authRepositoryProvider.overrideWithValue(_StubAuthRepo(_hrUser)),
            hrmsRepositoryProvider.overrideWithValue(_ChatStubRepo()),
          ],
          child: MaterialApp(
            theme: AppTheme.dark(),
            home: const Scaffold(body: ChatBotScreen()),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('Executive Access Only'), findsOneWidget);
    });
  });
}
