import 'dart:async';

import 'package:flutter/material.dart';
import '../../../core/theme/app_tokens.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../app/providers.dart';
import '../../../core/models/app_user.dart';
import '../../../core/models/permission_matrix.dart';
import '../../../core/widgets/adaptive_components.dart';
import '../../../core/widgets/businz_design_system.dart';
import '../../attendance/presentation/face_capture_screen.dart';
import '../../auth/application/auth_controller.dart';
import '../../call_tracking/application/call_tracking_controller.dart';
import '../../chatbot/presentation/chatbot_screen.dart';
import '../../dashboard/presentation/dashboard_screen.dart';
import '../../leave/presentation/leave_screen.dart';
import '../../modules/presentation/auxiliary_screens.dart';
import '../../modules/presentation/more_screen.dart';
import '../../tasks/presentation/tasks_screen.dart';
import '../../tracking/application/duty_tracking_controller.dart';

class HomeShell extends ConsumerStatefulWidget {
  const HomeShell({
    super.key,
    this.entitlementRefreshInterval = const Duration(minutes: 2),
  });

  /// Foreground interval for polling `/saas/workspace/entitlements` so Super Admin
  /// plan/module changes take effect immediately while the app stays open.
  final Duration entitlementRefreshInterval;

  @override
  ConsumerState<HomeShell> createState() => _HomeShellState();
}

class _HomeShellState extends ConsumerState<HomeShell>
    with WidgetsBindingObserver {
  int _index = 0;
  String _activeTabKey = 'home';
  final Set<int> _visitedTabs = {0};
  bool _checkedActiveTracking = false;
  Timer? _entitlementRefreshTimer;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    // Defer background field-duty session & entitlement refresh briefly so Home paints first.
    WidgetsBinding.instance.addPostFrameCallback((_) {
      unawaited(Future<void>.delayed(
        const Duration(milliseconds: 250),
        () async {
          if (!mounted) return;
          await ref
              .read(authControllerProvider.notifier)
              .refreshEntitlements(force: false);
          if (mounted) {
            await _resumeActiveTrackingFieldIfNeeded();
          }
        },
      ));
    });
    _startEntitlementRefreshTimer();
  }

  void _startEntitlementRefreshTimer() {
    _entitlementRefreshTimer?.cancel();
    if (widget.entitlementRefreshInterval <= Duration.zero) return;
    _entitlementRefreshTimer = Timer.periodic(
      widget.entitlementRefreshInterval,
      (_) {
        if (!mounted) return;
        unawaited(
          ref
              .read(authControllerProvider.notifier)
              .refreshEntitlements(force: true),
        );
      },
    );
  }

  @override
  void dispose() {
    _entitlementRefreshTimer?.cancel();
    _entitlementRefreshTimer = null;
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      _startEntitlementRefreshTimer();
      unawaited(_handleAppResumed());
    } else if (state == AppLifecycleState.paused ||
        state == AppLifecycleState.inactive ||
        state == AppLifecycleState.hidden) {
      _entitlementRefreshTimer?.cancel();
      _entitlementRefreshTimer = null;
    }
  }

  Future<void> _handleAppResumed() async {
    if (!mounted) return;
    // Clear short-lived repository caches so changes saved on Web (holidays,
    // week-offs, shifts, policies, employees) appear immediately on resume.
    ref.read(hrmsRepositoryProvider).invalidateCache();
    ref.read(attendanceSyncTickProvider.notifier).state++;
    await ref
        .read(authControllerProvider.notifier)
        .refreshEntitlements(force: true);
    if (!mounted) return;
    await ref.read(authControllerProvider.notifier).refreshSessionUser();
    if (!mounted) return;
    await _resumeActiveTrackingFieldIfNeeded(force: true);
  }

  Future<void> _resumeActiveTrackingFieldIfNeeded({bool force = false}) async {
    if ((!force && _checkedActiveTracking) || !mounted) return;
    _checkedActiveTracking = true;
    final user = ref.read(authControllerProvider).value;
    if (user == null) return;
    if (!user.hasModule('call_tracking')) {
      unawaited(
        ref
            .read(callTrackingControllerProvider.notifier)
            .stopForModuleDisabled(),
      );
    }
    final trackingCtrl = ref.read(dutyTrackingControllerProvider.notifier);
    if (!user.hasModule('tracking')) {
      await trackingCtrl.stopForModuleDisabled();
      return;
    }
    if (!user.canPunchAttendance) return;
    final empId = user.employeeId.trim().isNotEmpty
        ? user.employeeId.trim()
        : user.id.trim();
    if (empId.isEmpty) return;
    // 1. Immediately restore locally persisted session so screen lock / offline
    //    app reopens keep the exact same session ID without waiting on network.
    await trackingCtrl.restorePersistedSession(empId);

    try {
      final repo = ref.read(hrmsRepositoryProvider);
      final raw = await repo.shiftStatus(empId);
      final status = raw['data'] is Map
          ? Map<String, dynamic>.from(raw['data'] as Map)
          : Map<String, dynamic>.from(raw);
      final trackingRequired = status['trackingRequired'] == true;
      final active = status['activeTrackingSession'];
      final activeStatus = active is Map
          ? (active['status'] ?? 'active').toString().trim().toLowerCase()
          : '';
      if (trackingRequired && active is Map && activeStatus == 'active') {
        final tripId = (active['id'] ?? '').toString().trim();
        final km = double.tryParse(
                '${active['confirmedKm'] ?? active['totalKm'] ?? 0}') ??
            0.0;
        final validFixes = active['validFixCount'] is num
            ? (active['validFixCount'] as num).toInt()
            : (active['acceptedPointsCount'] is num
                ? (active['acceptedPointsCount'] as num).toInt()
                : null);
        final distancePending = active['distancePending'] is bool
            ? active['distancePending'] as bool
            : null;
        if (tripId.isNotEmpty) {
          final startLat = double.tryParse(
              '${active['startLat'] ?? active['start_lat'] ?? ''}');
          final startLng = double.tryParse(
              '${active['startLng'] ?? active['start_lng'] ?? ''}');
          final startAddr =
              (active['startAddress'] ?? active['start_address'] ?? '')
                  .toString();
          // Do NOT pass server `lastGpsUpdate` as `initialLastFixAt` — Last Fix
          // Time must only ever update from a real device GPS reading.
          await trackingCtrl.startForTrackingFieldDuty(
            tripId: tripId,
            employeeId: empId,
            initialTotalKm: km,
            initialValidFixCount: validFixes,
            initialDistancePending: distancePending,
            punchInLatitude: startLat,
            punchInLongitude: startLng,
            punchInAddress: startAddr,
            isTrackingAuthorized: true,
          );
        }
        return;
      }

      // Employee may have an authorized assigned Field Duty session started via
      // "Start Tracking" even when their attendance method is not Permanent
      // Tracking Field. Check active server trips before stopping local tracking!
      final trips = await repo.trackingTrips();
      Map<String, dynamic>? activeAssignedTrip;
      for (final trip in trips) {
        final isMine = user.matchesIdentity(trip['employeeId']) ||
            user.matchesIdentity(trip['employee_id']);
        if (isMine &&
            (trip['status'] ?? '').toString().trim().toLowerCase() ==
                'active') {
          activeAssignedTrip = trip;
          break;
        }
      }

      if (activeAssignedTrip != null) {
        final tripId = (activeAssignedTrip['id'] ?? '').toString().trim();
        final km = double.tryParse(
                '${activeAssignedTrip['confirmedKm'] ?? activeAssignedTrip['totalKm'] ?? activeAssignedTrip['total_km'] ?? 0}') ??
            0.0;
        final validFixes = activeAssignedTrip['validFixCount'] is num
            ? (activeAssignedTrip['validFixCount'] as num).toInt()
            : (activeAssignedTrip['acceptedPointsCount'] is num
                ? (activeAssignedTrip['acceptedPointsCount'] as num).toInt()
                : null);
        final distancePending = activeAssignedTrip['distancePending'] is bool
            ? activeAssignedTrip['distancePending'] as bool
            : null;
        if (tripId.isNotEmpty) {
          final startLat = double.tryParse(
              '${activeAssignedTrip['startLat'] ?? activeAssignedTrip['start_lat'] ?? ''}');
          final startLng = double.tryParse(
              '${activeAssignedTrip['startLng'] ?? activeAssignedTrip['start_lng'] ?? ''}');
          final startAddr = (activeAssignedTrip['startAddress'] ??
                  activeAssignedTrip['start_address'] ??
                  '')
              .toString();
          await trackingCtrl.startForTrackingFieldDuty(
            tripId: tripId,
            employeeId: empId,
            assignmentId: (activeAssignedTrip['assignmentId'] ??
                    activeAssignedTrip['assignment_id'] ??
                    '')
                .toString(),
            initialTotalKm: km,
            initialValidFixCount: validFixes,
            initialDistancePending: distancePending,
            punchInLatitude: startLat,
            punchInLongitude: startLng,
            punchInAddress: startAddr,
            isTrackingAuthorized: true,
          );
        }
        return;
      }

      // Both shiftStatus and trackingTrips succeeded and confirmed zero active
      // sessions for this employee (e.g. punched out, ended, or expired cutoff).
      final currentTracking = ref.read(dutyTrackingControllerProvider);
      if (currentTracking.isActivelyCollecting ||
          (currentTracking.activeTripId != null &&
              currentTracking.activeTripId!.isNotEmpty)) {
        await trackingCtrl.stopForPunchOut(flushPending: false);
      }
    } catch (_) {
      // Offline / transient failure — keep locally restored session active until online
    }
  }

  Future<void> _openFaceAttendance(BuildContext context) async {
    final user = ref.read(authControllerProvider).value;
    if (user == null || !user.hasModule('face_attendance')) {
      if (mounted) {
        setState(() {
          _activeTabKey = 'home';
          _index = 0;
        });
      }
      return;
    }
    await Navigator.of(context).push<void>(
      MaterialPageRoute(
        builder: (_) => const FaceCaptureScreen(autoPunch: true),
      ),
    );
    if (!mounted) return;
    ref.read(attendanceSyncTickProvider.notifier).state++;
    ref.read(homeRefreshTickProvider.notifier).state++;
  }

  Future<void> _pushModule(BuildContext context, String moduleKey) async {
    final user = ref.read(authControllerProvider).value;
    if (user != null && !user.hasModule(moduleKey)) {
      if (mounted) {
        setState(() {
          _activeTabKey = 'home';
          _index = 0;
        });
      }
      return;
    }
    if (moduleKey == 'attendance' || moduleKey == 'face_attendance') {
      await _openFaceAttendance(context);
      return;
    }
    final router = GoRouter.maybeOf(context);
    if (router != null) {
      await router.push('/module/$moduleKey');
    }
  }

  @override
  Widget build(BuildContext context) {
    final user = ref.watch(authControllerProvider).value;
    if (user == null) {
      return const Scaffold(
        body: Center(child: CircularProgressIndicator()),
      );
    }

    final matrix = ref.watch(permissionProvider).value ??
        PermissionMatrix.fallback(user.role);
    final unread = ref.watch(unreadNotificationCountProvider).value ?? 0;
    final tabs = _tabsForUser(user, matrix);
    // Track active tab by key so if Super Admin turns off the tab the user is
    // currently viewing, the app immediately returns to Home instead of shifting
    // onto an unrelated neighbor tab.
    final resolvedIndex = tabs.indexWhere((t) => t.key == _activeTabKey);
    if (resolvedIndex < 0) {
      _activeTabKey = 'home';
      _index = 0;
    } else {
      _index = resolvedIndex;
    }
    _visitedTabs.removeWhere((i) => i >= tabs.length);

    void selectTabIndex(int nextIndex) {
      if (nextIndex < 0 || nextIndex >= tabs.length) return;
      if (tabs[nextIndex].key == 'attendance') {
        _openFaceAttendance(context);
        return;
      }
      if (nextIndex == _index && tabs[nextIndex].key == _activeTabKey) return;
      setState(() {
        _index = nextIndex;
        _activeTabKey = tabs[nextIndex].key;
        _visitedTabs.add(nextIndex);
      });
      if (nextIndex == 0) {
        ref.read(homeRefreshTickProvider.notifier).state++;
      }
    }

    void navigateByKey(String tabKey) {
      if (!user.hasModule(tabKey)) {
        selectTabIndex(0);
        return;
      }
      if ((tabKey == 'attendance' || tabKey == 'face_attendance') &&
          user.canPunchAttendance) {
        _openFaceAttendance(context);
        return;
      }
      final found = tabs.indexWhere((tab) => tab.key == tabKey);
      if (found >= 0) {
        selectTabIndex(found);
      } else {
        _pushModule(context, tabKey);
      }
    }

    void goHome() => selectTabIndex(0);

    _visitedTabs.add(_index);
    final pages = [
      for (var i = 0; i < tabs.length; i++)
        _visitedTabs.contains(i)
            ? RepaintBoundary(child: _buildPage(tabs[i].key, navigateByKey))
            : const SizedBox.shrink(),
    ];

    final activeTab = tabs[_index];
    final isDark = Theme.of(context).brightness == Brightness.dark;
    // Home dashboard uses the custom clean BusinzAppHeader inside SafeArea.
    // Inner tabs display a crisp, GPU-light frosted glass AppBar with a clear
    // back button returning to Home (matching modules opened from More).
    final PreferredSizeWidget? appBar = _index == 0
        ? null
        : AppBar(
            leading: IconButton(
              key: const ValueKey('shell_tab_back_button'),
              tooltip: 'Back to Home',
              onPressed: goHome,
              icon: const Icon(Icons.arrow_back_rounded),
            ),
            titleSpacing: 4,
            backgroundColor: Colors.transparent,
            flexibleSpace: DecoratedBox(
              decoration: BoxDecoration(
                gradient: LinearGradient(
                  begin: Alignment.topCenter,
                  end: Alignment.bottomCenter,
                  colors: isDark
                      ? const [
                          Color(0xF20D1B28),
                          Color(0xEB09141F),
                        ]
                      : [
                          Colors.white.withValues(alpha: 0.94),
                          const Color(0xFFEAF5F9).withValues(alpha: 0.90),
                        ],
                ),
                border: Border(
                  bottom: BorderSide(
                    color: isDark
                        ? Colors.white.withValues(alpha: 0.08)
                        : const Color(0xFFE2E8F0),
                    width: 0.9,
                  ),
                ),
              ),
            ),
            title: Text(activeTab.pageTitle),
            actions: [
              if (user.hasModule('notifications'))
                IconButton(
                  tooltip: 'Notifications',
                  onPressed: () async {
                    await _pushModule(context, 'notifications');
                    ref.invalidate(unreadNotificationCountProvider);
                  },
                  icon: Badge(
                    isLabelVisible: unread > 0,
                    label: Text(unread > 99 ? '99+' : '$unread'),
                    child: const Icon(Icons.notifications_none_rounded),
                  ),
                ),
              Padding(
                padding: const EdgeInsets.only(right: 16, left: 2),
                child: InkWell(
                  borderRadius: BorderRadius.circular(20),
                  onTap: () => _pushModule(context, 'profile'),
                  child: Container(
                    padding: const EdgeInsets.all(2),
                    decoration: const BoxDecoration(
                      shape: BoxShape.circle,
                      gradient: LinearGradient(
                        colors: AppTokens.glossyBrandGradient,
                        begin: Alignment.topLeft,
                        end: Alignment.bottomRight,
                      ),
                    ),
                    child: UserAvatarCircle(
                      name: user.name,
                      avatarUrl: user.avatarUrl,
                      radius: 16,
                      fontSize: 11.5,
                    ),
                  ),
                ),
              ),
            ],
          );

    if (user.isSubscriptionRestricted) {
      return Scaffold(
        backgroundColor: const Color(0xFFF7F9FC),
        body: Center(
          child: Padding(
            padding: const EdgeInsets.all(24),
            child: Container(
              padding: const EdgeInsets.all(24),
              decoration: BoxDecoration(
                color: Colors.white,
                borderRadius: BorderRadius.circular(20),
                border: Border.all(color: const Color(0xFFE7ECF3)),
              ),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  const Icon(Icons.lock_clock_rounded,
                      size: 44, color: Color(0xFFD97706)),
                  const SizedBox(height: 12),
                  const Text(
                    'Subscription Access Restricted',
                    style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700),
                    textAlign: TextAlign.center,
                  ),
                  const SizedBox(height: 8),
                  Text(
                    'Workspace subscription status: ${user.subscriptionStatus ?? 'EXPIRED'}. All employee records and history remain safely preserved. Please contact your company billing administrator or BUSINZ support to renew.',
                    style: const TextStyle(color: Color(0xFF64748B)),
                    textAlign: TextAlign.center,
                  ),
                  const SizedBox(height: 20),
                  FilledButton.icon(
                    onPressed: () =>
                        ref.read(authControllerProvider.notifier).logout(),
                    icon: const Icon(Icons.logout_rounded),
                    label: const Text('Sign Out'),
                  ),
                ],
              ),
            ),
          ),
        ),
      );
    }

    return PopScope(
      key: const ValueKey('home_shell_pop_scope'),
      canPop: _index == 0,
      onPopInvokedWithResult: (didPop, _) {
        if (didPop) return;
        if (_index != 0) {
          goHome();
        }
      },
      child: BusinzAppShell(
        appBar: appBar,
        tabs: tabs,
        selectedIndex: _index,
        onSelectTab: selectTabIndex,
        hideBottomNavWhenKeyboardOpen: activeTab.key == 'chatbot',
        body: IndexedStack(index: _index, children: pages),
      ),
    );
  }

  /// Role-based AND company-entitlement-gated bottom navigation:
  /// Each module tab is shown ONLY when BOTH enabled for the company AND allowed for the role.
  /// Home and More remain present so users can always reach allowed modules, refresh, or sign out.
  List<BusinzNavItem> _tabsForUser(AppUser user, PermissionMatrix matrix) {
    if (user.isCeo) {
      return [
        const BusinzNavItem(
          key: 'home',
          label: 'Home',
          pageTitle: 'Executive Dashboard',
          icon: Icons.home_outlined,
          selectedIcon: Icons.home_rounded,
        ),
        if (matrix.canAccessModule('tasks', user))
          const BusinzNavItem(
            key: 'tasks',
            label: 'Tasks',
            pageTitle: 'Task Management',
            icon: Icons.task_alt_outlined,
            selectedIcon: Icons.task_alt_rounded,
          ),
        if (matrix.canAccessModule('ai_chatbot', user))
          const BusinzNavItem(
            key: 'chatbot',
            label: 'Chat Bot',
            pageTitle: 'BUSINZ Chat Bot',
            icon: Icons.smart_toy_outlined,
            selectedIcon: Icons.smart_toy_rounded,
          ),
        if (matrix.canAccessModule('reports', user))
          const BusinzNavItem(
            key: 'reports',
            label: 'Reports',
            pageTitle: 'Report',
            icon: Icons.bar_chart_outlined,
            selectedIcon: Icons.bar_chart_rounded,
          ),
        const BusinzNavItem(
          key: 'more',
          label: 'More',
          pageTitle: 'Workspace',
          icon: Icons.grid_view_outlined,
          selectedIcon: Icons.grid_view_rounded,
        ),
      ];
    }

    final tasksTitle = user.isHr ? 'Task Management' : 'My Tasks';
    final leaveTitle = user.isHr ? 'Leave Management' : 'Leave Request';
    final moreTitle = switch (user.roleFamily) {
      UserRoleFamily.hr => 'HR Modules',
      UserRoleFamily.accounts => 'Finance & Self-Service',
      _ => 'Workspace',
    };

    return [
      const BusinzNavItem(
        key: 'home',
        label: 'Home',
        pageTitle: 'Home',
        icon: Icons.home_outlined,
        selectedIcon: Icons.home_rounded,
      ),
      if (matrix.canAccessModule('tasks', user))
        BusinzNavItem(
          key: 'tasks',
          label: 'Tasks',
          pageTitle: tasksTitle,
          icon: Icons.check_box_outlined,
          selectedIcon: Icons.check_box_rounded,
        ),
      if (user.canPunchAttendance &&
          matrix.canAccessModule('face_attendance', user))
        const BusinzNavItem(
          key: 'attendance',
          label: 'Attendance',
          pageTitle: 'Attendance',
          icon: Icons.access_time_rounded,
          selectedIcon: Icons.access_time_filled_rounded,
        ),
      if (matrix.canAccessModule('leave', user))
        BusinzNavItem(
          key: 'leave',
          label: 'Leave',
          pageTitle: leaveTitle,
          icon: Icons.beach_access_outlined,
          selectedIcon: Icons.beach_access_rounded,
        ),
      BusinzNavItem(
        key: 'more',
        label: 'More',
        pageTitle: moreTitle,
        icon: Icons.grid_view_outlined,
        selectedIcon: Icons.grid_view_rounded,
      ),
    ];
  }

  Widget _buildPage(String key, ValueChanged<String> onNavigateTab) =>
      switch (key) {
        'home' => DashboardScreen(onNavigateTab: onNavigateTab),
        'tasks' => const TasksScreen(),
        'chatbot' => ChatBotScreen(onNavigateTab: onNavigateTab),
        'attendance' => const SizedBox.shrink(),
        'leave' => const LeaveScreen(),
        'reports' => const ReportsScreen(),
        'more' => const MoreScreen(),
        _ => const MoreScreen(),
      };
}
