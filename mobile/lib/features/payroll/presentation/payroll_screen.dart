import 'dart:convert';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:http/http.dart' as http;
import 'package:intl/intl.dart';
import 'package:pdf/pdf.dart';
import 'package:pdf/widgets.dart' as pw;

import '../../../app/providers.dart';
import '../../../core/theme/app_tokens.dart';
import '../../../core/utils/amount_in_words.dart';
import '../../../core/utils/employee_filters.dart';
import '../../../core/utils/file_share_helper.dart';
import '../../../core/widgets/adaptive_components.dart';
import '../../../core/widgets/businz_design_system.dart';
import '../../auth/application/auth_controller.dart';
import '../../shared/presentation/async_content.dart';

class PayrollScreen extends ConsumerStatefulWidget {
  const PayrollScreen({super.key});

  @override
  ConsumerState<PayrollScreen> createState() => _PayrollScreenState();
}

class _PayrollScreenState extends ConsumerState<PayrollScreen> {
  late int _month;
  late int _year;
  String _search = '';
  String _statusFilter = 'All';
  bool _exportingExcel = false;
  bool _downloadingPayslip = false;
  late Future<List<Map<String, dynamic>>> _future;

  @override
  void initState() {
    super.initState();
    final now = DateTime.now();
    _month = now.month;
    _year = now.year;
    _future = _load();
  }

  Future<List<Map<String, dynamic>>> _load() async {
    final user = ref.read(authControllerProvider).value ??
        await ref.read(authControllerProvider.future);
    if (user == null) return const <Map<String, dynamic>>[];
    final rows = await ref.read(hrmsRepositoryProvider).payrollRecords(
          month: _month,
          year: _year,
          employeeId: user.canViewCompanyPayroll ? null : user.employeeId,
        );
    return excludeCeoEmployees(rows);
  }

  void _reload() {
    ref.read(hrmsRepositoryProvider).invalidateCache();
    setState(() {
      _future = _load();
    });
  }

  Future<void> _choosePeriod() async {
    var month = _month;
    var year = _year;
    final accepted = await showModalBottomSheet<bool>(
      context: context,
      useSafeArea: true,
      showDragHandle: true,
      builder: (context) => StatefulBuilder(
        builder: (context, setSheetState) => Padding(
          padding: const EdgeInsets.fromLTRB(20, 8, 20, 24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text('Select Payroll Period',
                  style: Theme.of(context)
                      .textTheme
                      .titleLarge
                      ?.copyWith(fontWeight: FontWeight.w800)),
              const SizedBox(height: 18),
              DropdownButtonFormField<int>(
                initialValue: month,
                decoration: const InputDecoration(labelText: 'Month'),
                items: [
                  for (var value = 1; value <= 12; value++)
                    DropdownMenuItem(
                      value: value,
                      child:
                          Text(DateFormat.MMMM().format(DateTime(2024, value))),
                    ),
                ],
                onChanged: (value) {
                  if (value != null) setSheetState(() => month = value);
                },
              ),
              const SizedBox(height: 12),
              DropdownButtonFormField<int>(
                initialValue: year,
                decoration: const InputDecoration(labelText: 'Year'),
                items: [
                  for (var value = DateTime.now().year + 1;
                      value >= DateTime.now().year - 5;
                      value--)
                    DropdownMenuItem(value: value, child: Text('$value')),
                ],
                onChanged: (value) {
                  if (value != null) setSheetState(() => year = value);
                },
              ),
              const SizedBox(height: 18),
              FilledButton(
                onPressed: () => Navigator.pop(context, true),
                child: const Text('Apply Period'),
              ),
            ],
          ),
        ),
      ),
    );
    if (accepted == true && mounted) {
      _month = month;
      _year = year;
      _reload();
    }
  }

  Future<void> _downloadPayslipDirectly(Map<String, dynamic> record) async {
    if (_downloadingPayslip) return;
    final user = ref.read(authControllerProvider).value;
    if (user == null) return;
    final employeeId =
        _text(record, ['employeeId', 'employee_id'], fallback: user.employeeId);
    final month = _integer(record, ['payrollMonth', 'payroll_month'], _month);
    final year = _integer(record, ['payrollYear', 'payroll_year'], _year);
    if (employeeId.isEmpty) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Employee identity is missing.')),
      );
      return;
    }
    setState(() => _downloadingPayslip = true);
    try {
      final slipData = await ref.read(hrmsRepositoryProvider).payslip(
            employeeId,
            month: month,
            year: year,
            fallbackRecord: record,
          );
      final fileName = officialPayslipFileName(slipData);
      final pdfBytes = await buildOfficialPayslipPdfBytes(slipData);
      await FileShareHelper.saveToDownloads(
        fileName: fileName,
        bytes: pdfBytes,
        mimeType: 'application/pdf',
      );
      await FileShareHelper.openBytes(
        fileName: fileName,
        bytes: pdfBytes,
        mimeType: 'application/pdf',
      );
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Payslip PDF saved to Downloads: $fileName')),
        );
      }
    } catch (err) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text('Unable to download payslip PDF: $err'),
            backgroundColor: Theme.of(context).colorScheme.error,
          ),
        );
      }
    } finally {
      if (mounted) setState(() => _downloadingPayslip = false);
    }
  }

  Future<void> _openPayslip(Map<String, dynamic> record) async {
    final user = ref.read(authControllerProvider).value!;
    final employeeId =
        _text(record, ['employeeId', 'employee_id'], fallback: user.employeeId);
    final month = _integer(record, ['payrollMonth', 'payroll_month'], _month);
    final year = _integer(record, ['payrollYear', 'payroll_year'], _year);
    if (employeeId.isEmpty) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Employee identity is missing.')),
      );
      return;
    }
    final slipFuture = ref.read(hrmsRepositoryProvider).payslip(
          employeeId,
          month: month,
          year: year,
          fallbackRecord: record,
        );
    showDialog<void>(
      context: context,
      builder: (context) => Dialog.fullscreen(
        child: FutureBuilder<Map<String, dynamic>>(
          future: slipFuture,
          builder: (context, snapshot) {
            final readyData = snapshot.connectionState == ConnectionState.done &&
                    !snapshot.hasError &&
                    snapshot.data != null
                ? snapshot.data!
                : null;
            return Scaffold(
              appBar: AppBar(
                title: const Text('Official Employee Payslip'),
                leading: IconButton(
                  onPressed: () => Navigator.pop(context),
                  icon: const Icon(Icons.close),
                ),
                actions: [
                  if (readyData != null)
                    IconButton(
                      tooltip: 'Download PDF',
                      icon: const Icon(Icons.download_rounded),
                      onPressed: () =>
                          _PayslipView.downloadAndOpenPdf(context, readyData),
                    ),
                ],
              ),
              body: snapshot.connectionState != ConnectionState.done
                  ? const Center(child: CircularProgressIndicator())
                  : snapshot.hasError
                      ? AppErrorView(
                          error: snapshot.error!,
                          onRetry: () => Navigator.pop(context),
                        )
                      : _PayslipView(data: snapshot.data ?? const {}),
            );
          },
        ),
      ),
    );
  }

  Future<void> _exportExcel(
    List<Map<String, dynamic>> records,
    String period,
  ) async {
    if (_exportingExcel) return;
    if (records.isEmpty) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('No payroll records available to export.')),
      );
      return;
    }
    setState(() => _exportingExcel = true);
    try {
      final bytes = buildPayrollExcelBytes(records, period);
      final safePeriod = period.replaceAll(RegExp(r'\s+'), '_');
      final fileName = 'Payroll_Register_$safePeriod.xls';
      await FileShareHelper.saveToDownloads(
        fileName: fileName,
        bytes: bytes,
        mimeType: 'application/vnd.ms-excel',
      );
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Excel downloaded: $fileName')),
        );
      }
    } catch (err) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text('Unable to export Excel: $err'),
            backgroundColor: Theme.of(context).colorScheme.error,
          ),
        );
      }
    } finally {
      if (mounted) setState(() => _exportingExcel = false);
    }
  }

  Future<void> _markPaid(Map<String, dynamic> record) async {
    final user = ref.read(authControllerProvider).value!;
    final empName =
        _text(record, ['employeeName', 'employeeId'], fallback: 'Employee');
    final empCode = _text(record, ['employeeId', 'employee_id']);
    final net = _number(record, ['netSalary', 'net_salary', 'netTotal']);
    final refCtrl = TextEditingController();
    String mode = 'Bank Transfer';

    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setDialogState) => AlertDialog(
          title: const Text('Mark Salary Paid'),
          content: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text('$empName ($empCode)\nNet Pay: ${_money(net)}',
                  style: const TextStyle(fontWeight: FontWeight.w700)),
              const SizedBox(height: 14),
              DropdownButtonFormField<String>(
                initialValue: mode,
                decoration: const InputDecoration(labelText: 'Payment Mode'),
                items: const [
                  DropdownMenuItem(
                      value: 'Bank Transfer',
                      child: Text('Bank Transfer / NEFT')),
                  DropdownMenuItem(value: 'UPI', child: Text('UPI')),
                  DropdownMenuItem(value: 'Cheque', child: Text('Cheque')),
                  DropdownMenuItem(value: 'Cash', child: Text('Cash')),
                ],
                onChanged: (v) {
                  if (v != null) setDialogState(() => mode = v);
                },
              ),
              const SizedBox(height: 10),
              TextField(
                controller: refCtrl,
                decoration: const InputDecoration(
                  labelText: 'UTR / Reference Number',
                  hintText: 'Optional transaction reference',
                ),
              ),
            ],
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(ctx, false),
              child: const Text('Cancel'),
            ),
            FilledButton(
              onPressed: () => Navigator.pop(ctx, true),
              child: const Text('Confirm Paid'),
            ),
          ],
        ),
      ),
    );
    final txnRef = refCtrl.text.trim();
    refCtrl.dispose();
    if (confirmed != true) return;

    try {
      await ref.read(hrmsRepositoryProvider).markPayrollRecordPaid(
            id: _text(record, ['id']),
            employeeId: empCode,
            month: _integer(record, ['payrollMonth', 'payroll_month'], _month),
            year: _integer(record, ['payrollYear', 'payroll_year'], _year),
            paymentMode: mode,
            transactionRef: txnRef.isEmpty
                ? 'PAID-${DateTime.now().millisecondsSinceEpoch}'
                : txnRef,
            paidBy: user.name,
          );
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Marked $empName as Paid.')),
        );
        _reload();
      }
    } catch (error) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(error.toString()),
            backgroundColor: Theme.of(context).colorScheme.error,
          ),
        );
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final user = ref.watch(authControllerProvider).value;
    if (user == null) {
      return const BusinzLoadingSkeleton(itemCount: 4, height: 96);
    }
    final period = DateFormat('MMMM yyyy').format(DateTime(_year, _month));
    // Accounts disburses CEO/HR-approved payroll exclusively inside
    // Payment Distribution (`accounts_payment`); Payroll & Payslips stays
    // strictly self-service ("My Payslips") for Accounts employees.
    final canDisburse = user.isCeo;
    final scheme = Theme.of(context).colorScheme;

    return Column(
      children: [
        // Month Selector Row
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 10, 16, 8),
          child: Row(
            children: [
              Expanded(
                child: OutlinedButton.icon(
                  onPressed: _choosePeriod,
                  icon: const Icon(Icons.calendar_month_rounded, size: 18),
                  label: Text(period),
                ),
              ),
              const SizedBox(width: 8),
              IconButton.filledTonal(
                tooltip: 'Previous month',
                onPressed: () {
                  final prev = DateTime(_year, _month - 1);
                  setState(() {
                    _month = prev.month;
                    _year = prev.year;
                  });
                  _reload();
                },
                icon: const Icon(Icons.chevron_left_rounded),
              ),
              const SizedBox(width: 4),
              IconButton.filledTonal(
                tooltip: 'Next month',
                onPressed: () {
                  final next = DateTime(_year, _month + 1);
                  setState(() {
                    _month = next.month;
                    _year = next.year;
                  });
                  _reload();
                },
                icon: const Icon(Icons.chevron_right_rounded),
              ),
            ],
          ),
        ),
        if (user.canViewCompanyPayroll)
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
            child: Column(
              children: [
                BusinzSearchBar(
                  hintText: 'Search employee name, ID, or department…',
                  onChanged: (value) => setState(() => _search = value),
                ),
                const SizedBox(height: 8),
                SingleChildScrollView(
                  scrollDirection: Axis.horizontal,
                  child: Row(
                    children: [
                      'All',
                      'Draft',
                      'Processed',
                      'Approved',
                      'Sent to Accounts',
                      'Paid',
                    ].map((st) {
                      return Padding(
                        padding: const EdgeInsets.only(right: 8),
                        child: FilterChip(
                          selected: _statusFilter == st,
                          label: Text(st),
                          onSelected: (_) => setState(() => _statusFilter = st),
                        ),
                      );
                    }).toList(),
                  ),
                ),
              ],
            ),
          ),
        Expanded(
          child: FutureBuilder<List<Map<String, dynamic>>>(
            future: _future,
            builder: (context, snapshot) {
              if (snapshot.connectionState != ConnectionState.done) {
                return const BusinzLoadingSkeleton(itemCount: 4, height: 96);
              }
              if (snapshot.hasError) {
                return BusinzErrorState(
                    error: snapshot.error!, onRetry: _reload);
              }
              final all = snapshot.data ?? const [];
              final q = _search.trim().toLowerCase();
              final records = all.where((r) {
                if (user.canViewCompanyPayroll && _statusFilter != 'All') {
                  final st =
                      _text(r, ['status'], fallback: 'Processed').toLowerCase();
                  if (st != _statusFilter.toLowerCase()) return false;
                }
                if (q.isEmpty) return true;
                return _text(r, ['employeeName', 'employee_name'])
                        .toLowerCase()
                        .contains(q) ||
                    _text(r, ['employeeId', 'employee_id'])
                        .toLowerCase()
                        .contains(q) ||
                    _text(r, ['department']).toLowerCase().contains(q);
              }).toList(growable: false);

              if (records.isEmpty) {
                return BusinzEmptyState(
                  icon: Icons.payments_outlined,
                  title: 'No payroll record for $period',
                  message:
                      'Use the month arrows or period picker above to view another payroll cycle.',
                );
              }

              final totalGross = records.fold<double>(
                0,
                (sum, r) => sum + _number(r, ['grossSalary', 'gross_salary']),
              );
              final totalNet = records.fold<double>(
                0,
                (sum, r) =>
                    sum +
                    _number(r,
                        ['netSalary', 'net_salary', 'netTotal', 'net_total']),
              );
              final paidCount = records
                  .where((r) => _text(r, ['status']).toLowerCase() == 'paid')
                  .length;

              // Reference Employee Personal Payslip Layout (Cobalt Card + Salary Summary + Download PDF)
              if (!user.canViewCompanyPayroll && records.length == 1) {
                final rec = records.first;
                final basic = _number(rec, ['basicSalary', 'basic_salary']);
                final gross = _number(rec, ['grossSalary', 'gross_salary']);
                final allowances = (gross - basic).clamp(0.0, double.infinity);
                final deductions = _number(rec, [
                  'totalDeductions',
                  'total_deductions',
                  'deductions',
                ]);
                final net = _number(rec,
                    ['netSalary', 'net_salary', 'netTotal', 'net_total']);
                final paidDays = _number(
                    rec, ['totalPaidDays', 'paidDays', 'presentDays']);
                final calDays =
                    _number(rec, ['calendarDays', 'calendarDaysInMonth']);
                final status =
                    _text(rec, ['status'], fallback: 'Processed');

                return RefreshIndicator(
                  onRefresh: () async {
                    ref.read(hrmsRepositoryProvider).invalidatePayrollCache();
                    _reload();
                    await _future;
                  },
                  child: ListView(
                    physics: const AlwaysScrollableScrollPhysics(),
                    padding: const EdgeInsets.fromLTRB(16, 4, 16, 48),
                    children: [
                      BusinzPayslipCard(
                        periodLabel: period,
                        subtitle: calDays > 0
                            ? 'Paid ${_fmtDays(paidDays)} / ${_fmtDays(calDays)} days'
                            : 'Monthly Payslip',
                        statusLabel: status,
                        onTap: () => _openPayslip(rec),
                        onDownloadTap: () => _downloadPayslipDirectly(rec),
                      ),
                      const SizedBox(height: 16),

                      // Apple Liquid Glass Salary Summary Card
                      BusinzGlossCard(
                        borderRadius: AppTokens.radiusCardLg,
                        padding: const EdgeInsets.all(18),
                        glossStrength: 1.0,
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: [
                            Row(
                              mainAxisAlignment: MainAxisAlignment.spaceBetween,
                              children: [
                                Text(
                                  'Salary Summary',
                                  style: Theme.of(context)
                                      .textTheme
                                      .titleMedium
                                      ?.copyWith(fontWeight: FontWeight.w800),
                                ),
                                if (calDays > 0)
                                  Text(
                                    '${_fmtDays(paidDays)}/${_fmtDays(calDays)} Paid Days',
                                    style: Theme.of(context)
                                        .textTheme
                                        .labelMedium
                                        ?.copyWith(
                                          color: scheme.primary,
                                          fontWeight: FontWeight.w700,
                                        ),
                                  ),
                              ],
                            ),
                            const SizedBox(height: 14),
                            _SummaryAmountRow(
                              label: 'Basic Pay',
                              amount: _money(basic),
                            ),
                            const SizedBox(height: 10),
                            _SummaryAmountRow(
                              label: 'Allowances',
                              amount: _money(allowances),
                            ),
                            const SizedBox(height: 10),
                            _SummaryAmountRow(
                              label: 'Gross Earnings',
                              amount: _money(gross),
                            ),
                            const SizedBox(height: 10),
                            _SummaryAmountRow(
                              label: 'Deductions',
                              amount: deductions > 0
                                  ? '- ${_money(deductions)}'
                                  : _money(0),
                              amountColor: deductions > 0
                                  ? AppTokens.danger
                                  : scheme.onSurface,
                            ),
                            const SizedBox(height: 14),
                            // Soft Glossy Mint Net Pay Highlight Row
                            Container(
                              padding: const EdgeInsets.symmetric(
                                horizontal: 14,
                                vertical: 13,
                              ),
                              decoration: BoxDecoration(
                                gradient: LinearGradient(
                                  begin: Alignment.topLeft,
                                  end: Alignment.bottomRight,
                                  colors: [
                                    AppTokens.pastelFor(
                                      context,
                                      AppTokens.pastelMint,
                                    ),
                                    AppTokens.pastelFor(
                                      context,
                                      AppTokens.pastelBlue,
                                    ),
                                  ],
                                ),
                                borderRadius: BorderRadius.circular(15),
                                border: Border.all(
                                  color: Colors.white.withValues(alpha: 0.85),
                                  width: 1.0,
                                ),
                              ),
                              child: Row(
                                children: [
                                  const Expanded(
                                    child: Text(
                                      'Net Pay',
                                      style: TextStyle(
                                        fontWeight: FontWeight.w800,
                                        fontSize: 15,
                                      ),
                                    ),
                                  ),
                                  Text(
                                    _money(net),
                                    style: AppTokens.kpiStyle(
                                      context,
                                      size: 20,
                                      color: scheme.onSurface,
                                    ),
                                  ),
                                ],
                              ),
                            ),
                          ],
                        ),
                      ),
                      const SizedBox(height: 14),

                      // Apple Liquid Glass "View Payslip (PDF) >" Row Card
                      BusinzGlossCard(
                        borderRadius: AppTokens.radiusCard,
                        glossStrength: 0.9,
                        child: Material(
                          type: MaterialType.transparency,
                          borderRadius:
                              BorderRadius.circular(AppTokens.radiusCard),
                          clipBehavior: Clip.antiAlias,
                          child: ListTile(
                            contentPadding: const EdgeInsets.symmetric(
                              horizontal: 14,
                              vertical: 6,
                            ),
                            leading: BusinzGlossIconBadge(
                              icon: Icons.picture_as_pdf_rounded,
                              iconColor: AppTokens.brandPrimary,
                              tintColor: AppTokens.pastelFor(
                                context,
                                AppTokens.pastelMint,
                              ),
                              size: 40,
                              iconSize: 21,
                              radius: 12,
                            ),
                            title: const Text(
                              'View Full Payslip',
                              style: TextStyle(
                                fontWeight: FontWeight.w800,
                                fontSize: 14.5,
                              ),
                            ),
                            subtitle: const Text(
                              'Inspect earnings, deductions & attendance breakdown',
                              style: TextStyle(fontSize: 12),
                            ),
                            trailing: const Icon(Icons.chevron_right_rounded),
                            onTap: () => _openPayslip(rec),
                          ),
                        ),
                      ),
                      const SizedBox(height: 12),
                      FilledButton.icon(
                        onPressed: _downloadingPayslip
                            ? null
                            : () => _downloadPayslipDirectly(rec),
                        icon: _downloadingPayslip
                            ? const SizedBox(
                                width: 18,
                                height: 18,
                                child: CircularProgressIndicator(
                                  strokeWidth: 2,
                                  color: Colors.white,
                                ),
                              )
                            : const Icon(Icons.download_rounded),
                        label: Text(
                          _downloadingPayslip
                              ? 'Downloading Payslip PDF…'
                              : 'Download Payslip PDF',
                        ),
                      ),
                    ],
                  ),
                );
              }

              return RefreshIndicator(
                onRefresh: () async {
                  ref.read(hrmsRepositoryProvider).invalidatePayrollCache();
                  _reload();
                  await _future;
                },
                child: ListView(
                  physics: const AlwaysScrollableScrollPhysics(),
                  padding: const EdgeInsets.fromLTRB(16, 4, 16, 48),
                  children: [
                    if (user.canViewCompanyPayroll) ...[
                      BusinzPayslipCard(
                        periodLabel: period,
                        subtitle:
                            '${records.length} Employees · $paidCount Paid',
                        statusLabel: formatInr(totalNet),
                      ),
                      const SizedBox(height: 12),
                      BusinzBentoGrid(
                        minTileHeight: 124,
                        children: [
                          BusinzKpiCard(
                            label: 'Total Net Pay',
                            value: formatInr(totalNet),
                            subtitle: '$paidCount of ${records.length} paid',
                            icon: Icons.payments_rounded,
                            pastelColor: AppTokens.pastelMint,
                            accentColor: AppTokens.success,
                          ),
                          BusinzKpiCard(
                            label: 'Gross Payroll',
                            value: formatInr(totalGross),
                            subtitle: period,
                            icon: Icons.receipt_long_rounded,
                            pastelColor: AppTokens.pastelLavender,
                            accentColor: AppTokens.cobaltAccent,
                          ),
                        ],
                      ),
                      const SizedBox(height: 10),
                      SizedBox(
                        width: double.infinity,
                        child: OutlinedButton.icon(
                          onPressed: _exportingExcel
                              ? null
                              : () => _exportExcel(records, period),
                          icon: Icon(
                            _exportingExcel
                                ? Icons.hourglass_top_rounded
                                : Icons.table_view_rounded,
                            size: 18,
                            color: const Color(0xFF15803D),
                          ),
                          label: Text(
                            _exportingExcel
                                ? 'Downloading Excel…'
                                : 'Download Payroll Excel ($period)',
                            style: const TextStyle(
                              fontWeight: FontWeight.w700,
                              color: Color(0xFF15803D),
                            ),
                          ),
                          style: OutlinedButton.styleFrom(
                            backgroundColor: const Color(0xFFF0FDF4),
                            side: const BorderSide(color: Color(0xFF16A34A)),
                            padding: const EdgeInsets.symmetric(vertical: 12),
                          ),
                        ),
                      ),
                      const SizedBox(height: 14),
                    ],
                    ...records.map((record) {
                      final name = _text(
                        record,
                        ['employeeName', 'employee_name', 'employeeId'],
                        fallback: 'Employee payslip',
                      );
                      final empCode =
                          _text(record, ['employeeId', 'employee_id']);
                      final dept = _text(record, ['department']);
                      final gross =
                          _number(record, ['grossSalary', 'gross_salary']);
                      final net = _number(record,
                          ['netSalary', 'net_salary', 'netTotal', 'net_total']);
                      final paidDays = _number(
                          record, ['totalPaidDays', 'paidDays', 'presentDays']);
                      final calDays = _number(
                          record, ['calendarDays', 'calendarDaysInMonth']);
                      final workDays = _number(record, ['workingDays']);
                      final presDays = _number(record, ['presentDays']);
                      final woDays = _number(record, ['paidWeekOffDays']);
                      final holDays = _number(record, ['paidHolidayDays']);
                      final plDays = _number(record, ['paidLeaveDays']);
                      final lopDays = _number(record, ['lopDays']);
                      final dayBreakdownParts = <String>[
                        if (workDays > 0) 'Work: ${_fmtDays(workDays)}',
                        'Pres: ${_fmtDays(presDays)}',
                        if (woDays > 0) 'WO: ${_fmtDays(woDays)}',
                        if (holDays > 0) 'Hol: ${_fmtDays(holDays)}',
                        if (plDays > 0) 'PL: ${_fmtDays(plDays)}',
                        if (lopDays > 0) 'LOP: ${_fmtDays(lopDays)}',
                      ];
                      final status =
                          _text(record, ['status'], fallback: 'Processed');
                      final isPaid = status.toLowerCase() == 'paid';

                      return Container(
                        margin: const EdgeInsets.only(bottom: 10),
                        decoration: BoxDecoration(
                          color: scheme.surface,
                          borderRadius:
                              BorderRadius.circular(AppTokens.radiusCard),
                          border: Border.all(color: scheme.outlineVariant),
                          boxShadow: AppTokens.cardShadow(context),
                        ),
                        child: Material(
                          color: Colors.transparent,
                          borderRadius:
                              BorderRadius.circular(AppTokens.radiusCard),
                          clipBehavior: Clip.antiAlias,
                          child: InkWell(
                            onTap: () => _openPayslip(record),
                            child: Padding(
                              padding: const EdgeInsets.all(14),
                              child: Column(
                                children: [
                                  Row(
                                    crossAxisAlignment:
                                        CrossAxisAlignment.start,
                                    children: [
                                      CircleAvatar(
                                        backgroundColor:
                                            scheme.primaryContainer,
                                        child: Text(
                                          initialsOf(name),
                                          style: TextStyle(
                                            fontSize: 12,
                                            fontWeight: FontWeight.w800,
                                            color: scheme.onPrimaryContainer,
                                          ),
                                        ),
                                      ),
                                      const SizedBox(width: 12),
                                      Expanded(
                                        child: Column(
                                          crossAxisAlignment:
                                              CrossAxisAlignment.start,
                                          children: [
                                            Text(
                                              name,
                                              style: const TextStyle(
                                                fontWeight: FontWeight.w800,
                                                fontSize: 15,
                                              ),
                                            ),
                                            const SizedBox(height: 2),
                                            Text(
                                              [
                                                if (empCode.isNotEmpty) empCode,
                                                if (dept.isNotEmpty) dept,
                                              ].join(' · '),
                                              style: Theme.of(context)
                                                  .textTheme
                                                  .bodySmall,
                                            ),
                                            const SizedBox(height: 6),
                                            Wrap(
                                              spacing: 8,
                                              runSpacing: 4,
                                              crossAxisAlignment:
                                                  WrapCrossAlignment.center,
                                              children: [
                                                BusinzStatusChip(status),
                                                if (calDays > 0)
                                                  Text(
                                                    '${_fmtDays(paidDays)} / ${_fmtDays(calDays)} days',
                                                    style: TextStyle(
                                                      fontSize: 12,
                                                      fontWeight:
                                                          FontWeight.w700,
                                                      color: scheme.onSurface,
                                                    ),
                                                  ),
                                              ],
                                            ),
                                            if (calDays > 0 &&
                                                dayBreakdownParts.isNotEmpty) ...[
                                              const SizedBox(height: 4),
                                              Text(
                                                dayBreakdownParts.join(' · '),
                                                maxLines: 1,
                                                overflow: TextOverflow.ellipsis,
                                                style: Theme.of(context)
                                                    .textTheme
                                                    .labelSmall,
                                              ),
                                            ],
                                          ],
                                        ),
                                      ),
                                      const SizedBox(width: 8),
                                      Column(
                                        crossAxisAlignment:
                                            CrossAxisAlignment.end,
                                        children: [
                                          Text(
                                            _money(net),
                                            style: AppTokens.kpiStyle(
                                              context,
                                              size: 16,
                                              color: scheme.primary,
                                            ),
                                          ),
                                          if (gross > 0 && gross != net)
                                            Text(
                                              'Gross ${_money(gross)}',
                                              style: Theme.of(context)
                                                  .textTheme
                                                  .labelSmall,
                                            ),
                                          const SizedBox(height: 4),
                                          Text(
                                            'View Payslip ›',
                                            style: TextStyle(
                                              fontSize: 11.5,
                                              fontWeight: FontWeight.w700,
                                              color: scheme.primary,
                                            ),
                                          ),
                                        ],
                                      ),
                                    ],
                                  ),
                                  if (canDisburse && !isPaid) ...[
                                    const SizedBox(height: 10),
                                    const Divider(height: 1),
                                    const SizedBox(height: 8),
                                    Row(
                                      mainAxisAlignment: MainAxisAlignment.end,
                                      children: [
                                        TextButton.icon(
                                          onPressed: _downloadingPayslip
                                              ? null
                                              : () => _downloadPayslipDirectly(
                                                    record,
                                                  ),
                                          icon: const Icon(
                                              Icons.download_rounded,
                                              size: 16),
                                          label: const Text('Download PDF'),
                                        ),
                                        const SizedBox(width: 8),
                                        FilledButton.tonalIcon(
                                          onPressed: () => _markPaid(record),
                                          icon: const Icon(Icons.check_rounded,
                                              size: 16),
                                          label: const Text('Mark Paid'),
                                        ),
                                      ],
                                    ),
                                  ],
                                ],
                              ),
                            ),
                          ),
                        ),
                      );
                    }),
                  ],
                ),
              );
            },
          ),
        ),
      ],
    );
  }
}

class _SummaryAmountRow extends StatelessWidget {
  const _SummaryAmountRow({
    required this.label,
    required this.amount,
    this.amountColor,
  });

  final String label;
  final String amount;
  final Color? amountColor;

  @override
  Widget build(BuildContext context) => Row(
        children: [
          Expanded(
            child: Text(
              label,
              style: Theme.of(context).textTheme.bodyMedium?.copyWith(
                    color: Theme.of(context).colorScheme.onSurfaceVariant,
                    fontWeight: FontWeight.w600,
                  ),
            ),
          ),
          Text(
            amount,
            style: TextStyle(
              fontFamily: AppTokens.fontKpi,
              fontSize: 15,
              fontWeight: FontWeight.w800,
              color: amountColor ?? Theme.of(context).colorScheme.onSurface,
              fontFeatures: const [FontFeature.tabularFigures()],
            ),
          ),
        ],
      );
}

class _PayslipView extends StatefulWidget {
  const _PayslipView({required this.data});
  final Map<String, dynamic> data;

  static Future<void> downloadAndOpenPdf(
    BuildContext context,
    Map<String, dynamic> data,
  ) async {
    try {
      final fileName = officialPayslipFileName(data);
      final pdfBytes = await buildOfficialPayslipPdfBytes(data);
      await FileShareHelper.saveToDownloads(
        fileName: fileName,
        bytes: pdfBytes,
        mimeType: 'application/pdf',
      );
      await FileShareHelper.openBytes(
        fileName: fileName,
        bytes: pdfBytes,
        mimeType: 'application/pdf',
      );
      if (context.mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Payslip PDF saved to Downloads: $fileName')),
        );
      }
    } catch (err) {
      if (context.mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text('Unable to download payslip PDF: $err'),
            backgroundColor: Theme.of(context).colorScheme.error,
          ),
        );
      }
    }
  }

  @override
  State<_PayslipView> createState() => _PayslipViewState();
}

class _PayslipViewState extends State<_PayslipView> {
  bool _downloading = false;
  bool _sharing = false;

  Map<String, dynamic> get data => widget.data;

  Future<void> _downloadPdf() async {
    if (_downloading) return;
    setState(() => _downloading = true);
    try {
      await _PayslipView.downloadAndOpenPdf(context, data);
    } finally {
      if (mounted) setState(() => _downloading = false);
    }
  }

  Future<void> _sharePdf() async {
    if (_sharing) return;
    setState(() => _sharing = true);
    try {
      final fileName = officialPayslipFileName(data);
      final pdfBytes = await buildOfficialPayslipPdfBytes(data);
      await FileShareHelper.shareBytes(
        fileName: fileName,
        bytes: pdfBytes,
        mimeType: 'application/pdf',
      );
    } catch (err) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text('Unable to share payslip PDF: $err'),
            backgroundColor: Theme.of(context).colorScheme.error,
          ),
        );
      }
    } finally {
      if (mounted) setState(() => _sharing = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final company = _map(data['company']);
    final employee = _map(data['employee']);
    final payroll = _map(data['payroll']);

    final fullName = _text(employee, ['fullName'],
        fallback: [employee['firstName'], employee['lastName']]
            .where((p) => p != null && p.toString().trim().isNotEmpty)
            .join(' '));
    final periodUpper = '${_text(payroll, [
          'monthName'
        ]).toUpperCase()} ${_text(payroll, ['year'])}';
    final status = _text(payroll, ['status'], fallback: 'Processed');
    final calDays = _number(payroll, ['calendarDays', 'calendarDaysInMonth']);
    final workingDays = _number(payroll, ['workingDays']);
    final presentDays = _number(payroll, ['presentDays']);
    final paidWeekOff = _number(payroll, ['paidWeekOffDays']);
    final paidHoliday = _number(payroll, ['paidHolidayDays']);
    final paidLeave = _number(payroll, ['paidLeaveDays']);
    final lopDays = _number(payroll, ['lopDays']);
    final totalPaidDays = _number(payroll, ['totalPaidDays', 'paidDays']);
    final otHours = _number(payroll, ['overtimeHours']) > 0
        ? _number(payroll, ['overtimeHours'])
        : _number(data, ['overtimeHours']);
    final monthlyCtc = _number(employee, ['monthlyCtc', 'monthlySalary']);
    final earningLines = _buildPayslipEarningsLines(data);
    final deductionLines = _buildPayslipDeductionsLines(data);
    final totals = _reconcilePayslipTotals(data, earningLines, deductionLines);
    final grossEarnings = totals.gross;
    final totalDeductions = totals.deductions;
    final netSalary = totals.net;

    final legalName = _text(company, ['legalName', 'companyName'],
        fallback: 'VRM STRUCTURES INDIA PRIVATE LIMITED');
    final regdAddress = _text(company, ['registeredAddress', 'address']);
    final branchAddress = _text(company, ['branchAddress']);
    final bankName = _text(employee, ['bankName']);
    final bankAccount = _text(employee, ['accountNumber']);
    final ifsc = _text(employee, ['ifscCode']);
    final bankSummary = [
      if (bankName.isNotEmpty) bankName,
      if (bankAccount.isNotEmpty) bankAccount,
      if (ifsc.isNotEmpty) '($ifsc)',
    ].join(' · ');
    final metaLine = [
      if (_text(company, ['phone']).isNotEmpty)
        'Phone: ${_text(company, ['phone'])}',
      if (_text(company, ['website']).isNotEmpty)
        'Web: ${_text(company, ['website'])}',
      if (_text(company, ['gst']).isNotEmpty) 'GST: ${_text(company, ['gst'])}',
      if (_text(company, ['registrationNumber']).isNotEmpty)
        'Reg: ${_text(company, ['registrationNumber'])}',
    ].join('  |  ');

    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 10, 16, 40),
      children: [
        // Official Company Header Card
        Card(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Expanded(
                      child: Text(
                        legalName,
                        style: const TextStyle(
                          fontSize: 16,
                          fontWeight: FontWeight.w900,
                        ),
                      ),
                    ),
                    const SizedBox(width: 8),
                    StatusPill(status),
                  ],
                ),
                const SizedBox(height: 4),
                Text(
                  'PAYSLIP FOR $periodUpper',
                  style: TextStyle(
                    fontSize: 12.5,
                    fontWeight: FontWeight.w800,
                    color: scheme.primary,
                    letterSpacing: 0.4,
                  ),
                ),
                if (regdAddress.isNotEmpty) ...[
                  const SizedBox(height: 6),
                  Text('Regd: $regdAddress',
                      style: Theme.of(context).textTheme.bodySmall),
                ],
                if (branchAddress.isNotEmpty)
                  Text('Branch: $branchAddress',
                      style: Theme.of(context).textTheme.bodySmall),
                if (metaLine.isNotEmpty) ...[
                  const SizedBox(height: 4),
                  Text(metaLine, style: Theme.of(context).textTheme.labelSmall),
                ],
              ],
            ),
          ),
        ),
        const SizedBox(height: 12),

        // Employee Details Grid Card
        _InfoCard(
          title: fullName.isEmpty ? 'Employee Details' : fullName,
          rows: {
            'Employee ID': _text(employee, ['employeeId', 'id']),
            'Department': _text(employee, ['department']),
            'Designation': _text(employee, ['designation']),
            'Date of Joining': formatDisplayDate(
                _text(employee, ['joiningDate']),
                fallback: ''),
            if (monthlyCtc > 0) 'Employee CTC': _money(monthlyCtc),
            if (bankSummary.isNotEmpty) 'Bank Account': bankSummary,
            'PAN': _text(employee, ['panNumber']),
            'UAN': _text(employee, ['uanNumber']),
            'Working Days': _fmtDays(workingDays),
            'Paid Days': calDays > 0
                ? '${_fmtDays(totalPaidDays)} / ${_fmtDays(calDays)}'
                : _fmtDays(totalPaidDays),
            if (otHours > 0) 'Approved OT Hours': '${_fmtDays(otHours)} hrs',
            'Payroll Month':
                '${_text(payroll, ['monthName'])} ${_text(payroll, ['year'])}',
            'Payment Status': status,
          },
        ),
        const SizedBox(height: 12),

        // Calendar Attendance Breakdown Card
        Card(
          child: Padding(
            padding: const EdgeInsets.all(14),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  'Attendance Summary',
                  style: Theme.of(context)
                      .textTheme
                      .titleSmall
                      ?.copyWith(fontWeight: FontWeight.w800),
                ),
                const SizedBox(height: 10),
                Wrap(
                  spacing: 8,
                  runSpacing: 8,
                  children: [
                    if (calDays > 0)
                      _AttendanceChip('Calendar Days', _fmtDays(calDays)),
                    _AttendanceChip('Working Days', _fmtDays(workingDays)),
                    _AttendanceChip('Present Days', _fmtDays(presentDays)),
                    _AttendanceChip('Paid Week Off', _fmtDays(paidWeekOff)),
                    _AttendanceChip('Paid Holiday', _fmtDays(paidHoliday)),
                    _AttendanceChip('Paid Leave', _fmtDays(paidLeave)),
                    _AttendanceChip(
                      'LOP Days',
                      _fmtDays(lopDays),
                      valueColor: lopDays > 0 ? AppTokens.danger : null,
                    ),
                    _AttendanceChip(
                      'Total Paid Days',
                      _fmtDays(totalPaidDays),
                      valueColor: scheme.primary,
                    ),
                  ],
                ),
              ],
            ),
          ),
        ),
        const SizedBox(height: 12),

        // Itemized Earnings Card
        _BreakdownCard(
          title: 'Earnings',
          items: earningLines,
          totalLabel: 'Gross Earnings',
          totalAmount: grossEarnings,
          accentColor: scheme.primary,
        ),
        const SizedBox(height: 12),

        // Itemized Deductions Card
        _BreakdownCard(
          title: 'Deductions',
          items: deductionLines,
          totalLabel: 'Total Deductions',
          totalAmount: totalDeductions,
          accentColor: AppTokens.danger,
        ),
        const SizedBox(height: 14),

        // NET PAY Banner
        Container(
          padding: const EdgeInsets.all(18),
          decoration: BoxDecoration(
            color: scheme.primaryContainer,
            borderRadius: BorderRadius.circular(AppTokens.radiusCard),
            border: Border.all(color: scheme.primary.withValues(alpha: 0.3)),
          ),
          child: Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      'NET PAY',
                      style: TextStyle(
                        fontSize: 12,
                        fontWeight: FontWeight.w900,
                        letterSpacing: 0.8,
                        color: scheme.onPrimaryContainer,
                      ),
                    ),
                    const SizedBox(height: 2),
                    Text(
                      IndianAmountWords.format(netSalary),
                      style: Theme.of(context).textTheme.bodySmall,
                    ),
                  ],
                ),
              ),
              const SizedBox(width: 12),
              Text(
                _money(netSalary),
                style: TextStyle(
                  fontSize: 22,
                  fontWeight: FontWeight.w900,
                  color: scheme.primary,
                  fontFeatures: const [FontFeature.tabularFigures()],
                ),
              ),
            ],
          ),
        ),
        const SizedBox(height: 16),
        Row(
          children: [
            Expanded(
              flex: 3,
              child: FilledButton.icon(
                onPressed: _downloading ? null : _downloadPdf,
                icon: _downloading
                    ? const SizedBox(
                        width: 18,
                        height: 18,
                        child: CircularProgressIndicator(
                          strokeWidth: 2,
                          color: Colors.white,
                        ),
                      )
                    : const Icon(Icons.download_rounded),
                label: Text(_downloading ? 'Downloading…' : 'Download PDF'),
              ),
            ),
            const SizedBox(width: 10),
            Expanded(
              flex: 2,
              child: OutlinedButton.icon(
                onPressed: _sharing ? null : _sharePdf,
                icon: _sharing
                    ? const SizedBox(
                        width: 16,
                        height: 16,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      )
                    : const Icon(Icons.share_rounded, size: 18),
                label: const Text('Share'),
              ),
            ),
          ],
        ),
      ],
    );
  }
}

/// Builds a clean filename matching Web HRMS (`Payslip_Ahilesh_K_December_2026.pdf`).
String officialPayslipFileName(Map<String, dynamic> data) {
  final payroll = _map(data['payroll']);
  final employee = _map(data['employee']);
  final fullName = _text(employee, ['fullName'],
      fallback: [employee['firstName'], employee['lastName']]
          .where((p) => p != null && p.toString().trim().isNotEmpty)
          .join(' '));
  final employeeId = _text(employee, ['employeeId', 'id'], fallback: 'employee');
  final rawOwner = fullName.isNotEmpty ? fullName : employeeId;
  final safeOwner = rawOwner
      .trim()
      .replaceAll(RegExp(r'[^A-Za-z0-9_-]+'), '_')
      .replaceAll(RegExp(r'^_+|_+$'), '');
  final monthName = _text(payroll, ['monthName'], fallback: 'Payslip')
      .replaceAll(RegExp(r'[^A-Za-z0-9_-]+'), '_');
  final year = _text(payroll, ['year'])
      .replaceAll(RegExp(r'[^A-Za-z0-9_-]+'), '_');
  final period = year.isNotEmpty ? '${monthName}_$year' : monthName;
  return 'Payslip_${safeOwner.isNotEmpty ? safeOwner : 'Employee'}_$period.pdf';
}

/// Mirrors Web `CompanyDocumentParts.tsx` `formatAddressSpacing`.
String _formatWebAddressSpacing(String raw) {
  if (raw.trim().isEmpty) return '';
  return raw
      .replaceAllMapped(RegExp(r',([^\s])'), (m) => ', ${m.group(1)}')
      .replaceAll(RegExp(r'Nagappa\s+I\s+ndustialn', caseSensitive: false),
          'Nagappa Industrial')
      .replaceAll(RegExp(r'ndustialn', caseSensitive: false), 'Industrial')
      .replaceAll(RegExp(r'Industialn', caseSensitive: false), 'Industrial')
      .replaceAll(RegExp(r'\s+'), ' ')
      .trim();
}

String _stripWebsiteProtocol(String url) =>
    url.trim().replaceFirst(RegExp(r'^https?://', caseSensitive: false), '').replaceFirst(RegExp(r'/$'), '');

String _pdfSafeText(String raw, {bool unicodeFont = false}) {
  final normalizedSpaces = raw.replaceAll('\u00A0', ' ');
  if (unicodeFont) return normalizedSpaces;
  return normalizedSpaces
      .replaceAll('₹', 'INR ')
      .replaceAll('—', '-')
      .replaceAll('–', '-')
      .replaceAll('’', "'")
      .replaceAll('‘', "'")
      .replaceAll('“', '"')
      .replaceAll('”', '"')
      .replaceAll('•', '|')
      .replaceAll('·', '|')
      .replaceAll(RegExp(r'[^\x20-\x7E\n\r\t]'), ' ');
}

({pw.Font base, pw.Font medium, pw.Font bold, pw.Font extraBold, bool hasUnicode})?
    _cachedPdfFonts;

Future<
    ({
      pw.Font base,
      pw.Font medium,
      pw.Font bold,
      pw.Font extraBold,
      bool hasUnicode,
    })> _loadPayslipPdfFonts() async {
  if (_cachedPdfFonts != null) return _cachedPdfFonts!;
  try {
    final b400 = await rootBundle.load('assets/fonts/PlusJakartaSans-400.ttf');
    final b600 = await rootBundle.load('assets/fonts/PlusJakartaSans-600.ttf');
    final b700 = await rootBundle.load('assets/fonts/PlusJakartaSans-700.ttf');
    final b800 = await rootBundle.load('assets/fonts/PlusJakartaSans-800.ttf');
    if (b400.lengthInBytes < 100 ||
        b600.lengthInBytes < 100 ||
        b700.lengthInBytes < 100 ||
        b800.lengthInBytes < 100) {
      throw StateError(
        'Empty font asset bytes: '
        '${b400.lengthInBytes}/${b600.lengthInBytes}/${b700.lengthInBytes}/${b800.lengthInBytes}',
      );
    }
    ByteData copyAligned(ByteData bd) {
      final copy = Uint8List.fromList(
        bd.buffer.asUint8List(bd.offsetInBytes, bd.lengthInBytes),
      );
      return ByteData.sublistView(copy);
    }

    final fonts = (
      base: pw.Font.ttf(copyAligned(b400)),
      medium: pw.Font.ttf(copyAligned(b600)),
      bold: pw.Font.ttf(copyAligned(b700)),
      extraBold: pw.Font.ttf(copyAligned(b800)),
      hasUnicode: true,
    );
    _cachedPdfFonts = fonts;
    return fonts;
  } catch (err) {
    debugPrint('[PayslipPDF] TTF font load fallback: $err');
    final fallback = (
      base: pw.Font.helvetica(),
      medium: pw.Font.helvetica(),
      bold: pw.Font.helveticaBold(),
      extraBold: pw.Font.helveticaBold(),
      hasUnicode: false,
    );
    return fallback;
  }
}

bool _isPngOrJpegBytes(Uint8List bytes) {
  if (bytes.length < 4) return false;
  // PNG: 89 50 4E 47
  if (bytes[0] == 0x89 &&
      bytes[1] == 0x50 &&
      bytes[2] == 0x4E &&
      bytes[3] == 0x47) {
    return true;
  }
  // JPEG: FF D8 FF
  if (bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF) {
    return true;
  }
  return false;
}

/// Decodes `data:image/...;base64,...` or `https://...` image URLs (including
/// WebP company stamps!) into PDF-compatible PNG/JPEG `pw.MemoryImage`.
Future<pw.MemoryImage?> _loadPdfImage(String rawUrl) async {
  final trimmed = rawUrl.trim();
  if (trimmed.isEmpty) return null;

  Uint8List? rawBytes;
  try {
    if (trimmed.startsWith('data:image/')) {
      final comma = trimmed.indexOf(',');
      if (comma <= 0 || comma >= trimmed.length - 1) return null;
      rawBytes = base64Decode(trimmed.substring(comma + 1).trim());
    } else if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
      final resp = await http
          .get(Uri.parse(trimmed))
          .timeout(const Duration(seconds: 4));
      if (resp.statusCode >= 200 &&
          resp.statusCode < 300 &&
          resp.bodyBytes.isNotEmpty) {
        rawBytes = resp.bodyBytes;
      }
    }
  } catch (_) {
    return null;
  }

  if (rawBytes == null || rawBytes.isEmpty) return null;

  // PNG & JPEG are directly supported by dart_pdf.
  if (_isPngOrJpegBytes(rawBytes)) {
    try {
      return pw.MemoryImage(rawBytes);
    } catch (_) {
      // Fall through to Flutter codec re-encoding.
    }
  }

  // Transcode WebP / GIF / BMP (e.g., Web's `stampImageUrl` data:image/webp) to PNG via dart:ui.
  try {
    final codec = await ui.instantiateImageCodec(rawBytes);
    final frame = await codec.getNextFrame();
    final pngData =
        await frame.image.toByteData(format: ui.ImageByteFormat.png);
    frame.image.dispose();
    codec.dispose();
    if (pngData != null && pngData.lengthInBytes > 0) {
      return pw.MemoryImage(pngData.buffer.asUint8List());
    }
  } catch (_) {
    return null;
  }
  return null;
}

List<_SlipLineItem> _buildPayslipEarningsLines(Map<String, dynamic> data) {
  final rawBreakdown = data['earningsBreakdown'];
  if (rawBreakdown is List && rawBreakdown.isNotEmpty) {
    return rawBreakdown
        .whereType<Map>()
        .map((m) => _SlipLineItem(
              name: (m['name'] ?? m['label'] ?? 'Earning').toString(),
              description: (m['description'] ?? '').toString(),
              amount: double.tryParse('${m['amount'] ?? 0}') ?? 0,
            ))
        .toList(growable: false);
  }
  final e = _map(data['earnings']);
  final items = <_SlipLineItem>[];
  void addIf(String label, List<String> keys) {
    final v = _number(e, keys);
    if (v > 0) {
      items.add(_SlipLineItem(name: label, description: '', amount: v));
    }
  }

  addIf('BASIC SALARY', ['basicSalary', 'basic_salary']);
  addIf('House Rent Allowance', ['hra', 'allowances']);
  addIf('Dearness Allowance', ['da']);
  addIf('Conveyance', ['conveyance']);
  addIf('Attendance Bonus', ['attendanceBonus']);
  addIf('Rewards / Incentives', ['rewardEarnings']);
  addIf('Overtime Pay', ['overtimeAmount', 'ot_variable_amount']);
  addIf('Bonus', ['bonus']);
  addIf('Incentive', ['incentive']);
  addIf('Other Earnings', ['otherEarnings']);
  return items;
}

List<_SlipLineItem> _buildPayslipDeductionsLines(Map<String, dynamic> data) {
  final rawBreakdown = data['deductionsBreakdown'];
  final items = <_SlipLineItem>[];
  if (rawBreakdown is List && rawBreakdown.isNotEmpty) {
    for (final raw in rawBreakdown.whereType<Map>()) {
      items.add(_SlipLineItem(
        name: (raw['name'] ?? raw['label'] ?? 'Deduction').toString(),
        description: (raw['description'] ?? '').toString(),
        amount: double.tryParse('${raw['amount'] ?? 0}') ?? 0,
      ));
    }
  }
  final d = _map(data['deductions']);
  final payroll = _map(data['payroll']);
  final employee = _map(data['employee']);
  final dynamic rawWithPf = payroll['withPf'] ?? employee['withPf'];
  final pfRegex = RegExp(r'provident|epf|\berf\b|\bpf\b', caseSensitive: false);
  final esiRegex = RegExp(r'insurance|esic|\besi\b', caseSensitive: false);

  bool hasAny(List<String> needles) => items.any((i) {
        final lower = i.name.toLowerCase();
        return needles.any(lower.contains);
      });
  void addMissing(String label, List<String> keys, List<String> needles) {
    final v = _number(d, keys);
    if (v > 0 && !hasAny(needles)) {
      items.add(_SlipLineItem(name: label, description: '', amount: v));
    }
  }

  final pfAmt = _number(d, ['pf', 'epfDeduction']);
  final esiAmt = _number(d, ['esic', 'esiDeduction']);
  final hasPf = items.any((i) => pfRegex.hasMatch(i.name));
  final hasEsi = items.any((i) => esiRegex.hasMatch(i.name));

  final isWithoutPf = rawWithPf == false ||
      (rawWithPf == null && pfAmt == 0 && esiAmt == 0 && !hasPf && !hasEsi);

  if (!isWithoutPf) {
    if (!hasPf && pfAmt > 0) {
      items.add(_SlipLineItem(
        name: 'EPF Employee Contribution',
        description: 'As per Payroll Settings PF formula',
        amount: pfAmt,
      ));
    }
    if (!hasEsi && esiAmt > 0) {
      items.add(_SlipLineItem(
        name: 'ESIC Employee Contribution',
        description: 'As per Payroll Settings ESIC formula',
        amount: esiAmt,
      ));
    }
  } else {
    if (!hasPf) {
      items.add(const _SlipLineItem(
        name: 'EPF Employee Contribution',
        description: 'Exempt (Without PF/ESIC Scheme — Employee Profile)',
        amount: 0,
      ));
    }
    if (!hasEsi) {
      items.add(const _SlipLineItem(
        name: 'ESIC Contribution',
        description: 'Exempt (Without PF/ESIC Scheme — Employee Profile)',
        amount: 0,
      ));
    }
  }

  addMissing(
    'Professional Tax',
    ['professionalTax'],
    const ['professional tax', 'pt'],
  );
  addMissing(
    'Late Attendance Deduction',
    ['lateAttendanceDeduction'],
    const ['late'],
  );
  addMissing(
    'Advance / Loan Recovery',
    ['advanceRecovery', 'loanRecovery'],
    const ['advance', 'loan'],
  );
  addMissing('Other Deductions', ['otherDeductions'], const ['other']);

  final seen = <String>{};
  final unique = <_SlipLineItem>[];
  for (final item in items) {
    final key = pfRegex.hasMatch(item.name)
        ? 'PF_STATUTORY'
        : esiRegex.hasMatch(item.name)
            ? 'ESI_STATUTORY'
            : item.name.trim().toLowerCase();
    if (seen.add(key)) {
      unique.add(item);
    }
  }
  return unique;
}

({double gross, double deductions, double net}) _reconcilePayslipTotals(
  Map<String, dynamic> data,
  List<_SlipLineItem> earningLines,
  List<_SlipLineItem> deductionLines,
) {
  final earnings = _map(data['earnings']);
  final deductions = _map(data['deductions']);
  final sumEarnings = earningLines.fold<double>(0.0, (s, l) => s + l.amount);
  final rawGross = _number(earnings, ['grossSalary', 'gross_salary']);
  final gross = ((sumEarnings > 0 ? sumEarnings : rawGross) * 100).round() / 100;

  final sumDeds = deductionLines.fold<double>(0.0, (s, l) => s + l.amount);
  final rawDeds =
      _number(deductions, ['totalDeductions', 'total_deductions']);
  final totalDed = (((sumDeds > 0 ? sumDeds : rawDeds)) * 100).round() / 100;

  final net =
      (((gross - totalDed).clamp(0.0, double.infinity)) * 100).round() / 100;
  return (gross: gross, deductions: totalDed, net: net);
}

/// Generates an official A4 PDF document matching Web HRMS (`PayrollManagement.tsx` +
/// `CompanyDocumentParts.tsx`) 1:1 — including PlusJakartaSans typography with real `₹`,
/// company logo, formatted addresses, 2-column employee grid, 4-column attendance strip,
/// unified 4-column Earnings/Deductions table, emerald NET PAY section, Authorized
/// Signature + Company Stamp (including WebP), and official legal footer.
Future<Uint8List> buildOfficialPayslipPdfBytes(Map<String, dynamic> data) async {
  final company = _map(data['company']);
  final employee = _map(data['employee']);
  final payroll = _map(data['payroll']);
  final earningLines = _buildPayslipEarningsLines(data);
  final deductionLines = _buildPayslipDeductionsLines(data);
  final totals = _reconcilePayslipTotals(data, earningLines, deductionLines);

  final fontsAndImages = await Future.wait<dynamic>([
    _loadPayslipPdfFonts(),
    _loadPdfImage(_text(company, ['logoUrl'])),
    _loadPdfImage(_text(company, ['signatureImageUrl'])),
    _loadPdfImage(_text(company, ['stampImageUrl'])),
  ]);

  final fonts = fontsAndImages[0] as ({
    pw.Font base,
    pw.Font medium,
    pw.Font bold,
    pw.Font extraBold,
    bool hasUnicode,
  });
  final logoImage = fontsAndImages[1] as pw.MemoryImage?;
  final signatureImage = fontsAndImages[2] as pw.MemoryImage?;
  final stampImage = fontsAndImages[3] as pw.MemoryImage?;
  final u = fonts.hasUnicode;

  String safe(String text) => _pdfSafeText(text, unicodeFont: u);
  String fmtMoney(double value) => u
      ? _pdfSafeText(
          NumberFormat.currency(locale: 'en_IN', symbol: '₹', decimalDigits: 2)
              .format(value),
          unicodeFont: true,
        )
      : _pdfMoney(value);

  const colorTeal = PdfColor.fromInt(0xFF0E7490);
  const colorSlate900 = PdfColor.fromInt(0xFF0F172A);
  const colorSlate700 = PdfColor.fromInt(0xFF334155);
  const colorSlate600 = PdfColor.fromInt(0xFF475569);
  const colorSlate500 = PdfColor.fromInt(0xFF64748B);
  const colorSlate400 = PdfColor.fromInt(0xFF94A3B8);
  const colorSlate300 = PdfColor.fromInt(0xFFCBD5E1);
  const colorSlate200 = PdfColor.fromInt(0xFFE2E8F0);
  const colorSlate100 = PdfColor.fromInt(0xFFF1F5F9);
  const colorSlate50 = PdfColor.fromInt(0xFFF8FAFC);
  const colorGreen = PdfColor.fromInt(0xFF15803D);
  const colorEmerald = PdfColor.fromInt(0xFF047857);
  const colorCrimson = PdfColor.fromInt(0xFFBE123C);
  const colorRed = PdfColor.fromInt(0xFFDC2626);

  final employeeName = _text(employee, ['fullName'],
      fallback: [employee['firstName'], employee['lastName']]
          .where((p) => p != null && p.toString().trim().isNotEmpty)
          .join(' '));
  final companyName = _text(
    company,
    ['companyName', 'legalName'],
    fallback: 'VRM STRUCTURES INDIA PRIVATE LIMITED',
  );
  final legalName = _text(
    company,
    ['legalName', 'companyName'],
    fallback: companyName,
  );
  final regdAddress =
      _formatWebAddressSpacing(_text(company, ['registeredAddress', 'address']));
  final branchAddress = _formatWebAddressSpacing(_text(company, ['branchAddress']));
  final phone = _text(company, ['phone']);
  final email = _text(company, ['email']);
  final website = _stripWebsiteProtocol(_text(company, ['website']));
  final gst = _text(company, ['gst']);
  final cin = _text(company, ['cin']);
  final regNo = _text(company, ['registrationNumber']);

  final monthName = _text(payroll, ['monthName']);
  final yearStr = _text(payroll, ['year']);
  final monthLabel = '$monthName $yearStr'.trim();
  final status = _text(payroll, ['status'], fallback: 'Processed');
  final isAccentStatus = status.toLowerCase() == 'paid' ||
      status.toLowerCase() == 'processed' ||
      status.toLowerCase() == 'approved';

  final calDays = _number(payroll, ['calendarDays', 'calendarDaysInMonth']);
  final workingDays = _number(payroll, ['workingDays']);
  final presentDays = _number(payroll, ['presentDays']);
  final paidWeekOff = _number(payroll, ['paidWeekOffDays']);
  final paidHoliday = _number(payroll, ['paidHolidayDays']);
  final paidLeave = _number(payroll, ['paidLeaveDays']);
  final lopDays = _number(payroll, ['lopDays']);
  final totalPaidDays = _number(payroll, ['totalPaidDays', 'paidDays']);
  final otHours = _number(payroll, ['overtimeHours']) > 0
      ? _number(payroll, ['overtimeHours'])
      : _number(data, ['overtimeHours']);
  final monthlyCtc = _number(employee, ['monthlyCtc', 'monthlySalary']);
  final joiningFormatted = formatDisplayDate(
    _text(employee, ['joiningDate']),
    fallback: u ? '—' : '-',
  );

  final sigName = _text(
    company,
    ['authorizedSignatoryName', 'ownerName'],
    fallback: 'Authorized Signatory',
  );
  final sigRole = _text(company, ['authorizedSignatoryDesignation']);
  final showRoleLine =
      sigRole.isNotEmpty && sigRole.toLowerCase() != sigName.toLowerCase();

  final metaItems = <String>[
    if (phone.isNotEmpty) 'Phone: $phone',
    if (email.isNotEmpty) 'Email: $email',
    if (website.isNotEmpty) 'Web: $website',
    if (gst.isNotEmpty) 'GST: $gst',
    if (cin.isNotEmpty) 'CIN: $cin',
    if (regNo.isNotEmpty) 'Reg: $regNo',
  ];

  // Exact Web EmployeeDetailsGrid rows (PayrollManagement.tsx:1995-2010)
  final empDetailRows = <(String, String)>[
    ('Employee Name', employeeName),
    ('Employee ID', _text(employee, ['employeeId', 'id'])),
    ('Department', _text(employee, ['department'])),
    ('Designation', _text(employee, ['designation'])),
    ('Date of Joining', joiningFormatted),
    ('Employee CTC', monthlyCtc > 0 ? fmtMoney(monthlyCtc) : (u ? '—' : '-')),
    if (_text(employee, ['accountNumber']).isNotEmpty)
      ('Bank Account', _text(employee, ['accountNumber'])),
    if (_text(employee, ['panNumber']).isNotEmpty)
      ('PAN', _text(employee, ['panNumber'])),
    if (_text(employee, ['uanNumber']).isNotEmpty)
      ('UAN', _text(employee, ['uanNumber'])),
    ('Working Days', _fmtDays(workingDays)),
    (
      'Paid Days',
      calDays > 0
          ? '${_fmtDays(totalPaidDays)} / ${_fmtDays(calDays)}'
          : _fmtDays(totalPaidDays),
    ),
    if (otHours > 0) ('Approved OT Hours', '${_fmtDays(otHours)} hrs'),
    ('Payroll Month', monthLabel),
    ('Payment Status', status),
  ].where((r) => r.$2.trim().isNotEmpty).toList(growable: false);

  // Exact Web 4-column side-by-side table row count (CompanyDocumentParts.tsx:334)
  final tableRowCount =
      [earningLines.length, deductionLines.length, 1].reduce((a, b) => a > b ? a : b);

  pw.Widget detailCell(String label, String value, {PdfColor valueColor = colorSlate900, pw.Font? valueFont}) =>
      pw.RichText(
        text: pw.TextSpan(
          children: [
            pw.TextSpan(
              text: safe('$label: '),
              style: pw.TextStyle(
                font: fonts.bold,
                fontSize: 8.4,
                color: colorSlate500,
              ),
            ),
            pw.TextSpan(
              text: safe(value),
              style: pw.TextStyle(
                font: valueFont ?? fonts.medium,
                fontSize: 8.4,
                color: valueColor,
              ),
            ),
          ],
        ),
      );

  pw.Widget lineLabelCell(_SlipLineItem line) => pw.Column(
        crossAxisAlignment: pw.CrossAxisAlignment.start,
        children: [
          pw.Text(
            safe(line.name),
            style: pw.TextStyle(
              font: fonts.base,
              fontSize: 8.6,
              color: colorSlate900,
            ),
          ),
          if (line.description.trim().isNotEmpty)
            pw.Padding(
              padding: const pw.EdgeInsets.only(top: 1.5),
              child: pw.Text(
                safe(line.description),
                style: pw.TextStyle(
                  font: fonts.base,
                  fontSize: 7.2,
                  color: colorSlate500,
                ),
              ),
            ),
        ],
      );

  final document = pw.Document(
    title: 'Official Employee Payslip - $monthLabel',
    author: companyName,
    theme: pw.ThemeData.withFont(
      base: fonts.base,
      bold: fonts.bold,
    ),
  );

  document.addPage(
    pw.MultiPage(
      pageFormat: PdfPageFormat.a4,
      margin: const pw.EdgeInsets.symmetric(horizontal: 28, vertical: 24),
      build: (_) => [
        // 1. CompanyHeader (exact mirror of CompanyDocumentParts.tsx:124-245)
        pw.Container(
          padding: const pw.EdgeInsets.only(bottom: 10),
          margin: const pw.EdgeInsets.only(bottom: 10),
          decoration: const pw.BoxDecoration(
            border: pw.Border(
              bottom: pw.BorderSide(color: colorTeal, width: 1.8),
            ),
          ),
          child: pw.Column(
            crossAxisAlignment: pw.CrossAxisAlignment.start,
            children: [
              // Top bar: Logo left, Title + Status right
              pw.Row(
                mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
                crossAxisAlignment: pw.CrossAxisAlignment.center,
                children: [
                  if (logoImage != null)
                    pw.Container(
                      constraints: const pw.BoxConstraints(
                        maxWidth: 165,
                        maxHeight: 46,
                      ),
                      child: pw.Image(logoImage, fit: pw.BoxFit.contain),
                    )
                  else
                    pw.SizedBox(width: 1),
                  pw.Column(
                    crossAxisAlignment: pw.CrossAxisAlignment.end,
                    children: [
                      pw.Text(
                        safe('PAYSLIP FOR ${monthLabel.toUpperCase()}'),
                        style: pw.TextStyle(
                          font: fonts.extraBold,
                          fontSize: 12.2,
                          color: colorTeal,
                          letterSpacing: 0.4,
                        ),
                      ),
                      pw.SizedBox(height: 3),
                      pw.RichText(
                        text: pw.TextSpan(
                          children: [
                            pw.TextSpan(
                              text: 'Status: ',
                              style: pw.TextStyle(
                                font: fonts.bold,
                                fontSize: 8.8,
                                color: colorSlate700,
                              ),
                            ),
                            pw.TextSpan(
                              text: safe(status),
                              style: pw.TextStyle(
                                font: fonts.bold,
                                fontSize: 8.8,
                                color: isAccentStatus ? colorTeal : colorSlate600,
                              ),
                            ),
                          ],
                        ),
                      ),
                    ],
                  ),
                ],
              ),
              pw.SizedBox(height: 8),
              // Full-width Company Name & Address details
              pw.Text(
                safe(companyName),
                style: pw.TextStyle(
                  font: fonts.extraBold,
                  fontSize: 13.0,
                  color: colorSlate900,
                ),
              ),
              if (regdAddress.isNotEmpty) ...[
                pw.SizedBox(height: 3),
                pw.RichText(
                  text: pw.TextSpan(
                    children: [
                      pw.TextSpan(
                        text: 'Regd: ',
                        style: pw.TextStyle(
                          font: fonts.bold,
                          fontSize: 8.2,
                          color: colorSlate700,
                        ),
                      ),
                      pw.TextSpan(
                        text: safe(regdAddress),
                        style: pw.TextStyle(
                          font: fonts.base,
                          fontSize: 8.2,
                          color: colorSlate500,
                        ),
                      ),
                    ],
                  ),
                ),
              ],
              if (branchAddress.isNotEmpty) ...[
                pw.SizedBox(height: 2),
                pw.RichText(
                  text: pw.TextSpan(
                    children: [
                      pw.TextSpan(
                        text: 'Branch: ',
                        style: pw.TextStyle(
                          font: fonts.bold,
                          fontSize: 8.2,
                          color: colorSlate700,
                        ),
                      ),
                      pw.TextSpan(
                        text: safe(branchAddress),
                        style: pw.TextStyle(
                          font: fonts.base,
                          fontSize: 8.2,
                          color: colorSlate500,
                        ),
                      ),
                    ],
                  ),
                ),
              ],
              if (metaItems.isNotEmpty) ...[
                pw.SizedBox(height: 3),
                pw.Wrap(
                  spacing: 8,
                  runSpacing: 2,
                  children: [
                    for (var i = 0; i < metaItems.length; i++)
                      pw.RichText(
                        text: pw.TextSpan(
                          children: [
                            if (i > 0)
                              pw.TextSpan(
                                text: '|  ',
                                style: pw.TextStyle(
                                  font: fonts.base,
                                  fontSize: 8.0,
                                  color: colorSlate300,
                                ),
                              ),
                            pw.TextSpan(
                              text: safe(metaItems[i]),
                              style: pw.TextStyle(
                                font: fonts.base,
                                fontSize: 8.0,
                                color: colorSlate500,
                              ),
                            ),
                          ],
                        ),
                      ),
                  ],
                ),
              ],
            ],
          ),
        ),

        // 2. EmployeeDetailsGrid (exact mirror of CompanyDocumentParts.tsx:249-272)
        pw.Container(
          padding: const pw.EdgeInsets.symmetric(horizontal: 12, vertical: 9),
          margin: const pw.EdgeInsets.only(bottom: 10),
          decoration: pw.BoxDecoration(
            color: colorSlate50,
            border: pw.Border.all(color: colorSlate200, width: 0.8),
            borderRadius: const pw.BorderRadius.all(pw.Radius.circular(7)),
          ),
          child: pw.Table(
            columnWidths: const {
              0: pw.FlexColumnWidth(1),
              1: pw.FlexColumnWidth(1),
            },
            children: [
              for (var i = 0; i < empDetailRows.length; i += 2)
                pw.TableRow(
                  children: [
                    pw.Padding(
                      padding: const pw.EdgeInsets.symmetric(
                        vertical: 2.5,
                        horizontal: 4,
                      ),
                      child: detailCell(
                        empDetailRows[i].$1,
                        empDetailRows[i].$2,
                      ),
                    ),
                    pw.Padding(
                      padding: const pw.EdgeInsets.symmetric(
                        vertical: 2.5,
                        horizontal: 4,
                      ),
                      child: i + 1 < empDetailRows.length
                          ? detailCell(
                              empDetailRows[i + 1].$1,
                              empDetailRows[i + 1].$2,
                            )
                          : pw.SizedBox(),
                    ),
                  ],
                ),
            ],
          ),
        ),

        // 3. Attendance & Calendar Day Breakdown Strip (PayrollManagement.tsx:2014-2061)
        pw.Container(
          padding: const pw.EdgeInsets.symmetric(horizontal: 12, vertical: 8),
          margin: const pw.EdgeInsets.only(bottom: 10),
          decoration: pw.BoxDecoration(
            color: colorSlate50,
            border: pw.Border.all(color: colorSlate200, width: 0.8),
            borderRadius: const pw.BorderRadius.all(pw.Radius.circular(7)),
          ),
          child: pw.Table(
            columnWidths: const {
              0: pw.FlexColumnWidth(1),
              1: pw.FlexColumnWidth(1),
              2: pw.FlexColumnWidth(1),
              3: pw.FlexColumnWidth(1),
            },
            children: [
              pw.TableRow(
                children: [
                  pw.Padding(
                    padding: const pw.EdgeInsets.symmetric(vertical: 2.5),
                    child: detailCell('Calendar Days', _fmtDays(calDays),
                        valueFont: fonts.bold),
                  ),
                  pw.Padding(
                    padding: const pw.EdgeInsets.symmetric(vertical: 2.5),
                    child: detailCell('Working Days', _fmtDays(workingDays),
                        valueFont: fonts.bold),
                  ),
                  pw.Padding(
                    padding: const pw.EdgeInsets.symmetric(vertical: 2.5),
                    child: detailCell('Present Days', _fmtDays(presentDays),
                        valueFont: fonts.bold),
                  ),
                  pw.Padding(
                    padding: const pw.EdgeInsets.symmetric(vertical: 2.5),
                    child: detailCell('Paid Week Off', _fmtDays(paidWeekOff),
                        valueColor: colorTeal, valueFont: fonts.bold),
                  ),
                ],
              ),
              pw.TableRow(
                children: [
                  pw.Padding(
                    padding: const pw.EdgeInsets.symmetric(vertical: 2.5),
                    child: detailCell('Paid Holiday', _fmtDays(paidHoliday),
                        valueColor: colorTeal, valueFont: fonts.bold),
                  ),
                  pw.Padding(
                    padding: const pw.EdgeInsets.symmetric(vertical: 2.5),
                    child: detailCell('Paid Leave', _fmtDays(paidLeave),
                        valueColor: colorGreen, valueFont: fonts.bold),
                  ),
                  pw.Padding(
                    padding: const pw.EdgeInsets.symmetric(vertical: 2.5),
                    child: detailCell(
                      'LOP Days',
                      _fmtDays(lopDays),
                      valueColor: lopDays > 0 ? colorRed : colorSlate900,
                      valueFont: fonts.bold,
                    ),
                  ),
                  pw.Padding(
                    padding: const pw.EdgeInsets.symmetric(vertical: 2.5),
                    child: detailCell(
                      'Total Paid Days',
                      _fmtDays(totalPaidDays),
                      valueColor: colorTeal,
                      valueFont: fonts.extraBold,
                    ),
                  ),
                ],
              ),
            ],
          ),
        ),

        // 4. Unified 4-Column DynamicAmountTable (CompanyDocumentParts.tsx:338-371)
        pw.Table(
          border: pw.TableBorder.all(color: colorSlate200, width: 0.7),
          columnWidths: const {
            0: pw.FlexColumnWidth(33),
            1: pw.FlexColumnWidth(17),
            2: pw.FlexColumnWidth(33),
            3: pw.FlexColumnWidth(17),
          },
          children: [
            // Header row
            pw.TableRow(
              decoration: const pw.BoxDecoration(color: colorSlate100),
              children: [
                pw.Padding(
                  padding: const pw.EdgeInsets.symmetric(
                      horizontal: 8, vertical: 6.5),
                  child: pw.Text('Earnings',
                      style: pw.TextStyle(
                          font: fonts.bold,
                          fontSize: 8.8,
                          color: colorSlate900)),
                ),
                pw.Padding(
                  padding: const pw.EdgeInsets.symmetric(
                      horizontal: 8, vertical: 6.5),
                  child: pw.Text('Amount',
                      textAlign: pw.TextAlign.right,
                      style: pw.TextStyle(
                          font: fonts.bold,
                          fontSize: 8.8,
                          color: colorSlate900)),
                ),
                pw.Padding(
                  padding: const pw.EdgeInsets.symmetric(
                      horizontal: 8, vertical: 6.5),
                  child: pw.Text('Deductions',
                      style: pw.TextStyle(
                          font: fonts.bold,
                          fontSize: 8.8,
                          color: colorSlate900)),
                ),
                pw.Padding(
                  padding: const pw.EdgeInsets.symmetric(
                      horizontal: 8, vertical: 6.5),
                  child: pw.Text('Amount',
                      textAlign: pw.TextAlign.right,
                      style: pw.TextStyle(
                          font: fonts.bold,
                          fontSize: 8.8,
                          color: colorSlate900)),
                ),
              ],
            ),
            // Side-by-side earnings & deductions rows
            for (var idx = 0; idx < tableRowCount; idx++)
              pw.TableRow(
                children: [
                  pw.Padding(
                    padding: const pw.EdgeInsets.symmetric(
                        horizontal: 8, vertical: 5.5),
                    child: idx < earningLines.length
                        ? lineLabelCell(earningLines[idx])
                        : pw.SizedBox(),
                  ),
                  pw.Padding(
                    padding: const pw.EdgeInsets.symmetric(
                        horizontal: 8, vertical: 5.5),
                    child: idx < earningLines.length
                        ? pw.Text(
                            fmtMoney(earningLines[idx].amount),
                            textAlign: pw.TextAlign.right,
                            style: pw.TextStyle(
                              font: fonts.base,
                              fontSize: 8.6,
                              color: colorSlate900,
                            ),
                          )
                        : pw.SizedBox(),
                  ),
                  pw.Padding(
                    padding: const pw.EdgeInsets.symmetric(
                        horizontal: 8, vertical: 5.5),
                    child: idx < deductionLines.length
                        ? lineLabelCell(deductionLines[idx])
                        : pw.SizedBox(),
                  ),
                  pw.Padding(
                    padding: const pw.EdgeInsets.symmetric(
                        horizontal: 8, vertical: 5.5),
                    child: idx < deductionLines.length
                        ? pw.Text(
                            fmtMoney(deductionLines[idx].amount),
                            textAlign: pw.TextAlign.right,
                            style: pw.TextStyle(
                              font: fonts.base,
                              fontSize: 8.6,
                              color: colorCrimson,
                            ),
                          )
                        : pw.SizedBox(),
                  ),
                ],
              ),
            // Totals row
            pw.TableRow(
              decoration: const pw.BoxDecoration(color: colorSlate50),
              children: [
                pw.Padding(
                  padding: const pw.EdgeInsets.symmetric(
                      horizontal: 8, vertical: 6.5),
                  child: pw.Text('Gross Earnings',
                      style: pw.TextStyle(
                          font: fonts.extraBold,
                          fontSize: 8.8,
                          color: colorSlate900)),
                ),
                pw.Padding(
                  padding: const pw.EdgeInsets.symmetric(
                      horizontal: 8, vertical: 6.5),
                  child: pw.Text(
                    fmtMoney(totals.gross),
                    textAlign: pw.TextAlign.right,
                    style: pw.TextStyle(
                      font: fonts.extraBold,
                      fontSize: 8.8,
                      color: colorTeal,
                    ),
                  ),
                ),
                pw.Padding(
                  padding: const pw.EdgeInsets.symmetric(
                      horizontal: 8, vertical: 6.5),
                  child: pw.Text('Total Deductions',
                      style: pw.TextStyle(
                          font: fonts.extraBold,
                          fontSize: 8.8,
                          color: colorSlate900)),
                ),
                pw.Padding(
                  padding: const pw.EdgeInsets.symmetric(
                      horizontal: 8, vertical: 6.5),
                  child: pw.Text(
                    fmtMoney(totals.deductions),
                    textAlign: pw.TextAlign.right,
                    style: pw.TextStyle(
                      font: fonts.extraBold,
                      fontSize: 8.8,
                      color: colorCrimson,
                    ),
                  ),
                ),
              ],
            ),
          ],
        ),

        pw.SizedBox(height: 12),

        // 5. NetPaySection (exact mirror of CompanyDocumentParts.tsx:384-400)
        pw.Container(
          padding: const pw.EdgeInsets.only(top: 10),
          decoration: const pw.BoxDecoration(
            border: pw.Border(
              top: pw.BorderSide(color: colorTeal, width: 1.8),
            ),
          ),
          child: pw.Row(
            mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
            crossAxisAlignment: pw.CrossAxisAlignment.center,
            children: [
              pw.Expanded(
                child: pw.Column(
                  crossAxisAlignment: pw.CrossAxisAlignment.start,
                  children: [
                    pw.Text(
                      'NET PAY',
                      style: pw.TextStyle(
                        font: fonts.extraBold,
                        fontSize: 10.5,
                        color: colorSlate900,
                      ),
                    ),
                    pw.SizedBox(height: 2),
                    pw.Text(
                      safe(IndianAmountWords.format(totals.net)),
                      style: pw.TextStyle(
                        font: fonts.base,
                        fontSize: 8.3,
                        color: colorSlate500,
                      ),
                    ),
                  ],
                ),
              ),
              pw.SizedBox(width: 14),
              pw.Text(
                fmtMoney(totals.net),
                style: pw.TextStyle(
                  font: fonts.extraBold,
                  fontSize: 15.5,
                  color: colorEmerald,
                ),
              ),
            ],
          ),
        ),

        // 6. AuthorizedSignatory (exact mirror of CompanyDocumentParts.tsx:402-442)
        pw.SizedBox(height: 16),
        pw.Row(
          mainAxisAlignment: pw.MainAxisAlignment.end,
          children: [
            pw.Container(
              width: 240,
              child: pw.Column(
                crossAxisAlignment: pw.CrossAxisAlignment.stretch,
                children: [
                  pw.Container(
                    height: 62,
                    padding: const pw.EdgeInsets.only(bottom: 4),
                    child: pw.Row(
                      mainAxisAlignment: pw.MainAxisAlignment.spaceBetween,
                      crossAxisAlignment: pw.CrossAxisAlignment.end,
                      children: [
                        pw.Expanded(
                          child: pw.Align(
                            alignment: pw.Alignment.bottomLeft,
                            child: signatureImage != null
                                ? pw.Container(
                                    constraints: const pw.BoxConstraints(
                                      maxHeight: 46,
                                      maxWidth: 135,
                                    ),
                                    child: pw.Image(signatureImage,
                                        fit: pw.BoxFit.contain),
                                  )
                                : pw.Text(
                                    'Authorized Signature',
                                    style: pw.TextStyle(
                                      font: fonts.base,
                                      fontSize: 8.0,
                                      color: colorSlate400,
                                    ),
                                  ),
                          ),
                        ),
                        if (stampImage != null) ...[
                          pw.SizedBox(width: 10),
                          pw.Container(
                            constraints: const pw.BoxConstraints(
                              maxHeight: 62,
                              maxWidth: 92,
                            ),
                            child: pw.Image(stampImage, fit: pw.BoxFit.contain),
                          ),
                        ],
                      ],
                    ),
                  ),
                  pw.Container(
                    padding: const pw.EdgeInsets.only(top: 5),
                    decoration: const pw.BoxDecoration(
                      border: pw.Border(
                        top: pw.BorderSide(color: colorSlate700, width: 1.2),
                      ),
                    ),
                    child: pw.Column(
                      crossAxisAlignment: pw.CrossAxisAlignment.start,
                      children: [
                        pw.Text(
                          safe(sigName),
                          style: pw.TextStyle(
                            font: fonts.extraBold,
                            fontSize: 8.6,
                            color: colorSlate900,
                          ),
                        ),
                        if (showRoleLine)
                          pw.Text(
                            safe(sigRole),
                            style: pw.TextStyle(
                              font: fonts.base,
                              fontSize: 8.1,
                              color: colorSlate500,
                            ),
                          ),
                        pw.Text(
                          safe(companyName),
                          style: pw.TextStyle(
                            font: fonts.base,
                            fontSize: 7.8,
                            color: colorSlate500,
                          ),
                        ),
                      ],
                    ),
                  ),
                ],
              ),
            ),
          ],
        ),

        // 7. CompanyFooter (exact mirror of CompanyDocumentParts.tsx:444-448)
        pw.SizedBox(height: 14),
        pw.Container(
          width: double.infinity,
          padding: const pw.EdgeInsets.only(top: 7),
          decoration: const pw.BoxDecoration(
            border: pw.Border(
              top: pw.BorderSide(color: colorSlate200, width: 0.8),
            ),
          ),
          child: pw.Text(
            safe(
              regdAddress.isNotEmpty
                  ? '$legalName | $regdAddress'
                  : legalName,
            ),
            textAlign: pw.TextAlign.center,
            style: pw.TextStyle(
              font: fonts.base,
              fontSize: 7.4,
              color: colorSlate400,
            ),
          ),
        ),
      ],
    ),
  );
  return document.save();
}

class _SlipLineItem {
  const _SlipLineItem({
    required this.name,
    required this.description,
    required this.amount,
  });
  final String name;
  final String description;
  final double amount;
}

class _AttendanceChip extends StatelessWidget {
  const _AttendanceChip(this.label, this.value, {this.valueColor});
  final String label;
  final String value;
  final Color? valueColor;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
      decoration: BoxDecoration(
        color: scheme.surfaceContainerLowest,
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: scheme.outlineVariant.withValues(alpha: 0.7)),
      ),
      child: RichText(
        text: TextSpan(
          style: Theme.of(context).textTheme.bodySmall,
          children: [
            TextSpan(text: '$label: '),
            TextSpan(
              text: value,
              style: TextStyle(
                fontWeight: FontWeight.w800,
                color: valueColor ?? scheme.onSurface,
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _BreakdownCard extends StatelessWidget {
  const _BreakdownCard({
    required this.title,
    required this.items,
    required this.totalLabel,
    required this.totalAmount,
    required this.accentColor,
  });
  final String title;
  final List<_SlipLineItem> items;
  final String totalLabel;
  final double totalAmount;
  final Color accentColor;

  @override
  Widget build(BuildContext context) => Card(
        child: Padding(
          padding: const EdgeInsets.all(14),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  Text(
                    title,
                    style: Theme.of(context)
                        .textTheme
                        .titleSmall
                        ?.copyWith(fontWeight: FontWeight.w800),
                  ),
                  Text('Amount', style: Theme.of(context).textTheme.labelSmall),
                ],
              ),
              const Divider(height: 16),
              if (items.isEmpty)
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 4),
                  child: Text('₹0.00',
                      style: Theme.of(context).textTheme.bodySmall),
                )
              else
                for (final row in items)
                  Padding(
                    padding: const EdgeInsets.symmetric(vertical: 5),
                    child: Row(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(row.name,
                                  style: const TextStyle(
                                      fontWeight: FontWeight.w700,
                                      fontSize: 13.5)),
                              if (row.description.isNotEmpty)
                                Text(
                                  row.description,
                                  style: Theme.of(context).textTheme.labelSmall,
                                ),
                            ],
                          ),
                        ),
                        const SizedBox(width: 8),
                        Text(
                          _money(row.amount),
                          style: const TextStyle(
                            fontWeight: FontWeight.w700,
                            fontFeatures: [FontFeature.tabularFigures()],
                          ),
                        ),
                      ],
                    ),
                  ),
              const Divider(height: 18),
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  Text(totalLabel,
                      style: const TextStyle(fontWeight: FontWeight.w800)),
                  Text(
                    _money(totalAmount),
                    style: TextStyle(
                      fontWeight: FontWeight.w900,
                      fontSize: 15,
                      color: accentColor,
                      fontFeatures: const [FontFeature.tabularFigures()],
                    ),
                  ),
                ],
              ),
            ],
          ),
        ),
      );
}

class _InfoCard extends StatelessWidget {
  const _InfoCard({required this.title, required this.rows});
  final String title;
  final Map<String, String> rows;

  @override
  Widget build(BuildContext context) => Card(
        child: Padding(
          padding: const EdgeInsets.all(14),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(title,
                  style: Theme.of(context)
                      .textTheme
                      .titleMedium
                      ?.copyWith(fontWeight: FontWeight.w800)),
              const Divider(height: 16),
              for (final row in rows.entries)
                if (row.value.isNotEmpty)
                  Padding(
                    padding: const EdgeInsets.symmetric(vertical: 4),
                    child: Row(
                      children: [
                        Expanded(
                          child: Text(row.key,
                              style: Theme.of(context).textTheme.bodySmall),
                        ),
                        Flexible(
                          child: Text(row.value,
                              textAlign: TextAlign.end,
                              style:
                                  const TextStyle(fontWeight: FontWeight.w700)),
                        ),
                      ],
                    ),
                  ),
            ],
          ),
        ),
      );
}

Map<String, dynamic> _map(dynamic value) =>
    value is Map ? Map<String, dynamic>.from(value) : const {};

String _text(Map<String, dynamic> value, List<String> keys,
    {String fallback = ''}) {
  for (final key in keys) {
    final candidate = value[key];
    if (candidate != null && candidate.toString().trim().isNotEmpty) {
      return candidate.toString();
    }
  }
  return fallback;
}

int _integer(Map<String, dynamic> value, List<String> keys, int fallback) {
  for (final key in keys) {
    final candidate = value[key];
    if (candidate is num) return candidate.toInt();
    final parsed = int.tryParse(candidate?.toString() ?? '');
    if (parsed != null) return parsed;
  }
  return fallback;
}

double _number(Map<String, dynamic> value, List<String> keys) {
  for (final key in keys) {
    final candidate = value[key];
    if (candidate is num) return candidate.toDouble();
    final parsed = double.tryParse(candidate?.toString() ?? '');
    if (parsed != null) return parsed;
  }
  return 0;
}

String _fmtDays(double value) => value == value.roundToDouble()
    ? '${value.toInt()}'
    : value.toStringAsFixed(1);

String _money(double value) =>
    NumberFormat.currency(locale: 'en_IN', symbol: '₹', decimalDigits: 2)
        .format(value);

String _pdfMoney(double value) => _pdfSafeText(
      NumberFormat.currency(locale: 'en_IN', symbol: 'INR ', decimalDigits: 2)
          .format(value),
    );

/// Builds a neatly aligned Excel-compatible SpreadsheetML workbook for the
/// displayed payroll records with Bank Details, OT-eligible-only OT Total Time
/// & OT Amount, and a bold shaded TOTAL summary row without altering any
/// payslip math.
Uint8List buildPayrollExcelBytes(
  List<Map<String, dynamic>> records,
  String period,
) {
  final numFmt = NumberFormat('#,##0.00', 'en_US');
  String fmtNum(double v) => numFmt.format(v);
  String fmtOtTime(double hoursVal) {
    final safe = hoursVal.isFinite && hoursVal > 0 ? hoursVal : 0.0;
    final totalMins = (safe * 60).round();
    final h = totalMins ~/ 60;
    final m = totalMins % 60;
    return '${h}h ${m.toString().padLeft(2, '0')}m';
  }

  const headers = [
    'Employee Name',
    'Bank Name',
    'Account Number',
    'IFSC Code',
    'Employee CTC',
    'Overall Working Days',
    'Present Days',
    'Absent Days',
    'Week Off',
    'Holiday',
    'Paid Leave',
    'Salary Days',
    'OT Total Time',
    'OT Amount',
    'Basic',
    'DA',
    'Conv',
    'HRA',
    'Gross',
    'ESIC',
    'PF',
    'Late Ded',
    'Salary Advance / EMI',
    'Total Overall Ded',
    'Net Salary',
  ];

  const columnAlignments = [
    'left',   // Employee Name
    'left',   // Bank Name
    'center', // Account Number
    'center', // IFSC Code
    'right',  // Employee CTC
    'center', // Overall Working Days (Total Month Calendar Days)
    'center', // Present Days
    'center', // Absent Days
    'center', // Week Off
    'center', // Holiday
    'center', // Paid Leave
    'center', // Salary Days (Present + Week Off + Holiday + Paid Leave)
    'center', // OT Total Time
    'right',  // OT Amount
    'right',  // Basic
    'right',  // DA
    'right',  // Conv
    'right',  // HRA
    'right',  // Gross
    'right',  // ESIC
    'right',  // PF
    'right',  // Late Ded
    'right',  // Salary Advance / EMI
    'right',  // Total Overall Ded
    'right',  // Net Salary
  ];

  int fallbackMonthDays(String label) {
    final parts = label.trim().split(RegExp(r'\s+'));
    if (parts.length >= 2) {
      const monthNames = [
        'january', 'february', 'march', 'april', 'may', 'june',
        'july', 'august', 'september', 'october', 'november', 'december',
      ];
      final mIdx = monthNames.indexOf(parts[0].toLowerCase());
      final yr = int.tryParse(parts[1]);
      if (mIdx >= 0 && yr != null && yr >= 2000 && yr <= 2100) {
        return DateTime(yr, mIdx + 2, 0).day;
      }
    }
    return 30;
  }

  final defaultMonthCalendarDays = fallbackMonthDays(period).toDouble();

  var sumCtc = 0.0;
  var sumPresent = 0.0;
  var sumAbsent = 0.0;
  var sumWeekOff = 0.0;
  var sumHoliday = 0.0;
  var sumPaidLeave = 0.0;
  var sumSalaryDays = 0.0;
  var sumOtHrs = 0.0;
  var sumOtAmt = 0.0;
  var sumBasic = 0.0;
  var sumDa = 0.0;
  var sumConv = 0.0;
  var sumHra = 0.0;
  var sumGross = 0.0;
  var sumEsi = 0.0;
  var sumPf = 0.0;
  var sumLate = 0.0;
  var sumAdv = 0.0;
  var sumDed = 0.0;
  var sumNet = 0.0;

  final rows = <List<String>>[];
  for (final r in records) {
    final basic = _number(r, ['basicSalary', 'basic_salary', 'basic']);
    final da = _number(r, ['da']);
    final conv = _number(r, ['conveyance']);
    final hra = _number(r, ['hra']);
    final gross = _number(r, ['grossSalary', 'gross_salary']);
    final explicitCtc = _number(r, [
      'monthlyCtc',
      'monthly_ctc',
      'employeeCtc',
      'employee_ctc',
      'monthlySalary',
      'ctc',
    ]);
    final ctc = explicitCtc > 0
        ? explicitCtc
        : (basic > 0 ? (basic / 0.4).roundToDouble() : gross);

    final rawMonthDays =
        _number(r, ['calendarDays', 'calendarDaysInMonth', 'calendar_days']);
    final monthCalendarDays =
        rawMonthDays > 0 ? rawMonthDays : defaultMonthCalendarDays;
    final presentDays = _number(r, ['presentDays', 'present_days']);
    final absentDays = _number(r, ['lopDays', 'unpaidLeaves', 'absentDays']);
    final weekOffDays = _number(r, ['paidWeekOffDays', 'weekOffDays']);
    final holidayDays = _number(r, ['paidHolidayDays', 'holidays']);
    final paidLeaveDays =
        _number(r, ['paidLeaveDays', 'paidLeaves', 'paid_leaves']);
    final explicitSalaryDays =
        _number(r, ['totalPaidDays', 'paidDays', 'total_paid_days']);
    final salaryDays = explicitSalaryDays > 0
        ? explicitSalaryDays
        : (presentDays + weekOffDays + holidayDays + paidLeaveDays);

    // Show OT Total Time & OT Amount STRICTLY ONLY for OT-eligible employees
    final explicitOtFlag = r['otEligible'];
    final rawOtHrs = _number(r, ['attendanceOtHours', 'overtimeHours', 'overtime_hours']);
    final rawOtAmt = _number(r, ['attendanceOtAmount', 'overtimeAmount', 'overtime_amount']);
    final isOtEligible = explicitOtFlag is bool
        ? explicitOtFlag
        : (rawOtHrs > 0 || rawOtAmt > 0);
    final otHrs = isOtEligible ? rawOtHrs : 0.0;
    final otAmt = isOtEligible ? rawOtAmt : 0.0;

    final esi = _number(r, ['esiDeduction', 'esicAmount', 'esic_amount']);
    final pf = _number(r, ['epfDeduction', 'pfAmount', 'pf_amount']);
    final late = _number(r, ['lateAttendanceDeduction', 'late_deduction']);
    final adv =
        _number(r, ['advanceDeduction', 'advanceRecovery', 'loanRecovery']);
    final ded = _number(r, ['totalDeductions', 'total_deductions']);
    final net =
        _number(r, ['netSalary', 'net_salary', 'netTotal', 'net_total']);

    final bankName = _text(r, ['bankName', 'bank_name'], fallback: '—');
    final accountNumber =
        _text(r, ['accountNumber', 'account_number', 'bankAccountNumber'], fallback: '—');
    final ifscCode =
        _text(r, ['ifscCode', 'ifsc_code'], fallback: '—').toUpperCase();

    sumCtc += ctc;
    sumPresent += presentDays;
    sumAbsent += absentDays;
    sumWeekOff += weekOffDays;
    sumHoliday += holidayDays;
    sumPaidLeave += paidLeaveDays;
    sumSalaryDays += salaryDays;
    sumOtHrs += otHrs;
    sumOtAmt += otAmt;
    sumBasic += basic;
    sumDa += da;
    sumConv += conv;
    sumHra += hra;
    sumGross += gross;
    sumEsi += esi;
    sumPf += pf;
    sumLate += late;
    sumAdv += adv;
    sumDed += ded;
    sumNet += net;

    rows.add([
      _text(r, ['employeeName', 'employee_name'], fallback: 'Employee'),
      bankName,
      accountNumber,
      ifscCode,
      fmtNum(ctc),
      _fmtDays(monthCalendarDays),
      _fmtDays(presentDays),
      _fmtDays(absentDays),
      _fmtDays(weekOffDays),
      _fmtDays(holidayDays),
      _fmtDays(paidLeaveDays),
      _fmtDays(salaryDays),
      isOtEligible ? fmtOtTime(otHrs) : '—',
      isOtEligible ? fmtNum(otAmt) : '—',
      fmtNum(basic),
      fmtNum(da),
      fmtNum(conv),
      fmtNum(hra),
      fmtNum(gross),
      fmtNum(esi),
      fmtNum(pf),
      fmtNum(late),
      fmtNum(adv),
      fmtNum(ded),
      fmtNum(net),
    ]);
  }

  if (rows.isNotEmpty) {
    rows.add([
      'TOTAL (${rows.length} Employee${rows.length == 1 ? '' : 's'})',
      '',
      '',
      '',
      fmtNum(sumCtc),
      '',
      _fmtDays(sumPresent),
      _fmtDays(sumAbsent),
      _fmtDays(sumWeekOff),
      _fmtDays(sumHoliday),
      _fmtDays(sumPaidLeave),
      _fmtDays(sumSalaryDays),
      fmtOtTime(sumOtHrs),
      fmtNum(sumOtAmt),
      fmtNum(sumBasic),
      fmtNum(sumDa),
      fmtNum(sumConv),
      fmtNum(sumHra),
      fmtNum(sumGross),
      fmtNum(sumEsi),
      fmtNum(sumPf),
      fmtNum(sumLate),
      fmtNum(sumAdv),
      fmtNum(sumDed),
      fmtNum(sumNet),
    ]);
  }

  return FileShareHelper.buildExcelSpreadsheetXml(
    sheetName: 'Payroll $period',
    title: 'BUSINZ HRMS — Payroll Register ($period)',
    subtitle:
        'Generated ${DateFormat('dd/MM/yyyy HH:mm').format(DateTime.now())} · ${records.length} records',
    headers: headers,
    rows: rows,
    columnAlignments: columnAlignments,
    boldLastRow: rows.isNotEmpty,
  );
}
