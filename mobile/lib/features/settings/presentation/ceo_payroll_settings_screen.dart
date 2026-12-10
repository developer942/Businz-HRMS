import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../app/providers.dart';
import '../../../core/theme/app_tokens.dart';
import '../../../core/utils/employee_filters.dart';
import '../../../core/widgets/adaptive_components.dart';
import '../../shared/presentation/async_content.dart';
import 'ceo_settings_widgets.dart';

class CeoPayrollSettingsScreen extends ConsumerStatefulWidget {
  const CeoPayrollSettingsScreen({super.key});

  @override
  ConsumerState<CeoPayrollSettingsScreen> createState() =>
      _CeoPayrollSettingsScreenState();
}

class _CeoPayrollSettingsScreenState
    extends ConsumerState<CeoPayrollSettingsScreen> {
  int _tabIndex = 0;
  bool _saving = false;
  late Future<_PayrollSettingsBundle> _future;

  // Statutory & cycle form state
  bool _hydrated = false;
  bool _pfEnabled = false;
  final _pfRateCtrl = TextEditingController(text: '12');
  final _pfCeilingCtrl = TextEditingController(text: '15000');
  bool _esicEnabled = false;
  final _esicRateCtrl = TextEditingController(text: '0.75');
  final _esicThresholdCtrl = TextEditingController(text: '21000');
  bool _ptEnabled = false;
  final _ptAmountCtrl = TextEditingController(text: '200');
  bool _lopEnabled = true;
  bool _bonusEnabled = false;
  bool _overtimeEnabled = true;
  String _divisorMode = 'CALENDAR_DAYS';
  final _workingDaysCtrl = TextEditingController(text: '26');
  final _cycleDayCtrl = TextEditingController(text: '1');
  bool _showOtHours = true;
  bool _showOtAmount = true;
  bool _showOtRate = true;

  @override
  void initState() {
    super.initState();
    _future = _load();
  }

  @override
  void dispose() {
    _pfRateCtrl.dispose();
    _pfCeilingCtrl.dispose();
    _esicRateCtrl.dispose();
    _esicThresholdCtrl.dispose();
    _ptAmountCtrl.dispose();
    _workingDaysCtrl.dispose();
    _cycleDayCtrl.dispose();
    super.dispose();
  }

  Future<_PayrollSettingsBundle> _load({bool forceRefresh = false}) async {
    final repo = ref.read(hrmsRepositoryProvider);
    if (forceRefresh) repo.invalidatePayrollCache();
    final results = await Future.wait<dynamic>([
      repo.payrollComponents().catchError((_) => <Map<String, dynamic>>[]),
      repo.payrollStatutorySettings().catchError((_) => <String, dynamic>{}),
      repo.getCompanySetting('payroll_settings_config').catchError((_) => null),
      repo
          .employees(activeOnly: true, forceRefresh: forceRefresh)
          .catchError((_) => <Map<String, dynamic>>[]),
    ]);

    final components = results[0] as List<Map<String, dynamic>>;
    final statutory = results[1] as Map<String, dynamic>;
    final rawConfig = results[2];
    final config = rawConfig is Map
        ? Map<String, dynamic>.from(rawConfig)
        : <String, dynamic>{};
    final employees =
        excludeCeoEmployees(results[3] as List<Map<String, dynamic>>);

    if (!_hydrated || forceRefresh) {
      _pfEnabled = statutory['pfEnabled'] == true;
      _pfRateCtrl.text =
          ((statutory['pfRate'] as num?)?.toDouble() ?? 12.0).toString();
      _pfCeilingCtrl.text =
          ((statutory['pfWageCeiling'] as num?)?.toDouble() ?? 15000)
              .toStringAsFixed(0);
      _esicEnabled = statutory['esicEnabled'] == true;
      _esicRateCtrl.text =
          ((statutory['esicRate'] as num?)?.toDouble() ?? 0.75).toString();
      _esicThresholdCtrl.text =
          ((statutory['esicSalaryThreshold'] as num?)?.toDouble() ?? 21000)
              .toStringAsFixed(0);
      _ptEnabled = statutory['professionalTaxEnabled'] == true ||
          config['enableProfessionalTax'] == true;
      _ptAmountCtrl.text =
          ((statutory['professionalTaxAmount'] ?? config['standardPtAmount'] ?? 200)
                  as num)
              .toDouble()
              .toStringAsFixed(0);
      _lopEnabled = statutory['lopEnabled'] != false;
      _bonusEnabled = statutory['attendanceBonusEnabled'] == true;
      _overtimeEnabled = statutory['overtimeEnabled'] != false;
      final rawDiv =
          (config['salaryDivisorMode'] ?? 'CALENDAR_DAYS').toString();
      _divisorMode = const [
        'CALENDAR_DAYS',
        'FIXED_DAYS',
        'WORKING_DAYS',
        'STATUTORY_DIVISOR',
      ].contains(rawDiv)
          ? rawDiv
          : 'CALENDAR_DAYS';
      _workingDaysCtrl.text =
          '${(statutory['standardWorkingDays'] ?? config['standardWorkingDaysPerMonth'] ?? 26)}';
      _cycleDayCtrl.text =
          '${(statutory['payrollCycleDay'] ?? config['payrollCycleDay'] ?? 1)}';
      final otVis = config['payslipOvertimeVisibility'] is Map
          ? Map<String, dynamic>.from(config['payslipOvertimeVisibility'] as Map)
          : <String, dynamic>{};
      _showOtHours = otVis['showOtHoursOnPayslip'] != false;
      _showOtAmount = otVis['showOtAmountOnPayslip'] != false;
      _showOtRate = otVis['showOtRateOnPayslip'] != false;
      _hydrated = true;
    }

    return _PayrollSettingsBundle(
      components: components,
      statutory: statutory,
      config: config,
      employees: employees,
    );
  }

  void _reload() => setState(() => _future = _load(forceRefresh: true));

  Future<void> _persistComponents(
    _PayrollSettingsBundle bundle,
    List<Map<String, dynamic>> updated,
  ) async {
    setState(() => _saving = true);
    try {
      final repo = ref.read(hrmsRepositoryProvider);
      await repo.savePayrollComponents(updated);
      // Mirror into company_settings.payroll_settings_config for instant Web sync
      final cfg = Map<String, dynamic>.from(bundle.config)
        ..['components'] = updated
        ..['updatedAt'] = DateTime.now().toUtc().toIso8601String();
      await repo
          .upsertCompanySetting('payroll_settings_config', cfg)
          .catchError((_) {});
      if (mounted) {
        showCeoToast(context, 'Salary components saved & synced.');
        _reload();
      }
    } catch (e) {
      if (mounted) showCeoToast(context, e.toString(), isError: true);
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  Future<void> _openComponentEditor(
    _PayrollSettingsBundle bundle, {
    Map<String, dynamic>? existing,
  }) async {
    final result = await showModalBottomSheet<Map<String, dynamic>>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => _SalaryComponentSheet(
        existing: existing,
        employees: bundle.employees,
        onPreviewFormula: (formula) => ref
            .read(hrmsRepositoryProvider)
            .previewPayrollFormula(
              formula: formula,
              context: const {
                'CTC': 30000,
                'GROSS': 30000,
                'BASIC': 12000,
                'HRA': 10500,
                'DA': 6000,
                'CONV': 1500,
                'OT': 1200,
              },
            ),
      ),
    );
    if (result == null) return;
    final id = result['id'].toString();
    final updated = <Map<String, dynamic>>[
      ...bundle.components.where((c) => c['id'].toString() != id),
      result,
    ];
    await _persistComponents(bundle, updated);
  }

  Future<void> _toggleComponent(
    _PayrollSettingsBundle bundle,
    Map<String, dynamic> comp,
    bool active,
  ) async {
    final id = comp['id'].toString();
    final updated = bundle.components
        .map((c) => c['id'].toString() == id
            ? <String, dynamic>{...c, 'active': active}
            : c)
        .toList();
    await _persistComponents(bundle, updated);
  }

  Future<void> _deleteComponent(
    _PayrollSettingsBundle bundle,
    Map<String, dynamic> comp,
  ) async {
    final ok = await showAdaptiveConfirmDialog(
      context: context,
      title: 'Delete Component?',
      message: 'Remove "${comp['name']}" (${comp['code']}) from salary setup?',
      confirmLabel: 'Delete',
      destructive: true,
    );
    if (!ok) return;
    final id = comp['id'].toString();
    final updated =
        bundle.components.where((c) => c['id'].toString() != id).toList();
    await _persistComponents(bundle, updated);
  }

  Future<void> _saveStatutoryAndCycle(_PayrollSettingsBundle bundle) async {
    final pfRate = double.tryParse(_pfRateCtrl.text.trim()) ?? 12.0;
    final pfCeiling = double.tryParse(_pfCeilingCtrl.text.trim()) ?? 15000.0;
    final esicRate = double.tryParse(_esicRateCtrl.text.trim()) ?? 0.75;
    final esicThreshold =
        double.tryParse(_esicThresholdCtrl.text.trim()) ?? 21000.0;
    final ptAmount = double.tryParse(_ptAmountCtrl.text.trim()) ?? 0.0;
    final workDays =
        (int.tryParse(_workingDaysCtrl.text.trim()) ?? 26).clamp(1, 31);
    final cycleDay =
        (int.tryParse(_cycleDayCtrl.text.trim()) ?? 1).clamp(1, 28);

    setState(() => _saving = true);
    try {
      final repo = ref.read(hrmsRepositoryProvider);
      await repo.savePayrollStatutorySettings({
        'pfEnabled': _pfEnabled,
        'pfRate': pfRate,
        'pfWageCeiling': pfCeiling,
        'esicEnabled': _esicEnabled,
        'esicRate': esicRate,
        'esicSalaryThreshold': esicThreshold,
        'professionalTaxEnabled': _ptEnabled,
        'professionalTaxAmount': ptAmount,
        'lopEnabled': _lopEnabled,
        'attendanceBonusEnabled': _bonusEnabled,
        'overtimeEnabled': _overtimeEnabled,
        'standardWorkingDays': workDays,
        'payrollCycleDay': cycleDay,
      });

      final cfg = Map<String, dynamic>.from(bundle.config)
        ..['components'] = bundle.components
        ..['standardWorkingDaysPerMonth'] = workDays
        ..['salaryDivisorMode'] = _divisorMode
        ..['payrollCycleDay'] = cycleDay
        ..['enableProfessionalTax'] = _ptEnabled
        ..['standardPtAmount'] = ptAmount
        ..['pfPolicy'] = {
          ...(bundle.config['pfPolicy'] is Map
              ? Map<String, dynamic>.from(bundle.config['pfPolicy'] as Map)
              : const <String, dynamic>{}),
          'active': _pfEnabled,
          'percentage': pfRate,
          'calculationType': 'PERCENTAGE',
          'calculationBase': 'BASIC',
        }
        ..['esicPolicy'] = {
          ...(bundle.config['esicPolicy'] is Map
              ? Map<String, dynamic>.from(bundle.config['esicPolicy'] as Map)
              : const <String, dynamic>{}),
          'active': _esicEnabled,
          'percentage': esicRate,
          'grossSalaryLimit': esicThreshold,
        }
        ..['payslipOvertimeVisibility'] = {
          'showOtHoursOnPayslip': _showOtHours,
          'showOtAmountOnPayslip': _showOtAmount,
          'showOtRateOnPayslip': _showOtRate,
          'showOtCalculationDetailsOnPayslip': false,
          'showEmployerContributionOnPayslip': false,
        }
        ..['updatedAt'] = DateTime.now().toUtc().toIso8601String();
      await repo.upsertCompanySetting('payroll_settings_config', cfg);

      if (mounted) {
        showCeoToast(context, 'Payroll & statutory settings saved.');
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
      featureTitle: 'Payroll Settings',
      child: FutureBuilder<_PayrollSettingsBundle>(
        future: _future,
        builder: (context, snapshot) {
          if (snapshot.connectionState != ConnectionState.done) {
            return const Center(child: CircularProgressIndicator());
          }
          if (snapshot.hasError) {
            return AppErrorView(error: snapshot.error!, onRetry: _reload);
          }
          final bundle = snapshot.data!;
          return Column(
            children: [
              const SizedBox(height: 8),
              CeoSettingsTabBar(
                selectedIndex: _tabIndex,
                onSelect: (idx) => setState(() => _tabIndex = idx),
                tabs: [
                  (
                    label: 'Salary Components',
                    icon: Icons.account_tree_outlined,
                    badge: bundle.components.length,
                  ),
                  const (
                    label: 'Statutory & Cycle',
                    icon: Icons.payments_outlined,
                    badge: null,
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
                  child: _tabIndex == 0
                      ? _buildComponentsTab(context, bundle)
                      : _buildStatutoryTab(context, bundle),
                ),
              ),
            ],
          );
        },
      ),
    );
  }

  Widget _buildComponentsTab(
    BuildContext context,
    _PayrollSettingsBundle bundle,
  ) {
    final earnings = bundle.components
        .where((c) => (c['type'] ?? 'EARNING').toString() == 'EARNING')
        .toList();
    final deductions = bundle.components
        .where((c) => (c['type'] ?? '').toString() == 'DEDUCTION')
        .toList();

    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 6, 16, 40),
      children: [
        Row(
          children: [
            Expanded(
              child: Text(
                'Salary Structure (${bundle.components.length})',
                style: Theme.of(context)
                    .textTheme
                    .titleSmall
                    ?.copyWith(fontWeight: FontWeight.w800),
              ),
            ),
            FilledButton.icon(
              onPressed: _saving ? null : () => _openComponentEditor(bundle),
              icon: const Icon(Icons.add_rounded, size: 18),
              label: const Text('Add Component'),
            ),
          ],
        ),
        const SizedBox(height: 12),
        Text(
          'EARNINGS & ALLOWANCES (${earnings.length})',
          style: Theme.of(context).textTheme.labelSmall?.copyWith(
                fontWeight: FontWeight.w800,
                letterSpacing: 0.6,
              ),
        ),
        const SizedBox(height: 8),
        if (earnings.isEmpty)
          const CeoGlassPanel(
            margin: EdgeInsets.only(bottom: 14),
            child: Text('No earning components configured.'),
          )
        else
          for (final comp in earnings) _buildComponentCard(context, bundle, comp),
        const SizedBox(height: 10),
        Text(
          'DEDUCTIONS & STATUTORY (${deductions.length})',
          style: Theme.of(context).textTheme.labelSmall?.copyWith(
                fontWeight: FontWeight.w800,
                letterSpacing: 0.6,
              ),
        ),
        const SizedBox(height: 8),
        if (deductions.isEmpty)
          const CeoGlassPanel(
            child: Text('No deduction components configured.'),
          )
        else
          for (final comp in deductions)
            _buildComponentCard(context, bundle, comp),
      ],
    );
  }

  Widget _buildComponentCard(
    BuildContext context,
    _PayrollSettingsBundle bundle,
    Map<String, dynamic> comp,
  ) {
    final active = comp['active'] != false;
    final method = (comp['calculationMethod'] ?? 'FIXED_AMOUNT').toString();
    final val = (comp['defaultValue'] as num?)?.toDouble() ?? 0;
    final base = (comp['percentageBase'] ?? 'CTC').toString();
    final formula = (comp['formula'] ?? '').toString().trim();
    final isConf = comp['isConfidential'] == true;
    final eligType = (comp['eligibilityType'] ?? 'ALL').toString();

    final summary = switch (method) {
      'PERCENTAGE' => '${val.toStringAsFixed(val % 1 == 0 ? 0 : 2)}% of $base',
      'FORMULA' => formula.isEmpty ? 'Custom Formula' : formula,
      'ATTENDANCE_OT' => 'Auto from Attendance OT',
      _ => '₹${val.toStringAsFixed(0)} Fixed',
    };

    return CeoGlassPanel(
      margin: const EdgeInsets.only(bottom: 10),
      padding: const EdgeInsets.all(14),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Flexible(
                          child: Text(
                            (comp['name'] ?? 'Component').toString(),
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(
                              fontWeight: FontWeight.w800,
                              fontSize: 14.5,
                            ),
                          ),
                        ),
                        const SizedBox(width: 6),
                        CeoStatusChip(
                          label: (comp['code'] ?? 'CODE').toString(),
                          tone: 'muted',
                        ),
                      ],
                    ),
                    const SizedBox(height: 4),
                    Text(
                      summary,
                      style: Theme.of(context).textTheme.bodySmall,
                    ),
                  ],
                ),
              ),
              Switch.adaptive(
                value: active,
                onChanged: _saving
                    ? null
                    : (v) => _toggleComponent(bundle, comp, v),
              ),
            ],
          ),
          const SizedBox(height: 8),
          Wrap(
            spacing: 6,
            runSpacing: 6,
            children: [
              CeoStatusChip(
                label: (comp['type'] ?? 'EARNING').toString() == 'EARNING'
                    ? 'Earning'
                    : 'Deduction',
                tone: (comp['type'] ?? 'EARNING').toString() == 'EARNING'
                    ? 'success'
                    : 'warning',
              ),
              if (eligType != 'ALL')
                CeoStatusChip(
                  label: eligType == 'SALARY_CONDITION'
                      ? 'Salary Rule'
                      : 'Selected Staff',
                  tone: 'primary',
                ),
              if (isConf)
                const CeoStatusChip(label: 'Shown as OTHERS', tone: 'muted'),
            ],
          ),
          const SizedBox(height: 8),
          Row(
            children: [
              Expanded(
                child: OutlinedButton.icon(
                  onPressed: _saving
                      ? null
                      : () => _openComponentEditor(bundle, existing: comp),
                  icon: const Icon(Icons.edit_outlined, size: 16),
                  label: const Text('Edit'),
                ),
              ),
              const SizedBox(width: 8),
              IconButton(
                onPressed: _saving ? null : () => _deleteComponent(bundle, comp),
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
  }

  Widget _buildStatutoryTab(
    BuildContext context,
    _PayrollSettingsBundle bundle,
  ) {
    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 6, 16, 40),
      children: [
        CeoGlassPanel(
          margin: const EdgeInsets.only(bottom: 14),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                'Pay Cycle & Salary Divisor',
                style: Theme.of(context)
                    .textTheme
                    .titleSmall
                    ?.copyWith(fontWeight: FontWeight.w800),
              ),
              const SizedBox(height: 12),
              DropdownButtonFormField<String>(
                initialValue: _divisorMode,
                decoration:
                    ceoFieldDecoration(context, label: 'Salary Divisor Mode'),
                items: const [
                  DropdownMenuItem(
                    value: 'CALENDAR_DAYS',
                    child: Text('Calendar Days (28–31)'),
                  ),
                  DropdownMenuItem(
                    value: 'FIXED_DAYS',
                    child: Text('Fixed Standard Days'),
                  ),
                  DropdownMenuItem(
                    value: 'WORKING_DAYS',
                    child: Text('Working Days'),
                  ),
                  DropdownMenuItem(
                    value: 'STATUTORY_DIVISOR',
                    child: Text('Statutory Divisor (26)'),
                  ),
                ],
                onChanged: (v) {
                  if (v != null) setState(() => _divisorMode = v);
                },
              ),
              const SizedBox(height: 10),
              Row(
                children: [
                  Expanded(
                    child: TextField(
                      controller: _workingDaysCtrl,
                      keyboardType: TextInputType.number,
                      decoration: ceoFieldDecoration(
                        context,
                        label: 'Std Working Days',
                      ),
                    ),
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: TextField(
                      controller: _cycleDayCtrl,
                      keyboardType: TextInputType.number,
                      decoration: ceoFieldDecoration(
                        context,
                        label: 'Payroll Cycle Day',
                      ),
                    ),
                  ),
                ],
              ),
            ],
          ),
        ),
        CeoGlassPanel(
          margin: const EdgeInsets.only(bottom: 14),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                'Statutory Deductions (PF / ESIC / PT)',
                style: Theme.of(context)
                    .textTheme
                    .titleSmall
                    ?.copyWith(fontWeight: FontWeight.w800),
              ),
              const SizedBox(height: 6),
              SwitchListTile.adaptive(
                contentPadding: EdgeInsets.zero,
                title: const Text('Provident Fund (PF)'),
                value: _pfEnabled,
                onChanged: (v) => setState(() => _pfEnabled = v),
              ),
              if (_pfEnabled) ...[
                Row(
                  children: [
                    Expanded(
                      child: TextField(
                        controller: _pfRateCtrl,
                        keyboardType: const TextInputType.numberWithOptions(
                          decimal: true,
                        ),
                        decoration:
                            ceoFieldDecoration(context, label: 'PF Rate (%)'),
                      ),
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: TextField(
                        controller: _pfCeilingCtrl,
                        keyboardType: TextInputType.number,
                        decoration: ceoFieldDecoration(
                          context,
                          label: 'Wage Ceiling ₹',
                        ),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 8),
              ],
              const Divider(),
              SwitchListTile.adaptive(
                contentPadding: EdgeInsets.zero,
                title: const Text('ESIC Contribution'),
                value: _esicEnabled,
                onChanged: (v) => setState(() => _esicEnabled = v),
              ),
              if (_esicEnabled) ...[
                Row(
                  children: [
                    Expanded(
                      child: TextField(
                        controller: _esicRateCtrl,
                        keyboardType: const TextInputType.numberWithOptions(
                          decimal: true,
                        ),
                        decoration:
                            ceoFieldDecoration(context, label: 'ESIC Rate (%)'),
                      ),
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: TextField(
                        controller: _esicThresholdCtrl,
                        keyboardType: TextInputType.number,
                        decoration: ceoFieldDecoration(
                          context,
                          label: 'Gross Ceiling ₹',
                        ),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 8),
              ],
              const Divider(),
              SwitchListTile.adaptive(
                contentPadding: EdgeInsets.zero,
                title: const Text('Professional Tax (PT)'),
                value: _ptEnabled,
                onChanged: (v) => setState(() => _ptEnabled = v),
              ),
              if (_ptEnabled)
                TextField(
                  controller: _ptAmountCtrl,
                  keyboardType: TextInputType.number,
                  decoration:
                      ceoFieldDecoration(context, label: 'Monthly PT Amount ₹'),
                ),
            ],
          ),
        ),
        CeoGlassPanel(
          margin: const EdgeInsets.only(bottom: 16),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                'Payroll Rules & Payslip Display',
                style: Theme.of(context)
                    .textTheme
                    .titleSmall
                    ?.copyWith(fontWeight: FontWeight.w800),
              ),
              const SizedBox(height: 4),
              SwitchListTile.adaptive(
                contentPadding: EdgeInsets.zero,
                title: const Text('Enable LOP Deductions'),
                value: _lopEnabled,
                onChanged: (v) => setState(() => _lopEnabled = v),
              ),
              SwitchListTile.adaptive(
                contentPadding: EdgeInsets.zero,
                title: const Text('Enable Attendance Bonus'),
                value: _bonusEnabled,
                onChanged: (v) => setState(() => _bonusEnabled = v),
              ),
              SwitchListTile.adaptive(
                contentPadding: EdgeInsets.zero,
                title: const Text('Include Overtime in Payroll'),
                value: _overtimeEnabled,
                onChanged: (v) => setState(() => _overtimeEnabled = v),
              ),
              SwitchListTile.adaptive(
                contentPadding: EdgeInsets.zero,
                title: const Text('Show OT Hours & Amount on Payslip'),
                value: _showOtHours && _showOtAmount,
                onChanged: (v) => setState(() {
                  _showOtHours = v;
                  _showOtAmount = v;
                  _showOtRate = v;
                }),
              ),
            ],
          ),
        ),
        FilledButton.icon(
          onPressed: _saving ? null : () => _saveStatutoryAndCycle(bundle),
          icon: const Icon(Icons.save_rounded),
          label: Text(
            _saving ? 'Saving Payroll Settings…' : 'Save Payroll Settings',
          ),
        ),
      ],
    );
  }
}

class _PayrollSettingsBundle {
  const _PayrollSettingsBundle({
    required this.components,
    required this.statutory,
    required this.config,
    required this.employees,
  });

  final List<Map<String, dynamic>> components;
  final Map<String, dynamic> statutory;
  final Map<String, dynamic> config;
  final List<Map<String, dynamic>> employees;
}

class _SalaryComponentSheet extends StatefulWidget {
  const _SalaryComponentSheet({
    required this.employees,
    required this.onPreviewFormula,
    this.existing,
  });

  final List<Map<String, dynamic>> employees;
  final Future<Map<String, dynamic>> Function(String formula) onPreviewFormula;
  final Map<String, dynamic>? existing;

  @override
  State<_SalaryComponentSheet> createState() => _SalaryComponentSheetState();
}

class _SalaryComponentSheetState extends State<_SalaryComponentSheet> {
  late final TextEditingController _nameCtrl;
  late final TextEditingController _codeCtrl;
  late final TextEditingController _valCtrl;
  late final TextEditingController _formulaCtrl;
  late final TextEditingController _descCtrl;
  late final TextEditingController _limitCtrl;

  late String _type;
  late String _method;
  late String _base;
  late bool _isStatutory;
  late bool _isConfidential;
  late String _eligType;
  late String _eligBase;
  late String _eligOp;
  String? _previewResult;
  bool _testingFormula = false;

  @override
  void initState() {
    super.initState();
    final ex = widget.existing;
    _nameCtrl = TextEditingController(text: (ex?['name'] ?? '').toString());
    _codeCtrl = TextEditingController(text: (ex?['code'] ?? '').toString());
    _valCtrl = TextEditingController(
      text: ((ex?['defaultValue'] as num?)?.toDouble() ?? 0).toString(),
    );
    _formulaCtrl =
        TextEditingController(text: (ex?['formula'] ?? '').toString());
    _descCtrl =
        TextEditingController(text: (ex?['description'] ?? '').toString());
    _limitCtrl = TextEditingController(
      text: ((ex?['eligibilityLimit'] as num?)?.toDouble() ?? 21000)
          .toStringAsFixed(0),
    );

    _type = (ex?['type'] ?? 'EARNING').toString();
    _method = (ex?['calculationMethod'] ?? 'PERCENTAGE').toString();
    _base = (ex?['percentageBase'] ?? 'CTC').toString();
    _isStatutory = ex?['isStatutory'] == true;
    _isConfidential = ex?['isConfidential'] == true;
    _eligType = (ex?['eligibilityType'] ?? 'ALL').toString();
    _eligBase = (ex?['eligibilityBase'] ?? 'CTC').toString();
    _eligOp = (ex?['eligibilityOperator'] ?? '<=').toString();
  }

  @override
  void dispose() {
    _nameCtrl.dispose();
    _codeCtrl.dispose();
    _valCtrl.dispose();
    _formulaCtrl.dispose();
    _descCtrl.dispose();
    _limitCtrl.dispose();
    super.dispose();
  }

  Future<void> _testFormula() async {
    final formula = _formulaCtrl.text.trim();
    if (formula.isEmpty) return;
    setState(() {
      _testingFormula = true;
      _previewResult = null;
    });
    try {
      final res = await widget.onPreviewFormula(formula);
      final data = res['data'] is Map ? res['data'] as Map : res;
      final val = data['result'] ?? data['value'] ?? data['amount'] ?? res;
      if (mounted) {
        setState(() => _previewResult = 'Sample result (₹30,000 CTC): ₹$val');
      }
    } catch (e) {
      if (mounted) setState(() => _previewResult = 'Formula error: $e');
    } finally {
      if (mounted) setState(() => _testingFormula = false);
    }
  }

  void _submit() {
    final name = _nameCtrl.text.trim();
    final code = _codeCtrl.text
        .trim()
        .toUpperCase()
        .replaceAll(RegExp(r'[^A-Z0-9_]'), '_');
    if (name.isEmpty || code.isEmpty) {
      showCeoToast(context, 'Enter component name and code.', isError: true);
      return;
    }
    final payload = <String, dynamic>{
      ...?widget.existing,
      'id': (widget.existing?['id'] ??
              'c-${DateTime.now().millisecondsSinceEpoch}')
          .toString(),
      'name': name,
      'code': code,
      'type': _type,
      'calculationMethod': _method,
      'defaultValue': double.tryParse(_valCtrl.text.trim()) ?? 0,
      if (_method == 'PERCENTAGE') 'percentageBase': _base,
      if (_method == 'FORMULA') 'formula': _formulaCtrl.text.trim(),
      'isStatutory': _isStatutory,
      'active': widget.existing?['active'] ?? true,
      'isConfidential': _type == 'DEDUCTION' ? _isConfidential : false,
      'description': _descCtrl.text.trim(),
      'eligibilityType': _eligType,
      if (_eligType == 'SALARY_CONDITION') ...{
        'eligibilityBase': _eligBase,
        'eligibilityOperator': _eligOp,
        'eligibilityLimit': double.tryParse(_limitCtrl.text.trim()) ?? 21000,
      },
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
                  ? 'Add Salary Component'
                  : 'Edit Salary Component',
              style: Theme.of(context)
                  .textTheme
                  .titleLarge
                  ?.copyWith(fontWeight: FontWeight.w800),
            ),
            const SizedBox(height: 14),
            AdaptiveSegmentedControl<String>(
              values: const ['EARNING', 'DEDUCTION'],
              selected: _type,
              labelBuilder: (t) => t == 'EARNING' ? 'Earning' : 'Deduction',
              onChanged: (v) => setState(() => _type = v),
            ),
            const SizedBox(height: 12),
            Row(
              children: [
                Expanded(
                  flex: 2,
                  child: TextField(
                    controller: _nameCtrl,
                    decoration: ceoFieldDecoration(context, label: 'Name'),
                  ),
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: TextField(
                    controller: _codeCtrl,
                    textCapitalization: TextCapitalization.characters,
                    decoration: ceoFieldDecoration(context, label: 'Code'),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 10),
            DropdownButtonFormField<String>(
              initialValue: _method,
              decoration:
                  ceoFieldDecoration(context, label: 'Calculation Method'),
              items: const [
                DropdownMenuItem(
                  value: 'PERCENTAGE',
                  child: Text('Percentage (%)'),
                ),
                DropdownMenuItem(
                  value: 'FIXED_AMOUNT',
                  child: Text('Fixed Amount (₹)'),
                ),
                DropdownMenuItem(
                  value: 'FORMULA',
                  child: Text('Custom Formula'),
                ),
                DropdownMenuItem(
                  value: 'ATTENDANCE_OT',
                  child: Text('Attendance Overtime'),
                ),
              ],
              onChanged: (v) {
                if (v != null) setState(() => _method = v);
              },
            ),
            const SizedBox(height: 10),
            if (_method == 'PERCENTAGE')
              Row(
                children: [
                  Expanded(
                    child: TextField(
                      controller: _valCtrl,
                      keyboardType: const TextInputType.numberWithOptions(
                        decimal: true,
                      ),
                      decoration:
                          ceoFieldDecoration(context, label: 'Percentage %'),
                    ),
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: DropdownButtonFormField<String>(
                      initialValue: _base,
                      decoration: ceoFieldDecoration(context, label: 'Base'),
                      items: const ['CTC', 'GROSS', 'BASIC']
                          .map(
                            (b) => DropdownMenuItem(value: b, child: Text(b)),
                          )
                          .toList(),
                      onChanged: (v) {
                        if (v != null) setState(() => _base = v);
                      },
                    ),
                  ),
                ],
              )
            else if (_method == 'FIXED_AMOUNT')
              TextField(
                controller: _valCtrl,
                keyboardType: TextInputType.number,
                decoration:
                    ceoFieldDecoration(context, label: 'Fixed Amount (₹)'),
              )
            else if (_method == 'FORMULA') ...[
              TextField(
                controller: _formulaCtrl,
                decoration: ceoFieldDecoration(
                  context,
                  label: 'Formula Expression',
                  hint: 'e.g. (BASIC + DA + CONV) * 12 / 100',
                ),
              ),
              const SizedBox(height: 6),
              Wrap(
                spacing: 6,
                runSpacing: 6,
                children: const [
                  'BASIC',
                  'HRA',
                  'DA',
                  'CONV',
                  'OT',
                  'GROSS',
                  'CTC',
                ]
                    .map(
                      (v) => ActionChip(
                        label: Text(v, style: const TextStyle(fontSize: 11)),
                        onPressed: () {
                          _formulaCtrl.text =
                              '${_formulaCtrl.text}${_formulaCtrl.text.isEmpty ? '' : ' + '}$v';
                        },
                      ),
                    )
                    .toList(),
              ),
              const SizedBox(height: 6),
              OutlinedButton.icon(
                onPressed: _testingFormula ? null : _testFormula,
                icon: const Icon(Icons.calculate_outlined, size: 16),
                label: Text(
                  _testingFormula ? 'Testing…' : 'Preview Formula on Server',
                ),
              ),
              if (_previewResult != null) ...[
                const SizedBox(height: 6),
                Text(
                  _previewResult!,
                  style: Theme.of(context).textTheme.bodySmall,
                ),
              ],
            ],
            const SizedBox(height: 10),
            DropdownButtonFormField<String>(
              initialValue: _eligType,
              decoration: ceoFieldDecoration(context, label: 'Eligibility'),
              items: const [
                DropdownMenuItem(value: 'ALL', child: Text('All Employees')),
                DropdownMenuItem(
                  value: 'SALARY_CONDITION',
                  child: Text('Salary Condition'),
                ),
              ],
              onChanged: (v) {
                if (v != null) setState(() => _eligType = v);
              },
            ),
            if (_eligType == 'SALARY_CONDITION') ...[
              const SizedBox(height: 10),
              Row(
                children: [
                  Expanded(
                    child: DropdownButtonFormField<String>(
                      initialValue: _eligBase,
                      decoration: ceoFieldDecoration(context, label: 'Base'),
                      items: const ['CTC', 'GROSS', 'BASIC']
                          .map((b) => DropdownMenuItem(value: b, child: Text(b)))
                          .toList(),
                      onChanged: (v) {
                        if (v != null) setState(() => _eligBase = v);
                      },
                    ),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: DropdownButtonFormField<String>(
                      initialValue: _eligOp,
                      decoration: ceoFieldDecoration(context, label: 'Op'),
                      items: const ['<=', '<', '>=', '>', '=']
                          .map((o) => DropdownMenuItem(value: o, child: Text(o)))
                          .toList(),
                      onChanged: (v) {
                        if (v != null) setState(() => _eligOp = v);
                      },
                    ),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: TextField(
                      controller: _limitCtrl,
                      keyboardType: TextInputType.number,
                      decoration: ceoFieldDecoration(context, label: 'Limit ₹'),
                    ),
                  ),
                ],
              ),
            ],
            const SizedBox(height: 8),
            SwitchListTile.adaptive(
              contentPadding: EdgeInsets.zero,
              title: const Text('Statutory Component'),
              value: _isStatutory,
              onChanged: (v) => setState(() => _isStatutory = v),
            ),
            if (_type == 'DEDUCTION')
              SwitchListTile.adaptive(
                contentPadding: EdgeInsets.zero,
                title: const Text('Confidential (Display as OTHERS on Payslip)'),
                value: _isConfidential,
                onChanged: (v) => setState(() => _isConfidential = v),
              ),
            const SizedBox(height: 8),
            TextField(
              controller: _descCtrl,
              decoration:
                  ceoFieldDecoration(context, label: 'Description (Optional)'),
            ),
            const SizedBox(height: 16),
            FilledButton.icon(
              onPressed: _submit,
              icon: const Icon(Icons.save_rounded),
              label: const Text('Save Component'),
            ),
          ],
        ),
      ),
    );
  }
}
