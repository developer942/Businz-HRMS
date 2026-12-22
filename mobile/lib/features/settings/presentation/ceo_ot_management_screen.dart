import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';

import '../../../app/providers.dart';
import '../../../core/theme/app_tokens.dart';
import '../../../core/utils/employee_filters.dart';
import '../../../core/utils/overtime_calculator.dart';
import '../../../core/widgets/adaptive_components.dart';
import '../../shared/presentation/async_content.dart';
import 'ceo_settings_widgets.dart';

class CeoOtManagementScreen extends ConsumerStatefulWidget {
  const CeoOtManagementScreen({super.key});

  @override
  ConsumerState<CeoOtManagementScreen> createState() =>
      _CeoOtManagementScreenState();
}

class _CeoOtManagementScreenState extends ConsumerState<CeoOtManagementScreen> {
  int _tabIndex = 0;
  bool _saving = false;
  String _requestFilter = 'All';
  late Future<_OtManagementBundle> _future;

  @override
  void initState() {
    super.initState();
    _future = _load();
  }

  Future<_OtManagementBundle> _load({bool forceRefresh = false}) async {
    final repo = ref.read(hrmsRepositoryProvider);
    if (forceRefresh) repo.invalidatePayrollCache();
    final results = await Future.wait<dynamic>([
      repo.getCompanySettings(const [
        'overtime_policy_data',
        'department_ot_policies_data',
        'employee_ot_policies_data',
        'overtime_records_data',
        'overtime_requests_data',
        'payroll_settings_config',
      ]),
      repo.departments(forceRefresh: forceRefresh).catchError((_) => <Map<String, dynamic>>[]),
      repo.employees(activeOnly: true, forceRefresh: forceRefresh).catchError((_) => <Map<String, dynamic>>[]),
      repo.overtimeRecords().catchError((_) => <Map<String, dynamic>>[]),
    ]);

    final settings = results[0] as Map<String, dynamic>;
    final rawPolicy = settings['overtime_policy_data'];
    final policy = rawPolicy is Map
        ? Map<String, dynamic>.from(rawPolicy)
        : _defaultOtPolicy();
    final deptPolicies = settings['department_ot_policies_data'] is List
        ? (settings['department_ot_policies_data'] as List)
            .whereType<Map>()
            .map((e) => Map<String, dynamic>.from(e))
            .toList()
        : <Map<String, dynamic>>[];
    final empPolicies = settings['employee_ot_policies_data'] is List
        ? (settings['employee_ot_policies_data'] as List)
            .whereType<Map>()
            .map((e) => Map<String, dynamic>.from(e))
            .toList()
        : <Map<String, dynamic>>[];

    final departments = (results[1] as List<Map<String, dynamic>>)
        .map((d) => (d['name'] ?? d['department'] ?? '').toString().trim())
        .where((name) =>
            name.isNotEmpty &&
            !RegExp(r'^(ceo|owner|board|management)$', caseSensitive: false)
                .hasMatch(name))
        .toSet()
        .toList()
      ..sort();

    final staff = excludeCeoEmployees(results[2] as List<Map<String, dynamic>>);
    final seenReqIds = <String>{};
    final requests = <Map<String, dynamic>>[];
    void addReqs(dynamic raw) {
      if (raw is! List) return;
      for (final item in raw.whereType<Map>()) {
        final m = Map<String, dynamic>.from(item);
        if (isCeoEmployeeRecord(m)) continue;
        final id = (m['id'] ?? '').toString().trim();
        final k = id.isNotEmpty
            ? id
            : '${m['employeeId'] ?? m['employee_id']}_${m['date']}_${m['status']}';
        if (seenReqIds.add(k)) requests.add(m);
      }
    }
    addReqs(results[3]);
    addReqs(settings['overtime_records_data']);
    addReqs(settings['overtime_requests_data']);
    final payrollConfig = settings['payroll_settings_config'] is Map
        ? Map<String, dynamic>.from(settings['payroll_settings_config'] as Map)
        : null;

    return _OtManagementBundle(
      policy: policy,
      departmentPolicies: deptPolicies,
      employeePolicies: empPolicies,
      departments: departments,
      employees: staff,
      requests: requests,
      payrollConfig: payrollConfig,
    );
  }

  static Map<String, dynamic> _defaultOtPolicy() => {
        'id': 'OTP-001',
        'policyName': 'Company Overtime (OT) Policy',
        'enabled': true,
        'calculationMethod': 'Shift Based',
        'wageBase': 'GROSS',
        'rateMethod': 'Daily Salary Based',
        'fixedRatePerHour': 100,
        'divisorMode': 'CALENDAR_DAYS',
        'defaultDailyPaidHours': 9,
        'otEligibleAfterMinutes': 570,
        'roundOtToNearest30Mins': false,
        'defaultMultiplier': '2x Salary',
        'rateType': '2x Salary',
        'regularMultiplier': 2.0,
        'weekendMultiplier': 2.0,
        'holidayMultiplier': 2.0,
        'statutoryMultiplier': 2.0,
        'minimumOtDurationMinutes': 30,
        'maximumDailyOtHours': 4.0,
        'maximumWeeklyOtHours': 12.0,
        'maximumMonthlyOtHours': 60.0,
        'approvalRequired': true,
        'approver': 'HR_AND_CEO',
        'effectiveFrom': DateFormat('yyyy-MM-dd').format(DateTime.now()),
        'version': 2,
        'payslipVisibility': {
          'showOtHoursOnPayslip': true,
          'showOtAmountOnPayslip': true,
          'showOtRateOnPayslip': true,
          'showOtCalculationDetailsOnPayslip': false,
          'showEmployerContributionOnPayslip': false,
        },
      };

  void _reload({bool forceRefresh = true}) {
    setState(() => _future = _load(forceRefresh: forceRefresh));
  }

  Future<void> _toggleMasterPolicy(
    _OtManagementBundle bundle,
    bool enabled,
  ) async {
    setState(() => _saving = true);
    try {
      final updated = Map<String, dynamic>.from(bundle.policy)
        ..['enabled'] = enabled
        ..['version'] = math.max(2, ((bundle.policy['version'] as num?)?.toInt() ?? 2));
      await ref.read(hrmsRepositoryProvider).saveOvertimePolicies(
            policy: updated,
            departmentPolicies: bundle.departmentPolicies,
            employeePolicies: bundle.employeePolicies,
          );
      if (!mounted) return;
      showCeoToast(
        context,
        enabled ? 'Overtime Policy enabled.' : 'Overtime Policy paused.',
      );
      _reload();
    } catch (e) {
      if (mounted) showCeoToast(context, e.toString(), isError: true);
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  Future<void> _openPolicyEditor(_OtManagementBundle bundle) async {
    final saved = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => _OtPolicyEditorSheet(
        bundle: bundle,
        onSave: (policy, deptPolicies) async {
          await ref.read(hrmsRepositoryProvider).saveOvertimePolicies(
                policy: policy,
                departmentPolicies: deptPolicies,
                employeePolicies: bundle.employeePolicies,
              );
        },
      ),
    );
    if (saved == true && mounted) {
      showCeoToast(context, 'OT Policy saved & synced with Web.');
      _reload();
    }
  }

  Future<void> _openAddExceptionSheet(_OtManagementBundle bundle) async {
    final saved = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => _EmployeeExceptionSheet(
        employees: bundle.employees,
        existing: bundle.employeePolicies,
        onSave: (updatedList) async {
          await ref.read(hrmsRepositoryProvider).saveOvertimePolicies(
                policy: bundle.policy,
                departmentPolicies: bundle.departmentPolicies,
                employeePolicies: updatedList,
              );
        },
      ),
    );
    if (saved == true && mounted) {
      showCeoToast(context, 'Employee OT exception saved.');
      _reload();
    }
  }

  Future<void> _removeException(
    _OtManagementBundle bundle,
    Map<String, dynamic> target,
  ) async {
    final targetId = (target['id'] ?? target['employeeId'] ?? '').toString();
    final updated = bundle.employeePolicies
        .where((e) => (e['id'] ?? e['employeeId'] ?? '').toString() != targetId)
        .toList();
    setState(() => _saving = true);
    try {
      await ref.read(hrmsRepositoryProvider).saveOvertimePolicies(
            policy: bundle.policy,
            departmentPolicies: bundle.departmentPolicies,
            employeePolicies: updated,
          );
      if (mounted) {
        showCeoToast(context, 'Employee exception removed.');
        _reload();
      }
    } catch (e) {
      if (mounted) showCeoToast(context, e.toString(), isError: true);
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  Future<void> _approveRequest(String id) async {
    setState(() => _saving = true);
    try {
      await ref.read(hrmsRepositoryProvider).approveOvertimeRecord(id);
      if (mounted) {
        showCeoToast(context, 'Overtime request approved.');
        _reload();
      }
    } catch (e) {
      if (mounted) showCeoToast(context, e.toString(), isError: true);
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  Future<void> _openLogOtSheet(_OtManagementBundle bundle) async {
    final saved = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => _LogManualOtSheet(
        employees: bundle.employees,
        onSubmit: (payload) async {
          await ref.read(hrmsRepositoryProvider).createOvertimeRecord(payload);
        },
      ),
    );
    if (saved == true && mounted) {
      showCeoToast(context, 'Overtime entry logged.');
      _reload();
    }
  }

  @override
  Widget build(BuildContext context) {
    return CeoOnlyGuard(
      featureTitle: 'OT Management',
      child: FutureBuilder<_OtManagementBundle>(
        future: _future,
        builder: (context, snapshot) {
          if (snapshot.connectionState != ConnectionState.done) {
            return const Center(child: CircularProgressIndicator());
          }
          if (snapshot.hasError) {
            return AppErrorView(error: snapshot.error!, onRetry: _reload);
          }
          final bundle = snapshot.data!;
          final pendingCount = bundle.requests
              .where((r) => _isPendingStatus('${r['status'] ?? 'Pending'}'))
              .length;

          return Column(
            children: [
              const SizedBox(height: 8),
              CeoSettingsTabBar(
                selectedIndex: _tabIndex,
                onSelect: (idx) => setState(() => _tabIndex = idx),
                tabs: [
                  const (
                    label: 'OT Policy',
                    icon: Icons.tune_rounded,
                    badge: null,
                  ),
                  (
                    label: 'Exceptions',
                    icon: Icons.person_outline_rounded,
                    badge: bundle.employeePolicies.length,
                  ),
                  (
                    label: 'Requests',
                    icon: Icons.pending_actions_rounded,
                    badge: pendingCount,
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
                    0 => _buildPolicyTab(context, bundle),
                    1 => _buildExceptionsTab(context, bundle),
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

  Widget _buildPolicyTab(BuildContext context, _OtManagementBundle bundle) {
    final p = bundle.policy;
    final enabled = p['enabled'] != false;
    final wageBase = (p['wageBase'] ?? 'GROSS').toString();
    final isFixed = wageBase == 'FIXED_HOURLY';
    final fixedRate = (p['fixedRatePerHour'] as num?)?.toDouble() ?? 100;
    final divisor = (p['divisorMode'] ?? 'CALENDAR_DAYS').toString();
    final dailyHrs = (p['defaultDailyPaidHours'] as num?)?.toDouble() ?? 9;
    final rateCalcHrs =
        (p['rateCalculationHoursPerDay'] as num?)?.toDouble() ?? dailyHrs;
    final eligMins = (p['otEligibleAfterMinutes'] as num?)?.toInt() ?? 570;
    final multLabel = (p['defaultMultiplier'] ?? '2x Salary').toString();
    final round30 = p['roundOtToNearest30Mins'] == true;
    final approvalReq = p['approvalRequired'] != false;
    final effectiveFrom = (p['effectiveFrom'] ?? '—').toString();
    final maxDaily = (p['maximumDailyOtHours'] as num?)?.toDouble() ?? 4;
    final maxMonthly = (p['maximumMonthlyOtHours'] as num?)?.toDouble() ?? 60;

    final enabledDepts = bundle.departmentPolicies
        .where((d) => d['otAllowed'] == true)
        .map((d) => (d['department'] ?? '').toString())
        .where((s) => s.isNotEmpty)
        .toList();

    final eligH = eligMins ~/ 60;
    final eligM = eligMins % 60;

    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 6, 16, 40),
      children: [
        CeoGlassPanel(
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
                          (p['policyName'] ?? 'Company Overtime (OT) Policy')
                              .toString(),
                          style: Theme.of(context)
                              .textTheme
                              .titleMedium
                              ?.copyWith(fontWeight: FontWeight.w800),
                        ),
                        const SizedBox(height: 4),
                        Row(
                          children: [
                            CeoStatusChip(
                              label: enabled ? 'Active' : 'Paused',
                              tone: enabled ? 'success' : 'muted',
                            ),
                            const SizedBox(width: 8),
                            Text(
                              'Effective $effectiveFrom',
                              style: Theme.of(context).textTheme.bodySmall,
                            ),
                          ],
                        ),
                      ],
                    ),
                  ),
                  Switch.adaptive(
                    value: enabled,
                    onChanged: _saving
                        ? null
                        : (v) => _toggleMasterPolicy(bundle, v),
                  ),
                ],
              ),
              const SizedBox(height: 14),
              Row(
                children: [
                  Expanded(
                    child: CeoMetricTile(
                      label: 'Rate Mode',
                      value: isFixed ? '₹${fixedRate.toStringAsFixed(0)}/hr' : multLabel,
                    ),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: CeoMetricTile(
                      label: 'Divisor',
                      value: _shortDivisor(divisor),
                    ),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: CeoMetricTile(
                      label: 'OT After',
                      value: '${eligH}h ${eligM}m',
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 10),
              DetailKeyValueRow(label: 'Wage Base', value: wageBase),
              DetailKeyValueRow(
                label: 'Standard Working Hours / Day',
                value: '${dailyHrs.toStringAsFixed(1)} hrs',
              ),
              DetailKeyValueRow(
                label: 'Rate Calculation Hours / Day',
                value: '${rateCalcHrs.toStringAsFixed(1)} hrs',
              ),
              DetailKeyValueRow(
                label: 'Caps (Daily / Monthly)',
                value:
                    '${maxDaily.toStringAsFixed(0)}h / ${maxMonthly.toStringAsFixed(0)}h',
              ),
              DetailKeyValueRow(
                label: 'Nearest 30-Min Rounding',
                value: round30 ? 'Enabled' : 'Exact Minutes',
              ),
              DetailKeyValueRow(
                label: 'Approval Workflow',
                value: approvalReq ? 'Required' : 'Auto-Approved',
              ),
              const SizedBox(height: 12),
              Row(
                children: [
                  Expanded(
                    child: FilledButton.icon(
                      onPressed: _saving ? null : () => _openPolicyEditor(bundle),
                      icon: const Icon(Icons.edit_rounded, size: 18),
                      label: const Text('Edit OT Policy'),
                    ),
                  ),
                  const SizedBox(width: 10),
                  OutlinedButton.icon(
                    onPressed: () =>
                        GoRouter.maybeOf(context)?.push('/module/overtime'),
                    icon: const Icon(Icons.list_alt_rounded, size: 18),
                    label: const Text('OT Log'),
                  ),
                ],
              ),
            ],
          ),
        ),
        const SizedBox(height: 14),
        CeoGlassPanel(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Expanded(
                    child: Text(
                      'OT-Eligible Departments (${enabledDepts.length})',
                      style: Theme.of(context)
                          .textTheme
                          .titleSmall
                          ?.copyWith(fontWeight: FontWeight.w800),
                    ),
                  ),
                  TextButton(
                    onPressed: _saving ? null : () => _openPolicyEditor(bundle),
                    child: const Text('Configure'),
                  ),
                ],
              ),
              const SizedBox(height: 6),
              if (enabledDepts.isEmpty)
                Text(
                  'No departments enabled yet. Tap Configure to choose eligible departments.',
                  style: Theme.of(context).textTheme.bodySmall,
                )
              else
                Wrap(
                  spacing: 8,
                  runSpacing: 8,
                  children: enabledDepts
                      .map((dept) => CeoStatusChip(label: dept, tone: 'primary'))
                      .toList(),
                ),
            ],
          ),
        ),
      ],
    );
  }

  Widget _buildExceptionsTab(BuildContext context, _OtManagementBundle bundle) {
    final exceptions = bundle.employeePolicies;
    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 6, 16, 40),
      children: [
        Row(
          children: [
            Expanded(
              child: Text(
                'Individual Staff Overrides',
                style: Theme.of(context)
                    .textTheme
                    .titleSmall
                    ?.copyWith(fontWeight: FontWeight.w800),
              ),
            ),
            FilledButton.icon(
              onPressed: _saving ? null : () => _openAddExceptionSheet(bundle),
              icon: const Icon(Icons.add_rounded, size: 18),
              label: const Text('Add Override'),
            ),
          ],
        ),
        const SizedBox(height: 12),
        if (exceptions.isEmpty)
          const CeoGlassPanel(
            child: EmptyState(
              icon: Icons.person_search_rounded,
              title: 'No Employee Overrides',
              message:
                  'All staff currently inherit their department OT policy. Add an override to explicitly allow or block OT for a specific employee.',
            ),
          )
        else
          for (final ex in exceptions)
            CeoGlassPanel(
              margin: const EdgeInsets.only(bottom: 10),
              padding: const EdgeInsets.all(14),
              child: Row(
                children: [
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          (ex['employeeName'] ?? ex['employeeId'] ?? 'Staff')
                              .toString(),
                          style: const TextStyle(
                            fontWeight: FontWeight.w700,
                            fontSize: 14.5,
                          ),
                        ),
                        const SizedBox(height: 2),
                        Text(
                          '${ex['employeeId'] ?? ''} · ${ex['department'] ?? 'General'}'
                          '${ex['customHourlyRate'] != null ? ' · ₹${ex['customHourlyRate']}/hr' : ''}',
                          style: Theme.of(context).textTheme.bodySmall,
                        ),
                      ],
                    ),
                  ),
                  CeoStatusChip(
                    label: ex['otAllowed'] == true ? 'Allow OT' : 'Block OT',
                    tone: ex['otAllowed'] == true ? 'success' : 'danger',
                  ),
                  IconButton(
                    onPressed:
                        _saving ? null : () => _removeException(bundle, ex),
                    icon: const Icon(
                      Icons.delete_outline_rounded,
                      size: 20,
                      color: AppTokens.danger,
                    ),
                  ),
                ],
              ),
            ),
      ],
    );
  }

  static bool _isPendingStatus(String status) {
    final low = status.trim().toLowerCase();
    return low == 'pending' || low == 'pending approval';
  }

  static bool _isApprovedStatus(String status) {
    final low = status.trim().toLowerCase();
    return low == 'approved' || low == 'partially approved' || low == 'paid';
  }

  static double _requestHours(Map<String, dynamic> rec) {
    final status = (rec['status'] ?? '').toString();
    final isApproved = _isApprovedStatus(status);
    final candidates = isApproved
        ? [
            rec['approvedOtHours'],
            rec['approved_ot_hours'],
            rec['approvedHours'],
            rec['otHours'],
            rec['ot_hours'],
            rec['hours'],
            rec['requestedOtHours'],
          ]
        : [
            rec['requestedOtHours'],
            rec['requestedHours'],
            rec['otHours'],
            rec['ot_hours'],
            rec['hours'],
            rec['approvedOtHours'],
          ];
    for (final c in candidates) {
      final v = double.tryParse('${c ?? ''}');
      if (v != null && v > 0) return v;
    }
    return 0;
  }

  static double _requestAmount(
    Map<String, dynamic> rec,
    _OtManagementBundle bundle,
    double hrs,
  ) {
    for (final key in const [
      'calculatedAmount',
      'otAmount',
      'ot_amount',
      'amount',
      'total_amount',
    ]) {
      final v = double.tryParse('${rec[key] ?? ''}');
      if (v != null && v > 0) return v;
    }
    if (hrs <= 0) return 0;
    final rawEmpId =
        (rec['employeeId'] ?? rec['employee_id'] ?? '').toString().trim().toLowerCase();
    Map<String, dynamic> empObj = {
      'employeeId': rec['employeeId'] ?? rec['employee_id'] ?? '',
      'department': rec['department'] ?? '',
    };
    for (final e in bundle.employees) {
      final ec = (e['employeeId'] ?? e['employee_id'] ?? '').toString().trim().toLowerCase();
      final eu = (e['id'] ?? '').toString().trim().toLowerCase();
      if (rawEmpId.isNotEmpty && (ec == rawEmpId || eu == rawEmpId)) {
        empObj = e;
        break;
      }
    }
    final dateStr = (rec['date'] ?? '').toString().trim();
    final now = OvertimeCalculator.istNow();
    final m = dateStr.length >= 7 ? (int.tryParse(dateStr.substring(5, 7)) ?? now.month) : now.month;
    final y = dateStr.length >= 4 ? (int.tryParse(dateStr.substring(0, 4)) ?? now.year) : now.year;
    final elig = OvertimeCalculator.resolveEligibility(
      employee: empObj,
      departmentOtPolicies: bundle.departmentPolicies,
      employeeOtPolicies: bundle.employeePolicies,
      overtimePolicy: bundle.policy,
      dateIso: dateStr.length >= 10 ? dateStr.substring(0, 10) : null,
    );
    final calc = OvertimeCalculator.calculateAmount(
      employee: empObj,
      eligibility: elig,
      otHours: hrs,
      month: m,
      year: y,
      payrollConfig: bundle.payrollConfig,
      overtimePolicy: bundle.policy,
      rateTypeOverride: (rec['multiplier'] ?? rec['rateType'])?.toString(),
    );
    return calc.overtimeAmount;
  }

  Widget _buildRequestsTab(BuildContext context, _OtManagementBundle bundle) {
    final filtered = bundle.requests.where((r) {
      if (_requestFilter == 'All') return true;
      final st = (r['status'] ?? 'Pending').toString();
      if (_requestFilter == 'Pending') return _isPendingStatus(st);
      if (_requestFilter == 'Approved') return _isApprovedStatus(st);
      return st.trim().toLowerCase() == _requestFilter.toLowerCase();
    }).toList();

    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 6, 16, 40),
      children: [
        Row(
          children: [
            Expanded(
              child: Wrap(
                spacing: 6,
                children: ['All', 'Pending', 'Approved', 'Rejected'].map((f) {
                  final active = _requestFilter == f;
                  return ChoiceChip(
                    label: Text(f),
                    selected: active,
                    onSelected: (_) => setState(() => _requestFilter = f),
                  );
                }).toList(),
              ),
            ),
            FilledButton.tonalIcon(
              onPressed: _saving ? null : () => _openLogOtSheet(bundle),
              icon: const Icon(Icons.add_rounded, size: 18),
              label: const Text('Log OT'),
            ),
          ],
        ),
        const SizedBox(height: 12),
        if (filtered.isEmpty)
          const CeoGlassPanel(
            child: EmptyState(
              icon: Icons.more_time_rounded,
              title: 'No OT Requests',
              message: 'No overtime entries match this filter.',
            ),
          )
        else
          for (final rec in filtered) ...[
            Builder(builder: (context) {
              final id = (rec['id'] ?? '').toString();
              final status = (rec['status'] ?? 'Pending').toString();
              final isPending = _isPendingStatus(status);
              final isApproved = _isApprovedStatus(status);
              final isRejected = status.trim().toLowerCase() == 'rejected';
              final hrs = _requestHours(rec);
              final amount = _requestAmount(rec, bundle, hrs);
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
                            (rec['employee_name'] ??
                                    rec['employeeName'] ??
                                    rec['employee_id'] ??
                                    rec['employeeId'] ??
                                    'Employee')
                                .toString(),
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
                              : isApproved
                                  ? 'success'
                                  : isRejected
                                      ? 'danger'
                                      : 'muted',
                        ),
                      ],
                    ),
                    const SizedBox(height: 4),
                    Text(
                      '${rec['date'] ?? '—'} · ${OvertimeCalculator.formatHoursAndMinutes(hrs)} (${OvertimeCalculator.formatKpiHours(hrs)}h)'
                      '${amount > 0 ? ' · ${formatInr(amount)}' : ''}',
                      style: Theme.of(context).textTheme.bodySmall,
                    ),
                    if ((rec['reason'] ?? '').toString().trim().isNotEmpty) ...[
                      const SizedBox(height: 4),
                      Text(
                        rec['reason'].toString(),
                        style: Theme.of(context).textTheme.bodySmall,
                      ),
                    ],
                    if (isPending && id.isNotEmpty) ...[
                      const SizedBox(height: 10),
                      SizedBox(
                        width: double.infinity,
                        child: FilledButton.icon(
                          onPressed: _saving ? null : () => _approveRequest(id),
                          icon: const Icon(Icons.check_rounded, size: 18),
                          label: const Text('Approve Overtime'),
                        ),
                      ),
                    ],
                  ],
                ),
              );
            }),
          ],
      ],
    );
  }

  static String _shortDivisor(String mode) => switch (mode) {
        'CALENDAR_DAYS' => 'Calendar',
        'WORKING_DAYS' => 'Work Days',
        'FIXED_26' => 'Fixed 26',
        'FIXED_30' => 'Fixed 30',
        _ => mode,
      };
}

class _OtManagementBundle {
  const _OtManagementBundle({
    required this.policy,
    required this.departmentPolicies,
    required this.employeePolicies,
    required this.departments,
    required this.employees,
    required this.requests,
    this.payrollConfig,
  });

  final Map<String, dynamic> policy;
  final List<Map<String, dynamic>> departmentPolicies;
  final List<Map<String, dynamic>> employeePolicies;
  final List<String> departments;
  final List<Map<String, dynamic>> employees;
  final List<Map<String, dynamic>> requests;
  final Map<String, dynamic>? payrollConfig;
}

class _OtPolicyEditorSheet extends StatefulWidget {
  const _OtPolicyEditorSheet({
    required this.bundle,
    required this.onSave,
  });

  final _OtManagementBundle bundle;
  final Future<void> Function(
    Map<String, dynamic> policy,
    List<Map<String, dynamic>> deptPolicies,
  ) onSave;

  @override
  State<_OtPolicyEditorSheet> createState() => _OtPolicyEditorSheetState();
}

class _OtPolicyEditorSheetState extends State<_OtPolicyEditorSheet> {
  late final TextEditingController _nameCtrl;
  late final TextEditingController _fixedRateCtrl;
  late final TextEditingController _paidHrsCtrl;
  late final TextEditingController _rateCalcHrsCtrl;
  late final TextEditingController _eligHrsCtrl;
  late final TextEditingController _eligMinsCtrl;
  late final TextEditingController _minOtCtrl;
  late final TextEditingController _maxDailyCtrl;
  late final TextEditingController _maxMonthlyCtrl;
  late final TextEditingController _previewSalaryCtrl;
  late final TextEditingController _previewOtHrsCtrl;

  late bool _enabled;
  late bool _isFixedHourly;
  late String _wageBase;
  late String _divisorMode;
  late String _multiplier;
  late bool _round30;
  late bool _approvalReq;
  late bool _showHours;
  late bool _showAmount;
  late bool _showRate;
  late String _effectiveFrom;
  late Set<String> _selectedDepts;
  bool _saving = false;

  @override
  void initState() {
    super.initState();
    final p = widget.bundle.policy;
    _nameCtrl = TextEditingController(
      text: (p['policyName'] ?? 'Company Overtime (OT) Policy').toString(),
    );
    _fixedRateCtrl = TextEditingController(
      text: ((p['fixedRatePerHour'] as num?)?.toDouble() ?? 100)
          .toStringAsFixed(0),
    );
    final dailyHrs = (p['defaultDailyPaidHours'] as num?)?.toDouble() ?? 9;
    _paidHrsCtrl = TextEditingController(
      text: dailyHrs == dailyHrs.roundToDouble()
          ? dailyHrs.toStringAsFixed(0)
          : dailyHrs.toStringAsFixed(1),
    );
    final rateCalcHrs =
        (p['rateCalculationHoursPerDay'] as num?)?.toDouble() ?? dailyHrs;
    _rateCalcHrsCtrl = TextEditingController(
      text: rateCalcHrs == rateCalcHrs.roundToDouble()
          ? rateCalcHrs.toStringAsFixed(0)
          : rateCalcHrs.toStringAsFixed(1),
    );
    final eligMins = (p['otEligibleAfterMinutes'] as num?)?.toInt() ?? 570;
    _eligHrsCtrl = TextEditingController(text: '${eligMins ~/ 60}');
    _eligMinsCtrl = TextEditingController(text: '${eligMins % 60}');
    _minOtCtrl = TextEditingController(
      text: '${(p['minimumOtDurationMinutes'] as num?)?.toInt() ?? 30}',
    );
    _maxDailyCtrl = TextEditingController(
      text: ((p['maximumDailyOtHours'] as num?)?.toDouble() ?? 4)
          .toStringAsFixed(0),
    );
    _maxMonthlyCtrl = TextEditingController(
      text: ((p['maximumMonthlyOtHours'] as num?)?.toDouble() ?? 60)
          .toStringAsFixed(0),
    );
    _previewSalaryCtrl = TextEditingController(text: '30000');
    _previewOtHrsCtrl = TextEditingController(text: '2');

    _enabled = p['enabled'] != false;
    final rawBase = (p['wageBase'] ?? 'GROSS').toString();
    _isFixedHourly = rawBase == 'FIXED_HOURLY';
    _wageBase = _isFixedHourly ? 'GROSS' : rawBase;
    _divisorMode = (p['divisorMode'] ?? 'CALENDAR_DAYS').toString();
    if (!const ['CALENDAR_DAYS', 'FIXED_26', 'FIXED_30', 'WORKING_DAYS']
        .contains(_divisorMode)) {
      _divisorMode = 'CALENDAR_DAYS';
    }
    _multiplier = (p['defaultMultiplier'] ?? '2x Salary').toString();
    if (!const ['1x Salary', '1.5x Salary', '2x Salary'].contains(_multiplier)) {
      _multiplier = '2x Salary';
    }
    _round30 = p['roundOtToNearest30Mins'] == true;
    _approvalReq = p['approvalRequired'] != false;
    final vis = p['payslipVisibility'] is Map
        ? Map<String, dynamic>.from(p['payslipVisibility'] as Map)
        : <String, dynamic>{};
    _showHours = vis['showOtHoursOnPayslip'] != false;
    _showAmount = vis['showOtAmountOnPayslip'] != false;
    _showRate = vis['showOtRateOnPayslip'] != false;
    _effectiveFrom = (p['effectiveFrom'] ??
            DateFormat('yyyy-MM-dd').format(DateTime.now()))
        .toString();

    _selectedDepts = widget.bundle.departmentPolicies
        .where((d) => d['otAllowed'] == true)
        .map((d) => (d['department'] ?? '').toString())
        .where((s) => s.isNotEmpty)
        .toSet();
  }

  @override
  void dispose() {
    _nameCtrl.dispose();
    _fixedRateCtrl.dispose();
    _paidHrsCtrl.dispose();
    _rateCalcHrsCtrl.dispose();
    _eligHrsCtrl.dispose();
    _eligMinsCtrl.dispose();
    _minOtCtrl.dispose();
    _maxDailyCtrl.dispose();
    _maxMonthlyCtrl.dispose();
    _previewSalaryCtrl.dispose();
    _previewOtHrsCtrl.dispose();
    super.dispose();
  }

  double get _numericMultiplier => switch (_multiplier) {
        '1x Salary' => 1.0,
        '1.5x Salary' => 1.5,
        _ => 2.0,
      };

  double _computePreviewAmount() {
    final otHrs = double.tryParse(_previewOtHrsCtrl.text) ?? 0;
    if (_isFixedHourly) {
      final rate = double.tryParse(_fixedRateCtrl.text) ?? 0;
      return rate * otHrs;
    }
    final sal = double.tryParse(_previewSalaryCtrl.text) ?? 0;
    final rateCalcHrs = (double.tryParse(_rateCalcHrsCtrl.text) ??
            double.tryParse(_paidHrsCtrl.text) ??
            9)
        .clamp(1.0, 24.0);
    final nowIst = OvertimeCalculator.istNow();
    final calDays = DateTime(nowIst.year, nowIst.month + 1, 0).day.toDouble();
    final divisor = switch (_divisorMode) {
      'FIXED_26' || 'WORKING_DAYS' => 26.0,
      'FIXED_30' => 30.0,
      _ => calDays,
    };
    final hourlyRate = (sal / divisor) / rateCalcHrs;
    return hourlyRate * _numericMultiplier * otHrs;
  }

  Future<void> _submit() async {
    final dailyHrs =
        (double.tryParse(_paidHrsCtrl.text) ?? 9).clamp(1.0, 24.0);
    final rateCalcHrs =
        (double.tryParse(_rateCalcHrsCtrl.text) ?? dailyHrs).clamp(1.0, 24.0);
    final eligMins = ((int.tryParse(_eligHrsCtrl.text) ?? 9) * 60 +
            (int.tryParse(_eligMinsCtrl.text) ?? 30))
        .clamp((dailyHrs * 60).round(), 1440);
    final fixedRate = double.tryParse(_fixedRateCtrl.text) ?? 0;
    final minOt = int.tryParse(_minOtCtrl.text) ?? 30;
    final maxDaily = double.tryParse(_maxDailyCtrl.text) ?? 4.0;
    final maxMonthly = double.tryParse(_maxMonthlyCtrl.text) ?? 60.0;
    final multNum = _numericMultiplier;
    final multLabel =
        _isFixedHourly ? 'Fixed Amount Per Hour' : _multiplier;

    final updatedPolicy = Map<String, dynamic>.from(widget.bundle.policy)
      ..['id'] = (widget.bundle.policy['id'] ?? 'OTP-001').toString()
      ..['policyName'] = _nameCtrl.text.trim().isEmpty
          ? 'Company Overtime (OT) Policy'
          : _nameCtrl.text.trim()
      ..['enabled'] = _enabled
      ..['calculationMethod'] = 'Shift Based'
      ..['wageBase'] = _isFixedHourly ? 'FIXED_HOURLY' : _wageBase
      ..['rateMethod'] =
          _isFixedHourly ? 'Fixed Amount Per Hour' : 'Daily Salary Based'
      ..['fixedRatePerHour'] = _isFixedHourly ? fixedRate : 0
      ..['divisorMode'] = _divisorMode
      ..['defaultDailyPaidHours'] = dailyHrs
      ..['rateCalculationHoursPerDay'] = rateCalcHrs
      ..['otEligibleAfterMinutes'] = eligMins
      ..['roundOtToNearest30Mins'] = _round30
      ..['defaultMultiplier'] = multLabel
      ..['rateType'] = multLabel
      ..['regularMultiplier'] = multNum
      ..['weekendMultiplier'] = math.max(multNum, 2.0)
      ..['holidayMultiplier'] = 2.0
      ..['statutoryMultiplier'] = 2.0
      ..['minimumOtDurationMinutes'] = minOt
      ..['maximumDailyOtHours'] = maxDaily
      ..['maximumMonthlyOtHours'] = maxMonthly
      ..['approvalRequired'] = _approvalReq
      ..['effectiveFrom'] = _effectiveFrom
      ..['version'] =
          math.max(2, ((widget.bundle.policy['version'] as num?)?.toInt() ?? 1) + 1)
      ..['payslipVisibility'] = {
        ...(widget.bundle.policy['payslipVisibility'] is Map
            ? Map<String, dynamic>.from(
                widget.bundle.policy['payslipVisibility'] as Map)
            : const <String, dynamic>{}),
        'showOtHoursOnPayslip': _showHours,
        'showOtAmountOnPayslip': _showAmount,
        'showOtRateOnPayslip': _showRate,
      };

    final allDepts = <String>{
      ...widget.bundle.departments,
      ..._selectedDepts,
    }.toList()
      ..sort();

    final deptPolicies = allDepts
        .map((dept) => <String, dynamic>{
              'id': 'DOT-${dept.toUpperCase().replaceAll(RegExp(r'[^A-Z0-9]'), '_')}',
              'department': dept,
              'otAllowed': _selectedDepts.contains(dept),
              'policyId': updatedPolicy['id'],
              'maxOtHoursDaily': maxDaily,
              'maxOtHoursMonthly': maxMonthly,
              'minOtDurationMinutes': minOt,
              'approvalRequired': _approvalReq,
              'calculationMethod': 'Shift End Based',
              'standardShiftHours': dailyHrs,
              'rateCalculationHoursPerDay': rateCalcHrs,
              'otEligibleAfterMinutes': eligMins,
              'roundOtToNearest30Mins': _round30,
              'defaultMultiplier': multLabel,
              'effectiveFrom': _effectiveFrom,
            })
        .toList();

    setState(() => _saving = true);
    try {
      await widget.onSave(updatedPolicy, deptPolicies);
      if (mounted) Navigator.pop(context, true);
    } catch (e) {
      if (mounted) showCeoToast(context, e.toString(), isError: true);
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final previewAmount = _computePreviewAmount();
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
              'Configure Overtime Policy',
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
            const SizedBox(height: 12),
            SwitchListTile.adaptive(
              contentPadding: EdgeInsets.zero,
              title: const Text('Policy Active'),
              value: _enabled,
              onChanged: (v) => setState(() => _enabled = v),
            ),
            const SizedBox(height: 6),
            Text(
              'Applicable Departments',
              style: Theme.of(context).textTheme.labelLarge,
            ),
            const SizedBox(height: 6),
            Row(
              children: [
                TextButton(
                  onPressed: () => setState(
                    () => _selectedDepts = widget.bundle.departments.toSet(),
                  ),
                  child: const Text('Select All'),
                ),
                TextButton(
                  onPressed: () => setState(() => _selectedDepts.clear()),
                  child: const Text('Clear'),
                ),
              ],
            ),
            Wrap(
              spacing: 8,
              runSpacing: 6,
              children: widget.bundle.departments.map((dept) {
                final selected = _selectedDepts.contains(dept);
                return FilterChip(
                  label: Text(dept),
                  selected: selected,
                  onSelected: (v) => setState(() {
                    if (v) {
                      _selectedDepts.add(dept);
                    } else {
                      _selectedDepts.remove(dept);
                    }
                  }),
                );
              }).toList(),
            ),
            const SizedBox(height: 14),
            AdaptiveSegmentedControl<bool>(
              values: const [false, true],
              selected: _isFixedHourly,
              labelBuilder: (fixed) =>
                  fixed ? 'Fixed ₹/Hr' : 'Salary Based',
              onChanged: (v) => setState(() => _isFixedHourly = v),
            ),
            const SizedBox(height: 12),
            if (_isFixedHourly)
              TextField(
                controller: _fixedRateCtrl,
                keyboardType: TextInputType.number,
                onChanged: (_) => setState(() {}),
                decoration: ceoFieldDecoration(
                  context,
                  label: 'Fixed Hourly OT Rate (₹)',
                ),
              )
            else ...[
              Row(
                children: [
                  Expanded(
                    child: DropdownButtonFormField<String>(
                      initialValue: _wageBase,
                      decoration:
                          ceoFieldDecoration(context, label: 'Wage Base'),
                      items: const ['GROSS', 'BASIC', 'CTC']
                          .map((b) => DropdownMenuItem(value: b, child: Text(b)))
                          .toList(),
                      onChanged: (v) {
                        if (v != null) setState(() => _wageBase = v);
                      },
                    ),
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: DropdownButtonFormField<String>(
                      initialValue: _multiplier,
                      decoration:
                          ceoFieldDecoration(context, label: 'Multiplier'),
                      items: const ['1x Salary', '1.5x Salary', '2x Salary']
                          .map((m) => DropdownMenuItem(value: m, child: Text(m)))
                          .toList(),
                      onChanged: (v) {
                        if (v != null) setState(() => _multiplier = v);
                      },
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 10),
              DropdownButtonFormField<String>(
                initialValue: _divisorMode,
                decoration:
                    ceoFieldDecoration(context, label: 'Monthly Divisor'),
                items: const [
                  DropdownMenuItem(
                    value: 'CALENDAR_DAYS',
                    child: Text('Calendar Days (28–31)'),
                  ),
                  DropdownMenuItem(
                    value: 'FIXED_26',
                    child: Text('Fixed 26 Days'),
                  ),
                  DropdownMenuItem(
                    value: 'FIXED_30',
                    child: Text('Fixed 30 Days'),
                  ),
                  DropdownMenuItem(
                    value: 'WORKING_DAYS',
                    child: Text('Working Days'),
                  ),
                ],
                onChanged: (v) {
                  if (v != null) setState(() => _divisorMode = v);
                },
              ),
            ],
            const SizedBox(height: 12),
            Row(
              children: [
                Expanded(
                  child: TextField(
                    controller: _paidHrsCtrl,
                    keyboardType:
                        const TextInputType.numberWithOptions(decimal: true),
                    onChanged: (_) => setState(() {}),
                    decoration:
                        ceoFieldDecoration(context, label: 'Std Working Hrs/Day'),
                  ),
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: TextField(
                    controller: _rateCalcHrsCtrl,
                    keyboardType:
                        const TextInputType.numberWithOptions(decimal: true),
                    onChanged: (_) => setState(() {}),
                    decoration:
                        ceoFieldDecoration(context, label: 'Rate Calc Hrs/Day'),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 10),
            Row(
              children: [
                Expanded(
                  child: TextField(
                    controller: _eligHrsCtrl,
                    keyboardType: TextInputType.number,
                    decoration:
                        ceoFieldDecoration(context, label: 'OT After (Hr)'),
                  ),
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: TextField(
                    controller: _eligMinsCtrl,
                    keyboardType: TextInputType.number,
                    decoration:
                        ceoFieldDecoration(context, label: 'OT After (Min)'),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 10),
            Row(
              children: [
                Expanded(
                  child: TextField(
                    controller: _minOtCtrl,
                    keyboardType: TextInputType.number,
                    decoration:
                        ceoFieldDecoration(context, label: 'Min OT (Min)'),
                  ),
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: TextField(
                    controller: _maxDailyCtrl,
                    keyboardType: TextInputType.number,
                    decoration:
                        ceoFieldDecoration(context, label: 'Max Daily (Hr)'),
                  ),
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: TextField(
                    controller: _maxMonthlyCtrl,
                    keyboardType: TextInputType.number,
                    decoration:
                        ceoFieldDecoration(context, label: 'Max Month (Hr)'),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 8),
            SwitchListTile.adaptive(
              contentPadding: EdgeInsets.zero,
              title: const Text('Round OT to Nearest 30 Minutes'),
              value: _round30,
              onChanged: (v) => setState(() => _round30 = v),
            ),
            SwitchListTile.adaptive(
              contentPadding: EdgeInsets.zero,
              title: const Text('Require Approval Before Payroll'),
              value: _approvalReq,
              onChanged: (v) => setState(() => _approvalReq = v),
            ),
            SwitchListTile.adaptive(
              contentPadding: EdgeInsets.zero,
              title: const Text('Show OT Amount & Hours on Payslip'),
              value: _showAmount && _showHours,
              onChanged: (v) => setState(() {
                _showAmount = v;
                _showHours = v;
                _showRate = v;
              }),
            ),
            const SizedBox(height: 10),
            // Live Calculation Preview
            CeoGlassPanel(
              padding: const EdgeInsets.all(12),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    'Live OT Payout Preview',
                    style: Theme.of(context)
                        .textTheme
                        .labelLarge
                        ?.copyWith(fontWeight: FontWeight.w800),
                  ),
                  const SizedBox(height: 8),
                  Row(
                    children: [
                      if (!_isFixedHourly) ...[
                        Expanded(
                          child: TextField(
                            controller: _previewSalaryCtrl,
                            keyboardType: TextInputType.number,
                            onChanged: (_) => setState(() {}),
                            decoration: ceoFieldDecoration(
                              context,
                              label: 'Sample Salary ₹',
                            ),
                          ),
                        ),
                        const SizedBox(width: 8),
                      ],
                      Expanded(
                        child: TextField(
                          controller: _previewOtHrsCtrl,
                          keyboardType: TextInputType.number,
                          onChanged: (_) => setState(() {}),
                          decoration:
                              ceoFieldDecoration(context, label: 'OT Hours'),
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 8),
                  Text(
                    'Estimated OT Payout: ₹${previewAmount.toStringAsFixed(2)}',
                    style: TextStyle(
                      fontWeight: FontWeight.w800,
                      color: Theme.of(context).colorScheme.primary,
                    ),
                  ),
                ],
              ),
            ),
            const SizedBox(height: 16),
            FilledButton.icon(
              onPressed: _saving ? null : _submit,
              icon: const Icon(Icons.save_rounded),
              label: Text(_saving ? 'Saving Policy…' : 'Save OT Policy'),
            ),
          ],
        ),
      ),
    );
  }
}

class _EmployeeExceptionSheet extends StatefulWidget {
  const _EmployeeExceptionSheet({
    required this.employees,
    required this.existing,
    required this.onSave,
  });

  final List<Map<String, dynamic>> employees;
  final List<Map<String, dynamic>> existing;
  final Future<void> Function(List<Map<String, dynamic>> updated) onSave;

  @override
  State<_EmployeeExceptionSheet> createState() =>
      _EmployeeExceptionSheetState();
}

class _EmployeeExceptionSheetState extends State<_EmployeeExceptionSheet> {
  String? _selectedEmpId;
  bool _allowOt = true;
  final _customRateCtrl = TextEditingController();
  final _notesCtrl = TextEditingController();
  bool _saving = false;

  @override
  void dispose() {
    _customRateCtrl.dispose();
    _notesCtrl.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (_selectedEmpId == null) return;
    final emp = widget.employees.firstWhere(
      (e) => (e['employeeId'] ?? e['employee_id'] ?? e['id']).toString() ==
          _selectedEmpId,
    );
    final code =
        (emp['employeeId'] ?? emp['employee_id'] ?? emp['id']).toString();
    final name = (emp['name'] ?? code).toString();
    final dept = (emp['department'] ?? 'General').toString();
    final customRate = double.tryParse(_customRateCtrl.text.trim());

    final newEntry = <String, dynamic>{
      'id': 'EOP-$code',
      'employeeId': code,
      'employeeName': name,
      'department': dept,
      'otAllowed': _allowOt,
      'individualException': _allowOt ? 'Allow OT' : 'Block OT',
      'individualOtException': _allowOt ? 'Allow OT' : 'Block OT',
      'departmentDefaultOt': false,
      'statutoryEntitlement': false,
      if (customRate != null && customRate > 0) 'customHourlyRate': customRate,
      'maxOtDaily': 4,
      'maxOtMonthly': 60,
      'approvalRequired': true,
      if (_notesCtrl.text.trim().isNotEmpty) 'notes': _notesCtrl.text.trim(),
    };

    final updated = <Map<String, dynamic>>[
      ...widget.existing.where((e) => (e['employeeId'] ?? '').toString() != code),
      newEntry,
    ];

    setState(() => _saving = true);
    try {
      await widget.onSave(updated);
      if (mounted) Navigator.pop(context, true);
    } catch (e) {
      if (mounted) showCeoToast(context, e.toString(), isError: true);
    } finally {
      if (mounted) setState(() => _saving = false);
    }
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
              'Add Employee OT Override',
              style: Theme.of(context)
                  .textTheme
                  .titleLarge
                  ?.copyWith(fontWeight: FontWeight.w800),
            ),
            const SizedBox(height: 14),
            DropdownButtonFormField<String>(
              initialValue: _selectedEmpId,
              decoration: ceoFieldDecoration(context, label: 'Select Employee'),
              items: widget.employees.map((e) {
                final code =
                    (e['employeeId'] ?? e['employee_id'] ?? e['id']).toString();
                final name = (e['name'] ?? code).toString();
                return DropdownMenuItem(
                  value: code,
                  child: Text('$name ($code)', overflow: TextOverflow.ellipsis),
                );
              }).toList(),
              onChanged: (v) => setState(() => _selectedEmpId = v),
            ),
            const SizedBox(height: 12),
            AdaptiveSegmentedControl<bool>(
              values: const [true, false],
              selected: _allowOt,
              labelBuilder: (allow) => allow ? 'Allow OT' : 'Block OT',
              onChanged: (v) => setState(() => _allowOt = v),
            ),
            const SizedBox(height: 12),
            if (_allowOt)
              TextField(
                controller: _customRateCtrl,
                keyboardType: TextInputType.number,
                decoration: ceoFieldDecoration(
                  context,
                  label: 'Custom Hourly Rate ₹ (Optional)',
                  hint: 'Leave blank to use policy rate',
                ),
              ),
            const SizedBox(height: 10),
            TextField(
              controller: _notesCtrl,
              decoration:
                  ceoFieldDecoration(context, label: 'Notes (Optional)'),
            ),
            const SizedBox(height: 16),
            FilledButton.icon(
              onPressed: _saving || _selectedEmpId == null ? null : _submit,
              icon: const Icon(Icons.save_rounded),
              label: Text(_saving ? 'Saving…' : 'Save Override'),
            ),
          ],
        ),
      ),
    );
  }
}

class _LogManualOtSheet extends StatefulWidget {
  const _LogManualOtSheet({
    required this.employees,
    required this.onSubmit,
  });

  final List<Map<String, dynamic>> employees;
  final Future<void> Function(Map<String, dynamic> payload) onSubmit;

  @override
  State<_LogManualOtSheet> createState() => _LogManualOtSheetState();
}

class _LogManualOtSheetState extends State<_LogManualOtSheet> {
  String? _selectedEmpId;
  DateTime _date = DateTime.now();
  final _hoursCtrl = TextEditingController(text: '2');
  final _rateCtrl = TextEditingController(text: '100');
  final _reasonCtrl = TextEditingController();
  bool _saving = false;

  @override
  void dispose() {
    _hoursCtrl.dispose();
    _rateCtrl.dispose();
    _reasonCtrl.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    final hrs = double.tryParse(_hoursCtrl.text.trim()) ?? 0;
    if (_selectedEmpId == null || hrs <= 0 || hrs > 24) {
      showCeoToast(context, 'Select an employee and valid hours (0–24).',
          isError: true);
      return;
    }
    setState(() => _saving = true);
    try {
      await widget.onSubmit({
        'employee_id': _selectedEmpId,
        'date': DateFormat('yyyy-MM-dd').format(_date),
        'hours': hrs,
        'hourly_rate': double.tryParse(_rateCtrl.text.trim()) ?? 0,
        'reason': _reasonCtrl.text.trim(),
      });
      if (mounted) Navigator.pop(context, true);
    } catch (e) {
      if (mounted) showCeoToast(context, e.toString(), isError: true);
    } finally {
      if (mounted) setState(() => _saving = false);
    }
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
              'Log Manual Overtime',
              style: Theme.of(context)
                  .textTheme
                  .titleLarge
                  ?.copyWith(fontWeight: FontWeight.w800),
            ),
            const SizedBox(height: 14),
            DropdownButtonFormField<String>(
              initialValue: _selectedEmpId,
              decoration: ceoFieldDecoration(context, label: 'Employee'),
              items: widget.employees.map((e) {
                final code =
                    (e['employeeId'] ?? e['employee_id'] ?? e['id']).toString();
                final name = (e['name'] ?? code).toString();
                return DropdownMenuItem(
                  value: code,
                  child: Text('$name ($code)', overflow: TextOverflow.ellipsis),
                );
              }).toList(),
              onChanged: (v) => setState(() => _selectedEmpId = v),
            ),
            const SizedBox(height: 10),
            OutlinedButton.icon(
              onPressed: () async {
                final picked = await showDatePicker(
                  context: context,
                  initialDate: _date,
                  firstDate: DateTime(2024),
                  lastDate: DateTime(2030),
                );
                if (picked != null) setState(() => _date = picked);
              },
              icon: const Icon(Icons.calendar_today_rounded, size: 16),
              label: Text('Date: ${DateFormat('dd MMM yyyy').format(_date)}'),
            ),
            const SizedBox(height: 10),
            Row(
              children: [
                Expanded(
                  child: TextField(
                    controller: _hoursCtrl,
                    keyboardType:
                        const TextInputType.numberWithOptions(decimal: true),
                    decoration: ceoFieldDecoration(context, label: 'OT Hours'),
                  ),
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: TextField(
                    controller: _rateCtrl,
                    keyboardType: TextInputType.number,
                    decoration:
                        ceoFieldDecoration(context, label: 'Hourly Rate ₹'),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 10),
            TextField(
              controller: _reasonCtrl,
              decoration: ceoFieldDecoration(context, label: 'Reason'),
            ),
            const SizedBox(height: 16),
            FilledButton.icon(
              onPressed: _saving ? null : _submit,
              icon: const Icon(Icons.check_rounded),
              label: Text(_saving ? 'Submitting…' : 'Log Overtime'),
            ),
          ],
        ),
      ),
    );
  }
}
