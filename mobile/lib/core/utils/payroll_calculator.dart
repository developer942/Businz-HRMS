import 'package:intl/intl.dart';

import 'amount_in_words.dart';
import 'overtime_calculator.dart';
import 'statutory_formula_engine.dart';

/// Shared Calendar-Day Payroll Attendance & Salary Proration Calculator.
///
/// Mirrors Web HRMS (`frontend/src/services/attendanceCalculationEngine.ts` +
/// `frontend/src/services/policyEngine.ts` + `PayrollManagement.tsx`) so mobile
/// payroll cards and official payslips match Web payable days, LOP, CTC 40/35/20/5
/// component proration, and EPF/ESIC statutory deductions down to the rupee.
class PayrollCalculator {
  const PayrollCalculator._();

  /// Recalculates a payroll record from live attendance, leaves, holidays,
  /// policies, loans, and employee master data whenever the record is not
  /// locked as `Paid`.
  static Map<String, dynamic> recalculateRecord({
    required Map<String, dynamic> record,
    Map<String, dynamic>? employee,
    required List<Map<String, dynamic>> monthAttendance,
    required List<Map<String, dynamic>> approvedLeaves,
    required Set<String> holidayDates,
    required int month,
    required int year,
    Map<String, dynamic>? payrollConfig,
    List<Map<String, dynamic>>? attendancePolicies,
    List<Map<String, dynamic>>? loanRecords,
    List<Map<String, dynamic>>? shifts,
    List<Map<String, dynamic>>? shiftAssignments,
    List<Map<String, dynamic>>? sandwichPolicies,
    List<Map<String, dynamic>>? weeklySchedules,
    List<Map<String, dynamic>>? rewardRecords,
    List<Map<String, dynamic>>? statutorySettingsHistory,
    List<Map<String, dynamic>>? priorPayrollRecords,
    double? liveOvertimeHours,
    double? liveOvertimeAmount,
    bool preserveSavedLateWhenPolicyEmpty = false,
    DateTime? todayOverride,
  }) {
    final safeMonth = month.clamp(1, 12);
    final calendarDays = DateTime(year, safeMonth + 1, 0).day;
    final statusRaw = (record['status'] ?? 'Processed').toString().trim();
    final isLockedPaid = statusRaw.toLowerCase() == 'paid' ||
        record['isLocked'] == true ||
        record['locked'] == true;

    final empProfile = employee != null && employee['profile_data'] is Map
        ? Map<String, dynamic>.from(employee['profile_data'] as Map)
        : const <String, dynamic>{};
    final empSalaryRaw =
        empProfile['salaryDetails'] ?? empProfile['salary_details'];
    final empSalary = empSalaryRaw is Map
        ? Map<String, dynamic>.from(empSalaryRaw)
        : const <String, dynamic>{};
    final empBankRaw = empProfile['bankDetails'] ?? empProfile['bank_details'];
    final empBank = empBankRaw is Map
        ? Map<String, dynamic>.from(empBankRaw)
        : const <String, dynamic>{};

    String pickStr(List<dynamic> candidates) {
      for (final c in candidates) {
        if (c == null || c is Map || c is List) continue;
        final s = c.toString().trim();
        if (s.isNotEmpty) return s;
      }
      return '';
    }

    final joiningRaw = pickStr([
      employee?['joining_date'],
      employee?['joiningDate'],
      empProfile['joiningDate'],
      empProfile['joining_date'],
      empProfile['dateOfJoining'],
      record['joiningDate'],
      record['joining_date'],
    ]);
    final joiningIso = _normalizeIsoDate(joiningRaw);
    final exitIso = _normalizeIsoDate(
      employee?['exit_date'] ??
          employee?['exitDate'] ??
          empProfile['exitDate'] ??
          empProfile['relievingDate'] ??
          empProfile['lastWorkingDate'] ??
          empProfile['terminationDate'],
    );

    final embeddedBankName = pickStr([
      employee?['bank_name'],
      employee?['bankName'],
      empBank['bankName'],
      empBank['bank_name'],
      empProfile['bankName'],
      empProfile['bank_name'],
      record['bankName'],
    ]);
    final embeddedAccountNumber = pickStr([
      employee?['account_number'],
      employee?['accountNumber'],
      empBank['accountNumber'],
      empBank['account_number'],
      empProfile['accountNumber'],
      empProfile['account_number'],
      record['accountNumber'],
    ]);
    final embeddedIfsc = pickStr([
      employee?['ifsc_code'],
      employee?['ifscCode'],
      empBank['ifscCode'],
      empBank['ifsc_code'],
      empProfile['ifscCode'],
      empProfile['ifsc_code'],
      record['ifscCode'],
    ]);
    final embeddedPan = pickStr([
      employee?['pan_number'],
      employee?['panNumber'],
      empSalary['panNumber'],
      empSalary['pan_number'],
      empProfile['panNumber'],
      empProfile['pan_number'],
      record['panNumber'],
    ]);
    final embeddedUan = pickStr([
      employee?['uan_number'],
      employee?['uanNumber'],
      empSalary['uanNumber'],
      empSalary['uan_number'],
      empProfile['uanNumber'],
      empProfile['uan_number'],
      record['uanNumber'],
    ]);
    final embeddedEmpName = pickStr([
      record['employeeName'],
      employee?['name'],
      [employee?['first_name'], employee?['last_name']]
          .where((p) => p != null && p.toString().trim().isNotEmpty)
          .join(' '),
    ]);
    final embeddedDesignation = pickStr([
      employee?['designation'],
      empProfile['designation'],
      record['designation'],
    ]);
    final embeddedDepartment = pickStr([
      employee?['department'],
      record['department'],
      empProfile['department'],
    ]);

    final profileFields = <String, dynamic>{
      if (employee != null) '_hasEmbeddedProfile': true,
      if (embeddedEmpName.isNotEmpty) 'employeeName': embeddedEmpName,
      if (embeddedDesignation.isNotEmpty) 'designation': embeddedDesignation,
      if (embeddedDepartment.isNotEmpty) 'department': embeddedDepartment,
      if (joiningIso != null) 'joiningDate': joiningIso,
      if (embeddedBankName.isNotEmpty) 'bankName': embeddedBankName,
      if (embeddedAccountNumber.isNotEmpty)
        'accountNumber': embeddedAccountNumber,
      if (embeddedIfsc.isNotEmpty) 'ifscCode': embeddedIfsc,
      if (embeddedPan.isNotEmpty) 'panNumber': embeddedPan,
      if (embeddedUan.isNotEmpty) 'uanNumber': embeddedUan,
    };

    final withPf = _resolveWithPf(
      record: record,
      employee: employee,
      empProfile: empProfile,
      empSalary: empSalary,
      joiningIso: joiningIso,
      month: safeMonth,
      year: year,
    );

    // Resolve full monthly CTC matching Web HRMSContext.tsx:1661-1665 &
    // policyEngine.ts:1651 strictly before proration:
    //   1) Explicit employee monthlyCtc / gross_salary
    //   2) Employee basic_salary / 0.40 (Web stores 40% Basic in employees.basic_salary)
    //   3) Explicit monthlyCtc / ctc / monthlySalary on the payroll record
    //   4) Fallback to existingGross or existingBasic / 0.40
    final empExplicitCtc = _firstPositive([
      empSalary['monthlyCtc'],
      empSalary['monthly_ctc'],
      empProfile['monthlyCtc'],
      empProfile['monthly_ctc'],
      employee?['monthlyCtc'],
      employee?['monthly_ctc'],
      employee?['gross_salary'],
      empProfile['grossSalary'],
    ]);
    final empBasic = _firstPositive([
      employee?['basic_salary'],
      employee?['basicSalary'],
      empSalary['basicSalary'],
      empSalary['basic_salary'],
      empProfile['basicSalary'],
      empProfile['basic_salary'],
    ]);
    final recordExplicitCtc = _firstPositive([
      record['monthlyCtc'],
      record['ctc'],
      record['monthlySalary'],
    ]);
    final existingGross = _num(record['grossSalary'] ?? record['gross_salary']);
    final existingBasic = _num(record['basicSalary'] ?? record['basic_salary']);

    double monthlyCtc = empExplicitCtc;
    if (monthlyCtc <= 0 && empBasic > 0) {
      // In Web PostgreSQL `employees.basic_salary`, Basic is 40% of Monthly CTC
      // (HRMSContext.tsx:1664: `c > 0 ? c : (b > 0 ? Math.round(b / 0.4) : 0)`).
      // Guard: if a legacy row or caller stored full CTC directly in `basic_salary`
      // (at least 75% of existingGross or within 15% of explicit record CTC),
      // avoid inflating it 2.5x.
      final looksLikeFullCtc = (recordExplicitCtc > 0 &&
              (empBasic - recordExplicitCtc).abs() <=
                  recordExplicitCtc * 0.15) ||
          (existingGross > 0 && empBasic >= existingGross * 0.75);
      monthlyCtc =
          looksLikeFullCtc ? empBasic : (empBasic / 0.40).roundToDouble();
    }
    if (monthlyCtc <= 0 && recordExplicitCtc > 0) {
      monthlyCtc = recordExplicitCtc;
    }
    if (monthlyCtc <= 0) {
      if (existingGross > 0) {
        monthlyCtc = existingGross;
      } else if (existingBasic > 0) {
        monthlyCtc = (existingBasic / 0.40).roundToDouble();
      }
    }

    // If locked Paid or no live attendance exists for this month at all, enrich
    // breakdowns cleanly without altering locked payout numbers.
    if (isLockedPaid || (monthAttendance.isEmpty && approvedLeaves.isEmpty)) {
      return _attachFormattedBreakdowns(
        record: {...record, ...profileFields},
        calendarDays: calendarDays,
        monthlyCtc: monthlyCtc > 0 ? monthlyCtc : existingGross,
        withPf: withPf,
      );
    }

    final monthPad = safeMonth.toString().padLeft(2, '0');
    final monthStartStr = '$year-$monthPad-01';
    final monthEndStr =
        '$year-$monthPad-${calendarDays.toString().padLeft(2, '0')}';

    final empCode = (record['employeeId'] ??
            record['employee_id'] ??
            employee?['employeeId'] ??
            employee?['employee_id'] ??
            '')
        .toString()
        .trim()
        .toLowerCase();
    final empUuid = (employee?['id'] ?? record['employeeDbId'] ?? '')
        .toString()
        .trim()
        .toLowerCase();
    final empName = (record['employeeName'] ?? employee?['name'] ?? '')
        .toString()
        .trim()
        .toLowerCase();

    bool matchesEmp(dynamic rawId, dynamic rawName) {
      final idNorm = (rawId ?? '').toString().trim().toLowerCase();
      final nameNorm = (rawName ?? '').toString().trim().toLowerCase();
      if (idNorm.isNotEmpty &&
          ((empCode.isNotEmpty && idNorm == empCode) ||
              (empUuid.isNotEmpty && idNorm == empUuid))) {
        return true;
      }
      if (nameNorm.isNotEmpty && empName.isNotEmpty && nameNorm == empName) {
        return true;
      }
      return false;
    }

    // Determine cutoff date (today IST / local or max attendance date in month)
    String maxMonthAttDate = '';
    final empAttByDate = <String, Map<String, dynamic>>{};
    for (final rec in monthAttendance) {
      final dIso = _normalizeIsoDate(
          rec['date'] ?? rec['shift_date'] ?? rec['shiftDate']);
      if (dIso == null ||
          dIso.compareTo(monthStartStr) < 0 ||
          dIso.compareTo(monthEndStr) > 0) {
        continue;
      }
      if (dIso.compareTo(maxMonthAttDate) > 0) {
        maxMonthAttDate = dIso;
      }
      if (!matchesEmp(rec['employee_id'] ?? rec['employeeId'],
          rec['employee_name'] ?? rec['employeeName'])) {
        continue;
      }
      final existing = empAttByDate[dIso];
      if (existing == null) {
        empAttByDate[dIso] = rec;
      } else {
        int scoreRec(Map<String, dynamic> r) {
          var s = 0;
          if (r['is_corrected'] == true || r['isCorrected'] == true) s += 1000;
          s += (_num(r['correction_version'] ?? r['correctionVersion'])
                  .toInt()) *
              100;
          final m = '${r['method'] ?? ''} ${r['notes'] ?? ''}'.toLowerCase();
          if (m.contains('manual') || m.contains('correction')) s += 50;
          if (_hasCompletedOut(r['check_out'] ?? r['checkOut'])) s += 10;
          if (_num(r['late_duration_minutes'] ?? r['lateDurationMinutes']) == 0)
            s += 5;
          return s;
        }

        final sNew = scoreRec(rec);
        final sOld = scoreRec(existing);
        final updNew = (rec['updated_at'] ?? rec['updatedAt'] ?? '').toString();
        final updOld =
            (existing['updated_at'] ?? existing['updatedAt'] ?? '').toString();
        if (sNew > sOld || (sNew == sOld && updNew.compareTo(updOld) > 0)) {
          empAttByDate[dIso] = rec;
        }
      }
    }

    final nowIst = todayOverride ??
        DateTime.now().toUtc().add(const Duration(hours: 5, minutes: 30));
    final todayIso = DateFormat('yyyy-MM-dd').format(nowIst);
    String cutoffDate;
    if (todayIso.compareTo(monthStartStr) >= 0 &&
        todayIso.compareTo(monthEndStr) <= 0) {
      cutoffDate =
          maxMonthAttDate.isNotEmpty && maxMonthAttDate.compareTo(todayIso) > 0
              ? maxMonthAttDate
              : todayIso;
    } else if (todayIso.compareTo(monthStartStr) < 0) {
      cutoffDate = maxMonthAttDate.isNotEmpty ? maxMonthAttDate : todayIso;
    } else {
      cutoffDate = monthEndStr;
    }

    // Active employment window in month
    final activeStart =
        joiningIso != null && joiningIso.compareTo(monthStartStr) > 0
            ? joiningIso
            : monthStartStr;
    final activeEnd = exitIso != null && exitIso.compareTo(monthEndStr) < 0
        ? exitIso
        : monthEndStr;

    // Weekly off rule (employee profile -> default company weekly schedule -> Sunday)
    final dynamic rawWeeklyOff = employee?['weekly_off'] ??
        empProfile['weeklyOff'] ??
        (empProfile['shiftDetails'] is Map
            ? (empProfile['shiftDetails'] as Map)['weeklyOff']
            : null);

    // Resolve employee shift working hours (matching Web policyEngine.ts:639-654)
    final shiftById = <String, Map<String, dynamic>>{};
    final shiftByName = <String, Map<String, dynamic>>{};
    for (final s in shifts ?? const <Map<String, dynamic>>[]) {
      final sid = (s['id'] ?? '').toString().trim().toLowerCase();
      final sName = (s['shiftName'] ?? s['shift_name'] ?? s['name'] ?? '')
          .toString()
          .trim()
          .toLowerCase();
      if (sid.isNotEmpty) shiftById[sid] = s;
      if (sName.isNotEmpty) shiftByName[sName] = s;
    }
    Map<String, dynamic>? assignedShift;
    for (final sa in shiftAssignments ?? const <Map<String, dynamic>>[]) {
      final st = (sa['status'] ?? 'ACTIVE').toString().trim().toUpperCase();
      if (st.isNotEmpty && st != 'ACTIVE') continue;
      final saEmp = (sa['employee_id'] ?? sa['employeeId'] ?? '')
          .toString()
          .trim()
          .toLowerCase();
      if (saEmp.isNotEmpty && (saEmp == empCode || saEmp == empUuid)) {
        final sid = (sa['shift_id'] ?? sa['shiftId'] ?? '')
            .toString()
            .trim()
            .toLowerCase();
        if (sid.isNotEmpty && shiftById.containsKey(sid)) {
          assignedShift = shiftById[sid];
          break;
        }
      }
    }
    if (assignedShift == null) {
      final workShiftRaw = (employee?['work_shift'] ??
              employee?['workShift'] ??
              empProfile['workShift'] ??
              (empProfile['shiftDetails'] is Map
                  ? (empProfile['shiftDetails'] as Map)['shiftName']
                  : null) ??
              '')
          .toString()
          .trim()
          .toLowerCase();
      if (workShiftRaw.isNotEmpty) {
        assignedShift = shiftById[workShiftRaw] ?? shiftByName[workShiftRaw];
      }
    }

    double resolveShiftHoursForAtt(Map<String, dynamic> att) {
      final explicit =
          _firstPositive([att['shiftWorkingHours'], att['shiftHours']]);
      if (explicit > 0) return explicit;
      Map<String, dynamic>? matched;
      final recShiftId = (att['shift_id'] ?? att['shiftId'] ?? '')
          .toString()
          .trim()
          .toLowerCase();
      if (recShiftId.isNotEmpty) matched = shiftById[recShiftId];
      if (matched == null) {
        final recShiftName = (att['shiftName'] ?? att['shift_name'] ?? '')
            .toString()
            .trim()
            .toLowerCase();
        if (recShiftName.isNotEmpty) matched = shiftByName[recShiftName];
      }
      matched ??= assignedShift;
      if (matched != null) {
        final wh =
            _firstPositive([matched['workingHours'], matched['working_hours']]);
        if (wh > 0) return wh;
        final st = (matched['startTime'] ?? matched['start_time'] ?? '')
            .toString()
            .trim();
        final et =
            (matched['endTime'] ?? matched['end_time'] ?? '').toString().trim();
        final sM = st.isNotEmpty ? _parseTimeMinutes(st) : null;
        final eM = et.isNotEmpty ? _parseTimeMinutes(et) : null;
        if (sM != null && eM != null) {
          final diff = eM >= sM ? eM - sM : eM + 1440 - sM;
          if (diff > 0) return diff / 60.0;
        }
      }
      return 9.0;
    }

    // Index approved leaves & explicit sandwich unpaid dates for this employee in this month
    final leaveByDate = <String, _LeaveDayInfo>{};
    final explicitSandwichUnpaidDates = <String>{};
    for (final lr in approvedLeaves) {
      final st = (lr['status'] ?? '').toString().trim().toLowerCase();
      if (st != 'approved') continue;
      if (!matchesEmp(lr['employeeId'] ?? lr['employee_id'],
          lr['employeeName'] ?? lr['employee_name'])) {
        continue;
      }
      final sIso = _normalizeIsoDate(lr['startDate'] ?? lr['start_date']);
      final eIso = _normalizeIsoDate(lr['endDate'] ?? lr['end_date'] ?? sIso);
      if (sIso == null || eIso == null) continue;
      if (eIso.compareTo(monthStartStr) < 0 ||
          sIso.compareTo(monthEndStr) > 0) {
        continue;
      }
      final sandwichDetails = lr['sandwichDetails'];
      if (sandwichDetails is Map && sandwichDetails['breakdown'] is List) {
        for (final b in (sandwichDetails['breakdown'] as List)) {
          if (b is Map && b['isSandwich'] == true && b['isPaid'] == false) {
            final bIso = _normalizeIsoDate(b['date']);
            if (bIso != null) explicitSandwichUnpaidDates.add(bIso);
          }
        }
      }
      final lType = (lr['leaveType'] ?? lr['leave_type'] ?? '').toString();
      final isUnpaid = _isUnpaidLeave(lType);
      final isWfh = _isWfhOrOnDuty(lType);
      final daysCount = _num(lr['daysCount'] ?? lr['days_count']);
      final isHalf =
          lr['isHalfDay'] == true || (sIso == eIso && daysCount == 0.5);

      final startDt = DateTime.tryParse(sIso);
      final endDt = DateTime.tryParse(eIso);
      if (startDt == null || endDt == null) continue;
      var cur = startDt;
      while (!cur.isAfter(endDt)) {
        final dIso = DateFormat('yyyy-MM-dd').format(cur);
        if (dIso.compareTo(monthStartStr) >= 0 &&
            dIso.compareTo(monthEndStr) <= 0) {
          leaveByDate[dIso] = _LeaveDayInfo(
            isUnpaid: isUnpaid,
            isHalfDay: isHalf,
            isWfh: isWfh,
          );
        }
        cur = cur.add(const Duration(days: 1));
      }
    }

    // Two-pass day classification mirroring Web attendanceCalculationEngine.ts:627-1091
    // so Sandwich Leave Policy & Manual Override guards match Web 100%.
    final daySlots = <_DaySlot>[];
    int eligibleDays = 0;
    int scheduledWorkingDays = 0;

    for (var d = 1; d <= calendarDays; d++) {
      final dt = DateTime(year, safeMonth, d);
      final dIso = '$year-$monthPad-${d.toString().padLeft(2, '0')}';
      final leave = leaveByDate[dIso];
      final att = empAttByDate[dIso];
      final attStPre = (att?['status'] ?? '').toString().trim().toLowerCase();
      final hasExplicitPreJoiningWork = (att != null &&
              (attStPre == 'present' ||
                  attStPre == 'late' ||
                  attStPre == 'half day' ||
                  attStPre == 'half-day' ||
                  attStPre == 'hd' ||
                  attStPre == 'work from home' ||
                  attStPre == 'wfh' ||
                  attStPre == 'on duty' ||
                  attStPre == 'field visit' ||
                  attStPre == 'on leave' ||
                  attStPre == 'leave' ||
                  attStPre == 'paid leave')) ||
          (leave != null && (!leave.isUnpaid || leave.isWfh));
      final isEligible = (dIso.compareTo(activeStart) >= 0 &&
              dIso.compareTo(activeEnd) <= 0) ||
          hasExplicitPreJoiningWork;
      final isWeeklyOff = isDateWeeklyOff(dt, rawWeeklyOff, weeklySchedules);
      final isRawHoliday = holidayDates.contains(dIso);
      final isEffectiveHoliday = isRawHoliday && !isWeeklyOff;
      final isWorkingDay = !isWeeklyOff && !isEffectiveHoliday;

      final slot = _DaySlot(
        dateIso: dIso,
        isEligible: isEligible,
        isWeeklyOff: isWeeklyOff,
        isEffectiveHoliday: isEffectiveHoliday,
        isWorkingDay: isWorkingDay,
        isExplicitSandwichUnpaid: explicitSandwichUnpaidDates.contains(dIso),
      );
      daySlots.add(slot);

      if (!isEligible) continue;
      eligibleDays++;
      if (!isWorkingDay) continue;
      scheduledWorkingDays++;

      final isFuture = dIso.compareTo(cutoffDate) > 0;
      if (isFuture && att == null && leave == null) {
        continue;
      }

      if (leave != null) {
        if (leave.isWfh) {
          slot.present = 1;
        } else if (leave.isHalfDay) {
          slot.hasLeaveOrAbsence = true;
          if (leave.isUnpaid) {
            slot.lop += 0.5;
            slot.isUnpaidLeaveOrAbsence = true;
          } else {
            slot.paidLeave += 0.5;
          }
          final attSt = (att?['status'] ?? '').toString().trim().toLowerCase();
          if (attSt == 'absent') {
            slot.lop += 0.5;
            slot.isUnpaidLeaveOrAbsence = true;
          } else if (att != null) {
            slot.present += 0.5;
          } else {
            slot.lop += 0.5;
          }
        } else {
          slot.hasLeaveOrAbsence = true;
          if (leave.isUnpaid) {
            slot.lop = 1;
            slot.isUnpaidLeaveOrAbsence = true;
          } else {
            slot.paidLeave = 1;
          }
        }
        continue;
      }

      if (att != null) {
        final st = (att['status'] ?? '').toString().trim().toLowerCase();
        final workedHrs = _computeWorkedHours(att);
        final hasOut = _hasCompletedOut(att['check_out'] ?? att['checkOut']);
        final shiftHrs = resolveShiftHoursForAtt(att);
        final isHalfByHours = !_isManualOverride(att) &&
            hasOut &&
            (st == 'present' || st == 'late') &&
            workedHrs > 0 &&
            workedHrs < shiftHrs * 0.7;

        if (st == 'half day' ||
            st == 'half-day' ||
            st == 'hd' ||
            isHalfByHours) {
          slot.present = 0.5;
          slot.lop = 0.5;
        } else if (st == 'present' ||
            st == 'late' ||
            st == 'work from home' ||
            st == 'wfh' ||
            st == 'on duty' ||
            st == 'field visit') {
          slot.present = 1;
        } else if (st == 'on leave' || st == 'leave') {
          slot.hasLeaveOrAbsence = true;
          if (_isUnpaidLeave(
              (att['leaveType'] ?? att['reason'] ?? '').toString())) {
            slot.lop = 1;
            slot.isUnpaidLeaveOrAbsence = true;
          } else {
            slot.paidLeave = 1;
          }
        } else if (st == 'absent') {
          slot.lop = 1;
          slot.hasLeaveOrAbsence = true;
          slot.isUnpaidLeaveOrAbsence = true;
        } else {
          // Missing punch / pending defaults to 1 present matching Web autoConvertPendingToLop=false
          slot.present = 1;
        }
      } else {
        // Elapsed working day with no punch and no approved leave => LOP
        slot.lop = 1;
      }
    }

    // Pass 2: Weekly offs & Holidays with active Sandwich Leave Policy (mirrors Web attendanceCalculationEngine.ts:984-1091)
    Map<String, dynamic>? activeSandwich;
    if (sandwichPolicies != null) {
      for (final sp in sandwichPolicies) {
        if ((sp['status'] ?? '').toString().trim().toLowerCase() == 'active' &&
            sp['sandwichRuleEnabled'] == true) {
          activeSandwich = sp;
          break;
        }
      }
    }

    _DaySlot? findAdjacentWorking(int idx, int dir) {
      var cur = idx + dir;
      while (cur >= 0 && cur < daySlots.length) {
        final cand = daySlots[cur];
        if (!cand.isEligible) return null;
        if (cand.isWorkingDay) return cand;
        cur += dir;
      }
      return null;
    }

    double paidWeekOffDays = 0;
    double paidHolidayDays = 0;

    for (var i = 0; i < daySlots.length; i++) {
      final slot = daySlots[i];
      if (!slot.isEligible || slot.isWorkingDay) continue;
      final att = empAttByDate[slot.dateIso];
      final leave = leaveByDate[slot.dateIso];
      final attSt = (att?['status'] ?? '').toString().trim().toLowerCase();
      final isFuture = slot.dateIso.compareTo(cutoffDate) > 0;
      if (isFuture && att == null && leave == null) {
        continue;
      }
      if (attSt == 'absent' || (leave != null && leave.isUnpaid)) {
        slot.lop = 1;
        slot.hasLeaveOrAbsence = true;
        slot.isUnpaidLeaveOrAbsence = true;
        continue;
      }

      var convertToLop = false;
      if (slot.isExplicitSandwichUnpaid) {
        convertToLop = true;
      } else if (activeSandwich != null) {
        final applies = (slot.isWeeklyOff &&
                activeSandwich['countWeeklyOffAsLeave'] != false) ||
            (slot.isEffectiveHoliday &&
                activeSandwich['countPublicHolidayAsLeave'] != false);
        if (applies) {
          final prevWork = findAdjacentWorking(i, -1);
          final nextWork = findAdjacentWorking(i, 1);
          final cond =
              (activeSandwich['sandwichCondition'] ?? 'BOTH_SIDES_MANDATORY')
                  .toString()
                  .trim()
                  .toUpperCase();
          final beforeHas = prevWork?.hasLeaveOrAbsence == true;
          final afterHas = nextWork?.hasLeaveOrAbsence == true;
          final condMet = switch (cond) {
            'LEAVE_ONLY_BEFORE' => beforeHas,
            'LEAVE_ONLY_AFTER' => afterHas,
            'EITHER_SIDE' || 'LEAVE_BEFORE_OR_AFTER' => beforeHas || afterHas,
            _ => beforeHas && afterHas,
          };
          if (condMet) {
            final payType =
                (activeSandwich['payType'] ?? 'SAME_AS_APPLIED_LEAVE')
                    .toString()
                    .trim()
                    .toUpperCase();
            if (payType == 'UNPAID_LEAVE') {
              convertToLop = true;
            } else if (payType != 'PAID_LEAVE') {
              if (prevWork?.isUnpaidLeaveOrAbsence == true ||
                  nextWork?.isUnpaidLeaveOrAbsence == true) {
                convertToLop = true;
              }
            }
          }
        }
      }

      if (convertToLop) {
        slot.lop = 1;
      } else if (slot.isWeeklyOff) {
        paidWeekOffDays += 1;
      } else if (slot.isEffectiveHoliday) {
        paidHolidayDays += 1;
      }
    }

    double presentDays = daySlots.fold<double>(0, (s, d) => s + d.present);
    double paidLeaveDays = daySlots.fold<double>(0, (s, d) => s + d.paidLeave);
    double lopDays = daySlots.fold<double>(0, (s, d) => s + d.lop);

    if (presentDays + paidLeaveDays <= 0) {
      paidWeekOffDays = 0;
      paidHolidayDays = 0;
    }

    presentDays = _round2(presentDays);
    paidWeekOffDays = _round2(paidWeekOffDays);
    paidHolidayDays = _round2(paidHolidayDays);
    paidLeaveDays = _round2(paidLeaveDays);
    lopDays = _round2(lopDays);

    final totalPaidDays = _round2(
      (presentDays + paidWeekOffDays + paidHolidayDays + paidLeaveDays)
          .clamp(0.0, eligibleDays.toDouble()),
    );

    // Resolve configured CTC component percentages from Payroll Settings (defaults 40/35/20/5)
    final pctConfig = _resolveEarningPercentages(payrollConfig);
    final fullBasic =
        (monthlyCtc * (pctConfig.basicPct / 100.0)).roundToDouble();
    final fullHra = (monthlyCtc * (pctConfig.hraPct / 100.0)).roundToDouble();
    final fullDa = (monthlyCtc * (pctConfig.daPct / 100.0)).roundToDouble();
    final fullConv = (monthlyCtc * (pctConfig.convPct / 100.0)).roundToDouble();
    final isFullMonth = totalPaidDays >= calendarDays && calendarDays > 0;

    double prorate(double v) {
      if (isFullMonth) return v.roundToDouble();
      if (calendarDays <= 0 || totalPaidDays <= 0) return 0;
      return ((v * totalPaidDays) / calendarDays).roundToDouble();
    }

    final targetFixedGross = isFullMonth
        ? monthlyCtc.roundToDouble()
        : (calendarDays > 0 && totalPaidDays > 0
            ? ((monthlyCtc * totalPaidDays) / calendarDays).roundToDouble()
            : 0.0);

    var payableBasic = prorate(fullBasic);
    var payableHra = prorate(fullHra);
    final payableDa = prorate(fullDa);
    final payableConv = prorate(fullConv);

    final sumFixed = payableBasic + payableHra + payableDa + payableConv;
    final residual = targetFixedGross - sumFixed;
    if (residual != 0 && targetFixedGross > 0) {
      if (payableHra + residual >= 0) {
        payableHra += residual;
      } else if (payableBasic + residual >= 0) {
        payableBasic += residual;
      }
    }

    final bonus = _num(record['bonus']);
    final attendanceBonus = _num(record['attendanceBonus']);
    double rewardEarnings = _num(record['rewardEarnings']);
    if (rewardRecords != null && rewardRecords.isNotEmpty) {
      double liveRewards = 0;
      for (final rw in rewardRecords) {
        if (!matchesEmp(
            rw['employeeId'] ?? rw['employee_id'], rw['employeeName'])) {
          continue;
        }
        final st = (rw['status'] ?? '').toString().trim().toLowerCase();
        if (st == 'approved' || st == 'active' || st == 'processed') {
          liveRewards += _num(rw['amount'] ?? rw['rewardAmount']);
        }
      }
      if (liveRewards > 0) rewardEarnings = _round2(liveRewards);
    }
    final otHours = _round2(
      liveOvertimeHours != null
          ? (liveOvertimeHours > 0 ? liveOvertimeHours : 0.0)
          : _num(record['overtimeHours'] ?? record['overtime_hours']),
    );
    final otAmount = _round2(
      liveOvertimeAmount != null
          ? (liveOvertimeAmount > 0 ? liveOvertimeAmount : 0.0)
          : _num(record['overtimeAmount'] ?? record['otVariableAmount']),
    );
    final grossSalary = _round2(
      payableBasic +
          payableHra +
          payableDa +
          payableConv +
          bonus +
          attendanceBonus +
          rewardEarnings +
          otAmount,
    );

    // Statutory EPF, ESIC & PT: mirror Web `policyEngine.ts:2070-2220` strictly,
    // supporting dynamic `statutory_settings` (`WAGE_PERCENT`, `EPF_RATE`,
    // `EPF_LIMIT`, `ESIC_RATE`, `ESIC_LIMIT`), `WAGES`, `MIN`/`MAX`/`CEIL`,
    // `eligibilityLimitMode: SETTING`, and ESIC half-yearly contribution period
    // continuation (Apr–Sep, Oct–Mar), while preserving 100% backward
    // compatibility for legacy non-formula setups.
    final pfPolicy = payrollConfig != null && payrollConfig['pfPolicy'] is Map
        ? Map<String, dynamic>.from(payrollConfig['pfPolicy'] as Map)
        : const <String, dynamic>{};
    final esicPolicy =
        payrollConfig != null && payrollConfig['esicPolicy'] is Map
            ? Map<String, dynamic>.from(payrollConfig['esicPolicy'] as Map)
            : const <String, dynamic>{};
    final pfActive = pfPolicy['active'] != false;
    final esicActive = esicPolicy['active'] != false;
    final asOfDateIso =
        StatutoryFormulaEngine.getPayrollMonthEndDateIso(safeMonth, year);
    final statutoryValues = StatutoryFormulaEngine.resolveStatutorySettingsAsOf(
      statutorySettingsHistory,
      asOfDateIso,
    );
    final pfRate = _firstPositive(
        [pfPolicy['percentage'], statutoryValues['EPF_RATE'], 12.0]);
    final esicRate = _firstPositive(
        [esicPolicy['percentage'], statutoryValues['ESIC_RATE'], 0.75]);
    final esicLimit = _firstPositive(
        [esicPolicy['grossSalaryLimit'], statutoryValues['ESIC_LIMIT'], 21000.0]);
    final regularGrossExclOt =
        (grossSalary - otAmount).clamp(0.0, double.infinity);

    final rawComponentsList = payrollConfig?['components'] is List
        ? (payrollConfig!['components'] as List)
            .whereType<Map>()
            .map((e) => Map<String, dynamic>.from(e))
            .toList(growable: false)
        : const <Map<String, dynamic>>[];

    final wagePercent = statutoryValues['WAGE_PERCENT'] ?? 50.0;
    final fullMonthWagesBreakdown =
        StatutoryFormulaEngine.computeStatutoryWages(
      earningAmounts: {
        'BASIC': fullBasic,
        'DA': fullDa,
        'HRA': fullHra,
        'CONV': fullConv,
        'CONVEYANCE': fullConv,
        'OT': 0.0,
      },
      components: rawComponentsList,
      wagePercent: wagePercent,
    );
    final earnedWagesBreakdown = StatutoryFormulaEngine.computeStatutoryWages(
      earningAmounts: {
        'BASIC': payableBasic,
        'DA': payableDa,
        'HRA': payableHra,
        'CONV': payableConv,
        'CONVEYANCE': payableConv,
        'OT': otAmount,
        'OVERTIME': otAmount,
        if (attendanceBonus > 0) 'ATTENDANCE_BONUS': attendanceBonus,
      },
      components: rawComponentsList,
      wagePercent: wagePercent,
    );

    final esicPeriodInfo =
        StatutoryFormulaEngine.getEsicContributionPeriod(safeMonth, year);
    var detectedEsicContinuation = false;
    if (priorPayrollRecords != null &&
        priorPayrollRecords.isNotEmpty &&
        esicPeriodInfo.priorMonths.isNotEmpty) {
      for (final pr in priorPayrollRecords) {
        final rEmp = (pr['employeeId'] ?? pr['employee_id'] ?? '')
            .toString()
            .trim()
            .toLowerCase();
        if (rEmp.isEmpty || (rEmp != empCode && rEmp != empUuid)) continue;
        final rMonth = _parsePayrollMonthNum(pr['payrollMonth'] ?? pr['month']);
        final rYear =
            int.tryParse('${pr['payrollYear'] ?? pr['year'] ?? ''}') ?? 0;
        final inPeriod = esicPeriodInfo.priorMonths
            .any((pm) => pm.month == rMonth && pm.year == rYear);
        if (!inPeriod) continue;
        final priorEsi =
            _num(pr['esiDeduction'] ?? pr['esicAmount'] ?? pr['esic_amount']);
        if (priorEsi > 0 || pr['esicCovered'] == true) {
          detectedEsicContinuation = true;
          break;
        }
      }
    }

    final formulaContext = <String, Object?>{
      'BASIC': payableBasic,
      'DA': payableDa,
      'CONV': payableConv,
      'CONVEYANCE': payableConv,
      'HRA': payableHra,
      'OT': otAmount,
      'OVERTIME': otAmount,
      'GROSS': grossSalary,
      'CTC': monthlyCtc,
      'WAGES': earnedWagesBreakdown.wagesScaled,
      'ATTENDANCE_BONUS': attendanceBonus,
      'BONUS': bonus,
      'REWARD': rewardEarnings,
      'WORKING_DAYS': scheduledWorkingDays.toDouble(),
      'PAID_DAYS': totalPaidDays,
      'UNPAID_DAYS': lopDays,
      'DAILY_SALARY':
          calendarDays > 0 ? _round2(monthlyCtc / calendarDays) : 0.0,
      ...statutoryValues,
    };

    final statEval = _evaluateStatutoryComponents(
      components: rawComponentsList,
      withPf: withPf,
      pfActive: pfActive,
      esicActive: esicActive,
      pfRate: pfRate,
      esicRate: esicRate,
      esicLimit: esicLimit,
      payableBasic: payableBasic,
      payableDa: payableDa,
      payableConv: payableConv,
      grossSalary: grossSalary,
      regularGrossExclOt: regularGrossExclOt,
      monthlyCtc: monthlyCtc,
      fullBasic: fullBasic,
      fullMonthWages: fullMonthWagesBreakdown.wages,
      statutoryValues: statutoryValues,
      formulaContext: formulaContext,
      empCode: empCode,
      empUuid: empUuid,
      isEsicContinuation: detectedEsicContinuation,
      payrollConfig: payrollConfig,
    );
    final epfDeduction = statEval.epfDeduction;
    final esiDeduction = statEval.esiDeduction;
    final double pt = statEval.professionalTax;
    final epfDescription = statEval.epfDescription;
    final esiDescription = statEval.esiDescription;

    // Late Attendance Deduction: recompute LIVE from active attendance policy
    // AND per-employee/per-record assigned shift start time, matching Web
    // policyEngine.ts:535-702 (never hardcode 09:30 or carry over stale ₹120!).
    final lateEval = _evaluateLiveLateDeduction(
      empAttByDate: empAttByDate,
      attendancePolicies: attendancePolicies,
      employee: employee,
      empProfile: empProfile,
      fullBasic: fullBasic,
      calendarDays: calendarDays,
      shifts: shifts,
      shiftAssignments: shiftAssignments,
    );
    double lateDed = lateEval.deductionAmount;
    String lateRuleText = lateEval.ruleApplied;
    if (lateDed == 0 &&
        preserveSavedLateWhenPolicyEmpty &&
        (attendancePolicies == null || attendancePolicies.isEmpty)) {
      final savedLateVal = _num(record['lateAttendanceDeduction']);
      final hasExplicitSavedPaid =
          record['_hasExplicitCalendarSummary'] == true;
      final savedPaid = _num(record['totalPaidDays'] ?? record['paidDays']);
      if (savedLateVal > 0 &&
          (!hasExplicitSavedPaid ||
              savedPaid <= 0 ||
              (savedPaid - totalPaidDays).abs() < 0.01)) {
        lateDed = savedLateVal;
        lateRuleText = (record['latePolicyDetails'] ?? '').toString().trim();
        if (lateRuleText.isEmpty && record['deductionsBreakdown'] is List) {
          for (final item in (record['deductionsBreakdown'] as List)) {
            if (item is Map &&
                '${item['name'] ?? ''}'.toLowerCase().contains('late')) {
              lateRuleText = (item['description'] ?? '').toString().trim();
              break;
            }
          }
        }
      }
    }

    // Advance Salary / Loan EMI recovery: compute LIVE from active loans when provided
    // (mirroring Web policyEngine.ts:2171-2196).
    final preLoanDed = epfDeduction + esiDeduction + pt + lateDed;
    final availableForLoan =
        (grossSalary - preLoanDed).clamp(0.0, double.infinity);
    double advDed = 0;
    double loanDed = 0;
    if (loanRecords != null) {
      double scheduledLoan = 0;
      for (final adv in loanRecords) {
        final advEmp = (adv['employeeId'] ?? adv['employee_id'] ?? '')
            .toString()
            .trim()
            .toLowerCase();
        if (advEmp.isEmpty || (advEmp != empCode && advEmp != empUuid)) {
          continue;
        }
        final advStatus = (adv['status'] ?? '').toString().trim().toLowerCase();
        if (advStatus != 'active' && advStatus != 'disbursed') continue;
        final balance = _num(adv['outstandingBalance']);
        if (balance <= 0) continue;
        double emi = _num(adv['monthlyDeduction']);
        final schedule = adv['repaymentSchedule'];
        if (schedule is List) {
          for (final inst in schedule) {
            if (inst is Map &&
                (inst['status'] ?? '').toString().trim().toLowerCase() ==
                    'pending') {
              emi = _firstPositive(
                  [inst['scheduledAmount'], inst['actualDeducted'], emi]);
              break;
            }
          }
        }
        if (emi > 0) {
          scheduledLoan += emi < balance ? emi : balance;
        }
      }
      advDed = _round2(
        scheduledLoan < availableForLoan ? scheduledLoan : availableForLoan,
      );
    } else {
      advDed = _num(record['advanceRecovery'] ?? record['advanceDeduction']);
      loanDed = _num(record['loanRecovery'] ?? record['loanDeduction']);
    }
    final otherDed = _num(record['otherDeductions']);

    final totalDeductions = _round2(
      epfDeduction + esiDeduction + pt + lateDed + advDed + loanDed + otherDed,
    );
    final netSalary = _round2(
      (grossSalary - totalDeductions).clamp(0.0, double.infinity),
    );

    final paidStr = _fmtDays(totalPaidDays);
    final basicPctStr = _fmtDays(pctConfig.basicPct);
    final hraPctStr = _fmtDays(pctConfig.hraPct);
    final daPctStr = _fmtDays(pctConfig.daPct);
    final convPctStr = _fmtDays(pctConfig.convPct);
    final earningsBreakdown = <Map<String, dynamic>>[
      if (payableBasic > 0)
        {
          'name': pctConfig.basicName,
          'description':
              '$basicPctStr% of CTC | Paid $paidStr/$calendarDays days',
          'amount': payableBasic,
        },
      if (payableHra > 0)
        {
          'name': pctConfig.hraName,
          'description':
              '$hraPctStr% of CTC | Paid $paidStr/$calendarDays days',
          'amount': payableHra,
        },
      if (payableDa > 0)
        {
          'name': pctConfig.daName,
          'description': '$daPctStr% of CTC | Paid $paidStr/$calendarDays days',
          'amount': payableDa,
        },
      if (payableConv > 0)
        {
          'name': pctConfig.convName,
          'description':
              '$convPctStr% of CTC | Paid $paidStr/$calendarDays days',
          'amount': payableConv,
        },
      if (attendanceBonus > 0)
        {
          'name': 'Attendance Bonus',
          'description': 'Full attendance incentive',
          'amount': attendanceBonus,
        },
      if (rewardEarnings > 0)
        {
          'name': 'Rewards / Incentives',
          'description': 'Reward configured for payroll',
          'amount': rewardEarnings,
        },
      if (otAmount > 0)
        {
          'name': otHours > 0
              ? 'Overtime Pay (${_fmtDays(otHours)} hrs)'
              : 'Overtime Pay',
          'description': 'Approved overtime hours',
          'amount': otAmount,
        },
      if (bonus > 0)
        {
          'name': 'Bonus',
          'description': '',
          'amount': bonus,
        },
    ];

    final deductionsBreakdown = <Map<String, dynamic>>[
      if (withPf) ...[
        if (epfDeduction > 0)
          {
            'name': "Employees' Provident Fund",
            'description': epfDescription,
            'amount': epfDeduction,
          },
        if (esiDeduction > 0)
          {
            'name': "Employees' State Insurance Corporation",
            'description': esiDescription,
            'amount': esiDeduction,
          },
      ] else ...[
        {
          'name': 'EPF Employee Contribution',
          'description': 'Exempt (Without PF/ESIC Scheme — Employee Profile)',
          'amount': 0.0,
        },
        {
          'name': 'ESIC Contribution',
          'description': 'Exempt (Without PF/ESIC Scheme — Employee Profile)',
          'amount': 0.0,
        },
      ],
      if (pt > 0) {'name': 'Professional Tax', 'description': '', 'amount': pt},
      if (lateDed > 0)
        {
          'name': 'Late Attendance Deduction',
          'description': lateRuleText,
          'amount': lateDed,
        },
      if (advDed > 0)
        {
          'name': 'Advance Salary / Loan Recovery',
          'description': '',
          'amount': advDed,
        },
      if (loanDed > 0)
        {'name': 'Loan Recovery', 'description': '', 'amount': loanDed},
      if (otherDed > 0)
        {'name': 'Other Deductions', 'description': '', 'amount': otherDed},
    ];

    return {
      ...record,
      ...profileFields,
      'monthlySalary': monthlyCtc,
      'monthlyCtc': monthlyCtc,
      'basicSalary': payableBasic,
      'hra': payableHra,
      'da': payableDa,
      'conveyance': payableConv,
      'rewardEarnings': rewardEarnings,
      'overtimeHours': otHours,
      'overtimeAmount': otAmount,
      'grossSalary': grossSalary,
      'pfAmount': epfDeduction,
      'epfDeduction': epfDeduction,
      'esicAmount': esiDeduction,
      'esiDeduction': esiDeduction,
      'professionalTax': pt,
      'lateAttendanceDeduction': lateDed,
      if (lateRuleText.isNotEmpty) 'latePolicyDetails': lateRuleText,
      'advanceRecovery': advDed,
      'advanceDeduction': advDed,
      'loanRecovery': loanDed,
      'withPf': withPf,
      'totalDeductions': totalDeductions,
      'netSalary': netSalary,
      'amountInWords': IndianAmountWords.format(netSalary),
      'calendarDays': calendarDays.toDouble(),
      'workingDays': scheduledWorkingDays.toDouble(),
      'presentDays': presentDays,
      'paidWeekOffDays': paidWeekOffDays,
      'paidHolidayDays': paidHolidayDays,
      'paidLeaveDays': paidLeaveDays,
      'lopDays': lopDays,
      'totalPaidDays': totalPaidDays,
      'earningsBreakdown': earningsBreakdown,
      'deductionsBreakdown': deductionsBreakdown,
    };
  }

  static Map<String, dynamic> _attachFormattedBreakdowns({
    required Map<String, dynamic> record,
    required int calendarDays,
    required double monthlyCtc,
    required bool withPf,
  }) {
    final cal = _num(record['calendarDays'] ?? record['calendarDaysInMonth']);
    final effectiveCal = cal > 0 ? cal.toInt() : calendarDays;
    final paid = _num(record['totalPaidDays'] ?? record['paidDays']);
    final paidStr = _fmtDays(paid > 0 ? paid : effectiveCal.toDouble());
    final basic = _num(record['basicSalary'] ?? record['basic_salary']);
    final hra = _num(record['hra']);
    final da = _num(record['da']);
    final conv = _num(record['conveyance']);
    final pf = _num(record['pfAmount'] ?? record['epfDeduction']);
    final esi = _num(record['esicAmount'] ?? record['esiDeduction']);
    final gross = _num(record['grossSalary'] ?? record['gross_salary']);

    final otAmt = _num(record['overtimeAmount'] ??
        record['otVariableAmount'] ??
        record['overtime_amount']);
    final otHrs = _num(record['overtimeHours'] ?? record['overtime_hours']);
    final bonus = _num(record['bonus']);
    final attBonus =
        _num(record['attendanceBonus'] ?? record['attendance_bonus']);
    final lateDed = _num(record['lateAttendanceDeduction'] ??
        record['late_attendance_deduction']);

    final existingEarnings = record['earningsBreakdown'];
    final earningsBreakdown = (existingEarnings is List &&
            existingEarnings.isNotEmpty)
        ? existingEarnings
        : <Map<String, dynamic>>[
            if (basic > 0)
              {
                'name': 'BASIC SALARY',
                'description': '40% of CTC | Paid $paidStr/$effectiveCal days',
                'amount': basic,
              },
            if (hra > 0)
              {
                'name': 'House Rent Allowance',
                'description': '35% of CTC | Paid $paidStr/$effectiveCal days',
                'amount': hra,
              },
            if (da > 0)
              {
                'name': 'Dearness Allowance',
                'description': '20% of CTC | Paid $paidStr/$effectiveCal days',
                'amount': da,
              },
            if (conv > 0)
              {
                'name': 'Conveyance',
                'description': '5% of CTC | Paid $paidStr/$effectiveCal days',
                'amount': conv,
              },
            if (attBonus > 0)
              {
                'name': 'Attendance Bonus',
                'description': 'Full attendance incentive',
                'amount': attBonus,
              },
            if (otAmt > 0)
              {
                'name': otHrs > 0
                    ? 'Overtime (OT) - ${otHrs.toStringAsFixed(otHrs == otHrs.roundToDouble() ? 0 : 2)} hrs'
                    : 'Overtime (OT)',
                'description': 'Approved overtime earnings',
                'amount': otAmt,
              },
            if (bonus > 0)
              {
                'name': 'Bonus',
                'description': 'Bonus payout',
                'amount': bonus,
              },
          ];

    final existingDeds = record['deductionsBreakdown'];
    final deductionsBreakdown =
        (existingDeds is List && existingDeds.isNotEmpty)
            ? existingDeds
            : <Map<String, dynamic>>[
                {
                  'name': 'EPF Employee Contribution',
                  'description': !withPf && pf == 0
                      ? 'Exempt (Without PF/ESIC Scheme)'
                      : '12% of Basic + DA + Conveyance',
                  'amount': pf,
                },
                {
                  'name': 'ESIC Contribution',
                  'description': !withPf && esi == 0
                      ? 'Exempt (Without PF/ESIC Scheme)'
                      : (esi > 0
                          ? '0.75% of Gross Salary'
                          : (gross > 21000
                              ? 'Exempt (Exceeds INR 21,000 limit)'
                              : 'Exempt (Without PF/ESIC Scheme)')),
                  'amount': esi,
                },
                if (lateDed > 0)
                  {
                    'name': 'Late Attendance Deduction',
                    'description': record['latePolicyDetails']?.toString() ??
                        'Late attendance penalty',
                    'amount': lateDed,
                  },
              ];

    return {
      ...record,
      'monthlySalary': monthlyCtc,
      'monthlyCtc': monthlyCtc,
      'withPf': withPf,
      'earningsBreakdown': earningsBreakdown,
      'deductionsBreakdown': deductionsBreakdown,
    };
  }

  static bool _resolveWithPf({
    required Map<String, dynamic> record,
    required Map<String, dynamic>? employee,
    required Map<String, dynamic> empProfile,
    required Map<String, dynamic> empSalary,
    required String? joiningIso,
    required int month,
    required int year,
  }) {
    final scheme = (empSalary['salaryScheme'] ??
            empSalary['salary_scheme'] ??
            empProfile['salaryScheme'] ??
            empProfile['salary_scheme'] ??
            employee?['salaryScheme'] ??
            employee?['salary_scheme'] ??
            '')
        .toString()
        .trim()
        .toUpperCase();
    if (scheme == 'WITH_PF') return true;
    if (scheme == 'WITHOUT_PF') return false;

    for (final flag in [
      empSalary['withPf'],
      empSalary['with_pf'],
      empProfile['withPf'],
      empProfile['with_pf'],
      employee?['withPf'],
      employee?['with_pf'],
    ]) {
      if (flag is bool) return flag;
      if (flag is String) {
        final l = flag.trim().toLowerCase();
        if (l == 'true') return true;
        if (l == 'false') return false;
      }
    }

    // Respect explicit employee salary_scheme / with_pf configuration and
    // active Payroll Settings without hardcoding a non-statutory < 6 months exemption.
    final recFlag = record['withPf'];
    if (recFlag is bool) return recFlag;
    if (recFlag is String) {
      final l = recFlag.trim().toLowerCase();
      if (l == 'true') return true;
      if (l == 'false') return false;
    }

    // If stored payroll snapshot already explicitly had PF == 0 on a non-zero
    // salary, preserve exemption.
    final storedPf = _num(record['pfAmount'] ?? record['epfDeduction']);
    final storedGross = _num(record['grossSalary'] ?? record['gross_salary']);
    if (storedGross > 0 && storedPf == 0) {
      return false;
    }
    return true;
  }

  static bool _isManualOverride(Map<String, dynamic> att) {
    final method = (att['method'] ?? '').toString().trim().toLowerCase();
    final reason =
        (att['reason'] ?? att['notes'] ?? '').toString().toLowerCase();
    final isCorrected =
        att['isCorrected'] == true || att['is_corrected'] == true;
    return isCorrected ||
        method == 'manual punch' ||
        method == 'manual' ||
        method == 'manual correction' ||
        reason.contains('manual attendance') ||
        reason.contains('regularized from muster roll');
  }

  static bool isDateWeeklyOff(
    DateTime date,
    dynamic employeeWeeklyOff,
    List<Map<String, dynamic>>? weeklySchedules,
  ) {
    bool hasValue(dynamic v) => v is List
        ? v.isNotEmpty
        : (v != null && v.toString().trim().isNotEmpty);

    dynamic effectiveRule = employeeWeeklyOff;
    if (!hasValue(effectiveRule) &&
        weeklySchedules != null &&
        weeklySchedules.isNotEmpty) {
      final active = weeklySchedules.firstWhere(
        (s) => s['isDefault'] == true,
        orElse: () => weeklySchedules.first,
      );
      effectiveRule = active['offDays'] ?? active['weeklyOff'];
    }
    if (!hasValue(effectiveRule)) {
      return date.weekday == DateTime.sunday;
    }

    if (effectiveRule is List) {
      return _resolveWeeklyOffDays(effectiveRule).contains(date.weekday);
    }

    final ruleStr = effectiveRule.toString().trim();
    final lower = ruleStr.toLowerCase();
    const dayNames = <int, String>{
      DateTime.monday: 'monday',
      DateTime.tuesday: 'tuesday',
      DateTime.wednesday: 'wednesday',
      DateTime.thursday: 'thursday',
      DateTime.friday: 'friday',
      DateTime.saturday: 'saturday',
      DateTime.sunday: 'sunday',
    };
    final dayName = dayNames[date.weekday] ?? 'sunday';
    final shortName = dayName.substring(0, 3);

    // Split by comma/plus/and and check fixed vs ordinal day rules
    final cleaned = lower
        .replaceAll(RegExp(r'\bonly\b'), ' ')
        .replaceAll(RegExp(r'\boff\b'), ' ')
        .replaceAll(RegExp(r'\bweekly\b'), ' ');
    final parts = cleaned
        .split(RegExp(r'[,;+&/]|\band\b'))
        .map((p) => p.trim())
        .where((p) => p.isNotEmpty);
    final ordinalRe = RegExp(
      r'\b(1st|2nd|3rd|4th|5th|first|second|third|fourth|fifth|last|alternate)\b',
    );
    for (final part in parts) {
      if (ordinalRe.hasMatch(part)) continue;
      if (RegExp('\\b$dayName\\b|\\b$shortName\\b').hasMatch(part)) {
        return true;
      }
    }

    if (!RegExp('\\b$dayName\\b|\\b$shortName\\b').hasMatch(lower)) {
      return false;
    }

    final occurrence = ((date.day - 1) ~/ 7) + 1;
    final isLast =
        DateTime(date.year, date.month, date.day + 7).month != date.month;
    final ordinals = <int>{};
    for (final m in RegExp(r'\b([1-5])(?:st|nd|rd|th)\b').allMatches(lower)) {
      final n = int.tryParse(m.group(1) ?? '');
      if (n != null) ordinals.add(n);
    }
    if (RegExp(r'\bfirst\b').hasMatch(lower)) ordinals.add(1);
    if (RegExp(r'\bsecond\b').hasMatch(lower)) ordinals.add(2);
    if (RegExp(r'\bthird\b').hasMatch(lower)) ordinals.add(3);
    if (RegExp(r'\bfourth\b').hasMatch(lower)) ordinals.add(4);
    if (RegExp(r'\bfifth\b').hasMatch(lower)) ordinals.add(5);
    if (RegExp(r'\blast\b').hasMatch(lower)) ordinals.add(-1);
    if (RegExp(r'\balternate\b').hasMatch(lower)) ordinals.addAll([2, 4]);

    if (ordinals.isEmpty) return true;
    return ordinals.contains(occurrence) || (isLast && ordinals.contains(-1));
  }

  static ({
    double basicPct,
    double hraPct,
    double daPct,
    double convPct,
    String basicName,
    String hraName,
    String daName,
    String convName,
  }) _resolveEarningPercentages(Map<String, dynamic>? payrollConfig) {
    double basicPct = 40;
    double hraPct = 35;
    double daPct = 20;
    double convPct = 5;
    String basicName = 'BASIC SALARY';
    String hraName = 'House Rent Allowance';
    String daName = 'Dearness Allowance';
    String convName = 'Conveyance';

    final rawComponents = payrollConfig?['components'];
    if (rawComponents is List && rawComponents.isNotEmpty) {
      var hasActiveEarnings = false;
      double cfgBasic = 0;
      double cfgHra = 0;
      double cfgDa = 0;
      double cfgConv = 0;
      for (final item in rawComponents) {
        if (item is! Map) continue;
        if (item['active'] != true) continue;
        if ((item['type'] ?? '').toString().trim().toUpperCase() != 'EARNING') {
          continue;
        }
        if ((item['calculationMethod'] ?? '').toString().trim().toUpperCase() !=
            'PERCENTAGE') {
          continue;
        }
        final pctBase =
            (item['percentageBase'] ?? 'CTC').toString().trim().toUpperCase();
        if (pctBase != 'CTC') continue;
        final val = _num(item['defaultValue']);
        if (val <= 0) continue;
        final code = (item['code'] ?? '').toString().trim().toUpperCase();
        final name = (item['name'] ?? '').toString().trim();
        final lower = name.toLowerCase();
        if (code == 'BASIC' || lower.contains('basic')) {
          cfgBasic = val;
          hasActiveEarnings = true;
          if (name.isNotEmpty) basicName = name;
        } else if (code == 'HRA' || lower.contains('house rent')) {
          cfgHra = val;
          hasActiveEarnings = true;
          if (name.isNotEmpty) hraName = name;
        } else if (code == 'DA' || lower.contains('dearness')) {
          cfgDa = val;
          hasActiveEarnings = true;
          if (name.isNotEmpty) daName = name;
        } else if (code == 'CONV' ||
            code == 'CONVEYANCE' ||
            lower.contains('conveyance')) {
          cfgConv = val;
          hasActiveEarnings = true;
          if (name.isNotEmpty) convName = name;
        }
      }
      if (hasActiveEarnings) {
        basicPct = cfgBasic;
        hraPct = cfgHra;
        daPct = cfgDa;
        convPct = cfgConv;
      }
    }
    return (
      basicPct: basicPct,
      hraPct: hraPct,
      daPct: daPct,
      convPct: convPct,
      basicName: basicName,
      hraName: hraName,
      daName: daName,
      convName: convName,
    );
  }

  static Set<int> _resolveWeeklyOffDays(dynamic raw) {
    final days = <int>{};
    final parts = <String>[];
    if (raw is List) {
      for (final item in raw) {
        parts.add(item.toString().toLowerCase());
      }
    } else if (raw != null && raw.toString().trim().isNotEmpty) {
      parts.addAll(raw.toString().toLowerCase().split(RegExp(r'[,;/|]+')));
    }
    for (final p in parts) {
      final t = p.trim();
      if (t.contains('sun')) days.add(DateTime.sunday);
      if (t.contains('mon')) days.add(DateTime.monday);
      if (t.contains('tue')) days.add(DateTime.tuesday);
      if (t.contains('wed')) days.add(DateTime.wednesday);
      if (t.contains('thu')) days.add(DateTime.thursday);
      if (t.contains('fri')) days.add(DateTime.friday);
      if (t.contains('sat')) days.add(DateTime.saturday);
    }
    return days.isEmpty ? {DateTime.sunday} : days;
  }

  static bool _isUnpaidLeave(String type) {
    final l = type.toLowerCase();
    return l.contains('unpaid') ||
        l.contains('lop') ||
        l.contains('loss of pay');
  }

  static bool _isWfhOrOnDuty(String type) {
    final l = type.toLowerCase();
    return l.contains('work from home') ||
        l == 'wfh' ||
        l.contains('on duty') ||
        l.contains('field visit');
  }

  static bool _hasCompletedOut(dynamic raw) {
    final s = (raw ?? '').toString().trim().toLowerCase();
    return s.isNotEmpty &&
        s != '--:--' &&
        !s.contains('progress') &&
        !s.contains('missed') &&
        !s.contains('none');
  }

  static double _computeWorkedHours(Map<String, dynamic> att) {
    final mins = OvertimeCalculator.resolveWorkedMinutes(att);
    return mins > 0 ? mins / 60.0 : 0.0;
  }

  static int? _parseTimeMinutes(String raw) {
    final clean = raw.trim();
    if (clean.isEmpty || clean == '--:--' || clean == '-') return null;
    if (clean.contains('T') ||
        clean.endsWith('Z') ||
        RegExp(r'^\d{4}-\d{2}-\d{2}').hasMatch(clean)) {
      final dt = DateTime.tryParse(clean);
      if (dt != null) {
        final ist = dt.isUtc ||
                clean.endsWith('Z') ||
                RegExp(r'[+-]\d{2}:?\d{2}$').hasMatch(clean)
            ? dt.toUtc().add(const Duration(hours: 5, minutes: 30))
            : dt;
        return ist.hour * 60 + ist.minute;
      }
    }
    final m = RegExp(r'(\d{1,2}):(\d{2})(?::\d{2})?(?:\s*(AM|PM))?',
            caseSensitive: false)
        .firstMatch(clean);
    if (m == null) return null;
    var h = int.tryParse(m.group(1)!) ?? 0;
    final min = int.tryParse(m.group(2)!) ?? 0;
    final ap = (m.group(3) ?? '').toUpperCase();
    if (ap == 'PM' && h < 12) h += 12;
    if (ap == 'AM' && h == 12) h = 0;
    return h * 60 + min;
  }

  static String? _normalizeIsoDate(dynamic raw) {
    final s = (raw ?? '').toString().trim();
    if (s.isEmpty) return null;
    // Plain YYYY-MM-DD without timezone offset
    if (RegExp(r'^\d{4}-\d{2}-\d{2}$').hasMatch(s)) {
      return s;
    }
    // ISO timestamp with time + timezone offset -> convert to Asia/Kolkata (+05:30)
    // matching Web attendanceCalculationEngine.ts:259-264.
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
    final parsed = DateTime.tryParse(s);
    if (parsed != null) {
      final ist = parsed.isUtc
          ? parsed.add(const Duration(hours: 5, minutes: 30))
          : parsed;
      return DateFormat('yyyy-MM-dd').format(ist);
    }
    return null;
  }

  static double _num(dynamic value) {
    if (value is num) return value.toDouble();
    return double.tryParse('${value ?? ''}') ?? 0;
  }

  static double _firstPositive(List<dynamic> candidates) {
    for (final c in candidates) {
      final v = _num(c);
      if (v > 0) return v;
    }
    return 0;
  }

  static double _round2(double v) => (v * 100).roundToDouble() / 100;

  static int _parsePayrollMonthNum(dynamic raw) {
    if (raw is int && raw >= 1 && raw <= 12) return raw;
    final s = (raw ?? '').toString().trim();
    if (s.isEmpty) return 0;
    final direct = int.tryParse(s);
    if (direct != null && direct >= 1 && direct <= 12) return direct;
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
    return 0;
  }

  static String? _statutoryKindOf(Map<String, dynamic> comp) {
    final code = (comp['code'] ?? '').toString().trim().toUpperCase();
    final name = (comp['name'] ?? '').toString().trim().toLowerCase();
    final combined = '$code $name';
    if (const ['PF', 'EPF', 'ERF', 'PF_EMPLOYEE', 'EMPLOYEE_PF']
            .contains(code) ||
        combined.contains('provident fund') ||
        combined.contains('employee pf') ||
        combined.contains(' epf ')) {
      return 'PF';
    }
    if (const ['ESIC', 'ESI'].contains(code) ||
        combined.contains('state insurance') ||
        combined.contains('esic') ||
        combined.contains('esi contribution')) {
      return 'ESIC';
    }
    if (const ['PT', 'PROFESSIONAL_TAX'].contains(code) ||
        combined.contains('professional tax')) {
      return 'PT';
    }
    return null;
  }

  static double _evaluateSingleDeductionComponent({
    required Map<String, dynamic> comp,
    required Map<String, Object?> formulaContext,
    required double payableBasic,
    required double payableDa,
    required double payableConv,
    required double grossSalary,
    required double monthlyCtc,
    required double pfRate,
    required double esicRate,
    String? statutoryKind,
  }) {
    final method = (comp['calculationMethod'] ?? '')
        .toString()
        .trim()
        .toUpperCase();
    if (method == 'FORMULA') {
      final formula = (comp['formula'] ?? '').toString().trim();
      if (formula.isEmpty) {
        // Legacy configured PF/ESIC component without an explicit formula string:
        // fall back to standard statutory percentage on the canonical base.
        if (statutoryKind == 'PF') {
          final pfBase = payableBasic + payableDa + payableConv;
          return pfBase > 0 ? _round2(pfBase * (pfRate / 100.0)) : 0.0;
        }
        if (statutoryKind == 'ESIC') {
          return grossSalary > 0 ? _round2(grossSalary * (esicRate / 100.0)) : 0.0;
        }
        return 0.0;
      }
      try {
        final res =
            StatutoryFormulaEngine.evaluateFormula(formula, formulaContext);
        return res.roundedValue > 0 ? res.roundedValue : 0.0;
      } catch (_) {
        return 0.0;
      }
    }
    final val = _num(comp['defaultValue']);
    if (val <= 0) return 0.0;
    if (method == 'PERCENTAGE') {
      final base =
          (comp['percentageBase'] ?? 'GROSS').toString().trim().toUpperCase();
      final double baseAmt = switch (base) {
        'BASIC' => payableBasic,
        'CTC' => monthlyCtc,
        _ => grossSalary,
      };
      return _round2(baseAmt * (val / 100.0));
    }
    return _round2(val);
  }

  /// Evaluates EPF, ESIC, and PT mirroring Web `policyEngine.ts:2070-2220`:
  /// - Uses configured `payrollConfig.components` formulas & eligibility rules
  ///   (including `WAGES`, `MIN`/`MAX`/`CEIL`, `EPF_LIMIT`, `ESIC_LIMIT`,
  ///   `eligibilityLimitMode: SETTING`, and ESIC half-yearly continuation).
  /// - Falls back to legacy `pfPolicy` / `esicPolicy` / `enableProfessionalTax`
  ///   ONLY when no explicit statutory deduction components exist in `components`.
  static ({
    double epfDeduction,
    double esiDeduction,
    double professionalTax,
    String epfDescription,
    String esiDescription,
  }) _evaluateStatutoryComponents({
    required List<Map<String, dynamic>> components,
    required bool withPf,
    required bool pfActive,
    required bool esicActive,
    required double pfRate,
    required double esicRate,
    required double esicLimit,
    required double payableBasic,
    required double payableDa,
    required double payableConv,
    required double grossSalary,
    required double regularGrossExclOt,
    required double monthlyCtc,
    required double fullBasic,
    required double fullMonthWages,
    required Map<String, double> statutoryValues,
    required Map<String, Object?> formulaContext,
    required String empCode,
    required String empUuid,
    required bool isEsicContinuation,
    required Map<String, dynamic>? payrollConfig,
  }) {
    final activeDeductions = components
        .where((c) =>
            c['active'] != false &&
            (c['type'] ?? '').toString().trim().toUpperCase() == 'DEDUCTION')
        .toList(growable: false);

    Map<String, dynamic>? pfComp;
    Map<String, dynamic>? esicComp;
    Map<String, dynamic>? ptComp;
    for (final c in activeDeductions) {
      final kind = _statutoryKindOf(c);
      if (kind == 'PF' && pfComp == null) pfComp = c;
      if (kind == 'ESIC' && esicComp == null) esicComp = c;
      if (kind == 'PT' && ptComp == null) ptComp = c;
    }

    final hasConfiguredStatutory =
        pfComp != null || esicComp != null || ptComp != null;

    if (!hasConfiguredStatutory) {
      final pfBase = payableBasic + payableDa + payableConv;
      final epf = (withPf && pfActive && pfBase > 0)
          ? _round2(pfBase * (pfRate / 100.0))
          : 0.0;
      final esicCovered = withPf &&
          esicActive &&
          grossSalary > 0 &&
          (regularGrossExclOt <= esicLimit || grossSalary <= esicLimit);
      final esi = esicCovered ? _round2(grossSalary * (esicRate / 100.0)) : 0.0;
      final pt = _resolveProfessionalTax(
        payrollConfig: payrollConfig,
        grossSalary: grossSalary,
      );
      return (
        epfDeduction: epf,
        esiDeduction: esi,
        professionalTax: pt,
        epfDescription: '${_fmtDays(pfRate)}% of Basic + DA + Conveyance',
        esiDescription: '${_fmtDays(esicRate)}% of Gross Salary',
      );
    }

    double epf = 0.0;
    String epfDesc = '${_fmtDays(pfRate)}% Statutory EPF';
    if (pfComp != null && withPf && grossSalary > 0) {
      final pfEligible = StatutoryFormulaEngine.isComponentEligible(
        component: pfComp,
        monthlyCtc: monthlyCtc,
        fullBasic: fullBasic,
        grossSalary: grossSalary,
        fullMonthWages: fullMonthWages,
        statutoryValues: statutoryValues,
        empCode: empCode,
        empUuid: empUuid,
      );
      if (pfEligible) {
        epf = _evaluateSingleDeductionComponent(
          comp: pfComp,
          formulaContext: formulaContext,
          payableBasic: payableBasic,
          payableDa: payableDa,
          payableConv: payableConv,
          grossSalary: grossSalary,
          monthlyCtc: monthlyCtc,
          pfRate: pfRate,
          esicRate: esicRate,
          statutoryKind: 'PF',
        );
        final f = (pfComp['formula'] ?? '').toString().trim();
        if (f.isNotEmpty) epfDesc = f;
      }
    }

    double esi = 0.0;
    String esiDesc = '${_fmtDays(esicRate)}% Statutory ESIC';
    if (esicComp != null && withPf && grossSalary > 0) {
      final method = (esicComp['calculationMethod'] ?? '')
          .toString()
          .trim()
          .toUpperCase();
      final isStatutoryFlag = esicComp['isStatutory'] == true;
      bool esicEligible;
      if (isStatutoryFlag) {
        final limit =
            _firstPositive([esicComp['eligibilityLimit'], esicLimit]);
        esicEligible =
            isEsicContinuation || regularGrossExclOt <= limit || grossSalary <= limit;
      } else {
        esicEligible = StatutoryFormulaEngine.isComponentEligible(
          component: esicComp,
          monthlyCtc: monthlyCtc,
          fullBasic: fullBasic,
          grossSalary: grossSalary,
          fullMonthWages: fullMonthWages,
          statutoryValues: statutoryValues,
          empCode: empCode,
          empUuid: empUuid,
          isEsicContinuation: isEsicContinuation,
        );
        final eligType = (esicComp['eligibilityType'] ?? 'ALL')
            .toString()
            .trim()
            .toUpperCase();
        if (esicEligible && eligType == 'ALL' && method != 'FORMULA') {
          esicEligible = isEsicContinuation ||
              regularGrossExclOt <= esicLimit ||
              grossSalary <= esicLimit;
        }
      }
      if (esicEligible) {
        esi = _evaluateSingleDeductionComponent(
          comp: esicComp,
          formulaContext: formulaContext,
          payableBasic: payableBasic,
          payableDa: payableDa,
          payableConv: payableConv,
          grossSalary: grossSalary,
          monthlyCtc: monthlyCtc,
          pfRate: pfRate,
          esicRate: esicRate,
          statutoryKind: 'ESIC',
        );
        final f = (esicComp['formula'] ?? '').toString().trim();
        if (f.isNotEmpty) esiDesc = f;
      }
    }

    double pt = 0.0;
    if (ptComp != null && grossSalary > 0) {
      final ptEligible = StatutoryFormulaEngine.isComponentEligible(
        component: ptComp,
        monthlyCtc: monthlyCtc,
        fullBasic: fullBasic,
        grossSalary: grossSalary,
        fullMonthWages: fullMonthWages,
        statutoryValues: statutoryValues,
        empCode: empCode,
        empUuid: empUuid,
      );
      if (ptEligible) {
        pt = _evaluateSingleDeductionComponent(
          comp: ptComp,
          formulaContext: formulaContext,
          payableBasic: payableBasic,
          payableDa: payableDa,
          payableConv: payableConv,
          grossSalary: grossSalary,
          monthlyCtc: monthlyCtc,
          pfRate: pfRate,
          esicRate: esicRate,
          statutoryKind: 'PT',
        );
      }
    }

    return (
      epfDeduction: epf,
      esiDeduction: esi,
      professionalTax: pt,
      epfDescription: epfDesc,
      esiDescription: esiDesc,
    );
  }

  /// Mirrors Web `policyEngine.ts:975-1003` + `2123-2148`:
  /// - If `payrollConfig.components` has active statutory deduction components
  ///   (PF / ESIC / PT), Professional Tax applies ONLY if an active PT component
  ///   is configured in `components` (ignoring legacy `enableProfessionalTax`).
  /// - Otherwise falls back to `enableProfessionalTax == true` && `ptPolicy.enabled != false`.
  static double _resolveProfessionalTax({
    required Map<String, dynamic>? payrollConfig,
    required double grossSalary,
  }) {
    if (payrollConfig == null || grossSalary <= 0) return 0.0;

    final rawComponents = payrollConfig['components'];
    if (rawComponents is List && rawComponents.isNotEmpty) {
      bool hasConfiguredStatutory = false;
      Map<String, dynamic>? activePtComponent;

      for (final item in rawComponents) {
        if (item is! Map) continue;
        final comp = Map<String, dynamic>.from(item);
        if (comp['active'] != true) continue;
        if ((comp['type'] ?? '').toString().trim().toUpperCase() !=
            'DEDUCTION') {
          continue;
        }
        final code = (comp['code'] ?? '').toString().trim().toUpperCase();
        final name = (comp['name'] ?? '').toString().trim().toLowerCase();
        final combined = '$code $name';

        final isPf = const [
              'PF',
              'EPF',
              'ERF',
              'PF_EMPLOYEE',
              'EMPLOYEE_PF',
            ].contains(code) ||
            combined.contains('provident fund') ||
            combined.contains('employee pf') ||
            combined.contains(' epf ');
        final isEsic = const ['ESIC', 'ESI'].contains(code) ||
            combined.contains('state insurance') ||
            combined.contains('esic') ||
            combined.contains('esi contribution');
        final isPt = const ['PT', 'PROFESSIONAL_TAX'].contains(code) ||
            combined.contains('professional tax');

        if (isPf || isEsic || isPt) {
          hasConfiguredStatutory = true;
        }
        if (isPt) {
          activePtComponent = comp;
        }
      }

      if (hasConfiguredStatutory) {
        if (activePtComponent == null) return 0.0;
        final method = (activePtComponent['calculationMethod'] ?? '')
            .toString()
            .trim()
            .toUpperCase();
        final val = _num(activePtComponent['defaultValue']);
        if (method == 'PERCENTAGE' && val > 0) {
          return _round2(grossSalary * (val / 100.0));
        }
        return val > 0 ? _round2(val) : 0.0;
      }
    }

    final ptEnabled = payrollConfig['enableProfessionalTax'] == true &&
        (payrollConfig['ptPolicy'] is! Map ||
            (payrollConfig['ptPolicy'] as Map)['enabled'] != false);
    if (!ptEnabled) return 0.0;
    return _firstPositive([payrollConfig['standardPtAmount'], 200.0]);
  }

  static ({double deductionAmount, String ruleApplied})
      _evaluateLiveLateDeduction({
    required Map<String, Map<String, dynamic>> empAttByDate,
    required List<Map<String, dynamic>>? attendancePolicies,
    required Map<String, dynamic>? employee,
    required Map<String, dynamic> empProfile,
    required double fullBasic,
    required int calendarDays,
    List<Map<String, dynamic>>? shifts,
    List<Map<String, dynamic>>? shiftAssignments,
  }) {
    if (attendancePolicies == null || attendancePolicies.isEmpty) {
      return (deductionAmount: 0.0, ruleApplied: '');
    }
    final activePolicies = attendancePolicies
        .where((p) =>
            (p['status'] ?? '').toString().trim().toLowerCase() == 'active')
        .map((p) => Map<String, dynamic>.from(p))
        .toList();
    if (activePolicies.isEmpty) {
      return (deductionAmount: 0.0, ruleApplied: '');
    }

    final empCode = (employee?['employeeId'] ?? employee?['employee_id'] ?? '')
        .toString()
        .trim()
        .toLowerCase();
    final empUuid = (employee?['id'] ?? '').toString().trim().toLowerCase();
    final empDept = (employee?['department'] ?? empProfile['department'] ?? '')
        .toString()
        .trim()
        .toLowerCase();

    bool policyMatches(Map<String, dynamic> policy) {
      final scope = (policy['applicableTo'] ?? policy['applicability'] ?? 'ALL')
          .toString()
          .trim()
          .toUpperCase();
      if (scope == 'ALL' || scope == 'ALL_EMPLOYEES' || scope.isEmpty) {
        return true;
      }
      if (scope == 'DEPARTMENT' || scope == 'DEPARTMENTS') {
        final depts = policy['targetDepartments'] ?? policy['departments'];
        if (depts is List && depts.isNotEmpty) {
          return depts.any((d) => d.toString().trim().toLowerCase() == empDept);
        }
      }
      if (scope == 'EMPLOYEE' || scope == 'EMPLOYEES' || scope == 'SPECIFIC') {
        final emps = policy['targetEmployees'] ?? policy['employeeIds'];
        if (emps is List && emps.isNotEmpty) {
          return emps.any((e) => e.toString().trim().toLowerCase() == empCode);
        }
      }
      return true;
    }

    final policy = activePolicies.firstWhere(
      policyMatches,
      orElse: () => const <String, dynamic>{},
    );
    if (policy.isEmpty) {
      return (deductionAmount: 0.0, ruleApplied: '');
    }

    // Build shift lookup maps matching Web policyEngine.ts:563-609
    final shiftById = <String, Map<String, dynamic>>{};
    final shiftByName = <String, Map<String, dynamic>>{};
    for (final s in shifts ?? const <Map<String, dynamic>>[]) {
      final sid = (s['id'] ?? '').toString().trim().toLowerCase();
      final sName = (s['shiftName'] ?? s['shift_name'] ?? s['name'] ?? '')
          .toString()
          .trim()
          .toLowerCase();
      if (sid.isNotEmpty) shiftById[sid] = s;
      if (sName.isNotEmpty) shiftByName[sName] = s;
    }

    Map<String, dynamic>? empShift;
    for (final sa in shiftAssignments ?? const <Map<String, dynamic>>[]) {
      final st = (sa['status'] ?? 'ACTIVE').toString().trim().toUpperCase();
      if (st.isNotEmpty && st != 'ACTIVE') continue;
      final saEmp = (sa['employee_id'] ?? sa['employeeId'] ?? '')
          .toString()
          .trim()
          .toLowerCase();
      if (saEmp.isNotEmpty && (saEmp == empCode || saEmp == empUuid)) {
        final sid = (sa['shift_id'] ?? sa['shiftId'] ?? '')
            .toString()
            .trim()
            .toLowerCase();
        if (sid.isNotEmpty && shiftById.containsKey(sid)) {
          empShift = shiftById[sid];
          break;
        }
      }
    }
    if (empShift == null) {
      final workShiftRaw = (employee?['work_shift'] ??
              employee?['workShift'] ??
              empProfile['workShift'] ??
              (empProfile['shiftDetails'] is Map
                  ? (empProfile['shiftDetails'] as Map)['shiftName']
                  : null) ??
              '')
          .toString()
          .trim()
          .toLowerCase();
      if (workShiftRaw.isNotEmpty) {
        empShift = shiftById[workShiftRaw] ?? shiftByName[workShiftRaw];
      }
    }

    // Flexible & Tracking Field employees are exempt from fixed-shift late penalties
    final attMethod = (employee?['attendance_method'] ??
            employee?['attendanceMethod'] ??
            empProfile['attendanceMethod'] ??
            '')
        .toString()
        .trim()
        .toLowerCase();
    if (const [
      'flexible',
      'tracking field',
      'tracking_field',
      'tracking field (new)',
      'permanent field',
      'exempt',
    ].contains(attMethod)) {
      return (deductionAmount: 0.0, ruleApplied: '');
    }

    final graceMins = _num(policy['graceTimeMinutes']).toInt() > 0
        ? _num(policy['graceTimeMinutes']).toInt()
        : 10;
    final policyStart = (policy['startTime'] ?? '09:30').toString();
    final defaultStartMins = _parseTimeMinutes(policyStart) ?? (9 * 60 + 30);

    ({int startMins, double shiftHrs}) resolveRecordShift(
        Map<String, dynamic> rec) {
      Map<String, dynamic>? matched;
      final recShiftId = (rec['shift_id'] ?? rec['shiftId'] ?? '')
          .toString()
          .trim()
          .toLowerCase();
      if (recShiftId.isNotEmpty) matched = shiftById[recShiftId];
      if (matched == null) {
        final recShiftName = (rec['shiftName'] ?? rec['shift_name'] ?? '')
            .toString()
            .trim()
            .toLowerCase();
        if (recShiftName.isNotEmpty) matched = shiftByName[recShiftName];
      }
      matched ??= empShift;

      int startMins = defaultStartMins;
      double shiftHrs = 9.0;
      if (matched != null) {
        final wh =
            _firstPositive([matched['workingHours'], matched['working_hours']]);
        if (wh > 0) shiftHrs = wh;
        final st = (matched['startTime'] ?? matched['start_time'] ?? '')
            .toString()
            .trim();
        final et =
            (matched['endTime'] ?? matched['end_time'] ?? '').toString().trim();
        final parsedStart = st.isNotEmpty ? _parseTimeMinutes(st) : null;
        if (parsedStart != null) startMins = parsedStart;
        final parsedEnd = et.isNotEmpty ? _parseTimeMinutes(et) : null;
        if (wh <= 0 && parsedStart != null && parsedEnd != null) {
          final diff = parsedEnd >= parsedStart
              ? parsedEnd - parsedStart
              : parsedEnd + 1440 - parsedStart;
          if (diff > 0) shiftHrs = diff / 60.0;
        }
      }
      return (startMins: startMins, shiftHrs: shiftHrs);
    }

    int lateCount = 0;
    for (final rec in empAttByDate.values) {
      final st = (rec['status'] ?? '').toString().trim().toLowerCase();
      if (st == 'absent' ||
          st == 'holiday' ||
          st == 'week off' ||
          st == 'weekly off' ||
          st == 'on leave' ||
          st == 'paid leave' ||
          st == 'unpaid leave' ||
          st == 'half day' ||
          st == 'half-day' ||
          st == 'hd' ||
          st == 'missing punch' ||
          st == 'missed punch' ||
          st == 'missed punch-in' ||
          st == 'missed punch-out' ||
          st == 'mu' ||
          st == 'pending' ||
          rec['waiveLate'] == true ||
          rec['waive_late'] == true) {
        continue;
      }
      final shiftInfo = resolveRecordShift(rec);
      final hasOut = _hasCompletedOut(rec['check_out'] ?? rec['checkOut']);
      final workedHrs = _computeWorkedHours(rec);
      if (!_isManualOverride(rec) &&
          hasOut &&
          workedHrs > 0 &&
          workedHrs < shiftInfo.shiftHrs * 0.7) {
        // Half-Day by worked hours already deducts 0.5 day LOP — never double-charge Late Deduction
        continue;
      }
      final rawIn = (rec['check_in'] ?? rec['checkIn'] ?? '').toString().trim();
      bool isLate = false;
      if (rawIn.isNotEmpty && rawIn != '--:--') {
        final inMins = _parseTimeMinutes(rawIn);
        if (inMins != null) {
          isLate = inMins > (shiftInfo.startMins + graceMins);
        }
      } else {
        final lateSt = (rec['late_status'] ?? rec['lateStatus'] ?? '')
            .toString()
            .trim()
            .toLowerCase();
        isLate = st == 'late' ||
            (lateSt.isNotEmpty &&
                lateSt != 'on time' &&
                lateSt != 'on-time' &&
                lateSt != 'ontime' &&
                lateSt != 'within grace' &&
                lateSt != 'early' &&
                lateSt != 'n/a' &&
                lateSt != 'none');
      }
      if (isLate) lateCount++;
    }

    if (lateCount == 0) {
      return (deductionAmount: 0.0, ruleApplied: '');
    }

    final allowedCount = policy['allowedLateCount'] != null
        ? _num(policy['allowedLateCount']).toInt()
        : 3;
    final halfDayEnabled =
        (policy['halfDayRuleEnabled'] ?? policy['halfDayTriggerEnabled']) ==
            true;
    final lopEnabled =
        (policy['lopRuleEnabled'] ?? policy['lopTriggerEnabled']) == true;

    if (!halfDayEnabled && !lopEnabled) {
      return (deductionAmount: 0.0, ruleApplied: '');
    }

    final halfDayThreshold = policy['halfDayThresholdCount'] != null
        ? _num(policy['halfDayThresholdCount']).toInt()
        : 4;
    final lopThreshold = policy['lopThresholdCount'] != null
        ? _num(policy['lopThresholdCount']).toInt()
        : 6;

    int halfDays = 0;
    int lopDays = 0;
    for (var k = 1; k <= lateCount; k++) {
      if (k <= allowedCount) continue;
      if (lopEnabled && k >= lopThreshold) {
        lopDays++;
      } else if (halfDayEnabled && k >= halfDayThreshold) {
        halfDays++;
      }
    }
    if (halfDays == 0 && lopDays == 0) {
      return (deductionAmount: 0.0, ruleApplied: '');
    }

    final dailySalary =
        calendarDays > 0 ? fullBasic / calendarDays : fullBasic / 30.0;
    // Match Web policyEngine.ts:854 (`Math.max(0, Math.round(deductionAmount))`)
    final ded =
        (lopDays * dailySalary + halfDays * dailySalary * 0.5).roundToDouble();
    final parts = <String>['$allowedCount Free'];
    if (halfDays > 0) parts.add('$halfDays Half-Day penalty');
    if (lopDays > 0) parts.add('$lopDays Loss of Pay (LOP) penalty');
    return (
      deductionAmount: ded,
      ruleApplied: '${parts.join(', ')} ($lateCount late entries)',
    );
  }

  static String _fmtDays(double value) => value == value.roundToDouble()
      ? '${value.toInt()}'
      : value.toStringAsFixed(1);

  /// Reconciles a Web-processed payroll record (which already carries Web's
  /// authoritative `earningsBreakdown` / `deductionsBreakdown`) with live
  /// calendar attendance counters & employee profile metadata — mirroring Web
  /// `PayrollManagement.tsx` (`getRecordCalendarSummary` + `getPayslipRows`)
  /// so Mobile Gross Earnings, Deductions, Net Pay, Attendance Summary, and
  /// PF/ESIC exemption labels match Web 100% down to the paisa.
  static Map<String, dynamic> reconcileWebRecord({
    required Map<String, dynamic> record,
    Map<String, dynamic>? employee,
    required List<Map<String, dynamic>> monthAttendance,
    required List<Map<String, dynamic>> approvedLeaves,
    required Set<String> holidayDates,
    required int month,
    required int year,
    Map<String, dynamic>? payrollConfig,
    List<Map<String, dynamic>>? attendancePolicies,
    List<Map<String, dynamic>>? loanRecords,
    List<Map<String, dynamic>>? shifts,
    List<Map<String, dynamic>>? shiftAssignments,
    DateTime? todayOverride,
  }) {
    final safeMonth = month.clamp(1, 12);
    final defaultCalDays = DateTime(year, safeMonth + 1, 0).day;

    // 1. Run live calendar attendance & profile hydration (mirrors Web
    //    PayrollManagement.tsx:541 `calculateCalendarDayPayrollAttendance`).
    final live = recalculateRecord(
      record: record,
      employee: employee,
      monthAttendance: monthAttendance,
      approvedLeaves: approvedLeaves,
      holidayDates: holidayDates,
      month: safeMonth,
      year: year,
      payrollConfig: payrollConfig,
      attendancePolicies: attendancePolicies,
      loanRecords: loanRecords,
      shifts: shifts,
      shiftAssignments: shiftAssignments,
      todayOverride: todayOverride,
    );

    final hasExplicitCal = record['_hasExplicitCalendarSummary'] == true;
    final empCode = (record['employeeId'] ??
            record['employee_id'] ??
            employee?['employeeId'] ??
            employee?['employee_id'] ??
            '')
        .toString()
        .trim()
        .toLowerCase();
    final empUuid = (employee?['id'] ?? record['employeeDbId'] ?? '')
        .toString()
        .trim()
        .toLowerCase();
    final empName = (record['employeeName'] ?? employee?['name'] ?? '')
        .toString()
        .trim()
        .toLowerCase();

    bool hasEmpAttendance = false;
    for (final att in monthAttendance) {
      final aId = (att['employee_id'] ?? att['employeeId'] ?? '')
          .toString()
          .trim()
          .toLowerCase();
      final aName = (att['employee_name'] ?? att['employeeName'] ?? '')
          .toString()
          .trim()
          .toLowerCase();
      if ((aId.isNotEmpty && (aId == empCode || aId == empUuid)) ||
          (aName.isNotEmpty && empName.isNotEmpty && aName == empName)) {
        hasEmpAttendance = true;
        break;
      }
    }

    // Parse "Paid X/Y days" from Web's earningsBreakdown descriptions as fallback
    // when live attendance rows are unavailable (e.g., restricted employee scope).
    final rawEarnings = record['earningsBreakdown'] is List
        ? (record['earningsBreakdown'] as List)
            .whereType<Map>()
            .map((e) => Map<String, dynamic>.from(e))
            .toList(growable: false)
        : const <Map<String, dynamic>>[];
    double? descPaidDays;
    double? descCalDays;
    final paidRegex =
        RegExp(r'Paid\s+([\d.]+)/([\d.]+)\s+days', caseSensitive: false);
    for (final line in rawEarnings) {
      final m = paidRegex.firstMatch('${line['description'] ?? ''}');
      if (m != null) {
        descPaidDays = double.tryParse(m.group(1) ?? '');
        descCalDays = double.tryParse(m.group(2) ?? '');
        if (descPaidDays != null && descCalDays != null) break;
      }
    }

    double calendarDays;
    double workingDays;
    double presentDays;
    double paidWeekOffDays;
    double paidHolidayDays;
    double paidLeaveDays;
    double lopDays;
    double totalPaidDays;

    if (hasExplicitCal) {
      calendarDays =
          _num(record['calendarDays'] ?? record['calendarDaysInMonth']);
      if (calendarDays <= 0) calendarDays = defaultCalDays.toDouble();
      workingDays =
          _num(record['workingDays'] ?? record['scheduledWorkingDays']);
      presentDays = _num(record['presentDays']);
      paidWeekOffDays = _num(record['paidWeekOffDays']);
      paidHolidayDays = _num(record['paidHolidayDays']);
      paidLeaveDays = _num(record['paidLeaveDays'] ?? record['paidLeaves']);
      lopDays = _num(record['lopDays'] ?? record['unpaidLeaves']);
      totalPaidDays = _num(record['totalPaidDays'] ?? record['paidDays']);
      if (totalPaidDays <= 0 && calendarDays > 0) {
        totalPaidDays = (calendarDays - lopDays).clamp(0.0, calendarDays);
      }
    } else if (hasEmpAttendance) {
      calendarDays = _num(live['calendarDays']);
      if (calendarDays <= 0) calendarDays = defaultCalDays.toDouble();
      workingDays = _num(live['workingDays']);
      presentDays = _num(live['presentDays']);
      paidWeekOffDays = _num(live['paidWeekOffDays']);
      paidHolidayDays = _num(live['paidHolidayDays']);
      paidLeaveDays = _num(live['paidLeaveDays']);
      lopDays = _num(live['lopDays']);
      totalPaidDays = _num(live['totalPaidDays']);
    } else {
      calendarDays = descCalDays ??
          (_num(record['calendarDays']) > 0
              ? _num(record['calendarDays'])
              : defaultCalDays.toDouble());
      totalPaidDays = descPaidDays ??
          (_num(record['totalPaidDays'] ?? record['paidDays']) > 0
              ? _num(record['totalPaidDays'] ?? record['paidDays'])
              : calendarDays);
      lopDays = _num(record['lopDays'] ?? record['unpaidLeaves']);
      if (lopDays == 0 && totalPaidDays < calendarDays) {
        lopDays =
            _round2((calendarDays - totalPaidDays).clamp(0.0, calendarDays));
      }
      paidWeekOffDays = _num(record['paidWeekOffDays']);
      paidHolidayDays = _num(record['paidHolidayDays']);
      paidLeaveDays = _num(record['paidLeaveDays'] ?? record['paidLeaves']);
      workingDays = _num(record['workingDays']);
      presentDays = _num(record['presentDays']);
    }

    // 2. Preserve Web's exact earningsBreakdown rows & sync "Paid X/Y days"
    //    caption (mirrors PayrollManagement.tsx:575-580).
    final paidStr = _fmtDays(totalPaidDays);
    final calStr = _fmtDays(calendarDays);
    final normalizedEarnings = <Map<String, dynamic>>[];
    for (final line in rawEarnings) {
      final name =
          (line['name'] ?? line['label'] ?? 'Earning').toString().trim();
      final rawDesc = (line['description'] ?? '').toString().trim();
      final desc = rawDesc.isNotEmpty
          ? rawDesc.replaceAll(paidRegex, 'Paid $paidStr/$calStr days')
          : rawDesc;
      final amt = _round2(_num(line['amount']));
      normalizedEarnings.add({
        ...line,
        'name': name,
        'label': name,
        'description': desc,
        'amount': amt,
      });
    }

    // Reconcile Gross Earnings strictly from earningsBreakdown sum (matches
    // Web PayrollManagement.tsx:715: `earnings.reduce(...) || toNum(p.grossSalary)`).
    final earningsSum = _round2(
      normalizedEarnings.fold<double>(
          0.0, (s, item) => s + _num(item['amount'])),
    );
    final savedGross = _num(record['grossSalary'] ?? record['gross_salary']);
    final grossSalary = earningsSum > 0 ? earningsSum : _round2(savedGross);

    // Sync component totals from earningsBreakdown so list cards & personal
    // Salary Summary match the Official Payslip identically.
    double lineAmountMatching(RegExp pattern, double fallback) {
      for (final item in normalizedEarnings) {
        final lbl = (item['name'] ?? '').toString();
        if (pattern.hasMatch(lbl)) {
          final v = _num(item['amount']);
          if (v > 0) return v;
        }
      }
      return fallback;
    }

    final basicSalary = lineAmountMatching(
      RegExp(r'\bbasic\b', caseSensitive: false),
      _num(record['basicSalary'] ?? record['basic_salary']),
    );
    final hra = lineAmountMatching(
      RegExp(r'house\s*rent|\bhra\b', caseSensitive: false),
      _num(record['hra']),
    );
    final da = lineAmountMatching(
      RegExp(r'dearness|\bda\b', caseSensitive: false),
      _num(record['da']),
    );
    final conveyance = lineAmountMatching(
      RegExp(r'conveyance|\bconv\b', caseSensitive: false),
      _num(record['conveyance']),
    );
    final otAmount = lineAmountMatching(
      RegExp(r'overtime|\bot\b', caseSensitive: false),
      _num(record['overtimeAmount'] ?? record['otVariableAmount']),
    );
    final bonus = lineAmountMatching(
      RegExp(r'^bonus$', caseSensitive: false),
      _num(record['bonus']),
    );
    final attendanceBonus = lineAmountMatching(
      RegExp(r'attendance\s*bonus', caseSensitive: false),
      _num(record['attendanceBonus']),
    );

    // 3. Reconcile Deductions Breakdown & statutory exemption labels strictly
    //    matching Web PayrollManagement.tsx:668-718.
    final withPf = live['withPf'] == true;
    final rawDeds = record['deductionsBreakdown'] is List
        ? (record['deductionsBreakdown'] as List)
            .whereType<Map>()
            .map((e) => Map<String, dynamic>.from(e))
            .toList(growable: false)
        : const <Map<String, dynamic>>[];

    final deds = <Map<String, dynamic>>[];
    for (final line in rawDeds) {
      final name =
          (line['name'] ?? line['label'] ?? 'Deduction').toString().trim();
      final desc = (line['description'] ?? '').toString().trim();
      final amt = _round2(_num(line['amount']));
      deds.add({
        ...line,
        'name': name,
        'label': name,
        'description': desc,
        'amount': amt,
      });
    }

    final savedPf = _round2(_num(record['pfAmount'] ?? record['epfDeduction']));
    final savedEsi =
        _round2(_num(record['esicAmount'] ?? record['esiDeduction']));
    final savedPt = _round2(_num(record['professionalTax']));
    final savedLate = _round2(_num(record['lateAttendanceDeduction']));
    final savedAdv =
        _round2(_num(record['advanceRecovery'] ?? record['advanceDeduction']));
    final savedLoan =
        _round2(_num(record['loanRecovery'] ?? record['loanDeduction']));

    if (deds.isEmpty) {
      if (savedPf > 0) {
        deds.add({
          'name': 'EPF Employee Contribution',
          'label': 'EPF Employee Contribution',
          'description': 'As per Payroll Settings PF formula',
          'amount': savedPf,
        });
      }
      if (savedEsi > 0) {
        deds.add({
          'name': 'ESIC Employee Contribution',
          'label': 'ESIC Employee Contribution',
          'description': 'As per Payroll Settings ESIC formula',
          'amount': savedEsi,
        });
      }
      if (savedPt > 0) {
        deds.add({
          'name': 'Professional Tax',
          'label': 'Professional Tax',
          'description': '',
          'amount': savedPt,
        });
      }
      if (savedLate > 0) {
        deds.add({
          'name': 'Late Attendance Deduction',
          'label': 'Late Attendance Deduction',
          'description': (record['latePolicyDetails'] ?? '').toString().trim(),
          'amount': savedLate,
        });
      }
      if (savedAdv + savedLoan > 0) {
        deds.add({
          'name': 'Advance Salary / Loan Recovery',
          'label': 'Advance Salary / Loan Recovery',
          'description': '',
          'amount': _round2(savedAdv + savedLoan),
        });
      }
    }

    final pfRegex =
        RegExp(r'provident|epf|\berf\b|\bpf\b', caseSensitive: false);
    final esiRegex = RegExp(r'insurance|esic|\besi\b', caseSensitive: false);
    final hasPf = deds.any((row) => pfRegex.hasMatch('${row['name']}'));
    final hasEsi = deds.any((row) => esiRegex.hasMatch('${row['name']}'));

    if (withPf) {
      if (!hasPf && savedPf > 0) {
        deds.add({
          'name': 'EPF Employee Contribution',
          'label': 'EPF Employee Contribution',
          'description': 'As per Payroll Settings PF formula',
          'amount': savedPf,
        });
      }
      if (!hasEsi && savedEsi > 0) {
        deds.add({
          'name': 'ESIC Employee Contribution',
          'label': 'ESIC Employee Contribution',
          'description': 'As per Payroll Settings ESIC formula',
          'amount': savedEsi,
        });
      }
    } else {
      if (!hasPf) {
        deds.add({
          'name': 'EPF Employee Contribution',
          'label': 'EPF Employee Contribution',
          'description': 'Exempt (Without PF/ESIC Scheme — Employee Profile)',
          'amount': 0.0,
        });
      }
      if (!hasEsi) {
        deds.add({
          'name': 'ESIC Contribution',
          'label': 'ESIC Contribution',
          'description': 'Exempt (Without PF/ESIC Scheme — Employee Profile)',
          'amount': 0.0,
        });
      }
    }

    final seenKeys = <String>{};
    final uniqueDeds = <Map<String, dynamic>>[];
    for (final d in deds) {
      final lbl = (d['name'] ?? '').toString().trim();
      final k = pfRegex.hasMatch(lbl)
          ? 'PF_STATUTORY'
          : esiRegex.hasMatch(lbl)
              ? 'ESI_STATUTORY'
              : lbl.toLowerCase();
      if (seenKeys.add(k)) {
        uniqueDeds.add(d);
      }
    }

    final derivedDeds = _round2(
      uniqueDeds.fold<double>(0.0, (s, item) => s + _num(item['amount'])),
    );
    final savedTotalDed =
        _round2(_num(record['totalDeductions'] ?? record['total_deductions']));
    final totalDeductions = derivedDeds > 0
        ? derivedDeds
        : (savedTotalDed > 0 ? savedTotalDed : 0.0);
    final netSalary = _round2(
      (grossSalary - totalDeductions).clamp(0.0, double.infinity),
    );

    double dedMatching(RegExp pattern, double fallback) {
      for (final item in uniqueDeds) {
        if (pattern.hasMatch('${item['name']}')) {
          return _num(item['amount']);
        }
      }
      return fallback;
    }

    return <String, dynamic>{
      ...live,
      ...record,
      if (live['_hasEmbeddedProfile'] == true) '_hasEmbeddedProfile': true,
      if ('${live['employeeName'] ?? ''}'.trim().isNotEmpty)
        'employeeName': live['employeeName'],
      if ('${live['designation'] ?? ''}'.trim().isNotEmpty)
        'designation': live['designation'],
      if ('${live['department'] ?? ''}'.trim().isNotEmpty)
        'department': live['department'],
      if ('${live['joiningDate'] ?? ''}'.trim().isNotEmpty)
        'joiningDate': live['joiningDate'],
      if ('${live['bankName'] ?? ''}'.trim().isNotEmpty)
        'bankName': live['bankName'],
      if ('${live['accountNumber'] ?? ''}'.trim().isNotEmpty)
        'accountNumber': live['accountNumber'],
      if ('${live['ifscCode'] ?? ''}'.trim().isNotEmpty)
        'ifscCode': live['ifscCode'],
      if ('${live['panNumber'] ?? ''}'.trim().isNotEmpty)
        'panNumber': live['panNumber'],
      if ('${live['uanNumber'] ?? ''}'.trim().isNotEmpty)
        'uanNumber': live['uanNumber'],
      if (_num(live['monthlyCtc']) > 0) 'monthlyCtc': live['monthlyCtc'],
      if (_num(live['monthlySalary']) > 0)
        'monthlySalary': live['monthlySalary'],
      'withPf': withPf,
      'basicSalary': basicSalary,
      'hra': hra,
      'da': da,
      'conveyance': conveyance,
      'bonus': bonus,
      'attendanceBonus': attendanceBonus,
      'overtimeAmount': otAmount,
      'grossSalary': grossSalary,
      'pfAmount': dedMatching(pfRegex, savedPf),
      'epfDeduction': dedMatching(pfRegex, savedPf),
      'esicAmount': dedMatching(esiRegex, savedEsi),
      'esiDeduction': dedMatching(esiRegex, savedEsi),
      'professionalTax': dedMatching(
          RegExp(r'professional\s*tax|\bpt\b', caseSensitive: false), savedPt),
      'lateAttendanceDeduction':
          dedMatching(RegExp(r'late', caseSensitive: false), savedLate),
      'totalDeductions': totalDeductions,
      'netSalary': netSalary,
      'amountInWords': IndianAmountWords.format(netSalary),
      'calendarDays': calendarDays,
      'workingDays': workingDays,
      'presentDays': presentDays,
      'paidWeekOffDays': paidWeekOffDays,
      'paidHolidayDays': paidHolidayDays,
      'paidLeaveDays': paidLeaveDays,
      'lopDays': lopDays,
      'totalPaidDays': totalPaidDays,
      'earningsBreakdown': normalizedEarnings,
      'deductionsBreakdown': uniqueDeds,
    };
  }
}

class _LeaveDayInfo {
  const _LeaveDayInfo({
    required this.isUnpaid,
    required this.isHalfDay,
    required this.isWfh,
  });

  final bool isUnpaid;
  final bool isHalfDay;
  final bool isWfh;
}

class _DaySlot {
  _DaySlot({
    required this.dateIso,
    required this.isEligible,
    required this.isWeeklyOff,
    required this.isEffectiveHoliday,
    required this.isWorkingDay,
    required this.isExplicitSandwichUnpaid,
  });

  final String dateIso;
  final bool isEligible;
  final bool isWeeklyOff;
  final bool isEffectiveHoliday;
  final bool isWorkingDay;
  final bool isExplicitSandwichUnpaid;
  double present = 0;
  double paidLeave = 0;
  double lop = 0;
  bool hasLeaveOrAbsence = false;
  bool isUnpaidLeaveOrAbsence = false;
}
