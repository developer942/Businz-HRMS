import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';
import 'package:latlong2/latlong.dart';

import '../../../app/providers.dart';
import '../../../core/config/app_config.dart';
import '../../../core/theme/app_tokens.dart';
import '../../../core/utils/overtime_calculator.dart';
import '../../../core/utils/payroll_calculator.dart';
import '../../../core/widgets/adaptive_components.dart';
import '../../auth/application/auth_controller.dart';
import '../../shared/presentation/async_content.dart';

class AttendanceLogScreen extends ConsumerStatefulWidget {
  const AttendanceLogScreen({super.key});

  @override
  ConsumerState<AttendanceLogScreen> createState() =>
      _AttendanceLogScreenState();
}

class _AttendanceLogScreenState extends ConsumerState<AttendanceLogScreen> {
  late Future<_AttendanceLogData> _future;
  late int _month;
  late int _year;
  String _search = '';
  String _statusFilter = 'All';

  @override
  void initState() {
    super.initState();
    final now = OvertimeCalculator.istNow();
    _month = now.month;
    _year = now.year;
    _future = _load();
  }

  Future<_AttendanceLogData> _load() async {
    final user = ref.read(authControllerProvider).value ??
        await ref.read(authControllerProvider.future);
    if (user == null) {
      return const _AttendanceLogData(
        records: [],
        names: {},
        codes: {},
        employeesByKey: {},
        holidays: [],
        weeklySchedules: [],
        leaves: [],
      );
    }
    final repo = ref.read(hrmsRepositoryProvider);
    final selfLookupId = user.employeeId.isNotEmpty ? user.employeeId : user.id;
    final results = await Future.wait<dynamic>([
      repo.attendance(
        employeeId: user.isManagement ? null : user.employeeId,
      ),
      if (user.isManagement)
        repo.employees().catchError((_) => <Map<String, dynamic>>[])
      else
        Future.value(<Map<String, dynamic>>[]),
      repo.holidays().catchError((_) => <Map<String, dynamic>>[]),
      repo.weeklySchedules().catchError((_) => <Map<String, dynamic>>[]),
      if (!user.isManagement && selfLookupId.isNotEmpty)
        repo.employee(selfLookupId).catchError((_) => <String, dynamic>{})
      else
        Future.value(<String, dynamic>{}),
      repo
          .leaves(employeeId: user.isManagement ? null : user.employeeId)
          .catchError((_) => <Map<String, dynamic>>[]),
      () async {
        try {
          return await repo.overtimePolicyContext();
        } catch (_) {
          return null;
        }
      }(),
    ]);

    final otCtx = results[6];
    List<Map<String, dynamic>> otEmployees = const [];
    List<Map<String, dynamic>> deptOtPolicies = const [];
    List<Map<String, dynamic>> empOtPolicies = const [];
    Map<String, dynamic>? otPolicy;
    Map<String, dynamic>? payrollConfig;
    List<Map<String, dynamic>> otRequests = const [];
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
      otEmployees = typed.employees;
      deptOtPolicies = typed.departmentOtPolicies;
      empOtPolicies = typed.employeeOtPolicies;
      otPolicy = typed.overtimePolicy;
      payrollConfig = typed.payrollConfig;
      otRequests = typed.settingsOtRequests;
    }

    final names = <String, String>{};
    final codes = <String, String>{};
    final employeesByKey = <String, Map<String, dynamic>>{};
    void indexEmp(Map<String, dynamic> emp) {
      final name = (emp['name'] ??
              '${emp['firstName'] ?? emp['first_name'] ?? ''} ${emp['lastName'] ?? emp['last_name'] ?? ''}')
          .toString()
          .trim();
      final code =
          (emp['employeeId'] ?? emp['employee_id'] ?? '').toString().trim();
      final id = (emp['id'] ?? '').toString().trim();
      if (id.isNotEmpty) {
        employeesByKey[id.toLowerCase()] = emp;
        if (name.isNotEmpty) names[id.toLowerCase()] = name;
        if (code.isNotEmpty) codes[id.toLowerCase()] = code;
      }
      if (code.isNotEmpty) {
        employeesByKey[code.toLowerCase()] = emp;
        if (name.isNotEmpty) names[code.toLowerCase()] = name;
        codes[code.toLowerCase()] = code;
      }
    }

    for (final emp in results[1] as List<Map<String, dynamic>>) {
      indexEmp(emp);
    }
    // Overlay full payroll-enriched employee records (department, salaryDetails, basic_salary)
    // so policy-accurate OT evaluation matches Web 100% for every employee.
    for (final emp in otEmployees) {
      indexEmp(emp);
    }

    final rawSelf = results[4] as Map<String, dynamic>;
    return _AttendanceLogData(
      records: results[0] as List<Map<String, dynamic>>,
      names: names,
      codes: codes,
      employeesByKey: employeesByKey,
      holidays: results[2] as List<Map<String, dynamic>>,
      weeklySchedules: results[3] as List<Map<String, dynamic>>,
      leaves: results[5] as List<Map<String, dynamic>>,
      selfProfile: rawSelf.isEmpty ? null : rawSelf,
      departmentOtPolicies: deptOtPolicies,
      employeeOtPolicies: empOtPolicies,
      overtimePolicy: otPolicy,
      payrollConfig: payrollConfig,
      overtimeRecords: otRequests,
    );
  }

  void _reload() => setState(() {
        _future = _load();
      });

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
              Text(
                'Select Attendance Month',
                style: Theme.of(context)
                    .textTheme
                    .titleLarge
                    ?.copyWith(fontWeight: FontWeight.w800),
              ),
              const SizedBox(height: 16),
              DropdownButtonFormField<int>(
                initialValue: month,
                decoration: const InputDecoration(labelText: 'Month'),
                items: [
                  for (var value = 1; value <= 12; value++)
                    DropdownMenuItem(
                      value: value,
                      child: Text(
                        DateFormat.MMMM().format(DateTime(2024, value)),
                      ),
                    ),
                ],
                onChanged: (v) {
                  if (v != null) setSheetState(() => month = v);
                },
              ),
              const SizedBox(height: 12),
              DropdownButtonFormField<int>(
                initialValue: year,
                decoration: const InputDecoration(labelText: 'Year'),
                items: [
                  for (var value = DateTime.now().year + 1;
                      value >= DateTime.now().year - 3;
                      value--)
                    DropdownMenuItem(value: value, child: Text('$value')),
                ],
                onChanged: (v) {
                  if (v != null) setSheetState(() => year = v);
                },
              ),
              const SizedBox(height: 18),
              FilledButton(
                onPressed: () => Navigator.pop(context, true),
                child: const Text('Apply'),
              ),
            ],
          ),
        ),
      ),
    );
    if (accepted == true && mounted) {
      setState(() {
        _month = month;
        _year = year;
      });
    }
  }

  void _stepMonth(int delta) {
    final next = DateTime(_year, _month + delta);
    setState(() {
      _month = next.month;
      _year = next.year;
    });
  }

  String _employeeName(
    Map<String, dynamic> record,
    Map<String, String> names,
  ) {
    final direct = _text(record, ['employeeName', 'employee_name'], '');
    if (direct.isNotEmpty) return direct;
    final key = _text(record, ['employeeId', 'employee_id'], '').toLowerCase();
    return names[key] ??
        _text(record, ['employeeId', 'employee_id'], 'Employee');
  }

  SingleRecordOtResult _evaluateRecordOt(
    Map<String, dynamic> record,
    _AttendanceLogData data, {
    required String fallbackEmpId,
    required String fallbackUserId,
    required String fallbackDept,
    required String fallbackRole,
  }) {
    final recEmpKey =
        _text(record, ['employeeId', 'employee_id'], '').toLowerCase();
    final matchedEmp = (recEmpKey.isNotEmpty ? data.employeesByKey[recEmpKey] : null) ??
        data.employeesByKey[fallbackEmpId.toLowerCase()] ??
        data.employeesByKey[fallbackUserId.toLowerCase()] ??
        data.selfProfile ??
        <String, dynamic>{
          'id': fallbackUserId,
          'employeeId': recEmpKey.isNotEmpty ? recEmpKey : fallbackEmpId,
          'department': _text(record, ['department'], fallbackDept),
          'role': fallbackRole,
        };
    return OvertimeCalculator.calculateSingleRecordOt(
      record: record,
      employee: matchedEmp,
      departmentOtPolicies: data.departmentOtPolicies,
      employeeOtPolicies: data.employeeOtPolicies,
      overtimePolicy: data.overtimePolicy,
      payrollConfig: data.payrollConfig,
      overtimeRecords: data.overtimeRecords,
    );
  }

  Future<void> _open(
    Map<String, dynamic> record,
    String empName,
    bool canCorrect, {
    SingleRecordOtResult? otResult,
  }) async {
    final updated = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      showDragHandle: true,
      builder: (_) => _AttendanceDetail(
        record: record,
        employeeName: empName,
        canCorrect: canCorrect,
        otResult: otResult,
      ),
    );
    if (updated == true) _reload();
  }

  @override
  Widget build(BuildContext context) {
    final user = ref.watch(authControllerProvider).value;
    if (user == null) {
      return const AppSkeletonList(itemCount: 6, height: 92);
    }
    final showEmployee = user.isManagement;
    final scheme = Theme.of(context).colorScheme;
    final periodLabel = DateFormat('MMMM yyyy').format(DateTime(_year, _month));
    final monthPrefix = '$_year-${_month.toString().padLeft(2, '0')}';

    return FutureBuilder<_AttendanceLogData>(
      future: _future,
      builder: (context, snapshot) {
        if (snapshot.connectionState != ConnectionState.done) {
          return const AppSkeletonList(itemCount: 6, height: 92);
        }
        if (snapshot.hasError) {
          return AppErrorView(error: snapshot.error!, onRetry: _reload);
        }
        final data = snapshot.data!;

        // Filter strictly to selected month (YYYY-MM)
        final monthRecords = data.records.where((record) {
          final iso = _isoDate(record);
          return iso.startsWith(monthPrefix);
        }).toList(growable: false);

        // If management searches for a specific employee, synthesize that employee's
        // personal Holiday, Week Off, Leave, and Absent days instead of generic cards.
        Map<String, dynamic>? matchedSingleEmployee;
        final trimmedQuery = _search.trim().toLowerCase();
        if (showEmployee && trimmedQuery.isNotEmpty) {
          final uniqueEmps = <String, Map<String, dynamic>>{};
          for (final emp in data.employeesByKey.values) {
            final key =
                (emp['employeeId'] ?? emp['employee_id'] ?? emp['id'] ?? '')
                    .toString()
                    .trim()
                    .toLowerCase();
            if (key.isEmpty || uniqueEmps.containsKey(key)) continue;
            final empName = (emp['name'] ??
                    '${emp['firstName'] ?? emp['first_name'] ?? ''} ${emp['lastName'] ?? emp['last_name'] ?? ''}')
                .toString()
                .trim()
                .toLowerCase();
            final empCode = (emp['employeeId'] ?? emp['employee_id'] ?? '')
                .toString()
                .trim()
                .toLowerCase();
            if (empName.contains(trimmedQuery) ||
                empCode.contains(trimmedQuery)) {
              uniqueEmps[key] = emp;
            }
          }
          if (uniqueEmps.length == 1) {
            matchedSingleEmployee = uniqueEmps.values.first;
          }
        }

        final isCompanyWideView = showEmployee && matchedSingleEmployee == null;
        final targetProfile =
            showEmployee ? matchedSingleEmployee : data.selfProfile;
        final targetProfileMeta = targetProfile?['profile_data'] is Map
            ? Map<String, dynamic>.from(targetProfile!['profile_data'] as Map)
            : targetProfile?['profileData'] is Map
                ? Map<String, dynamic>.from(
                    targetProfile!['profileData'] as Map)
                : const <String, dynamic>{};
        final targetWeeklyOff = targetProfile?['weekly_off'] ??
            targetProfile?['weeklyOff'] ??
            targetProfileMeta['weeklyOff'] ??
            (targetProfileMeta['shiftDetails'] is Map
                ? (targetProfileMeta['shiftDetails'] as Map)['weeklyOff']
                : null);
        final targetLocation = _text(
          targetProfile ?? const <String, dynamic>{},
          ['workLocation', 'work_location', 'branch', 'location'],
          '',
        );
        final targetJoiningIso = _normalizeDateOnly(
          targetProfile?['joiningDate'] ??
              targetProfile?['joining_date'] ??
              targetProfile?['dateOfJoining'],
        );
        final targetExitIso = _normalizeDateOnly(
          targetProfile?['exitDate'] ??
              targetProfile?['exit_date'] ??
              targetProfile?['relievingDate'],
        );

        final targetEmpCode = matchedSingleEmployee != null
            ? (matchedSingleEmployee['employeeId'] ??
                    matchedSingleEmployee['employee_id'] ??
                    '')
                .toString()
                .trim()
            : user.employeeId;
        final targetEmpUuid = matchedSingleEmployee != null
            ? (matchedSingleEmployee['id'] ?? '').toString().trim()
            : user.id;

        final baseRecordsForMerge = matchedSingleEmployee != null
            ? monthRecords.where((r) {
                final rid =
                    _text(r, ['employeeId', 'employee_id'], '').toLowerCase();
                final mCode = targetEmpCode.toLowerCase();
                final mId = targetEmpUuid.toLowerCase();
                return rid == mCode || (mId.isNotEmpty && rid == mId);
              }).toList(growable: false)
            : monthRecords;

        final targetLeaves = isCompanyWideView
            ? data.leaves
            : data.leaves.where((leave) {
                final lid = _text(
                  leave,
                  ['employeeId', 'employee_id', 'userId', 'user_id'],
                  '',
                ).toLowerCase();
                if (lid.isEmpty) return false;
                return (targetEmpCode.isNotEmpty &&
                        lid == targetEmpCode.toLowerCase()) ||
                    (targetEmpUuid.isNotEmpty &&
                        lid == targetEmpUuid.toLowerCase());
              }).toList(growable: false);

        final includeUpcomingCalendar =
            _statusFilter == 'Holiday' || _statusFilter == 'Week Off';
        var mergedMonthRecords = mergeAttendanceWithCalendarDays(
          monthRecords: baseRecordsForMerge,
          year: _year,
          month: _month,
          holidays: data.holidays,
          weeklySchedules: data.weeklySchedules,
          isManagement: isCompanyWideView,
          employeeId: targetEmpCode,
          employeeName: matchedSingleEmployee != null
              ? (matchedSingleEmployee['name'] ??
                      '${matchedSingleEmployee['firstName'] ?? matchedSingleEmployee['first_name'] ?? ''} ${matchedSingleEmployee['lastName'] ?? matchedSingleEmployee['last_name'] ?? ''}')
                  .toString()
                  .trim()
              : user.name,
          employeeWeeklyOff: targetWeeklyOff,
          employeeLocation: targetLocation,
          joiningDateIso: targetJoiningIso,
          exitDateIso: targetExitIso,
          includeUpcomingHolidays: includeUpcomingCalendar,
          includeUpcomingWeekOffs: _statusFilter == 'Week Off',
          includeAbsentDays: !isCompanyWideView,
          approvedLeaves: targetLeaves,
        );

        // In management company-wide view, synthesize team Absent/Leave entries
        // when viewing Absent filter or searching, and use them for accurate Absent KPI.
        final teamSyntheticAbsences = isCompanyWideView
            ? synthesizeTeamAbsentEntries(
                employeesByKey: data.employeesByKey,
                monthRecords: monthRecords,
                year: _year,
                month: _month,
                holidays: data.holidays,
                weeklySchedules: data.weeklySchedules,
                leaves: data.leaves,
              )
            : const <Map<String, dynamic>>[];

        if (isCompanyWideView &&
            (_statusFilter == 'Absent' || trimmedQuery.isNotEmpty) &&
            teamSyntheticAbsences.isNotEmpty) {
          mergedMonthRecords = [
            ...mergedMonthRecords,
            ...teamSyntheticAbsences,
          ]..sort((a, b) {
              final cmp = _isoDate(b).compareTo(_isoDate(a));
              if (cmp != 0) return cmp;
              final aCal = a['isCompanyWideCalendarDay'] == true ? 0 : 1;
              final bCal = b['isCompanyWideCalendarDay'] == true ? 0 : 1;
              return aCal.compareTo(bCal);
            });
        }

        final kpiSource = isCompanyWideView ? monthRecords : mergedMonthRecords;
        final presentCount = kpiSource.where((r) {
          final st = _text(r, ['status'], '').toLowerCase();
          return st.contains('present') ||
              st.contains('wfh') ||
              st.contains('duty');
        }).length;
        final lateCount = kpiSource
            .where((r) => OvertimeCalculator.isEffectiveLateAttendanceRecord(r))
            .length;
        final halfDayCount = kpiSource
            .where(
                (r) => _text(r, ['status'], '').toLowerCase().contains('half'))
            .length;
        final realAbsentCount = kpiSource.where((r) {
          final st = _text(r, ['status'], '').toLowerCase();
          return st.contains('absent') || st.contains('leave');
        }).length;
        final absentCount = isCompanyWideView
            ? realAbsentCount + teamSyntheticAbsences.length
            : realAbsentCount;

        final filtered = mergedMonthRecords.where((record) {
          final status = _text(record, ['status'], 'Unknown').toLowerCase();
          final isHoliday =
              status.contains('holiday') || record['calendarType'] == 'holiday';
          final isWeekOff = status.contains('week off') ||
              status.contains('weekly off') ||
              record['calendarType'] == 'week_off' ||
              record['isWeekOffAlso'] == true;
          final matchesStatus = switch (_statusFilter) {
            'All' => true,
            'Present' => status.contains('present') ||
                status.contains('wfh') ||
                status.contains('duty'),
            'Absent' => status.contains('absent') || status.contains('leave'),
            'Late' => OvertimeCalculator.isEffectiveLateAttendanceRecord(record),
            'Half Day' => status.contains('half'),
            'Holiday' => isHoliday,
            'Week Off' => isWeekOff,
            'Missed Out' => status.contains('miss') || status == 'mu',
            _ => true,
          };
          if (!matchesStatus) return false;
          if (trimmedQuery.isEmpty) return true;
          final name = _employeeName(record, data.names).toLowerCase();
          final code =
              _text(record, ['employeeId', 'employee_id'], '').toLowerCase();
          final date = _date(record).toLowerCase();
          final holidayName =
              _text(record, ['holidayName', 'holidayType', 'dayName'], '')
                  .toLowerCase();
          return name.contains(trimmedQuery) ||
              code.contains(trimmedQuery) ||
              date.contains(trimmedQuery) ||
              holidayName.contains(trimmedQuery) ||
              status.contains(trimmedQuery);
        }).toList(growable: false);

        return RefreshIndicator(
          onRefresh: () async {
            _reload();
            await _future;
          },
          child: ListView(
            physics: const AlwaysScrollableScrollPhysics(),
            padding: const EdgeInsets.fromLTRB(16, 10, 16, 40),
            children: [
              // Month-wise selector bar
              Row(
                children: [
                  Expanded(
                    child: OutlinedButton.icon(
                      onPressed: _choosePeriod,
                      icon: const Icon(Icons.calendar_month_rounded, size: 18),
                      label: Text(periodLabel),
                    ),
                  ),
                  const SizedBox(width: 8),
                  IconButton.filledTonal(
                    tooltip: 'Previous month',
                    onPressed: () => _stepMonth(-1),
                    icon: const Icon(Icons.chevron_left_rounded),
                  ),
                  const SizedBox(width: 4),
                  IconButton.filledTonal(
                    tooltip: 'Next month',
                    onPressed: () => _stepMonth(1),
                    icon: const Icon(Icons.chevron_right_rounded),
                  ),
                ],
              ),
              const SizedBox(height: 10),

              // Compact Monthly Attendance Summary Strip
              Container(
                padding:
                    const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                decoration: BoxDecoration(
                  color: scheme.surface,
                  borderRadius: BorderRadius.circular(AppTokens.radiusCard),
                  border: Border.all(color: scheme.outlineVariant),
                  boxShadow: AppTokens.cardShadow(context),
                ),
                child: Row(
                  children: [
                    _MonthStatCell(
                      label: 'Present',
                      value: '$presentCount',
                      color: AppTokens.brandPrimary,
                      selected: _statusFilter == 'Present',
                      onTap: () => setState(() {
                        _statusFilter =
                            _statusFilter == 'Present' ? 'All' : 'Present';
                      }),
                    ),
                    _MonthStatCell(
                      label: 'Absent',
                      value: '$absentCount',
                      color: AppTokens.danger,
                      selected: _statusFilter == 'Absent',
                      onTap: () => setState(() {
                        _statusFilter =
                            _statusFilter == 'Absent' ? 'All' : 'Absent';
                      }),
                    ),
                    _MonthStatCell(
                      label: 'Late',
                      value: '$lateCount',
                      color: AppTokens.warning,
                      selected: _statusFilter == 'Late',
                      onTap: () => setState(() {
                        _statusFilter =
                            _statusFilter == 'Late' ? 'All' : 'Late';
                      }),
                    ),
                    _MonthStatCell(
                      label: 'Half Day',
                      value: '$halfDayCount',
                      color: scheme.secondary,
                      selected: _statusFilter == 'Half Day',
                      onTap: () => setState(() {
                        _statusFilter =
                            _statusFilter == 'Half Day' ? 'All' : 'Half Day';
                      }),
                    ),
                  ],
                ),
              ),
              const SizedBox(height: 10),

              if (showEmployee) ...[
                TextField(
                  onChanged: (value) => setState(() => _search = value),
                  decoration: const InputDecoration(
                    hintText: 'Search employee name, ID, or date…',
                    prefixIcon: Icon(Icons.search_rounded),
                  ),
                ),
                const SizedBox(height: 10),
              ],
              SingleChildScrollView(
                scrollDirection: Axis.horizontal,
                child: Row(
                  children: [
                    'All',
                    'Present',
                    'Absent',
                    'Late',
                    'Half Day',
                    'Holiday',
                    'Week Off',
                    'Missed Out',
                  ]
                      .map((st) => Padding(
                            padding: const EdgeInsets.only(right: 8),
                            child: FilterChip(
                              selected: _statusFilter == st,
                              label: Text(st),
                              onSelected: (_) =>
                                  setState(() => _statusFilter = st),
                            ),
                          ))
                      .toList(),
                ),
              ),
              const SizedBox(height: 12),
              if (filtered.isEmpty)
                Padding(
                  padding: const EdgeInsets.only(top: 32),
                  child: EmptyState(
                    icon: Icons.fact_check_outlined,
                    title: 'No attendance logs for $periodLabel',
                    message:
                        'Use the month arrows above to view other months or clear active filters.',
                  ),
                )
              else
                ...filtered.map((record) {
                  if (record['isCalendarDay'] == true) {
                    return _CalendarOffDayCard(
                      record: record,
                      showEmployeeContext:
                          showEmployee && matchedSingleEmployee == null,
                      onTap: () => _open(
                        record,
                        _employeeName(record, data.names),
                        user.canCorrectAttendance &&
                            record['isCompanyWideCalendarDay'] != true,
                      ),
                    );
                  }

                  final date = _date(record);
                  final status = _text(record, ['status'], 'Unknown');
                  final checkIn =
                      _formatPunch(_text(record, ['checkIn', 'check_in'], '—'));
                  final checkOut = _formatPunch(
                      _text(record, ['checkOut', 'check_out'], '—'));
                  final address = _text(
                      record, ['locationAddress', 'location_address'], '');
                  final empName = _employeeName(record, data.names);
                  final empCode = data.codes[
                          _text(record, ['employeeId', 'employee_id'], '')
                              .toLowerCase()] ??
                      _text(record, ['employeeId', 'employee_id'], '');
                  final method = _text(record, ['method'], '');
                  final recordOt = _evaluateRecordOt(
                    record,
                    data,
                    fallbackEmpId: user.employeeId,
                    fallbackUserId: user.id,
                    fallbackDept: user.department ?? '',
                    fallbackRole: user.role,
                  );
                  final hasFaceHint = method.toLowerCase().contains('face') ||
                      record['faceVerified'] == true ||
                      record['face_verified'] == true ||
                      _text(record, ['checkInPhoto', 'check_in_photo'], '')
                          .isNotEmpty ||
                      _text(record, ['checkOutPhoto', 'check_out_photo'], '')
                          .isNotEmpty;

                  return Card(
                    margin: const EdgeInsets.only(bottom: 10),
                    clipBehavior: Clip.antiAlias,
                    child: InkWell(
                      onTap: () => _open(
                        record,
                        empName,
                        user.canCorrectAttendance,
                        otResult: recordOt,
                      ),
                      child: Padding(
                        padding: const EdgeInsets.all(14),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Row(
                              children: [
                                if (showEmployee) ...[
                                  CircleAvatar(
                                    radius: 17,
                                    backgroundColor: scheme.primaryContainer,
                                    child: Text(
                                      initialsOf(empName),
                                      style: TextStyle(
                                        fontSize: 11.5,
                                        fontWeight: FontWeight.w800,
                                        color: scheme.onPrimaryContainer,
                                      ),
                                    ),
                                  ),
                                  const SizedBox(width: 10),
                                ],
                                Expanded(
                                  child: Column(
                                    crossAxisAlignment:
                                        CrossAxisAlignment.start,
                                    children: [
                                      Text(
                                        showEmployee ? empName : date,
                                        maxLines: 1,
                                        overflow: TextOverflow.ellipsis,
                                        style: const TextStyle(
                                          fontSize: 15,
                                          fontWeight: FontWeight.w800,
                                        ),
                                      ),
                                      if (showEmployee)
                                        Text(
                                          '$date${empCode.isEmpty ? '' : ' · $empCode'}',
                                          style: Theme.of(context)
                                              .textTheme
                                              .bodySmall,
                                        ),
                                    ],
                                  ),
                                ),
                                StatusPill(status),
                              ],
                            ),
                            const SizedBox(height: 12),
                            Row(
                              children: [
                                Expanded(
                                    child: _PunchTime(
                                        label: 'Punch In', value: checkIn)),
                                Expanded(
                                    child: _PunchTime(
                                        label: 'Punch Out', value: checkOut)),
                                if (hasFaceHint)
                                  Container(
                                    padding: const EdgeInsets.symmetric(
                                      horizontal: 8,
                                      vertical: 4,
                                    ),
                                    decoration: BoxDecoration(
                                      color: AppTokens.pastelFor(
                                          context, AppTokens.pastelMint),
                                      borderRadius: BorderRadius.circular(999),
                                    ),
                                    child: Row(
                                      mainAxisSize: MainAxisSize.min,
                                      children: [
                                        Icon(
                                          Icons.photo_camera_outlined,
                                          size: 13,
                                          color: scheme.primary,
                                        ),
                                        const SizedBox(width: 4),
                                        Text(
                                          'Photos',
                                          style: TextStyle(
                                            fontSize: 11,
                                            fontWeight: FontWeight.w700,
                                            color: scheme.primary,
                                          ),
                                        ),
                                      ],
                                    ),
                                  ),
                              ],
                            ),
                            if (address.isNotEmpty) ...[
                              const SizedBox(height: 8),
                              Row(
                                children: [
                                  Icon(
                                    Icons.location_on_outlined,
                                    size: 15,
                                    color: scheme.onSurfaceVariant,
                                  ),
                                  const SizedBox(width: 5),
                                  Expanded(
                                    child: Text(
                                      address,
                                      maxLines: 1,
                                      overflow: TextOverflow.ellipsis,
                                      style:
                                          Theme.of(context).textTheme.bodySmall,
                                    ),
                                  ),
                                ],
                              ),
                            ],
                            Builder(
                              builder: (context) {
                                final attMethod = _text(
                                  record,
                                  [
                                    'attendanceMethod',
                                    'attendance_method_used',
                                    'method'
                                  ],
                                  '',
                                );
                                final travelKmRaw = record['travelKm'];
                                final trackStatus = _text(
                                  record,
                                  ['trackingSessionStatus', 'trackingStatus'],
                                  '',
                                );
                                final gpsQuality = _text(
                                  record,
                                  ['gpsQuality', 'gps_quality'],
                                  '',
                                );
                                final isTrack = attMethod
                                        .toLowerCase()
                                        .contains('tracking') ||
                                    travelKmRaw is num ||
                                    trackStatus.isNotEmpty;
                                if (attMethod.isEmpty &&
                                    !isTrack &&
                                    !(recordOt.isEligible && recordOt.otMinutes > 0)) {
                                  return const SizedBox.shrink();
                                }
                                return Padding(
                                  padding: const EdgeInsets.only(top: 8),
                                  child: Wrap(
                                    spacing: 6,
                                    runSpacing: 4,
                                    children: [
                                      if (recordOt.isEligible &&
                                          recordOt.otMinutes > 0)
                                        Container(
                                          padding: const EdgeInsets.symmetric(
                                            horizontal: 8,
                                            vertical: 3,
                                          ),
                                          decoration: BoxDecoration(
                                            color: AppTokens.pastelFor(
                                                context, AppTokens.pastelLavender),
                                            borderRadius:
                                                BorderRadius.circular(999),
                                          ),
                                          child: Text(
                                            'OT ${recordOt.otDurationLabel}',
                                            style: const TextStyle(
                                              fontSize: 11,
                                              fontWeight: FontWeight.w700,
                                              color: AppTokens.violet,
                                            ),
                                          ),
                                        ),
                                      if (attMethod.isNotEmpty)
                                        Container(
                                          padding: const EdgeInsets.symmetric(
                                            horizontal: 8,
                                            vertical: 3,
                                          ),
                                          decoration: BoxDecoration(
                                            color: isTrack
                                                ? const Color(0xFFECFEFF)
                                                : scheme
                                                    .surfaceContainerHighest,
                                            borderRadius:
                                                BorderRadius.circular(999),
                                          ),
                                          child: Text(
                                            attMethod,
                                            style: TextStyle(
                                              fontSize: 11,
                                              fontWeight: FontWeight.w700,
                                              color: isTrack
                                                  ? AppTokens.brandPrimary
                                                  : scheme.onSurfaceVariant,
                                            ),
                                          ),
                                        ),
                                      if (isTrack && travelKmRaw is num)
                                        Container(
                                          padding: const EdgeInsets.symmetric(
                                            horizontal: 8,
                                            vertical: 3,
                                          ),
                                          decoration: BoxDecoration(
                                            color: const Color(0xFFECFEFF),
                                            borderRadius:
                                                BorderRadius.circular(999),
                                          ),
                                          child: Text(
                                            '${travelKmRaw.toDouble().toStringAsFixed(2)} km${trackStatus.isNotEmpty ? ' · $trackStatus' : ''}',
                                            style: const TextStyle(
                                              fontSize: 11,
                                              fontWeight: FontWeight.w700,
                                              color: AppTokens.brandPrimary,
                                            ),
                                          ),
                                        ),
                                      if (isTrack && gpsQuality.isNotEmpty)
                                        Text(
                                          gpsQuality,
                                          style: Theme.of(context)
                                              .textTheme
                                              .labelSmall,
                                        ),
                                    ],
                                  ),
                                );
                              },
                            ),
                          ],
                        ),
                      ),
                    ),
                  );
                }),
            ],
          ),
        );
      },
    );
  }
}

class _MonthStatCell extends StatelessWidget {
  const _MonthStatCell({
    required this.label,
    required this.value,
    required this.color,
    this.selected = false,
    this.onTap,
  });

  final String label;
  final String value;
  final Color color;
  final bool selected;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) => Expanded(
        child: InkWell(
          borderRadius: BorderRadius.circular(10),
          onTap: onTap,
          child: Container(
            padding: const EdgeInsets.symmetric(vertical: 4, horizontal: 2),
            decoration: selected
                ? BoxDecoration(
                    color: color.withValues(alpha: 0.10),
                    borderRadius: BorderRadius.circular(10),
                  )
                : null,
            child: Column(
              children: [
                Text(
                  value,
                  style: AppTokens.kpiStyle(context, size: 17, color: color),
                ),
                const SizedBox(height: 2),
                Text(
                  label,
                  maxLines: 1,
                  softWrap: false,
                  overflow: TextOverflow.ellipsis,
                  style: Theme.of(context).textTheme.labelSmall?.copyWith(
                        fontSize: 11,
                        fontWeight:
                            selected ? FontWeight.w800 : FontWeight.w600,
                        color: selected ? color : null,
                      ),
                ),
              ],
            ),
          ),
        ),
      );
}

class _AttendanceLogData {
  const _AttendanceLogData({
    required this.records,
    required this.names,
    required this.codes,
    required this.employeesByKey,
    required this.holidays,
    required this.weeklySchedules,
    required this.leaves,
    this.selfProfile,
    this.departmentOtPolicies = const [],
    this.employeeOtPolicies = const [],
    this.overtimePolicy,
    this.payrollConfig,
    this.overtimeRecords = const [],
  });
  final List<Map<String, dynamic>> records;
  final Map<String, String> names;
  final Map<String, String> codes;
  final Map<String, Map<String, dynamic>> employeesByKey;
  final List<Map<String, dynamic>> holidays;
  final List<Map<String, dynamic>> weeklySchedules;
  final List<Map<String, dynamic>> leaves;
  final Map<String, dynamic>? selfProfile;
  final List<Map<String, dynamic>> departmentOtPolicies;
  final List<Map<String, dynamic>> employeeOtPolicies;
  final Map<String, dynamic>? overtimePolicy;
  final Map<String, dynamic>? payrollConfig;
  final List<Map<String, dynamic>> overtimeRecords;
}

class _AttendanceDetail extends ConsumerStatefulWidget {
  const _AttendanceDetail({
    required this.record,
    required this.employeeName,
    required this.canCorrect,
    this.otResult,
  });

  final Map<String, dynamic> record;
  final String employeeName;
  final bool canCorrect;
  final SingleRecordOtResult? otResult;

  @override
  ConsumerState<_AttendanceDetail> createState() => _AttendanceDetailState();
}

class _AttendanceDetailState extends ConsumerState<_AttendanceDetail> {
  String _checkInPhoto = '';
  String _checkOutPhoto = '';
  bool _loadingPhotos = false;

  @override
  void initState() {
    super.initState();
    if (widget.record['isCalendarDay'] == true) return;
    _checkInPhoto =
        _text(widget.record, ['checkInPhoto', 'check_in_photo'], '');
    _checkOutPhoto =
        _text(widget.record, ['checkOutPhoto', 'check_out_photo'], '');
    if (_checkInPhoto.isEmpty || _checkOutPhoto.isEmpty) {
      _loadPhotos();
    }
  }

  Future<void> _loadPhotos() async {
    final recordId = _text(widget.record, ['id'], '');
    final empId = _text(widget.record, ['employeeId', 'employee_id'], '');
    final dateIso = _isoDate(widget.record);
    if (recordId.isEmpty && empId.isEmpty) return;
    setState(() => _loadingPhotos = true);
    try {
      final fetched =
          await ref.read(hrmsRepositoryProvider).attendanceRecordPhotos(
                recordId,
                employeeId: empId.isEmpty ? null : empId,
                dateIso: dateIso.isEmpty ? null : dateIso,
              );
      if (!mounted) return;
      setState(() {
        if (_checkInPhoto.isEmpty && fetched.checkInPhoto.isNotEmpty) {
          _checkInPhoto = fetched.checkInPhoto;
        }
        if (_checkOutPhoto.isEmpty && fetched.checkOutPhoto.isNotEmpty) {
          _checkOutPhoto = fetched.checkOutPhoto;
        }
      });
    } catch (_) {
      // Ignore if photos cannot be fetched on older schemas or stubs.
    } finally {
      if (mounted) setState(() => _loadingPhotos = false);
    }
  }

  void _openFullScreenPhoto(String title, String photoValue) {
    showDialog<void>(
      context: context,
      barrierColor: Colors.black87,
      builder: (ctx) => Dialog.fullscreen(
        backgroundColor: Colors.black,
        child: SafeArea(
          child: Column(
            children: [
              Padding(
                padding:
                    const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                child: Row(
                  children: [
                    IconButton(
                      onPressed: () => Navigator.pop(ctx),
                      icon:
                          const Icon(Icons.close_rounded, color: Colors.white),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Text(
                        title,
                        style: const TextStyle(
                          color: Colors.white,
                          fontSize: 16,
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                    ),
                  ],
                ),
              ),
              Expanded(
                child: InteractiveViewer(
                  minScale: 0.8,
                  maxScale: 4.0,
                  child: Center(
                    child: _AttendancePhoto(
                      value: photoValue,
                      fit: BoxFit.contain,
                      height: null,
                    ),
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Future<void> _openCorrectionSheet() async {
    final record = widget.record;
    var status = _normalizeStatus(_text(record, ['status'], 'Present'));
    TimeOfDay? checkIn = _parseTime(_text(record, ['checkIn', 'check_in'], ''));
    TimeOfDay? checkOut =
        _parseTime(_text(record, ['checkOut', 'check_out'], ''));
    var saving = false;

    final saved = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (context) => StatefulBuilder(
        builder: (context, setModalState) => Padding(
          padding: EdgeInsets.fromLTRB(
            20,
            8,
            20,
            MediaQuery.viewInsetsOf(context).bottom + 24,
          ),
          child: SingleChildScrollView(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text('Correct Attendance',
                    style: Theme.of(context).textTheme.titleLarge),
                const SizedBox(height: 4),
                Text(
                  '${widget.employeeName} · ${_date(record)}',
                  style: Theme.of(context).textTheme.bodySmall,
                ),
                const SizedBox(height: 16),
                DropdownButtonFormField<String>(
                  initialValue: status,
                  decoration:
                      const InputDecoration(labelText: 'Attendance Status'),
                  items: const [
                    'Present',
                    'Late',
                    'Half Day',
                    'Paid Leave',
                    'Absent',
                    'Work From Home',
                    'Field Visit',
                    'Missed Punch-Out',
                  ]
                      .map((s) => DropdownMenuItem(value: s, child: Text(s)))
                      .toList(),
                  onChanged: (v) {
                    if (v != null) setModalState(() => status = v);
                  },
                ),
                const SizedBox(height: 14),
                Row(
                  children: [
                    Expanded(
                      child: OutlinedButton.icon(
                        onPressed: () async {
                          final picked = await showTimePicker(
                            context: context,
                            initialTime:
                                checkIn ?? const TimeOfDay(hour: 9, minute: 30),
                          );
                          if (picked != null) {
                            setModalState(() => checkIn = picked);
                          }
                        },
                        icon: const Icon(Icons.login_rounded, size: 18),
                        label: Text(checkIn == null
                            ? 'Check-In'
                            : checkIn!.format(context)),
                      ),
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: OutlinedButton.icon(
                        onPressed: () async {
                          final picked = await showTimePicker(
                            context: context,
                            initialTime: checkOut ??
                                const TimeOfDay(hour: 18, minute: 30),
                          );
                          if (picked != null) {
                            setModalState(() => checkOut = picked);
                          }
                        },
                        icon: const Icon(Icons.logout_rounded, size: 18),
                        label: Text(checkOut == null
                            ? 'Check-Out'
                            : checkOut!.format(context)),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 18),
                FilledButton.icon(
                  onPressed: saving
                      ? null
                      : () async {
                          setModalState(() => saving = true);
                          try {
                            final isoDate = _isoDate(record).isNotEmpty
                                ? _isoDate(record)
                                : DateFormat('yyyy-MM-dd')
                                    .format(DateTime.now());
                            String? fmtTime(TimeOfDay? t) {
                              if (t == null) return null;
                              final hh = t.hour.toString().padLeft(2, '0');
                              final mm = t.minute.toString().padLeft(2, '0');
                              return '$hh:$mm';
                            }

                            await ref
                                .read(hrmsRepositoryProvider)
                                .correctAttendance({
                              'employeeId': _text(
                                  record, ['employeeId', 'employee_id'], ''),
                              'date': isoDate,
                              'status':
                                  status == 'On Duty' ? 'Field Visit' : status,
                              if (checkIn != null) 'checkIn': fmtTime(checkIn),
                              if (checkOut != null)
                                'checkOut': fmtTime(checkOut),
                              'reason': 'Manual Attendance Update',
                            });
                            ref
                                .read(hrmsRepositoryProvider)
                                .invalidatePayrollCache();
                            if (!context.mounted) return;
                            Navigator.pop(context, true);
                          } catch (error) {
                            if (!context.mounted) return;
                            ScaffoldMessenger.of(context).showSnackBar(
                              SnackBar(
                                content: Text(error.toString()),
                                backgroundColor:
                                    Theme.of(context).colorScheme.error,
                              ),
                            );
                          } finally {
                            if (context.mounted) {
                              setModalState(() => saving = false);
                            }
                          }
                        },
                  icon: const Icon(Icons.save_outlined),
                  label: Text(saving ? 'Saving…' : 'Save Attendance'),
                ),
              ],
            ),
          ),
        ),
      ),
    );
    if (saved == true && mounted) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Attendance record updated.')),
      );
      Navigator.pop(context, true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final record = widget.record;
    if (record['isCalendarDay'] == true) {
      final calType = _text(record, ['calendarType'], '').toLowerCase();
      final rawStatusLower = _text(record, ['status'], '').toLowerCase();
      final isAbsent = calType == 'absent' || rawStatusLower == 'absent';
      final isLeave = calType == 'leave' || rawStatusLower.contains('leave');
      final isHoliday = !isAbsent &&
          !isLeave &&
          (calType == 'holiday' || rawStatusLower.contains('holiday'));
      final isUpcoming = record['isUpcoming'] == true;
      final isWeekOffAlso = record['isWeekOffAlso'] == true;
      final dayName = _text(record, ['dayName'], '');
      final holidayName = _text(record, ['holidayName'], 'Public Holiday');
      final holidayType = _text(record, ['holidayType'], 'Company Holiday');
      final holidayDesc = _text(record, ['holidayDescription'], '');
      final statusLabel = _text(
        record,
        ['status'],
        isAbsent
            ? 'Absent'
            : isLeave
                ? 'On Leave'
                : isHoliday
                    ? 'Holiday'
                    : 'Week Off',
      );
      final accent = isAbsent
          ? AppTokens.danger
          : isLeave
              ? AppTokens.warning
              : isHoliday
                  ? AppTokens.info
                  : const Color(0xFF7C3AED);
      final icon = isAbsent
          ? Icons.event_busy_rounded
          : isLeave
              ? Icons.event_available_rounded
              : isHoliday
                  ? Icons.celebration_rounded
                  : Icons.weekend_rounded;
      final sheetTitle = isAbsent
          ? (widget.employeeName.isNotEmpty && widget.employeeName != 'Employee'
              ? '${widget.employeeName} · Absent'
              : 'Absent')
          : isLeave
              ? holidayName
              : isHoliday
                  ? holidayName
                  : '$dayName · Weekly Off';

      return Padding(
        padding: const EdgeInsets.fromLTRB(20, 4, 20, 32),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                Container(
                  width: 44,
                  height: 44,
                  decoration: BoxDecoration(
                    color: accent.withValues(alpha: 0.12),
                    borderRadius: BorderRadius.circular(12),
                  ),
                  child: Icon(
                    icon,
                    color: accent,
                    size: 22,
                  ),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        sheetTitle,
                        style: Theme.of(context)
                            .textTheme
                            .titleLarge
                            ?.copyWith(fontWeight: FontWeight.w800),
                      ),
                      Text(
                        '${_date(record)}${dayName.isNotEmpty && (isHoliday || isAbsent || isLeave) ? ' · $dayName' : ''}',
                        style: Theme.of(context).textTheme.bodySmall,
                      ),
                    ],
                  ),
                ),
                StatusPill(statusLabel),
              ],
            ),
            const SizedBox(height: 16),
            Card(
              child: Padding(
                padding: const EdgeInsets.all(16),
                child: Column(
                  children: [
                    DetailKeyValueRow(
                      label: 'Date',
                      value: _date(record),
                    ),
                    if (dayName.isNotEmpty)
                      DetailKeyValueRow(label: 'Day', value: dayName),
                    if ((isAbsent || isLeave) &&
                        widget.employeeName.isNotEmpty &&
                        widget.employeeName != 'Employee')
                      DetailKeyValueRow(
                        label: 'Employee',
                        value: widget.employeeName,
                      ),
                    DetailKeyValueRow(
                      label: 'Category',
                      value: isAbsent
                          ? 'Absent (Working Day)'
                          : isLeave
                              ? '$holidayName (Approved Leave)'
                              : isHoliday
                                  ? (isWeekOffAlso
                                      ? '$holidayType · Weekly Off'
                                      : holidayType)
                                  : 'Scheduled Weekly Off',
                    ),
                    if (holidayDesc.isNotEmpty)
                      DetailKeyValueRow(
                        label: 'Details',
                        value: holidayDesc,
                      ),
                    DetailKeyValueRow(
                      label: 'Attendance',
                      value: isAbsent
                          ? 'No punch recorded on this working day'
                          : isLeave
                              ? 'Approved leave — no punch required'
                              : isUpcoming
                                  ? 'Upcoming scheduled off day'
                                  : 'No punch required',
                    ),
                  ],
                ),
              ),
            ),
            if (widget.canCorrect && !isUpcoming) ...[
              const SizedBox(height: 14),
              FilledButton.tonalIcon(
                onPressed: _openCorrectionSheet,
                icon: const Icon(Icons.edit_calendar_outlined),
                label: Text(
                  isAbsent
                      ? 'Mark Present / Correct Attendance'
                      : 'Log Worked Punch / Correct Status',
                ),
              ),
            ],
          ],
        ),
      );
    }

    final lat = _number(record, ['locationLat', 'location_lat']);
    final lng = _number(record, ['locationLng', 'location_lng']);
    final address = _text(record, ['locationAddress', 'location_address'], '');
    final checkInStr =
        _formatPunch(_text(record, ['checkIn', 'check_in'], '—'));
    final checkOutStr =
        _formatPunch(_text(record, ['checkOut', 'check_out'], '—'));

    return FractionallySizedBox(
      heightFactor: .93,
      child: ListView(
        padding: const EdgeInsets.fromLTRB(20, 4, 20, 40),
        children: [
          Row(
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      widget.employeeName,
                      style: Theme.of(context)
                          .textTheme
                          .titleLarge
                          ?.copyWith(fontWeight: FontWeight.w800),
                    ),
                    Text(_date(record),
                        style: Theme.of(context).textTheme.bodySmall),
                  ],
                ),
              ),
              StatusPill(_text(record, ['status'], 'Unknown')),
            ],
          ),
          const SizedBox(height: 16),
          if (widget.canCorrect) ...[
            SizedBox(
              width: double.infinity,
              child: FilledButton.tonalIcon(
                onPressed: _openCorrectionSheet,
                icon: const Icon(Icons.edit_calendar_outlined),
                label: const Text('Correct Attendance Time & Status'),
              ),
            ),
            const SizedBox(height: 14),
          ],
          Card(
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Column(
                children: [
                  DetailKeyValueRow(label: 'Punch In', value: checkInStr),
                  DetailKeyValueRow(label: 'Punch Out', value: checkOutStr),
                  DetailKeyValueRow(
                    label: 'Working Hours',
                    value: () {
                      final mins = widget.otResult?.workedMinutes ??
                          OvertimeCalculator.resolveWorkedMinutes(record);
                      return mins > 0
                          ? OvertimeCalculator.formatMinutesToHoursAndMinutes(mins)
                          : '0h 00m';
                    }(),
                  ),
                  DetailKeyValueRow(
                    label: 'Attendance Method',
                    value: _text(
                      record,
                      ['attendanceMethod', 'attendance_method_used', 'method'],
                      'Face Attendance',
                    ),
                  ),
                  if (_text(record, ['checkInLocation', 'check_in_address'], '')
                      .isNotEmpty)
                    DetailKeyValueRow(
                      label: 'Punch In Address',
                      value: _text(
                        record,
                        ['checkInLocation', 'check_in_address'],
                        '',
                      ),
                    ),
                  if (_text(
                          record, ['checkOutLocation', 'check_out_address'], '')
                      .isNotEmpty)
                    DetailKeyValueRow(
                      label: 'Punch Out Address',
                      value: _text(
                        record,
                        ['checkOutLocation', 'check_out_address'],
                        '',
                      ),
                    ),
                  if (record['travelKm'] is num)
                    DetailKeyValueRow(
                      label: 'Travel KM',
                      value:
                          '${(record['travelKm'] as num).toDouble().toStringAsFixed(2)} km',
                    ),
                  if (_text(record, ['trackingSessionStatus', 'trackingStatus'],
                          '')
                      .isNotEmpty)
                    DetailKeyValueRow(
                      label: 'Tracking Status',
                      value: _text(
                        record,
                        ['trackingSessionStatus', 'trackingStatus'],
                        '',
                      ),
                    ),
                  if (_text(record, ['gpsQuality', 'gps_quality'], '')
                      .isNotEmpty)
                    DetailKeyValueRow(
                      label: 'GPS Quality',
                      value: _text(record, ['gpsQuality', 'gps_quality'], ''),
                    ),
                  DetailKeyValueRow(
                      label: 'Late Status',
                      value: _text(record, ['lateStatus', 'late_status'], '')),
                  DetailKeyValueRow(
                    label: 'Overtime',
                    value: () {
                      final ot = widget.otResult;
                      if (ot == null) return '0h 00m';
                      if (ot.isCeo || !ot.isEligible) return 'Not Eligible';
                      if (ot.otMinutes <= 0) return '0h 00m';
                      return '${ot.otDurationLabel} (${OvertimeCalculator.formatKpiHours(ot.otHours)} hrs)';
                    }(),
                  ),
                  if (widget.otResult != null &&
                      widget.otResult!.isEligible &&
                      widget.otResult!.otAmount > 0)
                    DetailKeyValueRow(
                      label: 'Overtime Pay',
                      value: formatInr(widget.otResult!.otAmount),
                    ),
                ],
              ),
            ),
          ),

          // Face Attendance Punch In & Punch Out Photos
          const SizedBox(height: 18),
          Row(
            children: [
              Expanded(
                child: Text(
                  'Face Attendance Photos',
                  style: Theme.of(context).textTheme.titleMedium,
                ),
              ),
              if (_loadingPhotos)
                const SizedBox(
                  width: 16,
                  height: 16,
                  child: CircularProgressIndicator(strokeWidth: 2),
                ),
            ],
          ),
          const SizedBox(height: 10),
          if (_loadingPhotos && _checkInPhoto.isEmpty && _checkOutPhoto.isEmpty)
            const Card(
              child: Padding(
                padding: EdgeInsets.all(20),
                child: Center(
                  child: Text('Loading Punch In & Punch Out photos…'),
                ),
              ),
            )
          else if (_checkInPhoto.isEmpty && _checkOutPhoto.isEmpty)
            const Card(
              child: Padding(
                padding: EdgeInsets.all(14),
                child: Text(
                  'No Face Attendance photos were captured for this record.',
                ),
              ),
            )
          else
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Expanded(
                  child: _FacePhotoCard(
                    title: 'Punch In Photo',
                    subtitle: checkInStr,
                    photoValue: _checkInPhoto,
                    emptyText: 'No Punch In photo',
                    onTap: _checkInPhoto.isNotEmpty
                        ? () => _openFullScreenPhoto(
                              'Punch In · $checkInStr',
                              _checkInPhoto,
                            )
                        : null,
                  ),
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: _FacePhotoCard(
                    title: 'Punch Out Photo',
                    subtitle: checkOutStr,
                    photoValue: _checkOutPhoto,
                    emptyText: 'No Punch Out photo',
                    onTap: _checkOutPhoto.isNotEmpty
                        ? () => _openFullScreenPhoto(
                              'Punch Out · $checkOutStr',
                              _checkOutPhoto,
                            )
                        : null,
                  ),
                ),
              ],
            ),

          const SizedBox(height: 18),
          Text('GPS Proof', style: Theme.of(context).textTheme.titleMedium),
          const SizedBox(height: 8),
          if (lat != null && lng != null) ...[
            ClipRRect(
              borderRadius: BorderRadius.circular(AppTokens.radiusCard),
              child: SizedBox(
                height: 210,
                child: FlutterMap(
                  options: MapOptions(
                    initialCenter: LatLng(lat, lng),
                    initialZoom: 16,
                    interactionOptions: const InteractionOptions(
                      flags: InteractiveFlag.pinchZoom | InteractiveFlag.drag,
                    ),
                  ),
                  children: [
                    TileLayer(
                      urlTemplate:
                          'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
                      userAgentPackageName: 'com.businz.hrms',
                    ),
                    MarkerLayer(markers: [
                      Marker(
                        point: LatLng(lat, lng),
                        width: 44,
                        height: 44,
                        child: const Icon(Icons.location_pin,
                            size: 42, color: AppTokens.danger),
                      ),
                    ]),
                  ],
                ),
              ),
            ),
            const SizedBox(height: 6),
            Text(
              address.isEmpty
                  ? '${lat.toStringAsFixed(6)}, ${lng.toStringAsFixed(6)}'
                  : address,
              style: Theme.of(context).textTheme.bodySmall,
            ),
          ] else
            const Card(
              child: Padding(
                padding: EdgeInsets.all(14),
                child: Text('No GPS coordinates recorded for this entry.'),
              ),
            ),
        ],
      ),
    );
  }

  static String _normalizeStatus(String raw) {
    final low = raw.toLowerCase();
    if (low.contains('half')) return 'Half Day';
    if (low.contains('paid')) return 'Paid Leave';
    if (low.contains('absent')) return 'Absent';
    if (low.contains('work from') || low == 'wfh') return 'Work From Home';
    if (low.contains('duty') || low.contains('field')) return 'On Duty';
    if (low.contains('miss') || low == 'mu') return 'Missed Punch-Out';
    return 'Present';
  }

  static TimeOfDay? _parseTime(String raw) {
    final parsed = DateTime.tryParse(raw);
    if (parsed != null) {
      final local = parsed.toLocal();
      return TimeOfDay(hour: local.hour, minute: local.minute);
    }
    final match = RegExp(r'(\d{1,2}):(\d{2})\s*(AM|PM)?', caseSensitive: false)
        .firstMatch(raw);
    if (match == null) return null;
    var h = int.tryParse(match.group(1)!) ?? 9;
    final m = int.tryParse(match.group(2)!) ?? 0;
    final mer = match.group(3)?.toUpperCase();
    if (mer == 'PM' && h < 12) h += 12;
    if (mer == 'AM' && h == 12) h = 0;
    return TimeOfDay(hour: h.clamp(0, 23), minute: m.clamp(0, 59));
  }
}

class _FacePhotoCard extends StatelessWidget {
  const _FacePhotoCard({
    required this.title,
    required this.subtitle,
    required this.photoValue,
    required this.emptyText,
    this.onTap,
  });

  final String title;
  final String subtitle;
  final String photoValue;
  final String emptyText;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Container(
      decoration: BoxDecoration(
        color: scheme.surface,
        borderRadius: BorderRadius.circular(AppTokens.radiusCard),
        border: Border.all(color: scheme.outlineVariant),
        boxShadow: AppTokens.cardShadow(context),
      ),
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: onTap,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (photoValue.isNotEmpty)
              Stack(
                children: [
                  _AttendancePhoto(value: photoValue, height: 170),
                  Positioned(
                    right: 8,
                    bottom: 8,
                    child: Container(
                      padding: const EdgeInsets.all(5),
                      decoration: BoxDecoration(
                        color: Colors.black.withValues(alpha: 0.55),
                        shape: BoxShape.circle,
                      ),
                      child: const Icon(
                        Icons.zoom_in_rounded,
                        size: 16,
                        color: Colors.white,
                      ),
                    ),
                  ),
                ],
              )
            else
              Container(
                height: 170,
                color: scheme.surfaceContainer,
                child: Column(
                  mainAxisAlignment: MainAxisAlignment.center,
                  children: [
                    Icon(
                      Icons.no_photography_outlined,
                      size: 28,
                      color: scheme.onSurfaceVariant,
                    ),
                    const SizedBox(height: 6),
                    Text(
                      emptyText,
                      textAlign: TextAlign.center,
                      style: Theme.of(context).textTheme.labelSmall,
                    ),
                  ],
                ),
              ),
            Padding(
              padding: const EdgeInsets.fromLTRB(10, 9, 10, 10),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    title,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(
                      fontSize: 12.5,
                      fontWeight: FontWeight.w800,
                    ),
                  ),
                  const SizedBox(height: 2),
                  Text(
                    subtitle,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: Theme.of(context).textTheme.labelSmall,
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _AttendancePhoto extends StatelessWidget {
  const _AttendancePhoto({
    required this.value,
    this.height = 240,
    this.fit = BoxFit.cover,
  });

  final String value;
  final double? height;
  final BoxFit fit;

  @override
  Widget build(BuildContext context) {
    final trimmed = value.trim();
    final bytes = decodeAttendancePhotoBytes(trimmed);
    if (bytes != null) {
      return Image.memory(
        bytes,
        height: height,
        width: double.infinity,
        fit: fit,
        errorBuilder: (_, __, ___) => SizedBox(
          height: height ?? 140,
          child: const Center(child: Text('Attendance photo unavailable.')),
        ),
      );
    }
    final resolvedUrl = resolveAttendancePhotoUrl(trimmed);
    if (resolvedUrl != null) {
      return Image.network(
        resolvedUrl,
        height: height,
        width: double.infinity,
        fit: fit,
        errorBuilder: (_, __, ___) => SizedBox(
          height: height ?? 140,
          child: const Center(child: Text('Attendance photo unavailable.')),
        ),
      );
    }
    return SizedBox(
      height: height ?? 140,
      child: const Center(child: Text('Unsupported photo format.')),
    );
  }
}

/// Resolves absolute `http(s)://` URLs or server-relative upload paths
/// (e.g. `/uploads/...`, `/api/...`) against [AppConfig.apiOrigin].
/// NOTE: Raw JPEG base64 strings start with `/9j/`, so we must NOT match
/// arbitrary strings starting with `/`.
String? resolveAttendancePhotoUrl(String value) {
  final trimmed = value.trim();
  if (trimmed.isEmpty) return null;
  if (trimmed.startsWith('https://') || trimmed.startsWith('http://')) {
    return trimmed;
  }
  if (trimmed.startsWith('/9j/')) return null;
  if (trimmed.startsWith('/uploads/') ||
      trimmed.startsWith('/api/') ||
      trimmed.startsWith('/static/') ||
      trimmed.startsWith('/files/') ||
      trimmed.startsWith('/images/')) {
    return '${AppConfig.apiOrigin}$trimmed';
  }
  return null;
}

/// Decodes either a `data:image/...;base64,...` data URI or a legacy raw base64
/// image payload into raw bytes for `Image.memory`.
Uint8List? decodeAttendancePhotoBytes(String value) {
  try {
    final trimmed = value.trim();
    if (trimmed.isEmpty || resolveAttendancePhotoUrl(trimmed) != null) {
      return null;
    }
    final commaIdx = trimmed.indexOf(',');
    final encoded = (trimmed.startsWith('data:') && commaIdx != -1
            ? trimmed.substring(commaIdx + 1)
            : trimmed)
        .replaceAll(RegExp(r'\s+'), '');
    if (encoded.length < 40) return null;
    return base64Decode(base64.normalize(encoded));
  } catch (_) {
    return null;
  }
}

class _PunchTime extends StatelessWidget {
  const _PunchTime({required this.label, required this.value});
  final String label;
  final String value;

  @override
  Widget build(BuildContext context) => Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(label, style: Theme.of(context).textTheme.labelSmall),
          const SizedBox(height: 2),
          Text(
            value,
            style: const TextStyle(
              fontSize: 15,
              fontWeight: FontWeight.w800,
              fontFeatures: [FontFeature.tabularFigures()],
            ),
          ),
        ],
      );
}

String _formatPunch(String raw) {
  if (raw == '—' || raw.isEmpty) return '—';
  final parsed = DateTime.tryParse(raw);
  if (parsed != null) return DateFormat('hh:mm a').format(parsed.toLocal());
  final hm = RegExp(r'^(\d{1,2}):(\d{2})(?::\d{2})?$').firstMatch(raw.trim());
  if (hm != null) {
    final h = int.tryParse(hm.group(1)!) ?? 0;
    final m = int.tryParse(hm.group(2)!) ?? 0;
    if (h >= 0 && h <= 23 && m >= 0 && m <= 59) {
      return DateFormat('hh:mm a').format(DateTime(2026, 1, 1, h, m));
    }
  }
  return raw;
}

String _isoDate(Map<String, dynamic> record) {
  final raw = _text(record, ['shiftDate', 'date', 'shift_date'], '');
  if (raw.isEmpty) return '';
  if (RegExp(r'^\d{4}-\d{2}-\d{2}$').hasMatch(raw)) return raw;
  if (raw.contains('T') &&
      (raw.endsWith('Z') || RegExp(r'[+-]\d{2}:?\d{2}$').hasMatch(raw))) {
    final parsed = DateTime.tryParse(raw);
    if (parsed != null) {
      final ist = parsed.toUtc().add(const Duration(hours: 5, minutes: 30));
      return DateFormat('yyyy-MM-dd').format(ist);
    }
  }
  if (raw.length >= 10 && RegExp(r'^\d{4}-\d{2}-\d{2}').hasMatch(raw)) {
    return raw.substring(0, 10);
  }
  final parsed = DateTime.tryParse(raw);
  return parsed == null ? raw : DateFormat('yyyy-MM-dd').format(parsed);
}

String _date(Map<String, dynamic> record) {
  final iso = _isoDate(record);
  final parsed = DateTime.tryParse(iso);
  return parsed == null ? iso : DateFormat('dd MMM yyyy').format(parsed);
}

String _text(Map<String, dynamic> source, List<String> keys, String fallback) {
  for (final key in keys) {
    final value = source[key];
    if (value != null && value.toString().trim().isNotEmpty) {
      return value.toString().trim();
    }
  }
  return fallback;
}

double? _number(Map<String, dynamic> source, List<String> keys) {
  for (final key in keys) {
    final value = source[key];
    if (value is num) return value.toDouble();
    final parsed = double.tryParse(value?.toString() ?? '');
    if (parsed != null) return parsed;
  }
  return null;
}

class _CalendarOffDayCard extends StatelessWidget {
  const _CalendarOffDayCard({
    required this.record,
    required this.showEmployeeContext,
    required this.onTap,
  });

  final Map<String, dynamic> record;
  final bool showEmployeeContext;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final calType = _text(record, ['calendarType'], '').toLowerCase();
    final rawStatusLower = _text(record, ['status'], '').toLowerCase();
    final isAbsent = calType == 'absent' || rawStatusLower == 'absent';
    final isLeave = calType == 'leave' || rawStatusLower.contains('leave');
    final isHoliday = !isAbsent &&
        !isLeave &&
        (calType == 'holiday' || rawStatusLower.contains('holiday'));
    final isUpcoming = record['isUpcoming'] == true;
    final isWeekOffAlso = record['isWeekOffAlso'] == true;
    final status = _text(
      record,
      ['status'],
      isAbsent
          ? 'Absent'
          : isLeave
              ? 'On Leave'
              : isHoliday
                  ? 'Holiday'
                  : 'Week Off',
    );
    final dateLabel = _date(record);
    final dayName = _text(record, ['dayName'], '');
    final empName = _text(record, ['employeeName', 'employee_name'], '');
    final empCode = _text(record, ['employeeId', 'employee_id'], '');
    final holidayName = _text(record, ['holidayName'], 'Public Holiday');
    final holidayType = _text(record, ['holidayType'], 'Public Holiday');
    final accent = isAbsent
        ? AppTokens.danger
        : isLeave
            ? AppTokens.warning
            : isHoliday
                ? AppTokens.info
                : const Color(0xFF7C3AED);
    final icon = isAbsent
        ? Icons.event_busy_rounded
        : isLeave
            ? Icons.event_available_rounded
            : isHoliday
                ? Icons.celebration_rounded
                : Icons.weekend_rounded;

    final primaryTitle = showEmployeeContext
        ? (isAbsent || isLeave
            ? (empName.isNotEmpty ? empName : dateLabel)
            : (isHoliday ? holidayName : '$dayName · Weekly Off'))
        : dateLabel;

    final subtitleParts = <String>[
      if (showEmployeeContext) dateLabel,
      if (showEmployeeContext && (isAbsent || isLeave) && empCode.isNotEmpty)
        empCode,
      if (isAbsent) ...[
        if (dayName.isNotEmpty && !showEmployeeContext) dayName,
        'No punch recorded',
      ] else if (isLeave) ...[
        if (dayName.isNotEmpty && !showEmployeeContext) dayName,
        '$holidayName · Approved Leave',
      ] else if (isHoliday) ...[
        if (!showEmployeeContext) holidayName,
        if (isWeekOffAlso)
          '${dayName.isNotEmpty ? dayName : 'Sunday'} (Week Off)'
        else
          holidayType,
      ] else ...[
        if (!showEmployeeContext)
          '${dayName.isNotEmpty ? '$dayName · ' : ''}Scheduled Weekly Off'
        else
          'Company Weekly Off',
      ],
      if (isUpcoming) 'Upcoming',
    ];

    return Card(
      margin: const EdgeInsets.only(bottom: 10),
      clipBehavior: Clip.antiAlias,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(AppTokens.radiusCard),
        side: BorderSide(
          color: accent.withValues(alpha: isAbsent ? 0.30 : 0.25),
        ),
      ),
      child: InkWell(
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
          child: Row(
            children: [
              Container(
                width: 40,
                height: 40,
                decoration: BoxDecoration(
                  color: accent.withValues(alpha: 0.12),
                  borderRadius: BorderRadius.circular(11),
                ),
                child: Icon(
                  icon,
                  size: 20,
                  color: accent,
                ),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      primaryTitle,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(
                        fontSize: 15,
                        fontWeight: FontWeight.w800,
                      ),
                    ),
                    const SizedBox(height: 2),
                    Text(
                      subtitleParts.join(' · '),
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: Theme.of(context).textTheme.bodySmall?.copyWith(
                            color: isAbsent
                                ? AppTokens.danger.withValues(alpha: 0.85)
                                : scheme.onSurfaceVariant,
                          ),
                    ),
                  ],
                ),
              ),
              const SizedBox(width: 8),
              StatusPill(status),
            ],
          ),
        ),
      ),
    );
  }
}

/// Normalizes a date value (`YYYY-MM-DD`, ISO timestamp, `DD-MM-YYYY`, or
/// `DD/MM/YYYY`) into a canonical `YYYY-MM-DD` date string.
String? _normalizeDateOnly(dynamic raw) {
  if (raw == null) return null;
  final s = raw.toString().trim();
  if (s.isEmpty || s == '—' || s == '-') return null;
  final ymd = RegExp(r'^(\d{4})-(\d{1,2})-(\d{1,2})').firstMatch(s);
  if (ymd != null) {
    if (s.contains('T') &&
        (s.endsWith('Z') || RegExp(r'[+-]\d{2}:?\d{2}$').hasMatch(s))) {
      final parsed = DateTime.tryParse(s);
      if (parsed != null) {
        final ist = parsed.toUtc().add(const Duration(hours: 5, minutes: 30));
        return DateFormat('yyyy-MM-dd').format(ist);
      }
    }
    final y = int.tryParse(ymd.group(1)!);
    final m = int.tryParse(ymd.group(2)!);
    final d = int.tryParse(ymd.group(3)!);
    if (y != null &&
        m != null &&
        d != null &&
        m >= 1 &&
        m <= 12 &&
        d >= 1 &&
        d <= 31) {
      return '${y.toString().padLeft(4, '0')}-${m.toString().padLeft(2, '0')}-${d.toString().padLeft(2, '0')}';
    }
  }
  final dmy = RegExp(r'^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$').firstMatch(s);
  if (dmy != null) {
    final d = int.tryParse(dmy.group(1)!);
    final m = int.tryParse(dmy.group(2)!);
    final y = int.tryParse(dmy.group(3)!);
    if (y != null &&
        m != null &&
        d != null &&
        m >= 1 &&
        m <= 12 &&
        d >= 1 &&
        d <= 31) {
      return '${y.toString().padLeft(4, '0')}-${m.toString().padLeft(2, '0')}-${d.toString().padLeft(2, '0')}';
    }
  }
  final parsed = DateTime.tryParse(s);
  return parsed == null ? null : DateFormat('yyyy-MM-dd').format(parsed);
}

bool _holidayAppliesToLocation(
  Map<String, dynamic> holiday,
  String? employeeLocation,
) {
  final rawLoc = (holiday['applicableLocation'] ??
          holiday['location'] ??
          holiday['branch'] ??
          '')
      .toString()
      .trim()
      .toLowerCase();
  if (rawLoc.isEmpty ||
      rawLoc == 'all' ||
      rawLoc == 'all locations' ||
      rawLoc == 'all branches' ||
      rawLoc == 'company wide' ||
      rawLoc == 'any') {
    return true;
  }
  final empLoc = (employeeLocation ?? '').trim().toLowerCase();
  if (empLoc.isEmpty) return true;
  return empLoc.contains(rawLoc) || rawLoc.contains(empLoc);
}

/// Expands approved leave requests into a `YYYY-MM-DD -> leave` lookup for a
/// given `(year, month)`.
Map<String, Map<String, dynamic>> _expandApprovedLeavesForMonth({
  required List<Map<String, dynamic>> leaves,
  required String monthStartIso,
  required String monthEndIso,
}) {
  final map = <String, Map<String, dynamic>>{};
  for (final leave in leaves) {
    final st = _text(leave, ['status'], '').toLowerCase();
    if (st != 'approved') continue;
    final startIso = _normalizeDateOnly(
      leave['startDate'] ??
          leave['start_date'] ??
          leave['fromDate'] ??
          leave['date'],
    );
    if (startIso == null) continue;
    final startDt = DateTime.tryParse(startIso);
    if (startDt == null) continue;
    final endIso = _normalizeDateOnly(
      leave['endDate'] ?? leave['end_date'] ?? leave['toDate'],
    );
    final endDt = endIso != null ? DateTime.tryParse(endIso) : null;
    final effectiveEnd =
        (endDt != null && !endDt.isBefore(startDt)) ? endDt : startDt;

    var cur = startDt;
    var safety = 0;
    while (!cur.isAfter(effectiveEnd) && safety < 62) {
      final dIso = DateFormat('yyyy-MM-dd').format(cur);
      if (dIso.compareTo(monthStartIso) >= 0 &&
          dIso.compareTo(monthEndIso) <= 0) {
        map.putIfAbsent(dIso, () => leave);
      }
      cur = cur.add(const Duration(days: 1));
      safety++;
    }
  }
  return map;
}

/// Merges real [monthRecords] with missing company **Holiday**, **Week Off**,
/// and (when [includeAbsentDays] is enabled for single-employee views) past
/// **Absent** / **On Leave** working days for `(year, month)`.
///
/// - Real attendance records on a Holiday or Week Off (e.g., Sunday overtime)
///   are preserved intact and never duplicated in single-employee view.
/// - Past working days strictly before `todayIso` (`Asia/Kolkata`) with no
///   punch, no Holiday, and no Week Off are synthesized as `On Leave` (when
///   covered by an approved leave in [approvedLeaves]) or `Absent` when
///   [includeAbsentDays] is true.
/// - Today and future dates are never synthesized as Absent.
List<Map<String, dynamic>> mergeAttendanceWithCalendarDays({
  required List<Map<String, dynamic>> monthRecords,
  required int year,
  required int month,
  required List<Map<String, dynamic>> holidays,
  required List<Map<String, dynamic>> weeklySchedules,
  required bool isManagement,
  String? employeeId,
  String? employeeName,
  dynamic employeeWeeklyOff,
  String? employeeLocation,
  String? joiningDateIso,
  String? exitDateIso,
  bool includeUpcomingHolidays = false,
  bool includeUpcomingWeekOffs = false,
  bool includeAbsentDays = false,
  List<Map<String, dynamic>> approvedLeaves = const [],
  DateTime? todayOverride,
}) {
  final daysInMonth = DateTime(year, month + 1, 0).day;
  final mPad = month.toString().padLeft(2, '0');
  final monthStartIso = '$year-$mPad-01';
  final monthEndIso = '$year-$mPad-${daysInMonth.toString().padLeft(2, '0')}';

  final nowIst = todayOverride ??
      DateTime.now().toUtc().add(const Duration(hours: 5, minutes: 30));
  final todayIso = DateFormat('yyyy-MM-dd').format(nowIst);

  String maxRecordIso = '';
  final existingDates = <String>{};
  for (final r in monthRecords) {
    final d = _isoDate(r);
    if (d.isEmpty) continue;
    existingDates.add(d);
    if (d.compareTo(maxRecordIso) > 0) {
      maxRecordIso = d;
    }
  }

  final String cutoffIso;
  if (monthEndIso.compareTo(todayIso) < 0) {
    // Past month -> include every day of the month.
    cutoffIso = monthEndIso;
  } else if (monthStartIso.compareTo(todayIso) > 0) {
    // Future month -> include every scheduled Holiday & Week Off in that month.
    cutoffIso = monthEndIso;
  } else {
    // Current month -> include elapsed days up to today (or max logged date).
    cutoffIso = maxRecordIso.isNotEmpty && maxRecordIso.compareTo(todayIso) > 0
        ? maxRecordIso
        : todayIso;
  }

  // Expand configured company holidays (including multi-day holidays) into YYYY-MM-DD map.
  final holidayByDate = <String, Map<String, dynamic>>{};
  for (final h in holidays) {
    if (!isManagement && !_holidayAppliesToLocation(h, employeeLocation)) {
      continue;
    }
    final startIso = _normalizeDateOnly(
      h['startDate'] ?? h['date'] ?? h['holidayDate'] ?? h['holiday_date'],
    );
    if (startIso == null) continue;
    final startDt = DateTime.tryParse(startIso);
    if (startDt == null) continue;

    final endIso = _normalizeDateOnly(h['endDate'] ?? h['end_date']);
    final endDt = endIso != null ? DateTime.tryParse(endIso) : null;
    final daysCount = int.tryParse('${h['daysCount'] ?? 1}') ?? 1;
    DateTime effectiveEnd = startDt;
    if (endDt != null && !endDt.isBefore(startDt)) {
      effectiveEnd = endDt;
    } else if (daysCount > 1) {
      effectiveEnd = startDt.add(Duration(days: daysCount - 1));
    }

    var cur = startDt;
    var safety = 0;
    while (!cur.isAfter(effectiveEnd) && safety < 31) {
      final dIso = DateFormat('yyyy-MM-dd').format(cur);
      if (dIso.compareTo(monthStartIso) >= 0 &&
          dIso.compareTo(monthEndIso) <= 0) {
        holidayByDate.putIfAbsent(dIso, () => h);
      }
      cur = cur.add(const Duration(days: 1));
      safety++;
    }
  }

  final approvedLeaveByDate = (!isManagement && includeAbsentDays)
      ? _expandApprovedLeavesForMonth(
          leaves: approvedLeaves,
          monthStartIso: monthStartIso,
          monthEndIso: monthEndIso,
        )
      : const <String, Map<String, dynamic>>{};

  final syntheticEntries = <Map<String, dynamic>>[];
  for (var day = 1; day <= daysInMonth; day++) {
    final dIso = '$year-$mPad-${day.toString().padLeft(2, '0')}';

    // Respect employee tenure boundaries for single-employee views.
    if (!isManagement) {
      if (joiningDateIso != null &&
          joiningDateIso.isNotEmpty &&
          dIso.compareTo(joiningDateIso) < 0) {
        continue;
      }
      if (exitDateIso != null &&
          exitDateIso.isNotEmpty &&
          dIso.compareTo(exitDateIso) > 0) {
        continue;
      }
      // Never duplicate or overwrite a day where the employee already has a log.
      if (existingDates.contains(dIso)) {
        continue;
      }
    }

    final dt = DateTime(year, month, day);
    final holiday = holidayByDate[dIso];
    final isWeekOff = PayrollCalculator.isDateWeeklyOff(
      dt,
      isManagement ? null : employeeWeeklyOff,
      weeklySchedules,
    );
    final dayName = DateFormat('EEEE').format(dt);

    if (holiday == null && !isWeekOff) {
      // Synthesize Absent / On Leave only for strictly elapsed past working days.
      if (!isManagement && includeAbsentDays && dIso.compareTo(todayIso) < 0) {
        final leave = approvedLeaveByDate[dIso];
        if (leave != null) {
          final leaveType = _text(
            leave,
            ['leaveType', 'leave_type', 'type'],
            'Leave',
          );
          final leaveReason = _text(leave, ['reason'], '');
          syntheticEntries.add(<String, dynamic>{
            'id': 'cal-leave-$dIso',
            'date': dIso,
            'shiftDate': dIso,
            'status': 'On Leave',
            'holidayName': leaveType,
            'holidayType': 'Approved Leave',
            'holidayDescription': leaveReason,
            'dayName': dayName,
            'isWeekOffAlso': false,
            'isUpcoming': false,
            'isCalendarDay': true,
            'calendarType': 'leave',
            'isCompanyWideCalendarDay': false,
            'employeeId': employeeId ?? '',
            'employeeName': employeeName ?? '',
          });
        } else {
          syntheticEntries.add(<String, dynamic>{
            'id': 'cal-absent-$dIso',
            'date': dIso,
            'shiftDate': dIso,
            'status': 'Absent',
            'holidayName': 'Absent',
            'holidayType': 'No Punch Recorded',
            'holidayDescription': '',
            'dayName': dayName,
            'isWeekOffAlso': false,
            'isUpcoming': false,
            'isCalendarDay': true,
            'calendarType': 'absent',
            'isCompanyWideCalendarDay': false,
            'employeeId': employeeId ?? '',
            'employeeName': employeeName ?? '',
          });
        }
      }
      continue;
    }

    final withinCutoff = dIso.compareTo(cutoffIso) <= 0;
    final allowUpcoming = (holiday != null && includeUpcomingHolidays) ||
        (holiday == null && isWeekOff && includeUpcomingWeekOffs);
    if (!withinCutoff && !allowUpcoming) continue;

    final isUpcoming = dIso.compareTo(todayIso) > 0;

    if (holiday != null) {
      final holidayName = _text(
        holiday,
        ['name', 'title', 'holidayName'],
        'Public Holiday',
      );
      final holidayType = _text(
        holiday,
        ['type', 'policyName'],
        'Public Holiday',
      );
      final holidayDesc = _text(holiday, ['description', 'notes'], '');
      syntheticEntries.add(<String, dynamic>{
        'id': 'cal-holiday-$dIso',
        'date': dIso,
        'shiftDate': dIso,
        'status': 'Holiday',
        'holidayName': holidayName,
        'holidayType': holidayType,
        'holidayDescription': holidayDesc,
        'dayName': dayName,
        'isWeekOffAlso': isWeekOff,
        'isUpcoming': isUpcoming,
        'isCalendarDay': true,
        'calendarType': 'holiday',
        'isCompanyWideCalendarDay': isManagement,
        'employeeId': isManagement ? '' : (employeeId ?? ''),
        'employeeName': isManagement ? holidayName : (employeeName ?? ''),
      });
    } else {
      syntheticEntries.add(<String, dynamic>{
        'id': 'cal-weekoff-$dIso',
        'date': dIso,
        'shiftDate': dIso,
        'status': 'Week Off',
        'holidayName': 'Weekly Off',
        'holidayType': 'Scheduled Weekly Off',
        'dayName': dayName,
        'isWeekOffAlso': true,
        'isUpcoming': isUpcoming,
        'isCalendarDay': true,
        'calendarType': 'week_off',
        'isCompanyWideCalendarDay': isManagement,
        'employeeId': isManagement ? '' : (employeeId ?? ''),
        'employeeName':
            isManagement ? '$dayName · Weekly Off' : (employeeName ?? ''),
      });
    }
  }

  final combined = <Map<String, dynamic>>[
    ...monthRecords,
    ...syntheticEntries,
  ];
  combined.sort((a, b) {
    final cmp = _isoDate(b).compareTo(_isoDate(a));
    if (cmp != 0) return cmp;
    // On identical dates in management view, place the calendar header first.
    final aCal = a['isCalendarDay'] == true ? 0 : 1;
    final bCal = b['isCalendarDay'] == true ? 0 : 1;
    return aCal.compareTo(bCal);
  });
  return combined;
}

/// Synthesizes missing past working-day `Absent` / `On Leave` records across
/// active employees for management views (`Absent` filter, date/name search,
/// and the monthly Absent KPI counter).
List<Map<String, dynamic>> synthesizeTeamAbsentEntries({
  required Map<String, Map<String, dynamic>> employeesByKey,
  required List<Map<String, dynamic>> monthRecords,
  required int year,
  required int month,
  required List<Map<String, dynamic>> holidays,
  required List<Map<String, dynamic>> weeklySchedules,
  required List<Map<String, dynamic>> leaves,
  DateTime? todayOverride,
}) {
  if (employeesByKey.isEmpty) return const [];

  final nowIst = todayOverride ??
      DateTime.now().toUtc().add(const Duration(hours: 5, minutes: 30));
  final todayIso = DateFormat('yyyy-MM-dd').format(nowIst);
  final mPad = month.toString().padLeft(2, '0');
  final monthStartIso = '$year-$mPad-01';
  if (monthStartIso.compareTo(todayIso) >= 0) return const [];

  // Deduplicate employees and filter to active staff (or exited within/after this month).
  final uniqueEmployees = <String, Map<String, dynamic>>{};
  for (final emp in employeesByKey.values) {
    final code = _text(emp, ['employeeId', 'employee_id', 'id'], '');
    if (code.isEmpty) continue;
    final key = code.toLowerCase();
    if (uniqueEmployees.containsKey(key)) continue;
    final empStatus = _text(emp, ['status'], 'Active').toLowerCase();
    final exitIso = _normalizeDateOnly(
      emp['exitDate'] ?? emp['exit_date'] ?? emp['relievingDate'],
    );
    if (empStatus != 'active' &&
        (exitIso == null || exitIso.compareTo(monthStartIso) < 0)) {
      continue;
    }
    uniqueEmployees[key] = emp;
  }

  // Index logged dates by normalized employee code & UUID.
  final datesByEmpKey = <String, Set<String>>{};
  for (final r in monthRecords) {
    final d = _isoDate(r);
    if (d.isEmpty) continue;
    final eid = _text(r, ['employeeId', 'employee_id'], '').toLowerCase();
    if (eid.isEmpty) continue;
    datesByEmpKey.putIfAbsent(eid, () => <String>{}).add(d);
  }

  // Group leaves by employee id/code.
  final leavesByEmpKey = <String, List<Map<String, dynamic>>>{};
  for (final l in leaves) {
    if (_text(l, ['status'], '').toLowerCase() != 'approved') continue;
    final eid = _text(
      l,
      ['employeeId', 'employee_id', 'userId', 'user_id'],
      '',
    ).toLowerCase();
    if (eid.isEmpty) continue;
    leavesByEmpKey.putIfAbsent(eid, () => <Map<String, dynamic>>[]).add(l);
  }

  final out = <Map<String, dynamic>>[];
  for (final emp in uniqueEmployees.values) {
    final code = _text(emp, ['employeeId', 'employee_id'], '');
    final uuid = _text(emp, ['id'], '');
    final displayId = code.isNotEmpty ? code : uuid;
    final empName = _text(
      emp,
      ['name'],
      '${emp['firstName'] ?? emp['first_name'] ?? ''} ${emp['lastName'] ?? emp['last_name'] ?? ''}'
          .trim(),
    );
    final meta = emp['profile_data'] is Map
        ? Map<String, dynamic>.from(emp['profile_data'] as Map)
        : emp['profileData'] is Map
            ? Map<String, dynamic>.from(emp['profileData'] as Map)
            : const <String, dynamic>{};
    final weeklyOff = emp['weekly_off'] ??
        emp['weeklyOff'] ??
        meta['weeklyOff'] ??
        (meta['shiftDetails'] is Map
            ? (meta['shiftDetails'] as Map)['weeklyOff']
            : null);
    final location =
        _text(emp, ['workLocation', 'work_location', 'branch', 'location'], '');
    final joiningIso = _normalizeDateOnly(
      emp['joiningDate'] ?? emp['joining_date'] ?? emp['dateOfJoining'],
    );
    final exitIso = _normalizeDateOnly(
      emp['exitDate'] ?? emp['exit_date'] ?? emp['relievingDate'],
    );

    final loggedDates = <String>{
      ...?datesByEmpKey[code.toLowerCase()],
      ...?datesByEmpKey[uuid.toLowerCase()],
    };
    final empLeaves = <Map<String, dynamic>>[
      ...?leavesByEmpKey[code.toLowerCase()],
      if (uuid.isNotEmpty && uuid.toLowerCase() != code.toLowerCase())
        ...?leavesByEmpKey[uuid.toLowerCase()],
    ];

    final syntheticOnly = mergeAttendanceWithCalendarDays(
      monthRecords: loggedDates
          .map((d) => <String, dynamic>{
                'date': d,
                'employeeId': displayId,
                'status': 'Present',
              })
          .toList(growable: false),
      year: year,
      month: month,
      holidays: holidays,
      weeklySchedules: weeklySchedules,
      isManagement: false,
      employeeId: displayId,
      employeeName: empName.isEmpty ? displayId : empName,
      employeeWeeklyOff: weeklyOff,
      employeeLocation: location,
      joiningDateIso: joiningIso,
      exitDateIso: exitIso,
      includeAbsentDays: true,
      approvedLeaves: empLeaves,
      todayOverride: nowIst,
    ).where(
        (e) => e['calendarType'] == 'absent' || e['calendarType'] == 'leave');

    out.addAll(syntheticOnly);
  }

  out.sort((a, b) => _isoDate(b).compareTo(_isoDate(a)));
  return out;
}
