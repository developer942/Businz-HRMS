import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/theme/app_tokens.dart';
import '../../../core/widgets/adaptive_components.dart';
import '../../../core/widgets/businz_design_system.dart';
import '../application/call_tracking_controller.dart';
import '../data/call_tracking_models.dart';
import 'battery_optimization_help_screen.dart';

class CallTrackingScreen extends ConsumerStatefulWidget {
  const CallTrackingScreen({super.key});

  @override
  ConsumerState<CallTrackingScreen> createState() => _CallTrackingScreenState();
}

class _CallTrackingScreenState extends ConsumerState<CallTrackingScreen>
    with WidgetsBindingObserver {
  final TextEditingController _searchCtrl = TextEditingController();
  final TextEditingController _staffSearchCtrl = TextEditingController();
  Timer? _searchDebounce;
  Timer? _staffSearchDebounce;
  int? _selectedSimSlotDraft;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      ref.read(callTrackingControllerProvider.notifier).initialize();
    });
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed && mounted) {
      ref.read(callTrackingControllerProvider.notifier).refreshOnAppResume();
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _searchDebounce?.cancel();
    _staffSearchDebounce?.cancel();
    _searchCtrl.dispose();
    _staffSearchCtrl.dispose();
    super.dispose();
  }

  void _openBatteryHelp(CallTrackingState state) {
    final ctrl = ref.read(callTrackingControllerProvider.notifier);
    Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => BatteryOptimizationHelpScreen(
          detectedManufacturer: state.deviceInfo?.manufacturer ?? '',
          onOpenBatterySettings: ctrl.openBatterySettings,
          onOpenAppSettings: ctrl.openAppSettings,
        ),
      ),
    );
  }

  Future<void> _confirmAndStopTracking() async {
    final confirmed = await showAdaptiveConfirmDialog(
      context: context,
      title: 'Stop Call Tracking?',
      message:
          'We will first try to upload office SIM calls made before now, then stop tracking and clear the pending list. Your manager will be notified in the app when you turn tracking OFF or restart it, and the OFF period will appear in the dashboard and daily report. Calls made while tracking is OFF are never collected or shown.',
      confirmLabel: 'Stop Tracking',
      destructive: true,
    );
    if (!confirmed || !mounted) return;
    await ref.read(callTrackingControllerProvider.notifier).stopTracking();
  }

  Future<void> _confirmAndStopRecordingSync() async {
    final confirmed = await showAdaptiveConfirmDialog(
      context: context,
      title: 'Stop Recording Sync?',
      message:
          'Recording consent will be withdrawn and pending recording uploads will be cleared. Audio files already on your phone will NEVER be deleted.',
      confirmLabel: 'Stop Recording Sync',
      destructive: true,
    );
    if (!confirmed || !mounted) return;
    await ref.read(callTrackingControllerProvider.notifier).stopRecordingSync();
  }

  Future<void> _openNoteSheet(CallLogEntryModel entry) async {
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(24)),
      ),
      builder: (_) => _CallNoteBottomSheet(
        entry: entry,
        onSave: ({
          required String note,
          String? callResult,
          String? followUpDate,
        }) =>
            ref.read(callTrackingControllerProvider.notifier).addNoteToCall(
                  callId: entry.id,
                  note: note,
                  callResult: callResult,
                  followUpDate: followUpDate,
                ),
      ),
    );
  }

  Future<void> _openExcludedNumbersSheet() async {
    unawaited(
      ref.read(callTrackingControllerProvider.notifier).refreshExcludedNumbers(),
    );
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(24)),
      ),
      builder: (_) => const _ExcludedNumbersBottomSheet(),
    );
  }

  @override
  Widget build(BuildContext context) {
    final state = ref.watch(callTrackingControllerProvider);

    if (state.step == CallTrackingViewStep.loading &&
        !state.canViewStaffCalls) {
      return const Center(
        child: Padding(
          padding: EdgeInsets.all(32),
          child: CircularProgressIndicator(),
        ),
      );
    }

    if (state.canViewStaffCalls) {
      final ctrl = ref.read(callTrackingControllerProvider.notifier);
      final staffTabLabel =
          state.isCompanyWideScope ? 'Company Calls' : 'Team Calls';
      return Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 8, 16, 6),
            child: Row(
              children: [
                Expanded(
                  child: ChoiceChip(
                    key: const ValueKey('call_tracking_tab_staff'),
                    label: SizedBox(
                      width: double.infinity,
                      child: Text(
                        staffTabLabel,
                        textAlign: TextAlign.center,
                        style: const TextStyle(fontWeight: FontWeight.w700),
                      ),
                    ),
                    selected: state.activeTab == 'staff',
                    onSelected: (_) => ctrl.setActiveTab('staff'),
                  ),
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: ChoiceChip(
                    key: const ValueKey('call_tracking_tab_my_phone'),
                    label: const SizedBox(
                      width: double.infinity,
                      child: Text(
                        'My Phone Sync',
                        textAlign: TextAlign.center,
                        style: TextStyle(fontWeight: FontWeight.w700),
                      ),
                    ),
                    selected: state.activeTab == 'my_phone',
                    onSelected: (_) => ctrl.setActiveTab('my_phone'),
                  ),
                ),
              ],
            ),
          ),
          Expanded(
            child: state.activeTab == 'staff'
                ? _buildStaffOversightView(context, state)
                : _buildPersonalStepView(context, state),
          ),
        ],
      );
    }

    return _buildPersonalStepView(context, state);
  }

  Widget _buildPersonalStepView(BuildContext context, CallTrackingState state) {
    return switch (state.step) {
      CallTrackingViewStep.loading => const Center(
          child: Padding(
            padding: EdgeInsets.all(32),
            child: CircularProgressIndicator(),
          ),
        ),
      CallTrackingViewStep.iosUnsupported => _buildIosUnsupported(context),
      CallTrackingViewStep.consent => _buildConsentView(context, state),
      CallTrackingViewStep.permission => _buildPermissionView(context, state),
      CallTrackingViewStep.simPicker => _buildSimPickerView(context, state),
      CallTrackingViewStep.active => _buildActiveDashboard(context, state),
    };
  }

  Widget _buildStaffOversightView(
    BuildContext context,
    CallTrackingState state,
  ) {
    final ctrl = ref.read(callTrackingControllerProvider.notifier);
    final summary = state.staffSummary;
    final staffList = summary.employeeComparison;
    final offPeriods = summary.trackingOffPeriods;
    final scopeTitle = state.isCompanyWideScope
        ? 'All Company Staff'
        : 'My Reporting Team';
    final excludedTotal = state.excludedNumbers.companyNumbers.length +
        state.excludedNumbers.myPersonalNumbers.length;
    const dateRangeOptions = [
      ('today', 'Today'),
      ('7d', '7 Days'),
      ('30d', '30 Days'),
    ];

    return RefreshIndicator(
      onRefresh: ctrl.refreshStaffView,
      child: ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.fromLTRB(16, 4, 16, 28),
        children: [
          if (state.notice != null) _BannerMessage(message: state.notice!),
          if (state.error != null)
            _BannerMessage(message: state.error!, isError: true),

          // Scope & Quick Actions Card
          BusinzGlossCard(
            key: const ValueKey('call_tracking_staff_scope_card'),
            borderRadius: AppTokens.radiusCard,
            padding: const EdgeInsets.all(14),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    BusinzGlossIconBadge(
                      icon: Icons.groups_outlined,
                      iconColor: AppTokens.brandPrimary,
                      tintColor:
                          AppTokens.pastelFor(context, AppTokens.pastelMint),
                      size: 36,
                      iconSize: 19,
                      radius: 11,
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            scopeTitle,
                            style: const TextStyle(
                              fontSize: 15,
                              fontWeight: FontWeight.w800,
                            ),
                          ),
                          const SizedBox(height: 2),
                          Text(
                            state.isCompanyWideScope
                                ? 'View & play allowed company staff calls'
                                : 'View & play calls for your assigned team only',
                            style: Theme.of(context)
                                .textTheme
                                .bodySmall
                                ?.copyWith(fontSize: 11.8),
                          ),
                        ],
                      ),
                    ),
                    const SizedBox(width: 4),
                    IconButton(
                      tooltip: 'Refresh staff calls',
                      visualDensity: VisualDensity.compact,
                      constraints: const BoxConstraints(
                        minWidth: 36,
                        minHeight: 36,
                      ),
                      padding: EdgeInsets.zero,
                      onPressed:
                          state.isStaffLoading ? null : ctrl.refreshStaffView,
                      icon: state.isStaffLoading
                          ? const SizedBox(
                              width: 18,
                              height: 18,
                              child: CircularProgressIndicator(strokeWidth: 2),
                            )
                          : const Icon(Icons.refresh_rounded),
                    ),
                  ],
                ),
                const SizedBox(height: 12),
                Row(
                  children: [
                    for (int i = 0; i < dateRangeOptions.length; i++) ...[
                      if (i > 0) const SizedBox(width: 8),
                      Expanded(
                        child: ChoiceChip(
                          key: ValueKey('staff_range_${dateRangeOptions[i].$1}'),
                          showCheckmark: false,
                          visualDensity: VisualDensity.compact,
                          materialTapTargetSize:
                              MaterialTapTargetSize.shrinkWrap,
                          padding: const EdgeInsets.symmetric(
                            horizontal: 6,
                            vertical: 6,
                          ),
                          labelPadding: EdgeInsets.zero,
                          label: SizedBox(
                            width: double.infinity,
                            child: Text(
                              dateRangeOptions[i].$2,
                              textAlign: TextAlign.center,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                            ),
                          ),
                          selected:
                              state.staffDateRange == dateRangeOptions[i].$1,
                          onSelected: (_) => ctrl
                              .setStaffDateRange(dateRangeOptions[i].$1),
                        ),
                      ),
                    ],
                  ],
                ),
                const SizedBox(height: 10),
                SizedBox(
                  width: double.infinity,
                  child: OutlinedButton.icon(
                    key: const ValueKey('call_tracking_excluded_numbers_btn'),
                    style: OutlinedButton.styleFrom(
                      minimumSize: const Size(0, 40),
                      visualDensity: VisualDensity.compact,
                      padding: const EdgeInsets.symmetric(
                        horizontal: 12,
                        vertical: 8,
                      ),
                    ),
                    onPressed: _openExcludedNumbersSheet,
                    icon: const Icon(Icons.phone_disabled_outlined, size: 16),
                    label: Text(
                      'Excluded Numbers ($excludedTotal)',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(
                        fontSize: 12.5,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                  ),
                ),
              ],
            ),
          ),

          // Staff Filter Chips (when multiple staff members have call activity)
          if (staffList.isNotEmpty) ...[
            const SizedBox(height: 12),
            const Padding(
              padding: EdgeInsets.only(left: 4, bottom: 6),
              child: Text(
                'FILTER BY EMPLOYEE',
                style: TextStyle(
                  fontSize: 11,
                  fontWeight: FontWeight.w800,
                  letterSpacing: 0.7,
                  color: AppTokens.textSecondaryLight,
                ),
              ),
            ),
            SingleChildScrollView(
              scrollDirection: Axis.horizontal,
              child: Row(
                children: [
                  Padding(
                    padding: const EdgeInsets.only(right: 8),
                    child: ChoiceChip(
                      key: const ValueKey('staff_filter_all'),
                      label: Text('All Staff (${staffList.length})'),
                      selected: state.selectedStaffEmployeeId == null,
                      onSelected: (_) => ctrl.setSelectedStaffEmployee(null),
                    ),
                  ),
                  for (final emp in staffList)
                    Padding(
                      padding: const EdgeInsets.only(right: 8),
                      child: ChoiceChip(
                        key: ValueKey('staff_filter_${emp.employeeId}'),
                        label: Text(
                          '${emp.employeeName} (${emp.totalCalls})',
                        ),
                        selected:
                            state.selectedStaffEmployeeId == emp.employeeId,
                        onSelected: (_) =>
                            ctrl.setSelectedStaffEmployee(emp.employeeId),
                      ),
                    ),
                ],
              ),
            ),
          ],

          // Tracking OFF Periods Alert Card
          if (offPeriods.isNotEmpty) ...[
            const SizedBox(height: 12),
            BusinzGlossCard(
              key: const ValueKey('staff_tracking_off_periods_card'),
              borderRadius: AppTokens.radiusCard,
              padding: const EdgeInsets.all(14),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      const Icon(
                        Icons.warning_amber_rounded,
                        size: 18,
                        color: AppTokens.danger,
                      ),
                      const SizedBox(width: 6),
                      Expanded(
                        child: Text(
                          'Tracking OFF Periods (${offPeriods.length})',
                          style: const TextStyle(
                            fontSize: 13.5,
                            fontWeight: FontWeight.w800,
                            color: AppTokens.danger,
                          ),
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 4),
                  Text(
                    'Calls made while tracking is OFF are never collected or shown.',
                    style: Theme.of(context)
                        .textTheme
                        .bodySmall
                        ?.copyWith(fontSize: 11.5),
                  ),
                  const SizedBox(height: 8),
                  for (final p in offPeriods.take(5))
                    Padding(
                      padding: const EdgeInsets.only(bottom: 6),
                      child: Row(
                        children: [
                          Expanded(
                            child: Text(
                              '${p.employeeName} · OFF ${p.stoppedAtIst}${p.isCurrentlyOff ? ' (Still OFF)' : ' → ${p.restartedAtIst ?? ''}'}',
                              style: const TextStyle(
                                fontSize: 12,
                                fontWeight: FontWeight.w600,
                              ),
                            ),
                          ),
                          const SizedBox(width: 6),
                          _TinyPill(
                            label: p.isCurrentlyOff
                                ? 'OFF Now'
                                : p.durationFormatted,
                            bg: p.isCurrentlyOff
                                ? AppTokens.dangerBg
                                : AppTokens.warningBg,
                            fg: p.isCurrentlyOff
                                ? AppTokens.danger
                                : AppTokens.warning,
                          ),
                        ],
                      ),
                    ),
                ],
              ),
            ),
          ],

          const SizedBox(height: 14),

          // Summary KPI Cards
          Padding(
            padding: const EdgeInsets.only(left: 4, bottom: 8),
            child: Text(
              state.staffDateRange == 'today'
                  ? "TODAY'S STAFF SUMMARY (IST)"
                  : state.staffDateRange == '30d'
                      ? 'STAFF SUMMARY (LAST 30 DAYS)'
                      : 'STAFF SUMMARY (LAST 7 DAYS)',
              style: const TextStyle(
                fontSize: 11.5,
                fontWeight: FontWeight.w800,
                letterSpacing: 0.7,
                color: AppTokens.textSecondaryLight,
              ),
            ),
          ),
          _SummaryStatRow(
            left: _CallSummaryStatCard(
              label: 'Total Calls',
              value: '${summary.totalCalls}',
              subtitle: '${summary.uniqueNumbersCalled} unique numbers',
              icon: Icons.call_rounded,
              accentColor: AppTokens.brandPrimary,
            ),
            right: _CallSummaryStatCard(
              label: 'Connected',
              value: '${summary.connectedCalls}',
              subtitle: 'Avg ${formatCallDuration(summary.avgDurationSeconds)}',
              icon: Icons.phone_in_talk_rounded,
              accentColor: AppTokens.success,
            ),
          ),
          const SizedBox(height: 10),
          _SummaryStatRow(
            left: _CallSummaryStatCard(
              label: 'Incoming',
              value: '${summary.incomingCalls}',
              icon: Icons.call_received_rounded,
              accentColor: AppTokens.info,
            ),
            right: _CallSummaryStatCard(
              label: 'Outgoing',
              value: '${summary.outgoingCalls}',
              icon: Icons.call_made_rounded,
              accentColor: AppTokens.brandSecondary,
            ),
          ),
          const SizedBox(height: 10),
          _SummaryStatRow(
            left: _CallSummaryStatCard(
              label: 'Missed',
              value: '${summary.missedCalls}',
              icon: Icons.call_missed_rounded,
              accentColor: AppTokens.danger,
            ),
            right: _CallSummaryStatCard(
              label: 'Talk Time',
              value: formatCallDuration(summary.totalTalkTimeSeconds),
              icon: Icons.timer_outlined,
              accentColor: AppTokens.solarAccent,
            ),
          ),

          const SizedBox(height: 18),

          // Staff Calls List + Search & Type Filter
          const Padding(
            padding: EdgeInsets.only(left: 4, bottom: 8),
            child: Text(
              'STAFF CALLS & RECORDINGS',
              style: TextStyle(
                fontSize: 11.5,
                fontWeight: FontWeight.w800,
                letterSpacing: 0.7,
                color: AppTokens.textSecondaryLight,
              ),
            ),
          ),
          BusinzSearchBar(
            controller: _staffSearchCtrl,
            hintText: 'Search number, contact or lead…',
            onChanged: (val) {
              _staffSearchDebounce?.cancel();
              _staffSearchDebounce = Timer(
                const Duration(milliseconds: 300),
                () => ctrl.setStaffSearchQuery(val),
              );
            },
          ),
          const SizedBox(height: 10),
          SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            child: Row(
              children: [
                for (final chip in const [
                  ('all', 'All'),
                  ('incoming', 'Incoming'),
                  ('outgoing', 'Outgoing'),
                  ('missed', 'Missed'),
                  ('rejected', 'Rejected'),
                ])
                  Padding(
                    padding: const EdgeInsets.only(right: 8),
                    child: ChoiceChip(
                      label: Text(chip.$2),
                      selected: state.staffCallTypeFilter == chip.$1,
                      onSelected: (_) => ctrl.setStaffCallTypeFilter(chip.$1),
                    ),
                  ),
              ],
            ),
          ),
          const SizedBox(height: 12),
          if (state.isStaffLoading && state.staffCalls.isEmpty)
            const Padding(
              padding: EdgeInsets.symmetric(vertical: 32),
              child: Center(child: CircularProgressIndicator()),
            )
          else if (state.staffCalls.isEmpty)
            BusinzGlossCard(
              borderRadius: AppTokens.radiusCard,
              padding: const EdgeInsets.all(24),
              child: Column(
                children: [
                  Icon(
                    Icons.call_outlined,
                    size: 38,
                    color: Theme.of(context).colorScheme.onSurfaceVariant,
                  ),
                  const SizedBox(height: 10),
                  const Text(
                    'No staff calls found for this filter',
                    style: TextStyle(fontWeight: FontWeight.w800, fontSize: 15),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    'Calls synced by employees in your scope will appear here along with recording playback when available.',
                    style: Theme.of(context).textTheme.bodySmall,
                    textAlign: TextAlign.center,
                  ),
                ],
              ),
            )
          else
            for (final entry in state.staffCalls) ...[
              _CallRowCard(
                entry: entry,
                showEmployeeBadge: true,
                isPlaying: state.playingCallId == entry.id,
                isLoadingPlay: state.loadingPlayCallId == entry.id,
                onTogglePlay: () => ctrl.togglePlayRecording(entry),
                onAddNote: () => _openNoteSheet(entry),
              ),
              const SizedBox(height: 10),
            ],
        ],
      ),
    );
  }

  Widget _buildIosUnsupported(BuildContext context) {
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(24),
        child: BusinzGlossCard(
          borderRadius: AppTokens.radiusCardLg,
          padding: const EdgeInsets.all(24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              BusinzGlossIconBadge(
                icon: Icons.phone_android_rounded,
                iconColor: AppTokens.brandPrimary,
                tintColor: AppTokens.pastelFor(context, AppTokens.pastelBlue),
                size: 56,
                iconSize: 28,
                radius: 16,
              ),
              const SizedBox(height: 16),
              const Text(
                'Available on Android only',
                style: TextStyle(fontSize: 18, fontWeight: FontWeight.w800),
                textAlign: TextAlign.center,
              ),
              const SizedBox(height: 8),
              Text(
                'SIM Call Tracking uses Android call log permissions and is not available on iPhone. All other BUSINZ HRMS features continue to work normally.',
                style: Theme.of(context).textTheme.bodySmall,
                textAlign: TextAlign.center,
              ),
              const SizedBox(height: 18),
              FilledButton.tonal(
                onPressed: () => Navigator.of(context).maybePop(),
                child: const Text('Back to Workspace'),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _buildConsentView(BuildContext context, CallTrackingState state) {
    final ctrl = ref.read(callTrackingControllerProvider.notifier);
    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 12, 16, 32),
      children: [
        if (state.notice != null) _BannerMessage(message: state.notice!),
        if (state.error != null)
          _BannerMessage(message: state.error!, isError: true),
        BusinzGlossCard(
          borderRadius: AppTokens.radiusCardLg,
          padding: const EdgeInsets.all(20),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  BusinzGlossIconBadge(
                    icon: Icons.verified_user_outlined,
                    iconColor: AppTokens.brandPrimary,
                    tintColor:
                        AppTokens.pastelFor(context, AppTokens.pastelMint),
                    size: 46,
                    iconSize: 24,
                    radius: 14,
                  ),
                  const SizedBox(width: 12),
                  const Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          'Call Tracking Consent',
                          style: TextStyle(
                            fontSize: 18,
                            fontWeight: FontWeight.w800,
                          ),
                        ),
                        SizedBox(height: 2),
                        Text(
                          'Please review before granting phone permission',
                          style: TextStyle(
                            fontSize: 12.5,
                            color: AppTokens.textSecondaryLight,
                          ),
                        ),
                      ],
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 18),
              const _ConsentPoint(
                icon: Icons.call_outlined,
                title: 'What is collected',
                body:
                    'Phone number, saved contact name (if any), call type (incoming, outgoing, missed, rejected), call time, duration, and selected Office SIM slot.',
              ),
              const SizedBox(height: 12),
              const _ConsentPoint(
                icon: Icons.sim_card_outlined,
                title: 'Office SIM & post-consent calls only',
                body:
                    'You choose your Office SIM on the next step. Older call history and personal SIM calls are never uploaded. If a call\'s SIM cannot be identified, it is skipped.',
              ),
              const SizedBox(height: 12),
              const _ConsentPoint(
                icon: Icons.visibility_outlined,
                title: 'Why it is collected & who can see it',
                body:
                    'Used for company sales/support call reporting and lead follow-ups. Visible only to you, your reporting manager (team), HR, and your company CEO.',
              ),
              const SizedBox(height: 12),
              const _ConsentPoint(
                icon: Icons.block_outlined,
                title: 'Privacy guarantees',
                body:
                    'No call recording, no Accessibility service, and no hidden tracking. You can tap "Stop Tracking" anytime to withdraw consent.',
              ),
              const SizedBox(height: 12),
              const _ConsentPoint(
                icon: Icons.notifications_active_outlined,
                title: 'Tracking OFF alerts & transparency',
                body:
                    'If you turn Call Tracking OFF or restart it later, your manager is notified in the app and the OFF period appears in the dashboard and daily report. Calls made while tracking is OFF are never collected or shown.',
              ),
              const SizedBox(height: 22),
              SizedBox(
                width: double.infinity,
                child: FilledButton.icon(
                  key: const ValueKey('call_tracking_accept_consent_btn'),
                  onPressed: state.isBusy
                      ? null
                      : () => ctrl.acceptConsentAndRequestPermission(),
                  icon: state.isBusy
                      ? const SizedBox(
                          width: 18,
                          height: 18,
                          child: CircularProgressIndicator(
                            strokeWidth: 2,
                            color: Colors.white,
                          ),
                        )
                      : const Icon(Icons.check_circle_outline_rounded, size: 19),
                  label: const Text('I Agree & Continue'),
                ),
              ),
              const SizedBox(height: 10),
              SizedBox(
                width: double.infinity,
                child: OutlinedButton(
                  key: const ValueKey('call_tracking_decline_consent_btn'),
                  onPressed: state.isBusy
                      ? null
                      : () {
                          // Declining never requests call permissions and leaves
                          // the rest of BUSINZ HRMS working completely normally.
                          Navigator.of(context).maybePop();
                        },
                  child: const Text('Not Now (Decline)'),
                ),
              ),
            ],
          ),
        ),
      ],
    );
  }

  Widget _buildPermissionView(BuildContext context, CallTrackingState state) {
    final ctrl = ref.read(callTrackingControllerProvider.notifier);
    final permanentlyDenied = state.permissionState == 'permanentlyDenied';
    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 16, 16, 32),
      children: [
        if (state.error != null)
          _BannerMessage(message: state.error!, isError: true),
        BusinzGlossCard(
          borderRadius: AppTokens.radiusCardLg,
          padding: const EdgeInsets.all(20),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              BusinzGlossIconBadge(
                icon: Icons.perm_phone_msg_outlined,
                iconColor: AppTokens.warning,
                tintColor: AppTokens.pastelFor(context, AppTokens.pastelAmber),
                size: 48,
                iconSize: 24,
                radius: 14,
              ),
              const SizedBox(height: 14),
              const Text(
                'Call Log & Phone Permission Needed',
                style: TextStyle(fontSize: 17, fontWeight: FontWeight.w800),
              ),
              const SizedBox(height: 8),
              Text(
                permanentlyDenied
                    ? 'Call Log or Phone State permission was denied permanently. Open App Settings to allow them, or stop tracking if you do not want to enable Call Tracking.'
                    : 'Allow Call Log and Phone permissions so BUSINZ HRMS can identify your Office SIM and sync only office calls made after consent.',
                style: Theme.of(context).textTheme.bodySmall,
              ),
              const SizedBox(height: 18),
              SizedBox(
                width: double.infinity,
                child: FilledButton(
                  onPressed: state.isBusy
                      ? null
                      : () => permanentlyDenied
                          ? ctrl.openAppSettings()
                          : ctrl.requestPermissionsAgain(),
                  child: Text(
                    permanentlyDenied
                        ? 'Open App Settings'
                        : 'Allow Call Permissions',
                  ),
                ),
              ),
              if (permanentlyDenied) ...[
                const SizedBox(height: 10),
                SizedBox(
                  width: double.infinity,
                  child: OutlinedButton(
                    onPressed: state.isBusy
                        ? null
                        : () => ctrl.requestPermissionsAgain(),
                    child: const Text('I Enabled Permissions — Continue'),
                  ),
                ),
              ],
              const SizedBox(height: 10),
              SizedBox(
                width: double.infinity,
                child: TextButton(
                  onPressed: state.isStopping ? null : _confirmAndStopTracking,
                  child: const Text(
                    'Stop & Withdraw Consent',
                    style: TextStyle(color: AppTokens.danger),
                  ),
                ),
              ),
            ],
          ),
        ),
      ],
    );
  }

  Widget _buildSimPickerView(BuildContext context, CallTrackingState state) {
    final ctrl = ref.read(callTrackingControllerProvider.notifier);
    final sims = state.availableSims;
    final activeSlot = _selectedSimSlotDraft ??
        (state.localStatus.selectedSimSlot > 0
            ? state.localStatus.selectedSimSlot
            : (sims.isNotEmpty ? sims.first.slot : null));

    SimOption? selectedSim;
    for (final s in sims) {
      if (s.slot == activeSlot) {
        selectedSim = s;
        break;
      }
    }

    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 14, 16, 32),
      children: [
        if (state.error != null)
          _BannerMessage(message: state.error!, isError: true),
        BusinzGlossCard(
          borderRadius: AppTokens.radiusCardLg,
          padding: const EdgeInsets.all(20),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  BusinzGlossIconBadge(
                    icon: Icons.sim_card_rounded,
                    iconColor: AppTokens.brandPrimary,
                    tintColor:
                        AppTokens.pastelFor(context, AppTokens.pastelBlue),
                    size: 46,
                    iconSize: 24,
                    radius: 14,
                  ),
                  const SizedBox(width: 12),
                  const Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          'Select Your Office SIM',
                          style: TextStyle(
                            fontSize: 17,
                            fontWeight: FontWeight.w800,
                          ),
                        ),
                        SizedBox(height: 2),
                        Text(
                          'Only calls from this SIM will be uploaded.',
                          style: TextStyle(
                            fontSize: 12.5,
                            color: AppTokens.textSecondaryLight,
                          ),
                        ),
                      ],
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 16),
              if (sims.isEmpty)
                Container(
                  padding: const EdgeInsets.all(14),
                  decoration: BoxDecoration(
                    color: AppTokens.pastelFor(context, AppTokens.pastelAmber),
                    borderRadius: BorderRadius.circular(14),
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      const Text(
                        'No active SIM card detected.',
                        style: TextStyle(fontWeight: FontWeight.w700),
                      ),
                      const SizedBox(height: 4),
                      const Text(
                        'Please ensure an active SIM card is inserted and Phone permission is enabled. Calls without an identifiable SIM are never uploaded.',
                        style: TextStyle(fontSize: 12.5),
                      ),
                      const SizedBox(height: 10),
                      OutlinedButton.icon(
                        onPressed: state.isBusy ? null : ctrl.refreshAvailableSims,
                        icon: const Icon(Icons.refresh_rounded, size: 18),
                        label: const Text('Detect SIM Cards Again'),
                      ),
                    ],
                  ),
                )
              else
                Column(
                  children: [
                    for (final sim in sims)
                      Padding(
                        padding: const EdgeInsets.only(bottom: 10),
                        child: InkWell(
                          borderRadius: BorderRadius.circular(14),
                          onTap: () =>
                              setState(() => _selectedSimSlotDraft = sim.slot),
                          child: Container(
                            padding: const EdgeInsets.all(14),
                            decoration: BoxDecoration(
                              borderRadius: BorderRadius.circular(14),
                              border: Border.all(
                                color: activeSlot == sim.slot
                                    ? AppTokens.brandPrimary
                                    : Theme.of(context).dividerColor,
                                width: activeSlot == sim.slot ? 1.8 : 1.0,
                              ),
                              color: activeSlot == sim.slot
                                  ? AppTokens.pastelFor(
                                      context, AppTokens.pastelMint)
                                  : Colors.transparent,
                            ),
                            child: Row(
                              children: [
                                Icon(
                                  activeSlot == sim.slot
                                      ? Icons.radio_button_checked_rounded
                                      : Icons.radio_button_off_rounded,
                                  color: activeSlot == sim.slot
                                      ? AppTokens.brandPrimary
                                      : AppTokens.textSecondaryLight,
                                ),
                                const SizedBox(width: 12),
                                Expanded(
                                  child: Column(
                                    crossAxisAlignment:
                                        CrossAxisAlignment.start,
                                    children: [
                                      Text(
                                        '${sim.simSlotLabel} — ${sim.displayName}',
                                        style: const TextStyle(
                                          fontWeight: FontWeight.w800,
                                          fontSize: 14.5,
                                        ),
                                      ),
                                      if (sim.carrierName.isNotEmpty)
                                        Text(
                                          sim.carrierName,
                                          style: Theme.of(context)
                                              .textTheme
                                              .bodySmall,
                                        ),
                                    ],
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ),
                      ),
                  ],
                ),
              const SizedBox(height: 8),
              Text(
                'Safety rule: If Android cannot identify which SIM was used for a call, BUSINZ HRMS skips that call automatically.',
                style: Theme.of(context).textTheme.bodySmall,
              ),
              const SizedBox(height: 18),
              SizedBox(
                width: double.infinity,
                child: FilledButton.icon(
                  key: const ValueKey('call_tracking_confirm_sim_btn'),
                  onPressed: (state.isBusy || selectedSim == null)
                      ? null
                      : () => ctrl.selectOfficeSimAndActivate(selectedSim!),
                  icon: state.isBusy
                      ? const SizedBox(
                          width: 18,
                          height: 18,
                          child: CircularProgressIndicator(
                            strokeWidth: 2,
                            color: Colors.white,
                          ),
                        )
                      : const Icon(Icons.check_rounded, size: 19),
                  label: const Text('Start Tracking Office SIM'),
                ),
              ),
              const SizedBox(height: 8),
              SizedBox(
                width: double.infinity,
                child: TextButton(
                  onPressed: state.isStopping ? null : _confirmAndStopTracking,
                  child: const Text(
                    'Cancel & Withdraw Consent',
                    style: TextStyle(color: AppTokens.danger),
                  ),
                ),
              ),
            ],
          ),
        ),
      ],
    );
  }

  Widget _buildActiveDashboard(BuildContext context, CallTrackingState state) {
    final ctrl = ref.read(callTrackingControllerProvider.notifier);
    final summary = state.todaySummary;
    final local = state.localStatus;

    return RefreshIndicator(
      onRefresh: () => ctrl.syncNow(silentNotice: true),
      child: ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 28),
        children: [
          if (state.notice != null) _BannerMessage(message: state.notice!),
          if (state.error != null)
            _BannerMessage(message: state.error!, isError: true),

          // 1. Tracking Status Card
          BusinzGlossCard(
            borderRadius: AppTokens.radiusCard,
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Container(
                      width: 10,
                      height: 10,
                      decoration: const BoxDecoration(
                        shape: BoxShape.circle,
                        color: AppTokens.success,
                      ),
                    ),
                    const SizedBox(width: 8),
                    const Expanded(
                      child: Text(
                        'Call Tracking Active',
                        style: TextStyle(
                          fontSize: 15.5,
                          fontWeight: FontWeight.w800,
                        ),
                      ),
                    ),
                    Container(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 10,
                        vertical: 4,
                      ),
                      decoration: BoxDecoration(
                        color: AppTokens.pastelFor(
                            context, AppTokens.pastelMint),
                        borderRadius: BorderRadius.circular(999),
                      ),
                      child: Text(
                        local.selectedOfficeSim.isNotEmpty
                            ? local.selectedOfficeSim
                            : 'SIM ${local.selectedSimSlot}',
                        style: const TextStyle(
                          fontSize: 11.5,
                          fontWeight: FontWeight.w800,
                          color: AppTokens.brandDeep,
                        ),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 10),
                Row(
                  children: [
                    const Icon(
                      Icons.schedule_rounded,
                      size: 15,
                      color: AppTokens.brandPrimary,
                    ),
                    const SizedBox(width: 6),
                    Expanded(
                      child: Text(
                        'Last synced: ${formatIstTimestamp(local.lastSyncAtMs)}',
                        key: const ValueKey('call_tracking_last_synced_text'),
                        style: Theme.of(context).textTheme.bodySmall?.copyWith(
                              fontWeight: FontWeight.w700,
                            ),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 4),
                Text(
                  'Auto-syncs within seconds after every office SIM call (even when closed), with a 15-min backup. Offline calls upload automatically when internet returns.',
                  style: Theme.of(context).textTheme.bodySmall?.copyWith(
                        fontSize: 11.8,
                      ),
                ),
                if (local.pendingCount > 0) ...[
                  const SizedBox(height: 8),
                  Container(
                    padding:
                        const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                    decoration: BoxDecoration(
                      color: AppTokens.warningBg,
                      borderRadius: BorderRadius.circular(10),
                    ),
                    child: Text(
                      '${local.pendingCount} call(s) waiting offline on this phone',
                      style: const TextStyle(
                        fontSize: 12,
                        fontWeight: FontWeight.w700,
                        color: AppTokens.warning,
                      ),
                    ),
                  ),
                ],
                const SizedBox(height: 14),
                Row(
                  children: [
                    Expanded(
                      child: FilledButton.icon(
                        key: const ValueKey('call_tracking_sync_now_btn'),
                        style: FilledButton.styleFrom(
                          padding: const EdgeInsets.symmetric(
                            horizontal: 10,
                            vertical: 12,
                          ),
                        ),
                        onPressed:
                            state.isSyncing ? null : () => ctrl.syncNow(),
                        icon: state.isSyncing
                            ? const SizedBox(
                                width: 16,
                                height: 16,
                                child: CircularProgressIndicator(
                                  strokeWidth: 2,
                                  color: Colors.white,
                                ),
                              )
                            : const Icon(Icons.sync_rounded, size: 18),
                        label: Text(
                          state.isSyncing ? 'Syncing…' : 'Sync Now',
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                        ),
                      ),
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: OutlinedButton.icon(
                        key: const ValueKey('call_tracking_battery_help_btn'),
                        style: OutlinedButton.styleFrom(
                          padding: const EdgeInsets.symmetric(
                            horizontal: 10,
                            vertical: 11,
                          ),
                        ),
                        onPressed: () => _openBatteryHelp(state),
                        icon: const Icon(
                          Icons.battery_saver_outlined,
                          size: 18,
                        ),
                        label: const Text(
                          'Battery Help',
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                        ),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 10),
                Row(
                  children: [
                    Expanded(
                      child: OutlinedButton.icon(
                        onPressed: state.isStopping ? null : ctrl.openSimPicker,
                        icon: const Icon(Icons.sim_card_outlined, size: 17),
                        label: const Text('Change SIM'),
                      ),
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: OutlinedButton.icon(
                        key: const ValueKey('call_tracking_excluded_numbers_btn'),
                        onPressed: _openExcludedNumbersSheet,
                        icon: const Icon(Icons.phone_disabled_outlined, size: 17),
                        label: Text(
                          'Excluded (${state.excludedNumbers.companyNumbers.length + state.excludedNumbers.myPersonalNumbers.length})',
                          overflow: TextOverflow.ellipsis,
                        ),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 10),
                SizedBox(
                  width: double.infinity,
                  child: OutlinedButton.icon(
                    key: const ValueKey('call_tracking_stop_btn'),
                    style: OutlinedButton.styleFrom(
                      foregroundColor: AppTokens.danger,
                      side: BorderSide(
                        color: AppTokens.danger.withValues(alpha: 0.45),
                      ),
                    ),
                    onPressed:
                        state.isStopping ? null : _confirmAndStopTracking,
                    icon: state.isStopping
                        ? const SizedBox(
                            width: 15,
                            height: 15,
                            child: CircularProgressIndicator(
                              strokeWidth: 2,
                              color: AppTokens.danger,
                            ),
                          )
                        : const Icon(Icons.stop_circle_outlined, size: 18),
                    label: Text(
                      state.isStopping ? 'Stopping…' : 'Stop Tracking',
                    ),
                  ),
                ),
              ],
            ),
          ),

          const SizedBox(height: 14),

          // 1B. PART D: Call Recording Sync Card (shown when enabled by company CEO)
          if (state.recordingConsent.companyEnabled) ...[
            _CallRecordingSyncCard(
              consent: state.recordingConsent,
              local: state.recordingLocal,
              isBusy: state.isRecordingBusy,
              isSyncing: state.isRecordingSyncing,
              onAgreeAndPickFolder: () =>
                  ctrl.acceptRecordingConsentAndPickFolder(),
              onToggleWifiOnly: (v) => ctrl.toggleRecordingWifiOnly(v),
              onSyncRecordingsNow: () => ctrl.syncRecordingsNow(),
              onStopRecordingSync: _confirmAndStopRecordingSync,
            ),
            const SizedBox(height: 18),
          ] else ...[
            const SizedBox(height: 4),
          ],

          // 2. Today's Summary — intrinsic-height rows so full labels never clip
          const Padding(
            padding: EdgeInsets.only(left: 4, bottom: 8),
            child: Text(
              "TODAY'S SUMMARY (IST)",
              style: TextStyle(
                fontSize: 11.5,
                fontWeight: FontWeight.w800,
                letterSpacing: 0.7,
                color: AppTokens.textSecondaryLight,
              ),
            ),
          ),
          _SummaryStatRow(
            left: _CallSummaryStatCard(
              cardKey: const ValueKey('call_summary_card_total'),
              label: 'Total Calls',
              value: '${summary.totalCalls}',
              subtitle: '${summary.uniqueNumbersCalled} unique numbers',
              icon: Icons.call_rounded,
              accentColor: AppTokens.brandPrimary,
            ),
            right: _CallSummaryStatCard(
              cardKey: const ValueKey('call_summary_card_connected'),
              label: 'Connected',
              value: '${summary.connectedCalls}',
              subtitle: 'Avg ${formatCallDuration(summary.avgDurationSeconds)}',
              icon: Icons.phone_in_talk_rounded,
              accentColor: AppTokens.success,
            ),
          ),
          const SizedBox(height: 10),
          _SummaryStatRow(
            left: _CallSummaryStatCard(
              cardKey: const ValueKey('call_summary_card_incoming'),
              label: 'Incoming',
              value: '${summary.incomingCalls}',
              icon: Icons.call_received_rounded,
              accentColor: AppTokens.info,
            ),
            right: _CallSummaryStatCard(
              cardKey: const ValueKey('call_summary_card_outgoing'),
              label: 'Outgoing',
              value: '${summary.outgoingCalls}',
              icon: Icons.call_made_rounded,
              accentColor: AppTokens.brandSecondary,
            ),
          ),
          const SizedBox(height: 10),
          _SummaryStatRow(
            left: _CallSummaryStatCard(
              cardKey: const ValueKey('call_summary_card_missed'),
              label: 'Missed',
              value: '${summary.missedCalls}',
              icon: Icons.call_missed_rounded,
              accentColor: AppTokens.danger,
            ),
            right: _CallSummaryStatCard(
              cardKey: const ValueKey('call_summary_card_talk_time'),
              label: 'Talk Time',
              value: formatCallDuration(summary.totalTalkTimeSeconds),
              icon: Icons.timer_outlined,
              accentColor: AppTokens.solarAccent,
            ),
          ),

          const SizedBox(height: 20),

          // 3. My Calls (Last 7 Days)
          const Padding(
            padding: EdgeInsets.only(left: 4, bottom: 8),
            child: Text(
              'MY CALLS (LAST 7 DAYS)',
              style: TextStyle(
                fontSize: 11.5,
                fontWeight: FontWeight.w800,
                letterSpacing: 0.7,
                color: AppTokens.textSecondaryLight,
              ),
            ),
          ),
          BusinzSearchBar(
            controller: _searchCtrl,
            hintText: 'Search number or contact…',
            onChanged: (val) {
              _searchDebounce?.cancel();
              _searchDebounce = Timer(
                const Duration(milliseconds: 300),
                () => ctrl.setSearchQuery(val),
              );
            },
          ),
          const SizedBox(height: 10),
          SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            child: Row(
              children: [
                for (final chip in const [
                  ('all', 'All'),
                  ('incoming', 'Incoming'),
                  ('outgoing', 'Outgoing'),
                  ('missed', 'Missed'),
                  ('rejected', 'Rejected'),
                ])
                  Padding(
                    padding: const EdgeInsets.only(right: 8),
                    child: ChoiceChip(
                      label: Text(chip.$2),
                      selected: state.callTypeFilter == chip.$1,
                      onSelected: (_) => ctrl.setCallTypeFilter(chip.$1),
                    ),
                  ),
              ],
            ),
          ),
          const SizedBox(height: 12),
          if (state.myCalls.isEmpty)
            BusinzGlossCard(
              borderRadius: AppTokens.radiusCard,
              padding: const EdgeInsets.all(24),
              child: Column(
                children: [
                  Icon(
                    Icons.call_outlined,
                    size: 38,
                    color: Theme.of(context).colorScheme.onSurfaceVariant,
                  ),
                  const SizedBox(height: 10),
                  const Text(
                    'No synced office SIM calls yet',
                    style: TextStyle(fontWeight: FontWeight.w800, fontSize: 15),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    'Make or receive a call on your selected Office SIM, then tap Sync Now (or wait for the automatic 15-minute sync).',
                    style: Theme.of(context).textTheme.bodySmall,
                    textAlign: TextAlign.center,
                  ),
                ],
              ),
            )
          else
            for (final entry in state.myCalls) ...[
              _CallRowCard(
                entry: entry,
                isPlaying: state.playingCallId == entry.id,
                isLoadingPlay: state.loadingPlayCallId == entry.id,
                onTogglePlay: () => ctrl.togglePlayRecording(entry),
                onAddNote: () => _openNoteSheet(entry),
              ),
              const SizedBox(height: 10),
            ],
        ],
      ),
    );
  }
}

class _CallNoteBottomSheet extends StatefulWidget {
  const _CallNoteBottomSheet({
    required this.entry,
    required this.onSave,
  });

  final CallLogEntryModel entry;
  final Future<void> Function({
    required String note,
    String? callResult,
    String? followUpDate,
  }) onSave;

  @override
  State<_CallNoteBottomSheet> createState() => _CallNoteBottomSheetState();
}

class _CallNoteBottomSheetState extends State<_CallNoteBottomSheet> {
  late final TextEditingController _noteCtrl;
  String? _selectedResult;
  String? _followUpDate;
  bool _saving = false;
  String? _sheetError;

  @override
  void initState() {
    super.initState();
    _noteCtrl = TextEditingController(text: widget.entry.latestNote ?? '');
    _selectedResult = widget.entry.latestResult;
    final rawFollowUp = widget.entry.latestFollowUpDate;
    if (rawFollowUp != null && rawFollowUp.length >= 10) {
      _followUpDate = rawFollowUp.substring(0, 10);
    }
  }

  @override
  void dispose() {
    _noteCtrl.dispose();
    super.dispose();
  }

  static String _ddMmYyyy(String iso) {
    final p = iso.split('-');
    if (p.length != 3) return iso;
    return '${p[2]}-${p[1]}-${p[0]}';
  }

  @override
  Widget build(BuildContext context) {
    final viewInsets = MediaQuery.of(context).viewInsets.bottom;
    return Padding(
      padding: EdgeInsets.fromLTRB(20, 4, 20, 20 + viewInsets),
      child: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              'Call Note & Follow-Up',
              style: Theme.of(context).textTheme.titleMedium?.copyWith(
                    fontWeight: FontWeight.w800,
                  ),
            ),
            const SizedBox(height: 4),
            Text(
              '${widget.entry.displayName} · ${widget.entry.phoneNumber}',
              style: Theme.of(context).textTheme.bodySmall,
            ),
            const SizedBox(height: 16),
            const Text(
              'Call Result',
              style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700),
            ),
            const SizedBox(height: 8),
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                for (final opt in const [
                  ('interested', 'Interested'),
                  ('call_back', 'Call Back'),
                  ('not_interested', 'Not Interested'),
                  ('wrong_number', 'Wrong Number'),
                ])
                  ChoiceChip(
                    label: Text(opt.$2),
                    selected: _selectedResult == opt.$1,
                    onSelected: (selected) {
                      setState(() {
                        _selectedResult = selected ? opt.$1 : null;
                      });
                    },
                  ),
              ],
            ),
            const SizedBox(height: 14),
            TextField(
              controller: _noteCtrl,
              maxLines: 3,
              decoration: const InputDecoration(
                labelText: 'Note',
                hintText: 'Add conversation summary or next step…',
              ),
            ),
            const SizedBox(height: 14),
            Row(
              children: [
                Expanded(
                  child: OutlinedButton.icon(
                    onPressed: () async {
                      final now = DateTime.now();
                      final picked = await showDatePicker(
                        context: context,
                        initialDate: now.add(const Duration(days: 1)),
                        firstDate: now,
                        lastDate: now.add(const Duration(days: 365)),
                      );
                      if (picked != null && mounted) {
                        final y = picked.year.toString().padLeft(4, '0');
                        final m = picked.month.toString().padLeft(2, '0');
                        final d = picked.day.toString().padLeft(2, '0');
                        setState(() {
                          _followUpDate = '$y-$m-$d';
                        });
                      }
                    },
                    icon: const Icon(Icons.event_outlined, size: 18),
                    label: Text(
                      _followUpDate == null
                          ? 'Set Follow-Up Date'
                          : 'Follow-Up: ${_ddMmYyyy(_followUpDate!)}',
                    ),
                  ),
                ),
                if (_followUpDate != null) ...[
                  const SizedBox(width: 8),
                  IconButton(
                    tooltip: 'Clear follow-up date',
                    onPressed: () => setState(() => _followUpDate = null),
                    icon: const Icon(Icons.close_rounded),
                  ),
                ],
              ],
            ),
            if (_sheetError != null) ...[
              const SizedBox(height: 10),
              Text(
                _sheetError!,
                style: const TextStyle(
                  color: AppTokens.danger,
                  fontSize: 12.5,
                  fontWeight: FontWeight.w600,
                ),
              ),
            ],
            const SizedBox(height: 18),
            SizedBox(
              width: double.infinity,
              child: FilledButton(
                onPressed: _saving
                    ? null
                    : () async {
                        if (_noteCtrl.text.trim().isEmpty &&
                            _selectedResult == null &&
                            _followUpDate == null) {
                          setState(() {
                            _sheetError =
                                'Enter a note, choose a call result, or pick a follow-up date.';
                          });
                          return;
                        }
                        setState(() {
                          _saving = true;
                          _sheetError = null;
                        });
                        try {
                          await widget.onSave(
                            note: _noteCtrl.text,
                            callResult: _selectedResult,
                            followUpDate: _followUpDate,
                          );
                          if (context.mounted) Navigator.of(context).pop();
                        } catch (e) {
                          if (mounted) {
                            setState(() {
                              _saving = false;
                              _sheetError = e.toString();
                            });
                          }
                        }
                      },
                child: _saving
                    ? const SizedBox(
                        width: 18,
                        height: 18,
                        child: CircularProgressIndicator(
                          strokeWidth: 2,
                          color: Colors.white,
                        ),
                      )
                    : const Text('Save Call Note'),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _CallRowCard extends StatelessWidget {
  const _CallRowCard({
    required this.entry,
    required this.onAddNote,
    this.showEmployeeBadge = false,
    this.isPlaying = false,
    this.isLoadingPlay = false,
    this.onTogglePlay,
  });

  final CallLogEntryModel entry;
  final VoidCallback onAddNote;
  final bool showEmployeeBadge;
  final bool isPlaying;
  final bool isLoadingPlay;
  final VoidCallback? onTogglePlay;

  @override
  Widget build(BuildContext context) {
    final (icon, color) = switch (entry.callType) {
      'incoming' => (Icons.call_received_rounded, AppTokens.info),
      'outgoing' => (Icons.call_made_rounded, AppTokens.success),
      'missed' => (Icons.call_missed_rounded, AppTokens.danger),
      'rejected' => (Icons.call_end_rounded, AppTokens.warning),
      _ => (Icons.call_rounded, AppTokens.brandPrimary),
    };
    final resultLabel = formatCallResultLabel(entry.latestResult);

    return BusinzGlossCard(
      borderRadius: AppTokens.radiusCard,
      padding: const EdgeInsets.all(14),
      onTap: onAddNote,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (showEmployeeBadge &&
              entry.employeeName != null &&
              entry.employeeName!.trim().isNotEmpty) ...[
            Row(
              key: ValueKey('call_row_employee_badge_${entry.id}'),
              children: [
                const Icon(
                  Icons.person_outline_rounded,
                  size: 14,
                  color: AppTokens.brandPrimary,
                ),
                const SizedBox(width: 4),
                Expanded(
                  child: Text(
                    entry.employeeCode != null &&
                            entry.employeeCode!.trim().isNotEmpty
                        ? '${entry.employeeName!.trim()} (${entry.employeeCode!.trim()})'
                        : entry.employeeName!.trim(),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(
                      fontSize: 12,
                      fontWeight: FontWeight.w800,
                      color: AppTokens.brandPrimary,
                    ),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 6),
          ],
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              CircleAvatar(
                radius: 19,
                backgroundColor: color.withValues(alpha: 0.13),
                child: Icon(icon, color: color, size: 19),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Expanded(
                          child: Text(
                            entry.displayName,
                            key: ValueKey('call_row_contact_name_${entry.id}'),
                            maxLines: 2,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(
                              fontWeight: FontWeight.w800,
                              fontSize: 14.5,
                              height: 1.25,
                            ),
                          ),
                        ),
                        const SizedBox(width: 8),
                        Text(
                          formatCallDuration(entry.durationSeconds),
                          style: TextStyle(
                            fontWeight: FontWeight.w800,
                            color: color,
                            fontSize: 13,
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 5),
                    // Phone number and SIM on one clean line
                    Row(
                      key: ValueKey('call_row_number_sim_${entry.id}'),
                      children: [
                        Flexible(
                          child: Text(
                            entry.phoneNumber,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: Theme.of(context).textTheme.bodySmall?.copyWith(
                                  fontWeight: FontWeight.w600,
                                ),
                          ),
                        ),
                        const SizedBox(width: 6),
                        Container(
                          padding: const EdgeInsets.symmetric(
                            horizontal: 7,
                            vertical: 1.5,
                          ),
                          decoration: BoxDecoration(
                            color: AppTokens.pastelFor(
                              context,
                              AppTokens.pastelMint,
                            ),
                            borderRadius: BorderRadius.circular(999),
                          ),
                          child: Text(
                            entry.simSlot,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(
                              fontSize: 10.5,
                              fontWeight: FontWeight.w700,
                              color: AppTokens.brandDeep,
                            ),
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 4),
                    // Date & time on its own dedicated line
                    Row(
                      key: ValueKey('call_row_datetime_${entry.id}'),
                      children: [
                        Icon(
                          Icons.schedule_rounded,
                          size: 13,
                          color: Theme.of(context).colorScheme.onSurfaceVariant,
                        ),
                        const SizedBox(width: 4),
                        Expanded(
                          child: Text(
                            entry.startedAtIst.isNotEmpty
                                ? entry.startedAtIst
                                : entry.startedAt,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: Theme.of(context)
                                .textTheme
                                .bodySmall
                                ?.copyWith(fontSize: 11.5),
                          ),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
            ],
          ),
          if (entry.leadName != null && entry.leadName!.isNotEmpty ||
              resultLabel.isNotEmpty ||
              (entry.latestFollowUpDate != null &&
                  entry.latestFollowUpDate!.isNotEmpty)) ...[
            const SizedBox(height: 8),
            Wrap(
              spacing: 6,
              runSpacing: 6,
              children: [
                if (entry.leadName != null && entry.leadName!.isNotEmpty)
                  _TinyPill(
                    label: 'Lead: ${entry.leadName}',
                    bg: AppTokens.pastelFor(context, AppTokens.pastelMint),
                    fg: AppTokens.brandDeep,
                  ),
                if (resultLabel.isNotEmpty)
                  _TinyPill(
                    label: resultLabel,
                    bg: AppTokens.pastelFor(context, AppTokens.pastelBlue),
                    fg: AppTokens.brandPrimary,
                  ),
                if (entry.latestFollowUpDate != null &&
                    entry.latestFollowUpDate!.length >= 10)
                  _TinyPill(
                    label:
                        'Follow-up: ${entry.latestFollowUpDate!.substring(0, 10)}',
                    bg: AppTokens.pastelFor(context, AppTokens.pastelAmber),
                    fg: AppTokens.warning,
                  ),
              ],
            ),
          ],
          if (entry.latestNote != null &&
              entry.latestNote!.trim().isNotEmpty) ...[
            const SizedBox(height: 8),
            Text(
              entry.latestNote!.trim(),
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
              style: const TextStyle(fontSize: 12.8),
            ),
          ],
          const SizedBox(height: 8),
          Row(
            children: [
              Expanded(
                child: entry.hasRecording
                    ? Align(
                        alignment: Alignment.centerLeft,
                        child: OutlinedButton.icon(
                          key: ValueKey('call_row_play_btn_${entry.id}'),
                          style: OutlinedButton.styleFrom(
                            visualDensity: VisualDensity.compact,
                            padding: const EdgeInsets.symmetric(
                              horizontal: 10,
                              vertical: 4,
                            ),
                            foregroundColor: isPlaying
                                ? AppTokens.danger
                                : AppTokens.brandPrimary,
                            side: BorderSide(
                              color: (isPlaying
                                      ? AppTokens.danger
                                      : AppTokens.brandPrimary)
                                  .withValues(alpha: 0.45),
                            ),
                          ),
                          onPressed: isLoadingPlay ? null : onTogglePlay,
                          icon: isLoadingPlay
                              ? const SizedBox(
                                  width: 14,
                                  height: 14,
                                  child: CircularProgressIndicator(
                                    strokeWidth: 2,
                                  ),
                                )
                              : Icon(
                                  isPlaying
                                      ? Icons.stop_rounded
                                      : Icons.play_arrow_rounded,
                                  size: 17,
                                ),
                          label: Text(
                            isLoadingPlay
                                ? 'Loading…'
                                : (isPlaying ? 'Stop' : 'Play Recording'),
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(
                              fontSize: 12,
                              fontWeight: FontWeight.w700,
                            ),
                          ),
                        ),
                      )
                    : Text(
                        'Recording not available',
                        key: ValueKey('call_row_no_rec_${entry.id}'),
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: Theme.of(context).textTheme.bodySmall?.copyWith(
                              fontSize: 11.5,
                              color: AppTokens.textSecondaryLight,
                            ),
                      ),
              ),
              const SizedBox(width: 8),
              TextButton.icon(
                style: TextButton.styleFrom(
                  visualDensity: VisualDensity.compact,
                  padding: const EdgeInsets.symmetric(horizontal: 10),
                ),
                onPressed: onAddNote,
                icon: const Icon(Icons.edit_note_rounded, size: 17),
                label: Text(
                  entry.latestNote != null || resultLabel.isNotEmpty
                      ? 'Update Note'
                      : 'Add Note',
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

class _CallRecordingSyncCard extends StatelessWidget {
  const _CallRecordingSyncCard({
    required this.consent,
    required this.local,
    required this.isBusy,
    required this.isSyncing,
    required this.onAgreeAndPickFolder,
    required this.onToggleWifiOnly,
    required this.onSyncRecordingsNow,
    required this.onStopRecordingSync,
  });

  final CallRecordingConsentStatusModel consent;
  final CallRecordingLocalStatus local;
  final bool isBusy;
  final bool isSyncing;
  final VoidCallback onAgreeAndPickFolder;
  final ValueChanged<bool> onToggleWifiOnly;
  final VoidCallback onSyncRecordingsNow;
  final VoidCallback onStopRecordingSync;

  @override
  Widget build(BuildContext context) {
    final isActive =
        consent.hasActiveRecordingConsent &&
        local.enabled &&
        local.folderTreeUri.isNotEmpty;
    final folderDisplay = local.folderLabel.isNotEmpty
        ? local.folderLabel
        : (consent.folderLabel ?? 'Selected Folder');

    return BusinzGlossCard(
      key: const ValueKey('call_recording_sync_card'),
      borderRadius: AppTokens.radiusCard,
      padding: const EdgeInsets.all(16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(
                Icons.graphic_eq_rounded,
                size: 18,
                color: isActive ? AppTokens.brandPrimary : AppTokens.warning,
              ),
              const SizedBox(width: 8),
              const Expanded(
                child: Text(
                  'Call Recording Sync',
                  style: TextStyle(fontSize: 15, fontWeight: FontWeight.w800),
                ),
              ),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 3),
                decoration: BoxDecoration(
                  color: isActive
                      ? AppTokens.pastelFor(context, AppTokens.pastelMint)
                      : AppTokens.pastelFor(context, AppTokens.pastelAmber),
                  borderRadius: BorderRadius.circular(999),
                ),
                child: Text(
                  isActive ? 'Active' : 'Consent Needed',
                  style: TextStyle(
                    fontSize: 11,
                    fontWeight: FontWeight.w800,
                    color: isActive ? AppTokens.brandDeep : AppTokens.warning,
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 8),
          if (!isActive) ...[
            Text(
              'BUSINZ HRMS does NOT record calls. If your phone\'s dialer saves call recordings (for example Internal storage/Recordings/Call), you can pick that folder to automatically upload recordings of synced Office SIM calls made after this consent.',
              style: Theme.of(context).textTheme.bodySmall?.copyWith(height: 1.38),
            ),
            const SizedBox(height: 6),
            Text(
              '• Uses Android\'s folder picker (no microphone, Accessibility, or All files access)\n'
              '• Wi-Fi only by default · Never deletes files from your phone\n'
              '• Older, personal SIM, and ambiguous recordings are never uploaded',
              style: Theme.of(context).textTheme.bodySmall?.copyWith(
                    fontSize: 11.8,
                    height: 1.4,
                  ),
            ),
            const SizedBox(height: 12),
            SizedBox(
              width: double.infinity,
              child: FilledButton.icon(
                key: const ValueKey('call_recording_consent_pick_btn'),
                onPressed: isBusy ? null : onAgreeAndPickFolder,
                icon: isBusy
                    ? const SizedBox(
                        width: 16,
                        height: 16,
                        child: CircularProgressIndicator(
                          strokeWidth: 2,
                          color: Colors.white,
                        ),
                      )
                    : const Icon(Icons.folder_open_rounded, size: 18),
                label: const Text('I Agree & Pick Recording Folder'),
              ),
            ),
          ] else ...[
            Text(
              'Folder: $folderDisplay · Brand matcher: ${local.brandParserKey.toUpperCase()}',
              style: Theme.of(context).textTheme.bodySmall?.copyWith(
                    fontWeight: FontWeight.w700,
                  ),
            ),
            const SizedBox(height: 4),
            Text(
              'Uploads existing dialer recordings automatically after each office SIM call. Phone files are never deleted.',
              style: Theme.of(context).textTheme.bodySmall?.copyWith(fontSize: 11.8),
            ),
            if (local.wrongFolder) ...[
              const SizedBox(height: 8),
              Container(
                key: const ValueKey('call_recording_wrong_folder_banner'),
                padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                decoration: BoxDecoration(
                  color: AppTokens.dangerBg,
                  borderRadius: BorderRadius.circular(10),
                  border: Border.all(
                    color: AppTokens.danger.withValues(alpha: 0.35),
                  ),
                ),
                child: const Row(
                  children: [
                    Icon(
                      Icons.folder_off_outlined,
                      size: 16,
                      color: AppTokens.danger,
                    ),
                    SizedBox(width: 8),
                    Expanded(
                      child: Text(
                        'Wrong folder, please select Recordings/Call',
                        style: TextStyle(
                          fontSize: 12.2,
                          fontWeight: FontWeight.w700,
                          color: AppTokens.danger,
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            ] else if (local.lastSyncSummary != null &&
                local.lastSyncSummary!.trim().isNotEmpty) ...[
              const SizedBox(height: 8),
              Container(
                key: const ValueKey('call_recording_last_sync_summary'),
                width: double.infinity,
                padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 7),
                decoration: BoxDecoration(
                  color: AppTokens.pastelFor(context, AppTokens.pastelBlue),
                  borderRadius: BorderRadius.circular(10),
                ),
                child: Text(
                  'Last sync: ${local.lastSyncSummary!.trim()}',
                  style: const TextStyle(
                    fontSize: 12,
                    fontWeight: FontWeight.w700,
                    color: AppTokens.brandDeep,
                  ),
                ),
              ),
            ],
            if (!local.hasFolderPermission) ...[
              const SizedBox(height: 6),
              const Text(
                'Recording not available — folder permission needs to be selected again.',
                style: TextStyle(
                  fontSize: 12,
                  fontWeight: FontWeight.w700,
                  color: AppTokens.danger,
                ),
              ),
            ],
            if (local.pendingCount > 0) ...[
              const SizedBox(height: 6),
              Text(
                '${local.pendingCount} recording(s) waiting to upload${local.wifiOnly ? ' on Wi-Fi' : ''}.',
                style: const TextStyle(
                  fontSize: 12,
                  fontWeight: FontWeight.w700,
                  color: AppTokens.warning,
                ),
              ),
            ],
            SwitchListTile.adaptive(
              key: const ValueKey('call_recording_wifi_switch'),
              contentPadding: EdgeInsets.zero,
              dense: true,
              title: const Text(
                'Wi-Fi only upload',
                style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700),
              ),
              subtitle: const Text(
                'Recommended to save mobile data',
                style: TextStyle(fontSize: 11.5),
              ),
              value: local.wifiOnly,
              onChanged: isBusy ? null : onToggleWifiOnly,
            ),
            const SizedBox(height: 6),
            Row(
              children: [
                Expanded(
                  child: FilledButton.tonalIcon(
                    key: const ValueKey('call_recording_sync_now_btn'),
                    onPressed: isSyncing ? null : onSyncRecordingsNow,
                    icon: isSyncing
                        ? const SizedBox(
                            width: 15,
                            height: 15,
                            child: CircularProgressIndicator(strokeWidth: 2),
                          )
                        : const Icon(Icons.cloud_upload_outlined, size: 17),
                    label: Text(isSyncing ? 'Syncing…' : 'Sync Recordings'),
                  ),
                ),
                const SizedBox(width: 8),
                OutlinedButton(
                  onPressed: isBusy ? null : onAgreeAndPickFolder,
                  child: const Text('Folder'),
                ),
              ],
            ),
            const SizedBox(height: 8),
            SizedBox(
              width: double.infinity,
              child: OutlinedButton.icon(
                key: const ValueKey('call_recording_stop_btn'),
                style: OutlinedButton.styleFrom(
                  foregroundColor: AppTokens.danger,
                  side: BorderSide(
                    color: AppTokens.danger.withValues(alpha: 0.45),
                  ),
                ),
                onPressed: isBusy ? null : onStopRecordingSync,
                icon: const Icon(Icons.stop_circle_outlined, size: 17),
                label: const Text('Stop Recording Sync'),
              ),
            ),
          ],
        ],
      ),
    );
  }
}

class _SummaryStatRow extends StatelessWidget {
  const _SummaryStatRow({required this.left, required this.right});

  final Widget left;
  final Widget right;

  @override
  Widget build(BuildContext context) {
    return IntrinsicHeight(
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Expanded(child: left),
          const SizedBox(width: 10),
          Expanded(child: right),
        ],
      ),
    );
  }
}

class _CallSummaryStatCard extends StatelessWidget {
  const _CallSummaryStatCard({
    this.cardKey,
    required this.label,
    required this.value,
    required this.icon,
    required this.accentColor,
    this.subtitle,
  });

  final Key? cardKey;
  final String label;
  final String value;
  final IconData icon;
  final Color accentColor;
  final String? subtitle;

  @override
  Widget build(BuildContext context) {
    return BusinzGlossCard(
      key: cardKey,
      borderRadius: AppTokens.radiusCard,
      glossStrength: 0.9,
      padding: const EdgeInsets.symmetric(horizontal: 13, vertical: 12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          Row(
            children: [
              BusinzGlossIconBadge(
                icon: icon,
                iconColor: accentColor,
                tintColor: accentColor.withValues(alpha: 0.14),
                size: 32,
                iconSize: 16,
                radius: 10,
              ),
              const SizedBox(width: 8),
              Expanded(
                child: Align(
                  alignment: Alignment.centerRight,
                  child: FittedBox(
                    fit: BoxFit.scaleDown,
                    alignment: Alignment.centerRight,
                    child: Text(
                      value,
                      maxLines: 1,
                      textAlign: TextAlign.right,
                      style: Theme.of(context).textTheme.headlineSmall?.copyWith(
                        fontSize: 20,
                        fontWeight: FontWeight.w800,
                        fontFeatures: const [FontFeature.tabularFigures()],
                      ),
                    ),
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 10),
          Text(
            label,
            softWrap: true,
            style: Theme.of(context).textTheme.bodyMedium?.copyWith(
                  fontSize: 13,
                  fontWeight: FontWeight.w700,
                  height: 1.25,
                ),
          ),
          if (subtitle != null && subtitle!.isNotEmpty) ...[
            const SizedBox(height: 3),
            Text(
              subtitle!,
              softWrap: true,
              style: Theme.of(context).textTheme.labelSmall?.copyWith(
                    color: accentColor,
                    fontWeight: FontWeight.w700,
                    height: 1.25,
                  ),
            ),
          ],
        ],
      ),
    );
  }
}

class _TinyPill extends StatelessWidget {
  const _TinyPill({required this.label, required this.bg, required this.fg});

  final String label;
  final Color bg;
  final Color fg;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 3),
      decoration: BoxDecoration(
        color: bg,
        borderRadius: BorderRadius.circular(999),
      ),
      child: Text(
        label,
        style: TextStyle(fontSize: 11, fontWeight: FontWeight.w700, color: fg),
      ),
    );
  }
}

class _ConsentPoint extends StatelessWidget {
  const _ConsentPoint({
    required this.icon,
    required this.title,
    required this.body,
  });

  final IconData icon;
  final String title;
  final String body;

  @override
  Widget build(BuildContext context) {
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Icon(icon, size: 20, color: AppTokens.brandPrimary),
        const SizedBox(width: 10),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                title,
                style: const TextStyle(
                  fontSize: 13.5,
                  fontWeight: FontWeight.w800,
                ),
              ),
              const SizedBox(height: 2),
              Text(
                body,
                style: Theme.of(context).textTheme.bodySmall?.copyWith(
                      height: 1.38,
                    ),
              ),
            ],
          ),
        ),
      ],
    );
  }
}

class _BannerMessage extends StatelessWidget {
  const _BannerMessage({required this.message, this.isError = false});

  final String message;
  final bool isError;

  @override
  Widget build(BuildContext context) {
    final bg = isError
        ? AppTokens.dangerBg
        : AppTokens.pastelFor(context, AppTokens.pastelMint);
    final fg = isError ? AppTokens.danger : AppTokens.brandDeep;
    return Container(
      margin: const EdgeInsets.only(bottom: 12),
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 11),
      decoration: BoxDecoration(
        color: bg,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: fg.withValues(alpha: 0.25)),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(
            isError ? Icons.error_outline_rounded : Icons.info_outline_rounded,
            size: 18,
            color: fg,
          ),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              message,
              style: TextStyle(
                color: fg,
                fontSize: 12.8,
                fontWeight: FontWeight.w600,
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _ExcludedNumbersBottomSheet extends ConsumerStatefulWidget {
  const _ExcludedNumbersBottomSheet();

  @override
  ConsumerState<_ExcludedNumbersBottomSheet> createState() =>
      _ExcludedNumbersBottomSheetState();
}

class _ExcludedNumbersBottomSheetState
    extends ConsumerState<_ExcludedNumbersBottomSheet> {
  final TextEditingController _phoneCtrl = TextEditingController();
  final TextEditingController _labelCtrl = TextEditingController();
  String _selectedScope = 'personal';
  String? _sheetError;

  @override
  void dispose() {
    _phoneCtrl.dispose();
    _labelCtrl.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    final phone = _phoneCtrl.text.trim();
    if (phone.replaceAll(RegExp(r'\D'), '').length < 7) {
      setState(() {
        _sheetError = 'Enter a valid phone number (at least 7 digits).';
      });
      return;
    }
    setState(() => _sheetError = null);
    try {
      await ref.read(callTrackingControllerProvider.notifier).addExcludedNumber(
            scope: _selectedScope,
            phoneNumber: phone,
            label: _labelCtrl.text.trim().isEmpty ? null : _labelCtrl.text.trim(),
          );
      _phoneCtrl.clear();
      _labelCtrl.clear();
    } catch (e) {
      if (mounted) {
        setState(() => _sheetError = e.toString());
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final state = ref.watch(callTrackingControllerProvider);
    final data = state.excludedNumbers;
    final ctrl = ref.read(callTrackingControllerProvider.notifier);
    final viewInsets = MediaQuery.of(context).viewInsets.bottom;

    return SafeArea(
      child: Padding(
        padding: EdgeInsets.fromLTRB(18, 4, 18, 18 + viewInsets),
        child: ConstrainedBox(
          constraints: BoxConstraints(
            maxHeight: MediaQuery.of(context).size.height * 0.82,
          ),
          child: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Text(
                  'Excluded Numbers',
                  style: TextStyle(fontSize: 18, fontWeight: FontWeight.w800),
                ),
                const SizedBox(height: 4),
                Text(
                  'Calls and recordings of these numbers are blocked on your phone and on the server — they are never uploaded. Managers see only the count of your personal numbers, never the numbers.',
                  style: Theme.of(context).textTheme.bodySmall?.copyWith(height: 1.35),
                ),
                const SizedBox(height: 14),
                if (data.canManageCompanyNumbers) ...[
                  Wrap(
                    spacing: 8,
                    runSpacing: 8,
                    children: [
                      ChoiceChip(
                        key: const ValueKey('excluded_scope_personal_chip'),
                        label: const Text('My Personal'),
                        selected: _selectedScope == 'personal',
                        onSelected: (_) =>
                            setState(() => _selectedScope = 'personal'),
                      ),
                      ChoiceChip(
                        key: const ValueKey('excluded_scope_company_chip'),
                        label: const Text('Company Internal'),
                        selected: _selectedScope == 'company',
                        onSelected: (_) =>
                            setState(() => _selectedScope = 'company'),
                      ),
                    ],
                  ),
                  const SizedBox(height: 10),
                ],
                TextField(
                  key: const ValueKey('excluded_phone_input'),
                  controller: _phoneCtrl,
                  keyboardType: TextInputType.phone,
                  decoration: InputDecoration(
                    labelText: _selectedScope == 'company'
                        ? 'Company internal number'
                        : 'Personal number to exclude',
                    hintText: 'e.g. +91 98400 12345',
                  ),
                ),
                const SizedBox(height: 8),
                TextField(
                  key: const ValueKey('excluded_label_input'),
                  controller: _labelCtrl,
                  decoration: InputDecoration(
                    labelText: 'Label (optional)',
                    hintText: _selectedScope == 'company'
                        ? 'e.g. Office Reception'
                        : 'e.g. Family (private)',
                  ),
                ),
                if (_sheetError != null) ...[
                  const SizedBox(height: 8),
                  Text(
                    _sheetError!,
                    style: const TextStyle(
                      color: AppTokens.danger,
                      fontSize: 12.2,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                ],
                const SizedBox(height: 10),
                SizedBox(
                  width: double.infinity,
                  child: FilledButton.icon(
                    key: const ValueKey('excluded_add_submit_btn'),
                    onPressed: state.isExcludedBusy ? null : _submit,
                    icon: state.isExcludedBusy
                        ? const SizedBox(
                            width: 16,
                            height: 16,
                            child: CircularProgressIndicator(
                              strokeWidth: 2,
                              color: Colors.white,
                            ),
                          )
                        : const Icon(Icons.add_rounded, size: 18),
                    label: Text(
                      _selectedScope == 'company'
                          ? 'Add Company Excluded Number'
                          : 'Add Personal Excluded Number',
                    ),
                  ),
                ),
                const SizedBox(height: 16),
                const Text(
                  'MY PERSONAL EXCLUDED NUMBERS (PRIVATE)',
                  style: TextStyle(
                    fontSize: 11,
                    fontWeight: FontWeight.w800,
                    letterSpacing: 0.6,
                    color: AppTokens.textSecondaryLight,
                  ),
                ),
                const SizedBox(height: 6),
                if (data.myPersonalNumbers.isEmpty)
                  Text(
                    'No personal excluded numbers added yet.',
                    style: Theme.of(context).textTheme.bodySmall,
                  )
                else
                  for (final item in data.myPersonalNumbers)
                    ListTile(
                      contentPadding: EdgeInsets.zero,
                      dense: true,
                      leading: const Icon(
                        Icons.lock_outline_rounded,
                        size: 19,
                        color: AppTokens.brandPrimary,
                      ),
                      title: Text(
                        item.phoneNumber,
                        style: const TextStyle(
                          fontWeight: FontWeight.w700,
                          fontSize: 13.5,
                        ),
                      ),
                      subtitle: item.label != null && item.label!.isNotEmpty
                          ? Text(item.label!)
                          : null,
                      trailing: IconButton(
                        key: ValueKey('excluded_delete_${item.id}'),
                        tooltip: 'Remove',
                        onPressed: state.isExcludedBusy
                            ? null
                            : () => ctrl.deleteExcludedNumber(item.id),
                        icon: const Icon(
                          Icons.delete_outline_rounded,
                          color: AppTokens.danger,
                          size: 20,
                        ),
                      ),
                    ),
                const SizedBox(height: 14),
                const Text(
                  'COMPANY INTERNAL NUMBERS',
                  style: TextStyle(
                    fontSize: 11,
                    fontWeight: FontWeight.w800,
                    letterSpacing: 0.6,
                    color: AppTokens.textSecondaryLight,
                  ),
                ),
                const SizedBox(height: 6),
                if (data.companyNumbers.isEmpty)
                  Text(
                    'No company internal numbers added by CEO/HR.',
                    style: Theme.of(context).textTheme.bodySmall,
                  )
                else
                  for (final item in data.companyNumbers)
                    ListTile(
                      contentPadding: EdgeInsets.zero,
                      dense: true,
                      leading: const Icon(
                        Icons.business_outlined,
                        size: 19,
                        color: AppTokens.brandSecondary,
                      ),
                      title: Text(
                        item.phoneNumber,
                        style: const TextStyle(
                          fontWeight: FontWeight.w700,
                          fontSize: 13.5,
                        ),
                      ),
                      subtitle: item.label != null && item.label!.isNotEmpty
                          ? Text(item.label!)
                          : null,
                      trailing: data.canManageCompanyNumbers
                          ? IconButton(
                              key: ValueKey('excluded_delete_${item.id}'),
                              tooltip: 'Remove',
                              onPressed: state.isExcludedBusy
                                  ? null
                                  : () => ctrl.deleteExcludedNumber(item.id),
                              icon: const Icon(
                                Icons.delete_outline_rounded,
                                color: AppTokens.danger,
                                size: 20,
                              ),
                            )
                          : null,
                    ),
                if (data.teamPersonalCounts.isNotEmpty) ...[
                  const SizedBox(height: 14),
                  const Text(
                    'STAFF PERSONAL EXCLUSIONS (COUNTS ONLY)',
                    style: TextStyle(
                      fontSize: 11,
                      fontWeight: FontWeight.w800,
                      letterSpacing: 0.6,
                      color: AppTokens.textSecondaryLight,
                    ),
                  ),
                  const SizedBox(height: 6),
                  for (final row in data.teamPersonalCounts)
                    ListTile(
                      contentPadding: EdgeInsets.zero,
                      dense: true,
                      title: Text(
                        row.employeeName,
                        style: const TextStyle(
                          fontWeight: FontWeight.w700,
                          fontSize: 13,
                        ),
                      ),
                      subtitle: Text(
                        '${row.employeeCode.isNotEmpty ? '${row.employeeCode} · ' : ''}${row.department}',
                        style: const TextStyle(fontSize: 11.5),
                      ),
                      trailing: _TinyPill(
                        label: '${row.personalExcludedCount} personal',
                        bg: AppTokens.pastelFor(context, AppTokens.pastelMint),
                        fg: AppTokens.brandDeep,
                      ),
                    ),
                ],
              ],
            ),
          ),
        ),
      ),
    );
  }
}
