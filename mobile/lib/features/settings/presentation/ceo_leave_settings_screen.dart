import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../../app/providers.dart';
import '../../../core/theme/app_tokens.dart';
import '../../../core/widgets/adaptive_components.dart';
import '../../auth/application/auth_controller.dart';
import '../../shared/presentation/async_content.dart';
import 'ceo_settings_widgets.dart';

class CeoLeaveSettingsScreen extends ConsumerStatefulWidget {
  const CeoLeaveSettingsScreen({super.key});

  @override
  ConsumerState<CeoLeaveSettingsScreen> createState() =>
      _CeoLeaveSettingsScreenState();
}

class _CeoLeaveSettingsScreenState
    extends ConsumerState<CeoLeaveSettingsScreen> {
  int _tabIndex = 0;
  bool _saving = false;
  late Future<_LeaveSettingsBundle> _future;

  // Editable sandwich policy state hydrated from bundle
  bool _sandwichHydrated = false;
  bool _sandwichEnabled = true;
  bool _countWeeklyOff = true;
  bool _countHoliday = true;
  String _sandwichCondition = 'BOTH_SIDES_MANDATORY';
  String _sandwichPayType = 'SAME_AS_APPLIED_LEAVE';

  @override
  void initState() {
    super.initState();
    _future = _load();
  }

  Future<_LeaveSettingsBundle> _load({bool forceRefresh = false}) async {
    final repo = ref.read(hrmsRepositoryProvider);
    final results = await Future.wait<dynamic>([
      repo.getCompanySettings(const [
        'master_leave_policies_data',
        'sandwich_policies_data',
      ]),
      repo.departments(forceRefresh: forceRefresh).catchError((_) => <Map<String, dynamic>>[]),
      repo.leaves().catchError((_) => <Map<String, dynamic>>[]),
    ]);

    final settings = results[0] as Map<String, dynamic>;
    final policies = settings['master_leave_policies_data'] is List
        ? (settings['master_leave_policies_data'] as List)
            .whereType<Map>()
            .map((e) => Map<String, dynamic>.from(e))
            .toList()
        : <Map<String, dynamic>>[];

    final sandwichList = settings['sandwich_policies_data'] is List
        ? (settings['sandwich_policies_data'] as List)
            .whereType<Map>()
            .map((e) => Map<String, dynamic>.from(e))
            .toList()
        : <Map<String, dynamic>>[];

    final depts = (results[1] as List<Map<String, dynamic>>)
        .map((d) => (d['name'] ?? d['department'] ?? '').toString().trim())
        .where((s) => s.isNotEmpty)
        .toSet()
        .toList()
      ..sort();

    final leaveRequests = results[2] as List<Map<String, dynamic>>;

    if (sandwichList.isNotEmpty) {
      final sp = sandwichList.first;
      _sandwichEnabled = sp['sandwichRuleEnabled'] != false &&
          (sp['status'] ?? 'Active').toString().toLowerCase() == 'active';
      _countWeeklyOff = sp['countWeeklyOffAsLeave'] != false;
      _countHoliday = sp['countPublicHolidayAsLeave'] != false;
      _sandwichCondition =
          (sp['sandwichCondition'] ?? 'BOTH_SIDES_MANDATORY').toString();
      _sandwichPayType =
          (sp['payType'] ?? 'SAME_AS_APPLIED_LEAVE').toString();
    } else if (!_sandwichHydrated) {
      _sandwichEnabled = false;
    }
    _sandwichHydrated = true;

    return _LeaveSettingsBundle(
      policies: policies,
      sandwichPolicies: sandwichList,
      departments: depts,
      leaveRequests: leaveRequests,
    );
  }

  void _reload() => setState(() => _future = _load(forceRefresh: true));

  Future<void> _savePolicies(List<Map<String, dynamic>> updated) async {
    setState(() => _saving = true);
    try {
      await ref
          .read(hrmsRepositoryProvider)
          .upsertCompanySetting('master_leave_policies_data', updated);
      if (mounted) {
        showCeoToast(context, 'Leave policies updated & synced with Web.');
        _reload();
      }
    } catch (e) {
      if (mounted) showCeoToast(context, e.toString(), isError: true);
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  Future<void> _openPolicyEditor(
    _LeaveSettingsBundle bundle, {
    Map<String, dynamic>? existing,
  }) async {
    final userName = ref.read(authControllerProvider).value?.name ?? 'CEO';
    final result = await showModalBottomSheet<Map<String, dynamic>>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => _LeavePolicyEditorSheet(
        departments: bundle.departments,
        existing: existing,
        actorName: userName,
      ),
    );
    if (result == null) return;
    final id = result['id'].toString();
    final updated = <Map<String, dynamic>>[
      ...bundle.policies.where((p) => p['id'].toString() != id),
      result,
    ];
    await _savePolicies(updated);
  }

  Future<void> _togglePolicyStatus(
    _LeaveSettingsBundle bundle,
    Map<String, dynamic> policy,
    bool active,
  ) async {
    final id = policy['id'].toString();
    final updated = bundle.policies.map((p) {
      if (p['id'].toString() != id) return p;
      return <String, dynamic>{
        ...p,
        'status': active ? 'Active' : 'Inactive',
        'updatedAt': DateTime.now().toUtc().toIso8601String(),
      };
    }).toList();
    await _savePolicies(updated);
  }

  Future<void> _deletePolicy(
    _LeaveSettingsBundle bundle,
    Map<String, dynamic> policy,
  ) async {
    final ok = await showAdaptiveConfirmDialog(
      context: context,
      title: 'Delete Leave Policy?',
      message: 'Remove "${policy['policyName']}" from company leave policies?',
      confirmLabel: 'Delete',
      destructive: true,
    );
    if (!ok) return;
    final id = policy['id'].toString();
    final updated =
        bundle.policies.where((p) => p['id'].toString() != id).toList();
    await _savePolicies(updated);
  }

  Future<void> _saveSandwichRule(_LeaveSettingsBundle bundle) async {
    setState(() => _saving = true);
    try {
      final now = DateTime.now().toUtc().toIso8601String();
      final actor = ref.read(authControllerProvider).value?.name ?? 'CEO';
      final base = bundle.sandwichPolicies.isNotEmpty
          ? Map<String, dynamic>.from(bundle.sandwichPolicies.first)
          : <String, dynamic>{
              'id': 'SLP-DEFAULT',
              'policyName': 'Corporate Sandwich Leave Policy',
              'description':
                  'Counts intervening weekly offs or public holidays between leave days.',
              'applicableLeaveTypes': const [
                'Casual Leave (CL)',
                'Sick Leave (SL)',
                'Earned Leave (EL)',
                'Privilege Leave (PL)',
                'Compensatory Off (Comp-Off)',
                'Loss of Pay (LOP)',
                'Unpaid Leave (LWP)',
              ],
              'applicableEmployees': 'ALL',
              'applicableDepartments': 'ALL',
              'applicableDesignations': 'ALL',
              'applicableBranches': 'ALL',
              'effectiveFrom': '2026-01-01',
              'createdAt': now,
              'createdBy': actor,
              'version': 1,
            };

      base['sandwichRuleEnabled'] = _sandwichEnabled;
      base['status'] = _sandwichEnabled ? 'Active' : 'Inactive';
      base['countWeeklyOffAsLeave'] = _countWeeklyOff;
      base['countPublicHolidayAsLeave'] = _countHoliday;
      base['sandwichCondition'] = _sandwichCondition;
      base['payType'] = _sandwichPayType;
      base['version'] = ((base['version'] as num?)?.toInt() ?? 1) + 1;
      base['updatedAt'] = now;
      base['updatedBy'] = actor;

      final rest = bundle.sandwichPolicies.length > 1
          ? bundle.sandwichPolicies.sublist(1)
          : const <Map<String, dynamic>>[];
      await ref
          .read(hrmsRepositoryProvider)
          .upsertCompanySetting('sandwich_policies_data', [base, ...rest]);
      if (mounted) {
        showCeoToast(context, 'Sandwich leave rule saved.');
        _reload();
      }
    } catch (e) {
      if (mounted) showCeoToast(context, e.toString(), isError: true);
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  Future<void> _decideLeave(String id, String status) async {
    setState(() => _saving = true);
    try {
      await ref.read(hrmsRepositoryProvider).decideLeave(id, status);
      if (mounted) {
        showCeoToast(context, 'Leave request marked $status.');
        _reload();
      }
    } catch (e) {
      if (mounted) showCeoToast(context, e.toString(), isError: true);
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return CeoOnlyGuard(
      featureTitle: 'Leave Management Settings',
      child: FutureBuilder<_LeaveSettingsBundle>(
        future: _future,
        builder: (context, snapshot) {
          if (snapshot.connectionState != ConnectionState.done) {
            return const Center(child: CircularProgressIndicator());
          }
          if (snapshot.hasError) {
            return AppErrorView(error: snapshot.error!, onRetry: _reload);
          }
          final bundle = snapshot.data!;
          final pendingLeaves = bundle.leaveRequests
              .where((l) =>
                  (l['status'] ?? '').toString().toLowerCase() == 'pending')
              .length;

          return Column(
            children: [
              const SizedBox(height: 8),
              CeoSettingsTabBar(
                selectedIndex: _tabIndex,
                onSelect: (idx) => setState(() => _tabIndex = idx),
                tabs: [
                  (
                    label: 'Policies',
                    icon: Icons.policy_outlined,
                    badge: bundle.policies.length,
                  ),
                  const (
                    label: 'Sandwich Rule',
                    icon: Icons.layers_outlined,
                    badge: null,
                  ),
                  (
                    label: 'Requests',
                    icon: Icons.event_note_rounded,
                    badge: pendingLeaves,
                  ),
                ],
              ),
              const SizedBox(height: 8),
              Expanded(
                child: RefreshIndicator(
                  onRefresh: () async {
                    _reload();
                    await _future;
                  },
                  child: switch (_tabIndex) {
                    0 => _buildPoliciesTab(context, bundle),
                    1 => _buildSandwichTab(context, bundle),
                    _ => _buildRequestsTab(context, bundle),
                  },
                ),
              ),
            ],
          );
        },
      ),
    );
  }

  Widget _buildPoliciesTab(BuildContext context, _LeaveSettingsBundle bundle) {
    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 6, 16, 40),
      children: [
        Row(
          children: [
            Expanded(
              child: Text(
                'Master Leave Policies (${bundle.policies.length})',
                style: Theme.of(context)
                    .textTheme
                    .titleSmall
                    ?.copyWith(fontWeight: FontWeight.w800),
              ),
            ),
            FilledButton.icon(
              onPressed: _saving ? null : () => _openPolicyEditor(bundle),
              icon: const Icon(Icons.add_rounded, size: 18),
              label: const Text('Add Policy'),
            ),
          ],
        ),
        const SizedBox(height: 12),
        if (bundle.policies.isEmpty)
          const CeoGlassPanel(
            child: EmptyState(
              icon: Icons.event_busy_outlined,
              title: 'No Leave Policies Yet',
              message:
                  'Create your first leave policy to configure paid/unpaid quotas, carry forward, and encashment rules.',
            ),
          )
        else
          for (final policy in bundle.policies) ...[
            Builder(builder: (context) {
              final active =
                  (policy['status'] ?? 'Active').toString() == 'Active';
              final types = policy['leaveTypes'] is List
                  ? (policy['leaveTypes'] as List).whereType<Map>().toList()
                  : const <Map>[];
              final primary = types.isNotEmpty ? types.first : const {};
              final isPaid = primary['isPaid'] != false;
              final perYear = (primary['quotaPerYear'] as num?)?.toDouble() ?? 12;
              final monthlyFree =
                  (policy['monthlyFreeUnpaidLeaves'] as num?)?.toDouble() ?? 0;
              final quotaText = monthlyFree > 0
                  ? '${monthlyFree.toStringAsFixed(0)} day(s) / month'
                  : '${perYear.toStringAsFixed(0)} day(s) / year';
              final carry = policy['allowCarryForward'] == true;
              final encash = policy['allowEncashment'] == true;

              return CeoGlassPanel(
                margin: const EdgeInsets.only(bottom: 12),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                (policy['policyName'] ?? 'Leave Policy')
                                    .toString(),
                                style: const TextStyle(
                                  fontWeight: FontWeight.w800,
                                  fontSize: 15,
                                ),
                              ),
                              const SizedBox(height: 3),
                              Text(
                                (primary['name'] ?? 'Casual Leave (CL)')
                                    .toString(),
                                style: Theme.of(context).textTheme.bodySmall,
                              ),
                            ],
                          ),
                        ),
                        Switch.adaptive(
                          value: active,
                          onChanged: _saving
                              ? null
                              : (v) => _togglePolicyStatus(bundle, policy, v),
                        ),
                      ],
                    ),
                    const SizedBox(height: 8),
                    Wrap(
                      spacing: 6,
                      runSpacing: 6,
                      children: [
                        CeoStatusChip(
                          label: isPaid ? 'Paid' : 'Unpaid (LOP)',
                          tone: isPaid ? 'success' : 'warning',
                        ),
                        CeoStatusChip(label: quotaText, tone: 'primary'),
                        if (carry)
                          CeoStatusChip(
                            label:
                                'Carry Forward (${policy['maxCarryForwardDays'] ?? 5}d)',
                            tone: 'muted',
                          ),
                        if (encash)
                          const CeoStatusChip(
                            label: 'Encashable',
                            tone: 'muted',
                          ),
                      ],
                    ),
                    const SizedBox(height: 10),
                    Row(
                      children: [
                        Expanded(
                          child: OutlinedButton.icon(
                            onPressed: _saving
                                ? null
                                : () =>
                                    _openPolicyEditor(bundle, existing: policy),
                            icon: const Icon(Icons.edit_outlined, size: 16),
                            label: const Text('Edit'),
                          ),
                        ),
                        const SizedBox(width: 8),
                        IconButton(
                          onPressed: _saving
                              ? null
                              : () => _deletePolicy(bundle, policy),
                          icon: const Icon(
                            Icons.delete_outline_rounded,
                            color: AppTokens.danger,
                          ),
                        ),
                      ],
                    ),
                  ],
                ),
              );
            }),
          ],
      ],
    );
  }

  Widget _buildSandwichTab(BuildContext context, _LeaveSettingsBundle bundle) {
    final countedDays =
        (_sandwichEnabled && _countWeeklyOff) ? '4 days' : '2 days';
    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 6, 16, 40),
      children: [
        CeoGlassPanel(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              SwitchListTile.adaptive(
                contentPadding: EdgeInsets.zero,
                title: const Text(
                  'Enable Sandwich Leave Rule',
                  style: TextStyle(fontWeight: FontWeight.w800),
                ),
                subtitle: const Text(
                  'Count intervening weekends or holidays between leave days.',
                ),
                value: _sandwichEnabled,
                onChanged: (v) => setState(() => _sandwichEnabled = v),
              ),
              const Divider(),
              SwitchListTile.adaptive(
                contentPadding: EdgeInsets.zero,
                title: const Text('Count Intervening Weekly Offs'),
                value: _countWeeklyOff,
                onChanged: _sandwichEnabled
                    ? (v) => setState(() => _countWeeklyOff = v)
                    : null,
              ),
              SwitchListTile.adaptive(
                contentPadding: EdgeInsets.zero,
                title: const Text('Count Intervening Public Holidays'),
                value: _countHoliday,
                onChanged: _sandwichEnabled
                    ? (v) => setState(() => _countHoliday = v)
                    : null,
              ),
              const SizedBox(height: 10),
              DropdownButtonFormField<String>(
                initialValue: _sandwichCondition,
                decoration:
                    ceoFieldDecoration(context, label: 'Trigger Condition'),
                items: const [
                  DropdownMenuItem(
                    value: 'BOTH_SIDES_MANDATORY',
                    child: Text('Leave Before & After (Both Sides)'),
                  ),
                  DropdownMenuItem(
                    value: 'LEAVE_ONLY_BEFORE',
                    child: Text('Leave Before Only (Either Side)'),
                  ),
                  DropdownMenuItem(
                    value: 'LEAVE_ONLY_AFTER',
                    child: Text('Leave After Only'),
                  ),
                ],
                onChanged: _sandwichEnabled
                    ? (v) {
                        if (v != null) setState(() => _sandwichCondition = v);
                      }
                    : null,
              ),
              const SizedBox(height: 10),
              DropdownButtonFormField<String>(
                initialValue: _sandwichPayType,
                decoration:
                    ceoFieldDecoration(context, label: 'Pay Treatment'),
                items: const [
                  DropdownMenuItem(
                    value: 'SAME_AS_APPLIED_LEAVE',
                    child: Text('Same as Applied Leave'),
                  ),
                  DropdownMenuItem(
                    value: 'PAID_LEAVE',
                    child: Text('Paid Leave'),
                  ),
                  DropdownMenuItem(
                    value: 'UNPAID_LEAVE',
                    child: Text('Unpaid Leave (LOP)'),
                  ),
                ],
                onChanged: _sandwichEnabled
                    ? (v) {
                        if (v != null) setState(() => _sandwichPayType = v);
                      }
                    : null,
              ),
              const SizedBox(height: 14),
              // Visual Example Strip
              Container(
                padding: const EdgeInsets.all(12),
                decoration: BoxDecoration(
                  color: Theme.of(context)
                      .colorScheme
                      .primary
                      .withValues(alpha: 0.08),
                  borderRadius: BorderRadius.circular(12),
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      'Example: Fri (Leave) → Sat (Off) → Sun (Off) → Mon (Leave)',
                      style: Theme.of(context)
                          .textTheme
                          .labelMedium
                          ?.copyWith(fontWeight: FontWeight.w700),
                    ),
                    const SizedBox(height: 4),
                    Text(
                      'Total leave deducted under current rule: $countedDays',
                      style: Theme.of(context).textTheme.bodySmall,
                    ),
                  ],
                ),
              ),
              const SizedBox(height: 16),
              SizedBox(
                width: double.infinity,
                child: FilledButton.icon(
                  onPressed: _saving ? null : () => _saveSandwichRule(bundle),
                  icon: const Icon(Icons.save_rounded),
                  label: Text(_saving ? 'Saving…' : 'Save Sandwich Rule'),
                ),
              ),
            ],
          ),
        ),
      ],
    );
  }

  Widget _buildRequestsTab(BuildContext context, _LeaveSettingsBundle bundle) {
    final leaves = bundle.leaveRequests;
    if (leaves.isEmpty) {
      return ListView(
        padding: const EdgeInsets.all(16),
        children: const [
          CeoGlassPanel(
            child: EmptyState(
              icon: Icons.check_circle_outline_rounded,
              title: 'No Leave Requests',
              message: 'Team leave applications will appear here for CEO review.',
            ),
          ),
        ],
      );
    }

    return ListView.builder(
      padding: const EdgeInsets.fromLTRB(16, 6, 16, 40),
      itemCount: leaves.length,
      itemBuilder: (context, idx) {
        final lv = leaves[idx];
        final id = (lv['id'] ?? '').toString();
        final status = (lv['status'] ?? 'Pending').toString();
        final isPending = status.toLowerCase() == 'pending';
        final name =
            (lv['employee_name'] ?? lv['employeeName'] ?? lv['employee_id'] ?? 'Employee')
                .toString();
        final type = (lv['leave_type'] ?? lv['type'] ?? 'Leave').toString();
        final start = (lv['start_date'] ?? lv['startDate'] ?? '').toString();
        final end = (lv['end_date'] ?? lv['endDate'] ?? start).toString();
        final sShort = start.length >= 10 ? start.substring(0, 10) : start;
        final eShort = end.length >= 10 ? end.substring(0, 10) : end;

        return CeoGlassPanel(
          margin: const EdgeInsets.only(bottom: 10),
          padding: const EdgeInsets.all(14),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Expanded(
                    child: Text(
                      name,
                      style: const TextStyle(
                        fontWeight: FontWeight.w700,
                        fontSize: 14.5,
                      ),
                    ),
                  ),
                  CeoStatusChip(
                    label: status,
                    tone: isPending
                        ? 'warning'
                        : status.toLowerCase() == 'approved'
                            ? 'success'
                            : 'danger',
                  ),
                ],
              ),
              const SizedBox(height: 4),
              Text(
                '$type · $sShort${eShort != sShort ? ' to $eShort' : ''}',
                style: Theme.of(context).textTheme.bodySmall,
              ),
              if ((lv['reason'] ?? '').toString().trim().isNotEmpty) ...[
                const SizedBox(height: 4),
                Text(
                  lv['reason'].toString(),
                  style: Theme.of(context).textTheme.bodySmall,
                ),
              ],
              if (isPending && id.isNotEmpty) ...[
                const SizedBox(height: 10),
                Row(
                  children: [
                    Expanded(
                      child: OutlinedButton.icon(
                        onPressed:
                            _saving ? null : () => _decideLeave(id, 'Rejected'),
                        icon: const Icon(Icons.close_rounded,
                            size: 16, color: AppTokens.danger),
                        label: const Text('Reject'),
                      ),
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: FilledButton.icon(
                        onPressed:
                            _saving ? null : () => _decideLeave(id, 'Approved'),
                        icon: const Icon(Icons.check_rounded, size: 16),
                        label: const Text('Approve'),
                      ),
                    ),
                  ],
                ),
              ],
            ],
          ),
        );
      },
    );
  }
}

class _LeaveSettingsBundle {
  const _LeaveSettingsBundle({
    required this.policies,
    required this.sandwichPolicies,
    required this.departments,
    required this.leaveRequests,
  });

  final List<Map<String, dynamic>> policies;
  final List<Map<String, dynamic>> sandwichPolicies;
  final List<String> departments;
  final List<Map<String, dynamic>> leaveRequests;
}

class _LeavePolicyEditorSheet extends StatefulWidget {
  const _LeavePolicyEditorSheet({
    required this.departments,
    required this.actorName,
    this.existing,
  });

  final List<String> departments;
  final String actorName;
  final Map<String, dynamic>? existing;

  @override
  State<_LeavePolicyEditorSheet> createState() =>
      _LeavePolicyEditorSheetState();
}

class _LeavePolicyEditorSheetState extends State<_LeavePolicyEditorSheet> {
  static const _leaveTypeOptions = [
    'Casual Leave (CL)',
    'Sick Leave (SL)',
    'Earned Leave (EL)',
    'Privilege Leave (PL)',
    'Compensatory Off (Comp-Off)',
    'Maternity Leave',
    'Paternity Leave',
    'Bereavement Leave',
    'Loss of Pay (LOP)',
  ];

  late final TextEditingController _nameCtrl;
  late final TextEditingController _descCtrl;
  late final TextEditingController _quotaCtrl;
  late final TextEditingController _carryMaxCtrl;
  late final TextEditingController _encashMaxCtrl;
  late String _leaveType;
  late bool _isPerMonth;
  late bool _isPaid;
  late bool _allowCarry;
  late bool _allowEncash;
  late String _approvalFlow;
  late Set<String> _selectedDepts;
  late bool _allDepartments;

  @override
  void initState() {
    super.initState();
    final ex = widget.existing;
    final types = ex?['leaveTypes'] is List
        ? (ex!['leaveTypes'] as List).whereType<Map>().toList()
        : const <Map>[];
    final primary = types.isNotEmpty ? types.first : const {};

    _nameCtrl = TextEditingController(
      text: (ex?['policyName'] ?? 'Standard Casual Leave Policy').toString(),
    );
    _descCtrl = TextEditingController(
      text: (ex?['description'] ?? '').toString(),
    );
    final rawType = (primary['name'] ?? 'Casual Leave (CL)').toString();
    _leaveType = _leaveTypeOptions.contains(rawType)
        ? rawType
        : _leaveTypeOptions.first;
    _isPaid = primary['isPaid'] != false;
    final monthlyFree =
        (ex?['monthlyFreeUnpaidLeaves'] as num?)?.toDouble() ?? 0;
    final perYear = (primary['quotaPerYear'] as num?)?.toDouble() ?? 12;
    _isPerMonth = monthlyFree > 0;
    _quotaCtrl = TextEditingController(
      text: (_isPerMonth ? monthlyFree : perYear).toStringAsFixed(0),
    );
    _allowCarry = ex?['allowCarryForward'] == true;
    _carryMaxCtrl = TextEditingController(
      text: '${(ex?['maxCarryForwardDays'] as num?)?.toInt() ?? 5}',
    );
    _allowEncash = ex?['allowEncashment'] == true;
    _encashMaxCtrl = TextEditingController(
      text: '${(ex?['maxEncashableDays'] as num?)?.toInt() ?? 10}',
    );
    _approvalFlow = (ex?['approvalFlow'] ?? 'EMPLOYEE_HR').toString();
    if (!const ['EMPLOYEE_HR', 'EMPLOYEE_HR_CEO', 'EMPLOYEE_MANAGER_HR']
        .contains(_approvalFlow)) {
      _approvalFlow = 'EMPLOYEE_HR';
    }
    final appDepts = ex?['applicableDepartments'];
    if (appDepts is List && appDepts.isNotEmpty) {
      _allDepartments = false;
      _selectedDepts = appDepts.map((e) => e.toString()).toSet();
    } else {
      _allDepartments = true;
      _selectedDepts = {};
    }
  }

  @override
  void dispose() {
    _nameCtrl.dispose();
    _descCtrl.dispose();
    _quotaCtrl.dispose();
    _carryMaxCtrl.dispose();
    _encashMaxCtrl.dispose();
    super.dispose();
  }

  void _submit() {
    final name = _nameCtrl.text.trim();
    final quota = double.tryParse(_quotaCtrl.text.trim()) ?? 0;
    if (name.isEmpty || quota <= 0) {
      showCeoToast(context, 'Enter a policy name and valid leave quota.',
          isError: true);
      return;
    }
    final ts = DateTime.now().millisecondsSinceEpoch;
    final nowIso = DateTime.now().toUtc().toIso8601String();
    final quotaPerYear = _isPerMonth ? quota * 12 : quota;
    final leaveTypes = <Map<String, dynamic>>[
      {
        'id': 'lt-$ts',
        'name': _leaveType,
        'isPaid': _isPaid,
        'quotaPerYear': quotaPerYear,
        'description': _descCtrl.text.trim(),
        'color': _isPaid ? '#0E7490' : '#EF4444',
      },
      if (_isPaid)
        {
          'id': 'lt-ul-$ts',
          'name': 'Unpaid Leave (LWP)',
          'isPaid': false,
          'quotaPerYear': 12,
          'description': 'Loss of pay leave beyond paid quota',
          'color': '#EF4444',
        },
    ];

    final payload = <String, dynamic>{
      ...?widget.existing,
      'id': (widget.existing?['id'] ?? 'LP-$ts').toString(),
      'policyName': name,
      'description': _descCtrl.text.trim(),
      'applicableEmployees': 'ALL',
      'applicableDepartments':
          (_allDepartments || _selectedDepts.isEmpty)
              ? 'ALL'
              : _selectedDepts.toList(),
      'applicableBranches': 'ALL',
      'applicableEmploymentType': 'ALL',
      'applicableGender': 'ALL',
      'effectiveDate': (widget.existing?['effectiveDate'] ??
              DateFormat('yyyy-MM-dd').format(DateTime.now()))
          .toString(),
      'status': (widget.existing?['status'] ?? 'Active').toString(),
      'version': ((widget.existing?['version'] as num?)?.toInt() ?? 0) + 1,
      'leaveTypes': leaveTypes,
      'monthlyFreeUnpaidLeaves': (_isPerMonth && _isPaid) ? quota : 0,
      'allowCarryForward': _allowCarry,
      'maxCarryForwardDays':
          _allowCarry ? (int.tryParse(_carryMaxCtrl.text) ?? 5) : 0,
      'carryForwardExpiryMonths': 12,
      'allowEncashment': _allowEncash,
      'maxEncashableDays':
          _allowEncash ? (int.tryParse(_encashMaxCtrl.text) ?? 10) : 0,
      'minBalanceForEncashment': 5,
      'encashmentCalculationBase': 'BASIC',
      'deductionRuleType': 'DAILY_SALARY',
      'fixedDeductionAmount': 1000,
      'dailySalaryMultiplier': 1,
      'percentageOfDailySalary': 100,
      'customFormula': '(DAILY_SALARY * UNPAID_DAYS)',
      'approvalFlow': _approvalFlow,
      'deductionVisibility': 'GENERIC',
      'genericCategoryLabel': 'OTHERS',
      'createdAt': (widget.existing?['createdAt'] ?? nowIso).toString(),
      'createdBy': (widget.existing?['createdBy'] ?? widget.actorName).toString(),
      'updatedAt': nowIso,
      'updatedBy': widget.actorName,
    };

    Navigator.pop(context, payload);
  }

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: EdgeInsets.fromLTRB(
        20,
        12,
        20,
        MediaQuery.viewInsetsOf(context).bottom + 24,
      ),
      child: SingleChildScrollView(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              widget.existing == null
                  ? 'Create Leave Policy'
                  : 'Edit Leave Policy',
              style: Theme.of(context)
                  .textTheme
                  .titleLarge
                  ?.copyWith(fontWeight: FontWeight.w800),
            ),
            const SizedBox(height: 14),
            TextField(
              controller: _nameCtrl,
              decoration: ceoFieldDecoration(context, label: 'Policy Name'),
            ),
            const SizedBox(height: 10),
            DropdownButtonFormField<String>(
              initialValue: _leaveType,
              decoration: ceoFieldDecoration(context, label: 'Leave Type'),
              items: _leaveTypeOptions
                  .map((t) => DropdownMenuItem(value: t, child: Text(t)))
                  .toList(),
              onChanged: (v) {
                if (v != null) setState(() => _leaveType = v);
              },
            ),
            const SizedBox(height: 12),
            Row(
              children: [
                Expanded(
                  child: TextField(
                    controller: _quotaCtrl,
                    keyboardType: TextInputType.number,
                    decoration: ceoFieldDecoration(context, label: 'Quota Days'),
                  ),
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: AdaptiveSegmentedControl<bool>(
                    values: const [true, false],
                    selected: _isPerMonth,
                    labelBuilder: (m) => m ? '/ Month' : '/ Year',
                    onChanged: (v) => setState(() => _isPerMonth = v),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 10),
            SwitchListTile.adaptive(
              contentPadding: EdgeInsets.zero,
              title: const Text('Paid Leave'),
              subtitle: const Text('Turn off for Unpaid / Loss of Pay (LOP)'),
              value: _isPaid,
              onChanged: (v) => setState(() => _isPaid = v),
            ),
            SwitchListTile.adaptive(
              contentPadding: EdgeInsets.zero,
              title: const Text('Apply to All Departments'),
              value: _allDepartments,
              onChanged: (v) => setState(() => _allDepartments = v),
            ),
            if (!_allDepartments && widget.departments.isNotEmpty)
              Wrap(
                spacing: 6,
                runSpacing: 6,
                children: widget.departments.map((d) {
                  return FilterChip(
                    label: Text(d),
                    selected: _selectedDepts.contains(d),
                    onSelected: (v) => setState(() {
                      if (v) {
                        _selectedDepts.add(d);
                      } else {
                        _selectedDepts.remove(d);
                      }
                    }),
                  );
                }).toList(),
              ),
            const SizedBox(height: 6),
            SwitchListTile.adaptive(
              contentPadding: EdgeInsets.zero,
              title: const Text('Allow Carry Forward'),
              value: _allowCarry,
              onChanged: (v) => setState(() => _allowCarry = v),
            ),
            if (_allowCarry)
              TextField(
                controller: _carryMaxCtrl,
                keyboardType: TextInputType.number,
                decoration: ceoFieldDecoration(
                  context,
                  label: 'Max Carry Forward Days',
                ),
              ),
            SwitchListTile.adaptive(
              contentPadding: EdgeInsets.zero,
              title: const Text('Allow Leave Encashment'),
              value: _allowEncash,
              onChanged: (v) => setState(() => _allowEncash = v),
            ),
            if (_allowEncash)
              TextField(
                controller: _encashMaxCtrl,
                keyboardType: TextInputType.number,
                decoration: ceoFieldDecoration(
                  context,
                  label: 'Max Encashable Days',
                ),
              ),
            const SizedBox(height: 10),
            DropdownButtonFormField<String>(
              initialValue: _approvalFlow,
              decoration: ceoFieldDecoration(context, label: 'Approval Flow'),
              items: const [
                DropdownMenuItem(
                  value: 'EMPLOYEE_HR',
                  child: Text('Employee → HR'),
                ),
                DropdownMenuItem(
                  value: 'EMPLOYEE_HR_CEO',
                  child: Text('Employee → HR → CEO'),
                ),
                DropdownMenuItem(
                  value: 'EMPLOYEE_MANAGER_HR',
                  child: Text('Employee → Manager → HR'),
                ),
              ],
              onChanged: (v) {
                if (v != null) setState(() => _approvalFlow = v);
              },
            ),
            const SizedBox(height: 10),
            TextField(
              controller: _descCtrl,
              decoration:
                  ceoFieldDecoration(context, label: 'Description (Optional)'),
            ),
            const SizedBox(height: 16),
            FilledButton.icon(
              onPressed: _submit,
              icon: const Icon(Icons.save_rounded),
              label: const Text('Save Leave Policy'),
            ),
          ],
        ),
      ),
    );
  }
}
