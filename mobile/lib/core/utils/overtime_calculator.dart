import 'package:intl/intl.dart';

import 'employee_filters.dart';

class DailyOtCalculationResult {
  const DailyOtCalculationResult({
    required this.workedMinutes,
    required this.paidWorkingMinutes,
    required this.eligibilityMinutes,
    required this.roundToNearest30Minutes,
    required this.qualifies,
    required this.rawOtMinutes,
    required this.otMinutes,
    required this.otHours,
    required this.exactOtHours,
  });

  final int workedMinutes;
  final int paidWorkingMinutes;
  final int eligibilityMinutes;
  final bool roundToNearest30Minutes;
  final bool qualifies;
  final int rawOtMinutes;
  final int otMinutes;
  final double otHours;
  final double exactOtHours;
}

/// Resolved Overtime Policy eligibility mirroring Web
/// `frontend/src/services/attendanceCalculationEngine.ts` (`resolveEmployeeOtEligibility`).
class OvertimeEligibility {
  const OvertimeEligibility({
    required this.isEligible,
    required this.source,
    required this.reason,
    required this.resolvedDepartment,
    required this.wageBase,
    required this.divisorMode,
    required this.defaultMultiplier,
    required this.otHourlyRate,
    required this.standardShiftHours,
    required this.rateCalculationHours,
    required this.paidWorkingMinutes,
    required this.otEligibleAfterMinutes,
    required this.roundOtToNearest30Mins,
    required this.maxDailyOt,
    required this.maxMonthlyOt,
  });

  final bool isEligible;
  final String source;
  final String reason;
  final String resolvedDepartment;
  final String wageBase;
  final String divisorMode;
  final String defaultMultiplier;
  final double otHourlyRate;
  final double standardShiftHours;
  final double rateCalculationHours;
  final int paidWorkingMinutes;
  final int otEligibleAfterMinutes;
  final bool roundOtToNearest30Mins;
  final double maxDailyOt;
  final double maxMonthlyOt;
}

/// Calculated OT amount mirroring Web `calculateEnterpriseOvertimeRateAndAmount`.
class OvertimeAmountResult {
  const OvertimeAmountResult({
    required this.wageBaseMode,
    required this.baseHourlyRate,
    required this.effectiveHourlyRate,
    required this.multiplierFactor,
    required this.overtimeAmount,
    required this.formulaDescription,
  });

  final String wageBaseMode;
  final double baseHourlyRate;
  final double effectiveHourlyRate;
  final double multiplierFactor;
  final double overtimeAmount;
  final String formulaDescription;
}

/// Single daily OT record ready for UI presentation.
///
/// STRICT WEB POLICY RULE:
/// - When `showAmount == true` (active Web OT Policy applies to this employee),
///   `amount` and `hourlyRate` carry the exact calculated ₹ payout.
/// - When `showAmount == false` (no Web OT Policy applies), `amount` and
///   `hourlyRate` are strictly `null` so the UI displays ONLY OT hours.
class DailyOvertimeEntry {
  const DailyOvertimeEntry({
    required this.dateIso,
    required this.employeeId,
    required this.employeeName,
    required this.department,
    required this.designation,
    required this.checkIn,
    required this.checkOut,
    required this.workingHours,
    required this.otHours,
    required this.status,
    required this.showAmount,
    this.otMinutes = 0,
    this.workedMinutes = 0,
    this.paidWorkingMinutes = 540,
    this.amount,
    this.hourlyRate,
    this.multiplierLabel,
    this.policySource,
    this.formulaDescription,
  });

  final String dateIso;
  final String employeeId;
  final String employeeName;
  final String department;
  final String designation;
  final String checkIn;
  final String checkOut;
  final double workingHours;
  final double otHours;
  final int otMinutes;
  final int workedMinutes;
  final int paidWorkingMinutes;
  final String status;
  final bool showAmount;
  final double? amount;
  final double? hourlyRate;
  final String? multiplierLabel;
  final String? policySource;
  final String? formulaDescription;

  int get effectiveOtMinutes => otMinutes > 0 ? otMinutes : (otHours * 60).round();
}

/// Consolidated per-employee monthly overtime summary mirroring Web
/// `aggregateEmployeeOvertimeSummary` (`attendanceCalculationEngine.ts:183`).
class EmployeeOvertimeSummary {
  const EmployeeOvertimeSummary({
    required this.employeeId,
    required this.employeeName,
    required this.department,
    required this.designation,
    required this.otDays,
    required this.totalWorkedMinutes,
    required this.totalStandardMinutes,
    required this.totalOtMinutes,
    required this.totalOtHours,
    required this.totalOtAmount,
    required this.showAmount,
    required this.multiplierLabel,
    required this.entries,
  });

  final String employeeId;
  final String employeeName;
  final String department;
  final String designation;
  final int otDays;
  final int totalWorkedMinutes;
  final int totalStandardMinutes;
  final int totalOtMinutes;
  final double totalOtHours;
  final double totalOtAmount;
  final bool showAmount;
  final String multiplierLabel;
  final List<DailyOvertimeEntry> entries;
}

/// Single-record policy-accurate OT evaluation mirroring Web
/// `FaceAttendance.tsx` (`getRecordDailyOt` + `formatRecordWorkingAndOtDurations`).
class SingleRecordOtResult {
  const SingleRecordOtResult({
    required this.isEligible,
    required this.isCeo,
    required this.eligibilityReason,
    required this.workedMinutes,
    required this.workingHours,
    required this.otMinutes,
    required this.otHours,
    required this.otAmount,
    required this.hourlyRate,
    required this.status,
  });

  final bool isEligible;
  final bool isCeo;
  final String eligibilityReason;
  final int workedMinutes;
  final double workingHours;
  final int otMinutes;
  final double otHours;
  final double otAmount;
  final double hourlyRate;
  final String status;

  String get workingDurationLabel =>
      OvertimeCalculator.formatMinutesToHoursAndMinutes(workedMinutes);
  String get otDurationLabel =>
      OvertimeCalculator.formatMinutesToHoursAndMinutes(otMinutes);
}

/// Approved-only monthly Payroll OT summary mirroring Web `policyEngine.ts:1993-2146`.
class ApprovedPayrollOtSummary {
  const ApprovedPayrollOtSummary({
    required this.hours,
    required this.minutes,
    required this.amount,
    required this.rate,
    required this.isEligible,
  });

  final double hours;
  final int minutes;
  final double amount;
  final double rate;
  final bool isEligible;
}

class OvertimeCalculator {
  const OvertimeCalculator._();

  /// Returns current wall-clock DateTime in Asia/Kolkata (+05:30).
  static DateTime istNow([DateTime? ref]) =>
      (ref ?? DateTime.now()).toUtc().add(const Duration(hours: 5, minutes: 30));

  /// Formats integer minutes into canonical `Xh YYm` format.
  static String formatMinutesToHoursAndMinutes(int totalMinutes) {
    if (totalMinutes <= 0) return '0h 00m';
    final h = totalMinutes ~/ 60;
    final m = totalMinutes % 60;
    return '${h}h ${m.toString().padLeft(2, '0')}m';
  }

  /// Mirrors Web/Backend `roundOtMinutesToNearest30MidpointDown`:
  /// Rounds to nearest 30 minutes with exact midpoint (15m) rounded DOWN.
  static int roundOtMinutesToNearest30MidpointDown(int rawOtMinutes) {
    final mins = rawOtMinutes < 0 ? 0 : rawOtMinutes;
    if (mins == 0) return 0;
    final rem = mins % 30;
    final lower = mins - rem;
    return rem <= 15 ? lower : lower + 30;
  }

  /// Mirrors Web/Backend `calculateDailyOvertimeFromWorkedMinutes`:
  /// - If workedMinutes <= eligibilityMinutes -> rawOtMinutes = 0.
  /// - If workedMinutes > eligibilityMinutes -> rawOtMinutes = workedMinutes - paidWorkingMinutes.
  /// - Rounding switch applied once after eligibility check (midpoint rounds down).
  static DailyOtCalculationResult calculateDailyOvertimeFromWorkedMinutes({
    required int workedMinutes,
    required int paidWorkingMinutes,
    int? eligibilityMinutes,
    bool roundToNearest30Minutes = false,
    bool otEligible = true,
    bool enforceDailyOtCap = false,
    double? maxDailyOtHours,
  }) {
    final safeWorked = workedMinutes < 0 ? 0 : workedMinutes;
    final safePaid = paidWorkingMinutes > 0 ? paidWorkingMinutes : 540;
    final safeElig = (eligibilityMinutes != null && eligibilityMinutes > safePaid)
        ? eligibilityMinutes
        : safePaid;

    final qualifies = otEligible && safeWorked > safeElig;
    final rawOt = qualifies ? (safeWorked - safePaid) : 0;
    var finalOt = (qualifies && rawOt > 0 && roundToNearest30Minutes)
        ? roundOtMinutesToNearest30MidpointDown(rawOt)
        : rawOt;
    if (finalOt > 0 &&
        enforceDailyOtCap &&
        maxDailyOtHours != null &&
        maxDailyOtHours > 0) {
      final capMins = (maxDailyOtHours * 60).round();
      if (finalOt > capMins) finalOt = capMins;
    }
    final exactHrs = finalOt / 60.0;
    return DailyOtCalculationResult(
      workedMinutes: safeWorked,
      paidWorkingMinutes: safePaid,
      eligibilityMinutes: safeElig,
      roundToNearest30Minutes: roundToNearest30Minutes,
      qualifies: qualifies,
      rawOtMinutes: rawOt,
      otMinutes: finalOt,
      otHours: _round2(exactHrs),
      exactOtHours: exactHrs,
    );
  }

  /// Mirrors Web `isDefaultOtEligibleDepartment` (`attendanceCalculationEngine.ts:105`).
  /// Only FLOOR, Dispatch Loading, and Production Floor are eligible by default;
  /// all other departments remain hours-only unless enabled by policy/exception.
  static bool isDefaultOtEligibleDepartment(String? department) {
    if (department == null) return false;
    final norm =
        department.trim().toLowerCase().replaceAll(RegExp(r'\s+'), ' ');
    return norm == 'floor' ||
        norm == 'dispatch loading' ||
        norm == 'production floor';
  }

  /// Evaluates exact Web OT eligibility priority:
  /// 1. CEO / Owner -> Blocked
  /// 2. Employee Individual Exception `Block OT` -> Blocked
  /// 3. Statutory Entitlement -> Eligible
  /// 4. Employee Individual Exception `Allow OT` -> Eligible
  /// 5. Department OT Policy (`otAllowed`) -> Eligible / Blocked
  /// 6. Fallback Default -> Only FLOOR / Dispatch Loading / Production Floor
  static OvertimeEligibility resolveEligibility({
    required Map<String, dynamic> employee,
    List<Map<String, dynamic>> departmentOtPolicies = const [],
    List<Map<String, dynamic>> employeeOtPolicies = const [],
    Map<String, dynamic>? overtimePolicy,
    String? dateIso,
    double? fallbackShiftHours,
  }) {
    final empCode = (employee['employeeId'] ??
            employee['employee_id'] ??
            employee['id'] ??
            '')
        .toString()
        .trim();
    final empUuid = (employee['id'] ?? '').toString().trim();
    final profile = employee['profile_data'] is Map
        ? Map<String, dynamic>.from(employee['profile_data'] as Map)
        : const <String, dynamic>{};

    final deptRaw = (employee['department'] ??
            profile['department'] ??
            employee['departmentName'] ??
            employee['department_name'] ??
            (employee['departments'] is Map
                ? (employee['departments'] as Map)['name']
                : null) ??
            'General')
        .toString()
        .trim();
    final resolvedDept = deptRaw.isEmpty ? 'General' : deptRaw;
    final deptIdNorm = (employee['department_id'] ??
            employee['departmentId'] ??
            profile['departmentId'] ??
            '')
        .toString()
        .trim()
        .toLowerCase();

    final companyId =
        (employee['company_id'] ?? employee['companyId'] ?? '').toString().trim();

    bool matchesScope(Map<String, dynamic> policy) {
      final pCid =
          (policy['companyId'] ?? policy['company_id'] ?? '').toString().trim();
      if (companyId.isNotEmpty &&
          pCid.isNotEmpty &&
          pCid.toLowerCase() != companyId.toLowerCase()) {
        return false;
      }
      return _isPolicyEffectiveOnDate(policy, dateIso);
    }

    // Matching employee-specific OT policy (latest effectiveFrom wins)
    final matchedEmpPolicies = employeeOtPolicies.where((p) {
      final pid = (p['employeeId'] ?? p['employee_id'] ?? '').toString().trim();
      if (pid.isEmpty) return false;
      final matchesId =
          (empCode.isNotEmpty && pid.toLowerCase() == empCode.toLowerCase()) ||
              (empUuid.isNotEmpty && pid.toLowerCase() == empUuid.toLowerCase());
      return matchesId && matchesScope(p);
    }).toList()
      ..sort((a, b) => '${b['effectiveFrom'] ?? ''}'
          .compareTo('${a['effectiveFrom'] ?? ''}'));
    final empPolicy =
        matchedEmpPolicies.isNotEmpty ? matchedEmpPolicies.first : null;

    // Matching department OT policy (latest effectiveFrom wins)
    final matchedDeptPolicies = departmentOtPolicies.where((p) {
      final dName =
          (p['department'] ?? p['departmentName'] ?? p['department_name'] ?? '')
              .toString()
              .trim();
      final dId = (p['departmentId'] ?? p['department_id'] ?? '')
          .toString()
          .trim()
          .toLowerCase();
      final matchesName =
          dName.isNotEmpty && dName.toLowerCase() == resolvedDept.toLowerCase();
      final matchesId = deptIdNorm.isNotEmpty && dId.isNotEmpty && dId == deptIdNorm;
      return (matchesName || matchesId) && matchesScope(p);
    }).toList()
      ..sort((a, b) => '${b['effectiveFrom'] ?? ''}'
          .compareTo('${a['effectiveFrom'] ?? ''}'));
    final deptPolicy =
        matchedDeptPolicies.isNotEmpty ? matchedDeptPolicies.first : null;

    final regMult = _num(overtimePolicy?['regularMultiplier']);
    final policyMultFallback = (overtimePolicy?['defaultMultiplier'] ?? '')
            .toString()
            .trim()
            .isNotEmpty
        ? overtimePolicy!['defaultMultiplier'].toString().trim()
        : (regMult == 2.0
            ? '2x Salary'
            : regMult == 1.5
                ? '1.5x Salary'
                : '1x Salary');

    final baseShiftHours = _firstPositive([
      empPolicy?['customShiftHours'],
      overtimePolicy?['defaultDailyPaidHours'],
      deptPolicy?['standardShiftHours'],
      fallbackShiftHours,
      9.0,
    ]);
    final rateCalculationHours = _firstPositive([
      empPolicy?['customRateCalculationHours'],
      overtimePolicy?['rateCalculationHoursPerDay'],
      deptPolicy?['rateCalculationHoursPerDay'],
      baseShiftHours,
      9.0,
    ]);
    final paidWorkingMinutes = (baseShiftHours * 60).round().clamp(1, 1440);
    final rawEligMins = _num(
      empPolicy?['otEligibleAfterMinutes'] ??
          overtimePolicy?['otEligibleAfterMinutes'] ??
          overtimePolicy?['otEligibilityMinutes'] ??
          deptPolicy?['otEligibleAfterMinutes'] ??
          deptPolicy?['otEligibilityMinutes'],
    );
    final otEligibleAfterMinutes =
        rawEligMins > 0 && rawEligMins.round() >= paidWorkingMinutes
            ? rawEligMins.round()
            : paidWorkingMinutes;
    final roundOtToNearest30Mins = _parseBool(
      overtimePolicy?['roundOtToNearest30Mins'] ??
          overtimePolicy?['roundToNearest30Minutes'] ??
          deptPolicy?['roundOtToNearest30Mins'],
      false,
    );
    final baseHourlyRate = _firstPositive([
      empPolicy?['customHourlyRate'],
      deptPolicy?['otHourlyRate'],
      overtimePolicy?['fixedRatePerHour'],
      100.0,
    ]);
    final baseWageBase = _firstNonEmpty([
      empPolicy?['customWageBase'],
      overtimePolicy?['wageBase'],
      deptPolicy?['wageBase'],
      'FIXED_HOURLY',
    ]).toUpperCase();
    final baseDivisorMode = _firstNonEmpty([
      overtimePolicy?['divisorMode'],
      deptPolicy?['divisorMode'],
      'COMPANY_DIVISOR',
    ]).toUpperCase();
    final baseMultiplier = _firstNonEmpty([
      empPolicy?['customMultiplier'],
      overtimePolicy?['defaultMultiplier'],
      deptPolicy?['defaultMultiplier'],
      policyMultFallback,
    ]);

    OvertimeEligibility out(
      bool eligible,
      String source,
      String reason, {
      double maxD = 0,
      double maxM = 0,
    }) =>
        OvertimeEligibility(
          isEligible: eligible,
          source: source,
          reason: reason,
          resolvedDepartment: resolvedDept,
          wageBase: baseWageBase,
          divisorMode: baseDivisorMode,
          defaultMultiplier: baseMultiplier,
          otHourlyRate: baseHourlyRate,
          standardShiftHours: baseShiftHours,
          rateCalculationHours: rateCalculationHours,
          paidWorkingMinutes: paidWorkingMinutes,
          otEligibleAfterMinutes: otEligibleAfterMinutes,
          roundOtToNearest30Mins: roundOtToNearest30Mins,
          maxDailyOt: maxD,
          maxMonthlyOt: maxM,
        );

    if (isCeoEmployeeRecord(employee)) {
      return out(
        false,
        'Blocked',
        'CEO / Company Owner is exempt from overtime eligibility',
      );
    }

    final effectiveException = _firstNonEmpty([
      empPolicy?['individualException'],
      empPolicy?['individualOtException'],
      empPolicy?['exceptionRule'],
    ]);

    // 1. Explicit Individual Block
    if (empPolicy != null && effectiveException.toLowerCase() == 'block ot') {
      return out(
        false,
        'Blocked',
        'Overtime blocked by Individual Employee Exception',
      );
    }

    // 2. Statutory Entitlement
    final statEntitled = empPolicy?['statutoryEntitlement'] == true ||
        employee['statutoryOtEntitled'] == true ||
        profile['statutoryOtEntitled'] == true;
    if (statEntitled) {
      return out(
        true,
        'Statutory Entitlement',
        'Eligible under Statutory Entitlement ($resolvedDept)',
        maxD: _firstPositive([
          empPolicy?['maxOtDaily'],
          empPolicy?['customDailyMaxOt'],
          deptPolicy?['maxOtHoursDaily'],
          4.0,
        ]),
        maxM: _firstPositive([
          empPolicy?['maxOtMonthly'],
          empPolicy?['customMonthlyMaxOt'],
          deptPolicy?['maxOtHoursMonthly'],
          60.0,
        ]),
      );
    }

    // 3. Explicit Individual Allow Exception
    if (empPolicy != null &&
        (effectiveException.toLowerCase() == 'allow ot' ||
            empPolicy['allowIndividualException'] == true)) {
      return out(
        true,
        'Individual Exception',
        'Overtime granted by Individual Employee Exception',
        maxD: _firstPositive([
          empPolicy['maxOtDaily'],
          empPolicy['customDailyMaxOt'],
          4.0,
        ]),
        maxM: _firstPositive([
          empPolicy['maxOtMonthly'],
          empPolicy['customMonthlyMaxOt'],
          60.0,
        ]),
      );
    }

    // 3b. Respect master policy enabled toggle & effective date range
    if (overtimePolicy != null && !_parseBool(overtimePolicy['enabled'], true)) {
      return out(
        false,
        'Blocked',
        'Company Overtime Policy is currently disabled',
      );
    }
    if (overtimePolicy != null && !_isPolicyEffectiveOnDate(overtimePolicy, dateIso)) {
      return out(
        false,
        'Blocked',
        'Overtime Policy is not effective on this date',
      );
    }

    // 4. Department OT Policy
    if (deptPolicy != null) {
      final defaultForDept = isDefaultOtEligibleDepartment(resolvedDept);
      final allowed = _parseBool(deptPolicy['otAllowed'], defaultForDept);
      if (!allowed) {
        return out(
          false,
          'Department Policy',
          'Department ($resolvedDept) is not enabled for OT payout',
        );
      }
      return out(
        true,
        'Department Policy',
        'Eligible under $resolvedDept Department OT Policy',
        maxD: _firstPositive([deptPolicy['maxOtHoursDaily'], 4.0]),
        maxM: _firstPositive([deptPolicy['maxOtHoursMonthly'], 60.0]),
      );
    }

    // 4b. Global policy applicableDepartments / applicableDepartmentIds list (when configured)
    if (overtimePolicy != null) {
      final idsList = overtimePolicy['applicableDepartmentIds'] is List
          ? (overtimePolicy['applicableDepartmentIds'] as List)
              .map((v) => '${v ?? ''}'.trim().toLowerCase())
              .where((v) => v.isNotEmpty)
              .toList(growable: false)
          : const <String>[];
      final namesList = overtimePolicy['applicableDepartments'] is List
          ? (overtimePolicy['applicableDepartments'] as List)
              .map((v) => '${v ?? ''}'.trim().toLowerCase())
              .where((v) => v.isNotEmpty)
              .toList(growable: false)
          : const <String>[];
      if (idsList.isNotEmpty || namesList.isNotEmpty) {
        final matched = (deptIdNorm.isNotEmpty && idsList.contains(deptIdNorm)) ||
            namesList.contains(resolvedDept.toLowerCase());
        return out(
          matched,
          'Department Policy',
          matched
              ? 'Eligible under Company OT Policy ($resolvedDept)'
              : 'Department ($resolvedDept) is not in applicable OT departments',
          maxD: matched ? _firstPositive([overtimePolicy['maximumDailyOtHours'], 4.0]) : 0,
          maxM: matched ? _firstPositive([overtimePolicy['maximumMonthlyOtHours'], 60.0]) : 0,
        );
      }
    }

    // 5. Fallback Default
    if (isDefaultOtEligibleDepartment(resolvedDept)) {
      return out(
        true,
        'Department Policy',
        'Eligible under $resolvedDept Default OT Policy',
        maxD: 4.0,
        maxM: 60.0,
      );
    }

    return out(
      false,
      'Default',
      'No OT payout policy configured for $resolvedDept',
    );
  }

  /// Calculates OT payout mirroring Web `calculateEnterpriseOvertimeRateAndAmount`.
  static OvertimeAmountResult calculateAmount({
    required Map<String, dynamic> employee,
    required OvertimeEligibility eligibility,
    required double otHours,
    int? otMinutes,
    required int month,
    required int year,
    Map<String, dynamic>? payrollConfig,
    Map<String, dynamic>? overtimePolicy,
    String? rateTypeOverride,
    double? fixedHourlyRateOverride,
    double? explicitOtAmount,
  }) {
    final safeMonth = month.clamp(1, 12);
    final calDays = DateTime(year, safeMonth + 1, 0).day;
    final safeHours = otMinutes != null
        ? (otMinutes > 0 ? otMinutes / 60.0 : 0.0)
        : (otHours > 0 ? otHours : 0.0);

    final divisor = _resolveDivisor(
      calendarDays: calDays,
      divisorMode: eligibility.divisorMode != 'COMPANY_DIVISOR'
          ? eligibility.divisorMode
          : _firstNonEmpty([overtimePolicy?['divisorMode'], 'COMPANY_DIVISOR'])
              .toUpperCase(),
      payrollConfig: payrollConfig,
    );
    final dailyPaidHours = eligibility.rateCalculationHours > 0
        ? eligibility.rateCalculationHours
        : _firstPositive([
            overtimePolicy?['rateCalculationHoursPerDay'],
            eligibility.standardShiftHours,
            overtimePolicy?['defaultDailyPaidHours'],
            9.0,
          ]);

    final wageBaseMode = eligibility.wageBase.isNotEmpty
        ? eligibility.wageBase
        : _firstNonEmpty([overtimePolicy?['wageBase'], 'FIXED_HOURLY'])
            .toUpperCase();

    final rawMult = _firstNonEmpty([
      rateTypeOverride,
      eligibility.defaultMultiplier,
      overtimePolicy?['defaultMultiplier'],
      overtimePolicy?['regularMultiplier'],
      overtimePolicy?['rateMethod'],
      '1x Salary',
    ]);
    final multiplierFactor = _parseMultiplier(rawMult);

    final profile = employee['profile_data'] is Map
        ? Map<String, dynamic>.from(employee['profile_data'] as Map)
        : const <String, dynamic>{};
    final topSalRaw = employee['salaryDetails'] ?? employee['salary_details'];
    final profSalRaw = profile['salaryDetails'] ?? profile['salary_details'];
    final sal = <String, dynamic>{
      if (profSalRaw is Map) ...Map<String, dynamic>.from(profSalRaw),
      if (topSalRaw is Map) ...Map<String, dynamic>.from(topSalRaw),
    };

    final empBasic = _firstPositive([
      sal['basicSalary'],
      sal['basic_salary'],
      employee['basic_salary'],
      employee['basicSalary'],
      profile['basicSalary'],
    ]);
    final empCtcExplicit = _firstPositive([
      sal['monthlyCtc'],
      sal['monthly_ctc'],
      profile['monthlyCtc'],
      profile['monthly_ctc'],
      employee['monthlyCtc'],
      employee['monthly_ctc'],
      sal['grossSalary'],
      sal['gross_salary'],
      employee['gross_salary'],
      employee['grossSalary'],
      profile['grossSalary'],
    ]);
    final empCtc = empCtcExplicit > 0
        ? empCtcExplicit
        : (empBasic > 0 ? (empBasic / 0.40).roundToDouble() : 0.0);
    final empGross = _firstPositive([
      employee['grossSalary'],
      employee['gross_salary'],
      sal['grossSalary'],
      sal['gross_salary'],
      empCtc,
    ]);
    final resolvedBasic =
        empBasic > 0 ? empBasic : (empCtc > 0 ? (empCtc * 0.40).roundToDouble() : 0.0);

    final fixedHourlyRate = _firstPositive([
      fixedHourlyRateOverride,
      eligibility.otHourlyRate,
      overtimePolicy?['fixedRatePerHour'],
      100.0,
    ]);

    double wageBaseAmount;
    double rawBaseHourlyRate;

    if (wageBaseMode == 'BASIC' && resolvedBasic > 0) {
      wageBaseAmount = resolvedBasic;
      rawBaseHourlyRate = (resolvedBasic / divisor) / dailyPaidHours;
    } else if (wageBaseMode == 'GROSS' && empGross > 0) {
      wageBaseAmount = empGross;
      rawBaseHourlyRate = (empGross / divisor) / dailyPaidHours;
    } else if (wageBaseMode == 'CTC' && empCtc > 0) {
      wageBaseAmount = empCtc;
      rawBaseHourlyRate = (empCtc / divisor) / dailyPaidHours;
    } else {
      wageBaseAmount = fixedHourlyRate > 0 ? fixedHourlyRate : 100.0;
      rawBaseHourlyRate = wageBaseAmount;
    }

    final baseHourlyRate = _round2(rawBaseHourlyRate);
    final effectiveHourlyRate = _round2(rawBaseHourlyRate * multiplierFactor);
    final computedAmount =
        _round2(rawBaseHourlyRate * safeHours * multiplierFactor);

    final finalAmount = (wageBaseMode == 'FIXED_HOURLY' &&
            explicitOtAmount != null &&
            explicitOtAmount > 0)
        ? _round2(explicitOtAmount)
        : computedAmount;

    final multStr = multiplierFactor == multiplierFactor.roundToDouble()
        ? '${multiplierFactor.toInt()}x'
        : '${multiplierFactor}x';
    final formulaDesc = wageBaseMode == 'FIXED_HOURLY'
        ? '${safeHours.toStringAsFixed(1)}h × ₹${baseHourlyRate.toStringAsFixed(2)}/hr × $multStr'
        : '$wageBaseMode ÷ ${divisor.toInt()}d ÷ ${dailyPaidHours.toInt()}h × $multStr';

    return OvertimeAmountResult(
      wageBaseMode: wageBaseMode,
      baseHourlyRate: baseHourlyRate,
      effectiveHourlyRate: effectiveHourlyRate,
      multiplierFactor: multiplierFactor,
      overtimeAmount: finalAmount,
      formulaDescription: formulaDesc,
    );
  }

  /// Formats decimal hours (e.g. `0.68`, `2.5`) into Web HRMS `Xh YYm` format
  /// (e.g. `0h 41m`, `2h 30m`) matching `formatHoursAndMinutes` on Web.
  static String formatHoursAndMinutes(double hoursVal) {
    if (hoursVal.isNaN || hoursVal.isInfinite || hoursVal <= 0) return '0h 00m';
    final totalMinutes = (hoursVal * 60 + 1e-9).round();
    final h = totalMinutes ~/ 60;
    final m = totalMinutes % 60;
    return '${h}h ${m.toString().padLeft(2, '0')}m';
  }

  /// Formats decimal hours cleanly up to 2 decimal places without redundant
  /// trailing zeros (e.g. `0` -> `'0'`, `2.0` -> `'2'`, `2.5` -> `'2.5'`,
  /// `12.57` -> `'12.57'`), matching Web Dashboard `${employeeOtHours} hrs`.
  static String formatDecimalHours(double hoursVal) {
    if (hoursVal.isNaN || hoursVal.isInfinite || hoursVal <= 0) return '0';
    final rounded = _round2(hoursVal);
    final s = rounded.toStringAsFixed(2);
    if (s.endsWith('.00')) return s.substring(0, s.length - 3);
    if (s.endsWith('0')) return s.substring(0, s.length - 1);
    return s;
  }

  /// Formats decimal hours for compact KPI cards (`0.0` when zero so layout
  /// matches existing KPI grid, `2.5` for `2.50`, `12.57` for `12.57`).
  static String formatKpiHours(double hoursVal) {
    if (hoursVal.isNaN || hoursVal.isInfinite || hoursVal <= 0) return '0.0';
    final rounded = _round2(hoursVal);
    if ((rounded * 10).roundToDouble() == rounded * 10) {
      return rounded.toStringAsFixed(1);
    }
    return rounded.toStringAsFixed(2);
  }

  /// Returns true when `lateStatus` represents an on-time, within-grace, early,
  /// or non-applicable punch (never Late), mirroring Web `isNonLateAttendanceStatus`.
  static bool isNonLateAttendanceStatus(dynamic lateStatus) {
    final norm = (lateStatus ?? '').toString().trim().toLowerCase();
    if (norm.isEmpty) return true;
    return norm == 'on time' ||
        norm == 'on-time' ||
        norm == 'ontime' ||
        norm == 'within grace' ||
        norm == 'early' ||
        norm == 'n/a' ||
        norm == 'none';
  }

  /// Authoritative late-status classifier mirroring Web
  /// `isEffectiveLateAttendanceRecord` (`attendanceCalculationEngine.ts:44`).
  /// Prevents on-time / within-grace / corrected `Present` records with stale
  /// `late_duration_minutes` from being falsely counted or displayed as `Late`.
  static bool isEffectiveLateAttendanceRecord(Map<String, dynamic> rec) {
    final statusNorm =
        (rec['effectiveStatus'] ?? rec['status'] ?? '').toString().trim().toLowerCase();
    if (statusNorm == 'absent' ||
        statusNorm == 'on leave' ||
        statusNorm == 'paid leave' ||
        statusNorm == 'unpaid leave' ||
        statusNorm == 'pending leave' ||
        statusNorm == 'holiday' ||
        statusNorm == 'week off' ||
        statusNorm == 'weekoff' ||
        statusNorm == 'wo' ||
        statusNorm == 'half day' ||
        statusNorm == 'half-day' ||
        statusNorm == 'hd' ||
        statusNorm == 'mu' ||
        statusNorm == 'missed punch-out' ||
        statusNorm == 'missing punch') {
      return false;
    }
    if (statusNorm == 'late') return true;
    final rawLateStatus = rec['lateStatus'] ?? rec['late_status'];
    final lateMinsRaw = rec['lateDurationMinutes'] ?? rec['late_duration_minutes'];
    final parsedLateMins = lateMinsRaw != null ? double.tryParse('$lateMinsRaw') : null;
    final hasExplicitZeroLateMins = parsedLateMins != null && parsedLateMins <= 0;
    final isCorrected = rec['isCorrected'] == true || rec['is_corrected'] == true;
    final methodLow = (rec['method'] ?? '').toString().trim().toLowerCase();
    final isManualOverride = isCorrected ||
        methodLow == 'manual punch' ||
        methodLow == 'manual correction' ||
        methodLow == 'manual override';

    if (statusNorm == 'present') {
      if (isManualOverride ||
          isNonLateAttendanceStatus(rawLateStatus) ||
          hasExplicitZeroLateMins) {
        return false;
      }
      return rawLateStatus != null && !isNonLateAttendanceStatus(rawLateStatus);
    }
    if (parsedLateMins != null && parsedLateMins > 0) return true;
    return rawLateStatus != null && !isNonLateAttendanceStatus(rawLateStatus);
  }

  /// Resolves exact worked integer minutes for an attendance record strictly
  /// mirroring Web `AttendanceReportsView.tsx:572-597` (`evaluateOvertimeReportRow`):
  /// 1. Computes IST wall-clock minute-precision elapsed minutes from `checkIn` → `checkOut`
  ///    (matching Web `HRMSContext.tsx:dbTimestampToLocalHHMM` which strips seconds to HH:MM).
  /// 2. Deducts explicit break minutes when `breakDurationMinutes`/`breakMinutes` > 0.
  /// 3. If stored `working_hours` already reflects a break deduction
  ///    (`storedWhMins > 0 && explicitBreakMins <= 0 && storedWhMins < sessionWorkedMins - 1`),
  ///    respects the break-adjusted stored minutes so Manual Punch rows match Web 100%.
  /// 4. Falls back to stored `working_hours` when checkIn/checkOut are missing/invalid.
  static int resolveWorkedMinutes(Map<String, dynamic> rec) {
    final storedHours = _num(
      rec['workingHours'] ?? rec['working_hours'] ?? rec['workHours'],
    );
    final storedWhMins = storedHours > 0 ? (storedHours * 60 + 1e-9).round() : 0;
    final explicitBreakMins = _num(
      rec['breakDurationMinutes'] ??
          rec['break_duration_minutes'] ??
          rec['breakMinutes'] ??
          rec['break_minutes'],
    ).round();

    final checkInRaw = (rec['checkIn'] ?? rec['check_in'] ?? '').toString().trim();
    final checkOutRaw =
        (rec['checkOut'] ?? rec['check_out'] ?? '').toString().trim();
    if (_hasPunchTime(checkInRaw) && _hasPunchTime(checkOutRaw)) {
      final elapsedMins = _computeElapsedMinutes(checkInRaw, checkOutRaw);
      if (elapsedMins != null && elapsedMins > 0 && elapsedMins <= 18 * 60) {
        final deductedBreak = explicitBreakMins > 0
            ? (explicitBreakMins < elapsedMins ? explicitBreakMins : elapsedMins)
            : 0;
        final sessionWorkedMins =
            (elapsedMins - deductedBreak).clamp(0, 18 * 60);
        if (storedWhMins > 0 &&
            explicitBreakMins <= 0 &&
            storedWhMins < sessionWorkedMins - 1) {
          return storedWhMins;
        }
        return sessionWorkedMins;
      }
    }

    if (storedWhMins > 0) return storedWhMins;
    return 0;
  }

  /// Aggregates deduplicated daily overtime entries into consolidated per-employee
  /// monthly summaries using exact integer minute summation (matching Web
  /// `aggregateEmployeeOvertimeSummary`).
  static List<EmployeeOvertimeSummary> aggregateByEmployee(
    List<DailyOvertimeEntry> entries,
  ) {
    final grouped = <String, List<DailyOvertimeEntry>>{};
    for (final entry in entries) {
      final key = entry.employeeId.trim().toLowerCase();
      if (key.isEmpty) continue;
      grouped.putIfAbsent(key, () => <DailyOvertimeEntry>[]).add(entry);
    }

    final summaries = <EmployeeOvertimeSummary>[];
    for (final list in grouped.values) {
      final first = list.first;
      var totalWorkedMins = 0;
      var totalStdMins = 0;
      var totalOtMins = 0;
      var totalAmt = 0.0;
      var anyAmount = false;
      final mults = <String>{};

      for (final e in list) {
        totalWorkedMins += e.workedMinutes > 0
            ? e.workedMinutes
            : (e.workingHours * 60).round();
        totalStdMins += e.paidWorkingMinutes > 0 ? e.paidWorkingMinutes : 540;
        totalOtMins += e.effectiveOtMinutes;
        if (e.showAmount && e.amount != null) {
          anyAmount = true;
          totalAmt += e.amount!;
        }
        final m = (e.multiplierLabel ?? '').trim();
        if (m.isNotEmpty) mults.add(m);
      }

      summaries.add(
        EmployeeOvertimeSummary(
          employeeId: first.employeeId,
          employeeName: first.employeeName,
          department: first.department,
          designation: first.designation,
          otDays: list.length,
          totalWorkedMinutes: totalWorkedMins,
          totalStandardMinutes: totalStdMins,
          totalOtMinutes: totalOtMins,
          totalOtHours: _round2(totalOtMins / 60.0),
          totalOtAmount: _round2(totalAmt),
          showAmount: anyAmount,
          multiplierLabel: mults.length == 1
              ? mults.first
              : (mults.length > 1 ? 'Mixed Rates' : '1x Salary'),
          entries: list,
        ),
      );
    }

    summaries.sort((a, b) => a.employeeId.compareTo(b.employeeId));
    return summaries;
  }

  /// Resolves worked hours for an attendance record mirroring Web
  /// `buildEmployeeMonthlyAttendanceOtReport` & `resolveOvernightAttendanceSession`.
  static double resolveWorkingHours(Map<String, dynamic> rec) {
    final mins = resolveWorkedMinutes(rec);
    return mins > 0 ? _round2(mins / 60.0) : 0.0;
  }

  /// Builds daily OT entries for a given `(month, year)` strictly matching Web
  /// `buildEmployeeMonthlyAttendanceOtReport` (`attendanceCalculationEngine.ts:3545-3805`):
  /// - Excludes CEO / Company Owner completely.
  /// - Enforces master `overtimePolicy.enabled` AND date-scoped
  ///   `resolveEligibility` (`otAllowed` / individual exception / statutory).
  ///   Non-eligible employees strictly produce 0 OT hours & 0 entries (matching Web).
  /// - Deduplicates attendance records per `(employee, date)` (Manual Override /
  ///   Manual Punch > record with checkOut > first).
  /// - Resolves standard shift hours from employee's assigned shift (`workingHours`)
  ///   before falling back to policy `standardShiftHours` / `9.0`.
  /// - Uses Approved / Partially Approved / Paid OT requests first; otherwise uses
  ///   attendance `approvedOtHours` / `otHours` / `overtimeHours` / `calculated_ot_hours`,
  ///   falling back to `autoExcessHrs = max(0, workHrs - stdShiftHours)` when `0`
  ///   (so manual punches with `working_hours > shiftHours` match Web 100%).
  static List<DailyOvertimeEntry> buildDailyEntries({
    required int month,
    required int year,
    required List<Map<String, dynamic>> employees,
    required List<Map<String, dynamic>> attendanceRecords,
    required List<Map<String, dynamic>> overtimeRecords,
    List<Map<String, dynamic>> departmentOtPolicies = const [],
    List<Map<String, dynamic>> employeeOtPolicies = const [],
    Map<String, dynamic>? overtimePolicy,
    Map<String, dynamic>? payrollConfig,
    List<Map<String, dynamic>> shifts = const [],
    List<Map<String, dynamic>> shiftAssignments = const [],
    String? filterEmployeeId,
    Map<String, dynamic>? fallbackCurrentEmployee,
  }) {
    final safeMonth = month.clamp(1, 12);
    final monthPrefix = '$year-${safeMonth.toString().padLeft(2, '0')}';

    // Master OT policy toggle (matches Web: overtimePolicy?.enabled !== false)
    final masterOtEnabled =
        overtimePolicy == null || _parseBool(overtimePolicy['enabled'], true);
    if (!masterOtEnabled) return const <DailyOvertimeEntry>[];

    final empById = <String, Map<String, dynamic>>{};
    final inactiveEmpKeys = <String>{};
    for (final emp in employees) {
      if (isCeoEmployeeRecord(emp)) continue;
      final code = (emp['employeeId'] ?? emp['employee_id'] ?? '')
          .toString()
          .trim()
          .toLowerCase();
      final uuid = (emp['id'] ?? '').toString().trim().toLowerCase();
      final stLow =
          (emp['status'] ?? emp['account_status'] ?? '').toString().trim().toLowerCase();
      final isInactive = stLow.isNotEmpty && stLow != 'active';
      if (isInactive) {
        if (code.isNotEmpty) inactiveEmpKeys.add(code);
        if (uuid.isNotEmpty) inactiveEmpKeys.add(uuid);
      }
      if (code.isNotEmpty) empById[code] = emp;
      if (uuid.isNotEmpty) empById[uuid] = emp;
    }
    if (fallbackCurrentEmployee != null &&
        !isCeoEmployeeRecord(fallbackCurrentEmployee)) {
      final code = (fallbackCurrentEmployee['employeeId'] ??
              fallbackCurrentEmployee['employee_id'] ??
              '')
          .toString()
          .trim()
          .toLowerCase();
      final uuid =
          (fallbackCurrentEmployee['id'] ?? '').toString().trim().toLowerCase();
      if (code.isNotEmpty && !empById.containsKey(code)) {
        empById[code] = fallbackCurrentEmployee;
      }
      if (uuid.isNotEmpty && !empById.containsKey(uuid)) {
        empById[uuid] = fallbackCurrentEmployee;
      }
    }

    final filterNorm = (filterEmployeeId ?? '').trim().toLowerCase();
    final filterEmp = filterNorm.isNotEmpty
        ? (empById[filterNorm] ?? fallbackCurrentEmployee)
        : null;
    if (filterEmp != null && isCeoEmployeeRecord(filterEmp)) {
      return const <DailyOvertimeEntry>[];
    }
    final filterCode = (filterEmp?['employeeId'] ??
            filterEmp?['employee_id'] ??
            filterNorm)
        .toString()
        .trim()
        .toLowerCase();
    final filterUuid = (filterEmp?['id'] ?? '').toString().trim().toLowerCase();

    bool matchesFilter(String rawEmpId, Map<String, dynamic>? resolvedEmp) {
      if (filterNorm.isEmpty) return true;
      final norm = rawEmpId.trim().toLowerCase();
      if (norm.isEmpty) {
        // Synthetic single-user rows without employee_id only match when
        // explicitly paired with a fallback current employee.
        return resolvedEmp != null && filterEmp != null;
      }
      if (norm == filterNorm || norm == filterCode) return true;
      if (filterUuid.isNotEmpty && norm == filterUuid) return true;
      if (resolvedEmp != null) {
        final rCode =
            (resolvedEmp['employeeId'] ?? resolvedEmp['employee_id'] ?? '')
                .toString()
                .trim()
                .toLowerCase();
        final rUuid =
            (resolvedEmp['id'] ?? '').toString().trim().toLowerCase();
        if ((rCode.isNotEmpty && rCode == filterCode) ||
            (filterUuid.isNotEmpty && rUuid == filterUuid)) {
          return true;
        }
      }
      return false;
    }

    // Index shifts by ID & employee assignment for exact assigned shift hours
    final shiftById = <String, Map<String, dynamic>>{};
    final shiftByEmpId = <String, Map<String, dynamic>>{};
    for (final s in shifts) {
      final sid = (s['id'] ?? '').toString().trim().toLowerCase();
      if (sid.isNotEmpty) shiftById[sid] = s;
      final assigns = s['assignments'];
      if (assigns is List) {
        for (final a in assigns.whereType<Map>()) {
          final eid =
              (a['employeeId'] ?? a['employee_id'] ?? '').toString().trim().toLowerCase();
          if (eid.isNotEmpty) shiftByEmpId[eid] = s;
        }
      }
    }
    for (final a in shiftAssignments) {
      final eid =
          (a['employeeId'] ?? a['employee_id'] ?? '').toString().trim().toLowerCase();
      final sid =
          (a['shiftId'] ?? a['shift_id'] ?? '').toString().trim().toLowerCase();
      if (eid.isNotEmpty && sid.isNotEmpty && shiftById.containsKey(sid)) {
        shiftByEmpId[eid] = shiftById[sid]!;
      }
    }

    double? resolveAssignedShiftHours({
      required Map<String, dynamic> emp,
      Map<String, dynamic>? att,
    }) {
      final recShiftId = (att?['shiftId'] ?? att?['shift_id'] ?? '')
          .toString()
          .trim()
          .toLowerCase();
      Map<String, dynamic>? assigned =
          recShiftId.isNotEmpty ? shiftById[recShiftId] : null;
      if (assigned == null) {
        final eCode = (emp['employeeId'] ?? emp['employee_id'] ?? '')
            .toString()
            .trim()
            .toLowerCase();
        final eUuid = (emp['id'] ?? '').toString().trim().toLowerCase();
        assigned = (eCode.isNotEmpty ? shiftByEmpId[eCode] : null) ??
            (eUuid.isNotEmpty ? shiftByEmpId[eUuid] : null);
      }
      assigned ??= shifts.isNotEmpty ? shifts.first : null;
      final assignedHrs = _num(
        assigned?['workingHours'] ??
            assigned?['working_hours'] ??
            assigned?['requiredWorkingHours'],
      );
      return assignedHrs > 0 ? assignedHrs : null;
    }

    // 1. Deduplicate attendance records per (employee, date) mirroring Web
    //    (isCorrected > correctionVersion > Manual Override/Punch > checkOut > updatedAt).
    final attByKey = <String, Map<String, dynamic>>{};
    final empMetaByKey = <String, Map<String, dynamic>>{};
    final canonicalCodeByKey = <String, String>{};
    final dateIsoByKey = <String, String>{};

    int scoreAttRecord(Map<String, dynamic> r) {
      var score = 0;
      if (r['is_corrected'] == true || r['isCorrected'] == true) score += 1000;
      score += (_num(r['correction_version'] ?? r['correctionVersion']).round()) * 100;
      final m = (r['method'] ?? '').toString().trim().toLowerCase();
      if (m == 'manual override' || m == 'manual punch' || m.contains('correction')) {
        score += 50;
      }
      if (_hasPunchTime((r['checkOut'] ?? r['check_out'] ?? '').toString())) {
        score += 10;
      }
      return score;
    }

    for (final att in attendanceRecords) {
      final dIso =
          _normalizeIsoDate(att['shiftDate'] ?? att['shift_date'] ?? att['date']);
      if (dIso == null || !dIso.startsWith(monthPrefix)) continue;

      final rawEmp = (att['employee_id'] ?? att['employeeId'] ?? '')
          .toString()
          .trim();
      final emp = rawEmp.isNotEmpty
          ? empById[rawEmp.toLowerCase()]
          : (filterNorm.isNotEmpty ? filterEmp : null);
      if (emp != null && isCeoEmployeeRecord(emp)) continue;
      // Mirror Web AttendanceReportsView: company-wide OT view scopes strictly to Active staff
      if (filterNorm.isEmpty &&
          rawEmp.isNotEmpty &&
          inactiveEmpKeys.contains(rawEmp.toLowerCase())) {
        continue;
      }
      if (!matchesFilter(rawEmp, emp)) continue;

      final canonicalCode = (emp?['employeeId'] ??
              emp?['employee_id'] ??
              (rawEmp.isNotEmpty ? rawEmp : filterCode))
          .toString()
          .trim();
      if (canonicalCode.isEmpty) continue;
      final key = '${canonicalCode.toLowerCase()}|$dIso';

      final existing = attByKey[key];
      if (existing == null) {
        attByKey[key] = att;
      } else {
        final sNew = scoreAttRecord(att);
        final sOld = scoreAttRecord(existing);
        final updNew = (att['updated_at'] ?? att['updatedAt'] ?? '').toString();
        final updOld = (existing['updated_at'] ?? existing['updatedAt'] ?? '').toString();
        if (sNew > sOld || (sNew == sOld && updNew.compareTo(updOld) > 0)) {
          attByKey[key] = att;
        }
      }

      canonicalCodeByKey[key] = canonicalCode;
      dateIsoByKey[key] = dIso;
      empMetaByKey[key] = emp ??
          {
            'employeeId': canonicalCode,
            'name': (att['employee_name'] ??
                    att['employeeName'] ??
                    canonicalCode)
                .toString(),
            'department': (att['department'] ?? '').toString(),
          };
    }

    // 2. Index Approved / Partially Approved / Paid overtime requests AND track
    //    explicitly Rejected request keys so rejected OT never resurrects via attendance.
    final approvedOtReqByKey = <String, Map<String, dynamic>>{};
    final rejectedOtReqKeys = <String>{};
    for (final ot in overtimeRecords) {
      final st = (ot['status'] ?? '').toString().trim();
      final stLow = st.toLowerCase();
      final isApproved = stLow == 'approved' ||
          stLow == 'partially approved' ||
          stLow == 'paid';
      final isRejected = stLow == 'rejected';
      if (!isApproved && !isRejected) continue;

      final dIso =
          _normalizeIsoDate(ot['date'] ?? ot['overtimeDate'] ?? ot['ot_date']);
      if (dIso == null) continue;

      final isBackdated = ot['isBackdatedArrear'] == true;
      final targetMonth = _parseMonthNumber(ot['targetPayrollMonth']);
      final targetYear = int.tryParse('${ot['targetPayrollYear'] ?? ''}');
      final matchesPeriod = (isBackdated &&
              targetMonth == safeMonth &&
              targetYear == year) ||
          dIso.startsWith(monthPrefix);
      if (!matchesPeriod) continue;

      final rawEmp =
          (ot['employeeId'] ?? ot['employee_id'] ?? '').toString().trim();
      final emp = rawEmp.isNotEmpty
          ? empById[rawEmp.toLowerCase()]
          : (filterNorm.isNotEmpty ? filterEmp : null);
      if (emp != null && isCeoEmployeeRecord(emp)) continue;
      if (!matchesFilter(rawEmp, emp)) continue;

      final canonicalCode = (emp?['employeeId'] ??
              emp?['employee_id'] ??
              (rawEmp.isNotEmpty ? rawEmp : filterCode))
          .toString()
          .trim();
      if (canonicalCode.isEmpty) continue;
      final key = '${canonicalCode.toLowerCase()}|$dIso';

      if (isRejected) {
        rejectedOtReqKeys.add(key);
        continue;
      }

      if (!approvedOtReqByKey.containsKey(key)) {
        approvedOtReqByKey[key] = ot;
      }
      canonicalCodeByKey[key] = canonicalCode;
      dateIsoByKey[key] = dIso;
      empMetaByKey.putIfAbsent(
        key,
        () =>
            emp ??
            {
              'employeeId': canonicalCode,
              'name': (ot['employeeName'] ??
                      ot['employee_name'] ??
                      canonicalCode)
                  .toString(),
              'department': (ot['department'] ?? '').toString(),
            },
      );
    }

    // 3. Evaluate every (employee, date) with EXACT Web OT rules
    final allKeys = <String>{...attByKey.keys, ...approvedOtReqByKey.keys};
    final entries = <DailyOvertimeEntry>[];

    for (final key in allKeys) {
      final emp = empMetaByKey[key]!;
      final canonicalCode = canonicalCodeByKey[key]!;
      final dIso = dateIsoByKey[key]!;
      final rec = attByKey[key];
      final otReq = approvedOtReqByKey[key];

      final fallbackShiftHrs = resolveAssignedShiftHours(emp: emp, att: rec);
      final dateEligibility = resolveEligibility(
        employee: emp,
        departmentOtPolicies: departmentOtPolicies,
        employeeOtPolicies: employeeOtPolicies,
        overtimePolicy: overtimePolicy,
        dateIso: dIso,
        fallbackShiftHours: fallbackShiftHrs,
      );
      final isDateEligible = dateEligibility.isEligible && masterOtEnabled;
      if (!isDateEligible) continue;

      final paidWorkingMins = dateEligibility.paidWorkingMinutes > 0
          ? dateEligibility.paidWorkingMinutes
          : ((fallbackShiftHrs ?? 9.0) * 60).round();
      final workedMinutes = rec != null ? resolveWorkedMinutes(rec) : 0;
      final workHrs = workedMinutes > 0 ? _round2(workedMinutes / 60.0) : 0.0;

      double otHrs = 0.0;
      int? otMinutes;
      String status = 'Logged';
      String? rateTypeOverride;
      double? hourlyRateOverride;
      double? explicitOtAmount;

      if (otReq != null) {
        final reqMins = _num(
          otReq['approvedOtMinutes'] ??
              otReq['approved_ot_minutes'] ??
              otReq['otMinutes'] ??
              otReq['ot_minutes'],
        ).round();
        final reqApproved = _num(
          otReq['approvedOtHours'] ?? otReq['approved_ot_hours'],
        );
        if (reqMins > 0) {
          otMinutes = reqMins;
          otHrs = _round2(reqMins / 60.0);
        } else {
          otHrs = reqApproved > 0
              ? reqApproved
              : _firstPositive([
                  otReq['otHours'],
                  otReq['ot_hours'],
                  otReq['hours'],
                  otReq['requestedOtHours'],
                ]);
          otMinutes = (otHrs * 60).round();
        }
        status = (otReq['status'] ?? 'Approved').toString().trim();
        final rt =
            (otReq['rateType'] ?? otReq['multiplier'] ?? '').toString().trim();
        if (rt.isNotEmpty) rateTypeOverride = rt;
        final hr = _num(otReq['hourlyRate'] ?? otReq['hourly_rate']);
        if (hr > 0) hourlyRateOverride = hr;
        final ea = _num(
          otReq['otAmount'] ??
              otReq['ot_amount'] ??
              otReq['calculatedAmount'] ??
              otReq['amount'],
        );
        if (ea > 0) explicitOtAmount = ea;
      } else if (rec != null && !rejectedOtReqKeys.contains(key)) {
        final attStatusLow =
            (rec['status'] ?? '').toString().trim().toLowerCase();
        if (attStatusLow == 'absent' ||
            attStatusLow == 'on leave' ||
            attStatusLow == 'holiday' ||
            attStatusLow == 'week off' ||
            attStatusLow == 'weekoff') {
          continue;
        }
        final recOtApprovalStatus =
            (rec['otApprovalStatus'] ?? rec['ot_approval_status'] ?? '')
                .toString()
                .trim();
        final recOtStatus =
            (rec['otStatus'] ?? rec['ot_status'] ?? '').toString().trim();
        final isRejected = recOtApprovalStatus.toLowerCase() == 'rejected' ||
            recOtStatus.toLowerCase() == 'rejected';
        if (!isRejected) {
          final approvedExplicit =
              _num(rec['approvedOtHours'] ?? rec['approved_ot_hours']);
          final enforceCap = overtimePolicy?['enforceDailyOtCap'] == true;
          final maxCap = dateEligibility.maxDailyOt > 0
              ? dateEligibility.maxDailyOt
              : _num(overtimePolicy?['maximumDailyOtHours']);
          if (approvedExplicit > 0) {
            otHrs = approvedExplicit;
            otMinutes = (approvedExplicit * 60).round();
          } else {
            final dailyOt = calculateDailyOvertimeFromWorkedMinutes(
              workedMinutes: workedMinutes,
              paidWorkingMinutes: paidWorkingMins,
              eligibilityMinutes: dateEligibility.otEligibleAfterMinutes,
              roundToNearest30Minutes: dateEligibility.roundOtToNearest30Mins,
              otEligible: true,
              enforceDailyOtCap: enforceCap,
              maxDailyOtHours: maxCap > 0 ? maxCap : null,
            );
            otHrs = dailyOt.otHours;
            otMinutes = dailyOt.otMinutes;
          }
          final cleanOtStatus =
              recOtStatus.isNotEmpty && recOtStatus.toLowerCase() != 'none'
                  ? recOtStatus
                  : '';
          final cleanApprovalStatus = recOtApprovalStatus.isNotEmpty &&
                  recOtApprovalStatus.toLowerCase() != 'none'
              ? recOtApprovalStatus
              : '';
          status = cleanOtStatus.isNotEmpty
              ? cleanOtStatus
              : (cleanApprovalStatus.isNotEmpty
                  ? cleanApprovalStatus
                  : 'Logged');
        }
      }

      otHrs = _round2(otHrs);
      if ((otMinutes ?? 0) <= 0 && otHrs <= 0) continue;

      final calc = calculateAmount(
        employee: emp,
        eligibility: dateEligibility,
        otHours: otHrs,
        otMinutes: otMinutes,
        month: safeMonth,
        year: year,
        payrollConfig: payrollConfig,
        overtimePolicy: overtimePolicy,
        rateTypeOverride: rateTypeOverride,
        fixedHourlyRateOverride: hourlyRateOverride,
        explicitOtAmount: explicitOtAmount,
      );

      final empName = _firstNonEmpty([
        emp['name'],
        [
          emp['firstName'] ?? emp['first_name'],
          emp['lastName'] ?? emp['last_name']
        ]
            .where((p) => p != null && p.toString().trim().isNotEmpty)
            .join(' '),
        canonicalCode,
      ]);

      final checkIn = (rec?['check_in'] ??
              rec?['checkIn'] ??
              otReq?['checkIn'] ??
              '')
          .toString()
          .trim();
      final checkOut = (rec?['check_out'] ??
              rec?['checkOut'] ??
              otReq?['checkOut'] ??
              '')
          .toString()
          .trim();

      entries.add(
        DailyOvertimeEntry(
          dateIso: dIso,
          employeeId: canonicalCode,
          employeeName: empName,
          department: dateEligibility.resolvedDepartment == 'General'
              ? (emp['department'] ?? '').toString().trim()
              : dateEligibility.resolvedDepartment,
          designation: (emp['designation'] ?? '').toString().trim(),
          checkIn: checkIn,
          checkOut: checkOut,
          workingHours: _round2(workHrs),
          otHours: otHrs,
          otMinutes: otMinutes ?? (otHrs * 60).round(),
          workedMinutes: workedMinutes,
          paidWorkingMinutes: paidWorkingMins,
          status: status,
          showAmount: true,
          amount: calc.overtimeAmount,
          hourlyRate: calc.effectiveHourlyRate,
          multiplierLabel:
              rateTypeOverride ?? dateEligibility.defaultMultiplier,
          policySource: dateEligibility.source,
          formulaDescription: calc.formulaDescription,
        ),
      );
    }

    entries.sort((a, b) {
      final cmp = b.dateIso.compareTo(a.dateIso);
      if (cmp != 0) return cmp;
      return a.employeeId.compareTo(b.employeeId);
    });
    return entries;
  }

  /// Computes strictly APPROVED monthly Payroll OT totals per employee matching
  /// Web `policyEngine.ts:1993-2146` (`calculateEmployeePayroll`).
  ///
  /// IMPORTANT:
  /// - Payroll Gross Salary / ESIC / Net Salary ONLY includes:
  ///   1) `Approved`, `Partially Approved`, or `Paid` Overtime Requests, AND
  ///   2) Attendance records explicitly marked `otApprovalStatus == 'Approved'`
  ///      (or `ot_status == 'Approved'`) with `approvedOtHours > 0`.
  /// - Unapproved raw attendance overtime is NEVER injected into Payroll Gross/Net
  ///   (matching live Web Payroll 100%).
  static Map<String, ApprovedPayrollOtSummary> calculateApprovedPayrollOtTotals({
    required int month,
    required int year,
    required List<Map<String, dynamic>> employees,
    required List<Map<String, dynamic>> attendanceRecords,
    required List<Map<String, dynamic>> overtimeRecords,
    List<Map<String, dynamic>> departmentOtPolicies = const [],
    List<Map<String, dynamic>> employeeOtPolicies = const [],
    Map<String, dynamic>? overtimePolicy,
    Map<String, dynamic>? payrollConfig,
    bool includePaidRequests = true,
  }) {
    final safeMonth = month.clamp(1, 12);
    final monthPrefix = '$year-${safeMonth.toString().padLeft(2, '0')}';
    final masterOtEnabled =
        overtimePolicy == null || _parseBool(overtimePolicy['enabled'], true);

    final empById = <String, Map<String, dynamic>>{};
    final inactiveEmpKeys = <String>{};
    for (final emp in employees) {
      if (isCeoEmployeeRecord(emp)) continue;
      final code = (emp['employeeId'] ?? emp['employee_id'] ?? '')
          .toString()
          .trim()
          .toLowerCase();
      final uuid = (emp['id'] ?? '').toString().trim().toLowerCase();
      final stLow =
          (emp['status'] ?? emp['account_status'] ?? '').toString().trim().toLowerCase();
      final isInactive = stLow.isNotEmpty && stLow != 'active';
      if (isInactive) {
        if (code.isNotEmpty) inactiveEmpKeys.add(code);
        if (uuid.isNotEmpty) inactiveEmpKeys.add(uuid);
      }
      if (code.isNotEmpty) empById[code] = emp;
      if (uuid.isNotEmpty) empById[uuid] = emp;
    }

    final seenEmpDates = <String>{};
    final minsByEmp = <String, int>{};
    final amtByEmp = <String, double>{};
    final eligByEmp = <String, bool>{};

    // 1. Approved / Partially Approved / Paid overtime requests
    for (final ot in overtimeRecords) {
      final stLow = (ot['status'] ?? '').toString().trim().toLowerCase();
      final isApproved = stLow == 'approved' ||
          stLow == 'partially approved' ||
          (includePaidRequests && stLow == 'paid');
      if (!isApproved) continue;
      if (!includePaidRequests) {
        final pSt = (ot['payrollStatus'] ?? ot['payroll_status'] ?? '')
            .toString()
            .trim()
            .toLowerCase();
        if (pSt == 'paid' || pSt == 'included') continue;
      }

      final dIso =
          _normalizeIsoDate(ot['date'] ?? ot['overtimeDate'] ?? ot['ot_date']);
      if (dIso == null) continue;
      final isBackdated = ot['isBackdatedArrear'] == true;
      final targetMonth = _parseMonthNumber(ot['targetPayrollMonth']);
      final targetYear = int.tryParse('${ot['targetPayrollYear'] ?? ''}');
      final matchesPeriod = (isBackdated &&
              targetMonth == safeMonth &&
              targetYear == year) ||
          dIso.startsWith(monthPrefix);
      if (!matchesPeriod) continue;

      final rawEmp =
          (ot['employeeId'] ?? ot['employee_id'] ?? '').toString().trim();
      final emp = rawEmp.isNotEmpty ? empById[rawEmp.toLowerCase()] : null;
      if (emp != null && isCeoEmployeeRecord(emp)) continue;
      final empObj = emp ??
          {
            'employeeId': rawEmp,
            'department': (ot['department'] ?? '').toString(),
          };
      if (isCeoEmployeeRecord(empObj)) continue;

      final canonicalCode = (emp?['employeeId'] ??
              emp?['employee_id'] ??
              rawEmp)
          .toString()
          .trim()
          .toLowerCase();
      if (canonicalCode.isEmpty) continue;

      final dedupKey = '$canonicalCode|$dIso';
      if (seenEmpDates.contains(dedupKey)) continue;

      final dateElig = resolveEligibility(
        employee: empObj,
        departmentOtPolicies: departmentOtPolicies,
        employeeOtPolicies: employeeOtPolicies,
        overtimePolicy: overtimePolicy,
        dateIso: dIso,
      );
      if (!dateElig.isEligible || !masterOtEnabled) continue;

      final reqMins = _num(
        ot['approvedOtMinutes'] ??
            ot['approved_ot_minutes'] ??
            ot['otMinutes'] ??
            ot['ot_minutes'],
      ).round();
      final reqHrs = _firstPositive([
        ot['approvedOtHours'],
        ot['approved_ot_hours'],
        ot['otHours'],
        ot['ot_hours'],
        ot['hours'],
        ot['requestedOtHours'],
      ]);
      final effectiveMins = reqMins > 0 ? reqMins : (reqHrs * 60).round();
      if (effectiveMins <= 0 && reqHrs <= 0) continue;

      seenEmpDates.add(dedupKey);
      final rt = (ot['rateType'] ?? ot['multiplier'] ?? '').toString().trim();
      final hr = _num(ot['hourlyRate'] ?? ot['hourly_rate']);
      final ea = _num(
        ot['otAmount'] ??
            ot['ot_amount'] ??
            ot['calculatedAmount'] ??
            ot['amount'],
      );
      final calc = calculateAmount(
        employee: empObj,
        eligibility: dateElig,
        otHours: effectiveMins > 0 ? effectiveMins / 60.0 : reqHrs,
        otMinutes: effectiveMins > 0 ? effectiveMins : null,
        month: safeMonth,
        year: year,
        payrollConfig: payrollConfig,
        overtimePolicy: overtimePolicy,
        rateTypeOverride: rt.isNotEmpty ? rt : null,
        fixedHourlyRateOverride: hr > 0 ? hr : null,
        explicitOtAmount: ea > 0 ? ea : null,
      );

      minsByEmp[canonicalCode] = (minsByEmp[canonicalCode] ?? 0) + effectiveMins;
      amtByEmp[canonicalCode] =
          _round2((amtByEmp[canonicalCode] ?? 0) + calc.overtimeAmount);
      eligByEmp[canonicalCode] = true;
    }

    // 2. Attendance records explicitly marked Approved with approvedOtHours > 0
    for (final att in attendanceRecords) {
      final dIso =
          _normalizeIsoDate(att['shiftDate'] ?? att['shift_date'] ?? att['date']);
      if (dIso == null || !dIso.startsWith(monthPrefix)) continue;

      final attApproval = (att['otApprovalStatus'] ??
              att['ot_approval_status'] ??
              att['otStatus'] ??
              att['ot_status'] ??
              '')
          .toString()
          .trim()
          .toLowerCase();
      if (attApproval != 'approved') continue;

      final attMins = _num(
        att['approvedOtMinutes'] ??
            att['approved_ot_minutes'] ??
            att['otMinutes'] ??
            att['ot_minutes'],
      ).round();
      final attHrs = _firstPositive([
        att['approvedOtHours'],
        att['approved_ot_hours'],
        att['overtimeHours'],
        att['overtime_hours'],
      ]);
      final effectiveMins = attMins > 0 ? attMins : (attHrs * 60).round();
      if (effectiveMins <= 0 && attHrs <= 0) continue;

      final rawEmp =
          (att['employee_id'] ?? att['employeeId'] ?? '').toString().trim();
      final emp = rawEmp.isNotEmpty ? empById[rawEmp.toLowerCase()] : null;
      if (emp != null && isCeoEmployeeRecord(emp)) continue;
      final empObj = emp ??
          {
            'employeeId': rawEmp,
            'department': (att['department'] ?? '').toString(),
          };
      if (isCeoEmployeeRecord(empObj)) continue;

      final canonicalCode = (emp?['employeeId'] ??
              emp?['employee_id'] ??
              rawEmp)
          .toString()
          .trim()
          .toLowerCase();
      if (canonicalCode.isEmpty) continue;

      final dedupKey = '$canonicalCode|$dIso';
      if (seenEmpDates.contains(dedupKey)) continue;

      final dateElig = resolveEligibility(
        employee: empObj,
        departmentOtPolicies: departmentOtPolicies,
        employeeOtPolicies: employeeOtPolicies,
        overtimePolicy: overtimePolicy,
        dateIso: dIso,
      );
      if (!dateElig.isEligible || !masterOtEnabled) continue;

      seenEmpDates.add(dedupKey);
      final calc = calculateAmount(
        employee: empObj,
        eligibility: dateElig,
        otHours: effectiveMins > 0 ? effectiveMins / 60.0 : attHrs,
        otMinutes: effectiveMins > 0 ? effectiveMins : null,
        month: safeMonth,
        year: year,
        payrollConfig: payrollConfig,
        overtimePolicy: overtimePolicy,
      );
      minsByEmp[canonicalCode] = (minsByEmp[canonicalCode] ?? 0) + effectiveMins;
      amtByEmp[canonicalCode] =
          _round2((amtByEmp[canonicalCode] ?? 0) + calc.overtimeAmount);
      eligByEmp[canonicalCode] = true;
    }

    final result = <String, ApprovedPayrollOtSummary>{};
    for (final code in minsByEmp.keys) {
      final mins = minsByEmp[code] ?? 0;
      final hrs = _round2(mins / 60.0);
      final amt = _round2(amtByEmp[code] ?? 0);
      final rate = hrs > 0 ? _round2(amt / hrs) : 0.0;
      result[code] = ApprovedPayrollOtSummary(
        hours: hrs,
        minutes: mins,
        amount: amt,
        rate: rate,
        isEligible: eligByEmp[code] ?? true,
      );
    }
    return result;
  }

  /// Evaluates a single attendance record with full Web OT Policy rules,
  /// mirroring Web `FaceAttendance.tsx` (`getRecordDailyOt` +
  /// `formatRecordWorkingAndOtDurations`).
  ///
  /// Used by Attendance (Today's Punch) and Attendance Log (List & Detail)
  /// so raw stale PostgreSQL `calculated_ot_hours` is NEVER shown to ineligible
  /// employees or unrounded/stale on Manual Punches.
  static SingleRecordOtResult calculateSingleRecordOt({
    required Map<String, dynamic> record,
    required Map<String, dynamic> employee,
    List<Map<String, dynamic>> departmentOtPolicies = const [],
    List<Map<String, dynamic>> employeeOtPolicies = const [],
    Map<String, dynamic>? overtimePolicy,
    Map<String, dynamic>? payrollConfig,
    List<Map<String, dynamic>> overtimeRecords = const [],
    double? fallbackShiftHours,
  }) {
    final workedMinutes = resolveWorkedMinutes(record);
    final workingHours =
        workedMinutes > 0 ? _round2(workedMinutes / 60.0) : 0.0;

    if (isCeoEmployeeRecord(employee)) {
      return SingleRecordOtResult(
        isEligible: false,
        isCeo: true,
        eligibilityReason: 'CEO / Company Owner is exempt from overtime',
        workedMinutes: workedMinutes,
        workingHours: workingHours,
        otMinutes: 0,
        otHours: 0,
        otAmount: 0,
        hourlyRate: 0,
        status: 'Exempt',
      );
    }

    final dIso = _normalizeIsoDate(
      record['shiftDate'] ?? record['shift_date'] ?? record['date'],
    );
    final now = istNow();
    final refMonth = (dIso != null && dIso.length >= 7)
        ? (int.tryParse(dIso.substring(5, 7)) ?? now.month)
        : now.month;
    final refYear = (dIso != null && dIso.length >= 4)
        ? (int.tryParse(dIso.substring(0, 4)) ?? now.year)
        : now.year;

    final masterEnabled =
        overtimePolicy == null || _parseBool(overtimePolicy['enabled'], true);
    final elig = resolveEligibility(
      employee: employee,
      departmentOtPolicies: departmentOtPolicies,
      employeeOtPolicies: employeeOtPolicies,
      overtimePolicy: overtimePolicy,
      dateIso: dIso,
      fallbackShiftHours: fallbackShiftHours,
    );
    final isEligible = masterEnabled && elig.isEligible;

    if (!isEligible) {
      return SingleRecordOtResult(
        isEligible: false,
        isCeo: false,
        eligibilityReason: elig.reason,
        workedMinutes: workedMinutes,
        workingHours: workingHours,
        otMinutes: 0,
        otHours: 0,
        otAmount: 0,
        hourlyRate: 0,
        status: 'Not Eligible',
      );
    }

    final attStatusLow =
        (record['status'] ?? '').toString().trim().toLowerCase();
    if (attStatusLow == 'absent' ||
        attStatusLow == 'on leave' ||
        attStatusLow == 'holiday' ||
        attStatusLow == 'week off' ||
        attStatusLow == 'weekoff') {
      return SingleRecordOtResult(
        isEligible: true,
        isCeo: false,
        eligibilityReason: elig.reason,
        workedMinutes: workedMinutes,
        workingHours: workingHours,
        otMinutes: 0,
        otHours: 0,
        otAmount: 0,
        hourlyRate: 0,
        status: 'None',
      );
    }

    final recOtStatus =
        (record['otStatus'] ?? record['ot_status'] ?? '').toString().trim();
    final recOtApproval =
        (record['otApprovalStatus'] ?? record['ot_approval_status'] ?? '')
            .toString()
            .trim();
    if (recOtStatus.toLowerCase() == 'rejected' ||
        recOtApproval.toLowerCase() == 'rejected') {
      return SingleRecordOtResult(
        isEligible: true,
        isCeo: false,
        eligibilityReason: elig.reason,
        workedMinutes: workedMinutes,
        workingHours: workingHours,
        otMinutes: 0,
        otHours: 0,
        otAmount: 0,
        hourlyRate: 0,
        status: 'Rejected',
      );
    }

    // Check matching approved or rejected overtime request for this employee & date
    final empCode = (employee['employeeId'] ?? employee['employee_id'] ?? '')
        .toString()
        .trim()
        .toLowerCase();
    final empUuid = (employee['id'] ?? '').toString().trim().toLowerCase();
    Map<String, dynamic>? matchedApprovedReq;
    var hasRejectedReq = false;
    if (dIso != null && overtimeRecords.isNotEmpty) {
      for (final ot in overtimeRecords) {
        final otDate =
            _normalizeIsoDate(ot['date'] ?? ot['overtimeDate'] ?? ot['ot_date']);
        if (otDate != dIso) continue;
        final otEmp =
            (ot['employeeId'] ?? ot['employee_id'] ?? '').toString().trim().toLowerCase();
        final matchesEmp = (empCode.isNotEmpty && otEmp == empCode) ||
            (empUuid.isNotEmpty && otEmp == empUuid);
        if (!matchesEmp) continue;
        final stLow = (ot['status'] ?? '').toString().trim().toLowerCase();
        if (stLow == 'approved' || stLow == 'partially approved' || stLow == 'paid') {
          matchedApprovedReq = ot;
          break;
        }
        if (stLow == 'rejected') {
          hasRejectedReq = true;
        }
      }
    }

    if (matchedApprovedReq == null && hasRejectedReq) {
      return SingleRecordOtResult(
        isEligible: true,
        isCeo: false,
        eligibilityReason: elig.reason,
        workedMinutes: workedMinutes,
        workingHours: workingHours,
        otMinutes: 0,
        otHours: 0,
        otAmount: 0,
        hourlyRate: 0,
        status: 'Rejected',
      );
    }

    var otMinutes = 0;
    var otHours = 0.0;
    var status = 'Logged';
    String? rateTypeOverride;
    double? hourlyRateOverride;
    double? explicitAmount;

    if (matchedApprovedReq != null) {
      final reqMins = _num(
        matchedApprovedReq['approvedOtMinutes'] ??
            matchedApprovedReq['approved_ot_minutes'] ??
            matchedApprovedReq['otMinutes'] ??
            matchedApprovedReq['ot_minutes'],
      ).round();
      final reqHrs = _firstPositive([
        matchedApprovedReq['approvedOtHours'],
        matchedApprovedReq['approved_ot_hours'],
        matchedApprovedReq['otHours'],
        matchedApprovedReq['ot_hours'],
        matchedApprovedReq['hours'],
        matchedApprovedReq['requestedOtHours'],
      ]);
      otMinutes = reqMins > 0 ? reqMins : (reqHrs * 60).round();
      otHours = _round2(otMinutes / 60.0);
      status = (matchedApprovedReq['status'] ?? 'Approved').toString().trim();
      final rt =
          (matchedApprovedReq['rateType'] ?? matchedApprovedReq['multiplier'] ?? '')
              .toString()
              .trim();
      if (rt.isNotEmpty) rateTypeOverride = rt;
      final hr =
          _num(matchedApprovedReq['hourlyRate'] ?? matchedApprovedReq['hourly_rate']);
      if (hr > 0) hourlyRateOverride = hr;
      final ea = _num(
        matchedApprovedReq['otAmount'] ??
            matchedApprovedReq['ot_amount'] ??
            matchedApprovedReq['calculatedAmount'] ??
            matchedApprovedReq['amount'],
      );
      if (ea > 0) explicitAmount = ea;
    } else {
      final approvedExplicit =
          _num(record['approvedOtHours'] ?? record['approved_ot_hours']);
      if (approvedExplicit > 0) {
        otHours = _round2(approvedExplicit);
        otMinutes = (approvedExplicit * 60).round();
        status = 'Approved';
      } else if (workedMinutes > 0) {
        final enforceCap = overtimePolicy?['enforceDailyOtCap'] == true;
        final maxCap = elig.maxDailyOt > 0
            ? elig.maxDailyOt
            : _num(overtimePolicy?['maximumDailyOtHours']);
        final daily = calculateDailyOvertimeFromWorkedMinutes(
          workedMinutes: workedMinutes,
          paidWorkingMinutes: elig.paidWorkingMinutes,
          eligibilityMinutes: elig.otEligibleAfterMinutes,
          roundToNearest30Minutes: elig.roundOtToNearest30Mins,
          otEligible: true,
          enforceDailyOtCap: enforceCap,
          maxDailyOtHours: maxCap > 0 ? maxCap : null,
        );
        otMinutes = daily.otMinutes;
        otHours = daily.otHours;
      }
    }

    if (otMinutes <= 0) {
      return SingleRecordOtResult(
        isEligible: true,
        isCeo: false,
        eligibilityReason: elig.reason,
        workedMinutes: workedMinutes,
        workingHours: workingHours,
        otMinutes: 0,
        otHours: 0,
        otAmount: 0,
        hourlyRate: 0,
        status: 'None',
      );
    }

    final calc = calculateAmount(
      employee: employee,
      eligibility: elig,
      otHours: otHours,
      otMinutes: otMinutes,
      month: refMonth,
      year: refYear,
      payrollConfig: payrollConfig,
      overtimePolicy: overtimePolicy,
      rateTypeOverride: rateTypeOverride,
      fixedHourlyRateOverride: hourlyRateOverride,
      explicitOtAmount: explicitAmount,
    );

    return SingleRecordOtResult(
      isEligible: true,
      isCeo: false,
      eligibilityReason: elig.reason,
      workedMinutes: workedMinutes,
      workingHours: workingHours,
      otMinutes: otMinutes,
      otHours: otHours,
      otAmount: calc.overtimeAmount,
      hourlyRate: calc.effectiveHourlyRate,
      status: status,
    );
  }

  static bool _hasPunchTime(String raw) {
    final s = raw.trim();
    if (s.isEmpty) return false;
    final low = s.toLowerCase();
    return s != '--:--' &&
        s != '—' &&
        s != '-' &&
        !low.contains('progress') &&
        !low.contains('missed') &&
        !low.contains('none');
  }

  /// Computes elapsed minutes strictly mirroring Web `HRMSContext.tsx:dbTimestampToLocalHHMM`
  /// + `AttendanceReportsView.tsx:getRecordWorkingDuration`:
  /// - Truncates ISO TIMESTAMPTZ timestamps to IST (`Asia/Kolkata`) wall-clock `HH:MM`
  ///   (minute precision, stripping seconds) before taking `out - in`, so Face Scan
  ///   records produce the EXACT same worked minutes and OT minutes as Web!
  /// - Supports overnight shifts across midnight up to 18 hours.
  static int? _computeElapsedMinutes(String checkInRaw, String checkOutRaw) {
    // 1. ISO / full datetime timestamps -> convert to IST HH:MM (seconds stripped)
    final inDt = DateTime.tryParse(checkInRaw);
    final outDt = DateTime.tryParse(checkOutRaw);
    if (inDt != null && outDt != null) {
      final inIst = inDt.toUtc().add(const Duration(hours: 5, minutes: 30));
      final outIst = outDt.toUtc().add(const Duration(hours: 5, minutes: 30));
      final inMinUtc = DateTime.utc(
          inIst.year, inIst.month, inIst.day, inIst.hour, inIst.minute);
      final outMinUtc = DateTime.utc(
          outIst.year, outIst.month, outIst.day, outIst.hour, outIst.minute);
      var diffMins = outMinUtc.difference(inMinUtc).inMinutes;
      if (diffMins < 0) {
        final rolled = diffMins + 24 * 60;
        if (rolled > 0 && rolled <= 18 * 60) {
          diffMins = rolled;
        } else {
          return null;
        }
      }
      return diffMins;
    }

    // 2. Parse wall-clock time strings ("09:30 AM", "19:25", "10:08:10")
    final inMins = _parseWallClockMinutes(checkInRaw);
    final outMins = _parseWallClockMinutes(checkOutRaw);
    if (inMins == null || outMins == null) return null;
    var diff = outMins - inMins;
    if (diff < 0) diff += 24 * 60;
    return diff;
  }

  static int? _parseWallClockMinutes(String raw) {
    final clean = raw.trim().replaceAll('.', ':');
    final dt = DateTime.tryParse(clean);
    if (dt != null) {
      final ist = dt.toUtc().add(const Duration(hours: 5, minutes: 30));
      return ist.hour * 60 + ist.minute;
    }
    final m = RegExp(
      r'^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM|A|P)?$',
      caseSensitive: false,
    ).firstMatch(clean);
    if (m == null) return null;
    var h = int.tryParse(m.group(1)!) ?? -1;
    final min = int.tryParse(m.group(2)!) ?? -1;
    final mer = m.group(4)?.toUpperCase();
    if (h < 0 || min < 0 || min > 59) return null;
    if (mer != null) {
      if (h < 1 || h > 12) return null;
      final isPm = mer.startsWith('P');
      if (isPm && h < 12) h += 12;
      if (!isPm && h == 12) h = 0;
    } else if (h > 23) {
      return null;
    }
    return h * 60 + min;
  }

  static int? _parseMonthNumber(dynamic raw) {
    if (raw is int && raw >= 1 && raw <= 12) return raw;
    final s = (raw ?? '').toString().trim();
    if (s.isEmpty) return null;
    final n = int.tryParse(s);
    if (n != null && n >= 1 && n <= 12) return n;
    final low = s.toLowerCase();
    const aliases = [
      'jan',
      'feb',
      'mar',
      'apr',
      'may',
      'jun',
      'jul',
      'aug',
      'sep',
      'oct',
      'nov',
      'dec',
    ];
    for (var i = 0; i < aliases.length; i++) {
      if (low.startsWith(aliases[i])) return i + 1;
    }
    return null;
  }

  static bool _isPolicyEffectiveOnDate(
      Map<String, dynamic> policy, String? dateIso) {
    final status = (policy['status'] ?? '').toString().trim().toLowerCase();
    if (status == 'inactive' || status == 'disabled' || status == 'archived') {
      return false;
    }
    if (dateIso == null || dateIso.isEmpty) return true;
    final from = _normalizeIsoDate(policy['effectiveFrom']);
    final to = _normalizeIsoDate(policy['effectiveTo']);
    if (from != null && dateIso.compareTo(from) < 0) return false;
    if (to != null && dateIso.compareTo(to) > 0) return false;
    return true;
  }

  static double _resolveDivisor({
    required int calendarDays,
    required String divisorMode,
    Map<String, dynamic>? payrollConfig,
  }) {
    if (divisorMode == 'CALENDAR_DAYS' || divisorMode == 'ACTUAL_DAYS') {
      return calendarDays.toDouble();
    }
    if (divisorMode == 'FIXED_30') return 30.0;
    if (divisorMode == 'FIXED_26') return 26.0;
    final cfgMode =
        (payrollConfig?['salaryDivisorMode'] ?? '').toString().trim().toUpperCase();
    if (cfgMode == 'CALENDAR_DAYS' || cfgMode == 'ACTUAL_DAYS') {
      return calendarDays.toDouble();
    }
    if (cfgMode == 'FIXED_30') return 30.0;
    final std = _num(payrollConfig?['standardWorkingDaysPerMonth']);
    if (std > 0) return std;
    return calendarDays.toDouble();
  }

  static double _parseMultiplier(String raw) {
    final clean = raw.trim().toLowerCase();
    final direct = double.tryParse(clean);
    if (direct != null && direct > 0) return direct;
    if (clean.contains('2x') || clean.startsWith('2')) return 2.0;
    if (clean.contains('1.5')) return 1.5;
    final m = RegExp(r'(\d+(?:\.\d+)?)x').firstMatch(clean);
    if (m != null) {
      final v = double.tryParse(m.group(1)!);
      if (v != null && v > 0) return v;
    }
    return 1.0;
  }

  static bool _parseBool(dynamic value, bool fallback) {
    if (value is bool) return value;
    if (value is String) {
      final l = value.trim().toLowerCase();
      if (const {'yes', 'true', '1', 'on', 'enabled'}.contains(l)) return true;
      if (const {'no', 'false', '0', 'off', 'disabled'}.contains(l)) {
        return false;
      }
    }
    return fallback;
  }

  static String? _normalizeIsoDate(dynamic raw) {
    final s = (raw ?? '').toString().trim();
    if (s.isEmpty) return null;
    // Plain YYYY-MM-DD (no time offset)
    if (RegExp(r'^\d{4}-\d{2}-\d{2}$').hasMatch(s)) return s;
    // Full ISO timestamp with timezone offset (e.g. 2026-11-06T18:30:00.000Z)
    // Convert to Asia/Kolkata (+05:30) wall-clock date just like Web normalizeDateToISO.
    if (s.contains('T') &&
        (s.endsWith('Z') || RegExp(r'[+-]\d{2}:?\d{2}$').hasMatch(s))) {
      final parsed = DateTime.tryParse(s);
      if (parsed != null) {
        final ist = parsed.toUtc().add(const Duration(hours: 5, minutes: 30));
        return DateFormat('yyyy-MM-dd').format(ist);
      }
    }
    if (s.length >= 10 && RegExp(r'^\d{4}-\d{2}-\d{2}').hasMatch(s)) {
      return s.substring(0, 10);
    }
    final dmy = RegExp(r'^(\d{1,2})[/-](\d{1,2})[/-](\d{4})').firstMatch(s);
    if (dmy != null) {
      return '${dmy.group(3)}-${dmy.group(2)!.padLeft(2, '0')}-${dmy.group(1)!.padLeft(2, '0')}';
    }
    final dt = DateTime.tryParse(s);
    if (dt != null) return DateFormat('yyyy-MM-dd').format(dt);
    return null;
  }

  static double _num(dynamic v) {
    if (v is num) return v.toDouble();
    return double.tryParse('${v ?? ''}') ?? 0.0;
  }

  static double _firstPositive(List<dynamic> candidates) {
    for (final c in candidates) {
      final v = _num(c);
      if (v > 0) return v;
    }
    return 0.0;
  }

  static String _firstNonEmpty(List<dynamic> candidates) {
    for (final c in candidates) {
      if (c == null || c is Map || c is List) continue;
      final s = c.toString().trim();
      if (s.isNotEmpty) return s;
    }
    return '';
  }

  static double _round2(double v) => (v * 100).roundToDouble() / 100;
}
