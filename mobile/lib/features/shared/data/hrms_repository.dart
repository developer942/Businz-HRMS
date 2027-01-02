import '../../../core/network/api_client.dart';
import '../../../core/network/api_exception.dart';
import '../../../core/utils/employee_filters.dart';
import '../../../core/utils/overtime_calculator.dart';
import '../../../core/utils/payroll_calculator.dart';

class HrmsRepository {
  HrmsRepository(this._api);

  final ApiClient _api;

  List<Map<String, dynamic>>? _employeeCache;
  DateTime? _employeeCacheAt;
  List<Map<String, dynamic>>? _payrollEmployeesCache;
  DateTime? _payrollEmployeesCacheAt;
  List<Map<String, dynamic>>? _departmentCache;
  DateTime? _departmentCacheAt;
  Map<String, dynamic>? _companyInfoCache;
  DateTime? _companyInfoCacheAt;
  List<Map<String, dynamic>>? _holidaysCache;
  DateTime? _holidaysCacheAt;
  List<Map<String, dynamic>>? _weeklySchedulesCache;
  DateTime? _weeklySchedulesCacheAt;
  Map<String, dynamic>? _settingsBundleCache;
  DateTime? _settingsBundleCacheAt;
  List<Map<String, dynamic>>? _statutorySettingsCache;
  DateTime? _statutorySettingsCacheAt;
  final Map<String, ({List<Map<String, dynamic>> rows, DateTime at})>
      _payrollRecordsCache = {};
  final Map<String, ({Map<String, dynamic> data, DateTime at})>
      _leaveBalanceCache = {};
  final Map<String, ({Map<String, dynamic> data, DateTime at})>
      _shiftStatusCache = {};
  Map<String, dynamic>? _attendanceSummaryCache;
  DateTime? _attendanceSummaryCacheAt;
  final Map<String, Future<dynamic>> _inFlight = {};
  String? _resolvedAttendanceColumns;

  static const _cacheTtl = Duration(seconds: 30);
  static const _longCacheTtl = Duration(seconds: 30);
  static const _payrollCacheTtl = Duration(seconds: 30);
  static const _leaveBalanceCacheTtl = Duration(seconds: 20);
  static const _shortHomeCacheTtl = Duration(seconds: 10);

  Future<T> _dedupe<T>(String key, Future<T> Function() loader) {
    final existing = _inFlight[key];
    if (existing != null) return existing as Future<T>;
    final future = loader().whenComplete(() {
      _inFlight.remove(key);
    });
    _inFlight[key] = future;
    return future;
  }

  // Tier-1 photo-free columns (includes optional OT/late/notes/correction columns).
  static const _attendancePayrollColumnsRich =
      'id,employee_id,date,shift_id,shift_date,check_in,check_out,working_hours,calculated_ot_hours,approved_ot_hours,ot_status,status,late_status,late_duration_minutes,method,notes,is_corrected';
  // Tier-2 Web-verified columns (`frontend/src/services/supabaseDirectService.ts:1314`).
  static const _attendancePayrollColumnsWeb =
      'id,employee_id,date,shift_id,shift_date,check_in,check_out,working_hours,status,late_status,method';
  // Tier-3 minimal core columns present in every schema revision.
  static const _attendancePayrollColumnsCore =
      'id,employee_id,date,check_in,check_out,working_hours,status';

  /// Fetches photo-free `attendance_records` rows for `[fromIso, toIso]` with
  /// progressive column fallback so missing optional columns never silently
  /// zero out Payroll, Overtime, or Report attendance data.
  Future<List<Map<String, dynamic>>> fetchAttendanceRange({
    required String fromIso,
    required String toIso,
    bool descending = false,
    int limit = 4000,
  }) async {
    final dir = descending ? 'desc' : 'asc';
    final rangeFilter =
        'date=gte.$fromIso&date=lte.$toIso&order=date.$dir&limit=$limit';
    final tiers = <String>[
      if (_resolvedAttendanceColumns != null) _resolvedAttendanceColumns!,
      for (final cols in const [
        _attendancePayrollColumnsRich,
        _attendancePayrollColumnsWeb,
        _attendancePayrollColumnsCore,
      ])
        if (cols != _resolvedAttendanceColumns) cols,
    ];
    for (final cols in tiers) {
      try {
        final rows = await gatewayList(
          'attendance_records',
          query: 'select=$cols&$rangeFilter',
        );
        _resolvedAttendanceColumns = cols;
        return rows;
      } catch (_) {
        if (_resolvedAttendanceColumns == cols) {
          _resolvedAttendanceColumns = null;
        }
        // Retry with the narrower verified column list if an optional column
        // (such as calculated_ot_hours) is absent on this PostgreSQL instance.
      }
    }
    return const <Map<String, dynamic>>[];
  }

  void invalidatePayrollCache() {
    _payrollRecordsCache.clear();
    _settingsBundleCache = null;
    _settingsBundleCacheAt = null;
    _statutorySettingsCache = null;
    _statutorySettingsCacheAt = null;
    _payrollEmployeesCache = null;
    _payrollEmployeesCacheAt = null;
  }

  /// Fetches platform-managed effective-dated statutory rates & limits
  /// (`WAGE_PERCENT`, `EPF_RATE`, `EPF_LIMIT`, `ESIC_RATE`, `ESIC_LIMIT`) from
  /// `GET /api/v1/payroll/statutory-settings` so Mobile dynamic EPF/ESIC
  /// calculations match Web & Backend 100%.
  Future<List<Map<String, dynamic>>> statutorySettings({
    bool forceRefresh = false,
  }) async {
    if (!forceRefresh &&
        _statutorySettingsCache != null &&
        _statutorySettingsCacheAt != null &&
        DateTime.now().difference(_statutorySettingsCacheAt!) < _longCacheTtl) {
      return _statutorySettingsCache!;
    }
    try {
      final raw = await _api.get('/payroll/statutory-settings');
      final data = raw['data'] is Map ? raw['data'] as Map : raw;
      final hist = data['history'];
      if (hist is List && hist.isNotEmpty) {
        final parsed = hist
            .whereType<Map>()
            .map((e) => Map<String, dynamic>.from(e))
            .toList(growable: false);
        _statutorySettingsCache = parsed;
        _statutorySettingsCacheAt = DateTime.now();
        return parsed;
      }
    } catch (_) {
      // Offline / legacy server falls back to Migration 059 seed history cleanly.
    }
    return const <Map<String, dynamic>>[];
  }

  void invalidateCache() {
    _employeeCache = null;
    _employeeCacheAt = null;
    _departmentCache = null;
    _departmentCacheAt = null;
    _companyInfoCache = null;
    _companyInfoCacheAt = null;
    _holidaysCache = null;
    _holidaysCacheAt = null;
    _weeklySchedulesCache = null;
    _weeklySchedulesCacheAt = null;
    _leaveBalanceCache.clear();
    _shiftStatusCache.clear();
    _attendanceSummaryCache = null;
    _attendanceSummaryCacheAt = null;
    _inFlight.clear();
    invalidatePayrollCache();
  }

  // ---------------------------------------------------------------------------
  // RBAC & Settings
  // ---------------------------------------------------------------------------

  Future<Map<String, dynamic>> permissions() => _api.get('/rbac');

  Future<Map<String, dynamic>> companyInfo({bool forceRefresh = false}) async {
    if (!forceRefresh &&
        _companyInfoCache != null &&
        _companyInfoCacheAt != null &&
        DateTime.now().difference(_companyInfoCacheAt!) < _longCacheTtl) {
      return _companyInfoCache!;
    }
    final rows = await gatewayList(
      'company_settings',
      query:
          'select=setting_key,setting_val&setting_key=eq.company_info&limit=1',
    ).catchError((_) => <Map<String, dynamic>>[]);
    if (rows.isNotEmpty && rows.first['setting_val'] is Map) {
      final info = Map<String, dynamic>.from(rows.first['setting_val'] as Map);
      _companyInfoCache = info;
      _companyInfoCacheAt = DateTime.now();
      return info;
    }
    return const <String, dynamic>{};
  }

  Future<List<Map<String, dynamic>>> departments(
      {bool forceRefresh = false}) async {
    if (!forceRefresh &&
        _departmentCache != null &&
        _departmentCacheAt != null &&
        DateTime.now().difference(_departmentCacheAt!) < _cacheTtl) {
      return _departmentCache!;
    }
    try {
      final rows = await _list('/departments');
      _departmentCache = rows;
      _departmentCacheAt = DateTime.now();
      return rows;
    } catch (_) {
      final rows = await gatewayList(
        'departments',
        query: 'select=*&order=name.asc&limit=100',
      ).catchError((_) => <Map<String, dynamic>>[]);
      _departmentCache = rows;
      _departmentCacheAt = DateTime.now();
      return rows;
    }
  }

  // ---------------------------------------------------------------------------
  // Attendance & Corrections
  // ---------------------------------------------------------------------------

  Future<Map<String, dynamic>> attendanceSummary({bool forceRefresh = false}) {
    if (!forceRefresh &&
        _attendanceSummaryCache != null &&
        _attendanceSummaryCacheAt != null &&
        DateTime.now().difference(_attendanceSummaryCacheAt!) <
            _shortHomeCacheTtl) {
      return Future<Map<String, dynamic>>.value(_attendanceSummaryCache!);
    }
    return _dedupe<Map<String, dynamic>>('attendance_summary', () async {
      final data = await _api.get('/attendance/summary');
      _attendanceSummaryCache = data;
      _attendanceSummaryCacheAt = DateTime.now();
      return data;
    });
  }

  Future<Map<String, dynamic>> shiftStatus(
    String employeeId, {
    bool forceRefresh = false,
  }) {
    final key = employeeId.trim().toLowerCase();
    final hit = _shiftStatusCache[key];
    if (!forceRefresh &&
        hit != null &&
        DateTime.now().difference(hit.at) < _shortHomeCacheTtl) {
      return Future<Map<String, dynamic>>.value(hit.data);
    }
    return _dedupe<Map<String, dynamic>>('shift_status:$key', () async {
      final data = await _api.get(
        '/attendance/shift-status',
        query: {'employeeId': employeeId},
      );
      _shiftStatusCache[key] = (data: data, at: DateTime.now());
      return data;
    });
  }

  Future<List<Map<String, dynamic>>> attendance({
    String? employeeId,
    String? date,
  }) =>
      _list('/attendance', query: {
        if (employeeId != null && employeeId.isNotEmpty)
          'employeeId': employeeId,
        if (date != null && date.isNotEmpty) 'date': date,
      });

  /// Fetches full-month `attendance_records` rows via the PII-safe Data Gateway
  /// so PostgreSQL columns like `calculated_ot_hours`, `working_hours`, `shift_id`,
  /// `check_in`, `check_out`, and `method` are always available on the mobile
  /// dashboard (matching Web `buildEmployeeMonthlyAttendanceOtReport`).
  Future<List<Map<String, dynamic>>> attendanceRecordsForOvertime() {
    final now = OvertimeCalculator.istNow();
    final calDays = DateTime(now.year, now.month + 1, 0).day;
    final mPad = now.month.toString().padLeft(2, '0');
    return fetchAttendanceRange(
      fromIso: '${now.year}-$mPad-01',
      toIso: '${now.year}-$mPad-${calDays.toString().padLeft(2, '0')}',
      descending: true,
      limit: 4000,
    ).catchError((_) => <Map<String, dynamic>>[]);
  }

  /// Lazily fetches both `check_in_photo` and `check_out_photo` for a single
  /// attendance record so the Attendance Log list stays fast while detail view
  /// displays both Punch In & Punch Out Face Attendance photos.
  ///
  /// IMPORTANT: `employee_id` MUST be included in `select=` because the backend
  /// Data Gateway verifies row ownership (`isRowOwnedByCaller`) using
  /// `row.employee_id` for non-privileged Employee callers.
  Future<({String checkInPhoto, String checkOutPhoto})> attendanceRecordPhotos(
    String recordId, {
    String? employeeId,
    String? dateIso,
  }) async {
    String cleanPhoto(dynamic raw) {
      final s = (raw ?? '').toString().trim();
      if (s.isEmpty ||
          s.toLowerCase() == 'null' ||
          s.toLowerCase() == 'undefined') {
        return '';
      }
      return s;
    }

    ({String checkInPhoto, String checkOutPhoto}) extract(
      Map<String, dynamic> row,
    ) =>
        (
          checkInPhoto:
              cleanPhoto(row['check_in_photo'] ?? row['checkInPhoto']),
          checkOutPhoto:
              cleanPhoto(row['check_out_photo'] ?? row['checkOutPhoto']),
        );

    final cleanId = recordId.trim();
    final cleanEmp = (employeeId ?? '').trim().toLowerCase();
    final cleanDate = (dateIso ?? '').trim();

    var foundIn = '';
    var foundOut = '';

    // 1. Primary lookup by exact record ID (including employee_id for ownership check)
    if (cleanId.isNotEmpty) {
      try {
        final rows = await gatewayList(
          'attendance_records',
          query:
              'select=id,employee_id,check_in_photo,check_out_photo&id=eq.$cleanId&limit=1',
        );
        if (rows.isNotEmpty) {
          final pair = extract(rows.first);
          foundIn = pair.checkInPhoto;
          foundOut = pair.checkOutPhoto;
          if (foundIn.isNotEmpty || foundOut.isNotEmpty) {
            return (checkInPhoto: foundIn, checkOutPhoto: foundOut);
          }
        }
      } catch (_) {
        // Fall through to date / shift-status fallback below.
      }
    }

    // 2. Fallback lookup by date (helps if record ID was normalized/re-created)
    if (cleanDate.length == 10) {
      try {
        final rows = await gatewayList(
          'attendance_records',
          query:
              'select=id,employee_id,date,shift_date,check_in_photo,check_out_photo&date=eq.$cleanDate&limit=200',
        );
        for (final row in rows) {
          final rowId = (row['id'] ?? '').toString().trim();
          final rowEmp = (row['employee_id'] ?? row['employeeId'] ?? '')
              .toString()
              .trim()
              .toLowerCase();
          final matches = (cleanId.isNotEmpty && rowId == cleanId) ||
              (cleanEmp.isNotEmpty && rowEmp == cleanEmp) ||
              rows.length == 1;
          if (!matches) continue;
          final pair = extract(row);
          if (foundIn.isEmpty) foundIn = pair.checkInPhoto;
          if (foundOut.isEmpty) foundOut = pair.checkOutPhoto;
          if (foundIn.isNotEmpty && foundOut.isNotEmpty) break;
        }
        if (foundIn.isNotEmpty || foundOut.isNotEmpty) {
          return (checkInPhoto: foundIn, checkOutPhoto: foundOut);
        }
      } catch (_) {
        // Fall through to shift-status fallback.
      }
    }

    // 3. Today's record fallback via shift-status (returns checkInPhoto/checkOutPhoto directly)
    if (cleanEmp.isNotEmpty) {
      try {
        final status = await shiftStatus(employeeId!.trim());
        final data = status['data'] is Map
            ? Map<String, dynamic>.from(status['data'] as Map)
            : status;
        for (final candidateKey in const ['todayRecord', 'activeAttendance']) {
          final rec = data[candidateKey];
          if (rec is! Map) continue;
          final map = Map<String, dynamic>.from(rec);
          final recId = (map['id'] ?? '').toString().trim();
          final recDate =
              (map['shiftDate'] ?? map['date'] ?? '').toString().trim();
          final recDateShort =
              recDate.length >= 10 ? recDate.substring(0, 10) : recDate;
          if ((cleanId.isNotEmpty && recId == cleanId) ||
              (cleanDate.length == 10 && recDateShort == cleanDate)) {
            final pair = extract(map);
            if (foundIn.isEmpty) foundIn = pair.checkInPhoto;
            if (foundOut.isEmpty) foundOut = pair.checkOutPhoto;
          }
        }
      } catch (_) {
        // Gracefully fall back if shiftStatus is unavailable.
      }
    }

    return (checkInPhoto: foundIn, checkOutPhoto: foundOut);
  }

  /// Fetches shift definitions and employee shift assignments for exact
  /// standard shift working-hour resolution in OT calculations.
  Future<
      ({
        List<Map<String, dynamic>> shifts,
        List<Map<String, dynamic>> shiftAssignments,
      })> overtimeShiftContext() async {
    final results = await Future.wait<List<Map<String, dynamic>>>([
      shifts()
          .catchError((_) => gatewayList('shifts', query: 'select=*&limit=200'))
          .catchError((_) => <Map<String, dynamic>>[]),
      gatewayList(
        'shift_assignments',
        query: 'select=employee_id,shift_id&limit=2000',
      ).catchError((_) => <Map<String, dynamic>>[]),
    ]);
    return (
      shifts: results[0],
      shiftAssignments: results[1],
    );
  }

  /// Fetches cached Web OT policy & settings bundle + shifts for Home Dashboard
  /// and Reports OT calculation parity with Web.
  Future<
      ({
        List<Map<String, dynamic>> employees,
        List<Map<String, dynamic>> shifts,
        List<Map<String, dynamic>> shiftAssignments,
        List<Map<String, dynamic>> departmentOtPolicies,
        List<Map<String, dynamic>> employeeOtPolicies,
        Map<String, dynamic>? overtimePolicy,
        Map<String, dynamic>? payrollConfig,
        List<Map<String, dynamic>> settingsOtRequests,
      })> overtimePolicyContext() async {
    final results = await Future.wait<dynamic>([
      _companySettingsBundle().catchError((_) => <String, dynamic>{}),
      _payrollEmployees().catchError((_) => <Map<String, dynamic>>[]),
      overtimeShiftContext().catchError(
        (_) => (
          shifts: <Map<String, dynamic>>[],
          shiftAssignments: <Map<String, dynamic>>[],
        ),
      ),
      statutorySettings().catchError((_) => <Map<String, dynamic>>[]),
    ]);

    final settingsBundle = results[0] as Map<String, dynamic>;
    final profilesOverlay = settingsBundle['employee_profiles_data'] is Map
        ? Map<String, dynamic>.from(
            settingsBundle['employee_profiles_data'] as Map)
        : null;
    final allEmployees = profilesOverlay != null && profilesOverlay.isNotEmpty
        ? await _payrollEmployees(profilesOverlay: profilesOverlay)
            .catchError((_) => results[1] as List<Map<String, dynamic>>)
        : results[1] as List<Map<String, dynamic>>;
    final shiftCtx = results[2] as ({
      List<Map<String, dynamic>> shifts,
      List<Map<String, dynamic>> shiftAssignments,
    });

    final settingsOtRequests = _extractSettingsOtRecords(settingsBundle);
    final deptOtPolicies = settingsBundle['department_ot_policies_data'] is List
        ? (settingsBundle['department_ot_policies_data'] as List)
            .whereType<Map>()
            .map((e) => Map<String, dynamic>.from(e))
            .toList(growable: false)
        : const <Map<String, dynamic>>[];
    final empOtPolicies = settingsBundle['employee_ot_policies_data'] is List
        ? (settingsBundle['employee_ot_policies_data'] as List)
            .whereType<Map>()
            .map((e) => Map<String, dynamic>.from(e))
            .toList(growable: false)
        : const <Map<String, dynamic>>[];
    final otPolicy = settingsBundle['overtime_policy_data'] is Map
        ? Map<String, dynamic>.from(
            settingsBundle['overtime_policy_data'] as Map)
        : null;
    final payrollConfig = settingsBundle['payroll_settings_config'] is Map
        ? Map<String, dynamic>.from(
            settingsBundle['payroll_settings_config'] as Map)
        : null;

    return (
      employees: allEmployees,
      shifts: shiftCtx.shifts,
      shiftAssignments: shiftCtx.shiftAssignments,
      departmentOtPolicies: deptOtPolicies,
      employeeOtPolicies: empOtPolicies,
      overtimePolicy: otPolicy,
      payrollConfig: payrollConfig,
      settingsOtRequests: settingsOtRequests,
    );
  }

  /// Fetches explicit overtime entries (`GET /api/v1/overtime`).
  Future<List<Map<String, dynamic>>> overtimeRecords() =>
      _list('/overtime').catchError((_) => <Map<String, dynamic>>[]);

  Future<Map<String, dynamic>> punch(Map<String, dynamic> payload) async {
    final res = await _api.post('/attendance/punch', body: payload);
    _shiftStatusCache.clear();
    _attendanceSummaryCache = null;
    _attendanceSummaryCacheAt = null;
    return res;
  }

  Future<Map<String, dynamic>> verifyFace(
          String employeeId, String photoBase64) =>
      _api.post('/attendance/verify-face', body: {
        'employeeId': employeeId,
        'facePhotoBase64': photoBase64,
      });

  Future<Map<String, dynamic>> correctAttendance(
      Map<String, dynamic> payload) async {
    final res = await _api.post('/attendance/correct', body: payload);
    _shiftStatusCache.clear();
    _attendanceSummaryCache = null;
    _attendanceSummaryCacheAt = null;
    return res;
  }

  // ---------------------------------------------------------------------------
  // Leaves & Holidays
  // ---------------------------------------------------------------------------

  Future<List<Map<String, dynamic>>> leaves({String? employeeId}) =>
      _list('/leaves', query: {
        if (employeeId != null && employeeId.isNotEmpty)
          'employeeId': employeeId,
      });

  Future<Map<String, dynamic>> leaveBalances(
    String employeeId, {
    bool forceRefresh = false,
  }) async {
    final cacheKey = employeeId.trim().toLowerCase();
    final cached = _leaveBalanceCache[cacheKey];
    if (!forceRefresh &&
        cached != null &&
        DateTime.now().difference(cached.at) < _leaveBalanceCacheTtl) {
      return cached.data;
    }
    try {
      final raw = await _api.get('/leaves/balances/$employeeId');
      final data = raw['data'] is Map
          ? Map<String, dynamic>.from(raw['data'] as Map)
          : Map<String, dynamic>.from(raw);
      // Updated backend returns rich Web-parity `categories` & `totalPaidRemaining`.
      if (data['categories'] is List &&
          (data['categories'] as List).isNotEmpty) {
        _leaveBalanceCache[cacheKey] = (data: data, at: DateTime.now());
        return data;
      }
    } catch (_) {
      // Fall through to Web policy-based calculation below.
    }
    final computed = await computeWebLeaveBalancesFromGateway(employeeId);
    _leaveBalanceCache[cacheKey] = (data: computed, at: DateTime.now());
    return computed;
  }

  /// Computes exact Web HRMS Leave Balance summary from `company_settings.master_leave_policies_data`,
  /// `leave_requests`, and employee attendance (mirrors Web `leaveQuotaService.ts`) so mobile
  /// never displays legacy hardcoded 12/10/15 = 37 balances.
  Future<Map<String, dynamic>> computeWebLeaveBalancesFromGateway(
      String employeeId) async {
    final results = await Future.wait<dynamic>([
      gatewayList(
        'company_settings',
        query:
            'select=setting_key,setting_val&setting_key=eq.master_leave_policies_data&limit=1',
      ).catchError((_) => <Map<String, dynamic>>[]),
      leaves(employeeId: employeeId)
          .catchError((_) => <Map<String, dynamic>>[]),
      attendance(employeeId: employeeId)
          .catchError((_) => <Map<String, dynamic>>[]),
      holidays().catchError((_) => <Map<String, dynamic>>[]),
    ]);

    final settingRows = results[0] as List<Map<String, dynamic>>;
    final empLeaves = results[1] as List<Map<String, dynamic>>;
    final empAttendance = results[2] as List<Map<String, dynamic>>;
    final holidayList = results[3] as List<Map<String, dynamic>>;

    final nowIst = OvertimeCalculator.istNow();
    final activeYear = nowIst.year;
    final yearStart = '$activeYear-01-01';
    final yearEnd = '$activeYear-12-31';

    String normIsoDate(dynamic raw) {
      final s = (raw ?? '').toString().trim();
      if (s.length >= 10 && RegExp(r'^\d{4}-\d{2}-\d{2}').hasMatch(s)) {
        return s.substring(0, 10);
      }
      return '';
    }

    double daysInWindow(
      Map<String, dynamic> leave,
      String winStart,
      String winEnd,
    ) {
      final sIso = normIsoDate(leave['startDate'] ?? leave['start_date']);
      if (sIso.isEmpty) return 0;
      final eIsoRaw = normIsoDate(leave['endDate'] ?? leave['end_date']);
      final eIso = eIsoRaw.isNotEmpty ? eIsoRaw : sIso;
      if (eIso.compareTo(winEnd) > 0 && sIso.compareTo(winEnd) > 0) return 0;
      if (eIso.compareTo(winStart) < 0 || sIso.compareTo(winEnd) > 0) return 0;
      final totalDays =
          (num.tryParse('${leave['daysCount'] ?? leave['days_count'] ?? 1}') ??
                  1)
              .toDouble()
              .clamp(0.5, 365.0);
      if (sIso.compareTo(winStart) >= 0 && eIso.compareTo(winEnd) <= 0) {
        return totalDays;
      }
      final oStart = sIso.compareTo(winStart) > 0 ? sIso : winStart;
      final oEnd = eIso.compareTo(winEnd) < 0 ? eIso : winEnd;
      final sDt = DateTime.tryParse(oStart);
      final eDt = DateTime.tryParse(oEnd);
      if (sDt == null || eDt == null || eDt.isBefore(sDt)) return 0;
      final overlap = eDt.difference(sDt).inDays + 1;
      return overlap < totalDays ? overlap.toDouble() : totalDays;
    }

    final categories = <Map<String, dynamic>>[];
    final seenNames = <String>{};
    final bucketCycleStart = <String, String>{};

    if (settingRows.isNotEmpty && settingRows.first['setting_val'] is List) {
      for (final rawPolicy in settingRows.first['setting_val'] as List) {
        if (rawPolicy is! Map) continue;
        final status =
            (rawPolicy['status'] ?? 'Active').toString().toLowerCase();
        if (status != 'active') continue;
        final effIso = normIsoDate(rawPolicy['effectiveDate']);
        if (effIso.isNotEmpty && effIso.compareTo(yearEnd) > 0) continue;
        final cycleStart = (effIso.isNotEmpty && effIso.compareTo(yearStart) > 0)
            ? effIso
            : yearStart;
        final types = rawPolicy['leaveTypes'];
        if (types is! List) continue;
        for (final t in types) {
          if (t is! Map) continue;
          final name = (t['name'] ?? '').toString().trim();
          final key = name.toLowerCase();
          if (name.isEmpty || !seenNames.add(key)) continue;
          bucketCycleStart[key] = cycleStart;
          final isPaid = t['isPaid'] != false;
          final quota =
              num.tryParse('${t['quotaPerYear'] ?? (isPaid ? 1 : 12)}') ??
                  (isPaid ? 1 : 12);
          final codeMatch = RegExp(r'\(([^)]+)\)').firstMatch(name);
          final code = codeMatch?.group(1)?.trim() ??
              name.substring(0, name.length.clamp(0, 3)).toUpperCase();
          categories.add({
            'id': '${rawPolicy['id']}-${t['id'] ?? key}',
            'name': name,
            'code': code,
            'isPaid': isPaid,
            'annualQuota': quota.toDouble(),
            'usedDays': 0.0,
            'pendingDays': 0.0,
            'remainingDays': isPaid ? quota.toDouble() : 999.0,
            'policyName': (rawPolicy['policyName'] ?? name).toString(),
          });
        }
      }
    }

    if (categories.isEmpty) {
      categories.addAll([
        {
          'id': 'def-el',
          'name': 'Earned Leave (EL)',
          'code': 'EL',
          'isPaid': true,
          'annualQuota': 1.0,
          'usedDays': 0.0,
          'pendingDays': 0.0,
          'remainingDays': 1.0,
          'policyName': 'Earned Leave',
        },
        {
          'id': 'def-sl',
          'name': 'Sick Leave (SL)',
          'code': 'SL',
          'isPaid': true,
          'annualQuota': 1.0,
          'usedDays': 0.0,
          'pendingDays': 0.0,
          'remainingDays': 1.0,
          'policyName': 'Sick Leave',
        },
      ]);
    }
    if (!categories.any((c) => c['isPaid'] == false)) {
      categories.add({
        'id': 'def-lwp',
        'name': 'Unpaid Leave (LWP)',
        'code': 'LWP',
        'isPaid': false,
        'annualQuota': 12.0,
        'usedDays': 0.0,
        'pendingDays': 0.0,
        'remainingDays': 999.0,
        'policyName': 'Unpaid Leave Policy',
      });
    }

    bool isWfh(String s) {
      final l = s.toLowerCase();
      return l.contains('work from home') ||
          l == 'wfh' ||
          l.contains('wfh') ||
          l.contains('field visit');
    }

    bool isUnpaid(String s) {
      final l = s.toLowerCase();
      return l.contains('unpaid') ||
          l.contains('lwp') ||
          l.contains('loss of pay') ||
          l == 'lop';
    }

    bool matchesType(String reqType, String polName) {
      final r = reqType.toLowerCase();
      final p = polName.toLowerCase();
      if (r == p) return true;
      if (isUnpaid(r) || isUnpaid(p)) return isUnpaid(r) && isUnpaid(p);
      if (r.contains('sick') || r.contains('(sl)')) {
        return p.contains('sick') || p.contains('(sl)');
      }
      if (r.contains('earn') || r.contains('(el)') || r.contains('paid')) {
        return p.contains('earn') || p.contains('(el)') || p.contains('paid');
      }
      if (r.contains('casual') || r.contains('(cl)')) {
        return p.contains('casual') || p.contains('(cl)');
      }
      return false;
    }

    final paidCats = categories.where((c) => c['isPaid'] == true).toList();
    final unpaidCat = categories.firstWhere((c) => c['isPaid'] == false);
    final primaryPaid = paidCats.isNotEmpty
        ? paidCats.firstWhere(
            (c) => !c['name'].toString().toLowerCase().contains('sick'),
            orElse: () => paidCats.first,
          )
        : null;

    for (final leave in empLeaves) {
      final type = (leave['leaveType'] ?? leave['leave_type'] ?? '').toString();
      if (isWfh(type)) continue;
      if (daysInWindow(leave, yearStart, yearEnd) <= 0) continue;
      final status = (leave['status'] ?? '').toString().toLowerCase();
      if (status == 'approved') {
        if (isUnpaid(type) || primaryPaid == null) {
          final cStart =
              bucketCycleStart[unpaidCat['name'].toString().toLowerCase()] ??
                  yearStart;
          final days = daysInWindow(leave, cStart, yearEnd);
          if (days > 0) {
            unpaidCat['usedDays'] = (unpaidCat['usedDays'] as double) + days;
          }
        } else {
          final target = paidCats.firstWhere(
            (c) => matchesType(type, c['name'].toString()),
            orElse: () => primaryPaid,
          );
          final cStart =
              bucketCycleStart[target['name'].toString().toLowerCase()] ??
                  yearStart;
          final days = daysInWindow(leave, cStart, yearEnd);
          if (days <= 0) continue;
          final avail = ((target['annualQuota'] as double) -
                  (target['usedDays'] as double))
              .clamp(0.0, 999.0);
          final actualPaid = days <= avail ? days : avail;
          final overflow = (days - actualPaid).clamp(0.0, 999.0);
          target['usedDays'] = (target['usedDays'] as double) + actualPaid;
          target['remainingDays'] = ((target['annualQuota'] as double) -
                  (target['usedDays'] as double))
              .clamp(0.0, 999.0);
          if (overflow > 0) {
            unpaidCat['usedDays'] =
                (unpaidCat['usedDays'] as double) + overflow;
          }
        }
      } else if (status == 'pending') {
        if (isUnpaid(type)) {
          final cStart =
              bucketCycleStart[unpaidCat['name'].toString().toLowerCase()] ??
                  yearStart;
          final days = daysInWindow(leave, cStart, yearEnd);
          if (days > 0) {
            unpaidCat['pendingDays'] =
                (unpaidCat['pendingDays'] as double) + days;
          }
        } else if (primaryPaid != null) {
          final target = paidCats.firstWhere(
            (c) => matchesType(type, c['name'].toString()),
            orElse: () => primaryPaid,
          );
          final cStart =
              bucketCycleStart[target['name'].toString().toLowerCase()] ??
                  yearStart;
          final days = daysInWindow(leave, cStart, yearEnd);
          if (days > 0) {
            target['pendingDays'] = (target['pendingDays'] as double) + days;
          }
        }
      }
    }

    final totalAnnualQuota =
        paidCats.fold<double>(0, (s, c) => s + (c['annualQuota'] as double));
    final totalPaidUsed =
        paidCats.fold<double>(0, (s, c) => s + (c['usedDays'] as double));
    final totalPaidPending =
        paidCats.fold<double>(0, (s, c) => s + (c['pendingDays'] as double));
    final totalPaidRemaining =
        (totalAnnualQuota - totalPaidUsed).clamp(0.0, 999.0);
    final approvedUnpaidDays = unpaidCat['usedDays'] as double;

    // Count Absent / Rejected Leave LOP days strictly in current leave year (`activeYear`)
    double rejectedAbsent = 0;
    double uninformedAbsent = 0;
    final todayStr =
        '${nowIst.year}-${nowIst.month.toString().padLeft(2, '0')}-${nowIst.day.toString().padLeft(2, '0')}';
    final holidayDates = _expandPaidHolidayDates(holidayList);
    final attByDate = <String, Map<String, dynamic>>{};
    for (final a in empAttendance) {
      final d = (a['date'] ?? a['shiftDate'] ?? a['shift_date'] ?? '')
          .toString()
          .split('T')
          .first;
      if (d.length == 10) attByDate.putIfAbsent(d, () => a);
    }
    for (final leave in empLeaves) {
      if ((leave['status'] ?? '').toString().toLowerCase() != 'rejected') {
        continue;
      }
      final s = (leave['startDate'] ?? leave['start_date'] ?? '')
          .toString()
          .split('T')
          .first;
      if (s.length == 10 &&
          s.compareTo(yearStart) >= 0 &&
          s.compareTo(yearEnd) <= 0 &&
          s.compareTo(todayStr) < 0 &&
          !holidayDates.contains(s)) {
        final att = attByDate[s];
        final st = (att?['status'] ?? '').toString().toLowerCase();
        final present = att != null &&
            st != 'absent' &&
            (att['checkIn'] != null ||
                att['check_in'] != null ||
                st == 'present');
        if (!present) rejectedAbsent += 1;
      }
    }
    for (final entry in attByDate.entries) {
      if (entry.key.startsWith(todayStr.substring(0, 7)) &&
          entry.key.compareTo(todayStr) < 0 &&
          (entry.value['status'] ?? '').toString().toLowerCase() == 'absent') {
        final wasRejected = empLeaves.any((l) =>
            (l['status'] ?? '').toString().toLowerCase() == 'rejected' &&
            (l['startDate'] ?? l['start_date'] ?? '')
                .toString()
                .startsWith(entry.key));
        if (!wasRejected) uninformedAbsent += 1;
      }
    }

    final totalUnpaidUsed =
        approvedUnpaidDays + rejectedAbsent + uninformedAbsent;
    unpaidCat['usedDays'] = totalUnpaidUsed;

    return {
      'employeeId': employeeId,
      'year': activeYear,
      'totalAnnualQuota': totalAnnualQuota,
      'totalPaidUsed': totalPaidUsed,
      'totalPaidPending': totalPaidPending,
      'totalPaidRemaining': totalPaidRemaining,
      'totalUnpaidUsed': totalUnpaidUsed,
      'approvedUnpaidDays': approvedUnpaidDays,
      'rejectedLeaveAbsentDays': rejectedAbsent,
      'uninformedAbsentDays': uninformedAbsent,
      'categories': categories,
    };
  }

  Future<Map<String, dynamic>> createLeave(Map<String, dynamic> payload) async {
    final res = await _api.post('/leaves', body: payload);
    _leaveBalanceCache.clear();
    _settingsBundleCache = null;
    _settingsBundleCacheAt = null;
    return res;
  }

  Future<Map<String, dynamic>> decideLeave(
    String id,
    String decision, {
    String? comment,
  }) async {
    final trimmedId = id.trim();
    if (trimmedId.isEmpty) {
      throw const ApiException('Leave request ID is missing.');
    }
    final res = await _api.patch('/leaves/$trimmedId/decision', body: {
      'decision': decision,
      if (comment != null && comment.trim().isNotEmpty)
        'comment': comment.trim(),
    });
    if (res['success'] == false) {
      final err = res['error'];
      throw ApiException(
        err is Map && err['message'] != null
            ? err['message'].toString()
            : 'Failed to update leave request.',
      );
    }
    _leaveBalanceCache.clear();
    _settingsBundleCache = null;
    _settingsBundleCacheAt = null;
    _payrollRecordsCache.clear();
    return res;
  }

  Future<List<Map<String, dynamic>>> holidays({
    bool forceRefresh = false,
  }) async {
    if (!forceRefresh &&
        _holidaysCache != null &&
        _holidaysCacheAt != null &&
        DateTime.now().difference(_holidaysCacheAt!) < _longCacheTtl) {
      return _holidaysCache!;
    }
    final rows = await gatewayList(
      'company_settings',
      query:
          'select=setting_key,setting_val&setting_key=eq.holiday_policies_data&limit=1',
    ).catchError((_) => <Map<String, dynamic>>[]);
    if (rows.isNotEmpty) {
      final val = rows.first['setting_val'];
      final extracted = _flattenHolidays(val);
      _holidaysCache = extracted;
      _holidaysCacheAt = DateTime.now();
      return extracted;
    }
    final legacy = await gatewayList(
      'company_settings',
      query:
          'select=setting_key,setting_val&setting_key=eq.holiday_calendar&limit=1',
    ).catchError((_) => <Map<String, dynamic>>[]);
    if (legacy.isNotEmpty) {
      final extracted = _flattenHolidays(legacy.first['setting_val']);
      _holidaysCache = extracted;
      _holidaysCacheAt = DateTime.now();
      return extracted;
    }
    _holidaysCache = const [];
    _holidaysCacheAt = DateTime.now();
    return const [];
  }

  Future<List<Map<String, dynamic>>> weeklySchedules({
    bool forceRefresh = false,
  }) async {
    if (!forceRefresh &&
        _weeklySchedulesCache != null &&
        _weeklySchedulesCacheAt != null &&
        DateTime.now().difference(_weeklySchedulesCacheAt!) < _longCacheTtl) {
      return _weeklySchedulesCache!;
    }
    final rows = await gatewayList(
      'company_settings',
      query:
          'select=setting_key,setting_val&setting_key=eq.weekly_schedules_data&limit=1',
    ).catchError((_) => <Map<String, dynamic>>[]);
    if (rows.isNotEmpty && rows.first['setting_val'] is List) {
      final list = (rows.first['setting_val'] as List)
          .whereType<Map>()
          .map((e) => Map<String, dynamic>.from(e))
          .toList(growable: false);
      _weeklySchedulesCache = list;
      _weeklySchedulesCacheAt = DateTime.now();
      return list;
    }
    _weeklySchedulesCache = const [];
    _weeklySchedulesCacheAt = DateTime.now();
    return const [];
  }

  static List<Map<String, dynamic>> _dedupeOvertimeRecords(
    Iterable<Map<String, dynamic>> records,
  ) {
    final merged = <Map<String, dynamic>>[];
    final seen = <String>{};
    for (final m in records) {
      final id = (m['id'] ?? '').toString().trim();
      final dedupKey = id.isNotEmpty
          ? id
          : '${m['employeeId'] ?? m['employee_id']}_${m['date']}_${m['status']}';
      if (seen.add(dedupKey)) merged.add(m);
    }
    return merged;
  }

  static List<Map<String, dynamic>> _extractSettingsOtRecords(
    Map<String, dynamic> settingsBundle,
  ) {
    final items = <Map<String, dynamic>>[];
    for (final key in const [
      'overtime_records_data',
      'overtime_requests_data'
    ]) {
      final raw = settingsBundle[key];
      if (raw is! List) continue;
      for (final item in raw) {
        if (item is Map) items.add(Map<String, dynamic>.from(item));
      }
    }
    return _dedupeOvertimeRecords(items);
  }

  static Set<String> _expandPaidHolidayDates(
    List<Map<String, dynamic>> holidays,
  ) {
    final dates = <String>{};
    for (final h in holidays) {
      if (h['isPaid'] == false) continue;
      final type = (h['type'] ?? '').toString().trim().toLowerCase();
      if (type == 'unpaid') continue;
      final startRaw = (h['startDate'] ??
              h['date'] ??
              h['holidayDate'] ??
              h['holiday_date'] ??
              '')
          .toString()
          .trim();
      if (startRaw.length < 10) continue;
      final startIso = startRaw.substring(0, 10);
      final startDt = DateTime.tryParse(startIso);
      if (startDt == null) {
        dates.add(startIso);
        continue;
      }
      final endRaw = (h['endDate'] ?? h['end_date'] ?? '').toString().trim();
      final endDt = endRaw.length >= 10
          ? DateTime.tryParse(endRaw.substring(0, 10))
          : null;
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
        dates.add(
          '${cur.year}-${cur.month.toString().padLeft(2, '0')}-${cur.day.toString().padLeft(2, '0')}',
        );
        cur = cur.add(const Duration(days: 1));
        safety++;
      }
    }
    return dates;
  }

  static List<Map<String, dynamic>> _flattenHolidays(dynamic raw) {
    final result = <Map<String, dynamic>>[];
    if (raw is List) {
      for (final item in raw) {
        if (item is! Map) continue;
        final map = Map<String, dynamic>.from(item);
        final nested = map['holidays'];
        if (nested is List) {
          final policyName =
              (map['name'] ?? map['policyName'] ?? 'Company').toString();
          for (final h in nested) {
            if (h is Map) {
              result.add({
                ...Map<String, dynamic>.from(h),
                'policyName': policyName,
              });
            }
          }
        } else {
          result.add(map);
        }
      }
    }
    return result;
  }

  // ---------------------------------------------------------------------------
  // Employees
  // ---------------------------------------------------------------------------

  Future<List<Map<String, dynamic>>> employees({
    bool activeOnly = false,
    bool forceRefresh = false,
  }) async {
    if (!forceRefresh &&
        _employeeCache != null &&
        _employeeCacheAt != null &&
        DateTime.now().difference(_employeeCacheAt!) < _cacheTtl) {
      return _filterEmployees(_employeeCache!, activeOnly: activeOnly);
    }

    List<Map<String, dynamic>> rows;
    try {
      rows = await _list('/employees');
    } catch (_) {
      // Standard Employee roles lack direct /api/v1/employees permission, but
      // the backend data gateway returns a PII-sanitized directory for task
      // assignment and colleague pickers.
      try {
        rows = await gatewayList(
          'employees',
          query:
              'select=id,employee_id,first_name,last_name,designation,status,account_status,phone,avatar_url,departments!employees_department_id_fkey(name)&order=first_name.asc&limit=500',
        );
      } catch (_) {
        rows = await gatewayList(
          'employees',
          query:
              'select=id,employee_id,first_name,last_name,designation,status,account_status,phone,avatar_url&order=first_name.asc&limit=500',
        );
      }
    }
    final normalized = rows.map((row) {
      final profile = row['profile_data'] is Map
          ? Map<String, dynamic>.from(row['profile_data'] as Map)
          : const <String, dynamic>{};
      final embeddedDept = row['departments'] is Map
          ? Map<String, dynamic>.from(row['departments'] as Map)
          : row['department'] is Map
              ? Map<String, dynamic>.from(row['department'] as Map)
              : const <String, dynamic>{};
      String first(List<String> keys) {
        for (final source in [row, profile]) {
          for (final key in keys) {
            final value = source[key];
            if (value != null &&
                value is! Map &&
                value.toString().trim().isNotEmpty) {
              return value.toString().trim();
            }
          }
        }
        return '';
      }

      final firstName = first(['firstName', 'first_name']);
      final lastName = first(['lastName', 'last_name']);
      final directName = first(['name', 'fullName', 'full_name']);
      final fullName = directName.isNotEmpty
          ? directName
          : [firstName, lastName].where((value) => value.isNotEmpty).join(' ');
      final deptName =
          first(['department', 'departmentName', 'department_name']);
      final resolvedDept = deptName.isNotEmpty
          ? deptName
          : (embeddedDept['name']?.toString().trim() ?? '');
      return <String, dynamic>{
        ...row,
        'id': first(['id']),
        'employeeId': first(['employeeId', 'employee_id', 'employeeCode']),
        'employee_id': first(['employeeId', 'employee_id', 'employeeCode']),
        'name': fullName,
        'firstName': firstName,
        'lastName': lastName,
        'department': resolvedDept,
        'designation': first(['designation', 'jobTitle', 'job_title']),
        'phone': first([
          'phone',
          'phone_number',
          'mobile',
          'contactNumber',
          'contact_number'
        ]),
        'avatarUrl': first(['avatarUrl', 'avatar_url', 'avatar']),
        'status': first(['status', 'accountStatus', 'account_status']),
      };
    }).toList(growable: false);

    _employeeCache = normalized;
    _employeeCacheAt = DateTime.now();
    return _filterEmployees(normalized, activeOnly: activeOnly);
  }

  static List<Map<String, dynamic>> _filterEmployees(
    List<Map<String, dynamic>> list, {
    required bool activeOnly,
  }) {
    if (!activeOnly) return list;
    return list.where((employee) {
      final status = employee['status']?.toString().trim().toLowerCase() ?? '';
      return status.isEmpty || status == 'active';
    }).toList(growable: false);
  }

  /// Fetches the PII-safe active colleague directory (`/employees/assignable-directory`)
  /// so ALL roles (including Employees whose `/employees` route is scoped to self)
  /// can pick colleagues when assigning tasks. Falls back to `employees(activeOnly: true)`.
  Future<List<Map<String, dynamic>>> assignableEmployees() async {
    try {
      final rows = await _list('/employees/assignable-directory');
      if (rows.isNotEmpty) {
        final normalized = rows.map((row) {
          String first(List<String> keys) {
            for (final key in keys) {
              final value = row[key];
              if (value != null &&
                  value is! Map &&
                  value.toString().trim().isNotEmpty) {
                return value.toString().trim();
              }
            }
            return '';
          }

          final firstName = first(['firstName', 'first_name']);
          final lastName = first(['lastName', 'last_name']);
          final directName = first(['name', 'fullName', 'full_name']);
          final fullName = directName.isNotEmpty
              ? directName
              : [firstName, lastName]
                  .where((value) => value.isNotEmpty)
                  .join(' ');
          final empCode = first(['employeeId', 'employee_id', 'employeeCode']);
          return <String, dynamic>{
            ...row,
            'id': first(['id']).isNotEmpty ? first(['id']) : empCode,
            'employeeId': empCode,
            'employee_id': empCode,
            'name': fullName,
            'firstName': firstName,
            'lastName': lastName,
            'department': first(['department', 'departmentName', 'department_name']),
            'designation': first(['designation', 'jobTitle', 'job_title']),
            'role': first(['role']),
            'avatarUrl': first(['avatarUrl', 'avatar_url', 'avatar']),
            'status': first(['status', 'accountStatus', 'account_status']),
          };
        }).toList(growable: false);
        return _filterEmployees(normalized, activeOnly: true);
      }
    } catch (_) {
      // Fall back to standard active employees endpoint below.
    }
    return employees(activeOnly: true);
  }

  Future<Map<String, dynamic>> employee(String id) async {
    final response = await _api.get('/employees/$id');
    final data = response['data'];
    return data is Map ? Map<String, dynamic>.from(data) : response;
  }

  // ---------------------------------------------------------------------------
  // Shifts & Shift Requests
  // ---------------------------------------------------------------------------

  Future<List<Map<String, dynamic>>> shifts() => _list('/shifts');

  Future<List<Map<String, dynamic>>> shiftAssignmentSummary() =>
      _list('/shifts/assignment-summary')
          .catchError((_) => <Map<String, dynamic>>[]);

  Future<Map<String, dynamic>> createShift(Map<String, dynamic> payload) =>
      _api.post('/shifts', body: payload);

  Future<Map<String, dynamic>> assignEmployeesToShift(
    String shiftId,
    List<String> employeeIds,
  ) =>
      _api.put('/shifts/$shiftId/assignments', body: {
        'employeeIds': employeeIds,
      });

  Future<Map<String, dynamic>> createShiftRequest(
          Map<String, dynamic> payload) =>
      _api.post('/shifts/requests', body: payload);

  Future<List<Map<String, dynamic>>> shiftRequests() async {
    final results = <Map<String, dynamic>>[];
    final seen = <String>{};

    void addAll(List<Map<String, dynamic>> list) {
      for (final item in list) {
        final key = (item['id'] ??
                '${item['employeeId'] ?? item['employee_id']}_${item['requestedDate'] ?? item['requested_date']}_${item['requestedShift'] ?? item['requested_shift']}')
            .toString();
        if (seen.add(key)) results.add(item);
      }
    }

    final fetched = await Future.wait<List<Map<String, dynamic>>>([
      gatewayList(
        'shift_requests',
        query: 'select=*&order=created_at.desc&limit=100',
      ).catchError((_) => <Map<String, dynamic>>[]),
      gatewayList(
        'company_settings',
        query:
            'select=setting_key,setting_val&setting_key=in.(shift_requests_data,shift_requests_vps_data)&limit=2',
      ).catchError((_) => <Map<String, dynamic>>[]),
    ]);
    addAll(fetched[0]);
    for (final row in fetched[1]) {
      if (row['setting_val'] is List) {
        addAll((row['setting_val'] as List)
            .whereType<Map>()
            .map((e) => Map<String, dynamic>.from(e))
            .toList());
      }
    }
    return results;
  }

  Future<void> decideShiftRequest({
    required String requestId,
    required String status,
    String? rejectionReason,
    required String decidedBy,
  }) async {
    // 1. Update relational shift_requests table if record exists there.
    await _gatewayMutation(
      'shift_requests?id=eq.${Uri.encodeQueryComponent(requestId)}',
      'PATCH',
      {
        'status': status,
        if (rejectionReason != null && rejectionReason.isNotEmpty)
          'rejection_reason': rejectionReason,
        'updated_at': DateTime.now().toUtc().toIso8601String(),
      },
    ).catchError((_) => <String, dynamic>{});

    // 2. Sync both company_settings keys used by Web ShiftManagement
    // (`shift_requests_vps_data` is Web's primary key; `shift_requests_data` is legacy).
    final nowIso = DateTime.now().toUtc().toIso8601String();
    final rows = await gatewayList(
      'company_settings',
      query:
          'select=setting_key,setting_val&setting_key=in.(shift_requests_vps_data,shift_requests_data)&limit=2',
    ).catchError((_) => <Map<String, dynamic>>[]);
    for (final row in rows) {
      final settingKey = (row['setting_key'] ?? '').toString().trim();
      if (settingKey.isEmpty || row['setting_val'] is! List) continue;
      final list = (row['setting_val'] as List)
          .whereType<Map>()
          .map((e) => Map<String, dynamic>.from(e))
          .toList();
      var changed = false;
      for (final item in list) {
        if (item['id']?.toString() == requestId) {
          item['status'] = status;
          item['approvedBy'] = decidedBy;
          item['approvedAt'] = nowIso;
          if (rejectionReason != null && rejectionReason.isNotEmpty) {
            item['rejectionReason'] = rejectionReason;
          }
          changed = true;
        }
      }
      if (changed) {
        await _gatewayMutation(
          'company_settings?setting_key=eq.$settingKey',
          'PATCH',
          {'setting_val': list},
        );
      }
    }
    _settingsBundleCache = null;
    _settingsBundleCacheAt = null;
  }

  // ---------------------------------------------------------------------------
  // Payroll & Payslips (Web Authoritative payroll_records_data + API Merge)
  // ---------------------------------------------------------------------------

  static const _monthNames = [
    'January',
    'February',
    'March',
    'April',
    'May',
    'June',
    'July',
    'August',
    'September',
    'October',
    'November',
    'December',
  ];

  static ({int month, int year}) _parsePayrollPeriod(Map<String, dynamic> raw) {
    var m =
        int.tryParse('${raw['payrollMonth'] ?? raw['payroll_month'] ?? ''}');
    var y = int.tryParse(
        '${raw['payrollYear'] ?? raw['payroll_year'] ?? raw['year'] ?? ''}');
    if ((m == null || m < 1 || m > 12) && raw['month'] is String) {
      final parts = raw['month'].toString().trim().split(RegExp(r'\s+'));
      if (parts.isNotEmpty) {
        final idx = _monthNames.indexWhere(
            (name) => name.toLowerCase().startsWith(parts.first.toLowerCase()));
        if (idx >= 0) m = idx + 1;
      }
      if (parts.length > 1 && (y == null || y < 2000)) {
        y = int.tryParse(parts[1]);
      }
    }
    if (m == null || m < 1 || m > 12) {
      final parsed =
          DateTime.tryParse('${raw['payroll_month'] ?? raw['month'] ?? ''}');
      if (parsed != null) {
        m = parsed.month;
        if (y == null || y < 2000) y = parsed.year;
      }
    }
    final now = DateTime.now();
    return (
      month: (m != null && m >= 1 && m <= 12) ? m : now.month,
      year: (y != null && y >= 2000) ? y : now.year
    );
  }

  Future<Map<String, dynamic>> _companySettingsBundle(
      {bool forceRefresh = false}) async {
    if (!forceRefresh &&
        _settingsBundleCache != null &&
        _settingsBundleCacheAt != null &&
        DateTime.now().difference(_settingsBundleCacheAt!) < _payrollCacheTtl) {
      return _settingsBundleCache!;
    }

    const keys = [
      'payroll_records_data',
      'employee_profiles_data',
      'company_info',
      'holiday_policies_data',
      'holiday_calendar',
      'master_attendance_policies_data',
      'payroll_settings_config',
      'loan_records_data',
      'leave_requests_data',
      'sandwich_policies_data',
      'weekly_schedules_data',
      'employee_rewards_data',
      'overtime_policy_data',
      'department_ot_policies_data',
      'employee_ot_policies_data',
      'overtime_records_data',
      'overtime_requests_data',
    ];

    final bundle = <String, dynamic>{};
    final rows = await gatewayList(
      'company_settings',
      query:
          'select=setting_key,setting_val&setting_key=in.(${keys.join(',')})&limit=40',
    ).catchError((_) => <Map<String, dynamic>>[]);

    for (final row in rows) {
      final k = (row['setting_key'] ?? '').toString().trim();
      if (k.isNotEmpty && row.containsKey('setting_val')) {
        bundle[k] = row['setting_val'];
      }
    }

    // Fallback for environments/tests that only match individual `eq.` filters.
    if (bundle.isEmpty) {
      final individual = await Future.wait<List<Map<String, dynamic>>>([
        for (final key in keys)
          gatewayList(
            'company_settings',
            query: 'select=setting_key,setting_val&setting_key=eq.$key&limit=1',
          ).catchError((_) => <Map<String, dynamic>>[]),
      ]);
      for (var i = 0; i < keys.length; i++) {
        if (individual[i].isNotEmpty) {
          bundle[keys[i]] = individual[i].first['setting_val'];
        }
      }
    }

    // Hydrate standalone caches so Payslip & Leave screens avoid duplicate calls.
    if (bundle['company_info'] is Map) {
      _companyInfoCache =
          Map<String, dynamic>.from(bundle['company_info'] as Map);
      _companyInfoCacheAt = DateTime.now();
    }
    if (bundle.containsKey('holiday_policies_data')) {
      _holidaysCache = _flattenHolidays(bundle['holiday_policies_data']);
      _holidaysCacheAt = DateTime.now();
    } else if (bundle.containsKey('holiday_calendar')) {
      _holidaysCache = _flattenHolidays(bundle['holiday_calendar']);
      _holidaysCacheAt = DateTime.now();
    }

    if (bundle['weekly_schedules_data'] is List) {
      _weeklySchedulesCache = (bundle['weekly_schedules_data'] as List)
          .whereType<Map>()
          .map((e) => Map<String, dynamic>.from(e))
          .toList(growable: false);
      _weeklySchedulesCacheAt = DateTime.now();
    }

    _settingsBundleCache = bundle;
    _settingsBundleCacheAt = DateTime.now();
    return bundle;
  }

  /// Fetches employee master records including unredacted `profile_data`,
  /// `basic_salary`, `joining_date`, `bank_name`, `account_number`, `ifsc_code`,
  /// `company_id`, `phone`, and `status` via the Data Gateway (photo-free),
  /// merged with Web `company_settings.employee_profiles_data` overrides
  /// (`salaryDetails.monthlyCtc`, `withPf`, `salaryScheme`, `bankDetails`,
  /// `panNumber`, `exitDate`) matching Web `HRMSContext.tsx:14113`.
  Future<List<Map<String, dynamic>>> _payrollEmployees({
    bool forceRefresh = false,
    Map<String, dynamic>? profilesOverlay,
  }) async {
    final canUseCache = !forceRefresh &&
        _payrollEmployeesCache != null &&
        _payrollEmployeesCacheAt != null &&
        DateTime.now().difference(_payrollEmployeesCacheAt!) < _cacheTtl;

    List<Map<String, dynamic>> baseNormalized;
    if (canUseCache) {
      baseNormalized = _payrollEmployeesCache!;
    } else {
      List<Map<String, dynamic>> rows = const [];
      // Strictly verified public.employees columns (NOTE: exit_date lives inside
      // profile_data / employee_profiles_data, NOT as a top-level SQL column).
      for (final q in const [
        'select=id,employee_id,first_name,last_name,designation,status,account_status,phone,basic_salary,joining_date,work_shift,attendance_method,bank_name,account_number,ifsc_code,pan_number,uan_number,company_id,department_id,profile_data,departments!employees_department_id_fkey(name)&limit=500',
        'select=id,employee_id,first_name,last_name,designation,status,account_status,phone,basic_salary,joining_date,work_shift,bank_name,account_number,ifsc_code,company_id,department_id,profile_data,departments!employees_department_id_fkey(name)&limit=500',
        'select=id,employee_id,first_name,last_name,designation,status,account_status,phone,basic_salary,joining_date,bank_name,account_number,ifsc_code,company_id,department_id,profile_data,departments!employees_department_id_fkey(name)&limit=500',
        'select=id,employee_id,first_name,last_name,designation,status,account_status,phone,basic_salary,joining_date,bank_name,account_number,ifsc_code,company_id,department_id,profile_data&limit=500',
        'select=*,departments!employees_department_id_fkey(name)&limit=500',
        'select=*&limit=500',
      ]) {
        try {
          rows = await gatewayList('employees', query: q);
          if (rows.isNotEmpty) break;
        } catch (_) {
          // Try narrower/fallback projection.
        }
      }

      if (rows.isEmpty) {
        rows = await employees(forceRefresh: forceRefresh)
            .catchError((_) => <Map<String, dynamic>>[]);
      }

      baseNormalized = rows.map((row) {
        final profile = row['profile_data'] is Map
            ? Map<String, dynamic>.from(row['profile_data'] as Map)
            : const <String, dynamic>{};
        final embeddedDept = row['departments'] is Map
            ? Map<String, dynamic>.from(row['departments'] as Map)
            : row['department'] is Map
                ? Map<String, dynamic>.from(row['department'] as Map)
                : const <String, dynamic>{};

        String pick(List<String> keys) {
          for (final src in [row, profile]) {
            for (final k in keys) {
              final v = src[k];
              if (v != null && v is! Map && v.toString().trim().isNotEmpty) {
                return v.toString().trim();
              }
            }
          }
          return '';
        }

        final firstName = pick(['firstName', 'first_name']);
        final lastName = pick(['lastName', 'last_name']);
        final fullName = pick(['name', 'fullName', 'full_name']).isNotEmpty
            ? pick(['name', 'fullName', 'full_name'])
            : [firstName, lastName].where((p) => p.isNotEmpty).join(' ');
        final dept =
            pick(['department', 'departmentName', 'department_name']).isNotEmpty
                ? pick(['department', 'departmentName', 'department_name'])
                : (embeddedDept['name']?.toString().trim() ?? '');

        // Authoritative SQL employees.status ALWAYS wins over legacy JSONB profile_data.status
        // so deactivated staff whose profile_data still says "Active" are never resurrected.
        final rowStatus =
            (row['status'] ?? row['account_status'] ?? '').toString().trim();
        final profileStatus = (profile['status'] ?? '').toString().trim();
        final resolvedStatus = rowStatus.isNotEmpty ? rowStatus : profileStatus;

        return <String, dynamic>{
          ...row,
          'id': pick(['id']),
          'employeeId': pick(['employeeId', 'employee_id', 'employeeCode']),
          'employee_id': pick(['employeeId', 'employee_id', 'employeeCode']),
          'name': fullName,
          'firstName': firstName,
          'lastName': lastName,
          'department': dept,
          'designation': pick(['designation', 'jobTitle', 'job_title']),
          'phone': pick([
            'phone',
            'phone_number',
            'mobile',
            'contactNumber',
            'contact_number',
          ]),
          'status': resolvedStatus,
        };
      }).toList(growable: false);

      _payrollEmployeesCache = baseNormalized;
      _payrollEmployeesCacheAt = DateTime.now();
    }

    if (profilesOverlay == null || profilesOverlay.isEmpty) {
      return baseNormalized;
    }

    // Index `employee_profiles_data` case-insensitively by key, employeeId, and id.
    final extById = <String, Map<String, dynamic>>{};
    profilesOverlay.forEach((key, val) {
      if (val is! Map) return;
      final m = Map<String, dynamic>.from(val);
      final kNorm = key.trim().toLowerCase();
      if (kNorm.isNotEmpty) extById[kNorm] = m;
      final eCode = (m['employeeId'] ?? m['employee_id'] ?? '')
          .toString()
          .trim()
          .toLowerCase();
      if (eCode.isNotEmpty) extById[eCode] = m;
      final eUuid = (m['id'] ?? '').toString().trim().toLowerCase();
      if (eUuid.isNotEmpty) extById[eUuid] = m;
    });

    return baseNormalized.map((emp) {
      final code = (emp['employeeId'] ?? emp['employee_id'] ?? '')
          .toString()
          .trim()
          .toLowerCase();
      final uuid = (emp['id'] ?? '').toString().trim().toLowerCase();
      final ext = extById[code] ?? extById[uuid];
      if (ext == null) return emp;

      final existingProfile = emp['profile_data'] is Map
          ? Map<String, dynamic>.from(emp['profile_data'] as Map)
          : <String, dynamic>{};
      final extSalary = ext['salaryDetails'] is Map
          ? Map<String, dynamic>.from(ext['salaryDetails'] as Map)
          : null;
      final existingSalary = existingProfile['salaryDetails'] is Map
          ? Map<String, dynamic>.from(existingProfile['salaryDetails'] as Map)
          : <String, dynamic>{};
      final mergedSalary = <String, dynamic>{
        ...existingSalary,
        if (extSalary != null) ...extSalary,
      };
      final extBank = ext['bankDetails'] is Map
          ? Map<String, dynamic>.from(ext['bankDetails'] as Map)
          : null;
      final existingBank = existingProfile['bankDetails'] is Map
          ? Map<String, dynamic>.from(existingProfile['bankDetails'] as Map)
          : <String, dynamic>{};
      final mergedBank = <String, dynamic>{
        ...existingBank,
        if (extBank != null) ...extBank,
      };

      final authoritativeSqlStatus = (emp['status'] ?? '').toString().trim();
      final extStatus = (ext['status'] ?? '').toString().trim();
      final finalStatus = authoritativeSqlStatus.isNotEmpty
          ? authoritativeSqlStatus
          : extStatus;

      final mergedProfile = <String, dynamic>{
        ...existingProfile,
        ...ext,
        if (finalStatus.isNotEmpty) 'status': finalStatus,
        if (mergedSalary.isNotEmpty) 'salaryDetails': mergedSalary,
        if (mergedBank.isNotEmpty) 'bankDetails': mergedBank,
      };

      final extJoin =
          (ext['joiningDate'] ?? ext['dateOfJoining'] ?? '').toString().trim();
      return <String, dynamic>{
        ...emp,
        'profile_data': mergedProfile,
        if (ext.containsKey('withPf')) 'withPf': ext['withPf'],
        if (extJoin.isNotEmpty && '${emp['joining_date'] ?? ''}'.trim().isEmpty)
          'joining_date': extJoin,
        if (finalStatus.isNotEmpty) 'status': finalStatus,
      };
    }).toList(growable: false);
  }

  static bool _isInactiveEmployee(Map<String, dynamic> emp) {
    final profile = emp['profile_data'] is Map
        ? Map<String, dynamic>.from(emp['profile_data'] as Map)
        : const <String, dynamic>{};
    // Check authoritative SQL status FIRST; only fall back to profile_data.status if empty.
    final st =
        (emp['status'] ?? emp['account_status'] ?? profile['status'] ?? '')
            .toString()
            .trim()
            .toLowerCase();
    return st.isNotEmpty && st != 'active';
  }

  static bool _isSecondaryCompanyRecord(
      Map<String, dynamic> rec, Map<String, dynamic>? emp) {
    final recCid = (rec['company_id'] ?? rec['companyId'] ?? '')
        .toString()
        .trim()
        .toLowerCase();
    if (recCid == 'company-b') return true;
    final empCid = (emp?['company_id'] ?? emp?['companyId'] ?? '')
        .toString()
        .trim()
        .toLowerCase();
    if (empCid == 'company-b') return true;
    final code = (rec['employeeId'] ?? rec['employee_id'] ?? '')
        .toString()
        .trim()
        .toUpperCase();
    if (code.startsWith('EMP-B')) return true;
    return false;
  }

  List<Map<String, dynamic>> _normalizeSettingsPayrollList(
    dynamic settingVal, {
    int? month,
    int? year,
    String? employeeId,
  }) {
    if (settingVal is! List) return const [];

    final normalized = <Map<String, dynamic>>[];
    for (final item in settingVal) {
      if (item is! Map) continue;
      final raw = Map<String, dynamic>.from(item);
      final empCode =
          (raw['employeeId'] ?? raw['employee_id'] ?? '').toString().trim();
      if (empCode.isEmpty ||
          empCode.toUpperCase() == 'VRM-001' ||
          empCode.toUpperCase() == 'EMP-000') {
        continue;
      }
      final period = _parsePayrollPeriod(raw);
      if (month != null && period.month != month) continue;
      if (year != null && period.year != year) continue;
      if (employeeId != null && employeeId.isNotEmpty) {
        if (empCode.toLowerCase() != employeeId.trim().toLowerCase()) continue;
      }

      double numVal(List<String> keys, [double fallback = 0]) {
        for (final k in keys) {
          final parsed = double.tryParse('${raw[k] ?? ''}');
          if (parsed != null) return parsed;
        }
        return fallback;
      }

      final basic = numVal(['basicSalary', 'basic_salary']);
      final hra = numVal(['hra']);
      final da = numVal(['da']);
      final conveyance = numVal(['conveyance']);
      final bonus = numVal(['bonus']);
      final ot = numVal(['overtimeAmount', 'otVariableAmount']);
      final gross = numVal(['grossSalary', 'gross_salary'],
          basic + hra + da + conveyance + bonus + ot);
      final net = numVal(['netSalary', 'net_salary']);
      final pf = numVal(['pfAmount', 'epfDeduction']);
      final esic = numVal(['esicAmount', 'esiDeduction']);
      // IMPORTANT: NEVER map Web `taxDeduction` to `professionalTax`!
      // On Web HRMSContext.tsx:14681, `taxDeduction` stores total statutory
      // deductions (EPF + ESIC + PT), so reading it as PT double-counted EPF/ESIC.
      final pt = numVal(['professionalTax']);
      final lopAmt = numVal(['lopAmount', 'leaveDeduction']);
      final lateDed = numVal(['lateAttendanceDeduction']);
      final advDed = numVal(['advanceRecovery', 'advanceDeduction']);
      final loanDed = numVal(['loanRecovery', 'loanDeduction']);
      final otherDed = numVal(['otherDeductions']);
      final totalDed = numVal(
        ['totalDeductions', 'total_deductions'],
        (gross - net).clamp(0, double.infinity),
      );
      final calDays = numVal(
        ['calendarDays', 'calendarDaysInMonth'],
        DateTime(period.year, period.month + 1, 0).day.toDouble(),
      );
      final lopDays = numVal(['lopDays', 'unpaidLeaves']);
      final paidDays = numVal(
          ['totalPaidDays', 'paidDays'], (calDays - lopDays).clamp(0, calDays));

      // IMPORTANT: Only preserve explicit monthlyCtc/monthlySalary/ctc if present
      // on the raw record — NEVER default monthlySalary to prorated `gross`!
      final explicitCtc = numVal(['monthlyCtc', 'monthlySalary', 'ctc'], 0);

      normalized.add({
        ...raw,
        'source': 'web_settings',
        '_hasExplicitCalendarSummary': raw['calendarDays'] != null &&
            raw['paidWeekOffDays'] != null &&
            raw['paidHolidayDays'] != null,
        'employeeId': empCode,
        'employeeName': (raw['employeeName'] ?? empCode).toString().trim(),
        'designation': (raw['designation'] ?? '').toString().trim(),
        'department': (raw['department'] ?? '').toString().trim(),
        'payrollMonth': period.month,
        'payrollYear': period.year,
        if (explicitCtc > 0) 'monthlySalary': explicitCtc,
        if (explicitCtc > 0) 'monthlyCtc': explicitCtc,
        'basicSalary': basic,
        'hra': hra,
        'da': da,
        'conveyance': conveyance,
        'bonus': bonus,
        'overtimeAmount': ot,
        'grossSalary': gross,
        'pfAmount': pf,
        'esicAmount': esic,
        'professionalTax': pt,
        'lopAmount': lopAmt,
        'lateAttendanceDeduction': lateDed,
        'advanceRecovery': advDed,
        'loanRecovery': loanDed,
        'otherDeductions': otherDed,
        'totalDeductions': totalDed,
        'netSalary': net,
        'calendarDays': calDays,
        'workingDays': numVal(['workingDays', 'scheduledWorkingDays'], 26),
        'presentDays': numVal(['presentDays']),
        'paidWeekOffDays': numVal(['paidWeekOffDays']),
        'paidHolidayDays': numVal(['paidHolidayDays']),
        'paidLeaveDays': numVal(['paidLeaveDays', 'paidLeaves']),
        'lopDays': lopDays,
        'totalPaidDays': paidDays,
        'status': (raw['status'] ?? 'Processed').toString(),
      });
    }
    return normalized;
  }

  Future<List<Map<String, dynamic>>> payrollRecords({
    int? month,
    int? year,
    String? employeeId,
  }) async {
    final targetMonth = (month ?? DateTime.now().month).clamp(1, 12);
    final targetYear = year ?? DateTime.now().year;
    final cacheKey =
        '$targetMonth|$targetYear|${(employeeId ?? '').trim().toLowerCase()}';
    final cached = _payrollRecordsCache[cacheKey];
    if (cached != null &&
        DateTime.now().difference(cached.at) < _payrollCacheTtl) {
      return cached.rows;
    }

    final calDays = DateTime(targetYear, targetMonth + 1, 0).day;
    final monthPad = targetMonth.toString().padLeft(2, '0');
    final monthStart = '$targetYear-$monthPad-01';
    final monthEnd =
        '$targetYear-$monthPad-${calDays.toString().padLeft(2, '0')}';

    // Single parallel round-trip:
    // 1) Batched company_settings (payroll_records_data, employee_profiles_data,
    //    company_info, holidays, master_attendance_policies_data,
    //    payroll_settings_config, loan_records_data, leave_requests_data)
    // 2) Full photo-free employee master directory (with authoritative SQL status)
    // 3) Photo-free attendance_records for the target month (verified columns + fallback)
    // 4) Leaves for the target employee/company
    // 5) Authoritative relational public.payroll_records (matches Web HRMSContext:14190)
    // 6) Shift definitions & assignments for shift-aware late attendance deduction
    final results = await Future.wait<dynamic>([
      _companySettingsBundle().catchError((_) => <String, dynamic>{}),
      _payrollEmployees().catchError((_) => <Map<String, dynamic>>[]),
      fetchAttendanceRange(
        fromIso: monthStart,
        toIso: monthEnd,
        descending: false,
        limit: 4000,
      ).catchError((_) => <Map<String, dynamic>>[]),
      leaves(employeeId: employeeId)
          .catchError((_) => <Map<String, dynamic>>[]),
      _payrollRecordsFromGateway(
        month: month,
        year: year,
        employeeId: employeeId,
      ).catchError((_) => <Map<String, dynamic>>[]),
      overtimeShiftContext().catchError(
        (_) => (
          shifts: <Map<String, dynamic>>[],
          shiftAssignments: <Map<String, dynamic>>[],
        ),
      ),
      statutorySettings().catchError((_) => <Map<String, dynamic>>[]),
    ]);

    final settingsBundle = results[0] as Map<String, dynamic>;
    final profilesOverlay = settingsBundle['employee_profiles_data'] is Map
        ? Map<String, dynamic>.from(
            settingsBundle['employee_profiles_data'] as Map)
        : null;
    // Merge Web `employee_profiles_data` overrides (withPf, salaryDetails, bankDetails,
    // panNumber, exitDate) onto employees — SQL status stays authoritative!
    final allEmployees = profilesOverlay != null && profilesOverlay.isNotEmpty
        ? await _payrollEmployees(profilesOverlay: profilesOverlay)
            .catchError((_) => results[1] as List<Map<String, dynamic>>)
        : results[1] as List<Map<String, dynamic>>;
    var monthAttendance = results[2] as List<Map<String, dynamic>>;
    if (employeeId != null && employeeId.trim().isNotEmpty) {
      final targetNorm = employeeId.trim().toLowerCase();
      final matchedEmp = allEmployees.cast<Map<String, dynamic>?>().firstWhere(
            (e) =>
                e != null &&
                ((e['employeeId'] ?? e['employee_id'] ?? '')
                            .toString()
                            .trim()
                            .toLowerCase() ==
                        targetNorm ||
                    (e['id'] ?? '').toString().trim().toLowerCase() ==
                        targetNorm),
            orElse: () => null,
          );
      final targetUuid =
          (matchedEmp?['id'] ?? '').toString().trim().toLowerCase();
      final hasForEmployee = monthAttendance.any((a) {
        final aid = (a['employee_id'] ?? a['employeeId'] ?? '')
            .toString()
            .trim()
            .toLowerCase();
        return aid == targetNorm ||
            (targetUuid.isNotEmpty && aid == targetUuid);
      });
      if (!hasForEmployee) {
        final empAtt = await attendance(employeeId: employeeId)
            .catchError((_) => <Map<String, dynamic>>[]);
        if (empAtt.isNotEmpty) {
          monthAttendance = [...monthAttendance, ...empAtt];
        }
      }
    }
    final dbLeaves = results[3] as List<Map<String, dynamic>>;
    final gatewayRecords = results[4] as List<Map<String, dynamic>>;
    final shiftCtx = results[5] as ({
      List<Map<String, dynamic>> shifts,
      List<Map<String, dynamic>> shiftAssignments,
    });
    final statutoryHistory = results[6] as List<Map<String, dynamic>>;
    final allSavedPayrollHistory =
        settingsBundle['payroll_records_data'] is List
            ? (settingsBundle['payroll_records_data'] as List)
                .whereType<Map>()
                .map((e) => Map<String, dynamic>.from(e))
                .toList(growable: false)
            : const <Map<String, dynamic>>[];

    // Merge Web `company_settings.leave_requests_data` with `public.leave_requests`
    // so leaves approved via Web (such as same-day Paid Leave approvals) match 100%.
    final settingsLeaves = settingsBundle['leave_requests_data'] is List
        ? (settingsBundle['leave_requests_data'] as List)
            .whereType<Map>()
            .map((e) => Map<String, dynamic>.from(e))
            .toList(growable: false)
        : const <Map<String, dynamic>>[];
    final mergedLeavesById = <String, Map<String, dynamic>>{};
    for (final l in dbLeaves) {
      final lid = (l['id'] ?? '').toString().trim();
      final k = lid.isNotEmpty
          ? lid
          : '${l['employeeId'] ?? l['employee_id']}_${l['startDate'] ?? l['start_date']}_${l['endDate'] ?? l['end_date']}';
      mergedLeavesById[k] = l;
    }
    for (final l in settingsLeaves) {
      final lid = (l['id'] ?? '').toString().trim();
      final k = lid.isNotEmpty
          ? lid
          : '${l['employeeId'] ?? l['employee_id']}_${l['startDate'] ?? l['start_date']}_${l['endDate'] ?? l['end_date']}';
      final existing = mergedLeavesById[k];
      final nextSt = (l['status'] ?? '').toString().trim().toLowerCase();
      final prevSt =
          (existing?['status'] ?? '').toString().trim().toLowerCase();
      if (existing == null || (nextSt == 'approved' && prevSt != 'approved')) {
        mergedLeavesById[k] = l;
      }
    }
    final allLeaves = mergedLeavesById.values.toList(growable: false);

    final settingsRecords = _normalizeSettingsPayrollList(
      settingsBundle['payroll_records_data'],
      month: month,
      year: year,
      employeeId: employeeId,
    );

    final payrollConfig = settingsBundle['payroll_settings_config'] is Map
        ? Map<String, dynamic>.from(
            settingsBundle['payroll_settings_config'] as Map)
        : null;
    final overtimePolicy = settingsBundle['overtime_policy_data'] is Map
        ? Map<String, dynamic>.from(
            settingsBundle['overtime_policy_data'] as Map)
        : null;
    final departmentOtPolicies =
        settingsBundle['department_ot_policies_data'] is List
            ? (settingsBundle['department_ot_policies_data'] as List)
                .whereType<Map>()
                .map((e) => Map<String, dynamic>.from(e))
                .toList(growable: false)
            : const <Map<String, dynamic>>[];
    final employeeOtPolicies =
        settingsBundle['employee_ot_policies_data'] is List
            ? (settingsBundle['employee_ot_policies_data'] as List)
                .whereType<Map>()
                .map((e) => Map<String, dynamic>.from(e))
                .toList(growable: false)
            : const <Map<String, dynamic>>[];
    final settingsOtRequests = _extractSettingsOtRecords(settingsBundle);
    final sandwichPolicies = settingsBundle['sandwich_policies_data'] is List
        ? (settingsBundle['sandwich_policies_data'] as List)
            .whereType<Map>()
            .map((e) => Map<String, dynamic>.from(e))
            .toList(growable: false)
        : const <Map<String, dynamic>>[];
    final weeklySchedules = settingsBundle['weekly_schedules_data'] is List
        ? (settingsBundle['weekly_schedules_data'] as List)
            .whereType<Map>()
            .map((e) => Map<String, dynamic>.from(e))
            .toList(growable: false)
        : const <Map<String, dynamic>>[];
    final employeeRewards = settingsBundle['employee_rewards_data'] is List
        ? (settingsBundle['employee_rewards_data'] as List)
            .whereType<Map>()
            .map((e) => Map<String, dynamic>.from(e))
            .toList(growable: false)
        : const <Map<String, dynamic>>[];

    // 1. Strictly APPROVED OT totals for Payroll Gross/ESIC/Net calculation
    //    (mirrors Web `policyEngine.ts:1993-2146` — unapproved raw attendance
    //    OT is NEVER injected into Payroll Gross/Net Salary).
    final approvedPayrollOtByEmp =
        OvertimeCalculator.calculateApprovedPayrollOtTotals(
      month: targetMonth,
      year: targetYear,
      employees: allEmployees,
      attendanceRecords: monthAttendance,
      overtimeRecords: settingsOtRequests,
      departmentOtPolicies: departmentOtPolicies,
      employeeOtPolicies: employeeOtPolicies,
      overtimePolicy: overtimePolicy,
      payrollConfig: payrollConfig,
      includePaidRequests: true,
    );

    // 2. Informational attendance-based OT totals for Payroll Register export
    //    (mirrors Web `PayrollManagement.tsx:964-998` without altering Gross/Net).
    final dailyOtEntries = OvertimeCalculator.buildDailyEntries(
      month: targetMonth,
      year: targetYear,
      employees: allEmployees,
      attendanceRecords: monthAttendance,
      overtimeRecords: settingsOtRequests,
      departmentOtPolicies: departmentOtPolicies,
      employeeOtPolicies: employeeOtPolicies,
      overtimePolicy: overtimePolicy,
      payrollConfig: payrollConfig,
      shifts: shiftCtx.shifts,
      shiftAssignments: shiftCtx.shiftAssignments,
    );
    final otTotalsByEmp =
        <String, ({int minutes, double amount, bool eligible})>{};
    for (final entry in dailyOtEntries) {
      if (!entry.showAmount) continue;
      final k = entry.employeeId.trim().toLowerCase();
      if (k.isEmpty) continue;
      final prev = otTotalsByEmp[k];
      otTotalsByEmp[k] = (
        minutes: (prev?.minutes ?? 0) + entry.effectiveOtMinutes,
        amount: ((prev?.amount ?? 0) + (entry.amount ?? 0)),
        eligible: true,
      );
    }
    final attendancePolicies =
        settingsBundle['master_attendance_policies_data'] is List
            ? (settingsBundle['master_attendance_policies_data'] as List)
                .whereType<Map>()
                .map((e) => Map<String, dynamic>.from(e))
                .toList(growable: false)
            : const <Map<String, dynamic>>[];
    final loanList = settingsBundle['loan_records_data'] is List
        ? (settingsBundle['loan_records_data'] as List)
            .whereType<Map>()
            .map((e) => Map<String, dynamic>.from(e))
            .toList(growable: false)
        : const <Map<String, dynamic>>[];

    final allHolidays = settingsBundle.containsKey('holiday_policies_data')
        ? _flattenHolidays(settingsBundle['holiday_policies_data'])
        : (_holidaysCache ??
            _flattenHolidays(settingsBundle['holiday_calendar']));
    final holidayDates = _expandPaidHolidayDates(allHolidays);

    final empById = <String, Map<String, dynamic>>{};
    for (final emp in allEmployees) {
      final code = (emp['employeeId'] ?? emp['employee_id'] ?? '')
          .toString()
          .trim()
          .toLowerCase();
      final uuid = (emp['id'] ?? '').toString().trim().toLowerCase();
      if (code.isNotEmpty) empById[code] = emp;
      if (uuid.isNotEmpty) empById[uuid] = emp;
    }

    // Mirror Web HRMSContext.tsx:14968-15075 strictly:
    // 1) When relational `public.payroll_records` (`gatewayRecords`) has rows for
    //    this period, use them as the authoritative staff roster and overlay Web's
    //    saved `company_settings.payroll_records_data` ON TOP (so Web's complete
    //    earningsBreakdown, deductionsBreakdown, grossSalary, netSalary & withPf
    //    never get overwritten by stale legacy SQL columns like working_days=26 /
    //    present_days=5 / partial basic_salary!), while preserving highest status
    //    (Paid > Sent to Accounts > Approved > Processed) and SQL `id`.
    // 2) Otherwise use `settingsRecords`.
    // 3) Only if both are empty, fall back to `/payroll/records`.
    int statusRank(dynamic s) {
      final up = (s ?? '').toString().trim().toUpperCase();
      if (up == 'PAID') return 4;
      if (up == 'SENT TO ACCOUNTS') return 3;
      if (up == 'APPROVED' || up == 'VERIFIED') return 2;
      if (up == 'PROCESSED') return 1;
      return 0;
    }

    String higherStatus(dynamic a, dynamic b) {
      final aStr = (a ?? '').toString().trim();
      final bStr = (b ?? '').toString().trim();
      if (statusRank(aStr) >= statusRank(bStr)) {
        return aStr.isNotEmpty ? aStr : (bStr.isNotEmpty ? bStr : 'Processed');
      }
      return bStr.isNotEmpty ? bStr : (aStr.isNotEmpty ? aStr : 'Processed');
    }

    final settingsByKey = <String, Map<String, dynamic>>{};
    for (final sr in settingsRecords) {
      final code = (sr['employeeId'] ?? sr['employee_id'] ?? '')
          .toString()
          .trim()
          .toUpperCase();
      if (code.isEmpty) continue;
      final sp = _parsePayrollPeriod(sr);
      settingsByKey['${code}_${sp.year}_${sp.month}'] = sr;
    }

    List<Map<String, dynamic>> rawSourceRecords;
    if (gatewayRecords.isNotEmpty) {
      final seenGatewayKeys = <String>{};
      final mergedGateway = gatewayRecords.map((gr) {
        final code = (gr['employeeId'] ?? gr['employee_id'] ?? '')
            .toString()
            .trim()
            .toUpperCase();
        final gp = _parsePayrollPeriod(gr);
        final key = '${code}_${gp.year}_${gp.month}';
        if (code.isNotEmpty) seenGatewayKeys.add(key);
        final saved = settingsByKey[key];
        if (saved == null) return gr;
        final grName = (gr['employeeName'] ?? '').toString().trim();
        final savedName = (saved['employeeName'] ?? '').toString().trim();
        return <String, dynamic>{
          ...gr,
          ...saved,
          'id': gr['id'] ?? saved['id'],
          'employeeId': gr['employeeId'] ?? saved['employeeId'],
          'employeeName': grName.isNotEmpty && grName.toUpperCase() != code
              ? grName
              : (savedName.isNotEmpty ? savedName : grName),
          'status': higherStatus(gr['status'], saved['status']),
        };
      }).toList();
      // Include active-employee payroll records saved in company_settings.payroll_records_data
      // whose relational payroll_records row is missing (e.g. mid-month joiner VRM-045).
      // Inactive, archived, and CEO rows are strictly excluded below via empById & isCeoEmployeeRecord.
      for (final entry in settingsByKey.entries) {
        if (!seenGatewayKeys.contains(entry.key)) {
          mergedGateway.add(entry.value);
        }
      }
      rawSourceRecords = mergedGateway;
    } else if (settingsRecords.isNotEmpty) {
      rawSourceRecords = settingsRecords;
    } else {
      rawSourceRecords = await _list('/payroll/records', query: {
        if (month != null) 'month': month,
        if (year != null) 'year': year,
        if (employeeId != null && employeeId.isNotEmpty)
          'employeeId': employeeId,
      }).catchError((_) => <Map<String, dynamic>>[]);
    }

    // Strict deduplication per (employeeId, year, month) matching Web PayrollManagement.tsx:278-290.
    final deduped = <String, Map<String, dynamic>>{};
    for (final rec in rawSourceRecords) {
      if (isCeoEmployeeRecord(rec)) continue;
      final code = (rec['employeeId'] ?? rec['employee_id'] ?? '')
          .toString()
          .trim()
          .toUpperCase();
      if (code.isEmpty || code == 'VRM-001' || code == 'EMP-000') continue;
      final p = _parsePayrollPeriod(rec);
      final key = '${code}_${p.year}_${p.month}';
      final existing = deduped[key];
      if (existing == null) {
        deduped[key] = rec;
      } else {
        final nextNet =
            double.tryParse('${rec['netSalary'] ?? rec['net_salary'] ?? 0}') ??
                0;
        final prevNet = double.tryParse(
                '${existing['netSalary'] ?? existing['net_salary'] ?? 0}') ??
            0;
        if ((nextNet > 0 && prevNet == 0) ||
            '${rec['id'] ?? ''}'.compareTo('${existing['id'] ?? ''}') > 0) {
          deduped[key] = rec;
        }
      }
    }

    final isCompanyWideView = employeeId == null || employeeId.trim().isEmpty;

    final recalculated = deduped.values
        .where((rec) => !isCeoEmployeeRecord(rec))
        .map((rec) {
          final p = _parsePayrollPeriod(rec);
          final code = (rec['employeeId'] ?? rec['employee_id'] ?? '')
              .toString()
              .trim()
              .toLowerCase();
          final emp = empById[code];

          // Match Web PayrollManagement.tsx:253-266 + HRMSContext.tsx:14495-14502:
          // Exclude secondary-company rows, CEO/Owner, deleted employees, and Inactive staff.
          if (_isSecondaryCompanyRecord(rec, emp)) return null;
          if (emp != null) {
            if (isCeoEmployeeRecord(emp)) return null;
            if (_isInactiveEmployee(emp)) return null;
          } else if (isCompanyWideView && allEmployees.isNotEmpty) {
            return null;
          }

          final recMonth = month ?? p.month;
          final recYear = year ?? p.year;
          final useLiveMonthData =
              recMonth == targetMonth && recYear == targetYear;
          final statusLower =
              (rec['status'] ?? 'Processed').toString().trim().toLowerCase();
          final isLockedPaid = statusLower == 'paid' ||
              rec['isLocked'] == true ||
              rec['locked'] == true;
          final hasLiveMonthInputs = useLiveMonthData &&
              emp != null &&
              (monthAttendance.isNotEmpty || allLeaves.isNotEmpty);
          final hasWebBreakdown = rec['earningsBreakdown'] is List &&
              (rec['earningsBreakdown'] as List).isNotEmpty;
          final approvedOtForCalc =
              useLiveMonthData ? approvedPayrollOtByEmp[code] : null;
          // Mirror Web HRMSContext.tsx:16092-16209 strictly:
          // - Paid / Locked records preserve their finalized Web financial snapshot.
          // - Open / Processed records recalculate LIVE from current attendance,
          //   approved leaves, holidays, sandwich policy, shifts, late policy,
          //   loans, and STRICTLY APPROVED overtime so Mobile always matches Web 100%.
          final computed = (!isLockedPaid && hasLiveMonthInputs)
              ? PayrollCalculator.recalculateRecord(
                  record: rec,
                  employee: emp,
                  monthAttendance: monthAttendance,
                  approvedLeaves: allLeaves,
                  holidayDates: holidayDates,
                  month: recMonth,
                  year: recYear,
                  payrollConfig: payrollConfig,
                  attendancePolicies: attendancePolicies,
                  loanRecords: loanList,
                  shifts: shiftCtx.shifts,
                  shiftAssignments: shiftCtx.shiftAssignments,
                  sandwichPolicies: sandwichPolicies,
                  weeklySchedules: weeklySchedules,
                  rewardRecords: employeeRewards,
                  statutorySettingsHistory: statutoryHistory,
                  priorPayrollRecords: allSavedPayrollHistory,
                  liveOvertimeHours: useLiveMonthData
                      ? (approvedOtForCalc?.hours ?? 0.0)
                      : null,
                  liveOvertimeAmount: useLiveMonthData
                      ? (approvedOtForCalc?.amount ?? 0.0)
                      : null,
                  preserveSavedLateWhenPolicyEmpty: true,
                )
              : (hasWebBreakdown
                  ? PayrollCalculator.reconcileWebRecord(
                      record: rec,
                      employee: emp,
                      monthAttendance:
                          useLiveMonthData ? monthAttendance : const [],
                      approvedLeaves: useLiveMonthData ? allLeaves : const [],
                      holidayDates: holidayDates,
                      month: recMonth,
                      year: recYear,
                      payrollConfig: payrollConfig,
                      attendancePolicies: attendancePolicies,
                      loanRecords: loanList,
                      shifts: shiftCtx.shifts,
                      shiftAssignments: shiftCtx.shiftAssignments,
                    )
                  : PayrollCalculator.recalculateRecord(
                      record: rec,
                      employee: emp,
                      monthAttendance:
                          useLiveMonthData ? monthAttendance : const [],
                      approvedLeaves: useLiveMonthData ? allLeaves : const [],
                      holidayDates: holidayDates,
                      month: recMonth,
                      year: recYear,
                      payrollConfig: payrollConfig,
                      attendancePolicies: attendancePolicies,
                      loanRecords: loanList,
                      shifts: shiftCtx.shifts,
                      shiftAssignments: shiftCtx.shiftAssignments,
                      sandwichPolicies: sandwichPolicies,
                      weeklySchedules: weeklySchedules,
                      rewardRecords: employeeRewards,
                      statutorySettingsHistory: statutoryHistory,
                      priorPayrollRecords: allSavedPayrollHistory,
                      liveOvertimeHours: useLiveMonthData
                          ? (approvedOtForCalc?.hours ?? 0.0)
                          : null,
                      liveOvertimeAmount: useLiveMonthData
                          ? (approvedOtForCalc?.amount ?? 0.0)
                          : null,
                      preserveSavedLateWhenPolicyEmpty: true,
                    ));

          final empProfile = emp?['profile_data'] is Map
              ? Map<String, dynamic>.from(emp!['profile_data'] as Map)
              : const <String, dynamic>{};
          final empBank = emp?['bankDetails'] is Map
              ? Map<String, dynamic>.from(emp!['bankDetails'] as Map)
              : (empProfile['bankDetails'] is Map
                  ? Map<String, dynamic>.from(empProfile['bankDetails'] as Map)
                  : const <String, dynamic>{});
          String pickBank(List<String> keys) {
            for (final k in keys) {
              for (final src in [empBank, emp ?? const {}, empProfile, rec]) {
                final v = (src[k] ?? '').toString().trim();
                if (v.isNotEmpty) return v;
              }
            }
            return '';
          }

          final otElig = emp != null
              ? OvertimeCalculator.resolveEligibility(
                  employee: emp,
                  departmentOtPolicies: departmentOtPolicies,
                  employeeOtPolicies: employeeOtPolicies,
                  overtimePolicy: overtimePolicy,
                  dateIso: '$recYear-${recMonth.toString().padLeft(2, '0')}-15',
                )
              : null;
          final otSummary = useLiveMonthData ? otTotalsByEmp[code] : null;
          final isOtEligible =
              (otElig?.isEligible ?? false) || (otSummary?.eligible ?? false);
          final recOtHrs =
              double.tryParse('${computed['overtimeHours'] ?? 0}') ?? 0;
          final recOtAmt =
              double.tryParse('${computed['overtimeAmount'] ?? 0}') ?? 0;

          final otSummaryHours = otSummary != null
              ? ((otSummary.minutes / 60.0) * 100).roundToDouble() / 100
              : 0.0;

          return <String, dynamic>{
            ...computed,
            'bankName': pickBank(['bankName', 'bank_name']),
            'accountNumber': pickBank(
                ['accountNumber', 'account_number', 'bankAccountNumber']),
            'ifscCode': pickBank(['ifscCode', 'ifsc_code']).toUpperCase(),
            'otEligible': isOtEligible,
            'attendanceOtHours': isOtEligible
                ? ((recOtHrs > 0 ? recOtHrs : otSummaryHours) * 100)
                        .roundToDouble() /
                    100
                : 0.0,
            'attendanceOtAmount': isOtEligible
                ? ((recOtAmt > 0 ? recOtAmt : (otSummary?.amount ?? 0)) * 100)
                        .roundToDouble() /
                    100
                : 0.0,
          };
        })
        .whereType<Map<String, dynamic>>()
        .toList();

    recalculated.sort((a, b) => (a['employeeId'] ?? '')
        .toString()
        .compareTo((b['employeeId'] ?? '').toString()));
    _payrollRecordsCache[cacheKey] = (rows: recalculated, at: DateTime.now());
    return recalculated;
  }

  Future<List<Map<String, dynamic>>> _payrollRecordsFromGateway({
    int? month,
    int? year,
    String? employeeId,
  }) async {
    final rows = await gatewayList(
      'payroll_records',
      query:
          'select=*,employee:employees(id,employee_id,first_name,last_name,designation,status)&order=payroll_month.desc&limit=500',
    ).catchError((_) => <Map<String, dynamic>>[]);

    final normalized = <Map<String, dynamic>>[];
    for (final row in rows) {
      final emp = row['employee'] is Map
          ? Map<String, dynamic>.from(row['employee'] as Map)
          : const <String, dynamic>{};
      final empCode = (emp['employee_id'] ??
              row['employee_code'] ??
              row['employee_id'] ??
              '')
          .toString()
          .trim();
      if (empCode.toUpperCase() == 'VRM-001' ||
          empCode.toUpperCase() == 'EMP-000') {
        continue;
      }
      final empName = [emp['first_name'], emp['last_name']]
          .where((p) => p != null && p.toString().trim().isNotEmpty)
          .join(' ')
          .trim();

      int? recMonth;
      int? recYear;
      final rawMonth = row['payroll_month']?.toString() ?? '';
      final parsedDate = DateTime.tryParse(rawMonth);
      if (parsedDate != null) {
        recMonth = parsedDate.month;
        recYear = parsedDate.year;
      } else {
        recMonth = int.tryParse(rawMonth);
        recYear = int.tryParse('${row['payroll_year'] ?? ''}');
      }

      if (month != null && recMonth != null && recMonth != month) continue;
      if (year != null && recYear != null && recYear != year) continue;
      if (employeeId != null && employeeId.isNotEmpty) {
        final target = employeeId.trim().toLowerCase();
        final matches = empCode.toLowerCase() == target ||
            (row['employee_id']?.toString().toLowerCase() == target) ||
            (emp['id']?.toString().toLowerCase() == target);
        if (!matches) continue;
      }

      final basic = double.tryParse('${row['basic_salary'] ?? 0}') ?? 0;
      final da = double.tryParse('${row['da'] ?? 0}') ?? 0;
      final conv = double.tryParse('${row['conveyance'] ?? 0}') ?? 0;
      final hra =
          double.tryParse('${row['hra'] ?? row['allowances'] ?? 0}') ?? 0;
      final bonus = double.tryParse('${row['bonus'] ?? 0}') ?? 0;
      final otAmt = double.tryParse(
              '${row['overtime_amount'] ?? row['ot_variable_amount'] ?? 0}') ??
          0;
      final otHrs = double.tryParse('${row['overtime_hours'] ?? 0}') ?? 0;
      final gross = double.tryParse('${row['gross_salary'] ?? ''}') ??
          (basic + da + conv + hra + bonus + otAmt);
      final pt = double.tryParse('${row['professional_tax'] ?? 0}') ?? 0;
      final leaveDed = double.tryParse(
              '${row['lop_amount'] ?? row['leave_deduction'] ?? 0}') ??
          0;
      final lateDed =
          double.tryParse('${row['late_attendance_deduction'] ?? 0}') ?? 0;
      final pf = double.tryParse('${row['pf_amount'] ?? 0}') ?? 0;
      final esic = double.tryParse('${row['esic_amount'] ?? 0}') ?? 0;
      final totalDed = double.tryParse('${row['total_deductions'] ?? ''}') ??
          (pf + esic + pt + lateDed);

      normalized.add({
        ...row,
        'employeeId': empCode,
        'employeeName': empName.isNotEmpty ? empName : empCode,
        'designation': emp['designation'] ?? '',
        'payrollMonth': recMonth ?? month ?? DateTime.now().month,
        'payrollYear': recYear ?? year ?? DateTime.now().year,
        'basicSalary': basic,
        'da': da,
        'conveyance': conv,
        'hra': hra,
        'bonus': bonus,
        'overtimeHours': otHrs,
        'overtimeAmount': otAmt,
        'grossSalary': gross,
        'pfAmount': pf,
        'esicAmount': esic,
        'professionalTax': pt,
        'lateAttendanceDeduction': lateDed,
        'lopAmount': leaveDed,
        'totalDeductions': totalDed,
        'netSalary': double.tryParse('${row['net_salary'] ?? 0}') ?? 0,
        'workingDays': row['working_days'] ?? 26,
        'presentDays': row['present_days'] ?? 0,
        'paidLeaveDays': row['paid_leaves'] ?? 0,
        'lopDays': row['unpaid_leaves'] ?? 0,
      });
    }
    return normalized;
  }

  Future<Map<String, dynamic>> payslip(
    String employeeId, {
    required int month,
    required int year,
    Map<String, dynamic>? fallbackRecord,
  }) async {
    // 1. Prefer the live-recalculated Web-parity record so mobile payslips
    //    always match Web HRMS exact payable days, prorated CTC, and EPF/ESIC.
    Map<String, dynamic>? webRecord;
    if (fallbackRecord != null &&
        (fallbackRecord['source'] == 'web_settings' ||
            (fallbackRecord['earningsBreakdown'] is List &&
                (fallbackRecord['earningsBreakdown'] as List).isNotEmpty))) {
      webRecord = fallbackRecord;
    } else {
      final matches = await payrollRecords(
        month: month,
        year: year,
        employeeId: employeeId,
      ).catchError((_) => <Map<String, dynamic>>[]);
      if (matches.isNotEmpty) webRecord = matches.first;
    }

    if (webRecord != null) {
      return _buildOfficialPayslipPayload(
        employeeId: employeeId,
        month: month,
        year: year,
        record: webRecord,
      );
    }

    try {
      final response = await _api.get(
        '/payroll/employees/$employeeId/payslips',
        query: {'month': month, 'year': year},
      );
      final data = response['data'];
      if (data is Map) return Map<String, dynamic>.from(data);
      return response;
    } catch (_) {
      if (fallbackRecord != null) {
        return _buildOfficialPayslipPayload(
          employeeId: employeeId,
          month: month,
          year: year,
          record: fallbackRecord,
        );
      }
      rethrow;
    }
  }

  Future<Map<String, dynamic>> _buildOfficialPayslipPayload({
    required String employeeId,
    required int month,
    required int year,
    required Map<String, dynamic> record,
  }) async {
    // Fast path: when Payroll already embedded employee master details (DOJ,
    // Bank Account, PAN, CTC) and companyInfo is cached, avoid any extra HTTP
    // calls so Official Payslip opens instantaneously (< 16 ms).
    final hasEmbeddedProfile = record['_hasEmbeddedProfile'] == true ||
        ('${record['joiningDate'] ?? ''}'.trim().isNotEmpty &&
            '${record['accountNumber'] ?? ''}'.trim().isNotEmpty);

    Map<String, dynamic> company;
    Map<String, dynamic> empDetail = const <String, dynamic>{};

    if (hasEmbeddedProfile) {
      company = await companyInfo().catchError((_) => <String, dynamic>{});
    } else {
      final results = await Future.wait<dynamic>([
        companyInfo().catchError((_) => <String, dynamic>{}),
        employee(employeeId).catchError((_) => <String, dynamic>{}),
      ]);
      company = results[0] as Map<String, dynamic>;
      empDetail = results[1] as Map<String, dynamic>;
    }

    final empProfile = empDetail['profile_data'] is Map
        ? Map<String, dynamic>.from(empDetail['profile_data'] as Map)
        : const <String, dynamic>{};
    final empBankRaw = empProfile['bankDetails'] ?? empProfile['bank_details'];
    final empBank = empBankRaw is Map
        ? Map<String, dynamic>.from(empBankRaw)
        : const <String, dynamic>{};
    final empSalaryRaw =
        empProfile['salaryDetails'] ?? empProfile['salary_details'];
    final empSalary = empSalaryRaw is Map
        ? Map<String, dynamic>.from(empSalaryRaw)
        : const <String, dynamic>{};

    String pickEmp(List<String> keys, [String fallback = '']) {
      for (final src in [record, empDetail, empBank, empSalary, empProfile]) {
        for (final k in keys) {
          final v = src[k];
          if (v != null && v is! Map && v.toString().trim().isNotEmpty) {
            return v.toString().trim();
          }
        }
      }
      return fallback;
    }

    final safeMonth = month.clamp(1, 12);
    final calDays = num.tryParse(
          '${record['calendarDays'] ?? record['calendarDaysInMonth'] ?? ''}',
        ) ??
        DateTime(year, safeMonth + 1, 0).day;
    final paidDays = num.tryParse(
          '${record['totalPaidDays'] ?? record['paidDays'] ?? record['presentDays'] ?? 0}',
        ) ??
        0;
    final monthlyCtc = num.tryParse(
          '${record['monthlyCtc'] ?? record['monthlySalary'] ?? record['ctc'] ?? empSalary['monthlyCtc'] ?? empProfile['monthlyCtc'] ?? record['grossSalary'] ?? 0}',
        ) ??
        0;

    String pickComp(List<String> keys, [String fallback = '']) {
      for (final k in keys) {
        final v = (company[k] ?? '').toString().trim();
        if (v.isNotEmpty) return v;
      }
      return fallback;
    }

    final resolvedCompanyName =
        pickComp(['companyName'], 'VRM STRUCTURES INDIA PRIVATE LIMITED');
    final resolvedLegalName = pickComp(
      ['legalCompanyName', 'legalEntity', 'companyName'],
      resolvedCompanyName,
    );
    final resolvedOwnerName = pickComp(['ownerName']);
    final resolvedSignatoryName = pickComp(
      ['authorizedSignatoryName', 'ownerName'],
      'Authorized Signatory',
    );
    final resolvedSignatoryDesig = pickComp(
      ['authorizedSignatoryDesignation'],
      'Authorized Signatory',
    );

    return {
      'company': {
        'companyName': resolvedCompanyName,
        'legalName': resolvedLegalName,
        'logoUrl': pickComp(['logoUrl']),
        'address': pickComp(['registeredAddress', 'address']),
        'registeredAddress': pickComp(['registeredAddress', 'address']),
        'branchAddress': pickComp(['branchAddress']),
        'phone': pickComp(['officialPhone', 'contactPhone']),
        'email': pickComp(['officialEmail', 'contactEmail']),
        'website': pickComp(['website']),
        'gst': pickComp(['gstNumber', 'taxIdGst']),
        'cin': pickComp(['cinNumber']),
        'pan': pickComp(['panNumber']),
        'registrationNumber': pickComp(['registrationNumber', 'cinNumber']),
        'ownerName': resolvedOwnerName,
        'authorizedSignatoryName': resolvedSignatoryName,
        'authorizedSignatoryDesignation': resolvedSignatoryDesig,
        'signatureImageUrl': pickComp(['signatureImageUrl']),
        'stampImageUrl': pickComp(['stampImageUrl']),
      },
      'employee': {
        'employeeId': pickEmp(['employeeId', 'employee_id'], employeeId),
        'firstName':
            pickEmp(['firstName', 'first_name', 'employeeName'], employeeId),
        'lastName': pickEmp(['lastName', 'last_name']),
        'fullName': pickEmp(['employeeName', 'name']),
        'designation': pickEmp(['designation']),
        'department': pickEmp(['department', 'departmentName']),
        'joiningDate':
            pickEmp(['joiningDate', 'joining_date', 'dateOfJoining']),
        'monthlyCtc': monthlyCtc,
        'bankName': pickEmp(['bankName', 'bank_name']),
        'accountNumber': pickEmp(['accountNumber', 'account_number']),
        'ifscCode': pickEmp(['ifscCode', 'ifsc_code']),
        'panNumber': pickEmp(['panNumber', 'pan_number']),
        'uanNumber': pickEmp(['uanNumber', 'uan_number']),
        if (record['withPf'] is bool) 'withPf': record['withPf'],
      },
      'payroll': {
        'month': safeMonth,
        'year': year,
        'monthName': _monthNames[safeMonth - 1],
        'calendarDays': calDays,
        'workingDays': record['workingDays'] ?? record['working_days'] ?? 0,
        'presentDays': record['presentDays'] ?? record['present_days'] ?? 0,
        'paidWeekOffDays': record['paidWeekOffDays'] ?? 0,
        'paidHolidayDays': record['paidHolidayDays'] ?? 0,
        'paidLeaveDays': record['paidLeaveDays'] ??
            record['paidLeaves'] ??
            record['paid_leaves'] ??
            0,
        'lopDays': record['lopDays'] ??
            record['unpaidLeaves'] ??
            record['unpaid_leaves'] ??
            0,
        'totalPaidDays': paidDays,
        'overtimeHours': record['overtimeHours'] ??
            record['overtime_hours'] ??
            record['attendanceOtHours'] ??
            0,
        if (record['withPf'] is bool) 'withPf': record['withPf'],
        'status': record['status'] ?? 'Processed',
      },
      'earnings': {
        'basicSalary': record['basicSalary'] ?? record['basic_salary'] ?? 0,
        'hra': record['hra'] ?? record['allowances'] ?? 0,
        'da': record['da'] ?? 0,
        'conveyance': record['conveyance'] ?? 0,
        'attendanceBonus': record['attendanceBonus'] ?? 0,
        'rewardEarnings': record['rewardEarnings'] ?? 0,
        'bonus': record['bonus'] ?? 0,
        'overtimeAmount':
            record['overtimeAmount'] ?? record['ot_variable_amount'] ?? 0,
        'incentive': record['incentive'] ?? 0,
        'otherEarnings': record['otherEarnings'] ?? 0,
        'grossSalary': record['grossSalary'] ?? 0,
      },
      'deductions': {
        'pf': record['pfAmount'] ?? record['epfDeduction'] ?? 0,
        'esic': record['esicAmount'] ?? record['esiDeduction'] ?? 0,
        // Never fall back to `tax_deduction` (combined EPF+ESIC+PT in SQL)
        'professionalTax': record['professionalTax'] ?? 0,
        'lopAmount': record['lopAmount'] ?? record['leave_deduction'] ?? 0,
        'lateAttendanceDeduction': record['lateAttendanceDeduction'] ?? 0,
        'advanceRecovery':
            record['advanceRecovery'] ?? record['advanceDeduction'] ?? 0,
        'loanRecovery': record['loanRecovery'] ?? 0,
        'otherDeductions': record['otherDeductions'] ?? 0,
        'totalDeductions': record['totalDeductions'] ?? 0,
      },
      'earningsBreakdown': record['earningsBreakdown'] is List
          ? record['earningsBreakdown']
          : const [],
      'deductionsBreakdown': record['deductionsBreakdown'] is List
          ? record['deductionsBreakdown']
          : const [],
      'overtimeHours': record['overtimeHours'] ??
          record['overtime_hours'] ??
          record['attendanceOtHours'] ??
          0,
      'netSalary': record['netSalary'] ?? record['net_salary'] ?? 0,
    };
  }

  Future<List<Map<String, dynamic>>> payrollRuns() =>
      _list('/payroll/runs').catchError((_) => <Map<String, dynamic>>[]);

  /// Fetches live daily OT data + Web OT policies (`overtime_policy_data`,
  /// `department_ot_policies_data`, `employee_ot_policies_data`, `payroll_settings_config`)
  /// using photo-free attendance queries and cached company settings.
  Future<
      ({
        List<Map<String, dynamic>> employees,
        List<Map<String, dynamic>> attendanceRecords,
        List<Map<String, dynamic>> overtimeRecords,
        List<Map<String, dynamic>> departmentOtPolicies,
        List<Map<String, dynamic>> employeeOtPolicies,
        Map<String, dynamic>? overtimePolicy,
        Map<String, dynamic>? payrollConfig,
      })> overtimeBundle({
    required int month,
    required int year,
    String? employeeId,
  }) async {
    final safeMonth = month.clamp(1, 12);
    final calDays = DateTime(year, safeMonth + 1, 0).day;
    final monthPad = safeMonth.toString().padLeft(2, '0');
    final monthStart = '$year-$monthPad-01';
    final monthEnd = '$year-$monthPad-${calDays.toString().padLeft(2, '0')}';

    final results = await Future.wait<dynamic>([
      _companySettingsBundle().catchError((_) => <String, dynamic>{}),
      _payrollEmployees().catchError((_) => <Map<String, dynamic>>[]),
      fetchAttendanceRange(
        fromIso: monthStart,
        toIso: monthEnd,
        descending: true,
        limit: 4000,
      ).catchError((_) => <Map<String, dynamic>>[]),
      overtimeRecords().catchError((_) => <Map<String, dynamic>>[]),
      if (employeeId != null && employeeId.trim().isNotEmpty)
        attendance(employeeId: employeeId)
            .catchError((_) => <Map<String, dynamic>>[])
      else
        Future.value(<Map<String, dynamic>>[]),
    ]);

    final settingsBundle = results[0] as Map<String, dynamic>;
    final profilesOverlay = settingsBundle['employee_profiles_data'] is Map
        ? Map<String, dynamic>.from(
            settingsBundle['employee_profiles_data'] as Map)
        : null;
    final allEmployees = profilesOverlay != null && profilesOverlay.isNotEmpty
        ? await _payrollEmployees(profilesOverlay: profilesOverlay)
            .catchError((_) => results[1] as List<Map<String, dynamic>>)
        : results[1] as List<Map<String, dynamic>>;
    final gatewayAtt = results[2] as List<Map<String, dynamic>>;
    final apiOt = results[3] as List<Map<String, dynamic>>;
    final fallbackSelfAtt = results[4] as List<Map<String, dynamic>>;

    final settingsOtRequests = _extractSettingsOtRecords(settingsBundle);

    final deptOtPolicies = settingsBundle['department_ot_policies_data'] is List
        ? (settingsBundle['department_ot_policies_data'] as List)
            .whereType<Map>()
            .map((e) => Map<String, dynamic>.from(e))
            .toList(growable: false)
        : const <Map<String, dynamic>>[];

    final empOtPolicies = settingsBundle['employee_ot_policies_data'] is List
        ? (settingsBundle['employee_ot_policies_data'] as List)
            .whereType<Map>()
            .map((e) => Map<String, dynamic>.from(e))
            .toList(growable: false)
        : const <Map<String, dynamic>>[];

    final otPolicy = settingsBundle['overtime_policy_data'] is Map
        ? Map<String, dynamic>.from(
            settingsBundle['overtime_policy_data'] as Map)
        : null;
    final payrollConfig = settingsBundle['payroll_settings_config'] is Map
        ? Map<String, dynamic>.from(
            settingsBundle['payroll_settings_config'] as Map)
        : null;

    return (
      employees: allEmployees,
      attendanceRecords: gatewayAtt.isNotEmpty
          ? <Map<String, dynamic>>[...gatewayAtt, ...fallbackSelfAtt]
          : fallbackSelfAtt,
      overtimeRecords: _dedupeOvertimeRecords(<Map<String, dynamic>>[
        ...apiOt,
        ...settingsOtRequests,
      ]),
      departmentOtPolicies: deptOtPolicies,
      employeeOtPolicies: empOtPolicies,
      overtimePolicy: otPolicy,
      payrollConfig: payrollConfig,
    );
  }

  /// Fetches active employees with phone numbers for WhatsApp CRM campaign
  /// recipient selection (works cleanly across all authorized roles).
  Future<List<Map<String, dynamic>>> campaignEmployees() async {
    final raw =
        await _payrollEmployees().catchError((_) => <Map<String, dynamic>>[]);
    return raw.where((e) => !_isInactiveEmployee(e)).toList(growable: false);
  }

  // ---------------------------------------------------------------------------
  // Finance & Claims (Field Allowance + Expenses + Advance Salary)
  // ---------------------------------------------------------------------------

  Future<List<Map<String, dynamic>>> fieldAllowanceRequests() =>
      _list('/field-allowance/requests');

  Future<List<Map<String, dynamic>>> fieldAllowanceDistributions() =>
      _list('/field-allowance/distributions')
          .catchError((_) => <Map<String, dynamic>>[]);

  Future<Map<String, dynamic>> fieldAllowanceDetail(String id) async {
    final response = await _api.get('/field-allowance/requests/$id');
    final data = response['data'];
    return data is Map ? Map<String, dynamic>.from(data) : response;
  }

  Future<Map<String, dynamic>> createFieldAllowance(
          Map<String, dynamic> payload) =>
      _api.post('/field-allowance/requests', body: payload);

  Future<Map<String, dynamic>> decideFieldAllowance(
          String id, Map<String, dynamic> payload) =>
      _api.post('/field-allowance/requests/$id/decision', body: payload);

  Future<Map<String, dynamic>> distributeFieldAllowance(
          String id, Map<String, dynamic> payload) =>
      _api.post('/field-allowance/requests/$id/distributions', body: payload);

  Future<Map<String, dynamic>> addFieldAllowanceDailyReport(
          String id, Map<String, dynamic> payload) =>
      _api.post('/field-allowance/requests/$id/daily-reports', body: payload);

  Future<Map<String, dynamic>> completeFieldAllowance(String id) =>
      _api.post('/field-allowance/requests/$id/complete');

  Future<Map<String, dynamic>> submitFieldAllowanceBalance(
          String id, Map<String, dynamic> payload) =>
      _api.post('/field-allowance/requests/$id/submit-balance', body: payload);

  Future<Map<String, dynamic>> confirmFieldAllowanceBalance(
          String id, Map<String, dynamic> payload) =>
      _api.post('/field-allowance/requests/$id/confirm-balance', body: payload);

  Future<List<Map<String, dynamic>>> expenses() async {
    // Web stores live expense claims authoritatively in public.expenses (/api/v1/expenses)
    // and explicitly excludes the legacy company_settings.expenses_data blob so deleted
    // expenses never reappear on mobile.
    return _list('/expenses').catchError((_) => <Map<String, dynamic>>[]);
  }

  Future<Map<String, dynamic>> createExpense(Map<String, dynamic> payload) =>
      _api.post('/expenses', body: payload);

  Future<Map<String, dynamic>> approveExpense(String id) =>
      _api.post('/expenses/$id/approve');

  Future<Map<String, dynamic>> rejectExpense(String id, String reason) =>
      _api.post('/expenses/$id/reject', body: {'rejectionReason': reason});

  Future<Map<String, dynamic>> disburseExpense(
          String id, Map<String, dynamic> payload) =>
      _api.post('/expenses/$id/disburse', body: payload);

  double _asDouble(dynamic value) {
    if (value is num) return value.toDouble();
    return double.tryParse('${value ?? 0}') ?? 0;
  }

  Map<String, dynamic> _normalizeLegacyAdvanceRecord(Map<String, dynamic> raw) {
    final map = Map<String, dynamic>.from(raw);
    final statusRaw = (map['status'] ?? 'Pending').toString().trim();
    final lower = statusRaw.toLowerCase();
    final isDisbursedState =
        lower == 'active' || lower == 'disbursed' || lower == 'closed';
    if (!isDisbursedState) {
      map['disbursedAmount'] = 0;
      map['outstandingBalance'] = 0;
    } else if (lower == 'closed') {
      map['outstandingBalance'] = 0;
    } else {
      final disbursed = _asDouble(map['disbursedAmount'] ??
          map['approvedAmount'] ??
          map['requestedAmount']);
      final outstanding = _asDouble(map['outstandingBalance']);
      map['disbursedAmount'] = disbursed;
      map['outstandingBalance'] =
          outstanding > 0 ? outstanding.clamp(0, disbursed) : 0;
      if (_asDouble(map['outstandingBalance']) <= 0 && disbursed > 0) {
        map['status'] = 'Closed';
      }
    }
    return map;
  }

  Map<String, dynamic> _computeAdvanceSummary(
      List<Map<String, dynamic>> records) {
    var pendingReviewsCount = 0;
    var approvedPendingDisbursementCount = 0;
    var activeLoanAccountsCount = 0;
    var closedCount = 0;
    var rejectedCount = 0;
    var totalOutstandingBalance = 0.0;
    var monthlyPayrollDeductionRun = 0.0;

    for (final rec in records) {
      final st = (rec['status'] ?? '').toString().trim().toLowerCase();
      final outBal = _asDouble(rec['outstandingBalance']);
      final emi = _asDouble(rec['monthlyDeduction']);
      if (st == 'pending' || st == 'under review' || st == 'under_review') {
        pendingReviewsCount++;
      } else if (st == 'approved') {
        approvedPendingDisbursementCount++;
      } else if ((st == 'active' || st == 'disbursed') && outBal > 0) {
        activeLoanAccountsCount++;
        totalOutstandingBalance += outBal;
        monthlyPayrollDeductionRun += emi < outBal ? emi : outBal;
      } else if (st == 'closed') {
        closedCount++;
      } else if (st == 'rejected') {
        rejectedCount++;
      }
    }

    return {
      'totalRecords': records.length,
      'pendingReviewsCount': pendingReviewsCount,
      'approvedPendingDisbursementCount': approvedPendingDisbursementCount,
      'activeLoanAccountsCount': activeLoanAccountsCount,
      'closedCount': closedCount,
      'rejectedCount': rejectedCount,
      'totalOutstandingBalance':
          double.parse(totalOutstandingBalance.toStringAsFixed(2)),
      'monthlyPayrollDeductionRun':
          double.parse(monthlyPayrollDeductionRun.toStringAsFixed(2)),
    };
  }

  Future<List<Map<String, dynamic>>> _loanRecordsLegacyInternal(
      {required bool throwOnError}) async {
    final future = gatewayList(
      'company_settings',
      query: 'select=*&setting_key=eq.loan_records_data&limit=1',
    );
    final rows = throwOnError
        ? await future
        : await future.catchError((_) => <Map<String, dynamic>>[]);
    if (rows.isNotEmpty && rows.first['setting_val'] is List) {
      return (rows.first['setting_val'] as List)
          .whereType<Map>()
          .map((e) =>
              _normalizeLegacyAdvanceRecord(Map<String, dynamic>.from(e)))
          .toList(growable: false);
    }
    return const [];
  }

  /// Fetches authoritative Advance Salary records and KPI summary from
  /// `GET /api/v1/advance-salary`. Falls back to legacy `company_settings`
  /// strictly on HTTP 404; all other API/network errors propagate so the UI
  /// never masks failures as 0 records.
  Future<Map<String, dynamic>> advanceSalaryBundle({
    String? search,
    String? status,
    String? department,
    String? requestType,
  }) async {
    try {
      final res = await _api.get('/advance-salary', query: {
        if (search != null && search.trim().isNotEmpty) 'search': search.trim(),
        if (status != null && status.trim().isNotEmpty && status != 'All')
          'status': status.trim(),
        if (department != null &&
            department.trim().isNotEmpty &&
            department != 'ALL')
          'department': department.trim(),
        if (requestType != null &&
            requestType.trim().isNotEmpty &&
            requestType != 'ALL')
          'requestType': requestType.trim(),
      });
      final data = res['data'] is Map
          ? Map<String, dynamic>.from(res['data'] as Map)
          : res;
      final rawRecords = data['records'] is List
          ? (data['records'] as List)
              .whereType<Map>()
              .map((e) => Map<String, dynamic>.from(e))
              .toList(growable: false)
          : const <Map<String, dynamic>>[];
      final summary = data['summary'] is Map
          ? Map<String, dynamic>.from(data['summary'] as Map)
          : _computeAdvanceSummary(rawRecords);
      return {
        'records': rawRecords,
        'summary': summary,
        if (data['pagination'] is Map) 'pagination': data['pagination'],
        if (data['policy'] is Map) 'policy': data['policy'],
      };
    } on ApiException catch (err) {
      if (err.statusCode != 404) rethrow;
      final fallbackRecords =
          await _loanRecordsLegacyInternal(throwOnError: true);
      return {
        'records': fallbackRecords,
        'summary': _computeAdvanceSummary(fallbackRecords),
      };
    }
  }

  Future<List<Map<String, dynamic>>> loanRecords() async {
    final bundle = await advanceSalaryBundle();
    final records = bundle['records'];
    if (records is List<Map<String, dynamic>>) return records;
    if (records is List) {
      return records
          .whereType<Map>()
          .map((e) => Map<String, dynamic>.from(e))
          .toList(growable: false);
    }
    return const [];
  }

  Future<void> _saveLoanRecordsLegacy(
      List<Map<String, dynamic>> records) async {
    final existing = await gatewayList(
      'company_settings',
      query: 'select=id,setting_key&setting_key=eq.loan_records_data&limit=1',
    );
    if (existing.isNotEmpty) {
      await _gatewayMutation(
        'company_settings?setting_key=eq.loan_records_data',
        'PATCH',
        {'setting_val': records},
      );
    } else {
      await _gatewayMutation('company_settings', 'POST', {
        'setting_key': 'loan_records_data',
        'setting_val': records,
      });
    }
  }

  Future<void> submitLoanRequest(Map<String, dynamic> record) async {
    final payload = Map<String, dynamic>.from(record);
    payload['outstandingBalance'] = 0;
    payload['disbursedAmount'] = 0;
    try {
      await _api.post('/advance-salary', body: {
        ...payload,
        'idempotencyKey':
            payload['id'] ?? 'ADV-MOB-${DateTime.now().millisecondsSinceEpoch}',
      });
      _settingsBundleCache = null;
      _settingsBundleCacheAt = null;
      return;
    } on ApiException catch (err) {
      if (err.statusCode != 404) rethrow;
    }

    final current = List<Map<String, dynamic>>.from(
        await _loanRecordsLegacyInternal(throwOnError: true));
    current.insert(0, payload);
    await _saveLoanRecordsLegacy(current);
    _settingsBundleCache = null;
    _settingsBundleCacheAt = null;
  }

  Future<void> reviewLoanRequest({
    required String id,
    required String status,
    required String reviewedBy,
    num? approvedAmount,
    int? approvedMonths,
    num? monthlyDeduction,
    String? deductionStartMonth,
    String? rejectionReason,
  }) async {
    final action =
        status.trim().toLowerCase() == 'approved' ? 'Approve' : 'Reject';
    try {
      await _api.post('/advance-salary/$id/review', body: {
        'action': action,
        if (action == 'Approve' && approvedAmount != null)
          'approvedAmount': approvedAmount,
        if (action == 'Approve' && approvedMonths != null)
          'approvedMonths': approvedMonths,
        if (action == 'Approve' && monthlyDeduction != null)
          'monthlyDeduction': monthlyDeduction,
        if (action == 'Approve' &&
            deductionStartMonth != null &&
            deductionStartMonth.isNotEmpty)
          'deductionStartMonth': deductionStartMonth,
        if (action == 'Reject' &&
            rejectionReason != null &&
            rejectionReason.isNotEmpty)
          'rejectionReason': rejectionReason,
      });
      _settingsBundleCache = null;
      _settingsBundleCacheAt = null;
      return;
    } on ApiException catch (err) {
      if (err.statusCode != 404) rethrow;
    }

    final current = List<Map<String, dynamic>>.from(
        await _loanRecordsLegacyInternal(throwOnError: true));
    final now = DateTime.now().toUtc().toIso8601String();
    var matched = false;
    for (final item in current) {
      if (item['id']?.toString() == id) {
        matched = true;
        final prevStatus = (item['status'] ?? 'Pending').toString();
        item['status'] = status;
        if (approvedAmount != null && action == 'Approve') {
          item['approvedAmount'] = approvedAmount;
        }
        // Approved but undisbursed advances strictly have 0 outstanding balance
        item['disbursedAmount'] = 0;
        item['outstandingBalance'] = 0;
        item['ceoApproval'] = {
          'approvedBy': reviewedBy,
          'approvedAt': now,
          'status': status,
          'decision': status,
          if (rejectionReason != null && rejectionReason.isNotEmpty)
            'remarks': rejectionReason,
        };
        if (rejectionReason != null && rejectionReason.isNotEmpty) {
          item['rejectionReason'] = rejectionReason;
        }
        final logs = item['auditLogs'] is List
            ? List<dynamic>.from(item['auditLogs'] as List)
            : <dynamic>[];
        logs.add({
          'id': 'LOG-${DateTime.now().millisecondsSinceEpoch}',
          'loanId': id,
          'action': 'Request $status',
          'performedBy': reviewedBy,
          'performedByRole': 'Approver',
          'timestamp': now,
          'previousValue': 'Status: $prevStatus',
          'newValue': 'Status: $status',
        });
        item['auditLogs'] = logs;
        break;
      }
    }
    if (!matched) {
      throw const ApiException('Advance salary request could not be found.');
    }
    await _saveLoanRecordsLegacy(current);
    _settingsBundleCache = null;
    _settingsBundleCacheAt = null;
  }

  Future<void> disburseLoanRequest({
    required String id,
    required num amount,
    required String paymentMode,
    required String transactionRef,
    required String disbursedBy,
    String? disbursedDate,
    String? notes,
    String? paymentProofUrl,
  }) async {
    final effectiveDate = (disbursedDate != null && disbursedDate.isNotEmpty)
        ? disbursedDate
        : DateTime.now().toIso8601String().substring(0, 10);
    try {
      await _api.post('/advance-salary/$id/disburse', body: {
        'disbursedDate': effectiveDate,
        'disbursedAmount': amount,
        'paymentMode': paymentMode,
        'transactionRef': transactionRef,
        'idempotencyKey':
            transactionRef.isNotEmpty ? transactionRef : 'DISB-$id',
        if (notes != null && notes.isNotEmpty) 'notes': notes,
        if (paymentProofUrl != null && paymentProofUrl.isNotEmpty)
          'paymentProofUrl': paymentProofUrl,
      });
      _settingsBundleCache = null;
      _settingsBundleCacheAt = null;
      return;
    } on ApiException catch (err) {
      if (err.statusCode != 404) rethrow;
    }

    final current = List<Map<String, dynamic>>.from(
        await _loanRecordsLegacyInternal(throwOnError: true));
    var matched = false;
    for (final item in current) {
      if (item['id']?.toString() == id) {
        matched = true;
        item['status'] = 'Active';
        item['disbursedAmount'] = amount;
        item['outstandingBalance'] = amount;
        item['disbursementDetails'] = {
          'disbursedAt': effectiveDate,
          'paymentMode': paymentMode,
          'transactionRef': transactionRef,
          'disbursedBy': disbursedBy,
          if (notes != null && notes.isNotEmpty) 'notes': notes,
          if (paymentProofUrl != null && paymentProofUrl.isNotEmpty)
            'paymentProofUrl': paymentProofUrl,
        };
        break;
      }
    }
    if (!matched) {
      throw const ApiException('Advance salary request could not be found.');
    }
    await _saveLoanRecordsLegacy(current);
    _settingsBundleCache = null;
    _settingsBundleCacheAt = null;
  }

  Future<void> recordLoanRepayment({
    required String id,
    required num amount,
    required String repaymentDate,
    required String paymentMode,
    String? referenceNumber,
    String? notes,
  }) async {
    await _api.post('/advance-salary/$id/repayments', body: {
      'amount': amount,
      'repaymentDate': repaymentDate,
      'paymentMode': paymentMode,
      if (referenceNumber != null && referenceNumber.isNotEmpty)
        'referenceNumber': referenceNumber,
      if (notes != null && notes.isNotEmpty) 'notes': notes,
    });
    _settingsBundleCache = null;
    _settingsBundleCacheAt = null;
  }

  Future<List<Map<String, dynamic>>> payrollAdjustments({
    int? month,
    int? year,
    String? status,
  }) =>
      _list('/payroll/adjustments', query: {
        if (month != null) 'month': month,
        if (year != null) 'year': year,
        if (status != null && status.isNotEmpty) 'status': status,
      });

  Future<Map<String, dynamic>> disbursePayrollAdjustment({
    required String id,
    required String paymentReference,
    required String paymentMode,
  }) =>
      _api.post(
        '/payroll/adjustments/$id/disburse',
        body: {
          'paymentReference': paymentReference,
          'paymentMode': paymentMode,
        },
      );

  Future<void> markPayrollRecordPaid({
    required String id,
    required String paymentMode,
    required String transactionRef,
    required String paidBy,
    String? employeeId,
    int? month,
    int? year,
  }) async {
    final todayStr = DateTime.now().toUtc().toIso8601String().split('T').first;
    await _gatewayMutation(
      'payroll_records?id=eq.${Uri.encodeQueryComponent(id)}',
      'PATCH',
      {
        'status': 'Paid',
        'payment_date': todayStr,
        'payment_mode': paymentMode,
        'transaction_ref': transactionRef,
        'paid_by': paidBy,
      },
    ).catchError((_) => <String, dynamic>{});

    // Also synchronize Web company_settings.payroll_records_data
    final rows = await gatewayList(
      'company_settings',
      query:
          'select=id,setting_val&setting_key=eq.payroll_records_data&limit=1',
    ).catchError((_) => <Map<String, dynamic>>[]);
    if (rows.isNotEmpty && rows.first['setting_val'] is List) {
      final list = (rows.first['setting_val'] as List)
          .whereType<Map>()
          .map((e) => Map<String, dynamic>.from(e))
          .toList();
      var changed = false;
      for (final item in list) {
        final period = _parsePayrollPeriod(item);
        final matchesId = id.isNotEmpty && item['id']?.toString() == id;
        final matchesEmpPeriod = employeeId != null &&
            month != null &&
            year != null &&
            (item['employeeId']?.toString().toLowerCase() ==
                employeeId.toLowerCase()) &&
            period.month == month &&
            period.year == year;
        if (matchesId || matchesEmpPeriod) {
          item['status'] = 'Paid';
          item['paymentDate'] = todayStr;
          item['paymentMode'] = paymentMode;
          item['transactionRef'] = transactionRef;
          item['paidBy'] = paidBy;
          changed = true;
        }
      }
      if (changed) {
        await _gatewayMutation(
          'company_settings?setting_key=eq.payroll_records_data',
          'PATCH',
          {'setting_val': list},
        );
      }
    }
    invalidatePayrollCache();
  }

  // ---------------------------------------------------------------------------
  // Petty Cash
  // ---------------------------------------------------------------------------

  Future<List<Map<String, dynamic>>> pettyCashRequests() =>
      _list('/petty-cash/requests');

  Future<Map<String, dynamic>> requestPettyCash(Map<String, dynamic> payload) =>
      _api.post('/petty-cash/requests', body: payload);

  Future<Map<String, dynamic>> decidePettyCash(
          String id, Map<String, dynamic> payload) =>
      _api.post('/petty-cash/requests/$id/approve', body: payload);

  Future<Map<String, dynamic>> disbursePettyCash(
          String id, Map<String, dynamic> payload) =>
      _api.post('/petty-cash/requests/$id/disburse', body: payload);

  Future<List<Map<String, dynamic>>> pettyCashDisbursements() =>
      _list('/petty-cash/disbursements');

  Future<List<Map<String, dynamic>>> pettyCashExpenses() =>
      _list('/petty-cash/expenses');

  Future<List<Map<String, dynamic>>> pettyCashLedger() =>
      _list('/petty-cash/ledger', query: {'limit': 100});

  Future<List<Map<String, dynamic>>> pettyCashCategories() =>
      _list('/petty-cash/categories');

  Future<Map<String, dynamic>> activePettyCashCustodian() async {
    final response = await _api.get('/petty-cash/custodian/active');
    final data = response['data'];
    return data is Map ? Map<String, dynamic>.from(data) : <String, dynamic>{};
  }

  Future<Map<String, dynamic>> assignPettyCashCustodian(
          Map<String, dynamic> payload) =>
      _api.post('/petty-cash/custodian/assign', body: payload);

  Future<Map<String, dynamic>> recordPettyCashExpense(
          Map<String, dynamic> payload) =>
      _api.post('/petty-cash/expenses', body: payload);

  Future<Map<String, dynamic>> confirmPettyCashReceipt(
          Map<String, dynamic> payload) =>
      _api.post('/petty-cash/receipts/confirm', body: payload);

  // ---------------------------------------------------------------------------
  // Field Tracking
  // ---------------------------------------------------------------------------

  Future<List<Map<String, dynamic>>> trackingAssignments() =>
      _list('/tracking/assignments');

  Future<Map<String, dynamic>> createTrackingAssignment(
          Map<String, dynamic> payload) =>
      _api.post('/tracking/assignments', body: payload);

  Future<List<Map<String, dynamic>>> trackingTrips() =>
      _list('/tracking/trips');

  Future<List<Map<String, dynamic>>> trackingTripPoints(String tripId) =>
      _list('/tracking/points/$tripId')
          .catchError((_) => <Map<String, dynamic>>[]);

  Future<String?> reverseGeocodeLocation(double lat, double lng) async {
    try {
      final res = await _api.get(
        '/tracking/reverse-geocode',
        query: {
          'lat': lat.toStringAsFixed(6),
          'lng': lng.toStringAsFixed(6),
        },
      );
      final data = res['data'];
      final raw = data is Map ? data['address'] : res['address'];
      final clean = (raw ?? '').toString().trim();
      return clean.isEmpty ? null : clean;
    } catch (_) {
      return null;
    }
  }

  Future<List<Map<String, dynamic>>> trackingAlerts() =>
      _list('/tracking/alerts').catchError((_) => <Map<String, dynamic>>[]);

  Future<Map<String, dynamic>> resolveTrackingAlert(String id) =>
      _api.put('/tracking/alerts/$id/resolve');

  Future<Map<String, dynamic>> trackingOverview() async {
    final res = await _api
        .get('/tracking/overview')
        .catchError((_) => <String, dynamic>{});
    final data = res['data'];
    return data is Map ? Map<String, dynamic>.from(data) : res;
  }

  Future<Map<String, dynamic>> startTrip(Map<String, dynamic> payload) =>
      _api.post('/tracking/trips/start', body: payload);

  Future<Map<String, dynamic>> sendTrackingPoints(
          List<Map<String, dynamic>> points) =>
      _api.post('/tracking/points', body: points);

  Future<Map<String, dynamic>> endTrip(
          String tripId, Map<String, dynamic> payload) =>
      _api.post('/tracking/trips/$tripId/end', body: payload);

  Future<Map<String, dynamic>> reportTrackingGap(
    String tripId, {
    required String reason,
    String? occurredAt,
    String trackingSource = 'flutter_mobile',
    String? cause,
    String? eventId,
    double? latitude,
    double? longitude,
    double? accuracyMeters,
  }) =>
      _api.post('/tracking/trips/$tripId/gap', body: {
        'reason': reason,
        'occurredAt': occurredAt ?? DateTime.now().toUtc().toIso8601String(),
        'trackingSource': trackingSource,
        if (cause != null && cause.isNotEmpty) 'cause': cause,
        if (eventId != null && eventId.isNotEmpty) 'eventId': eventId,
        if (latitude != null && latitude.isFinite) 'latitude': latitude,
        if (longitude != null && longitude.isFinite) 'longitude': longitude,
        if (accuracyMeters != null && accuracyMeters.isFinite)
          'accuracyMeters': accuracyMeters,
      });

  Future<Map<String, dynamic>> reportTrackingRecovery(
    String tripId, {
    String trackingSource = 'flutter_mobile',
    String? cause,
    String reason = 'Tracker confirmed GPS recovery',
    String? occurredAt,
    double? latitude,
    double? longitude,
    double? accuracyMeters,
  }) =>
      _api.post('/tracking/trips/$tripId/recover', body: {
        'trackingSource': trackingSource,
        if (cause != null && cause.isNotEmpty) 'cause': cause,
        'reason': reason,
        'occurredAt': occurredAt ?? DateTime.now().toUtc().toIso8601String(),
        if (latitude != null && latitude.isFinite) 'latitude': latitude,
        if (longitude != null && longitude.isFinite) 'longitude': longitude,
        if (accuracyMeters != null && accuracyMeters.isFinite)
          'accuracyMeters': accuracyMeters,
      });

  // ---------------------------------------------------------------------------
  // Tasks
  // ---------------------------------------------------------------------------

  Future<List<Map<String, dynamic>>> tasks() async {
    final rows = await gatewayList(
      'enterprise_tasks',
      query: 'select=*&order=created_at.desc&limit=250',
    );
    return rows.map((row) {
      final nested = row['task_data'];
      final task = nested is Map
          ? <String, dynamic>{...Map<String, dynamic>.from(nested), ...row}
          : <String, dynamic>{...row};
      task['id'] = row['id'] ?? task['id'];
      task['taskNumber'] = row['task_number'] ?? task['taskNumber'];
      task['title'] = row['title'] ?? task['title'];
      task['overallStatus'] =
          row['overall_status'] ?? task['overallStatus'] ?? 'OPEN';
      task['overallProgress'] =
          row['overall_progress'] ?? task['overallProgress'] ?? 0;
      task['dueDate'] = row['due_date'] ?? task['dueDate'];
      task['responsiblePersonId'] =
          row['responsible_person_id'] ?? task['responsiblePersonId'];
      return task;
    }).toList(growable: false);
  }

  Future<Map<String, dynamic>> createTask(Map<String, dynamic> payload) =>
      _api.post('/data-gateway/proxy', body: {
        'path': '/enterprise_tasks',
        'method': 'POST',
        'prefer': 'return=representation',
        'body': payload,
      });

  Future<Map<String, dynamic>> updateTask(
    String taskId, {
    required String status,
    required num progress,
    required Map<String, dynamic> taskData,
    Map<String, dynamic>? extraFields,
  }) =>
      _gatewayMutation(
        'enterprise_tasks?id=eq.${Uri.encodeQueryComponent(taskId)}',
        'PATCH',
        {
          if (extraFields != null) ...extraFields,
          'overall_status': status,
          'overall_progress': progress.clamp(0, 100),
          'task_data': taskData,
          'updated_at': DateTime.now().toUtc().toIso8601String(),
        },
      );

  Future<Map<String, dynamic>> deleteTask(String taskId) => _gatewayMutation(
        'enterprise_tasks?id=eq.${Uri.encodeQueryComponent(taskId)}',
        'DELETE',
        null,
      );

  // ---------------------------------------------------------------------------
  // Notifications
  // ---------------------------------------------------------------------------

  Future<Map<String, dynamic>> notificationFeed({
    int limit = 50,
    int offset = 0,
  }) =>
      _api.get('/notifications', query: {'limit': limit, 'offset': offset});

  Future<Map<String, dynamic>> markNotificationRead(String id) =>
      _api.patch('/notifications/$id/read');

  Future<Map<String, dynamic>> markAllNotificationsRead() =>
      _api.patch('/notifications/read-all');

  // ---------------------------------------------------------------------------
  // WhatsApp CRM & Customers / OCR Scanner
  // ---------------------------------------------------------------------------

  Future<CrmConversationsPage> crmConversationsPage({
    String? search,
    String? status,
    int limit = 200,
    int offset = 0,
  }) async {
    final cleanStatus = (status ?? '').trim().toLowerCase();
    final response = await _api.get('/crm/conversations', query: {
      'limit': limit,
      'offset': offset,
      if (cleanStatus.isNotEmpty && cleanStatus != 'all') 'status': cleanStatus,
      if (search != null && search.trim().isNotEmpty) 'search': search.trim(),
    });
    final rawList = response['data'];
    final items = rawList is List
        ? rawList
            .whereType<Map>()
            .map((e) => Map<String, dynamic>.from(e))
            .toList(growable: false)
        : const <Map<String, dynamic>>[];
    final rawTotal = response['total'];
    final total = rawTotal is num
        ? rawTotal.toInt()
        : int.tryParse('${rawTotal ?? ''}') ?? items.length;
    final rawCounts = response['counts'];
    int? readCount(String key) {
      if (rawCounts is! Map) return null;
      final v = rawCounts[key];
      if (v is num) return v.toInt();
      return int.tryParse('${v ?? ''}');
    }

    return CrmConversationsPage(
      items: items,
      total: total < items.length ? items.length : total,
      allCount: readCount('all'),
      unreadCount: readCount('unread'),
      openCount: readCount('open'),
      closedCount: readCount('closed'),
    );
  }

  Future<List<Map<String, dynamic>>> crmConversations({String? search}) =>
      _list('/crm/conversations', query: {
        'limit': 500,
        if (search != null && search.trim().isNotEmpty) 'search': search.trim(),
      });

  Future<List<Map<String, dynamic>>> crmMessagesPage(
    String conversationId, {
    int limit = 100,
    int offset = 0,
  }) =>
      _list('/crm/conversations/$conversationId/messages', query: {
        'limit': limit,
        'offset': offset,
      });

  Future<List<Map<String, dynamic>>> crmMessages(String conversationId) =>
      crmMessagesPage(conversationId, limit: 100, offset: 0);

  Future<Map<String, dynamic>> sendCrmMessage(
          String conversationId, String text) =>
      _api.post('/crm/conversations/$conversationId/messages',
          body: {'text': text});

  Future<Map<String, dynamic>> sendCrmTemplate(Map<String, dynamic> payload) =>
      _api.post('/crm/messages/template', body: payload);

  Future<Map<String, dynamic>> markCrmConversationRead(String id) =>
      _api.post('/crm/conversations/$id/read');

  Future<Map<String, dynamic>> crmConversationDetail(String id) async {
    final response =
        await _api.get('/crm/conversations/${Uri.encodeComponent(id)}');
    final data = response['data'];
    return data is Map ? Map<String, dynamic>.from(data) : response;
  }

  Future<Map<String, dynamic>> updateCrmConversationStatus(
    String id,
    String status,
  ) =>
      _api.patch(
        '/crm/conversations/${Uri.encodeComponent(id)}/status',
        body: {'status': status},
      );

  Future<Map<String, dynamic>> crmContactDetail(String idOrPhone) async {
    final response =
        await _api.get('/crm/contacts/${Uri.encodeComponent(idOrPhone)}');
    final data = response['data'];
    return data is Map ? Map<String, dynamic>.from(data) : response;
  }

  Future<Map<String, dynamic>> upsertCrmContact(
      Map<String, dynamic> payload) async {
    final response = await _api.post('/crm/contacts', body: payload);
    final data = response['data'];
    return data is Map ? Map<String, dynamic>.from(data) : response;
  }

  Future<Map<String, dynamic>> startCrmConversation(String contactId) async {
    final response =
        await _api.post('/crm/conversations', body: {'contactId': contactId});
    final data = response['data'];
    return data is Map ? Map<String, dynamic>.from(data) : response;
  }

  Future<CrmContactsPage> crmContactsPage({
    String? search,
    String? category,
    int limit = 200,
    int offset = 0,
  }) async {
    final response = await _api.get('/crm/contacts', query: {
      'limit': limit,
      'offset': offset,
      if (search != null && search.trim().isNotEmpty) 'search': search.trim(),
      if (category != null && category.trim().isNotEmpty && category != 'ALL')
        'category': category.trim(),
    });
    final rawList = response['data'];
    final items = rawList is List
        ? rawList
            .whereType<Map>()
            .map((e) => Map<String, dynamic>.from(e))
            .toList(growable: false)
        : const <Map<String, dynamic>>[];
    final rawTotal = response['total'];
    final total = rawTotal is num
        ? rawTotal.toInt()
        : int.tryParse('${rawTotal ?? ''}') ?? items.length;
    return CrmContactsPage(
      items: items,
      total: total < items.length ? items.length : total,
    );
  }

  Future<List<Map<String, dynamic>>> crmAllContacts({
    String? search,
    String? category,
    int pageSize = 500,
    int maxPages = 20,
  }) async {
    final merged = <Map<String, dynamic>>[];
    final seenIds = <String>{};
    var offset = 0;
    for (var pageIndex = 0; pageIndex < maxPages; pageIndex++) {
      final page = await crmContactsPage(
        search: search,
        category: category,
        limit: pageSize,
        offset: offset,
      );
      if (page.items.isEmpty) break;
      var added = 0;
      for (final row in page.items) {
        final id = '${row['id'] ?? ''}'.trim();
        if (id.isNotEmpty && !seenIds.add(id)) continue;
        merged.add(row);
        added++;
      }
      offset += page.items.length;
      if (merged.length >= page.total ||
          page.items.length < pageSize ||
          added == 0) {
        break;
      }
    }
    return merged;
  }

  Future<List<Map<String, dynamic>>> crmContacts({
    String? search,
    String? category,
    int limit = 300,
  }) =>
      _list('/crm/contacts', query: {
        'limit': limit,
        if (search != null && search.trim().isNotEmpty) 'search': search.trim(),
        if (category != null && category.trim().isNotEmpty && category != 'ALL')
          'category': category.trim(),
      });

  Future<Map<String, dynamic>> recordCrmConsent(
    String contactId, {
    String consentStatus = 'Opted In',
    String source = 'Mobile CRM Broadcast',
  }) =>
      _api.post(
        '/crm/contacts/${Uri.encodeComponent(contactId)}/consent',
        body: {
          'consentStatus': consentStatus,
          'source': source,
        },
      );

  Future<List<Map<String, dynamic>>> crmTemplates() => _list('/crm/templates');

  Future<Map<String, dynamic>> syncCrmTemplates() =>
      _api.post('/crm/templates/sync');

  Future<Map<String, dynamic>> saveCrmTemplateDraft(
          Map<String, dynamic> payload) =>
      _api.post(
        '/crm/templates/draft',
        body: payload,
        timeout: const Duration(seconds: 90),
      );

  Future<Map<String, dynamic>> submitCrmTemplate(String id) => _api.post(
        '/crm/templates/${Uri.encodeComponent(id)}/submit',
        timeout: const Duration(seconds: 90),
      );

  Future<Map<String, dynamic>> updateCrmTemplateHeaderMedia(
    String id,
    Map<String, dynamic> payload,
  ) =>
      _api.patch(
        '/crm/templates/${Uri.encodeComponent(id)}/header-media',
        body: payload,
        timeout: const Duration(seconds: 90),
      );

  Future<Map<String, dynamic>> duplicateCrmTemplate(String id) => _api.post(
        '/crm/templates/${Uri.encodeComponent(id)}/duplicate',
      );

  Future<Map<String, dynamic>> deleteCrmTemplate(
    String id, {
    bool localOnly = false,
  }) =>
      _api.delete(
        '/crm/templates/${Uri.encodeComponent(id)}',
        query: localOnly ? const {'localOnly': 'true'} : null,
      );

  Future<List<Map<String, dynamic>>> crmBroadcasts() =>
      _list('/crm/broadcasts');

  Future<Map<String, dynamic>> crmBroadcastDetail(String id) =>
      _api.get('/crm/broadcasts/${Uri.encodeComponent(id)}');

  Future<Map<String, dynamic>> createCrmBroadcast(
          Map<String, dynamic> payload) =>
      _api.post('/crm/broadcasts', body: payload);

  Future<Map<String, dynamic>> updateCrmBroadcastStatus(
    String id,
    String status,
  ) =>
      _api.patch('/crm/broadcasts/${Uri.encodeComponent(id)}/status',
          body: {'status': status}).catchError((_) => <String, dynamic>{});

  Future<List<Map<String, dynamic>>> customers({String? search}) async {
    const pageSize = 500;
    final collected = <Map<String, dynamic>>[];
    final seenIds = <String>{};
    var page = 1;

    while (page <= 20) {
      final response = await _api.get('/customers', query: {
        'page': page,
        'pageSize': pageSize,
        if (search != null && search.trim().isNotEmpty) 'search': search.trim(),
      });
      final data = response['data'];
      if (data is! Map || data['customers'] is! List) break;

      final items = (data['customers'] as List)
          .whereType<Map>()
          .map((item) => Map<String, dynamic>.from(item))
          .toList(growable: false);

      for (final item in items) {
        final id = (item['id'] ?? item['customerId'] ?? '').toString();
        if (id.isEmpty || seenIds.add(id)) {
          collected.add(item);
        }
      }

      final total = (data['total'] as num?)?.toInt() ?? collected.length;
      if (items.length < pageSize || collected.length >= total) break;
      page += 1;
    }

    return List<Map<String, dynamic>>.unmodifiable(collected);
  }

  Future<Map<String, dynamic>> scanContactCard(
    String imageBase64,
    String mimeType, {
    String? backImageBase64,
    String? backMimeType,
    String? side,
  }) async {
    final body = <String, dynamic>{};
    if (imageBase64.isNotEmpty) {
      body['imageBase64'] = imageBase64;
      body['mimeType'] = mimeType;
    }
    if (backImageBase64 != null && backImageBase64.isNotEmpty) {
      body['backImageBase64'] = backImageBase64;
      body['backMimeType'] = backMimeType ?? 'image/jpeg';
    }
    if (side != null && side.isNotEmpty) {
      body['side'] = side;
    }
    final response = await _api.post('/customers/ocr-scan', body: body);
    final data = response['data'];
    return data is Map ? Map<String, dynamic>.from(data) : response;
  }

  Future<Map<String, dynamic>> checkCustomerDuplicate(String phone) =>
      _api.get('/customers/check-duplicate', query: {'contactNumber': phone});

  Future<Map<String, dynamic>> saveCustomer(Map<String, dynamic> payload) =>
      _api.post('/customers', body: payload);

  Future<Map<String, dynamic>> deleteCustomer(String id) =>
      _api.delete('/customers/${Uri.encodeComponent(id.trim())}');

  Future<Map<String, dynamic>> bulkDeleteCustomers(List<String> ids) =>
      _api.post('/customers/bulk-delete', body: {'ids': ids});

  // ---------------------------------------------------------------------------
  // Assets (Authenticated Data Gateway — never falls back to unauthenticated PostgREST)
  // ---------------------------------------------------------------------------

  Future<List<Map<String, dynamic>>> assets() async {
    try {
      return await gatewayList(
        'assets',
        query:
            'select=*,assigned_employee:employees!assets_assigned_employee_id_fkey(id,employee_id,first_name,last_name)&order=created_at.desc&limit=500',
      );
    } catch (_) {
      return gatewayList(
        'assets',
        query: 'select=*&order=created_at.desc&limit=500',
      );
    }
  }

  Future<Map<String, dynamic>> createAsset(Map<String, dynamic> payload) async {
    final normalized = _normalizeAssetPayload(payload);
    return _gatewayMutation('assets', 'POST', normalized);
  }

  Future<Map<String, dynamic>> updateAsset(
    String id,
    Map<String, dynamic> updates,
  ) async {
    final normalized = _normalizeAssetPayload(updates, isPatch: true);
    final resource = 'assets?id=eq.${Uri.encodeQueryComponent(id)}';
    return _gatewayMutation(resource, 'PATCH', normalized);
  }

  Future<Map<String, dynamic>> deleteAsset(String id) async {
    final resource = 'assets?id=eq.${Uri.encodeQueryComponent(id)}';
    return _gatewayMutation(resource, 'DELETE', null);
  }

  static Map<String, dynamic> _normalizeAssetPayload(
    Map<String, dynamic> raw, {
    bool isPatch = false,
  }) {
    final out = Map<String, dynamic>.from(raw);
    const nullableCols = [
      'warranty_expiry',
      'purchase_date',
      'assigned_date',
      'assigned_employee_id',
      'serial_number',
      'notes',
    ];
    for (final col in nullableCols) {
      if (out.containsKey(col) &&
          out[col] is String &&
          (out[col] as String).trim().isEmpty) {
        out[col] = null;
      }
    }
    if (out['status'] != null) {
      final s = out['status'].toString().toLowerCase();
      if (s.contains('assign') || s.contains('in use') || s.contains('use')) {
        out['status'] = 'Assigned';
      } else if (s.contains('maint')) {
        out['status'] = 'Under Maintenance';
      } else if (s.contains('retir')) {
        out['status'] = 'Retired';
      } else {
        out['status'] = 'Available';
      }
    }
    if (out['condition'] != null) {
      final c = out['condition'].toString().toLowerCase();
      if (c.contains('new')) {
        out['condition'] = 'New';
      } else if (c.contains('fair')) {
        out['condition'] = 'Fair';
      } else if (c.contains('repair') ||
          c.contains('poor') ||
          c.contains('damag')) {
        out['condition'] = 'Needs Repair';
      } else {
        out['condition'] = 'Good';
      }
    }
    if (isPatch) {
      out['updated_at'] = DateTime.now().toUtc().toIso8601String();
    }
    return out;
  }

  // ---------------------------------------------------------------------------
  // Recruitment & Employee Referral Portal (Web-Synced)
  // ---------------------------------------------------------------------------

  static bool _isLegacyTestCandidate(Map<String, dynamic> c) {
    final email = (c['email'] ?? '').toString().trim().toLowerCase();
    final name = (c['name'] ?? '').toString().trim().toLowerCase();
    return email == 'mdbilaly029@gmail.com' || name.contains('noorisha');
  }

  static String _candidateDedupeKey(Map<String, dynamic> c) => [
        (c['email'] ?? '').toString().trim().toLowerCase(),
        (c['phone'] ?? '').toString().trim().toLowerCase(),
        (c['name'] ?? '').toString().trim().toLowerCase(),
        (c['appliedDate'] ?? c['applied_date'] ?? '')
            .toString()
            .trim()
            .toLowerCase(),
      ].join('|');

  Future<
      ({
        List<Map<String, dynamic>> jobs,
        List<Map<String, dynamic>> candidates,
        List<Map<String, dynamic>> departments,
      })> recruitmentBundle() async {
    final results = await Future.wait<dynamic>([
      gatewayList(
        'job_openings',
        query: 'select=*&order=posted_date.desc,created_at.desc&limit=200',
      ).catchError((_) => <Map<String, dynamic>>[]),
      gatewayList(
        'candidates',
        query: 'select=*&order=applied_date.desc,created_at.desc&limit=500',
      ).catchError((_) => <Map<String, dynamic>>[]),
      gatewayList(
        'company_settings',
        query:
            'select=setting_key,setting_val&setting_key=eq.candidates_data&limit=1',
      ).catchError((_) => <Map<String, dynamic>>[]),
      departments().catchError((_) => <Map<String, dynamic>>[]),
    ]);

    final rawJobs = results[0] as List<Map<String, dynamic>>;
    final rawCandidates = results[1] as List<Map<String, dynamic>>;
    final settingsRows = results[2] as List<Map<String, dynamic>>;
    final deptList = results[3] as List<Map<String, dynamic>>;

    final deptById = <String, String>{};
    for (final d in deptList) {
      final id = (d['id'] ?? '').toString().trim();
      final name = (d['name'] ?? '').toString().trim();
      if (id.isNotEmpty && name.isNotEmpty) deptById[id] = name;
    }

    final jobs = rawJobs.map((j) {
      final deptId = (j['department_id'] ?? j['departmentId'] ?? '').toString();
      final deptName = deptById[deptId] ??
          (j['department'] ?? (deptId.length == 36 ? 'General' : deptId))
              .toString();
      final postedRaw =
          (j['posted_date'] ?? j['postedDate'] ?? j['created_at'] ?? '')
              .toString();
      return <String, dynamic>{
        'id': (j['id'] ?? '').toString(),
        'title': (j['title'] ?? 'Open Role').toString(),
        'departmentId': deptId,
        'department': deptName.isEmpty ? 'General' : deptName,
        'location': (j['location'] ?? 'Chennai, TN').toString(),
        'type': (j['type'] ?? 'Full-Time').toString(),
        'experience': (j['experience'] ?? '1-3 Years').toString(),
        'positions': j['positions'] is num
            ? (j['positions'] as num).toInt()
            : int.tryParse('${j['positions'] ?? 1}') ?? 1,
        'status': (j['status'] ?? 'Active').toString(),
        'postedDate':
            postedRaw.length >= 10 ? postedRaw.substring(0, 10) : postedRaw,
        'salaryRange': (j['salary_range'] ?? j['salaryRange'] ?? '').toString(),
        'description': (j['description'] ?? '').toString(),
        'applicantsCount': 0,
      };
    }).toList();

    final jobTitleById = <String, String>{
      for (final j in jobs) j['id'].toString(): j['title'].toString(),
    };

    final savedCandidates = <Map<String, dynamic>>[];
    if (settingsRows.isNotEmpty && settingsRows.first['setting_val'] is List) {
      for (final entry in settingsRows.first['setting_val'] as List) {
        if (entry is Map) {
          final m = Map<String, dynamic>.from(entry);
          if (!_isLegacyTestCandidate(m)) savedCandidates.add(m);
        }
      }
    }

    final merged = <Map<String, dynamic>>[];
    final seenIds = <String>{};
    final seenKeys = <String>{};

    for (final raw in rawCandidates) {
      if (_isLegacyTestCandidate(raw)) continue;
      final id = (raw['id'] ?? '').toString();
      final jobId = (raw['job_id'] ?? raw['jobId'] ?? '').toString();
      final appliedRaw =
          (raw['applied_date'] ?? raw['appliedDate'] ?? raw['created_at'] ?? '')
              .toString();
      final mapped = <String, dynamic>{
        'id': id,
        'jobId': jobId,
        'jobTitle': jobTitleById[jobId] ??
            (raw['job_title'] ?? raw['jobTitle'] ?? 'Open Role').toString(),
        'name': (raw['name'] ?? '').toString(),
        'email': (raw['email'] ?? '').toString(),
        'phone': (raw['phone'] ?? '').toString(),
        'stage': (raw['stage'] ?? 'Applied').toString(),
        'appliedDate':
            appliedRaw.length >= 10 ? appliedRaw.substring(0, 10) : appliedRaw,
        'referrerName':
            (raw['referrer_name'] ?? raw['referrerName'] ?? '').toString(),
        'referrerEmployeeId':
            (raw['referrer_employee_id'] ?? raw['referrerEmployeeId'] ?? '')
                .toString(),
        'resumeUrl': (raw['resume_url'] ?? raw['resumeUrl'] ?? '').toString(),
        'rating':
            raw['rating'] is num ? (raw['rating'] as num).toDouble() : 4.0,
        'notes': (raw['notes'] ?? '').toString(),
      };

      final key = _candidateDedupeKey(mapped);
      Map<String, dynamic>? savedMatch;
      for (final s in savedCandidates) {
        if (s['id']?.toString() == id || _candidateDedupeKey(s) == key) {
          savedMatch = s;
          break;
        }
      }
      final combined = savedMatch != null
          ? <String, dynamic>{
              ...mapped,
              ...savedMatch,
              'id': id.isNotEmpty ? id : (savedMatch['id'] ?? '').toString(),
              'stage': (mapped['stage'] ?? savedMatch['stage'] ?? 'Applied')
                  .toString(),
              'jobTitle': (savedMatch['jobTitle'] != null &&
                      savedMatch['jobTitle'].toString().trim().isNotEmpty &&
                      savedMatch['jobTitle'].toString() != 'Applicant')
                  ? savedMatch['jobTitle'].toString()
                  : mapped['jobTitle'].toString(),
            }
          : mapped;
      merged.add(combined);
      if (combined['id'].toString().isNotEmpty) {
        seenIds.add(combined['id'].toString());
      }
      seenKeys.add(_candidateDedupeKey(combined));
    }

    for (final s in savedCandidates) {
      final sid = (s['id'] ?? '').toString();
      final skey = _candidateDedupeKey(s);
      if (sid.isNotEmpty &&
          !seenIds.contains(sid) &&
          !seenKeys.contains(skey)) {
        final jid = (s['jobId'] ?? s['job_id'] ?? '').toString();
        final normalized = <String, dynamic>{
          ...s,
          'jobId': jid,
          'jobTitle':
              (s['jobTitle'] ?? jobTitleById[jid] ?? 'Open Role').toString(),
          'stage': (s['stage'] ?? 'Applied').toString(),
        };
        merged.add(normalized);
        seenIds.add(sid);
        seenKeys.add(skey);
      }
    }

    // Recompute live applicant counts per job opening
    for (final job in jobs) {
      final jid = job['id'].toString();
      final jTitle = job['title'].toString().trim().toLowerCase();
      job['applicantsCount'] = merged.where((c) {
        final cid = (c['jobId'] ?? '').toString();
        final ct = (c['jobTitle'] ?? '').toString().trim().toLowerCase();
        return (jid.isNotEmpty && cid == jid) ||
            (jTitle.isNotEmpty && ct == jTitle);
      }).length;
    }

    return (jobs: jobs, candidates: merged, departments: deptList);
  }

  Future<void> _saveCandidatesSetting(
      List<Map<String, dynamic>> candidates) async {
    final existing = await gatewayList(
      'company_settings',
      query: 'select=id,setting_key&setting_key=eq.candidates_data&limit=1',
    ).catchError((_) => <Map<String, dynamic>>[]);
    if (existing.isNotEmpty) {
      await _gatewayMutation(
        'company_settings?setting_key=eq.candidates_data',
        'PATCH',
        {
          'setting_val': candidates,
          'updated_at': DateTime.now().toUtc().toIso8601String(),
        },
      );
    } else {
      await _gatewayMutation('company_settings', 'POST', {
        'setting_key': 'candidates_data',
        'setting_val': candidates,
        'updated_at': DateTime.now().toUtc().toIso8601String(),
      });
    }
  }

  Future<Map<String, dynamic>> createJobOpening({
    required String title,
    String? departmentId,
    String? departmentName,
    String location = 'Chennai, TN',
    String type = 'Full-Time',
    int positions = 1,
    String salaryRange = '',
    String description = '',
    String status = 'Active',
  }) async {
    var resolvedDeptId = (departmentId ?? '').trim();
    if (resolvedDeptId.length != 36) {
      final depts = await departments();
      if (departmentName != null && departmentName.trim().isNotEmpty) {
        final target = departmentName.trim().toLowerCase();
        for (final d in depts) {
          if ((d['name'] ?? '').toString().trim().toLowerCase() == target) {
            resolvedDeptId = (d['id'] ?? '').toString();
            break;
          }
        }
      }
      if (resolvedDeptId.length != 36 && depts.isNotEmpty) {
        resolvedDeptId = (depts.first['id'] ?? '').toString();
      }
    }
    final today = DateTime.now().toIso8601String().substring(0, 10);
    return _gatewayMutation('job_openings', 'POST', {
      'title': title.trim(),
      if (resolvedDeptId.length == 36) 'department_id': resolvedDeptId,
      'location': location.trim().isEmpty ? 'Headquarters' : location.trim(),
      'type': type.trim().isEmpty ? 'Full-Time' : type.trim(),
      'positions': positions < 1 ? 1 : positions,
      'status': status,
      'posted_date': today,
      'salary_range': salaryRange.trim().isEmpty ? null : salaryRange.trim(),
      'description': description.trim(),
    });
  }

  Future<void> updateJobOpeningStatus(String id, String status) async {
    await _gatewayMutation(
      'job_openings?id=eq.${Uri.encodeComponent(id)}',
      'PATCH',
      {
        'status': status,
        'updated_at': DateTime.now().toUtc().toIso8601String(),
      },
    );
  }

  Future<void> deleteJobOpening(String id) async {
    await _gatewayMutation(
      'job_openings?id=eq.${Uri.encodeComponent(id)}',
      'DELETE',
      null,
    );
  }

  Future<Map<String, dynamic>> referCandidate({
    required String name,
    required String email,
    required String phone,
    required String jobId,
    required String jobTitle,
    required String referrerEmployeeId,
    required String referrerName,
    String notes = '',
  }) async {
    final today = DateTime.now().toIso8601String().substring(0, 10);
    final tempId = 'CND-${DateTime.now().millisecondsSinceEpoch}';
    var persistedId = tempId;

    // Resolve valid 36-char job_id for relational candidates insert
    var sqlJobId = jobId.trim();
    if (sqlJobId.length != 36) {
      final jobs = await gatewayList(
        'job_openings',
        query: 'select=id&limit=1',
      ).catchError((_) => <Map<String, dynamic>>[]);
      if (jobs.isNotEmpty) {
        sqlJobId = (jobs.first['id'] ?? '').toString();
      }
    }

    if (sqlJobId.length == 36) {
      try {
        final inserted = await _gatewayMutation('candidates', 'POST', {
          'job_id': sqlJobId,
          'name': name.trim(),
          'email': email.trim(),
          'phone': phone.trim().isEmpty ? null : phone.trim(),
          'stage': 'Applied',
          'applied_date': today,
          'referrer_name': referrerName.trim(),
          'rating': 5.0,
          'notes': notes.trim().isEmpty ? null : notes.trim(),
        });
        final rows = _extractList(inserted);
        if (rows.isNotEmpty && (rows.first['id'] ?? '').toString().isNotEmpty) {
          persistedId = rows.first['id'].toString();
        } else if (inserted['data'] is Map &&
            (inserted['data']['id'] ?? '').toString().isNotEmpty) {
          persistedId = inserted['data']['id'].toString();
        }
      } catch (_) {
        // Still persist in candidates_data so referral is never lost if no job row exists yet
      }
    }

    final newCandidate = <String, dynamic>{
      'id': persistedId,
      'jobId': sqlJobId.isNotEmpty ? sqlJobId : jobId,
      'jobTitle': jobTitle.trim().isEmpty ? 'Open Role' : jobTitle.trim(),
      'name': name.trim(),
      'email': email.trim(),
      'phone': phone.trim(),
      'stage': 'Applied',
      'appliedDate': today,
      'referrerEmployeeId': referrerEmployeeId.trim(),
      'referrerName': referrerName.trim(),
      'referralStatus': 'Pending',
      'rating': 5,
      'notes': notes.trim(),
    };

    final bundle = await recruitmentBundle();
    final updatedList = <Map<String, dynamic>>[
      newCandidate,
      ...bundle.candidates.where((c) => c['id'].toString() != persistedId),
    ];
    await _saveCandidatesSetting(updatedList);
    return newCandidate;
  }

  Future<void> updateCandidateStage(String candidateId, String newStage) async {
    if (candidateId.length == 36) {
      await _gatewayMutation(
        'candidates?id=eq.${Uri.encodeComponent(candidateId)}',
        'PATCH',
        {
          'stage': newStage,
          'updated_at': DateTime.now().toUtc().toIso8601String(),
        },
      ).catchError((_) => <String, dynamic>{});
    }
    final bundle = await recruitmentBundle();
    final updatedList = bundle.candidates.map((c) {
      if (c['id'].toString() == candidateId) {
        return <String, dynamic>{...c, 'stage': newStage};
      }
      return c;
    }).toList();
    await _saveCandidatesSetting(updatedList);
  }

  Future<void> reviewReferral({
    required String candidateId,
    required String status, // 'Accepted' or 'Rejected'
    required String reviewerName,
    String notes = '',
    String? newStage,
  }) async {
    final finalStage =
        newStage ?? (status == 'Accepted' ? 'Interview' : 'Rejected');
    final today = DateTime.now().toIso8601String().substring(0, 10);

    if (candidateId.length == 36) {
      await _gatewayMutation(
        'candidates?id=eq.${Uri.encodeComponent(candidateId)}',
        'PATCH',
        {
          'stage': finalStage,
          'updated_at': DateTime.now().toUtc().toIso8601String(),
        },
      ).catchError((_) => <String, dynamic>{});
    }

    final bundle = await recruitmentBundle();
    final updatedList = bundle.candidates.map((c) {
      if (c['id'].toString() == candidateId) {
        return <String, dynamic>{
          ...c,
          'referralStatus': status,
          'referralReviewedBy': reviewerName,
          'referralReviewedDate': today,
          'referralReviewNotes':
              notes.trim().isNotEmpty ? notes.trim() : c['referralReviewNotes'],
          'stage': finalStage,
        };
      }
      return c;
    }).toList();
    await _saveCandidatesSetting(updatedList);
  }

  Future<bool> hireCandidateAsEmployee({
    required Map<String, dynamic> candidate,
    required String reviewerName,
    String notes = '',
  }) async {
    await reviewReferral(
      candidateId: (candidate['id'] ?? '').toString(),
      status: 'Accepted',
      reviewerName: reviewerName,
      notes: notes.trim().isEmpty
          ? 'Referral accepted and approved for immediate onboarding.'
          : notes.trim(),
      newStage: 'Hired',
    );

    // Attempt direct onboarding via Employee API (non-blocking if HR prefers completing profile details later)
    try {
      final fullName = (candidate['name'] ?? 'New Hire').toString().trim();
      final parts = fullName.split(RegExp(r'\s+'));
      final firstName = parts.first;
      final lastName = parts.length > 1 ? parts.sublist(1).join(' ') : 'Staff';
      final today = DateTime.now().toIso8601String().substring(0, 10);
      final depts = await departments();
      final deptName = depts.isNotEmpty
          ? (depts.first['name'] ?? 'Operations').toString()
          : 'Operations';
      await _api.post('/employees', body: {
        'firstName': firstName,
        'lastName': lastName,
        'email': (candidate['email'] ?? '').toString().trim(),
        'phone': (candidate['phone'] ?? '').toString().trim(),
        'department': deptName,
        'designation': (candidate['jobTitle'] ?? 'Associate').toString(),
        'joiningDate': today,
        'employmentType': 'Full-Time',
        'status': 'Active',
        'basicSalary': 12000,
        'attendanceMethod': 'Face Attendance',
      });
      invalidateCache();
      return true;
    } catch (_) {
      return false;
    }
  }

  // ---------------------------------------------------------------------------
  // Compatibility Data Gateway & Helpers
  // ---------------------------------------------------------------------------

  // ---------------------------------------------------------------------------
  // AI Chat Bot (BUSINZ Chat Bot — CEO Executive Assistant)
  // ---------------------------------------------------------------------------

  Future<Map<String, dynamic>> aiStatus() => _api.get('/ai/status');

  Future<Map<String, dynamic>> aiQuery({
    required String intent,
    Map<String, dynamic> entities = const {},
    String? search,
    int page = 1,
    int pageSize = 25,
  }) =>
      _api.post(
        '/ai/query',
        body: {
          'intent': intent,
          'entities': entities,
          if (search != null && search.trim().isNotEmpty)
            'search': search.trim(),
          'page': page,
          'pageSize': pageSize,
        },
        timeout: const Duration(seconds: 20),
      );

  Future<Map<String, dynamic>> aiGenerate({
    required String prompt,
    String? verifiedFacts,
    String? language,
    List<Map<String, String>> history = const [],
  }) =>
      _api.post(
        '/ai/generate',
        body: {
          'prompt': prompt,
          if (verifiedFacts != null && verifiedFacts.trim().isNotEmpty)
            'verifiedFacts': verifiedFacts,
          if (language != null && language.trim().isNotEmpty)
            'language': language,
          if (history.isNotEmpty) 'history': history.take(4).toList(),
        },
        timeout: const Duration(seconds: 20),
      );

  // ---------------------------------------------------------------------------
  // CEO Settings, Policies & Integrations (100% Two-Way Web <-> Mobile Sync)
  // ---------------------------------------------------------------------------

  Future<dynamic> getCompanySetting(String key) async {
    final rows = await gatewayList(
      'company_settings',
      query:
          'select=setting_key,setting_val,updated_at&setting_key=eq.${Uri.encodeComponent(key)}&limit=1',
    );
    if (rows.isEmpty) return null;
    return rows.first['setting_val'];
  }

  Future<Map<String, dynamic>> getCompanySettings(List<String> keys) async {
    if (keys.isEmpty) return const <String, dynamic>{};
    final joined = keys.map(Uri.encodeComponent).join(',');
    final rows = await gatewayList(
      'company_settings',
      query:
          'select=setting_key,setting_val,updated_at&setting_key=in.($joined)&limit=${keys.length + 5}',
    ).catchError((_) => <Map<String, dynamic>>[]);
    final result = <String, dynamic>{};
    for (final row in rows) {
      final k = (row['setting_key'] ?? '').toString().trim();
      if (k.isNotEmpty && row.containsKey('setting_val')) {
        result[k] = row['setting_val'];
      }
    }
    return result;
  }

  Future<void> upsertCompanySetting(String key, dynamic value) async {
    await _api.post('/data-gateway/proxy', body: {
      'path': '/company_settings?on_conflict=setting_key',
      'method': 'POST',
      'prefer': 'resolution=merge-duplicates,return=representation',
      'body': {
        'setting_key': key,
        'setting_val': value,
        'updated_at': DateTime.now().toUtc().toIso8601String(),
      },
    });
    invalidatePayrollCache();
    if (key == 'holiday_policies_data' || key == 'weekly_schedules_data') {
      _holidaysCache = null;
      _holidaysCacheAt = null;
      _weeklySchedulesCache = null;
      _weeklySchedulesCacheAt = null;
    }
  }

  // --- OT Management ---

  Future<Map<String, dynamic>> createOvertimeRecord(
    Map<String, dynamic> payload,
  ) async {
    final res = await _api.post('/overtime', body: payload);
    invalidatePayrollCache();
    return res;
  }

  Future<Map<String, dynamic>> approveOvertimeRecord(String id) async {
    final res = await _api.put('/overtime/${Uri.encodeComponent(id)}/approve');
    invalidatePayrollCache();
    return res;
  }

  Future<void> saveOvertimePolicies({
    required Map<String, dynamic> policy,
    required List<Map<String, dynamic>> departmentPolicies,
    required List<Map<String, dynamic>> employeePolicies,
  }) async {
    await Future.wait<void>([
      upsertCompanySetting('overtime_policy_data', policy),
      upsertCompanySetting('department_ot_policies_data', departmentPolicies),
      upsertCompanySetting('employee_ot_policies_data', employeePolicies),
    ]);

    // Mirror Web side-effect sync into payroll_settings_config
    try {
      final existing = await getCompanySetting('payroll_settings_config');
      final cfg = existing is Map
          ? Map<String, dynamic>.from(existing)
          : <String, dynamic>{};
      final divisorMode = (policy['divisorMode'] ?? 'CALENDAR_DAYS').toString();
      if (divisorMode == 'FIXED_26') {
        cfg['salaryDivisorMode'] = 'FIXED_DAYS';
        cfg['standardWorkingDaysPerMonth'] = 26;
      } else if (divisorMode == 'FIXED_30') {
        cfg['salaryDivisorMode'] = 'FIXED_DAYS';
        cfg['standardWorkingDaysPerMonth'] = 30;
      } else if (divisorMode == 'WORKING_DAYS') {
        cfg['salaryDivisorMode'] = 'WORKING_DAYS';
      } else {
        cfg['salaryDivisorMode'] = 'CALENDAR_DAYS';
      }
      if (policy['payslipVisibility'] is Map) {
        cfg['payslipOvertimeVisibility'] =
            Map<String, dynamic>.from(policy['payslipVisibility'] as Map);
      }
      cfg['updatedAt'] = DateTime.now().toUtc().toIso8601String();
      await upsertCompanySetting('payroll_settings_config', cfg);
    } catch (_) {
      // Non-fatal if payroll_settings_config isn't initialized yet
    }
  }

  // --- Payroll Settings ---

  Future<List<Map<String, dynamic>>> payrollComponents() async {
    try {
      final res = await _api.get('/payroll/components');
      final list = _extractList(res);
      if (list.isNotEmpty) return list;
    } catch (_) {
      // Fallback to company_settings
    }
    final cfg = await getCompanySetting('payroll_settings_config');
    if (cfg is Map && cfg['components'] is List) {
      return (cfg['components'] as List)
          .whereType<Map>()
          .map((e) => Map<String, dynamic>.from(e))
          .toList(growable: false);
    }
    return const <Map<String, dynamic>>[];
  }

  Future<List<Map<String, dynamic>>> savePayrollComponents(
    List<Map<String, dynamic>> components,
  ) async {
    final res = await _api.put(
      '/payroll/components',
      body: {'components': components},
    );
    invalidatePayrollCache();
    final saved = _extractList(res);
    return saved.isNotEmpty ? saved : components;
  }

  Future<Map<String, dynamic>> previewPayrollFormula({
    required String formula,
    required Map<String, num> context,
    Map<String, dynamic>? component,
  }) =>
      _api.post('/payroll/preview-formula', body: {
        'formula': formula,
        'context': context,
        if (component != null) 'component': component,
      });

  Future<Map<String, dynamic>> payrollStatutorySettings() async {
    final res = await _api.get('/payroll/settings');
    final data = res['data'];
    return data is Map ? Map<String, dynamic>.from(data) : res;
  }

  Future<Map<String, dynamic>> savePayrollStatutorySettings(
    Map<String, dynamic> payload,
  ) async {
    final res = await _api.put('/payroll/settings', body: payload);
    invalidatePayrollCache();
    final data = res['data'];
    return data is Map ? Map<String, dynamic>.from(data) : res;
  }

  // --- Attendance, Geofence & Shifts ---

  Future<Map<String, dynamic>> attendanceSettings() async {
    final res = await _api.get('/settings/attendance');
    final data = res['data'];
    return data is Map ? Map<String, dynamic>.from(data) : res;
  }

  Future<Map<String, dynamic>> saveAttendanceSettings(
    Map<String, dynamic> payload,
  ) async {
    final res = await _api.put('/settings/attendance', body: payload);
    invalidatePayrollCache();
    final data = res['data'];
    return data is Map ? Map<String, dynamic>.from(data) : res;
  }

  Future<Map<String, dynamic>> geofenceSettings() async {
    final res = await _api.get('/settings/geofence');
    final data = res['data'];
    return data is Map ? Map<String, dynamic>.from(data) : res;
  }

  Future<Map<String, dynamic>> saveGeofenceSettings(
    Map<String, dynamic> payload,
  ) async {
    final res = await _api.put('/settings/geofence', body: payload);
    invalidatePayrollCache();
    final data = res['data'];
    return data is Map ? Map<String, dynamic>.from(data) : res;
  }

  Future<Map<String, dynamic>> resolveMapLink(String url) =>
      _api.post('/settings/resolve-map-link', body: {'url': url});

  Future<Map<String, dynamic>> updateShift(
    String shiftId,
    Map<String, dynamic> payload,
  ) async {
    final res = await _gatewayMutation(
      'shifts?id=eq.${Uri.encodeComponent(shiftId)}',
      'PATCH',
      payload,
    );
    invalidatePayrollCache();
    return res;
  }

  Future<void> deleteShift(String shiftId) async {
    await _gatewayMutation(
      'shifts?id=eq.${Uri.encodeComponent(shiftId)}',
      'DELETE',
      null,
    );
    invalidatePayrollCache();
  }

  // --- Encrypted Third-Party Integrations (7 Services) ---

  Future<Map<String, dynamic>> whatsappConfig() => _api.get('/whatsapp/config');

  Future<Map<String, dynamic>> saveWhatsappConfig(
    Map<String, dynamic> payload,
  ) =>
      _api.post('/whatsapp/config', body: payload);

  Future<Map<String, dynamic>> testWhatsappConnection(
    Map<String, dynamic> payload,
  ) =>
      _api.post('/whatsapp/test-connection', body: payload);

  Future<Map<String, dynamic>> smtpConfig() =>
      _api.get('/settings/smtp/config');

  Future<Map<String, dynamic>> saveSmtpConfig(Map<String, dynamic> payload) =>
      _api.post('/settings/smtp/config', body: payload);

  Future<Map<String, dynamic>> testSmtpConnection(
    Map<String, dynamic> payload,
  ) =>
      _api.post('/settings/smtp/test-connection', body: payload);

  Future<Map<String, dynamic>> aiModels({String? apiKey}) => _api.post(
        '/ai/models',
        body: {
          if (apiKey != null && apiKey.trim().isNotEmpty)
            'apiKey': apiKey.trim(),
        },
        timeout: const Duration(seconds: 20),
      );

  Future<Map<String, dynamic>> saveAiConfig(Map<String, dynamic> payload) =>
      _api.post('/ai/config', body: payload);

  Future<Map<String, dynamic>> metaAdsConfig() =>
      _api.get('/settings/meta-ads/config');

  Future<Map<String, dynamic>> saveMetaAdsConfig(
    Map<String, dynamic> payload,
  ) =>
      _api.post('/settings/meta-ads/config', body: payload);

  Future<Map<String, dynamic>> testMetaAdsConnection(
    Map<String, dynamic> payload,
  ) =>
      _api.post('/settings/meta-ads/test-connection', body: payload);

  Future<Map<String, dynamic>> accountingConfig() =>
      _api.get('/settings/accounting/config');

  Future<Map<String, dynamic>> saveAccountingConfig(
    Map<String, dynamic> payload,
  ) =>
      _api.post('/settings/accounting/config', body: payload);

  Future<Map<String, dynamic>> testAccountingConnection(
    Map<String, dynamic> payload,
  ) =>
      _api.post('/settings/accounting/test-connection', body: payload);

  Future<Map<String, dynamic>> biometricsConfig() =>
      _api.get('/settings/biometrics/config');

  Future<Map<String, dynamic>> saveBiometricsConfig(
    Map<String, dynamic> payload,
  ) =>
      _api.post('/settings/biometrics/config', body: payload);

  Future<Map<String, dynamic>> testBiometricsConnection(
    Map<String, dynamic> payload,
  ) =>
      _api.post('/settings/biometrics/test-connection', body: payload);

  Future<Map<String, dynamic>> smsOtpConfig() =>
      _api.get('/settings/sms-otp/config');

  Future<Map<String, dynamic>> saveSmsOtpConfig(Map<String, dynamic> payload) =>
      _api.post('/settings/sms-otp/config', body: payload);

  Future<Map<String, dynamic>> testSmsOtpConnection(
    Map<String, dynamic> payload,
  ) =>
      _api.post('/settings/sms-otp/test-connection', body: payload);

  // ---------------------------------------------------------------------------
  // Data Gateway Helpers
  // ---------------------------------------------------------------------------

  Future<List<Map<String, dynamic>>> gatewayList(
    String table, {
    String query = 'select=*&order=created_at.desc&limit=100',
  }) async {
    final response = await _api.post('/data-gateway/proxy', body: {
      'path': '/$table?$query',
      'method': 'GET',
    });
    return _extractList(response);
  }

  Future<Map<String, dynamic>> _gatewayMutation(
    String resource,
    String method,
    Map<String, dynamic>? payload,
  ) =>
      _api.post('/data-gateway/proxy', body: {
        'path': '/$resource',
        'method': method,
        'prefer': 'return=representation',
        if (payload != null) 'body': payload,
      });

  Future<List<Map<String, dynamic>>> _list(
    String path, {
    Map<String, dynamic>? query,
  }) async =>
      _extractList(await _api.get(path, query: query));

  static List<Map<String, dynamic>> _extractList(
      Map<String, dynamic> response) {
    dynamic data = response['data'] ?? response;
    if (data is Map) {
      for (final key in [
        'items',
        'records',
        'employees',
        'leaves',
        'expenses',
        'requests',
        'runs',
        'assignments',
        'trips',
        'departments',
        'alerts',
        'data',
      ]) {
        if (data[key] is List) {
          data = data[key];
          break;
        }
      }
    }
    if (data is! List) return const [];
    return data
        .whereType<Map>()
        .map((item) => Map<String, dynamic>.from(item))
        .toList(growable: false);
  }
}

class CrmConversationsPage {
  const CrmConversationsPage({
    required this.items,
    required this.total,
    this.allCount,
    this.unreadCount,
    this.openCount,
    this.closedCount,
  });

  final List<Map<String, dynamic>> items;
  final int total;
  final int? allCount;
  final int? unreadCount;
  final int? openCount;
  final int? closedCount;
}

class CrmContactsPage {
  const CrmContactsPage({
    required this.items,
    required this.total,
  });

  final List<Map<String, dynamic>> items;
  final int total;
}
