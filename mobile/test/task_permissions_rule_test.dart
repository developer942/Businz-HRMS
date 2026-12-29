import 'dart:convert';

import 'package:businz_hrms_mobile/app/providers.dart';
import 'package:businz_hrms_mobile/core/models/app_user.dart';
import 'package:businz_hrms_mobile/core/network/api_client.dart';
import 'package:businz_hrms_mobile/core/storage/secure_session_store.dart';
import 'package:businz_hrms_mobile/features/auth/application/auth_controller.dart';
import 'package:businz_hrms_mobile/features/shared/data/hrms_repository.dart';
import 'package:businz_hrms_mobile/features/tasks/presentation/tasks_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

class _MemSessionStore implements SecureSessionStore {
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

class _FixedAuth extends AuthController {
  _FixedAuth(this._user);
  final AppUser _user;
  @override
  Future<AppUser?> build() async => _user;
}

const _ceo = AppUser(
  id: 'u-ceo',
  employeeId: 'TA-001',
  name: 'Alpha CEO',
  email: 'ceo@testa.local',
  role: 'CEO',
  department: 'Executive',
  designation: 'Chief Executive Officer',
  companyId: 'qa-test-a',
);

const _hr = AppUser(
  id: 'u-hr',
  employeeId: 'TA-002',
  name: 'Alpha HR',
  email: 'hr@testa.local',
  role: 'HR Manager',
  department: 'HR',
  designation: 'HR Manager',
  companyId: 'qa-test-a',
);

const _worker = AppUser(
  id: 'u-worker',
  employeeId: 'TA-005',
  name: 'Alpha Worker',
  email: 'emp@testa.local',
  role: 'Employee',
  department: 'QA Engineering',
  designation: 'Software Engineer',
  companyId: 'qa-test-a',
);

Map<String, dynamic> _sampleTask({String status = 'UNDER REVIEW', int progress = 85}) => {
      'id': 'tsk-rule-1',
      'taskNumber': 'TSK-101',
      'title': 'Prepare Client Quotation',
      'description': 'Prepare final pricing sheet',
      'priority': 'Medium',
      'dueDate': '2026-12-31',
      'department': 'QA Engineering',
      'overallStatus': status,
      'overallProgress': progress,
      'assignedBy': 'TA-001',
      'assignedByName': 'Alpha CEO',
      'responsiblePersonId': 'TA-005',
      'responsiblePersonName': 'Alpha Worker',
      'assignees': [
        {
          'employeeId': 'TA-005',
          'employeeName': 'Alpha Worker',
          'individualStatus': status == 'UNDER REVIEW' ? 'Under Review' : 'In Process',
          'progressPercentage': progress,
        }
      ],
    };

Widget _mount({required AppUser user, required Map<String, dynamic> task}) {
  final mockClient = MockClient((req) async {
    if (req.url.path.endsWith('/data-gateway/proxy')) {
      return http.Response(jsonEncode({'data': [task]}), 200);
    }
    return http.Response(jsonEncode({'data': []}), 200);
  });
  final repo = HrmsRepository(ApiClient(sessionStore: _MemSessionStore(), httpClient: mockClient));
  return ProviderScope(
    overrides: [
      authControllerProvider.overrideWith(() => _FixedAuth(user)),
      hrmsRepositoryProvider.overrideWithValue(repo),
    ],
    child: const MaterialApp(home: Scaffold(body: TasksScreen())),
  );
}

void main() {
  group('Mobile Task Permission Rules (All Roles including CEO & HR)', () {
    testWidgets('Rule 1: Assigned Employee sees Update Status, Daily Report & Add File, never Edit Task',
        (tester) async {
      await tester.pumpWidget(_mount(user: _worker, task: _sampleTask(status: 'IN PROGRESS', progress: 40)));
      await tester.pumpAndSettle();

      await tester.tap(find.text('Prepare Client Quotation'));
      await tester.pumpAndSettle();

      await tester.drag(find.byType(ListView).last, const Offset(0, -500));
      await tester.pumpAndSettle();

      expect(find.text('Update Status'), findsOneWidget);
      expect(find.text('Daily Report'), findsOneWidget);
      expect(find.text('Add File'), findsOneWidget);
      expect(find.text('Edit Task'), findsNothing);
      expect(find.text('Reopen Task'), findsNothing);
      expect(find.text('Approve & Close'), findsNothing);
    });

    testWidgets('Rule 2: Assigner (CEO) can view progress & Edit Task, but sees NO status/progress/reopen/approve controls',
        (tester) async {
      await tester.pumpWidget(_mount(user: _ceo, task: _sampleTask(status: 'UNDER REVIEW', progress: 85)));
      await tester.pumpAndSettle();

      await tester.tap(find.text('Prepare Client Quotation'));
      await tester.pumpAndSettle();

      expect(find.text('Edit Task'), findsOneWidget);
      expect(find.text('85%'), findsAtLeastNWidgets(1));
      expect(find.text('Reopen'), findsNothing);
      expect(find.text('Reopen Task'), findsNothing);
      expect(find.text('Approve & Close'), findsNothing);

      await tester.drag(find.byType(ListView).last, const Offset(0, -500));
      await tester.pumpAndSettle();

      expect(find.text('Update Status'), findsNothing);
      expect(find.text('Daily Report'), findsNothing);
      expect(find.text('Add File'), findsNothing);
    });

    testWidgets('Rule 3: Other user (HR neither assigner nor assignee) is strictly read-only',
        (tester) async {
      await tester.pumpWidget(_mount(user: _hr, task: _sampleTask(status: 'UNDER REVIEW', progress: 85)));
      await tester.pumpAndSettle();

      await tester.tap(find.text('Prepare Client Quotation'));
      await tester.pumpAndSettle();

      expect(find.text('85%'), findsAtLeastNWidgets(1));
      expect(find.text('Edit Task'), findsNothing);
      expect(find.text('Reopen'), findsNothing);
      expect(find.text('Reopen Task'), findsNothing);
      expect(find.text('Approve & Close'), findsNothing);

      await tester.drag(find.byType(ListView).last, const Offset(0, -500));
      await tester.pumpAndSettle();

      expect(find.text('Update Status'), findsNothing);
      expect(find.text('Daily Report'), findsNothing);
      expect(find.text('Add File'), findsNothing);
      expect(find.text('Add a quick comment…'), findsNothing);
    });
  });

  group('My Tasks vs Assigned Tasks separation (Web & Mobile parity)', () {
    Widget mountMany({
      required AppUser user,
      required List<Map<String, dynamic>> tasks,
      List<Map<String, dynamic>> assignableDirectory = const [],
    }) {
      final mockClient = MockClient((req) async {
        if (req.url.path.endsWith('/data-gateway/proxy')) {
          return http.Response(jsonEncode({'data': tasks}), 200);
        }
        if (req.url.path.endsWith('/employees/assignable-directory')) {
          return http.Response(
            jsonEncode({'success': true, 'data': assignableDirectory}),
            200,
          );
        }
        return http.Response(jsonEncode({'data': []}), 200);
      });
      final repo = HrmsRepository(
        ApiClient(sessionStore: _MemSessionStore(), httpClient: mockClient),
      );
      return ProviderScope(
        key: ValueKey('scope-${user.employeeId}-${tasks.hashCode}'),
        overrides: [
          authControllerProvider.overrideWith(() => _FixedAuth(user)),
          hrmsRepositoryProvider.overrideWithValue(repo),
        ],
        child: const MaterialApp(home: Scaffold(body: TasksScreen())),
      );
    }

    testWidgets(
      'Employee My Tasks shows ONLY tasks assigned to me; tasks I assigned to others show ONLY under Assigned',
      (tester) async {
        final tasks = [
          // Assigned TO Alpha Worker (TA-005) by CEO
          {
            'id': 't-for-me',
            'taskNumber': 'TSK-201',
            'title': 'Task For Me',
            'priority': 'High',
            'overallStatus': 'OPEN',
            'overallProgress': 0,
            'assignedBy': 'TA-001',
            'assignedByName': 'Alpha CEO',
            'responsiblePersonId': 'TA-005',
            'responsiblePersonName': 'Alpha Worker',
            'assignees': [
              {'employeeId': 'TA-005', 'employeeName': 'Alpha Worker'},
            ],
          },
          // Assigned BY Alpha Worker (TA-005) TO Alpha HR (TA-002)
          {
            'id': 't-assigned-to-other',
            'taskNumber': 'TSK-202',
            'title': 'Task I Assigned To HR',
            'priority': 'Medium',
            'overallStatus': 'OPEN',
            'overallProgress': 0,
            'assignedBy': 'TA-005',
            'assignedById': 'TA-005',
            'assignedByName': 'Alpha Worker',
            'responsiblePersonId': 'TA-002',
            'responsiblePersonName': 'Alpha HR',
            'assignees': [
              {'employeeId': 'TA-002', 'employeeName': 'Alpha HR'},
            ],
          },
          // Stale responsiblePersonId = TA-005 but assignees = [TA-002] only
          {
            'id': 't-reassigned-stale-resp',
            'taskNumber': 'TSK-203',
            'title': 'Reassigned Away Task',
            'priority': 'Low',
            'overallStatus': 'OPEN',
            'overallProgress': 0,
            'assignedBy': 'TA-005',
            'assignedByName': 'Alpha Worker',
            'responsiblePersonId': 'TA-005',
            'responsiblePersonName': 'Alpha Worker',
            'assignees': [
              {'employeeId': 'TA-002', 'employeeName': 'Alpha HR'},
            ],
          },
        ];

        await tester.pumpWidget(mountMany(user: _worker, tasks: tasks));
        await tester.pumpAndSettle();

        // Default tab for employee is My Tasks
        expect(find.text('My Tasks (1)'), findsOneWidget);
        expect(find.text('Assigned (2)'), findsOneWidget);
        expect(find.text('Task For Me'), findsOneWidget);
        expect(find.text('Task I Assigned To HR'), findsNothing);
        expect(find.text('Reassigned Away Task'), findsNothing);

        // Switch to Assigned tab
        await tester.tap(find.text('Assigned (2)'));
        await tester.pumpAndSettle();
        expect(find.text('Task For Me'), findsNothing);
        expect(find.text('Task I Assigned To HR'), findsOneWidget);
        expect(find.text('Reassigned Away Task'), findsOneWidget);
      },
    );

    testWidgets(
      'CEO My Tasks excludes tasks CEO assigned to employees; legacy self-only task stays out of Assigned',
      (tester) async {
        final tasks = [
          // CEO assigned to Alpha Worker
          {
            'id': 't-ceo-to-emp',
            'taskNumber': 'TSK-101',
            'title': 'CEO Task For Worker',
            'priority': 'Medium',
            'overallStatus': 'IN PROGRESS',
            'overallProgress': 50,
            'assignedBy': 'Alpha CEO (CEO)',
            'assignedByName': 'Alpha CEO',
            'responsiblePersonId': 'TA-005',
            'responsiblePersonName': 'Alpha Worker',
            'assignees': [
              {'employeeId': 'TA-005', 'employeeName': 'Alpha Worker'},
            ],
          },
          // Legacy self-assigned CEO task (assignedBy CEO, assignee ONLY CEO)
          {
            'id': 't-ceo-self',
            'taskNumber': 'TSK-102',
            'title': 'Board Review Self Task',
            'priority': 'High',
            'overallStatus': 'OPEN',
            'overallProgress': 0,
            'assignedBy': 'Alpha CEO (CEO)',
            'assignedByName': 'Alpha CEO',
            'responsiblePersonId': 'TA-001',
            'responsiblePersonName': 'Alpha CEO',
            'assignees': [
              {'employeeId': 'TA-001', 'employeeName': 'Alpha CEO'},
            ],
          },
        ];

        await tester.pumpWidget(mountMany(user: _ceo, tasks: tasks));
        await tester.pumpAndSettle();

        expect(find.text('My Tasks (1)'), findsOneWidget);
        expect(find.text('Assigned (1)'), findsOneWidget);

        await tester.tap(find.text('My Tasks (1)'));
        await tester.pumpAndSettle();
        expect(find.text('Board Review Self Task'), findsOneWidget);
        expect(find.text('CEO Task For Worker'), findsNothing);

        await tester.tap(find.text('Assigned (1)'));
        await tester.pumpAndSettle();
        expect(find.text('CEO Task For Worker'), findsOneWidget);
        expect(find.text('Board Review Self Task'), findsNothing);
      },
    );

    testWidgets(
      'Mobile Assign Task picker loads colleagues from assignable-directory and hides self',
      (tester) async {
        final dir = [
          {
            'id': 'u-hr',
            'employeeId': 'TA-002',
            'firstName': 'Alpha',
            'lastName': 'HR',
            'department': 'QA Engineering',
            'designation': 'HR Manager',
            'status': 'Active',
          },
          {
            'id': 'u-worker',
            'employeeId': 'TA-005',
            'firstName': 'Alpha',
            'lastName': 'Worker',
            'department': 'QA Engineering',
            'designation': 'Software Engineer',
            'status': 'Active',
          },
        ];

        await tester.pumpWidget(
          mountMany(user: _worker, tasks: const [], assignableDirectory: dir),
        );
        await tester.pumpAndSettle();

        // Tap "+" (Assign Task) button
        await tester.tap(find.byIcon(Icons.add_rounded));
        await tester.pumpAndSettle();

        // Open Responsible employee picker
        await tester.tap(find.text('Search and select employee'));
        await tester.pumpAndSettle();

        // Colleague Alpha HR is visible; self (Alpha Worker) is excluded
        expect(find.text('Alpha HR'), findsOneWidget);
        expect(find.text('Alpha Worker'), findsNothing);
      },
    );
  });

  group('Team tab filtering & Mobile <-> Web Daily Reports parity', () {
    Widget mountWithCapture({
      required AppUser user,
      required List<Map<String, dynamic>> tasks,
      List<Map<String, dynamic>>? capturedPatches,
    }) {
      final mockClient = MockClient((req) async {
        if (req.url.path.endsWith('/data-gateway/proxy')) {
          final body = jsonDecode(req.body) as Map<String, dynamic>;
          final method = '${body['method'] ?? 'GET'}'.toUpperCase();
          if (method == 'PATCH') {
            capturedPatches?.add(body);
            return http.Response(jsonEncode({'data': [body['body']]}), 200);
          }
          return http.Response(jsonEncode({'data': tasks}), 200);
        }
        return http.Response(jsonEncode({'data': []}), 200);
      });
      final repo = HrmsRepository(
        ApiClient(sessionStore: _MemSessionStore(), httpClient: mockClient),
      );
      return ProviderScope(
        key: ValueKey('scope-${user.employeeId}-${tasks.hashCode}'),
        overrides: [
          authControllerProvider.overrideWith(() => _FixedAuth(user)),
          hrmsRepositoryProvider.overrideWithValue(repo),
        ],
        child: const MaterialApp(home: Scaffold(body: TasksScreen())),
      );
    }

    testWidgets(
      'Bug 1: Team tab shows ONLY multi-person / Team tasks and excludes single-person tasks (summa, TSK-101)',
      (tester) async {
        final tasks = [
          // Single-person task (like summa)
          {
            'id': 't-single-1',
            'taskNumber': 'TSK-2026-001',
            'title': 'summa',
            'assignmentType': 'Single',
            'priority': 'Medium',
            'overallStatus': 'COMPLETED',
            'overallProgress': 100,
            'assignedBy': 'TA-001',
            'assignedByName': 'Alpha CEO',
            'responsiblePersonId': 'TA-005',
            'responsiblePersonName': 'Alpha Worker',
            'assignees': [
              {'employeeId': 'TA-005', 'employeeName': 'Alpha Worker'},
            ],
          },
          // Another single-person task (TSK-101)
          {
            'id': 't-single-2',
            'taskNumber': 'TSK-101',
            'title': 'Single Client Quote',
            'priority': 'Medium',
            'overallStatus': 'IN PROGRESS',
            'overallProgress': 50,
            'assignedBy': 'TA-001',
            'assignedByName': 'Alpha CEO',
            'responsiblePersonId': 'TA-005',
            'responsiblePersonName': 'Alpha Worker',
            'assignees': [
              {'employeeId': 'TA-005', 'employeeName': 'Alpha Worker'},
            ],
          },
          // True multi-person Team task involving Alpha Worker
          {
            'id': 't-team-1',
            'taskNumber': 'TSK-2026-006',
            'title': 'Team Audit Rollout',
            'assignmentType': 'Team',
            'priority': 'High',
            'overallStatus': 'IN PROGRESS',
            'overallProgress': 35,
            'assignedBy': 'TA-001',
            'assignedByName': 'Alpha CEO',
            'responsiblePersonId': 'TA-005',
            'responsiblePersonName': 'Alpha Worker',
            'assignees': [
              {'employeeId': 'TA-005', 'employeeName': 'Alpha Worker'},
              {'employeeId': 'TA-002', 'employeeName': 'Alpha HR'},
            ],
          },
          // Another Team task NOT involving Alpha Worker (should be hidden from Employee Team tab)
          {
            'id': 't-team-other',
            'taskNumber': 'TSK-2026-007',
            'title': 'Other Team Task',
            'assignmentType': 'Team',
            'priority': 'Low',
            'overallStatus': 'OPEN',
            'overallProgress': 0,
            'assignedBy': 'TA-001',
            'assignedByName': 'Alpha CEO',
            'responsiblePersonId': 'TA-002',
            'responsiblePersonName': 'Alpha HR',
            'assignees': [
              {'employeeId': 'TA-002', 'employeeName': 'Alpha HR'},
              {'employeeId': 'TA-003', 'employeeName': 'Alpha Manager'},
            ],
          },
        ];

        await tester.pumpWidget(mountWithCapture(user: _worker, tasks: tasks));
        await tester.pumpAndSettle();

        // Team badge count MUST be 1 (only team tasks involving the user), never 3 or 4
        expect(find.text('Team (1)'), findsOneWidget);
        expect(find.text('Team (3)'), findsNothing);
        expect(find.text('Team (4)'), findsNothing);

        await tester.ensureVisible(find.text('Team (1)'));
        await tester.tap(find.text('Team (1)'));
        await tester.pumpAndSettle();

        expect(find.text('Team Audit Rollout'), findsOneWidget);
        expect(find.text('summa'), findsNothing);
        expect(find.text('Single Client Quote'), findsNothing);
        expect(find.text('Other Team Task'), findsNothing);
      },
    );

    testWidgets(
      'Bug 2: Daily report submitted from Mobile saves dailyReports with employeeDepartment and Web reports show to both sender and assigner',
      (tester) async {
        final capturedPatches = <Map<String, dynamic>>[];
        final taskWithWebReport = {
          'id': 't-dr-1',
          'taskNumber': 'TSK-301',
          'title': 'Prepare Monthly MIS',
          'department': 'QA Engineering',
          'priority': 'High',
          'overallStatus': 'IN PROGRESS',
          'overallProgress': 50,
          'assignedBy': 'ta-002', // lowercase to verify case-insensitive assigner visibility
          'assignedById': 'ta-002',
          'assignedByName': 'Alpha HR',
          'responsiblePersonId': 'TA-005',
          'responsiblePersonName': 'Alpha Worker',
          'assignees': [
            {
              'employeeId': 'TA-005',
              'employeeName': 'Alpha Worker',
              'individualStatus': 'In Process',
              'progressPercentage': 50,
            },
          ],
          'dailyReports': [
            {
              'id': 'dlr-from-web-1',
              'taskId': 't-dr-1',
              'reportDate': '2026-12-29',
              'employeeId': 'TA-005',
              'employeeName': 'Alpha Worker',
              'employeeDepartment': 'QA Engineering',
              'workDoneToday': 'Uploaded MIS summary from Web',
              'processStatus': 'In Process',
              'progressPercentage': 50,
              'submittedAt': '2026-12-29T09:00:00.000Z',
            },
          ],
        };

        // 1) Sender (Alpha Worker) sees the Web-submitted report in Daily Reports tab
        await tester.pumpWidget(
          mountWithCapture(
            user: _worker,
            tasks: [taskWithWebReport],
            capturedPatches: capturedPatches,
          ),
        );
        await tester.pumpAndSettle();

        expect(find.text('Daily Reports (1)'), findsOneWidget);
        await tester.ensureVisible(find.text('Daily Reports (1)'));
        await tester.pumpAndSettle();
        await tester.tap(find.text('Daily Reports (1)'));
        await tester.pumpAndSettle();
        expect(find.text('Uploaded MIS summary from Web'), findsOneWidget);

        // 2) Submit a new Daily Report from Mobile inside Task Detail
        await tester.ensureVisible(find.text('My Tasks (1)'));
        await tester.pumpAndSettle();
        await tester.tap(find.text('My Tasks (1)'));
        await tester.pumpAndSettle();
        await tester.tap(find.text('Prepare Monthly MIS'));
        await tester.pumpAndSettle();
        await tester.drag(find.byType(ListView).last, const Offset(0, -500));
        await tester.pumpAndSettle();

        await tester.tap(find.text('Daily Report'));
        await tester.pumpAndSettle();
        await tester.enterText(
          find.widgetWithText(TextFormField, 'Work done today'),
          'Finished variance verification from mobile',
        );
        await tester.ensureVisible(find.text('Save update'));
        await tester.pumpAndSettle();
        await tester.tap(find.text('Save update'));
        await tester.pumpAndSettle();

        expect(capturedPatches.length, 1);
        final patchBody = capturedPatches.first['body'] as Map<String, dynamic>;
        final taskData = patchBody['task_data'] as Map<String, dynamic>;
        final savedReports = (taskData['dailyReports'] as List).cast<Map<String, dynamic>>();
        expect(savedReports.length, 2);
        expect(savedReports.last['workDoneToday'], 'Finished variance verification from mobile');
        expect(savedReports.last['employeeDepartment'], 'QA Engineering');
        expect(savedReports.last['employeeId'], 'TA-005');

        // 3) Assigner (Alpha HR, matching lowercase ta-002) sees the report in Daily Reports tab
        await tester.pumpWidget(
          mountWithCapture(
            user: _hr,
            tasks: [
              {...taskWithWebReport, 'dailyReports': savedReports},
            ],
          ),
        );
        await tester.pumpAndSettle();
        expect(find.text('Daily Reports (2)'), findsOneWidget);
        await tester.ensureVisible(find.text('Daily Reports (2)'));
        await tester.pumpAndSettle();
        await tester.tap(find.text('Daily Reports (2)'));
        await tester.pumpAndSettle();
        expect(find.text('Finished variance verification from mobile'), findsOneWidget);
      },
    );
  });
}
