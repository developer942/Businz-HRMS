import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart' show ScrollCacheExtent;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';

import '../../../app/providers.dart';
import '../../../core/models/app_user.dart';
import '../../../core/models/permission_matrix.dart';
import '../../../core/storage/secure_session_store.dart';
import '../../../core/theme/app_tokens.dart';
import '../../../core/utils/employee_filters.dart';
import '../../../core/utils/holiday_matcher.dart';
import '../../../core/utils/overtime_calculator.dart';
import '../../../core/utils/payroll_calculator.dart';
import '../../../core/widgets/adaptive_components.dart';
import '../../../core/widgets/businz_design_system.dart';
import '../../auth/application/auth_controller.dart';
import '../../modules/presentation/module_catalog.dart';
import '../application/quick_actions_controller.dart';

class DashboardScreen extends ConsumerStatefulWidget {
  const DashboardScreen({super.key, required this.onNavigateTab});
  final ValueChanged<String> onNavigateTab;

  /// Clears in-memory and locally persisted Home snapshots on logout or company switch.
  static void clearAllCachedSnapshots(SecureSessionStore store) {
    final keys = _DashboardScreenState._persistedKeys.toList(growable: false);
    _DashboardScreenState._sessionCache.clear();
    _DashboardScreenState._persistedKeys.clear();
    for (final k in keys) {
      unawaited(store.deleteProtectedValue(k));
    }
  }

  @override
  ConsumerState<DashboardScreen> createState() => _DashboardScreenState();
}

class _DashboardScreenState extends ConsumerState<DashboardScreen> {
  static final Map<String, ({_DashboardData data, DateTime loadedAt})>
      _sessionCache = {};
  static final Set<String> _persistedKeys = <String>{};

  _DashboardData? _cachedData;
  Object? _lastError;
  DateTime? _lastLoadedAt;
  bool _isRefreshing = false;
  int _loadEpoch = 0;

  static const _silentRefreshCooldown = Duration(seconds: 45);
  static const _mutatingModules = <String>{
    'approvals',
    'leave',
    'tasks',
    'attendance_log',
    'field_allowance',
    'expenses',
    'petty_cash',
    'advance_salary',
    'shifts',
    'overtime',
    'employees',
    'accounts_payment',
  };

  static String _memoryKey(Object repo, AppUser user) =>
      '${identityHashCode(repo)}|${user.companyId}|${user.id}|${user.role}';

  static String _diskSnapshotKey(AppUser user) =>
      'businz_home_snap_${user.companyId}_${user.id}_${user.role}';

  @override
  void initState() {
    super.initState();
    final user = ref.read(authControllerProvider).value;
    final repo = ref.read(hrmsRepositoryProvider);
    if (user != null) {
      final hit = _sessionCache[_memoryKey(repo, user)];
      if (hit != null) {
        _cachedData = hit.data;
        _lastLoadedAt = hit.loadedAt;
      } else {
        unawaited(_hydratePersistedSnapshot(user));
      }
    }
    if (_cachedData == null ||
        _lastLoadedAt == null ||
        DateTime.now().difference(_lastLoadedAt!) >= _silentRefreshCooldown) {
      unawaited(_fetchAndCache(forceRefresh: false).catchError((_) => _emptyDashboardData()));
    }
  }

  static _DashboardData _emptyDashboardData() => _DashboardData(
        summary: const {},
        leaves: const [],
        tasks: const [],
        shiftStatus: const {},
        leaveBalance: const {},
        claims: const [],
        pettyCash: const [],
        loans: const [],
        payroll: const [],
        shiftRequests: const [],
        trend: const [],
        myAttendance: const [],
        myAttendanceRaw: const [],
        overtimeRecords: const [],
        currentEmployeeId: '',
        currentUserId: '',
      );

  Future<void> _hydratePersistedSnapshot(AppUser user) async {
    try {
      final store = ref.read(secureStoreProvider);
      final key = _diskSnapshotKey(user);
      _persistedKeys.add(key);
      final raw = await store.readProtectedValue(key);
      if (raw == null || raw.isEmpty || !mounted || _cachedData != null) return;
      final decoded = jsonDecode(raw);
      if (decoded is Map) {
        final restored = _DashboardData.fromSnapshotJson(
          Map<String, dynamic>.from(decoded),
          user,
        );
        if (mounted && _cachedData == null) {
          setState(() => _cachedData = restored);
        }
      }
    } catch (_) {
      // Corrupt/missing local snapshot is non-fatal; live fetch replaces it cleanly.
    }
  }

  void _persistSnapshot(AppUser user, _DashboardData data) {
    try {
      final store = ref.read(secureStoreProvider);
      final key = _diskSnapshotKey(user);
      _persistedKeys.add(key);
      unawaited(
        store
            .writeProtectedValue(key, jsonEncode(data.toSnapshotJson()))
            .catchError((_) {}),
      );
    } catch (_) {
      // Non-fatal in minimal unit test environments.
    }
  }

  Future<_DashboardData> _fetchAndCache({bool forceRefresh = false}) async {
    _isRefreshing = true;
    final epoch = ++_loadEpoch;
    try {
      final repo = ref.read(hrmsRepositoryProvider);
      final user = ref.read(authControllerProvider).value ??
          await ref.read(authControllerProvider.future);
      if (user == null) {
        return _emptyDashboardData();
      }

      // PHASE 1: Fast above-the-fold critical endpoints ONLY — paint Home immediately!
      final primary = await _loadPrimary(repo, user, forceRefresh: forceRefresh);
      if (epoch != _loadEpoch) return primary;

      // Preserve any previously hydrated trend / OT data until Phase 2 refreshes it
      // so the UI never flickers backwards to 0 while background hydration runs.
      final prev = _cachedData;
      final mergedPrimary = prev != null && prev.currentUserId == user.id
          ? primary.copyWith(
              trend: prev.trend.isNotEmpty ? prev.trend : primary.trend,
              myAttendanceRaw: prev.myAttendanceRaw.isNotEmpty
                  ? prev.myAttendanceRaw
                  : primary.myAttendanceRaw,
              overtimeRecords: prev.overtimeRecords.isNotEmpty
                  ? prev.overtimeRecords
                  : primary.overtimeRecords,
              otEmployees: prev.otEmployees.isNotEmpty
                  ? prev.otEmployees
                  : primary.otEmployees,
              otShifts:
                  prev.otShifts.isNotEmpty ? prev.otShifts : primary.otShifts,
              otShiftAssignments: prev.otShiftAssignments.isNotEmpty
                  ? prev.otShiftAssignments
                  : primary.otShiftAssignments,
              departmentOtPolicies: prev.departmentOtPolicies.isNotEmpty
                  ? prev.departmentOtPolicies
                  : primary.departmentOtPolicies,
              employeeOtPolicies: prev.employeeOtPolicies.isNotEmpty
                  ? prev.employeeOtPolicies
                  : primary.employeeOtPolicies,
              overtimePolicy: prev.overtimePolicy ?? primary.overtimePolicy,
              payrollConfig: prev.payrollConfig ?? primary.payrollConfig,
            )
          : primary;

      _cachedData = mergedPrimary;
      _lastError = null;
      _lastLoadedAt = DateTime.now();
      _sessionCache[_memoryKey(repo, user)] = (
        data: mergedPrimary,
        loadedAt: _lastLoadedAt!,
      );
      _persistSnapshot(user, mergedPrimary);
      if (mounted) setState(() {});

      // PHASE 2: Heavy secondary analytics (7-day trend / full-month OT policy context)
      // runs asynchronously AFTER Home is already painted and interactive!
      unawaited(_hydrateSecondary(repo, user, mergedPrimary, epoch));

      return mergedPrimary;
    } catch (error) {
      if (_cachedData == null) {
        _lastError = error;
        if (mounted) setState(() {});
      }
      rethrow;
    } finally {
      _isRefreshing = false;
    }
  }

  Future<_DashboardData> _loadPrimary(
    dynamic repo,
    AppUser user, {
    bool forceRefresh = false,
  }) async {
    final hasAnyAttendance = user.hasModule('attendance_log') ||
        user.hasModule('attendance') ||
        user.hasModule('face_attendance');
    final hasFaceAttendance = user.hasModule('face_attendance');
    final hasLeave = user.hasModule('leave');
    final hasTasks = user.hasModule('tasks');
    final hasClaims = user.hasModule('finance_claims');
    final hasPettyCash = user.hasModule('petty_cash');
    final hasAdvances = user.hasModule('advance_salary');
    final hasPayroll = user.hasModule('payroll');
    final hasShift = user.hasModule('shift');

    final summaryFuture = (user.isManagement && hasAnyAttendance)
        ? (repo.attendanceSummary() as Future<Map<String, dynamic>>)
            .catchError((_) => <String, dynamic>{})
        : Future.value(<String, dynamic>{});

    final leavesFuture = hasLeave
        ? (repo.leaves(employeeId: user.isManagement ? null : user.employeeId)
            as Future<List<Map<String, dynamic>>>)
            .catchError((_) => <Map<String, dynamic>>[])
        : Future.value(<Map<String, dynamic>>[]);

    final tasksFuture = hasTasks
        ? (repo.tasks() as Future<List<Map<String, dynamic>>>)
            .catchError((_) => <Map<String, dynamic>>[])
        : Future.value(<Map<String, dynamic>>[]);

    final shiftStatusFuture = (user.canPunchAttendance && hasFaceAttendance)
        ? (repo.shiftStatus(user.employeeId) as Future<Map<String, dynamic>>)
            .catchError((_) => <String, dynamic>{})
        : Future.value(<String, dynamic>{});

    final leaveBalFuture = (!user.isCeo && hasLeave)
        ? (repo.leaveBalances(user.employeeId) as Future<Map<String, dynamic>>)
            .catchError((_) => <String, dynamic>{})
        : Future.value(<String, dynamic>{});

    final claimsFuture =
        ((user.isCeo || user.isHr || user.isAccounts) && hasClaims)
            ? (repo.fieldAllowanceRequests()
                as Future<List<Map<String, dynamic>>>)
                .catchError((_) => <Map<String, dynamic>>[])
            : Future.value(<Map<String, dynamic>>[]);

    final pettyCashFuture = ((user.isCeo || user.isAccounts) && hasPettyCash)
        ? (repo.pettyCashRequests() as Future<List<Map<String, dynamic>>>)
            .catchError((_) => <Map<String, dynamic>>[])
        : Future.value(<Map<String, dynamic>>[]);

    final loansFuture =
        ((user.isCeo || user.isHr || user.isAccounts) && hasAdvances)
            ? (repo.loanRecords() as Future<List<Map<String, dynamic>>>)
                .catchError((_) => <Map<String, dynamic>>[])
            : Future.value(<Map<String, dynamic>>[]);

    // CEO Home never renders payroll rows — skip heavy payroll fetch on CEO Home.
    final payrollFuture = (user.isAccounts && hasPayroll)
        ? (repo.payrollRecords() as Future<List<Map<String, dynamic>>>)
            .catchError((_) => <Map<String, dynamic>>[])
        : Future.value(<Map<String, dynamic>>[]);

    final shiftRequestsFuture = (user.isManagement && hasShift)
        ? (repo.shiftRequests() as Future<List<Map<String, dynamic>>>)
            .catchError((_) => <Map<String, dynamic>>[])
        : Future.value(<Map<String, dynamic>>[]);

    final myAttendanceFuture = (!user.isCeo && hasAnyAttendance)
        ? (repo.attendance(employeeId: user.employeeId)
            as Future<List<Map<String, dynamic>>>)
            .catchError((_) => <Map<String, dynamic>>[])
        : Future.value(<Map<String, dynamic>>[]);

    final holidaysFuture = (!user.isCeo && hasAnyAttendance)
        ? (repo.holidays(forceRefresh: forceRefresh)
            as Future<List<Map<String, dynamic>>>)
            .catchError((_) => <Map<String, dynamic>>[])
        : Future.value(<Map<String, dynamic>>[]);

    final weeklySchedulesFuture = (!user.isCeo && hasAnyAttendance)
        ? (repo.weeklySchedules(forceRefresh: forceRefresh)
            as Future<List<Map<String, dynamic>>>)
            .catchError((_) => <Map<String, dynamic>>[])
        : Future.value(<Map<String, dynamic>>[]);

    final results = await Future.wait<dynamic>([
      summaryFuture,
      leavesFuture,
      tasksFuture,
      shiftStatusFuture,
      leaveBalFuture,
      claimsFuture,
      pettyCashFuture,
      loansFuture,
      payrollFuture,
      shiftRequestsFuture,
      myAttendanceFuture,
      holidaysFuture,
      weeklySchedulesFuture,
    ]);

    final rawSummary = results[0];
    final summary = rawSummary is Map && rawSummary['data'] is Map
        ? Map<String, dynamic>.from(rawSummary['data'] as Map)
        : rawSummary is Map
            ? Map<String, dynamic>.from(rawSummary)
            : <String, dynamic>{};

    final rawShift = results[3];
    final shift = rawShift is Map && rawShift['data'] is Map
        ? Map<String, dynamic>.from(rawShift['data'] as Map)
        : rawShift is Map
            ? Map<String, dynamic>.from(rawShift)
            : <String, dynamic>{};

    final rawBal = results[4];
    final leaveBalance = rawBal is Map && rawBal['data'] is Map
        ? Map<String, dynamic>.from(rawBal['data'] as Map)
        : rawBal is Map
            ? Map<String, dynamic>.from(rawBal)
            : <String, dynamic>{};

    return _DashboardData(
      summary: summary,
      leaves: results[1] as List<Map<String, dynamic>>,
      tasks: results[2] as List<Map<String, dynamic>>,
      shiftStatus: shift,
      leaveBalance: leaveBalance,
      claims: results[5] as List<Map<String, dynamic>>,
      pettyCash: results[6] as List<Map<String, dynamic>>,
      loans: results[7] as List<Map<String, dynamic>>,
      payroll: results[8] as List<Map<String, dynamic>>,
      shiftRequests: results[9] as List<Map<String, dynamic>>,
      trend: const [],
      myAttendance: results[10] as List<Map<String, dynamic>>,
      holidays: results[11] as List<Map<String, dynamic>>,
      weeklySchedules: results[12] as List<Map<String, dynamic>>,
      myAttendanceRaw: const [],
      overtimeRecords: const [],
      currentEmployeeId: user.employeeId,
      currentUserId: user.id,
      currentUserName: user.name,
      currentUserDepartment: user.department ?? '',
      currentUserDesignation: user.designation ?? '',
      currentUserRole: user.role,
    );
  }

  Future<void> _hydrateSecondary(
    dynamic repo,
    AppUser user,
    _DashboardData baseData,
    int epoch,
  ) async {
    try {
      final tasks = <Future<void>>[];

      // 1. Single range query for the 7-day attendance trend (CEO / HR only when attendance enabled).
      final hasAnyAttendance = user.hasModule('attendance_log') ||
          user.hasModule('attendance') ||
          user.hasModule('face_attendance');
      if (user.isManagement && hasAnyAttendance) {
        tasks.add(() async {
          try {
            final now = DateTime.now();
            final dates = List.generate(
              7,
              (offset) => DateFormat('yyyy-MM-dd')
                  .format(now.subtract(Duration(days: 6 - offset))),
            );
            final fromDate = dates.first;
            final trendResults =
                await Future.wait<List<Map<String, dynamic>>>([
              (repo.gatewayList(
                'attendance_records',
                query:
                    'select=employee_id,date,shift_date,status&date=gte.$fromDate&limit=1000',
              ) as Future<List<Map<String, dynamic>>>)
                  .catchError((_) => <Map<String, dynamic>>[]),
              (repo.employees(activeOnly: true)
                  as Future<List<Map<String, dynamic>>>)
                  .catchError((_) => <Map<String, dynamic>>[]),
            ]);
            final rows = trendResults[0];
            final activeEmps = excludeCeoEmployees(trendResults[1]);
            final canonicalByKey = <String, String>{};
            for (final emp in activeEmps) {
              final code = (emp['employeeId'] ?? emp['employee_id'] ?? '')
                  .toString()
                  .trim()
                  .toLowerCase();
              final uuid = (emp['id'] ?? '').toString().trim().toLowerCase();
              final canonical = code.isNotEmpty ? code : uuid;
              if (canonical.isEmpty) continue;
              if (code.isNotEmpty) canonicalByKey[code] = canonical;
              if (uuid.isNotEmpty) canonicalByKey[uuid] = canonical;
            }

            final byDate = <String, List<Map<String, dynamic>>>{
              for (final d in dates) d: <Map<String, dynamic>>[],
            };
            final seenPerDate = <String, Set<String>>{
              for (final d in dates) d: <String>{},
            };
            for (final row in rows) {
              final raw = (row['date'] ?? row['shift_date'] ?? '').toString();
              final key = raw.length >= 10 ? raw.substring(0, 10) : raw;
              final bucket = byDate[key];
              if (bucket == null) continue;
              final rawEmpId =
                  (row['employee_id'] ?? row['employeeId'] ?? '')
                      .toString()
                      .trim()
                      .toLowerCase();
              if (canonicalByKey.isNotEmpty && rawEmpId.isNotEmpty) {
                final canonical = canonicalByKey[rawEmpId];
                if (canonical == null) continue;
                if (!seenPerDate[key]!.add(canonical)) continue;
              } else if (rawEmpId.isNotEmpty) {
                if (rawEmpId == 'vrm-001' || rawEmpId == 'emp-000') continue;
                if (!seenPerDate[key]!.add(rawEmpId)) continue;
              }
              bucket.add(row);
            }
            final trend = dates
                .map((d) => byDate[d] ?? const <Map<String, dynamic>>[])
                .toList(growable: false);

            if (!mounted || epoch != _loadEpoch) return;
            final enriched = (_cachedData ?? baseData).copyWith(trend: trend);
            _cachedData = enriched;
            _lastLoadedAt = DateTime.now();
            _sessionCache[_memoryKey(repo, user)] = (
              data: enriched,
              loadedAt: _lastLoadedAt!,
            );
            _persistSnapshot(user, enriched);
            if (mounted) setState(() {});
          } catch (_) {
            // Non-fatal; trend chart stays clean without disturbing Home UI.
          }
        }());
      }

      // 2. Employee / Manager / Accounts Overtime hydration (only when overtime is enabled).
      // Wait for BOTH raw attendance AND full Web OT policy context in parallel before
      // updating/persisting Home OT so Production/Dispatch employees never flash 0.0h
      // and FLOOR employees never flash unrounded 540m-threshold hours!
      final needsEmployeeOt =
          !user.isCeo && !user.isHr && user.hasModule('overtime');
      if (needsEmployeeOt) {
        tasks.add(() async {
          try {
            final results = await Future.wait<dynamic>([
              (repo.attendanceRecordsForOvertime()
                      as Future<List<Map<String, dynamic>>>)
                  .catchError((_) => <Map<String, dynamic>>[]),
              (repo.overtimeRecords() as Future<List<Map<String, dynamic>>>)
                  .catchError((_) => <Map<String, dynamic>>[]),
              () async {
                try {
                  return await repo.overtimePolicyContext();
                } catch (_) {
                  return null;
                }
              }(),
            ]);
            if (!mounted || epoch != _loadEpoch) return;
            final myRaw = results[0] as List<Map<String, dynamic>>;
            final otRows = results[1] as List<Map<String, dynamic>>;
            final otCtx = results[2];

            List<Map<String, dynamic>> dedupeOt(
              Iterable<Map<String, dynamic>> list,
            ) {
              final out = <Map<String, dynamic>>[];
              final seen = <String>{};
              for (final m in list) {
                final id = (m['id'] ?? '').toString().trim();
                final k = id.isNotEmpty
                    ? id
                    : '${m['employeeId'] ?? m['employee_id']}_${m['date']}_${m['status']}';
                if (seen.add(k)) out.add(m);
              }
              return out;
            }

            _DashboardData nextData;
            if (otCtx != null) {
              final typed = otCtx as ({
                List<Map<String, dynamic>> employees,
                List<Map<String, dynamic>> shifts,
                List<Map<String, dynamic>> shiftAssignments,
                List<Map<String, dynamic>> departmentOtPolicies,
                List<Map<String, dynamic>> employeeOtPolicies,
                Map<String, dynamic>? overtimePolicy,
                Map<String, dynamic>? payrollConfig,
                List<Map<String, dynamic>> settingsOtRequests,
              });
              nextData = (_cachedData ?? baseData).copyWith(
                myAttendanceRaw: myRaw,
                overtimeRecords: dedupeOt(<Map<String, dynamic>>[
                  ...otRows,
                  ...typed.settingsOtRequests,
                ]),
                otEmployees: typed.employees,
                otShifts: typed.shifts,
                otShiftAssignments: typed.shiftAssignments,
                departmentOtPolicies: typed.departmentOtPolicies,
                employeeOtPolicies: typed.employeeOtPolicies,
                overtimePolicy: typed.overtimePolicy,
                payrollConfig: typed.payrollConfig,
              );
            } else {
              nextData = (_cachedData ?? baseData).copyWith(
                myAttendanceRaw: myRaw,
                overtimeRecords: dedupeOt(otRows),
              );
            }

            _cachedData = nextData;
            _lastLoadedAt = DateTime.now();
            _sessionCache[_memoryKey(repo, user)] = (
              data: nextData,
              loadedAt: _lastLoadedAt!,
            );
            _persistSnapshot(user, nextData);
            if (mounted) setState(() {});
          } catch (_) {
            // Secondary OT hydration failure never disturbs the Home UI.
          }
        }());
      }

      if (tasks.isEmpty) return;
      await Future.wait<void>(tasks);
    } catch (_) {
      // Secondary hydration failure never disturbs the already-rendered Home UI.
    }
  }

  Future<void> _reload({bool force = true}) async {
    if (_isRefreshing) return;
    if (!force &&
        _cachedData != null &&
        _lastLoadedAt != null &&
        DateTime.now().difference(_lastLoadedAt!) < _silentRefreshCooldown) {
      return;
    }
    if (force) {
      try {
        await ref
            .read(authControllerProvider.notifier)
            .refreshEntitlements(force: true);
      } catch (_) {}
      try {
        ref.read(hrmsRepositoryProvider).invalidateCache();
      } catch (_) {}
    }
    final next = _fetchAndCache(forceRefresh: force);
    if (_cachedData == null && mounted) {
      setState(() {});
    }
    try {
      await next;
    } catch (_) {
      // Handled inside _fetchAndCache without blanking cached dashboard UI.
    }
  }

  Future<void> _pushModule(BuildContext context, String key) async {
    final router = GoRouter.maybeOf(context);
    if (router != null) {
      await router.push('/module/$key');
      if (key == 'notifications') {
        ref.invalidate(unreadNotificationCountProvider);
      }
      if (mounted && _mutatingModules.contains(key)) {
        await _reload(force: true);
      }
    } else {
      widget.onNavigateTab(key);
    }
  }

  Widget _buildQuickActionsSection(
    BuildContext context,
    AppUser user,
    PermissionMatrix? matrix, {
    required String title,
  }) {
    final customKeys = ref.watch(quickActionsProvider);
    final activeKeys = resolveActiveQuickActionKeys(
      user: user,
      matrix: matrix,
      customKeys: customKeys,
    );
    final tiles = [
      for (var i = 0; i < activeKeys.length; i++)
        quickActionTileFor(activeKeys[i], user, index: i),
    ];
    final availableForPicker = availableQuickActionModules(user, matrix);
    if (tiles.isEmpty && availableForPicker.isEmpty) {
      return const SizedBox.shrink();
    }

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        AppSectionHeader(
          title: title,
          actionLabel: availableForPicker.isNotEmpty ? '+ Add' : null,
          onAction: availableForPicker.isNotEmpty
              ? () => _openQuickActionsPicker(
                    context,
                    user,
                    matrix,
                    activeKeys,
                  )
              : null,
        ),
        if (tiles.isNotEmpty) ...[
          const SizedBox(height: 10),
          _NeoQuickActionsGrid(
            user: user,
            matrix: matrix,
            onNavigateTab: widget.onNavigateTab,
            items: tiles,
          ),
        ],
      ],
    );
  }

  Future<void> _openQuickActionsPicker(
    BuildContext context,
    AppUser user,
    PermissionMatrix? matrix,
    List<String> currentKeys,
  ) async {
    final modules = availableQuickActionModules(user, matrix);
    if (modules.isEmpty) return;

    final result = await showModalBottomSheet<List<String>?>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      showDragHandle: true,
      builder: (sheetCtx) => _QuickActionsPickerSheet(
        user: user,
        availableModules: modules,
        initialSelectedKeys: currentKeys,
        onResetDefaults: () async {
          await ref.read(quickActionsProvider.notifier).resetToDefaults();
          if (sheetCtx.mounted) {
            Navigator.of(sheetCtx).pop(const <String>['__reset__']);
          }
        },
      ),
    );
    if (result == null || !mounted) return;
    if (result.length == 1 && result.first == '__reset__') {
      if (context.mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Quick Actions reset to default')),
        );
      }
      return;
    }
    if (result.isNotEmpty) {
      await ref.read(quickActionsProvider.notifier).saveSelection(result);
      if (context.mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Quick Actions updated')),
        );
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final user = ref.watch(authControllerProvider).value;
    if (user == null) {
      return const BusinzLoadingSkeleton(itemCount: 5, height: 108);
    }
    final matrix = ref.watch(permissionProvider).value;
    final unread = ref.watch(unreadNotificationCountProvider).value ?? 0;

    ref.listen<int>(attendanceSyncTickProvider, (_, __) {
      if (mounted) _reload(force: true);
    });
    ref.listen<int>(homeRefreshTickProvider, (_, __) {
      if (mounted) _reload(force: false);
    });
    ref.listen<String?>(
      authControllerProvider.select((a) {
        final u = a.value;
        if (u == null) return null;
        return '${u.companyId}|${u.isGrandfathered}|${u.enabledModules.join(',')}';
      }),
      (prev, next) {
        if (mounted && prev != null && next != null && prev != next) {
          unawaited(_fetchAndCache(forceRefresh: true).catchError((_) => _emptyDashboardData()));
        }
      },
    );

    Widget buildBody() {
      final cached = _cachedData;
      if (cached != null) {
        return switch (user.roleFamily) {
          UserRoleFamily.ceo =>
            _buildCeoDashboard(context, user, matrix, cached, unread),
          UserRoleFamily.hr =>
            _buildHrDashboard(context, user, matrix, cached, unread),
          UserRoleFamily.accounts =>
            _buildAccountsDashboard(context, user, matrix, cached, unread),
          UserRoleFamily.manager ||
          UserRoleFamily.employee =>
            _buildEmployeeDashboard(context, user, matrix, cached, unread),
        };
      }
      if (_lastError != null) {
        return BusinzErrorState(
          error: _lastError!,
          onRetry: () => _reload(force: true),
        );
      }
      return const BusinzLoadingSkeleton(itemCount: 5, height: 108);
    }

    return BusinzGlassBackdrop(
      child: SafeArea(
        bottom: false,
        child: RefreshIndicator(
          onRefresh: () => _reload(force: true),
          child: buildBody(),
        ),
      ),
    );
  }

  // ===========================================================================
  // 1. EMPLOYEE / MANAGER DASHBOARD (Reference Center Screen Layout)
  // ===========================================================================

  static String _headerSubtitle(AppUser user) {
    final desig = (user.designation ?? '').trim();
    final dept = (user.department ?? '').trim();
    final primary = desig.isNotEmpty ? desig : user.displayRoleLabel;
    if (dept.isNotEmpty && dept.toLowerCase() != primary.toLowerCase()) {
      return '${primary.toUpperCase()} · ${dept.toUpperCase()}';
    }
    return primary.toUpperCase();
  }

  Widget _buildEmployeeDashboard(
    BuildContext context,
    AppUser user,
    PermissionMatrix? matrix,
    _DashboardData data,
    int unread,
  ) {
    final parsedShift = _ParsedShiftHero.fromShiftStatus(data.shiftStatus);
    final deptLabel = _headerSubtitle(user);

    final myAllTasks =
        data.tasks.where((t) => _isTaskForUser(t, user)).toList();
    final myOpenTasks = myAllTasks.where((t) => !_isTaskDone(t)).toList();
    final leaveBal = _totalAvailableLeave(data.leaveBalance);
    final leaveBalStr = leaveBal.toStringAsFixed(leaveBal % 1 == 0 ? 0 : 1);

    final shiftSubtitle = parsedShift.shiftWindow.isNotEmpty
        ? parsedShift.shiftWindow
        : parsedShift.shiftName;

    final shiftSecondary = parsedShift.isCompleted
        ? 'In ${parsedShift.checkInDisplay} · Out ${parsedShift.checkOutDisplay} · Shift Completed'
        : (parsedShift.canCheckOut || parsedShift.isCheckedIn)
            ? 'In ${parsedShift.checkInDisplay} · Tap to Punch Out'
            : 'Not Punched In · Tap to Punch In';

    final hasFaceAttendance = user.hasModule('face_attendance');
    final hasAttendanceLog = user.hasModule('attendance_log');
    final hasOvertime = user.hasModule('overtime');
    final hasLeave = user.hasModule('leave');
    final hasTasks = user.hasModule('tasks');
    final kpiCards = <Widget>[
      if (hasAttendanceLog)
        BusinzKpiCard(
          label: 'Present Days',
          value: data.myPresentDaysLabel,
          unitOrSecondary: '/ ${data.elapsedWorkingDays}',
          icon: Icons.calendar_today_outlined,
          pastelColor: AppTokens.pastelMint,
          accentColor: AppTokens.brandPrimary,
          onTap: () => _pushModule(context, 'attendance_log'),
        ),
      if (hasOvertime)
        BusinzKpiCard(
          label: 'Overtime Hrs',
          value: OvertimeCalculator.formatKpiHours(data.myOvertimeHours),
          unitOrSecondary: 'h',
          subtitle: data.myOvertimeAmount > 0
              ? formatInr(data.myOvertimeAmount)
              : null,
          icon: Icons.access_time_rounded,
          pastelColor: AppTokens.pastelBlue,
          accentColor: AppTokens.brandPrimary,
          onTap: () => _pushModule(context, 'overtime'),
        ),
      if (hasLeave)
        BusinzKpiCard(
          label: 'Leave Balance',
          value: leaveBalStr,
          unitOrSecondary: 'Days',
          icon: Icons.beach_access_outlined,
          pastelColor: AppTokens.pastelAmber,
          accentColor: AppTokens.brandPrimary,
          onTap: () => widget.onNavigateTab('leave'),
        ),
      if (hasTasks)
        BusinzKpiCard(
          label: 'My Tasks',
          value: '${myOpenTasks.length}',
          unitOrSecondary: 'Pending',
          icon: Icons.check_box_outlined,
          pastelColor: AppTokens.pastelLavender,
          accentColor: AppTokens.brandPrimary,
          onTap: () => widget.onNavigateTab('tasks'),
        ),
    ];

    return ListView(
      scrollCacheExtent: const ScrollCacheExtent.pixels(600),
      physics: const AlwaysScrollableScrollPhysics(),
      padding: const EdgeInsets.fromLTRB(
        18,
        14,
        18,
        AppTokens.floatingNavClearance + 18,
      ),
      children: [
        BusinzAppHeader(
          name: user.name,
          subtitle: deptLabel,
          avatarUrl: user.avatarUrl,
          unreadCount: unread,
          onAvatarTap: () => _pushModule(context, 'profile'),
          onNotificationsTap: user.hasModule('notifications')
              ? () => _pushModule(context, 'notifications')
              : null,
        ),
        if (hasFaceAttendance) ...[
          const SizedBox(height: 16),
          // Soft-Glass "Today's Shift" Hero Card (NO On Duty chip)
          BusinzGradientAttendanceCard(
            title: "Today's Shift",
            subtitle: shiftSubtitle,
            secondaryText: shiftSecondary,
            isOnDuty: parsedShift.canCheckOut || parsedShift.isCheckedIn,
            isCompleted: parsedShift.isCompleted,
            onTap: () => widget.onNavigateTab('face_attendance'),
          ),
        ],
        if (kpiCards.isNotEmpty) ...[
          const SizedBox(height: 14),
          // Compact Apple Soft-Glass Summary Cards (only enabled modules)
          BusinzBentoGrid(
            minTileHeight: 82,
            children: kpiCards,
          ),
        ],
        const SizedBox(height: 18),

        // Compact Frosted-White Quick Actions Grid (Customizable per role & company plan)
        _buildQuickActionsSection(
          context,
          user,
          matrix,
          title: 'Quick Actions',
        ),

        if (hasTasks && myOpenTasks.isNotEmpty) ...[
          const SizedBox(height: 18),
          AppSectionHeader(
            title: "Today's Tasks",
            count: myOpenTasks.length,
          ),
          const SizedBox(height: 10),
          ...myOpenTasks.take(3).map((task) {
            final title = (task['title'] ?? 'Task').toString();
            final desc = (task['description'] ?? '').toString().trim();
            final priority = (task['priority'] ?? 'Medium').toString();
            final status =
                (task['overallStatus'] ?? task['status'] ?? 'OPEN').toString();
            final due = formatDisplayDate(task['dueDate']?.toString());
            final progress = double.tryParse(
                  '${task['overallProgress'] ?? task['overall_progress'] ?? task['completionPercentage'] ?? 0}',
                ) ??
                0;
            return Padding(
              padding: const EdgeInsets.only(bottom: 10),
              child: BusinzTaskCard(
                title: title,
                subtitle: desc,
                priority: priority,
                status: status,
                dueText: due,
                progress: progress,
                taskNumber: task['taskNumber']?.toString(),
                onTap: () => widget.onNavigateTab('tasks'),
              ),
            );
          }),
        ],
      ],
    );
  }

  // ===========================================================================
  // 2. HR OPERATIONS DASHBOARD
  // ===========================================================================

  Widget _buildHrDashboard(
    BuildContext context,
    AppUser user,
    PermissionMatrix? matrix,
    _DashboardData data,
    int unread,
  ) {
    final present = _num(data.summary, ['presentCount', 'present']);
    final absent = _num(data.summary, ['absentCount', 'absent']);
    final late = _num(data.summary, ['lateCount', 'late']);
    final onDuty = _num(data.summary, ['onDutyCount', 'onDuty']);
    final onLeave = _num(data.summary, ['onLeaveCount', 'onLeave']);
    final totalStaff = _num(data.summary, ['totalEmployees', 'total']);
    final isHoliday = data.summary['isHoliday'] == true;
    final holidayName = (data.summary['holidayName'] ?? '').toString().trim();
    final isWeekOff = data.summary['isWeekOff'] == true;
    final pendingLeaves = data.pendingLeavesCount;
    final pendingClaims = data.pendingApprovalClaimsCount;
    final pendingShifts = data.pendingShiftsCount;
    final totalApprovals = pendingLeaves + pendingClaims + pendingShifts;

    final parsedShift = _ParsedShiftHero.fromShiftStatus(data.shiftStatus);

    final hasAttendance = user.hasModule('attendance_log') ||
        user.hasModule('attendance') ||
        user.hasModule('face_attendance');
    final hasAttendanceLog = user.hasModule('attendance_log');
    final hasFaceAttendance = user.hasModule('face_attendance');
    final hasApprovals = user.hasModule('approvals');
    final hasTasks = user.hasModule('tasks');

    final hrKpis = <Widget>[
      if (hasAttendance)
        BusinzKpiCard(
          label: 'Present Today',
          value: '$present',
          unitOrSecondary: '/ $totalStaff',
          subtitle: user.hasModule('tracking') ? '$onDuty on field duty' : null,
          icon: Icons.how_to_reg_outlined,
          pastelColor: AppTokens.pastelMint,
          accentColor: AppTokens.brandPrimary,
          onTap: hasAttendanceLog
              ? () => _pushModule(context, 'attendance_log')
              : null,
        ),
      if (hasAttendance)
        BusinzKpiCard(
          label: 'Absent & Late',
          value: '${absent + late}',
          subtitle: '$absent absent · $late late',
          icon: Icons.schedule_outlined,
          pastelColor: AppTokens.pastelAmber,
          accentColor: AppTokens.brandPrimary,
          onTap: hasAttendanceLog
              ? () => _pushModule(context, 'attendance_log')
              : null,
        ),
      if (hasApprovals)
        BusinzKpiCard(
          label: 'Pending Approvals',
          value: '$totalApprovals',
          subtitle: [
            if (user.hasModule('leave')) '$pendingLeaves leave',
            if (user.hasModule('shift')) '$pendingShifts shift',
            if (user.hasModule('finance_claims')) '$pendingClaims claims',
          ].join(' · '),
          icon: Icons.fact_check_outlined,
          pastelColor: AppTokens.pastelBlue,
          accentColor: AppTokens.brandPrimary,
          onTap: () => _pushModule(context, 'approvals'),
        ),
      if (hasTasks)
        BusinzKpiCard(
          label: 'Open Tasks',
          value: '${data.openTasksCount}',
          subtitle: data.overdueTasksCount > 0
              ? '${data.overdueTasksCount} overdue'
              : 'On schedule',
          icon: Icons.check_box_outlined,
          pastelColor: AppTokens.pastelLavender,
          accentColor: AppTokens.brandPrimary,
          onTap: () => widget.onNavigateTab('tasks'),
        ),
    ];

    return ListView(
      scrollCacheExtent: const ScrollCacheExtent.pixels(600),
      physics: const AlwaysScrollableScrollPhysics(),
      padding: const EdgeInsets.fromLTRB(
        16,
        12,
        16,
        AppTokens.floatingNavClearance + 16,
      ),
      children: [
        BusinzAppHeader(
          name: user.name,
          subtitle: _headerSubtitle(user),
          avatarUrl: user.avatarUrl,
          unreadCount: unread,
          onAvatarTap: () => _pushModule(context, 'profile'),
          onNotificationsTap: user.hasModule('notifications')
              ? () => _pushModule(context, 'notifications')
              : null,
        ),
        if (hrKpis.isNotEmpty) ...[
          const SizedBox(height: 14),
          // HR Operations Soft-Glass KPI Grid (only enabled modules)
          BusinzBentoGrid(
            minTileHeight: 92,
            children: hrKpis,
          ),
        ],

        if (hasApprovals && totalApprovals > 0) ...[
          const SizedBox(height: 14),
          _NeoActionBanner(
            title: '$totalApprovals HR approvals waiting',
            subtitle: [
              if (user.hasModule('leave')) '$pendingLeaves leaves',
              if (user.hasModule('finance_claims')) '$pendingClaims claims',
              if (user.hasModule('shift')) '$pendingShifts shift requests',
            ].join(' · '),
            buttonLabel: 'Review',
            onPressed: () => _pushModule(context, 'approvals'),
          ),
        ],

        if (hasFaceAttendance) ...[
          const SizedBox(height: 14),
          // Personal shift status (Attendance tab / card opens Face Camera)
          BusinzGradientAttendanceCard(
            title: "Today's Shift",
            subtitle: parsedShift.shiftWindow.isNotEmpty
                ? parsedShift.shiftWindow
                : parsedShift.shiftName,
            statusLabel: '',
            secondaryText: parsedShift.isCompleted
                ? 'In ${parsedShift.checkInDisplay} · Out ${parsedShift.checkOutDisplay} · Shift Completed'
                : (parsedShift.canCheckOut || parsedShift.isCheckedIn)
                    ? 'In ${parsedShift.checkInDisplay} · Tap to Punch Out'
                    : 'Not Punched In · Tap to Punch In',
            isOnDuty: parsedShift.canCheckOut || parsedShift.isCheckedIn,
            isCompleted: parsedShift.isCompleted,
            onTap: () => widget.onNavigateTab('face_attendance'),
          ),
        ],

        if (hasAttendance) ...[
          const SizedBox(height: 16),
          RepaintBoundary(
            child: _AttendanceDonutCard(
              present: present,
              absent: absent,
              late: late,
              onDuty: onDuty,
              onLeave: onLeave,
              isHoliday: isHoliday,
              holidayName: holidayName,
              isWeekOff: isWeekOff,
              total: totalStaff,
            ),
          ),
          const SizedBox(height: 12),
          RepaintBoundary(
            child: _AttendanceTrendCard(
              rows: data.trend,
              totalEmployees: totalStaff,
            ),
          ),
        ],
        const SizedBox(height: 20),

        _buildQuickActionsSection(
          context,
          user,
          matrix,
          title: 'HR Operations',
        ),
      ],
    );
  }

  // ===========================================================================
  // 3. ACCOUNTS & FINANCE DASHBOARD
  // ===========================================================================

  Widget _buildAccountsDashboard(
    BuildContext context,
    AppUser user,
    PermissionMatrix? matrix,
    _DashboardData data,
    int unread,
  ) {
    final pendingPayouts = data.pendingDisbursementCount;
    final pendingAmount = data.pendingDisbursementAmount;
    final parsedShift = _ParsedShiftHero.fromShiftStatus(data.shiftStatus);
    final leaveBal = _totalAvailableLeave(data.leaveBalance);
    final leaveBalStr = leaveBal.toStringAsFixed(leaveBal % 1 == 0 ? 0 : 1);

    final shiftSubtitle = parsedShift.shiftWindow.isNotEmpty
        ? parsedShift.shiftWindow
        : parsedShift.shiftName;
    final shiftSecondary = parsedShift.isCompleted
        ? 'In ${parsedShift.checkInDisplay} · Out ${parsedShift.checkOutDisplay} · Shift Completed'
        : (parsedShift.canCheckOut || parsedShift.isCheckedIn)
            ? 'In ${parsedShift.checkInDisplay} · Tap to Punch Out'
            : 'Not Punched In · Tap to Punch In';

    final hasFaceAttendance = user.hasModule('face_attendance');
    final hasAttendanceLog = user.hasModule('attendance_log');
    final hasOvertime = user.hasModule('overtime');
    final hasLeave = user.hasModule('leave');
    final hasDistribution = user.hasModule('accounts_payment');

    final accountsKpis = <Widget>[
      if (hasAttendanceLog)
        BusinzKpiCard(
          label: 'Attendance',
          value: data.myPresentDaysLabel,
          unitOrSecondary: '/ ${data.elapsedWorkingDays}',
          icon: Icons.calendar_today_outlined,
          pastelColor: AppTokens.pastelMint,
          accentColor: AppTokens.brandPrimary,
          onTap: () => _pushModule(context, 'attendance_log'),
        ),
      if (hasOvertime)
        BusinzKpiCard(
          label: 'Overtime Hrs',
          value: OvertimeCalculator.formatKpiHours(data.myOvertimeHours),
          unitOrSecondary: 'h',
          subtitle: data.myOvertimeAmount > 0
              ? formatInr(data.myOvertimeAmount)
              : null,
          icon: Icons.access_time_rounded,
          pastelColor: AppTokens.pastelBlue,
          accentColor: AppTokens.brandPrimary,
          onTap: () => _pushModule(context, 'overtime'),
        ),
      if (hasLeave)
        BusinzKpiCard(
          label: 'Leave Balance',
          value: leaveBalStr,
          unitOrSecondary: 'Days',
          icon: Icons.beach_access_outlined,
          pastelColor: AppTokens.pastelAmber,
          accentColor: AppTokens.brandPrimary,
          onTap: () => widget.onNavigateTab('leave'),
        ),
      if (hasDistribution)
        BusinzKpiCard(
          label: 'Pending Distribution',
          value: '$pendingPayouts',
          unitOrSecondary: 'Pending',
          icon: Icons.pending_actions_outlined,
          pastelColor: AppTokens.pastelLavender,
          accentColor: AppTokens.brandPrimary,
          onTap: () => _pushModule(context, 'accounts_payment'),
        ),
    ];

    return ListView(
      scrollCacheExtent: const ScrollCacheExtent.pixels(600),
      physics: const AlwaysScrollableScrollPhysics(),
      padding: const EdgeInsets.fromLTRB(
        18,
        14,
        18,
        AppTokens.floatingNavClearance + 18,
      ),
      children: [
        BusinzAppHeader(
          name: user.name,
          subtitle: _headerSubtitle(user),
          avatarUrl: user.avatarUrl,
          unreadCount: unread,
          onAvatarTap: () => _pushModule(context, 'profile'),
          onNotificationsTap: user.hasModule('notifications')
              ? () => _pushModule(context, 'notifications')
              : null,
        ),
        if (hasFaceAttendance) ...[
          const SizedBox(height: 16),
          // Soft-Glass "Today's Shift" Hero Card (Accounts staff are also employees)
          BusinzGradientAttendanceCard(
            title: "Today's Shift",
            subtitle: shiftSubtitle,
            secondaryText: shiftSecondary,
            isOnDuty: parsedShift.canCheckOut || parsedShift.isCheckedIn,
            isCompleted: parsedShift.isCompleted,
            onTap: () => widget.onNavigateTab('face_attendance'),
          ),
        ],
        if (accountsKpis.isNotEmpty) ...[
          const SizedBox(height: 14),
          // Approved KPI Cards for Accounts Home (filtered by enabled modules):
          BusinzBentoGrid(
            minTileHeight: 86,
            children: accountsKpis,
          ),
        ],

        if (hasDistribution && pendingPayouts > 0) ...[
          const SizedBox(height: 14),
          _NeoActionBanner(
            title: '$pendingPayouts approved disbursements waiting',
            subtitle: 'Total payout queue: ${formatInr(pendingAmount)}',
            buttonLabel: 'Open Desk',
            onPressed: () => _pushModule(context, 'accounts_payment'),
          ),
        ],

        const SizedBox(height: 18),
        _buildQuickActionsSection(
          context,
          user,
          matrix,
          title: 'Finance & Self-Service',
        ),
      ],
    );
  }

  // ===========================================================================
  // 4. CEO EXECUTIVE DASHBOARD (STRICTLY NO FACE ATTENDANCE / NO PUNCH UI)
  // ===========================================================================

  Widget _buildCeoDashboard(
    BuildContext context,
    AppUser user,
    PermissionMatrix? matrix,
    _DashboardData data,
    int unread,
  ) {
    final present = _num(data.summary, ['presentCount', 'present']);
    final absent = _num(data.summary, ['absentCount', 'absent']);
    final late = _num(data.summary, ['lateCount', 'late']);
    final onDuty = _num(data.summary, ['onDutyCount', 'onDuty']);
    final onLeave = _num(data.summary, ['onLeaveCount', 'onLeave']);
    final totalStaff = _num(data.summary, ['totalEmployees', 'total']);
    final isHoliday = data.summary['isHoliday'] == true;
    final holidayName = (data.summary['holidayName'] ?? '').toString().trim();
    final isWeekOff = data.summary['isWeekOff'] == true;

    final pendingLeaves = data.pendingLeavesCount;
    final pendingClaims = data.pendingApprovalClaimsCount;
    final pendingShifts = data.pendingShiftsCount;
    final pendingPettyCash = data.pendingPettyCashApprovalCount;
    final pendingAdvances = data.pendingAdvanceApprovalCount;
    final totalApprovals = pendingLeaves +
        pendingClaims +
        pendingShifts +
        pendingPettyCash +
        pendingAdvances;

    final openTasks = data.openTasksCount;
    final overdueTasks = data.overdueTasksCount;

    final hasAttendance = user.hasModule('attendance_log') ||
        user.hasModule('attendance') ||
        user.hasModule('face_attendance');
    final hasAttendanceLog = user.hasModule('attendance_log');
    final hasApprovals = user.hasModule('approvals');
    final hasTasks = user.hasModule('tasks');
    final hasClaims = user.hasModule('finance_claims');

    final ceoKpis = <Widget>[
      if (hasAttendance)
        BusinzKpiCard(
          label: 'Workforce Present',
          value: '$present',
          unitOrSecondary: '/ $totalStaff',
          subtitle: '$late late · $absent absent',
          icon: Icons.how_to_reg_outlined,
          pastelColor: AppTokens.pastelMint,
          accentColor: AppTokens.brandPrimary,
          onTap: hasAttendanceLog
              ? () => _pushModule(context, 'attendance_log')
              : null,
        ),
      if (hasApprovals)
        BusinzKpiCard(
          label: 'Pending Approvals',
          value: '$totalApprovals',
          subtitle: [
            if (user.hasModule('leave')) '$pendingLeaves leave',
            if (hasClaims) '$pendingClaims claim',
            if (user.hasModule('shift')) '$pendingShifts shift',
          ].join(' · '),
          icon: Icons.fact_check_outlined,
          pastelColor: AppTokens.pastelAmber,
          accentColor: AppTokens.brandPrimary,
          onTap: () => _pushModule(context, 'approvals'),
        ),
      if (hasTasks)
        BusinzKpiCard(
          label: 'Open Tasks',
          value: '$openTasks',
          subtitle: overdueTasks > 0 ? '$overdueTasks overdue' : 'On track',
          icon: Icons.check_box_outlined,
          pastelColor: AppTokens.pastelBlue,
          accentColor: AppTokens.brandPrimary,
          onTap: () => widget.onNavigateTab('tasks'),
        ),
      if (hasClaims)
        BusinzKpiCard(
          label: 'Finance & Claims',
          value: '${data.claims.length}',
          subtitle:
              pendingClaims > 0 ? '$pendingClaims pending' : 'All reviewed',
          icon: Icons.receipt_long_outlined,
          pastelColor: AppTokens.pastelLavender,
          accentColor: AppTokens.brandPrimary,
          onTap: () => _pushModule(context, 'field_allowance'),
        ),
    ];

    return ListView(
      scrollCacheExtent: const ScrollCacheExtent.pixels(600),
      physics: const AlwaysScrollableScrollPhysics(),
      padding: const EdgeInsets.fromLTRB(
        16,
        12,
        16,
        AppTokens.floatingNavClearance + 16,
      ),
      children: [
        BusinzAppHeader(
          name: user.name,
          subtitle: _headerSubtitle(user),
          avatarUrl: user.avatarUrl,
          unreadCount: unread,
          onAvatarTap: () => _pushModule(context, 'profile'),
          onNotificationsTap: user.hasModule('notifications')
              ? () => _pushModule(context, 'notifications')
              : null,
        ),
        if (ceoKpis.isNotEmpty) ...[
          const SizedBox(height: 14),
          // Executive Soft-Glass KPI Grid (only enabled modules)
          BusinzBentoGrid(
            minTileHeight: 92,
            children: ceoKpis,
          ),
        ],

        if (hasAttendance) ...[
          const SizedBox(height: 16),
          RepaintBoundary(
            child: _AttendanceDonutCard(
              present: present,
              absent: absent,
              late: late,
              onDuty: onDuty,
              onLeave: onLeave,
              isHoliday: isHoliday,
              holidayName: holidayName,
              isWeekOff: isWeekOff,
              total: totalStaff,
            ),
          ),
          const SizedBox(height: 12),
          RepaintBoundary(
            child: _AttendanceTrendCard(
              rows: data.trend,
              totalEmployees: totalStaff,
            ),
          ),
        ],
        const SizedBox(height: 20),

        _buildQuickActionsSection(
          context,
          user,
          matrix,
          title: 'Executive Workspace',
        ),
      ],
    );
  }

  static bool _isTaskDone(Map<String, dynamic> t) {
    final status =
        (t['overallStatus'] ?? t['overall_status'] ?? t['status'] ?? '')
            .toString()
            .toLowerCase();
    return status.contains('complete') ||
        status.contains('closed') ||
        status == 'draft';
  }

  static bool _isTaskForUser(Map<String, dynamic> t, AppUser user) {
    final myName = user.name.trim().toLowerCase();
    bool matches(dynamic raw) {
      if (raw == null) return false;
      if (user.matchesIdentity(raw)) return true;
      final clean = raw
          .toString()
          .trim()
          .toLowerCase()
          .replaceAll(RegExp(r'\s*\([^)]*\)\s*$'), '')
          .trim();
      return clean.isNotEmpty && myName.isNotEmpty && clean == myName;
    }

    final assignees = t['assignees'];
    if (assignees is List && assignees.isNotEmpty) {
      return assignees.any((a) {
        if (a is String) return matches(a);
        if (a is Map) {
          return matches(a['employeeId']) ||
              matches(a['employee_id']) ||
              matches(a['id']) ||
              matches(a['employeeEmail']) ||
              matches(a['email']) ||
              matches(a['employeeName']) ||
              matches(a['name']);
        }
        return false;
      });
    }
    final assignedEmps = t['assignedEmployees'];
    if (assignedEmps is List && assignedEmps.isNotEmpty) {
      return assignedEmps.any(matches);
    }
    return matches(t['responsiblePersonId']) ||
        matches(t['responsible_person_id']) ||
        matches(t['responsiblePersonName']) ||
        matches(t['responsible_person_name']);
  }

  static int _num(Map<String, dynamic> map, List<String> keys) {
    for (final key in keys) {
      final value = map[key];
      if (value is num) return value.round();
      final parsed = int.tryParse(value?.toString() ?? '');
      if (parsed != null) return parsed;
    }
    return 0;
  }

  static double _totalAvailableLeave(Map<String, dynamic> raw) {
    final direct = double.tryParse('${raw['totalPaidRemaining'] ?? ''}');
    if (direct != null) return direct;
    if (raw['categories'] is List) {
      double sum = 0;
      for (final item in raw['categories'] as List) {
        if (item is Map && item['isPaid'] != false) {
          sum += double.tryParse(
                  '${item['remainingDays'] ?? item['remaining'] ?? 0}') ??
              0;
        }
      }
      return sum;
    }
    double sum = 0;
    for (final entry in raw.entries) {
      final v = entry.value;
      if (v is Map) {
        final avail = double.tryParse(
                '${v['available'] ?? v['remaining'] ?? v['balance'] ?? 0}') ??
            0;
        sum += avail;
      } else if (v is num && entry.key.toLowerCase().contains('avail')) {
        sum += v.toDouble();
      }
    }
    return sum;
  }
}

class _NeoActionBanner extends StatelessWidget {
  const _NeoActionBanner({
    required this.title,
    required this.subtitle,
    required this.buttonLabel,
    required this.onPressed,
  });

  final String title;
  final String subtitle;
  final String buttonLabel;
  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return BusinzGlossCard(
      padding: const EdgeInsets.all(14),
      tintColor: AppTokens.pastelFor(context, AppTokens.pastelAmber),
      borderColor: AppTokens.warning.withValues(alpha: 0.34),
      glossStrength: 0.9,
      child: Row(
        children: [
          BusinzGlossIconBadge(
            icon: Icons.notifications_active_rounded,
            iconColor: AppTokens.warning,
            tintColor: AppTokens.pastelFor(context, AppTokens.pastelAmber),
            size: 42,
            iconSize: 20,
            radius: 13,
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  title,
                  style: TextStyle(
                    fontWeight: FontWeight.w800,
                    fontSize: 13.5,
                    color: scheme.onSurface,
                  ),
                ),
                const SizedBox(height: 2),
                Text(
                  subtitle,
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: Theme.of(context).textTheme.bodySmall,
                ),
              ],
            ),
          ),
          const SizedBox(width: 8),
          Container(
            decoration: BoxDecoration(
              gradient: const LinearGradient(
                colors: AppTokens.glossyBrandGradient,
                begin: Alignment.topCenter,
                end: Alignment.bottomCenter,
              ),
              borderRadius: BorderRadius.circular(14),
              boxShadow: AppTokens.glossyButtonShadow(AppTokens.brandPrimary),
            ),
            child: CustomPaint(
              foregroundPainter: const AppleSpecularRimPainter(
                borderRadius: 14,
                isDark: false,
                isColoredSurface: true,
                glossStrength: 1.0,
              ),
              child: Material(
                color: Colors.transparent,
                borderRadius: BorderRadius.circular(14),
                child: InkWell(
                  onTap: onPressed,
                  borderRadius: BorderRadius.circular(14),
                  child: Padding(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 15,
                      vertical: 10,
                    ),
                    child: Text(
                      buttonLabel,
                      style: const TextStyle(
                        fontSize: 12.5,
                        fontWeight: FontWeight.w800,
                        color: Colors.white,
                      ),
                    ),
                  ),
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _ParsedShiftHero {
  const _ParsedShiftHero({
    required this.shiftName,
    required this.checkInDisplay,
    required this.checkOutDisplay,
    required this.shiftEndDisplay,
    required this.shiftWindow,
    required this.canCheckIn,
    required this.canCheckOut,
    required this.isCheckedIn,
    required this.isCompleted,
  });

  final String shiftName;
  final String checkInDisplay;
  final String checkOutDisplay;
  final String shiftEndDisplay;
  final String shiftWindow;
  final bool canCheckIn;
  final bool canCheckOut;
  final bool isCheckedIn;
  final bool isCompleted;

  static String _fmtTime(dynamic raw) {
    final value = raw?.toString().trim() ?? '';
    if (value.isEmpty || value == '--:--' || value == '-') return '';
    final parsed = DateTime.tryParse(value);
    if (parsed != null) {
      return DateFormat('hh:mm a').format(parsed.toLocal());
    }
    return value;
  }

  factory _ParsedShiftHero.fromShiftStatus(Map<String, dynamic> raw) {
    final assigned = raw['assignedShift'] is Map
        ? Map<String, dynamic>.from(raw['assignedShift'] as Map)
        : const <String, dynamic>{};
    final record = raw['todayRecord'] is Map
        ? Map<String, dynamic>.from(raw['todayRecord'] as Map)
        : raw['activeAttendance'] is Map
            ? Map<String, dynamic>.from(raw['activeAttendance'] as Map)
            : const <String, dynamic>{};

    final shiftName = (assigned['shiftName'] ??
            assigned['name'] ??
            raw['shiftName'] ??
            raw['shift_name'] ??
            'Assigned Shift')
        .toString()
        .trim();

    final checkInRaw = record['checkIn'] ??
        record['check_in'] ??
        raw['checkInTime'] ??
        raw['check_in'];
    final checkOutRaw = record['checkOut'] ??
        record['check_out'] ??
        raw['checkOutTime'] ??
        raw['check_out'];

    final checkInDisplay = _fmtTime(checkInRaw);
    final checkOutDisplay = _fmtTime(checkOutRaw);
    final shiftStart = (raw['shiftStartDisplay'] ?? assigned['startTime'] ?? '')
        .toString()
        .trim();
    final shiftEnd =
        (raw['shiftEndDisplay'] ?? assigned['endTime'] ?? '').toString().trim();
    final window = shiftStart.isNotEmpty && shiftEnd.isNotEmpty
        ? '$shiftStart – $shiftEnd'
        : '';

    final stateStr = (raw['state'] ?? '').toString().trim().toUpperCase();
    final recStatus = (record['status'] ?? '').toString().trim().toLowerCase();
    final isExpiredMissPunch = recStatus.contains('missing punch') ||
        recStatus.contains('missed punch') ||
        recStatus == 'mu';
    final canIn = raw['canCheckIn'] == true;
    final canOut = raw['canCheckOut'] == true;
    final hasIn = checkInDisplay.isNotEmpty;
    final hasOut = checkOutDisplay.isNotEmpty;

    final isCompleted = !isExpiredMissPunch &&
        ((hasIn && hasOut) ||
            (stateStr == 'WAITING_FOR_NEXT_SHIFT' && hasIn && hasOut));
    final isCheckedIn = !isCompleted &&
        !isExpiredMissPunch &&
        !canIn &&
        (canOut ||
            stateStr == 'CHECKED_IN' ||
            (hasIn &&
                !hasOut &&
                stateStr != 'UPCOMING' &&
                stateStr != 'CHECK_IN_AVAILABLE'));

    return _ParsedShiftHero(
      shiftName: shiftName.isEmpty ? 'Assigned Shift' : shiftName,
      checkInDisplay: checkInDisplay,
      checkOutDisplay: checkOutDisplay,
      shiftEndDisplay: shiftEnd,
      shiftWindow: window,
      canCheckIn: canIn,
      canCheckOut: canOut,
      isCheckedIn: isCheckedIn,
      isCompleted: isCompleted,
    );
  }
}

class _AttendanceDonutCard extends StatelessWidget {
  const _AttendanceDonutCard({
    required this.present,
    required this.absent,
    required this.late,
    required this.onDuty,
    required this.total,
    this.onLeave = 0,
    this.isHoliday = false,
    this.holidayName = '',
    this.isWeekOff = false,
  });

  final int present;
  final int absent;
  final int late;
  final int onDuty;
  final int total;
  final int onLeave;
  final bool isHoliday;
  final String holidayName;
  final bool isWeekOff;

  @override
  Widget build(BuildContext context) {
    final onTime = (present - late).clamp(0, present);
    final values = [onTime, late, absent, onDuty, if (onLeave > 0) onLeave];
    final colors = [
      AppTokens.brandEmerald,
      AppTokens.warning,
      AppTokens.danger,
      AppTokens.info,
      if (onLeave > 0) const Color(0xFF7C3AED),
    ];
    final labels = [
      'On Time',
      'Late',
      'Absent',
      'On Duty',
      if (onLeave > 0) 'On Leave',
    ];
    final offDayLabel = isHoliday
        ? (holidayName.isNotEmpty ? 'Holiday · $holidayName' : 'Company Holiday')
        : (isWeekOff ? 'Weekly Off' : null);

    return BusinzGlossCard(
      padding: const EdgeInsets.all(16),
      glossStrength: 0.95,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  "Today's Attendance",
                  style: Theme.of(context).textTheme.titleMedium,
                ),
              ),
              if (offDayLabel != null)
                Container(
                  padding:
                      const EdgeInsets.symmetric(horizontal: 9, vertical: 3),
                  decoration: BoxDecoration(
                    color: (isHoliday ? AppTokens.info : const Color(0xFF7C3AED))
                        .withValues(alpha: 0.12),
                    borderRadius: BorderRadius.circular(999),
                  ),
                  child: Text(
                    offDayLabel,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      fontSize: 11,
                      fontWeight: FontWeight.w700,
                      color:
                          isHoliday ? AppTokens.info : const Color(0xFF7C3AED),
                    ),
                  ),
                ),
            ],
          ),
          const SizedBox(height: 14),
          Row(
            children: [
              SizedBox.square(
                dimension: 108,
                child: CustomPaint(
                  painter: _DonutPainter(values: values, colors: colors),
                  child: Center(
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Text(
                          '$total',
                          style: AppTokens.kpiStyle(context, size: 22),
                        ),
                        Text('Staff',
                            style: Theme.of(context).textTheme.labelSmall),
                      ],
                    ),
                  ),
                ),
              ),
              const SizedBox(width: 20),
              Expanded(
                child: Column(
                  children: List.generate(
                    labels.length,
                    (i) => Padding(
                      padding: const EdgeInsets.symmetric(vertical: 4),
                      child: Row(
                        children: [
                          Container(
                            width: 9,
                            height: 9,
                            decoration: BoxDecoration(
                              color: colors[i],
                              shape: BoxShape.circle,
                            ),
                          ),
                          const SizedBox(width: 8),
                          Expanded(
                            child: Text(
                              labels[i],
                              style: Theme.of(context).textTheme.bodySmall,
                            ),
                          ),
                          Text(
                            '${values[i]}',
                            style: AppTokens.kpiStyle(context, size: 15),
                          ),
                        ],
                      ),
                    ),
                  ),
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

class _DonutPainter extends CustomPainter {
  const _DonutPainter({required this.values, required this.colors});
  final List<int> values;
  final List<Color> colors;

  @override
  void paint(Canvas canvas, Size size) {
    final total = values.fold<int>(0, (sum, value) => sum + value);
    final rect = Offset.zero & size;
    final paint = Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = 12
      ..strokeCap = StrokeCap.round;
    if (total == 0) {
      paint.color = const Color(0xFFE2E8F0);
      canvas.drawArc(rect.deflate(9), 0, 6.28319, false, paint);
      return;
    }
    var start = -1.5708;
    for (var i = 0; i < values.length; i++) {
      if (values[i] == 0) continue;
      final sweep = values[i] / total * 6.28319;
      paint.color = colors[i];
      canvas.drawArc(rect.deflate(9), start, sweep, false, paint);
      start += sweep;
    }
  }

  @override
  bool shouldRepaint(covariant _DonutPainter oldDelegate) =>
      oldDelegate.values.toString() != values.toString();
}

class _AttendanceTrendCard extends StatelessWidget {
  const _AttendanceTrendCard({
    required this.rows,
    required this.totalEmployees,
  });

  final List<List<Map<String, dynamic>>> rows;
  final int totalEmployees;

  @override
  Widget build(BuildContext context) {
    final today = DateTime.now();
    return BusinzGlossCard(
      padding: const EdgeInsets.all(16),
      glossStrength: 0.95,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            '7-Day Attendance Trend',
            style: Theme.of(context).textTheme.titleMedium,
          ),
          const SizedBox(height: 14),
          SizedBox(
            height: 118,
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.end,
              children: List.generate(7, (index) {
                final dayRows = index < rows.length ? rows[index] : const [];
                final attended = dayRows.where((row) {
                  final status =
                      (row['status'] ?? '').toString().trim().toLowerCase();
                  return status.contains('present') ||
                      status.contains('late') ||
                      status.contains('half') ||
                      status.contains('duty');
                }).length;
                final denom = totalEmployees > 0
                    ? totalEmployees
                    : dayRows.isEmpty
                        ? 1
                        : dayRows.length;
                final ratio = (attended / denom).clamp(0.0, 1.0);
                final day = today.subtract(Duration(days: 6 - index));
                return Expanded(
                  child: Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 4),
                    child: Column(
                      mainAxisAlignment: MainAxisAlignment.end,
                      children: [
                        Text(
                          '${(ratio * 100).round()}%',
                          style: Theme.of(context)
                              .textTheme
                              .labelSmall
                              ?.copyWith(fontSize: 10.5),
                        ),
                        const SizedBox(height: 4),
                        Container(
                          height: 66 * ratio + 4,
                          decoration: BoxDecoration(
                            gradient: LinearGradient(
                              begin: Alignment.topCenter,
                              end: Alignment.bottomCenter,
                              colors: index == 6
                                  ? AppTokens.glossyBrandGradient
                                  : [
                                      AppTokens.brandGlow
                                          .withValues(alpha: 0.60),
                                      AppTokens.brandPrimary
                                          .withValues(alpha: 0.36),
                                    ],
                            ),
                            borderRadius: BorderRadius.circular(9),
                            boxShadow: index == 6
                                ? [
                                    BoxShadow(
                                      color: AppTokens.brandPrimary
                                          .withValues(alpha: 0.28),
                                      blurRadius: 8,
                                      offset: const Offset(0, 3),
                                    ),
                                  ]
                                : null,
                          ),
                        ),
                        const SizedBox(height: 6),
                        Text(
                          DateFormat('E').format(day).substring(0, 1),
                          style: Theme.of(context).textTheme.labelSmall,
                        ),
                      ],
                    ),
                  ),
                );
              }),
            ),
          ),
        ],
      ),
    );
  }
}

class _NeoQuickActionsGrid extends StatelessWidget {
  const _NeoQuickActionsGrid({
    required this.user,
    required this.matrix,
    required this.onNavigateTab,
    required this.items,
  });

  final AppUser user;
  final PermissionMatrix? matrix;
  final ValueChanged<String> onNavigateTab;
  final List<QuickActionTileSpec> items;

  @override
  Widget build(BuildContext context) {
    final visible = items
        .where((item) => matrix?.canAccessModule(item.moduleKey, user) ?? true)
        .toList(growable: false);
    final scheme = Theme.of(context).colorScheme;

    return LayoutBuilder(
      builder: (context, constraints) {
        final cols = constraints.maxWidth < 310 ? 3 : 4;
        final textScale = MediaQuery.textScalerOf(context).scale(1.0);
        final tileHeight = (76 * textScale.clamp(1.0, 1.35)).ceilToDouble();
        final isDark = Theme.of(context).brightness == Brightness.dark;
        final iconColor =
            isDark ? const Color(0xFF2DD4BF) : AppTokens.brandPrimary;

        return GridView.builder(
          shrinkWrap: true,
          padding: EdgeInsets.zero,
          physics: const NeverScrollableScrollPhysics(),
          itemCount: visible.length,
          gridDelegate: SliverGridDelegateWithFixedCrossAxisCount(
            crossAxisCount: cols,
            crossAxisSpacing: 10,
            mainAxisSpacing: 10,
            mainAxisExtent: tileHeight,
          ),
          itemBuilder: (context, index) {
            final item = visible[index];
            return BusinzGlossCard(
              borderRadius: 19,
              glossStrength: 1.0,
              onTap: () => onNavigateTab(item.moduleKey),
              padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 8),
              child: Column(
                mainAxisAlignment: MainAxisAlignment.center,
                children: [
                  Icon(
                    item.icon,
                    color: index == 0 ? iconColor : scheme.onSurface,
                    size: 22,
                  ),
                  const SizedBox(height: 7),
                  Text(
                    item.label,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    textAlign: TextAlign.center,
                    style: Theme.of(context).textTheme.labelSmall?.copyWith(
                          fontWeight: FontWeight.w600,
                          color: scheme.onSurface,
                          fontSize: 11.5,
                        ),
                  ),
                ],
              ),
            );
          },
        );
      },
    );
  }
}

class _QuickActionsPickerSheet extends StatefulWidget {
  const _QuickActionsPickerSheet({
    required this.user,
    required this.availableModules,
    required this.initialSelectedKeys,
    required this.onResetDefaults,
  });

  final AppUser user;
  final List<ModuleDefinition> availableModules;
  final List<String> initialSelectedKeys;
  final Future<void> Function() onResetDefaults;

  @override
  State<_QuickActionsPickerSheet> createState() =>
      _QuickActionsPickerSheetState();
}

class _QuickActionsPickerSheetState extends State<_QuickActionsPickerSheet> {
  late final List<String> _selectedOrder;

  @override
  void initState() {
    super.initState();
    final validKeys = widget.availableModules.map((m) => m.key).toSet();
    _selectedOrder =
        widget.initialSelectedKeys.where(validKeys.contains).toList();
  }

  void _toggle(String key) {
    setState(() {
      if (_selectedOrder.contains(key)) {
        _selectedOrder.remove(key);
      } else {
        _selectedOrder.add(key);
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final grouped = <ModuleSection, List<ModuleDefinition>>{};
    for (final mod in widget.availableModules) {
      grouped.putIfAbsent(mod.section, () => []).add(mod);
    }

    return DraggableScrollableSheet(
      expand: false,
      initialChildSize: 0.78,
      minChildSize: 0.5,
      maxChildSize: 0.92,
      builder: (context, scrollController) {
        return Column(
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(20, 0, 12, 10),
              child: Row(
                children: [
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          'Customize Quick Actions',
                          style: Theme.of(context)
                              .textTheme
                              .titleLarge
                              ?.copyWith(fontWeight: FontWeight.w800),
                        ),
                        const SizedBox(height: 2),
                        Text(
                          'Select modules to show on Home · ${_selectedOrder.length} selected',
                          style: Theme.of(context).textTheme.bodySmall,
                        ),
                      ],
                    ),
                  ),
                  TextButton(
                    onPressed: widget.onResetDefaults,
                    child: const Text('Reset'),
                  ),
                ],
              ),
            ),
            const Divider(height: 1),
            Expanded(
              child: ListView(
                controller: scrollController,
                padding: const EdgeInsets.fromLTRB(16, 12, 16, 16),
                children: [
                  for (final entry in grouped.entries) ...[
                    Padding(
                      padding: const EdgeInsets.fromLTRB(4, 6, 4, 8),
                      child: Text(
                        entry.key.label,
                        style:
                            Theme.of(context).textTheme.labelMedium?.copyWith(
                                  color: scheme.onSurfaceVariant,
                                  fontWeight: FontWeight.w700,
                                  letterSpacing: 0.2,
                                ),
                      ),
                    ),
                    ...entry.value.map((mod) {
                      final isSelected = _selectedOrder.contains(mod.key);
                      final spec = quickActionTileFor(mod.key, widget.user);
                      return Padding(
                        padding: const EdgeInsets.only(bottom: 8),
                        child: Material(
                          color: isSelected
                              ? AppTokens.brandPrimary.withValues(alpha: 0.08)
                              : scheme.surface,
                          borderRadius: BorderRadius.circular(14),
                          clipBehavior: Clip.antiAlias,
                          child: InkWell(
                            onTap: () => _toggle(mod.key),
                            child: Container(
                              padding: const EdgeInsets.symmetric(
                                horizontal: 12,
                                vertical: 10,
                              ),
                              decoration: BoxDecoration(
                                borderRadius: BorderRadius.circular(14),
                                border: Border.all(
                                  color: isSelected
                                      ? AppTokens.brandPrimary
                                          .withValues(alpha: 0.45)
                                      : scheme.outlineVariant,
                                ),
                              ),
                              child: Row(
                                children: [
                                  Container(
                                    width: 38,
                                    height: 38,
                                    decoration: BoxDecoration(
                                      color: isSelected
                                          ? AppTokens.brandPrimary
                                              .withValues(alpha: 0.14)
                                          : scheme.surfaceContainerHighest,
                                      borderRadius: BorderRadius.circular(11),
                                    ),
                                    child: Icon(
                                      spec.icon,
                                      size: 20,
                                      color: isSelected
                                          ? AppTokens.brandPrimary
                                          : scheme.onSurfaceVariant,
                                    ),
                                  ),
                                  const SizedBox(width: 12),
                                  Expanded(
                                    child: Column(
                                      crossAxisAlignment:
                                          CrossAxisAlignment.start,
                                      children: [
                                        Text(
                                          mod.resolveTitle(widget.user),
                                          style: TextStyle(
                                            fontWeight: FontWeight.w700,
                                            fontSize: 14,
                                            color: scheme.onSurface,
                                          ),
                                        ),
                                        const SizedBox(height: 1),
                                        Text(
                                          mod.resolveSubtitle(widget.user),
                                          maxLines: 1,
                                          overflow: TextOverflow.ellipsis,
                                          style: Theme.of(context)
                                              .textTheme
                                              .bodySmall,
                                        ),
                                      ],
                                    ),
                                  ),
                                  Checkbox(
                                    value: isSelected,
                                    activeColor: AppTokens.brandPrimary,
                                    onChanged: (_) => _toggle(mod.key),
                                  ),
                                ],
                              ),
                            ),
                          ),
                        ),
                      );
                    }),
                  ],
                ],
              ),
            ),
            Container(
              padding: const EdgeInsets.fromLTRB(16, 10, 16, 16),
              decoration: BoxDecoration(
                color: scheme.surface,
                border: Border(top: BorderSide(color: scheme.outlineVariant)),
              ),
              child: SizedBox(
                width: double.infinity,
                child: FilledButton.icon(
                  onPressed: _selectedOrder.isEmpty
                      ? null
                      : () => Navigator.of(context).pop(
                            List<String>.from(_selectedOrder),
                          ),
                  icon: const Icon(Icons.check_rounded, size: 18),
                  label: Text(
                    _selectedOrder.isEmpty
                        ? 'Select at least 1 module'
                        : 'Save Quick Actions (${_selectedOrder.length})',
                  ),
                ),
              ),
            ),
          ],
        );
      },
    );
  }
}

class _DashboardData {
  _DashboardData({
    required this.summary,
    required this.leaves,
    required this.tasks,
    required this.shiftStatus,
    required this.leaveBalance,
    required this.claims,
    required this.pettyCash,
    required this.loans,
    required this.payroll,
    required this.shiftRequests,
    required this.trend,
    required this.myAttendance,
    this.holidays = const [],
    this.weeklySchedules = const [],
    this.myAttendanceRaw = const [],
    this.overtimeRecords = const [],
    this.otEmployees = const [],
    this.otShifts = const [],
    this.otShiftAssignments = const [],
    this.departmentOtPolicies = const [],
    this.employeeOtPolicies = const [],
    this.overtimePolicy,
    this.payrollConfig,
    this.currentEmployeeId = '',
    this.currentUserId = '',
    this.currentUserName = '',
    this.currentUserDepartment = '',
    this.currentUserDesignation = '',
    this.currentUserRole = '',
  });

  final Map<String, dynamic> summary;
  final List<Map<String, dynamic>> leaves;
  final List<Map<String, dynamic>> tasks;
  final Map<String, dynamic> shiftStatus;
  final Map<String, dynamic> leaveBalance;
  final List<Map<String, dynamic>> claims;
  final List<Map<String, dynamic>> pettyCash;
  final List<Map<String, dynamic>> loans;
  final List<Map<String, dynamic>> payroll;
  final List<Map<String, dynamic>> shiftRequests;
  final List<List<Map<String, dynamic>>> trend;
  final List<Map<String, dynamic>> myAttendance;
  final List<Map<String, dynamic>> holidays;
  final List<Map<String, dynamic>> weeklySchedules;
  final List<Map<String, dynamic>> myAttendanceRaw;
  final List<Map<String, dynamic>> overtimeRecords;
  final List<Map<String, dynamic>> otEmployees;
  final List<Map<String, dynamic>> otShifts;
  final List<Map<String, dynamic>> otShiftAssignments;
  final List<Map<String, dynamic>> departmentOtPolicies;
  final List<Map<String, dynamic>> employeeOtPolicies;
  final Map<String, dynamic>? overtimePolicy;
  final Map<String, dynamic>? payrollConfig;
  final String currentEmployeeId;
  final String currentUserId;
  final String currentUserName;
  final String currentUserDepartment;
  final String currentUserDesignation;
  final String currentUserRole;

  _DashboardData copyWith({
    Map<String, dynamic>? summary,
    List<Map<String, dynamic>>? leaves,
    List<Map<String, dynamic>>? tasks,
    Map<String, dynamic>? shiftStatus,
    Map<String, dynamic>? leaveBalance,
    List<Map<String, dynamic>>? claims,
    List<Map<String, dynamic>>? pettyCash,
    List<Map<String, dynamic>>? loans,
    List<Map<String, dynamic>>? payroll,
    List<Map<String, dynamic>>? shiftRequests,
    List<List<Map<String, dynamic>>>? trend,
    List<Map<String, dynamic>>? myAttendance,
    List<Map<String, dynamic>>? holidays,
    List<Map<String, dynamic>>? weeklySchedules,
    List<Map<String, dynamic>>? myAttendanceRaw,
    List<Map<String, dynamic>>? overtimeRecords,
    List<Map<String, dynamic>>? otEmployees,
    List<Map<String, dynamic>>? otShifts,
    List<Map<String, dynamic>>? otShiftAssignments,
    List<Map<String, dynamic>>? departmentOtPolicies,
    List<Map<String, dynamic>>? employeeOtPolicies,
    Map<String, dynamic>? overtimePolicy,
    Map<String, dynamic>? payrollConfig,
  }) =>
      _DashboardData(
        summary: summary ?? this.summary,
        leaves: leaves ?? this.leaves,
        tasks: tasks ?? this.tasks,
        shiftStatus: shiftStatus ?? this.shiftStatus,
        leaveBalance: leaveBalance ?? this.leaveBalance,
        claims: claims ?? this.claims,
        pettyCash: pettyCash ?? this.pettyCash,
        loans: loans ?? this.loans,
        payroll: payroll ?? this.payroll,
        shiftRequests: shiftRequests ?? this.shiftRequests,
        trend: trend ?? this.trend,
        myAttendance: myAttendance ?? this.myAttendance,
        holidays: holidays ?? this.holidays,
        weeklySchedules: weeklySchedules ?? this.weeklySchedules,
        myAttendanceRaw: myAttendanceRaw ?? this.myAttendanceRaw,
        overtimeRecords: overtimeRecords ?? this.overtimeRecords,
        otEmployees: otEmployees ?? this.otEmployees,
        otShifts: otShifts ?? this.otShifts,
        otShiftAssignments: otShiftAssignments ?? this.otShiftAssignments,
        departmentOtPolicies: departmentOtPolicies ?? this.departmentOtPolicies,
        employeeOtPolicies: employeeOtPolicies ?? this.employeeOtPolicies,
        overtimePolicy: overtimePolicy ?? this.overtimePolicy,
        payrollConfig: payrollConfig ?? this.payrollConfig,
        currentEmployeeId: currentEmployeeId,
        currentUserId: currentUserId,
        currentUserName: currentUserName,
        currentUserDepartment: currentUserDepartment,
        currentUserDesignation: currentUserDesignation,
        currentUserRole: currentUserRole,
      );

  /// Compact local snapshot for instant stale-while-revalidate Home paint on cold open.
  /// Preserves self OT policy context so cold-boot OT matches Web immediately with zero wrong-policy flash.
  Map<String, dynamic> toSnapshotJson() {
    final codeLow = currentEmployeeId.trim().toLowerCase();
    final idLow = currentUserId.trim().toLowerCase();
    final selfOtEmps = otEmployees.where((e) {
      final c = (e['employeeId'] ?? e['employee_id'] ?? '')
          .toString()
          .trim()
          .toLowerCase();
      final u = (e['id'] ?? '').toString().trim().toLowerCase();
      return (codeLow.isNotEmpty && c == codeLow) ||
          (idLow.isNotEmpty && u == idLow);
    }).take(2).toList(growable: false);
    final selfAttRaw = myAttendanceRaw.where((r) {
      final rEmp = (r['employee_id'] ?? r['employeeId'] ?? '')
          .toString()
          .trim()
          .toLowerCase();
      return rEmp.isEmpty ||
          (codeLow.isNotEmpty && rEmp == codeLow) ||
          (idLow.isNotEmpty && rEmp == idLow);
    }).take(45).toList(growable: false);
    return {
      'summary': summary,
      'shiftStatus': shiftStatus,
      'leaveBalance': leaveBalance,
      'tasks': tasks.take(25).toList(growable: false),
      'leaves': leaves.take(25).toList(growable: false),
      'claims': claims.take(25).toList(growable: false),
      'pettyCash': pettyCash.take(25).toList(growable: false),
      'loans': loans.take(25).toList(growable: false),
      'shiftRequests': shiftRequests.take(25).toList(growable: false),
      'myAttendance': myAttendance.take(45).toList(growable: false),
      'holidays': holidays.take(40).toList(growable: false),
      'weeklySchedules': weeklySchedules.take(10).toList(growable: false),
      'myAttendanceRaw': selfAttRaw,
      'overtimeRecords': overtimeRecords.take(45).toList(growable: false),
      'otEmployees': selfOtEmps,
      'otShifts': otShifts.take(15).toList(growable: false),
      'departmentOtPolicies': departmentOtPolicies.take(40).toList(growable: false),
      'employeeOtPolicies': employeeOtPolicies.take(40).toList(growable: false),
      if (overtimePolicy != null) 'overtimePolicy': overtimePolicy,
      if (payrollConfig != null) 'payrollConfig': payrollConfig,
    };
  }

  static List<Map<String, dynamic>> _mapList(dynamic raw) => raw is List
      ? raw.whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList()
      : const <Map<String, dynamic>>[];

  factory _DashboardData.fromSnapshotJson(
    Map<String, dynamic> json,
    AppUser user,
  ) =>
      _DashboardData(
        summary: json['summary'] is Map
            ? Map<String, dynamic>.from(json['summary'] as Map)
            : const {},
        leaves: _mapList(json['leaves']),
        tasks: _mapList(json['tasks']),
        shiftStatus: json['shiftStatus'] is Map
            ? Map<String, dynamic>.from(json['shiftStatus'] as Map)
            : const {},
        leaveBalance: json['leaveBalance'] is Map
            ? Map<String, dynamic>.from(json['leaveBalance'] as Map)
            : const {},
        claims: _mapList(json['claims']),
        pettyCash: _mapList(json['pettyCash']),
        loans: _mapList(json['loans']),
        payroll: const [],
        shiftRequests: _mapList(json['shiftRequests']),
        trend: const [],
        myAttendance: _mapList(json['myAttendance']),
        holidays: _mapList(json['holidays']),
        weeklySchedules: _mapList(json['weeklySchedules']),
        myAttendanceRaw: _mapList(json['myAttendanceRaw']),
        overtimeRecords: _mapList(json['overtimeRecords']),
        otEmployees: _mapList(json['otEmployees']),
        otShifts: _mapList(json['otShifts']),
        departmentOtPolicies: _mapList(json['departmentOtPolicies']),
        employeeOtPolicies: _mapList(json['employeeOtPolicies']),
        overtimePolicy: json['overtimePolicy'] is Map
            ? Map<String, dynamic>.from(json['overtimePolicy'] as Map)
            : null,
        payrollConfig: json['payrollConfig'] is Map
            ? Map<String, dynamic>.from(json['payrollConfig'] as Map)
            : null,
        currentEmployeeId: user.employeeId,
        currentUserId: user.id,
        currentUserName: user.name,
        currentUserDepartment: user.department ?? '',
        currentUserDesignation: user.designation ?? '',
        currentUserRole: user.role,
      );

  late final List<Map<String, dynamic>> _thisMonthAttendance = () {
    final now = OvertimeCalculator.istNow();
    final monthPrefix =
        '${now.year}-${now.month.toString().padLeft(2, '0')}';
    final byDate = <String, Map<String, dynamic>>{};
    for (final row in myAttendance) {
      final rawDate = (row['shiftDate'] ??
              row['shift_date'] ??
              row['date'] ??
              row['attendance_date'] ??
              '')
          .toString()
          .trim();
      final dIso = rawDate.length >= 10 ? rawDate.substring(0, 10) : rawDate;
      if (!dIso.startsWith(monthPrefix)) continue;
      byDate.putIfAbsent(dIso, () => row);
    }
    return byDate.values.toList(growable: false);
  }();

  late final double myPresentDays = () {
    double total = 0;
    for (final row in _thisMonthAttendance) {
      final s = (row['status'] ?? '').toString().trim().toLowerCase();
      if (s.contains('half') || s == 'hd') {
        total += 0.5;
      } else if (s.contains('present') ||
          s.contains('late') ||
          s.contains('wfh') ||
          s.contains('duty') ||
          s.contains('field')) {
        total += 1.0;
      }
    }
    return total;
  }();

  String get myPresentDaysLabel => myPresentDays % 1 == 0
      ? '${myPresentDays.toInt()}'
      : myPresentDays.toStringAsFixed(1);

  late final int elapsedWorkingDays = () {
    final now = OvertimeCalculator.istNow();
    final mPad = now.month.toString().padLeft(2, '0');
    final monthStart = '${now.year}-$mPad-01';
    final todayIso =
        '${now.year}-$mPad-${now.day.toString().padLeft(2, '0')}';

    // Match self record from otEmployees if loaded for location / weeklyOff / joiningDate
    final codeLow = currentEmployeeId.trim().toLowerCase();
    final idLow = currentUserId.trim().toLowerCase();
    Map<String, dynamic>? selfEmp;
    for (final e in otEmployees) {
      final c = (e['employeeId'] ?? e['employee_id'] ?? '')
          .toString()
          .trim()
          .toLowerCase();
      final u = (e['id'] ?? '').toString().trim().toLowerCase();
      if ((codeLow.isNotEmpty && c == codeLow) ||
          (idLow.isNotEmpty && u == idLow)) {
        selfEmp = e;
        break;
      }
    }
    final selfProfile = selfEmp?['profile_data'] is Map
        ? Map<String, dynamic>.from(selfEmp!['profile_data'] as Map)
        : const <String, dynamic>{};
    final selfLocation = (selfEmp?['workLocation'] ??
            selfEmp?['work_location'] ??
            selfEmp?['branch'] ??
            selfEmp?['location'] ??
            selfProfile['workLocation'] ??
            selfProfile['branch'] ??
            '')
        .toString()
        .trim();
    final selfWeeklyOff = selfEmp?['weekly_off'] ??
        selfEmp?['weeklyOff'] ??
        selfProfile['weeklyOff'] ??
        (selfProfile['shiftDetails'] is Map
            ? (selfProfile['shiftDetails'] as Map)['weeklyOff']
            : null);
    final joinIso = normalizeCalendarDateOnly(
      selfEmp?['joiningDate'] ??
          selfEmp?['joining_date'] ??
          selfProfile['joiningDate'],
    );

    final holidayMap = buildHolidayMapForRange(
      holidays: holidays,
      employeeLocation: selfLocation,
      fromIso: monthStart,
      toIso: todayIso,
    );

    var count = 0;
    for (var day = 1; day <= now.day; day++) {
      final d = DateTime(now.year, now.month, day);
      final dIso = '${now.year}-$mPad-${day.toString().padLeft(2, '0')}';
      if (joinIso != null && dIso.compareTo(joinIso) < 0) continue;
      if (holidayMap.containsKey(dIso)) continue;
      if (PayrollCalculator.isDateWeeklyOff(d, selfWeeklyOff, weeklySchedules)) {
        continue;
      }
      count++;
    }
    final minExpected = myPresentDays.ceil();
    return count < minExpected ? minExpected : (count == 0 ? 1 : count);
  }();

  late final List<DailyOvertimeEntry> _myOvertimeEntries = () {
    final now = OvertimeCalculator.istNow();
    final fallbackSelf = <String, dynamic>{
      'id': currentUserId,
      'employeeId': currentEmployeeId,
      'employee_id': currentEmployeeId,
      'name': currentUserName,
      'department': currentUserDepartment,
      'designation': currentUserDesignation,
      'role': currentUserRole,
    };

    final assignedShift = shiftStatus['assignedShift'];
    final effectiveShifts = <Map<String, dynamic>>[
      ...otShifts,
      if (assignedShift is Map) Map<String, dynamic>.from(assignedShift),
    ];

    final combinedAttendance = <Map<String, dynamic>>[
      ...myAttendanceRaw,
      ...myAttendance,
    ];

    return OvertimeCalculator.buildDailyEntries(
      month: now.month,
      year: now.year,
      employees: otEmployees,
      attendanceRecords: combinedAttendance,
      overtimeRecords: overtimeRecords,
      departmentOtPolicies: departmentOtPolicies,
      employeeOtPolicies: employeeOtPolicies,
      overtimePolicy: overtimePolicy,
      payrollConfig: payrollConfig,
      shifts: effectiveShifts,
      shiftAssignments: otShiftAssignments,
      filterEmployeeId:
          currentEmployeeId.isNotEmpty ? currentEmployeeId : currentUserId,
      fallbackCurrentEmployee: fallbackSelf,
    );
  }();

  late final int myOvertimeMinutes = _myOvertimeEntries.fold<int>(
    0,
    (sum, e) => sum + e.effectiveOtMinutes,
  );

  late final double myOvertimeHours =
      ((myOvertimeMinutes / 60.0) * 100).roundToDouble() / 100;

  late final double myOvertimeAmount = () {
    final total = _myOvertimeEntries.fold<double>(
      0,
      (sum, e) => sum + (e.showAmount ? (e.amount ?? 0) : 0),
    );
    return (total * 100).roundToDouble() / 100;
  }();

  late final double myWorkingHours = () {
    double sum = 0;
    for (final row in _thisMonthAttendance) {
      final direct = double.tryParse(
        '${row['working_hours'] ?? row['workingHours'] ?? ''}',
      );
      if (direct != null && direct > 0) {
        sum += direct;
        continue;
      }
      final inTime =
          DateTime.tryParse('${row['check_in'] ?? row['checkIn'] ?? ''}');
      final outTime =
          DateTime.tryParse('${row['check_out'] ?? row['checkOut'] ?? ''}');
      if (inTime != null && outTime != null && outTime.isAfter(inTime)) {
        sum += outTime.difference(inTime).inMinutes / 60.0;
      }
    }
    return sum;
  }();

  late final int pendingLeavesCount = leaves
      .where((e) =>
          (e['status'] ?? '').toString().trim().toLowerCase() == 'pending')
      .length;

  late final int pendingApprovalClaimsCount = claims.where((e) {
    final s = (e['status'] ?? '').toString().trim().toUpperCase();
    return s == 'PENDING_APPROVAL' ||
        s == 'PENDING' ||
        s == 'PENDING_ADVANCE_APPROVAL' ||
        s == 'CLAIM_SUBMITTED' ||
        s == 'PENDING_SETTLEMENT_VERIFICATION' ||
        s == 'CORRECTION_REQUESTED' ||
        s == 'CORRECTION_REQUIRED';
  }).length;

  static bool _claimNeedsDisbursement(Map<String, dynamic> c) {
    final s = (c['status'] ?? '').toString().trim().toUpperCase();
    final advReq =
        c['advance_required'] != false && c['advanceRequired'] != false;
    final approvedAmt = double.tryParse(
            '${c['approved_amount'] ?? c['approvedAmount'] ?? 0}') ??
        0;
    final balReturnStatus =
        (c['balance_return_status'] ?? c['balanceReturnStatus'] ?? '')
            .toString()
            .trim()
            .toUpperCase();
    final allocated = double.tryParse(
            '${c['allocated_amount'] ?? c['allocatedAmount'] ?? 0}') ??
        0;
    final spent =
        double.tryParse('${c['total_spent'] ?? c['totalSpent'] ?? 0}') ?? 0;
    final returned = double.tryParse(
            '${c['returned_amount'] ?? c['returnedAmount'] ?? 0}') ??
        0;

    if ((s == 'APPROVED' || s == 'PENDING_DISTRIBUTION') &&
        advReq &&
        approvedAmt > 0) {
      return true;
    }
    if (s == 'PENDING_REIMBURSEMENT') {
      final bal = double.tryParse('${c['balance'] ?? 0}')?.abs() ?? 0;
      return (bal > 0 ? bal : spent) > 0;
    }
    if (balReturnStatus == 'SUBMITTED_TO_ACCOUNTS') {
      final settleAmt = returned > 0 ? returned : (allocated - spent).abs();
      return settleAmt > 0;
    }
    return false;
  }

  static double _claimDisbursementAmount(Map<String, dynamic> c) {
    final s = (c['status'] ?? '').toString().trim().toUpperCase();
    final balReturnStatus =
        (c['balance_return_status'] ?? c['balanceReturnStatus'] ?? '')
            .toString()
            .trim()
            .toUpperCase();
    final allocated = double.tryParse(
            '${c['allocated_amount'] ?? c['allocatedAmount'] ?? 0}') ??
        0;
    final spent =
        double.tryParse('${c['total_spent'] ?? c['totalSpent'] ?? 0}') ?? 0;
    final returned = double.tryParse(
            '${c['returned_amount'] ?? c['returnedAmount'] ?? 0}') ??
        0;
    if (s == 'PENDING_REIMBURSEMENT') {
      final bal = double.tryParse('${c['balance'] ?? 0}')?.abs() ?? 0;
      return bal > 0 ? bal : spent;
    }
    if (balReturnStatus == 'SUBMITTED_TO_ACCOUNTS') {
      return returned > 0 ? returned : (allocated - spent).abs();
    }
    return double.tryParse(
            '${c['approved_amount'] ?? c['approvedAmount'] ?? c['requested_amount'] ?? 0}') ??
        0;
  }

  late final int claimsReadyToDistribute =
      claims.where(_claimNeedsDisbursement).length;

  late final int pendingShiftsCount = shiftRequests
      .where((e) =>
          (e['status'] ?? '').toString().trim().toLowerCase() == 'pending')
      .length;

  late final int pendingPettyCashApprovalCount = pettyCash.where((e) {
    final s = (e['status'] ?? '').toString().trim().toUpperCase();
    return s == 'PENDING' ||
        s == 'PENDING_APPROVAL' ||
        s == 'PENDING_CEO_APPROVAL';
  }).length;

  late final int pendingAdvanceApprovalCount = loans
      .where((e) =>
          (e['status'] ?? '').toString().trim().toLowerCase() == 'pending')
      .length;

  late final int openTasksCount = tasks.where((e) {
    final s =
        (e['overallStatus'] ?? e['status'] ?? '').toString().toLowerCase();
    return !s.contains('complete') && !s.contains('closed');
  }).length;

  late final int overdueTasksCount = () {
    final now = DateTime.now();
    return tasks.where((e) {
      final s = (e['overallStatus'] ?? '').toString().toLowerCase();
      if (s.contains('complete') || s.contains('closed')) return false;
      final due = DateTime.tryParse('${e['dueDate'] ?? ''}');
      return due != null &&
          due.isBefore(DateTime(now.year, now.month, now.day));
    }).length;
  }();

  late final int pendingDisbursementCount = () {
    var count = claimsReadyToDistribute;
    count += pettyCash.where((e) {
      final s = (e['status'] ?? '').toString().trim().toUpperCase();
      return s == 'APPROVED_BY_CEO' ||
          s == 'APPROVED' ||
          s == 'PARTIALLY_DISBURSED';
    }).length;
    count += loans
        .where((e) =>
            (e['status'] ?? '').toString().trim().toLowerCase() == 'approved')
        .length;
    count += payroll.where((e) {
      final s = (e['status'] ?? '').toString().trim().toLowerCase();
      return s == 'sent to accounts' || s == 'approved';
    }).length;
    return count;
  }();

  late final double pendingDisbursementAmount = () {
    double total = 0;
    for (final c in claims) {
      if (_claimNeedsDisbursement(c)) {
        total += _claimDisbursementAmount(c);
      }
    }
    for (final p in pettyCash) {
      final s = (p['status'] ?? '').toString().trim().toUpperCase();
      if (s == 'APPROVED_BY_CEO' ||
          s == 'APPROVED' ||
          s == 'PARTIALLY_DISBURSED') {
        total += double.tryParse(
                '${p['approved_amount'] ?? p['requested_amount'] ?? 0}') ??
            0;
      }
    }
    for (final l in loans) {
      if ((l['status'] ?? '').toString().trim().toLowerCase() == 'approved') {
        total += double.tryParse(
                '${l['approvedAmount'] ?? l['requestedAmount'] ?? 0}') ??
            0;
      }
    }
    for (final pr in payroll) {
      final s = (pr['status'] ?? '').toString().trim().toLowerCase();
      if (s == 'sent to accounts' || s == 'approved') {
        total +=
            double.tryParse('${pr['netSalary'] ?? pr['net_salary'] ?? 0}') ?? 0;
      }
    }
    return total;
  }();
}
