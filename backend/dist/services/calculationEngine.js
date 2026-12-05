import { Decimal } from 'decimal.js';
import { isComponentEligible, validateComponentEligibility } from './componentEligibilityEngine.js';
import { formatHoursAndMinutes, roundOtMinutesToNearest30MidpointDown, resolvePolicyDailyOtConfig, calculateDailyOvertimeFromWorkedMinutes, } from './shiftAttendanceEngine.js';
export { roundOtMinutesToNearest30MidpointDown, resolvePolicyDailyOtConfig, calculateDailyOvertimeFromWorkedMinutes, };
import { evaluateMonthlyLatePolicyForPayroll } from './latePolicyService.js';
import { amountToIndianWords } from '../utils/amountInWords.js';
// Configure Decimal precision for financial calculations
Decimal.set({ precision: 28, rounding: Decimal.ROUND_HALF_UP });
const DEFAULT_OT_ELIGIBLE_DEPARTMENTS = new Set([
    'floor',
    'dispatch loading',
]);
/**
 * Authoritative helper to identify the Company Owner / CEO.
 * CEO is exempt from attendance tracking, punch-in/out, face attendance,
 * overtime calculations, and attendance-based salary adjustments.
 */
export function isCeoOrOwnerEmployee(empOrUser) {
    if (!empOrUser)
        return false;
    const empId = String(empOrUser.employeeId || empOrUser.employee_id || empOrUser.id || '').trim().toUpperCase();
    const role = String(empOrUser.role || '').trim().toUpperCase();
    const dept = String(empOrUser.department || empOrUser.departmentName || empOrUser.department_name || '').trim().toUpperCase();
    const desig = String(empOrUser.designation || '').trim().toUpperCase();
    return (role === 'CEO' ||
        dept === 'CEO' ||
        desig === 'CEO' ||
        desig.includes('CHIEF EXECUTIVE') ||
        desig.includes('OWNER') ||
        desig.includes('MANAGING DIRECTOR') ||
        empId === 'VRM-001' ||
        empId === 'EMP-000');
}
export function isDefaultOtEligibleDepartment(departmentName) {
    if (!departmentName)
        return false;
    return DEFAULT_OT_ELIGIBLE_DEPARTMENTS.has(departmentName.trim().toLowerCase());
}
/**
 * Automatically determines whether the selected payroll month contains 28, 29, 30 or 31 days.
 */
export function getCalendarDaysInMonth(month, year) {
    const m = Math.max(1, Math.min(12, Math.floor(Number(month) || 1)));
    const y = Number(year) || new Date().getFullYear();
    return new Date(y, m, 0).getDate();
}
export function countWeeklyOffDaysInMonth(month, year, weeklyOffDayIndex = 0) {
    const calendarDays = getCalendarDaysInMonth(month, year);
    let count = 0;
    for (let d = 1; d <= calendarDays; d++) {
        const dayOfWeek = new Date(year, month - 1, d).getDay();
        if (dayOfWeek === weeklyOffDayIndex)
            count++;
    }
    return count;
}
const DAYS_OF_WEEK_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const DAY_NAME_ALIASES = {
    sun: 'Sunday',
    sunday: 'Sunday',
    mon: 'Monday',
    monday: 'Monday',
    tue: 'Tuesday',
    tues: 'Tuesday',
    tuesday: 'Tuesday',
    wed: 'Wednesday',
    wednesday: 'Wednesday',
    thu: 'Thursday',
    thur: 'Thursday',
    thurs: 'Thursday',
    thursday: 'Thursday',
    fri: 'Friday',
    friday: 'Friday',
    sat: 'Saturday',
    saturday: 'Saturday',
};
const ORDINAL_MAP = {
    first: 1,
    second: 2,
    third: 3,
    fourth: 4,
    fifth: 5,
    last: -1,
};
/**
 * Normalizes any date string ('YYYY-MM-DD', 'DD/MM/YYYY', 'DD-MM-YYYY', ISO timestamp) into 'YYYY-MM-DD'.
 */
export function normalizeDateToISO(dateInput) {
    if (!dateInput)
        return null;
    if (dateInput instanceof Date && !isNaN(dateInput.getTime())) {
        const y = dateInput.getFullYear();
        const m = String(dateInput.getMonth() + 1).padStart(2, '0');
        const d = String(dateInput.getDate()).padStart(2, '0');
        return `${y}-${m}-${d}`;
    }
    const clean = String(dateInput).trim();
    if (!clean || clean === '—' || clean === '-' || clean === 'N/A')
        return null;
    // YYYY-MM-DD or ISO datetime
    const isoMatch = clean.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (isoMatch) {
        const y = isoMatch[1];
        const m = String(Number(isoMatch[2])).padStart(2, '0');
        const d = String(Number(isoMatch[3])).padStart(2, '0');
        return `${y}-${m}-${d}`;
    }
    // DD/MM/YYYY or DD-MM-YYYY
    const dmyMatch = clean.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/);
    if (dmyMatch) {
        const d = String(Number(dmyMatch[1])).padStart(2, '0');
        const m = String(Number(dmyMatch[2])).padStart(2, '0');
        const y = dmyMatch[3];
        return `${y}-${m}-${d}`;
    }
    return null;
}
function parseFixedWeeklyOffNames(offDaysInput, includeOrdinal = true) {
    if (!offDaysInput)
        return [];
    if (Array.isArray(offDaysInput)) {
        return offDaysInput
            .map(v => DAY_NAME_ALIASES[String(v || '').trim().toLowerCase()] || String(v || '').trim())
            .filter(Boolean);
    }
    const source = String(offDaysInput)
        .replace(/\bonly\b/gi, ' ')
        .replace(/\boff\b/gi, ' ')
        .replace(/\bweekly\b/gi, ' ');
    const parts = source
        .split(/[,;+&]|\band\b|\+/i)
        .map(p => p.trim())
        .filter(Boolean);
    const matched = [];
    for (const part of parts) {
        const lower = part.toLowerCase();
        const hasOrdinal = /\b(1st|2nd|3rd|4th|5th|first|second|third|fourth|fifth|last|alternate)\b/.test(lower);
        if (hasOrdinal && !includeOrdinal)
            continue;
        if (DAY_NAME_ALIASES[lower]) {
            matched.push(DAY_NAME_ALIASES[lower]);
            continue;
        }
        const fullDay = DAYS_OF_WEEK_NAMES.find(day => new RegExp(`\\b${day.toLowerCase()}\\b`).test(lower));
        if (fullDay) {
            matched.push(fullDay);
            continue;
        }
        const shortAlias = Object.keys(DAY_NAME_ALIASES).find(alias => new RegExp(`\\b${alias}\\b`).test(lower));
        if (shortAlias) {
            matched.push(DAY_NAME_ALIASES[shortAlias]);
        }
    }
    return Array.from(new Set(matched));
}
function checkDateWeeklyOffByRuleString(date, offRule) {
    const dayName = DAYS_OF_WEEK_NAMES[date.getDay()];
    if (Array.isArray(offRule)) {
        const normList = parseFixedWeeklyOffNames(offRule, true);
        return normList.includes(dayName);
    }
    const ruleStr = String(offRule || '').trim();
    if (!ruleStr)
        return false;
    const fixedDays = parseFixedWeeklyOffNames(ruleStr, false);
    if (fixedDays.includes(dayName))
        return true;
    const lower = ruleStr.toLowerCase();
    const mentionsDay = new RegExp(`\\b${dayName.toLowerCase()}\\b|\\b${dayName.slice(0, 3).toLowerCase()}\\b`).test(lower);
    if (!mentionsDay)
        return false;
    const occurrence = Math.floor((date.getDate() - 1) / 7) + 1;
    const nextWeek = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 7);
    const isLast = nextWeek.getMonth() !== date.getMonth();
    const ordinalNums = [...lower.matchAll(/\b([1-5])(?:st|nd|rd|th)\b/g)].map(m => Number(m[1]));
    const wordNums = Object.entries(ORDINAL_MAP)
        .filter(([w]) => new RegExp(`\\b${w}\\b`).test(lower))
        .map(([, v]) => v);
    const ordinals = [...ordinalNums, ...wordNums];
    if (/\balternate\b/.test(lower)) {
        ordinals.push(2, 4);
    }
    return ordinals.some(v => v === occurrence || (v === -1 && isLast));
}
/**
 * Determines whether a given calendar date is an employee-specific weekly off.
 * Hierarchy:
 * 1. Employee-specific weeklyOff rule (string or string[])
 * 2. Company Week-Off Calendar schedule (weeklySchedules)
 * 3. Default fallback: Sunday
 */
export function isDateEmployeeWeeklyOff(date, weeklyOffRule, weeklySchedules) {
    const dayName = DAYS_OF_WEEK_NAMES[date.getDay()];
    if (weeklyOffRule && (Array.isArray(weeklyOffRule) ? weeklyOffRule.length > 0 : String(weeklyOffRule).trim().length > 0)) {
        return {
            isWeeklyOff: checkDateWeeklyOffByRuleString(date, weeklyOffRule),
            dayName,
        };
    }
    if (Array.isArray(weeklySchedules) && weeklySchedules.length > 0) {
        const activeSchedule = weeklySchedules.find(s => s?.isDefault) || weeklySchedules[0];
        if (activeSchedule?.offDays) {
            return {
                isWeeklyOff: checkDateWeeklyOffByRuleString(date, activeSchedule.offDays),
                dayName,
            };
        }
    }
    return { isWeeklyOff: dayName === 'Sunday', dayName };
}
/**
 * Checks if a date string ('YYYY-MM-DD') is a company-declared paid holiday for the employee.
 */
export function isDateCompanyPaidHoliday(dateStr, holidays, employeeLocation) {
    if (!Array.isArray(holidays) || holidays.length === 0) {
        return { isHoliday: false };
    }
    const empLoc = String(employeeLocation || '').trim().toLowerCase();
    const match = holidays.find(h => {
        if (!h)
            return false;
        const hDate = normalizeDateToISO(h.date || h.holidayDate || h.holiday_date);
        if (hDate !== dateStr)
            return false;
        if (h.isPaid === false || String(h.type || '').toLowerCase() === 'unpaid')
            return false;
        const loc = String(h.applicableLocation || h.location || 'All Sites').trim().toLowerCase();
        if (!loc ||
            loc === 'all' ||
            loc === 'all sites' ||
            loc === 'all locations' ||
            loc === 'company wide' ||
            loc.startsWith('all sites') ||
            loc.startsWith('all locations') ||
            loc.startsWith('all branches') ||
            loc.includes('all sites') ||
            loc.includes('company wide')) {
            return true;
        }
        if (empLoc && (loc.includes(empLoc) || empLoc.includes(loc))) {
            return true;
        }
        return false;
    });
    return {
        isHoliday: Boolean(match),
        holidayName: match ? String(match.name || match.holidayName || 'Holiday') : undefined,
    };
}
function isLeaveTypeUnpaidCheck(leaveType) {
    if (!leaveType)
        return false;
    const lt = String(leaveType).toLowerCase();
    return (lt.includes('unpaid') ||
        lt.includes('lop') ||
        lt.includes('loss of pay') ||
        lt.includes('lwp') ||
        lt.includes('without pay'));
}
function isLeaveTypeWfhOrOnDuty(leaveType) {
    if (!leaveType)
        return false;
    const lt = String(leaveType).toLowerCase();
    return lt.includes('work from home') || lt === 'wfh' || lt.includes('on duty') || lt.includes('official duty');
}
/**
 * Authoritative Calendar Day Based Payroll Attendance & Payable Days Engine.
 * Requirements 1-9:
 * - Automatically identifies total calendar days (28/29/30/31), employee scheduled working days,
 *   employee-specific weekly offs, company-declared paid holidays, present days, approved paid leave,
 *   unpaid leave / LOP, and final payable days.
 * - Weekly offs and paid holidays count as paid days for eligible employees even without attendance punches.
 * - Never double-counts a holiday falling on a weekly off.
 * - Applies joining date, exit date, unpaid absence, sandwich & leave policies accurately.
 * - Does not automatically convert pending attendance or missing punches to LOP without policy authorization.
 */
export function calculateCalendarDayPayrollAttendance(params) {
    const monthNum = Math.max(1, Math.min(12, Math.floor(Number(params.month) || 1)));
    const yearNum = Number(params.year) || new Date().getFullYear();
    const calendarDays = getCalendarDaysInMonth(monthNum, yearNum);
    const monthPad = String(monthNum).padStart(2, '0');
    const monthStartStr = `${yearNum}-${monthPad}-01`;
    const monthEndStr = `${yearNum}-${monthPad}-${String(calendarDays).padStart(2, '0')}`;
    const lopEnabled = params.lopEnabled !== false;
    if (params.isCeo) {
        let ceoWeekOffs = 0;
        let ceoHolidays = 0;
        let ceoOverlapping = 0;
        for (let d = 1; d <= calendarDays; d++) {
            const dateStr = `${yearNum}-${monthPad}-${String(d).padStart(2, '0')}`;
            const localDate = new Date(yearNum, monthNum - 1, d);
            const isOff = isDateEmployeeWeeklyOff(localDate, params.weeklyOff, params.weeklySchedules).isWeeklyOff;
            const isHol = isDateCompanyPaidHoliday(dateStr, params.holidays, params.employeeLocation).isHoliday;
            if (isOff && isHol)
                ceoOverlapping++;
            if (isOff)
                ceoWeekOffs++;
            else if (isHol)
                ceoHolidays++;
        }
        const ceoWorkingDays = Math.max(0, calendarDays - ceoWeekOffs - ceoHolidays);
        return {
            calendarDays,
            eligibleDays: calendarDays,
            unemployedDays: 0,
            scheduledWorkingDays: ceoWorkingDays,
            workingDays: ceoWorkingDays,
            presentDays: ceoWorkingDays,
            actualPunchedDays: ceoWorkingDays,
            pendingAttendanceDays: 0,
            paidWeekOffDays: ceoWeekOffs,
            paidHolidayDays: ceoHolidays,
            overlappingHolidayDays: ceoOverlapping,
            paidLeaveDays: 0,
            lopDays: 0,
            sandwichLopDays: 0,
            paidDays: calendarDays,
            totalPaidDays: calendarDays,
            activeStartDate: monthStartStr,
            activeEndDate: monthEndStr,
            prorationFactor: 1,
            isFullMonthEligible: true,
        };
    }
    // Resolve active employment window from joiningDate and exitDate
    const joiningIso = normalizeDateToISO(params.joiningDate);
    const exitIso = normalizeDateToISO(params.exitDate);
    const activeStartDate = joiningIso && joiningIso > monthStartStr ? joiningIso : monthStartStr;
    const activeEndDate = exitIso && exitIso < monthEndStr ? exitIso : monthEndStr;
    const isCompletelyOutsideEmployment = (joiningIso !== null && joiningIso > monthEndStr) ||
        (exitIso !== null && exitIso < monthStartStr) ||
        activeStartDate > activeEndDate;
    if (isCompletelyOutsideEmployment) {
        return {
            calendarDays,
            eligibleDays: 0,
            unemployedDays: calendarDays,
            scheduledWorkingDays: 0,
            workingDays: 0,
            presentDays: 0,
            actualPunchedDays: 0,
            pendingAttendanceDays: 0,
            paidWeekOffDays: 0,
            paidHolidayDays: 0,
            overlappingHolidayDays: 0,
            paidLeaveDays: 0,
            lopDays: 0,
            sandwichLopDays: 0,
            paidDays: 0,
            totalPaidDays: 0,
            activeStartDate,
            activeEndDate,
            prorationFactor: 0,
            isFullMonthEligible: false,
        };
    }
    const dayList = [];
    let eligibleDays = 0;
    let overlappingHolidayDays = 0;
    for (let d = 1; d <= calendarDays; d++) {
        const dateStr = `${yearNum}-${monthPad}-${String(d).padStart(2, '0')}`;
        const localDate = new Date(yearNum, monthNum - 1, d);
        const isEligible = dateStr >= activeStartDate && dateStr <= activeEndDate;
        if (isEligible)
            eligibleDays++;
        const isWeeklyOff = isDateEmployeeWeeklyOff(localDate, params.weeklyOff, params.weeklySchedules).isWeeklyOff;
        const isRawHoliday = isDateCompanyPaidHoliday(dateStr, params.holidays, params.employeeLocation).isHoliday;
        const isOverlappingHoliday = isWeeklyOff && isRawHoliday;
        // Requirement 4: Never double-count a holiday falling on a weekly off
        const isEffectiveHoliday = isRawHoliday && !isWeeklyOff;
        const isScheduledWorkingDay = !isWeeklyOff && !isEffectiveHoliday;
        if (isEligible && isOverlappingHoliday) {
            overlappingHolidayDays++;
        }
        dayList.push({
            dayNum: d,
            dateStr,
            isEligible,
            isWeeklyOff,
            isRawHoliday,
            isEffectiveHoliday,
            isOverlappingHoliday,
            isScheduledWorkingDay,
            dayPresent: 0,
            dayPaidLeave: 0,
            dayLop: 0,
            hasLeaveOrAbsence: false,
            isUnpaidLeaveOrAbsence: false,
            isExplicitSandwichUnpaid: false,
        });
    }
    const empIdNorm = String(params.employeeId || '').trim().toLowerCase();
    const empUuidNorm = String(params.employeeUuid || '').trim().toLowerCase();
    const matchesTargetEmp = (rawId) => {
        if (!empIdNorm && !empUuidNorm)
            return true;
        const idNorm = String(rawId || '').trim().toLowerCase();
        if (!idNorm)
            return !empIdNorm;
        return (Boolean(empIdNorm) && idNorm === empIdNorm) || (Boolean(empUuidNorm) && idNorm === empUuidNorm);
    };
    // Filter attendance records strictly to this employee and target month/year
    let maxMonthAttDateStr = '';
    const monthAttMap = new Map();
    if (Array.isArray(params.attendanceRecords)) {
        for (const rec of params.attendanceRecords) {
            if (!rec)
                continue;
            const dIso = normalizeDateToISO(rec.date || rec.shiftDate || rec.shift_date);
            if (!dIso || dIso < monthStartStr || dIso > monthEndStr)
                continue;
            if (dIso > maxMonthAttDateStr) {
                maxMonthAttDateStr = dIso;
            }
            if (!matchesTargetEmp(rec.employeeId || rec.employee_id))
                continue;
            const existing = monthAttMap.get(dIso);
            if (!existing) {
                monthAttMap.set(dIso, rec);
            }
            else {
                const currCorr = Boolean(rec.isCorrected ?? rec.is_corrected);
                const prevCorr = Boolean(existing.isCorrected ?? existing.is_corrected);
                const currVer = Number(rec.correctionVersion ?? rec.correction_version ?? 0);
                const prevVer = Number(existing.correctionVersion ?? existing.correction_version ?? 0);
                const isManual = String(rec.method || '').toLowerCase().includes('manual') || String(rec.notes || '').toLowerCase().includes('correction');
                const existingManual = String(existing.method || '').toLowerCase().includes('manual') || String(existing.notes || '').toLowerCase().includes('correction');
                const currUpd = String(rec.updatedAt ?? rec.updated_at ?? '');
                const prevUpd = String(existing.updatedAt ?? existing.updated_at ?? '');
                const hasOut = Boolean(rec.checkOut ?? rec.check_out);
                const existingOut = Boolean(existing.checkOut ?? existing.check_out);
                if ((currCorr && !prevCorr) ||
                    (currCorr === prevCorr && currVer > prevVer) ||
                    (currCorr === prevCorr && currVer === prevVer && isManual && !existingManual) ||
                    (currCorr === prevCorr && currVer === prevVer && isManual === existingManual && currUpd > prevUpd) ||
                    (currCorr === prevCorr && currVer === prevVer && isManual === existingManual && currUpd === prevUpd && hasOut && !existingOut)) {
                    monthAttMap.set(dIso, rec);
                }
            }
        }
    }
    // Filter approved leave requests covering dates in this month
    const approvedLeavesInMonth = [];
    const explicitSandwichUnpaidDates = new Set();
    const leaveDatesInRequestRange = new Map();
    if (Array.isArray(params.leaveRequests)) {
        for (const lr of params.leaveRequests) {
            if (!lr)
                continue;
            const statusNorm = String(lr.status || '').trim().toLowerCase();
            if (statusNorm !== 'approved')
                continue;
            if (!matchesTargetEmp(lr.employeeId || lr.employee_id))
                continue;
            const sIso = normalizeDateToISO(lr.startDate || lr.start_date);
            const eIso = normalizeDateToISO(lr.endDate || lr.end_date || sIso);
            if (!sIso || !eIso)
                continue;
            if (eIso < monthStartStr || sIso > monthEndStr)
                continue;
            approvedLeavesInMonth.push({ ...lr, sIso, eIso });
            // Check pre-computed sandwich breakdown if present
            if (Array.isArray(lr.sandwichDetails?.breakdown)) {
                for (const b of lr.sandwichDetails.breakdown) {
                    const bIso = normalizeDateToISO(b?.date);
                    if (bIso && b?.isSandwich && b?.isPaid === false) {
                        explicitSandwichUnpaidDates.add(bIso);
                    }
                }
            }
            const isUnpaid = isLeaveTypeUnpaidCheck(lr.leaveType || lr.leave_type);
            const isWfh = isLeaveTypeWfhOrOnDuty(lr.leaveType || lr.leave_type);
            const isHalfDay = Boolean(lr.isHalfDay) || (sIso === eIso && Number(lr.daysCount || lr.days_count) === 0.5);
            for (const dayObj of dayList) {
                if (dayObj.dateStr >= sIso && dayObj.dateStr <= eIso) {
                    leaveDatesInRequestRange.set(dayObj.dateStr, { isUnpaid, isHalfDay, isWfh });
                    if (explicitSandwichUnpaidDates.has(dayObj.dateStr)) {
                        dayObj.isExplicitSandwichUnpaid = true;
                    }
                }
            }
        }
    }
    const isPunchLogAttendanceMode = Boolean(empIdNorm || empUuidNorm) &&
        Array.isArray(params.attendanceRecords) &&
        params.attendanceRecords.length > 0;
    const todayIstIso = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Kolkata',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
    }).format(new Date());
    const evaluationCutoffDate = (() => {
        const explicitCutoff = normalizeDateToISO(params.evaluationCutoffDate);
        if (explicitCutoff)
            return explicitCutoff;
        if (todayIstIso >= monthStartStr && todayIstIso <= monthEndStr) {
            return maxMonthAttDateStr && maxMonthAttDateStr > todayIstIso ? maxMonthAttDateStr : todayIstIso;
        }
        if (todayIstIso < monthStartStr) {
            return maxMonthAttDateStr || todayIstIso;
        }
        return monthEndStr;
    })();
    const hasDailyRecords = isPunchLogAttendanceMode || monthAttMap.size > 0 || approvedLeavesInMonth.length > 0;
    let actualPunchedDays = 0;
    let pendingAttendanceDays = 0;
    // Step 1: Evaluate all eligible Scheduled Working Days (plus any pre-joining date explicitly marked worked or paid leave by HR)
    const isExplicitPreJoiningWorkStatus = (st) => st === 'present' ||
        st === 'late' ||
        st === 'half day' ||
        st === 'half-day' ||
        st === 'hd' ||
        st === 'work from home' ||
        st === 'wfh' ||
        st === 'on duty' ||
        st === 'field visit' ||
        st === 'on leave' ||
        st === 'leave' ||
        st === 'paid leave';
    for (const dayObj of dayList) {
        const attForPreCheck = monthAttMap.get(dayObj.dateStr);
        const leaveForPreCheck = leaveDatesInRequestRange.get(dayObj.dateStr);
        if (!dayObj.isEligible) {
            const preSt = String(attForPreCheck?.status || '').trim().toLowerCase();
            const hasExplicitPreLeave = Boolean(leaveForPreCheck && (!leaveForPreCheck.isUnpaid || leaveForPreCheck.isWfh));
            if ((attForPreCheck && isExplicitPreJoiningWorkStatus(preSt)) || hasExplicitPreLeave) {
                dayObj.isEligible = true;
                eligibleDays += 1;
            }
        }
        if (!dayObj.isEligible || !dayObj.isScheduledWorkingDay)
            continue;
        const leaveInfo = leaveDatesInRequestRange.get(dayObj.dateStr);
        const att = monthAttMap.get(dayObj.dateStr);
        if (isPunchLogAttendanceMode && dayObj.dateStr > evaluationCutoffDate && !leaveInfo && !att) {
            // Future working day in the ongoing month: has not occurred yet
            dayObj.dayPresent = 0;
            dayObj.dayPaidLeave = 0;
            dayObj.dayLop = 0;
            continue;
        }
        if (leaveInfo) {
            if (leaveInfo.isWfh) {
                dayObj.dayPresent = 1;
            }
            else if (leaveInfo.isHalfDay) {
                if (leaveInfo.isUnpaid && lopEnabled) {
                    dayObj.dayLop = 0.5;
                    dayObj.hasLeaveOrAbsence = true;
                    dayObj.isUnpaidLeaveOrAbsence = true;
                }
                else {
                    dayObj.dayPaidLeave = 0.5;
                    dayObj.hasLeaveOrAbsence = true;
                }
                // Remaining 0.5 day
                const attStatus = String(att?.status || '').trim().toLowerCase();
                if (attStatus === 'absent' && lopEnabled) {
                    dayObj.dayLop += 0.5;
                    dayObj.isUnpaidLeaveOrAbsence = true;
                }
                else if (att || !isPunchLogAttendanceMode) {
                    dayObj.dayPresent = 0.5;
                    if (att)
                        actualPunchedDays += 0.5;
                }
                else if (lopEnabled) {
                    dayObj.dayLop += 0.5;
                }
            }
            else {
                if (leaveInfo.isUnpaid && lopEnabled) {
                    dayObj.dayLop = 1;
                    dayObj.hasLeaveOrAbsence = true;
                    dayObj.isUnpaidLeaveOrAbsence = true;
                }
                else {
                    dayObj.dayPaidLeave = 1;
                    dayObj.hasLeaveOrAbsence = true;
                    dayObj.isUnpaidLeaveOrAbsence = false;
                }
            }
            continue;
        }
        if (att) {
            const statusNorm = String(att.status || '').trim().toLowerCase();
            const rawCheckOut = att.checkOut ?? att.check_out;
            const hasCompletedOut = Boolean(rawCheckOut) &&
                String(rawCheckOut).trim() !== '' &&
                String(rawCheckOut).trim() !== '--:--' &&
                !String(rawCheckOut).toLowerCase().includes('progress');
            const numWh = Number(att.workingHours ?? att.working_hours ?? 0);
            const workedHrsForDay = Number.isFinite(numWh) && numWh > 0 && (!rawCheckOut || hasCompletedOut) ? numWh : 0;
            const shiftHrsForDay = Number(att.shiftWorkingHours ?? att.shiftHours ?? 9) || 9;
            const attMethodNorm = String(att.method ?? '').toLowerCase().trim();
            const attReasonNorm = String(att.reason ?? '').toLowerCase();
            const isManualOverride = attMethodNorm === 'manual punch' ||
                attMethodNorm === 'manual' ||
                attReasonNorm.includes('manual attendance') ||
                attReasonNorm.includes('regularized from muster roll');
            const isHalfDayByHours = !isManualOverride &&
                (statusNorm === 'present' || statusNorm === 'late') &&
                workedHrsForDay > 0 &&
                workedHrsForDay < shiftHrsForDay * 0.7;
            if (statusNorm === 'half day' || statusNorm === 'half-day' || statusNorm === 'hd' || isHalfDayByHours) {
                dayObj.dayPresent = 0.5;
                actualPunchedDays += 0.5;
                if (lopEnabled) {
                    dayObj.dayLop = 0.5;
                }
                else {
                    dayObj.dayPresent = 1;
                }
            }
            else if (statusNorm === 'present' ||
                statusNorm === 'late' ||
                statusNorm === 'work from home' ||
                statusNorm === 'wfh' ||
                statusNorm === 'on duty' ||
                statusNorm === 'field visit') {
                dayObj.dayPresent = 1;
                actualPunchedDays += 1;
            }
            else if (statusNorm === 'on leave' || statusNorm === 'leave') {
                const unpaid = isLeaveTypeUnpaidCheck(att.leaveType || att.reason);
                if (unpaid && lopEnabled) {
                    dayObj.dayLop = 1;
                    dayObj.hasLeaveOrAbsence = true;
                    dayObj.isUnpaidLeaveOrAbsence = true;
                }
                else {
                    dayObj.dayPaidLeave = 1;
                    dayObj.hasLeaveOrAbsence = true;
                }
            }
            else if (statusNorm === 'absent') {
                if (lopEnabled) {
                    dayObj.dayLop = 1;
                    dayObj.hasLeaveOrAbsence = true;
                    dayObj.isUnpaidLeaveOrAbsence = true;
                }
                else {
                    dayObj.dayPresent = 1;
                }
            }
            else if (statusNorm === 'missing punch' || statusNorm === 'pending') {
                // Requirement 7: Do not automatically convert pending attendance or missing punches to LOP
                // without following the configured approval policy.
                pendingAttendanceDays += 1;
                if (params.autoConvertPendingToLop === true && lopEnabled) {
                    dayObj.dayLop = 1;
                    dayObj.hasLeaveOrAbsence = true;
                    dayObj.isUnpaidLeaveOrAbsence = true;
                }
                else {
                    dayObj.dayPresent = 1;
                }
            }
            else {
                dayObj.dayPresent = 1;
            }
        }
        else if (isPunchLogAttendanceMode) {
            // Elapsed scheduled working day with NO attendance punch and NO approved leave -> Absent / LOP
            dayObj.dayPresent = 0;
            if (lopEnabled) {
                dayObj.dayLop = 1;
            }
        }
        else {
            dayObj.dayPresent = 1;
        }
    }
    // Step 2: Evaluate Sandwich Policy & Holiday/Week-Off Eligibility on eligible Weekly Offs and Paid Holidays
    const activeSandwichPolicy = Array.isArray(params.sandwichPolicies)
        ? params.sandwichPolicies.find(p => p && p.status === 'Active' && p.sandwichRuleEnabled === true)
        : null;
    const findAdjacentWorkingDay = (startIndex, direction) => {
        let idx = startIndex + direction;
        while (idx >= 0 && idx < dayList.length) {
            const candidate = dayList[idx];
            if (!candidate.isEligible)
                return null;
            if (candidate.isScheduledWorkingDay)
                return candidate;
            idx += direction;
        }
        return null;
    };
    let paidWeekOffDays = 0;
    let paidHolidayDays = 0;
    let sandwichLopDays = 0;
    for (let i = 0; i < dayList.length; i++) {
        const dayObj = dayList[i];
        if (!dayObj.isEligible || dayObj.isScheduledWorkingDay)
            continue;
        const holidayAtt = monthAttMap.get(dayObj.dateStr);
        const holidayAttStatus = String(holidayAtt?.status || '').trim().toLowerCase();
        const holidayLeave = leaveDatesInRequestRange.get(dayObj.dateStr);
        if (isPunchLogAttendanceMode &&
            dayObj.dateStr > evaluationCutoffDate &&
            !holidayAtt &&
            !holidayLeave) {
            // Future weekly off or future holiday in the ongoing month: has not occurred yet
            continue;
        }
        // Explicit manual HR/CEO override marking a Holiday/Weekly Off as Absent (or Unpaid Leave) ALWAYS counts as Absent (LOP)
        if (holidayAttStatus === 'absent' || (holidayLeave && holidayLeave.isUnpaid)) {
            dayObj.hasLeaveOrAbsence = true;
            dayObj.isUnpaidLeaveOrAbsence = true;
            if (lopEnabled) {
                dayObj.dayLop = 1;
            }
            continue;
        }
        let convertToLop = false;
        if (dayObj.isExplicitSandwichUnpaid && lopEnabled) {
            convertToLop = true;
        }
        else if (lopEnabled && (activeSandwichPolicy || params.weekOffEligibilityPolicy)) {
            const prevWork = findAdjacentWorkingDay(i, -1);
            const nextWork = findAdjacentWorkingDay(i, 1);
            if (activeSandwichPolicy) {
                const appliesToDayType = (dayObj.isWeeklyOff && activeSandwichPolicy.countWeeklyOffAsLeave !== false) ||
                    (dayObj.isEffectiveHoliday && activeSandwichPolicy.countPublicHolidayAsLeave !== false);
                if (appliesToDayType) {
                    const cond = String(activeSandwichPolicy.sandwichCondition || 'BOTH_SIDES_MANDATORY');
                    const beforeHasLeave = Boolean(prevWork?.hasLeaveOrAbsence);
                    const afterHasLeave = Boolean(nextWork?.hasLeaveOrAbsence);
                    let condMet = false;
                    if (cond === 'LEAVE_ONLY_BEFORE')
                        condMet = beforeHasLeave;
                    else if (cond === 'LEAVE_ONLY_AFTER')
                        condMet = afterHasLeave;
                    else if (cond === 'EITHER_SIDE' || cond === 'LEAVE_BEFORE_OR_AFTER')
                        condMet = beforeHasLeave || afterHasLeave;
                    else
                        condMet = beforeHasLeave && afterHasLeave;
                    if (condMet) {
                        const payType = String(activeSandwichPolicy.payType || 'SAME_AS_APPLIED_LEAVE');
                        if (payType === 'UNPAID_LEAVE') {
                            convertToLop = true;
                        }
                        else if (payType !== 'PAID_LEAVE') {
                            const flankingUnpaid = Boolean(prevWork?.isUnpaidLeaveOrAbsence) || Boolean(nextWork?.isUnpaidLeaveOrAbsence);
                            if (flankingUnpaid) {
                                convertToLop = true;
                            }
                        }
                    }
                }
            }
            if (!convertToLop && params.weekOffEligibilityPolicy) {
                const checkWeekOffElig = dayObj.isWeeklyOff && params.weekOffEligibilityPolicy.requireAdjacentPresenceForWeekOff;
                const checkHolidayElig = dayObj.isEffectiveHoliday && params.weekOffEligibilityPolicy.requireAdjacentPresenceForHoliday;
                if (checkWeekOffElig || checkHolidayElig) {
                    if (prevWork && nextWork && prevWork.isUnpaidLeaveOrAbsence && nextWork.isUnpaidLeaveOrAbsence) {
                        convertToLop = true;
                    }
                }
            }
        }
        if (convertToLop) {
            dayObj.dayLop = 1;
            sandwichLopDays += 1;
        }
        else {
            if (dayObj.isWeeklyOff) {
                paidWeekOffDays += 1;
            }
            else if (dayObj.isEffectiveHoliday) {
                paidHolidayDays += 1;
            }
        }
    }
    const scheduledWorkingDays = dayList.filter(d => d.isEligible && d.isScheduledWorkingDay).length;
    let presentDays = dayList.reduce((sum, d) => sum + d.dayPresent, 0);
    let paidLeaveDays = dayList.reduce((sum, d) => sum + d.dayPaidLeave, 0);
    let lopDays = dayList.reduce((sum, d) => sum + d.dayLop, 0);
    // Step 3: Apply explicit summary overrides when daily records were not provided or when explicit LOP / Paid Leave is higher
    const explicitPaidLeave = Math.max(0, Number(params.explicitPaidLeaveDays) || 0);
    if (!hasDailyRecords && explicitPaidLeave > 0) {
        paidLeaveDays = Math.min(scheduledWorkingDays, explicitPaidLeave);
        presentDays = Math.max(0, scheduledWorkingDays - paidLeaveDays - lopDays);
    }
    const rawExplicitLop = params.explicitLopDays !== undefined && Number(params.explicitLopDays) > 0
        ? Number(params.explicitLopDays)
        : Number(params.explicitUnpaidLeaveDays || 0) +
            Number(params.explicitAbsentDays || 0) +
            Number(params.explicitHalfDays || 0) * 0.5;
    if (!isPunchLogAttendanceMode && lopEnabled && rawExplicitLop > lopDays) {
        const targetLop = Math.min(eligibleDays, rawExplicitLop);
        const additionalLop = targetLop - lopDays;
        lopDays = targetLop;
        // Deduct additional LOP from presentDays first, then paidWeekOffDays/paidHolidayDays if needed
        const deductFromPresent = Math.min(presentDays, additionalLop);
        presentDays = Math.max(0, presentDays - deductFromPresent);
        let remainingToDeduct = additionalLop - deductFromPresent;
        if (remainingToDeduct > 0) {
            const deductFromWeekOff = Math.min(paidWeekOffDays, remainingToDeduct);
            paidWeekOffDays -= deductFromWeekOff;
            remainingToDeduct -= deductFromWeekOff;
        }
        if (remainingToDeduct > 0) {
            const deductFromHoliday = Math.min(paidHolidayDays, remainingToDeduct);
            paidHolidayDays -= deductFromHoliday;
        }
    }
    if (isPunchLogAttendanceMode && presentDays + paidLeaveDays <= 0) {
        paidWeekOffDays = 0;
        paidHolidayDays = 0;
    }
    // Round to 2 decimal places (supports 0.5 half days cleanly)
    presentDays = Math.round(presentDays * 100) / 100;
    paidLeaveDays = Math.round(paidLeaveDays * 100) / 100;
    lopDays = lopEnabled ? Math.round(lopDays * 100) / 100 : 0;
    paidWeekOffDays = Math.round(paidWeekOffDays * 100) / 100;
    paidHolidayDays = Math.round(paidHolidayDays * 100) / 100;
    // Requirement 5:
    // In punch-log attendance mode: Paid Days = Present Days + Paid Week Offs + Paid Holidays + Paid Leaves (elapsed up to cutoff).
    // In summary mode: Paid Days = Eligible Days - Approved LOP Days.
    const paidDays = isPunchLogAttendanceMode
        ? Math.min(eligibleDays, Math.max(0, Math.round((presentDays + paidWeekOffDays + paidHolidayDays + paidLeaveDays) * 100) / 100))
        : Math.max(0, Math.round((eligibleDays - lopDays) * 100) / 100);
    const prorationFactor = calendarDays > 0 ? paidDays / calendarDays : 1;
    return {
        calendarDays,
        eligibleDays,
        unemployedDays: Math.max(0, calendarDays - eligibleDays),
        scheduledWorkingDays,
        workingDays: scheduledWorkingDays,
        presentDays,
        actualPunchedDays: Math.round(actualPunchedDays * 100) / 100,
        pendingAttendanceDays,
        paidWeekOffDays,
        paidHolidayDays,
        overlappingHolidayDays,
        paidLeaveDays,
        lopDays,
        sandwichLopDays,
        paidDays,
        totalPaidDays: paidDays,
        activeStartDate,
        activeEndDate,
        prorationFactor,
        isFullMonthEligible: eligibleDays === calendarDays,
    };
}
/**
 * Resolves the configured salary divisor for a payroll month without assuming every company uses calendar days.
 */
export function resolvePayrollSalaryDivisor(params) {
    const calendarDays = getCalendarDaysInMonth(params.month, params.year);
    const mode = params.divisorMode || 'FIXED_DAYS';
    if (mode === 'CALENDAR_DAYS') {
        return { calendarDays, divisorDays: calendarDays, modeUsed: 'CALENDAR_DAYS' };
    }
    if (mode === 'FIXED_30') {
        return { calendarDays, divisorDays: 30, modeUsed: 'FIXED_30' };
    }
    if (mode === 'FIXED_26' || mode === 'STATUTORY_DIVISOR') {
        const statDays = Number(params.fixedDivisorDays) > 0 && mode === 'STATUTORY_DIVISOR' ? Number(params.fixedDivisorDays) : 26;
        return {
            calendarDays,
            divisorDays: mode === 'STATUTORY_DIVISOR' ? statDays : 26,
            modeUsed: mode === 'STATUTORY_DIVISOR' ? 'STATUTORY_DIVISOR' : 'FIXED_26',
        };
    }
    if (mode === 'WORKING_DAYS' || mode === 'ACTUAL_WORKING_DAYS') {
        const weeklyOffs = countWeeklyOffDaysInMonth(params.month, params.year, params.weeklyOffDayIndex ?? 0);
        const holidays = Math.max(0, Number(params.holidayCount) || 0);
        const workingDays = Math.max(1, calendarDays - weeklyOffs - holidays);
        return { calendarDays, divisorDays: workingDays, modeUsed: 'WORKING_DAYS' };
    }
    const fixed = Number(params.fixedDivisorDays);
    const divisorDays = fixed > 0 ? fixed : 26;
    return { calendarDays, divisorDays, modeUsed: mode === 'CUSTOM' ? 'CUSTOM' : 'FIXED_DAYS' };
}
export function parseOtMultiplierValue(multiplier) {
    if (typeof multiplier === 'number' && Number.isFinite(multiplier) && multiplier > 0)
        return multiplier;
    const s = String(multiplier || '').trim().toLowerCase();
    if (!s)
        return 1;
    const match = s.match(/(\d+(?:\.\d+)?)\s*x/);
    if (match) {
        const parsed = Number(match[1]);
        if (Number.isFinite(parsed) && parsed > 0)
            return parsed;
    }
    const asNum = Number(s);
    if (Number.isFinite(asNum) && asNum > 0)
        return asNum;
    return 1;
}
/**
 * Parses OT duration strictly into integer/decimal minutes, preventing HH:MM -> decimal bugs
 * (e.g. "10:30" = 630 mins = 10.5 hours, NEVER 10.30; "1h 30m" = 90 mins = 1.5 hours).
 */
export function parseOtDurationToMinutes(raw) {
    if (raw === null || raw === undefined || raw === '')
        return 0;
    if (typeof raw === 'number') {
        return Number.isFinite(raw) && raw > 0 ? raw * 60 : 0;
    }
    if (typeof raw === 'object') {
        const obj = raw;
        if (obj.minutes !== undefined && Number.isFinite(Number(obj.minutes))) {
            return Math.max(0, Number(obj.minutes));
        }
        const h = Number(obj.hours ?? 0);
        const m = Number(obj.mins ?? obj.extraMinutes ?? 0);
        const s = Number(obj.seconds ?? 0);
        return Math.max(0, h * 60 + m + s / 60);
    }
    const str = String(raw).trim().toLowerCase();
    if (!str)
        return 0;
    // HH:MM or HH:MM:SS format
    const colonMatch = str.match(/^(\d+):(\d{1,2})(?::(\d{1,2}))?$/);
    if (colonMatch) {
        const hh = Number(colonMatch[1]);
        const mm = Number(colonMatch[2]);
        const ss = colonMatch[3] ? Number(colonMatch[3]) : 0;
        return Math.max(0, hh * 60 + mm + ss / 60);
    }
    // "1h 30m" / "90m" / "10 hrs 30 mins"
    const hmMatch = str.match(/(?:(\d+(?:\.\d+)?)\s*(?:h|hr|hrs|hour|hours))?\s*(?:(\d+(?:\.\d+)?)\s*(?:m|min|mins|minute|minutes))?/);
    if (hmMatch && (hmMatch[1] || hmMatch[2])) {
        const hh = hmMatch[1] ? Number(hmMatch[1]) : 0;
        const mm = hmMatch[2] ? Number(hmMatch[2]) : 0;
        return Math.max(0, hh * 60 + mm);
    }
    const num = Number(str);
    return Number.isFinite(num) && num > 0 ? num * 60 : 0;
}
export function parseOtDurationToHours(raw) {
    const mins = parseOtDurationToMinutes(raw);
    return mins > 0 ? new Decimal(mins).dividedBy(60).toNumber() : 0;
}
export function calculateEnterpriseOvertimeRateAndAmount(params) {
    const hours = params.approvedMinutes !== undefined && params.approvedMinutes > 0
        ? new Decimal(params.approvedMinutes).dividedBy(60)
        : new Decimal(Math.max(0, Number(params.approvedHours) || 0));
    const divisor = new Decimal(Math.max(1, Number(params.divisorDays) || 26));
    const shiftHours = new Decimal(Math.max(1, Number(params.dailyPaidHours) || 9));
    const wageBase = params.wageBaseMode || 'FIXED_HOURLY';
    const multVal = new Decimal(parseOtMultiplierValue(params.multiplier));
    if (wageBase === 'FIXED_HOURLY' || params.multiplier === 'Fixed Amount Per Hour') {
        const fixedRate = new Decimal(Math.max(0, Number(params.fixedHourlyRate) || 100));
        const effectiveMult = params.multiplier && params.multiplier !== 'Fixed Amount Per Hour' ? multVal : new Decimal(1);
        const rawHourly = fixedRate.times(effectiveMult);
        const hourlyRate = rawHourly.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
        const rawAmount = hours.times(rawHourly);
        const calculatedAmount = rawAmount.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
        return {
            hourlyRate: hourlyRate.toNumber(),
            rawHourlyRate: rawHourly.toFixed(6),
            multiplierValue: effectiveMult.toNumber(),
            calculatedAmount: calculatedAmount.toNumber(),
            rawCalculatedAmount: rawAmount.toFixed(6),
            wageBaseUsed: 'FIXED_HOURLY',
            baseSalaryAmount: fixedRate.toNumber(),
            divisorUsed: divisor.toNumber(),
            dailyPaidHoursUsed: shiftHours.toNumber(),
        };
    }
    let baseSalary = new Decimal(0);
    if (wageBase === 'BASIC_DA') {
        baseSalary = new Decimal(Number(params.basicSalary) || 0).plus(Number(params.daSalary) || 0);
    }
    else if (wageBase === 'BASIC') {
        baseSalary = new Decimal(Number(params.basicSalary) || 0);
    }
    else if (wageBase === 'GROSS') {
        baseSalary = new Decimal(Number(params.grossSalary) || Number(params.monthlyCtc) || 0);
    }
    else {
        baseSalary = new Decimal(Number(params.monthlyCtc) || Number(params.grossSalary) || 0);
    }
    if (baseSalary.lessThanOrEqualTo(0) && Number(params.fixedHourlyRate) > 0) {
        const fallbackBase = new Decimal(Number(params.fixedHourlyRate));
        const rawRate = fallbackBase.times(multVal);
        const rawAmount = hours.times(rawRate);
        return {
            hourlyRate: rawRate.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber(),
            rawHourlyRate: rawRate.toFixed(6),
            multiplierValue: multVal.toNumber(),
            calculatedAmount: rawAmount.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber(),
            rawCalculatedAmount: rawAmount.toFixed(6),
            wageBaseUsed: wageBase,
            baseSalaryAmount: 0,
            divisorUsed: divisor.toNumber(),
            dailyPaidHoursUsed: shiftHours.toNumber(),
        };
    }
    // Retain full Decimal precision through multiplication; NEVER multiply a pre-rounded 2-decimal display rate!
    const baseHourly = baseSalary.dividedBy(divisor).dividedBy(shiftHours);
    const rawEffectiveHourly = baseHourly.times(multVal);
    const effectiveHourlyRate = rawEffectiveHourly.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const rawAmount = rawEffectiveHourly.times(hours);
    const calculatedAmount = rawAmount.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    return {
        hourlyRate: effectiveHourlyRate.toNumber(),
        rawHourlyRate: rawEffectiveHourly.toFixed(6),
        multiplierValue: multVal.toNumber(),
        calculatedAmount: calculatedAmount.toNumber(),
        rawCalculatedAmount: rawAmount.toFixed(6),
        wageBaseUsed: wageBase,
        baseSalaryAmount: baseSalary.toNumber(),
        divisorUsed: divisor.toNumber(),
        dailyPaidHoursUsed: shiftHours.toNumber(),
    };
}
/**
 * Authoritative Department-Based Overtime Calculation Engine.
 * - Precedence: Employee Exception > Department Policy (by stable departmentId first, then department name) > Global OT Policy.
 * - Supports Salary Based Rate (Automatic Month Days 28/29/30/31, Fixed 30/26, Working Days) and Fixed Hourly Rate.
 * - Deduplicates OT records + approved attendance OT by (employeeId, date).
 * - Preserves full Decimal precision through summing & rate multiplication before final 2-decimal rounding.
 */
export function computeDepartmentAwareOvertime(params) {
    const globalPolicy = params.overtimePolicy || null;
    const deptPolicies = Array.isArray(params.departmentOtPolicies) ? params.departmentOtPolicies : [];
    const empPolicies = Array.isArray(params.employeeOtPolicies) ? params.employeeOtPolicies : [];
    const deptIdNorm = String(params.departmentId || '').trim().toLowerCase();
    const deptNameNorm = String(params.departmentName || '').trim().toLowerCase();
    const empCodeNorm = String(params.employeeId || '').trim().toLowerCase();
    const empUuidNorm = String(params.employeeUuid || '').trim().toLowerCase();
    const calendarDays = getCalendarDaysInMonth(params.payrollMonth, params.payrollYear);
    const emptyAudit = (reason) => ({
        eligible: false,
        eligibilitySource: reason,
        departmentId: params.departmentId,
        departmentName: params.departmentName,
        policyId: globalPolicy?.id,
        policyVersion: Number(globalPolicy?.version || 1),
        rateMethod: String(globalPolicy?.rateMethod || 'Salary Based Rate'),
        wageBaseMode: String(globalPolicy?.wageBase || 'CTC'),
        wageBaseAmount: 0,
        divisorMode: String(globalPolicy?.divisorMode || 'CALENDAR_DAYS'),
        divisorDays: calendarDays,
        dailyPaidHours: Number(globalPolicy?.defaultDailyPaidHours || 9),
        multiplier: parseOtMultiplierValue(globalPolicy?.defaultMultiplier ?? globalPolicy?.regularMultiplier ?? 1),
        totalMinutes: 0,
        totalHours: 0,
        rawHourlyRate: '0.000000',
        displayHourlyRate: 0,
        rawAmount: '0.000000',
        payableAmount: 0,
        sourceRecordIds: [],
        workDates: [],
    });
    if (params.isCeo ||
        isCeoOrOwnerEmployee({
            employeeId: params.employeeId,
            id: params.employeeUuid,
            role: params.role,
            designation: params.designation,
            departmentName: params.departmentName,
        })) {
        return emptyAudit('CEO_EXEMPT');
    }
    // If an explicit global policy exists and is Disabled/Inactive, respect it unless overridden by employee statutory entitlement
    const globalDisabled = Boolean(globalPolicy &&
        (globalPolicy.enabled === false ||
            String(globalPolicy.status || '').trim().toLowerCase() === 'disabled' ||
            String(globalPolicy.status || '').trim().toLowerCase() === 'inactive'));
    // Match department policy by stable departmentId FIRST, then exact department name (NEVER designation!)
    const matchedDeptPolicy = deptPolicies.find((dp) => {
        const dpId = String(dp?.departmentId || dp?.department_id || '').trim().toLowerCase();
        return Boolean(deptIdNorm && dpId && dpId === deptIdNorm);
    }) ||
        deptPolicies.find((dp) => {
            const dpName = String(dp?.department || dp?.departmentName || dp?.department_name || '').trim().toLowerCase();
            return Boolean(deptNameNorm && dpName && dpName === deptNameNorm);
        }) ||
        null;
    // Match employee exception policy
    const matchedEmpPolicy = empPolicies.find((ep) => {
        const epId = String(ep?.employeeId || ep?.employee_id || '').trim().toLowerCase();
        return Boolean((empCodeNorm && epId === empCodeNorm) || (empUuidNorm && epId === empUuidNorm));
    }) || null;
    // Check global policy applicableDepartmentIds / applicableDepartments list when no per-department row exists
    const globalDeptMatch = (() => {
        if (!globalPolicy)
            return undefined;
        const idsList = Array.isArray(globalPolicy.applicableDepartmentIds) ? globalPolicy.applicableDepartmentIds : [];
        const namesList = Array.isArray(globalPolicy.applicableDepartments) ? globalPolicy.applicableDepartments : [];
        if (idsList.length === 0 && namesList.length === 0)
            return undefined;
        if (deptIdNorm && idsList.some((id) => String(id || '').trim().toLowerCase() === deptIdNorm))
            return true;
        if (deptNameNorm && namesList.some((n) => String(n || '').trim().toLowerCase() === deptNameNorm))
            return true;
        return false;
    })();
    const checkEligibilityForDate = (workDate) => {
        const cleanDate = String(workDate || '').slice(0, 10);
        const inRange = (from, to) => {
            if (!cleanDate)
                return true;
            if (from && cleanDate < String(from).slice(0, 10))
                return false;
            if (to && cleanDate > String(to).slice(0, 10))
                return false;
            return true;
        };
        if (matchedEmpPolicy && inRange(matchedEmpPolicy.effectiveFrom, matchedEmpPolicy.effectiveTo)) {
            if (matchedEmpPolicy.exceptionRule === 'Block OT') {
                return { eligible: false, source: 'EMPLOYEE_BLOCKED' };
            }
            if (matchedEmpPolicy.statutoryEntitlement) {
                return { eligible: true, source: 'STATUTORY_ENTITLEMENT' };
            }
            if (matchedEmpPolicy.exceptionRule === 'Allow OT') {
                return { eligible: true, source: 'EMPLOYEE_EXCEPTION' };
            }
        }
        if (globalDisabled) {
            return { eligible: false, source: 'POLICY_DISABLED' };
        }
        if (globalPolicy && !inRange(globalPolicy.effectiveFrom, globalPolicy.effectiveTo)) {
            return { eligible: false, source: 'POLICY_NOT_EFFECTIVE' };
        }
        if (matchedDeptPolicy) {
            const allowed = Boolean(matchedDeptPolicy.otAllowed ?? matchedDeptPolicy.ot_allowed) &&
                inRange(matchedDeptPolicy.effectiveFrom, matchedDeptPolicy.effectiveTo);
            return {
                eligible: allowed,
                source: allowed ? 'DEPARTMENT_POLICY' : 'DEPARTMENT_RESTRICTED',
            };
        }
        if (globalDeptMatch !== undefined) {
            return {
                eligible: globalDeptMatch,
                source: globalDeptMatch ? 'GLOBAL_DEPARTMENT_LIST' : 'DEPARTMENT_RESTRICTED',
            };
        }
        const defAllowed = isDefaultOtEligibleDepartment(params.departmentName);
        return {
            eligible: defAllowed,
            source: defAllowed ? 'DEFAULT_DEPARTMENT_POLICY' : 'DEPARTMENT_RESTRICTED',
        };
    };
    // Resolve effective calculation parameters with strict precedence:
    // Employee Override > Department Policy > Global Policy > Safe Defaults
    const rawRateMethod = String(matchedEmpPolicy?.rateMethod ||
        matchedDeptPolicy?.rateMethod ||
        globalPolicy?.rateMethod ||
        'Salary Based Rate').trim();
    const isFixedHourly = rawRateMethod.toLowerCase().includes('fixed') ||
        String(matchedEmpPolicy?.customWageBase || matchedDeptPolicy?.wageBase || globalPolicy?.wageBase || '').toUpperCase() === 'FIXED_HOURLY';
    const effectiveWageBase = isFixedHourly
        ? 'FIXED_HOURLY'
        : (matchedEmpPolicy?.customWageBase ||
            matchedDeptPolicy?.wageBase ||
            globalPolicy?.wageBase ||
            'CTC');
    const effectiveDivisorMode = (matchedDeptPolicy?.divisorMode && matchedDeptPolicy.divisorMode !== 'COMPANY_DIVISOR'
        ? matchedDeptPolicy.divisorMode
        : undefined) ||
        globalPolicy?.divisorMode ||
        params.fallbackDivisorMode ||
        'CALENDAR_DAYS';
    const resolvedDivisor = resolvePayrollSalaryDivisor({
        month: params.payrollMonth,
        year: params.payrollYear,
        divisorMode: effectiveDivisorMode,
        fixedDivisorDays: params.fallbackDivisorDays || calendarDays,
    });
    const effectiveDailyHours = Number(matchedEmpPolicy?.customShiftHours) ||
        Number(globalPolicy?.defaultDailyPaidHours) ||
        Number(matchedDeptPolicy?.standardShiftHours) ||
        9;
    const effectiveMultiplier = parseOtMultiplierValue(matchedEmpPolicy?.customMultiplier ??
        matchedDeptPolicy?.defaultMultiplier ??
        globalPolicy?.defaultMultiplier ??
        globalPolicy?.regularMultiplier ??
        1);
    const effectiveFixedRate = Number(matchedEmpPolicy?.customHourlyRate) ||
        Number(matchedDeptPolicy?.otHourlyRate) ||
        Number(globalPolicy?.fixedRatePerHour) ||
        100;
    // Gather & deduplicate approved OT records + approved attendance OT by (employeeId, date)
    const monthPrefix = `${params.payrollYear}-${String(params.payrollMonth).padStart(2, '0')}`;
    const seenDates = new Set();
    const sourceRecordIds = [];
    const workDates = [];
    let totalMinutes = new Decimal(0);
    let rawAmountTotal = new Decimal(0);
    let lastCalc = null;
    let lastSource = checkEligibilityForDate(`${monthPrefix}-01`);
    const addQualifyingEntry = (entryId, workDate, durationRaw, explicitHourlyRate, explicitRateType) => {
        const cleanDate = String(workDate || '').slice(0, 10);
        if (!cleanDate)
            return;
        const dedupeKey = `${empCodeNorm || empUuidNorm}::${cleanDate}`;
        if (seenDates.has(dedupeKey))
            return;
        const elig = checkEligibilityForDate(cleanDate);
        lastSource = elig;
        if (!elig.eligible)
            return;
        const mins = parseOtDurationToMinutes(durationRaw);
        if (mins <= 0)
            return;
        seenDates.add(dedupeKey);
        sourceRecordIds.push(entryId);
        workDates.push(cleanDate);
        totalMinutes = totalMinutes.plus(mins);
        // Determine date-specific month divisor (handles arrear / cross-month work dates cleanly)
        const entryYear = Number(cleanDate.slice(0, 4)) || params.payrollYear;
        const entryMonth = Number(cleanDate.slice(5, 7)) || params.payrollMonth;
        const entryDivisor = resolvePayrollSalaryDivisor({
            month: entryMonth,
            year: entryYear,
            divisorMode: effectiveDivisorMode,
            fixedDivisorDays: params.fallbackDivisorDays || getCalendarDaysInMonth(entryMonth, entryYear),
        });
        const entryMultiplier = explicitRateType ? parseOtMultiplierValue(explicitRateType) : effectiveMultiplier;
        const entryWageBase = explicitRateType === 'Fixed Amount Per Hour' ? 'FIXED_HOURLY' : effectiveWageBase;
        const calc = calculateEnterpriseOvertimeRateAndAmount({
            approvedHours: 0,
            approvedMinutes: mins,
            wageBaseMode: entryWageBase,
            basicSalary: params.fullBasic,
            daSalary: params.fullDa,
            grossSalary: params.fullFixedGross,
            monthlyCtc: params.monthlyCtc,
            fixedHourlyRate: explicitHourlyRate && explicitHourlyRate > 0 ? explicitHourlyRate : effectiveFixedRate,
            divisorDays: entryDivisor.divisorDays,
            dailyPaidHours: effectiveDailyHours,
            multiplier: entryMultiplier,
        });
        lastCalc = calc;
        rawAmountTotal = rawAmountTotal.plus(new Decimal(calc.rawCalculatedAmount));
    };
    for (const ot of params.approvedOvertimeRecords || []) {
        const otEmp = String(ot.employeeId || ot.employee_id || '').trim().toLowerCase();
        if (!((empCodeNorm && otEmp === empCodeNorm) || (empUuidNorm && otEmp === empUuidNorm)))
            continue;
        const st = String(ot.status || '').trim().toLowerCase();
        if (!['approved', 'accepted', 'partially approved'].includes(st))
            continue;
        const explicitMins = ot.approvedOtMinutes ?? ot.approved_ot_minutes ?? ot.otMinutes ?? ot.ot_minutes ?? ot.minutes;
        const rawDuration = explicitMins !== undefined && explicitMins !== null && Number(explicitMins) > 0
            ? { minutes: Number(explicitMins) }
            : (ot.approvedOtHours !== undefined && Number(ot.approvedOtHours) > 0
                ? ot.approvedOtHours
                : (ot.hours ?? ot.otHours ?? 0));
        addQualifyingEntry(String(ot.id || `ot-${ot.date}`), String(ot.date || ''), rawDuration, Number(ot.hourlyRate ?? ot.hourly_rate ?? 0), ot.rateType);
    }
    for (const att of params.attendanceRecords || []) {
        const attEmp = String(att.employeeId || att.employee_code || att.employee_id || '').trim().toLowerCase();
        const attUuid = String(att.employeeUuid || att.employee_id || '').trim().toLowerCase();
        if (!((empCodeNorm && (attEmp === empCodeNorm || attUuid === empCodeNorm)) || (empUuidNorm && (attEmp === empUuidNorm || attUuid === empUuidNorm)))) {
            continue;
        }
        const workDate = String(att.shiftDate || att.shift_date || att.date || '').slice(0, 10);
        if (!workDate.startsWith(monthPrefix))
            continue;
        const otStatus = String(att.otApprovalStatus || att.ot_status || '').trim().toLowerCase();
        if (otStatus !== 'approved' && otStatus !== 'accepted')
            continue;
        const attMins = att.approvedOtMinutes ?? att.approved_ot_minutes ?? att.otMinutes ?? att.ot_minutes;
        const attDuration = attMins !== undefined && attMins !== null && Number(attMins) > 0
            ? { minutes: Number(attMins) }
            : (att.approvedOtHours ?? att.approved_ot_hours ?? att.overtimeHours ?? att.calculatedOtHours ?? att.calculated_ot_hours ?? 0);
        addQualifyingEntry(`att-${att.id || workDate}`, workDate, attDuration);
    }
    const totalHoursDec = totalMinutes.dividedBy(60);
    const payableAmount = rawAmountTotal.greaterThan(0)
        ? rawAmountTotal.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber()
        : 0;
    const refCalc = lastCalc ||
        calculateEnterpriseOvertimeRateAndAmount({
            approvedHours: 0,
            wageBaseMode: effectiveWageBase,
            basicSalary: params.fullBasic,
            daSalary: params.fullDa,
            grossSalary: params.fullFixedGross,
            monthlyCtc: params.monthlyCtc,
            fixedHourlyRate: effectiveFixedRate,
            divisorDays: resolvedDivisor.divisorDays,
            dailyPaidHours: effectiveDailyHours,
            multiplier: effectiveMultiplier,
        });
    return {
        eligible: lastSource.eligible,
        eligibilitySource: lastSource.source,
        departmentId: params.departmentId,
        departmentName: params.departmentName,
        policyId: globalPolicy?.id || matchedDeptPolicy?.department || 'DEFAULT',
        policyVersion: Number(globalPolicy?.version || 1),
        rateMethod: isFixedHourly ? 'Fixed Hourly Rate' : 'Salary Based Rate',
        wageBaseMode: refCalc.wageBaseUsed,
        wageBaseAmount: refCalc.baseSalaryAmount,
        divisorMode: resolvedDivisor.modeUsed,
        divisorDays: resolvedDivisor.divisorDays,
        dailyPaidHours: effectiveDailyHours,
        multiplier: effectiveMultiplier,
        totalMinutes: totalMinutes.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber(),
        totalHours: totalHoursDec.toDecimalPlaces(4, Decimal.ROUND_HALF_UP).toNumber(),
        rawHourlyRate: refCalc.rawHourlyRate,
        displayHourlyRate: refCalc.hourlyRate,
        rawAmount: rawAmountTotal.toFixed(6),
        payableAmount,
        sourceRecordIds,
        workDates,
    };
}
export function resolveEmployeeOtEligibility(params) {
    if (isCeoOrOwnerEmployee({
        employeeId: params.employeeId,
        role: params.role,
        designation: params.designation,
        departmentName: params.departmentName,
    })) {
        return {
            eligible: false,
            source: 'RESTRICTED',
            reason: 'CEO / Company Owner is exempt from attendance tracking and overtime eligibility',
        };
    }
    const dateStr = (params.dateStr || '').slice(0, 10);
    const isDateInRange = (from, to) => {
        if (!dateStr)
            return true;
        if (from && dateStr < from.slice(0, 10))
            return false;
        if (to && dateStr > to.slice(0, 10))
            return false;
        return true;
    };
    if (isDateInRange(params.employeePolicyEffectiveFrom, params.employeePolicyEffectiveTo)) {
        if (params.employeeExceptionRule === 'Block OT') {
            return {
                eligible: false,
                source: 'RESTRICTED',
                reason: 'Blocked by employee-specific overtime policy exception',
            };
        }
        if (params.statutoryEntitlement) {
            return {
                eligible: true,
                source: 'STATUTORY_ENTITLEMENT',
                reason: 'Eligible via statutory overtime entitlement',
            };
        }
        if (params.employeeExceptionRule === 'Allow OT') {
            return {
                eligible: true,
                source: 'EMPLOYEE_EXCEPTION',
                reason: 'Eligible via employee-specific overtime policy exception',
            };
        }
    }
    const deptAllowed = params.departmentOtAllowed !== undefined
        ? params.departmentOtAllowed && isDateInRange(params.departmentEffectiveFrom, params.departmentEffectiveTo)
        : isDefaultOtEligibleDepartment(params.departmentName);
    if (deptAllowed) {
        return {
            eligible: true,
            source: 'DEPARTMENT_POLICY',
            reason: `Eligible under ${params.departmentName} department overtime policy`,
        };
    }
    return {
        eligible: false,
        source: 'RESTRICTED',
        reason: `Department "${params.departmentName}" is restricted from automatic overtime approval`,
    };
}
export function formatPayslipOvertimeForViewer(params) {
    const vis = params.visibility || {
        showOtHoursOnPayslip: true,
        showOtAmountOnPayslip: true,
        showOtCalculationDetailsOnPayslip: false,
    };
    const hrs = Number(params.overtimeHours) || 0;
    const amt = Number(params.overtimeAmount) || 0;
    const rate = Number(params.overtimeRate) || 0;
    if (amt <= 0 && hrs <= 0) {
        return {
            visible: false,
            showHours: vis.showOtHoursOnPayslip,
            showAmount: vis.showOtAmountOnPayslip,
            showCalculationDetails: vis.showOtCalculationDetailsOnPayslip,
            label: 'Overtime Earnings',
            amount: 0,
        };
    }
    const label = vis.showOtHoursOnPayslip && hrs > 0
        ? `Overtime Earnings (${Number.isInteger(hrs) ? `${hrs} hrs` : formatHoursAndMinutes(hrs)})`
        : 'Overtime Earnings';
    let description;
    if (vis.showOtCalculationDetailsOnPayslip) {
        const parts = [];
        if (hrs > 0 && rate > 0)
            parts.push(`${hrs} hrs × ₹${rate}/hr`);
        if (params.divisorUsed)
            parts.push(`Divisor: ${params.divisorUsed}d`);
        if (params.shiftHours)
            parts.push(`Shift: ${params.shiftHours}h`);
        if (params.multiplierLabel)
            parts.push(params.multiplierLabel);
        description = parts.join(' | ') || 'Approved Overtime';
    }
    return {
        visible: vis.showOtAmountOnPayslip || vis.showOtHoursOnPayslip,
        showHours: vis.showOtHoursOnPayslip,
        showAmount: vis.showOtAmountOnPayslip,
        showCalculationDetails: vis.showOtCalculationDetailsOnPayslip,
        label,
        amount: amt,
        description,
    };
}
export const STANDARD_PAYROLL_VARIABLES = [
    'BASIC',
    'HRA',
    'DA',
    'CONV',
    'CONVEYANCE',
    'OT',
    'OVERTIME',
    'GROSS',
    'CTC',
    'DAILY_SALARY',
    'WORKING_DAYS',
    'PAID_DAYS',
    'UNPAID_DAYS',
    'LATE_COUNT',
    'LEAVE_DAYS',
    'INCENTIVE',
    'BONUS',
    'REWARD',
    'ATTENDANCE_BONUS',
];
export const PF_SYMBOL_CODES = new Set(['PF', 'EPF', 'ERF', 'PF_EMPLOYEE', 'EMPLOYEE_PF']);
export const ESIC_SYMBOL_CODES = new Set(['ESIC', 'ESI', 'ESIC_EMPLOYEE', 'EMPLOYEE_ESIC']);
export const PT_SYMBOL_CODES = new Set(['PT', 'PROFESSIONAL_TAX']);
export const getStatutoryComponentKind = (comp) => {
    const code = String(comp?.code || '').trim().toUpperCase();
    if (PF_SYMBOL_CODES.has(code))
        return 'PF';
    if (ESIC_SYMBOL_CODES.has(code))
        return 'ESIC';
    if (PT_SYMBOL_CODES.has(code))
        return 'PT';
    const name = String(comp?.name || '').trim().toLowerCase();
    if (name.includes('provident fund') || name === 'epf' || name === 'erf')
        return 'PF';
    if (name.includes('state insurance') || name.includes('esic') || name === 'esi')
        return 'ESIC';
    if (name.includes('professional tax'))
        return 'PT';
    return null;
};
/**
 * Safe restricted recursive-descent Decimal expression evaluator (zero eval/new Function).
 * Strictly rejects unknown/unresolved symbols, invalid syntax, unbalanced parentheses,
 * division by zero, and non-finite results instead of silently returning 0.
 */
export const evaluateFormulaRaw = (formula, context) => {
    if (!formula || typeof formula !== 'string' || !formula.trim()) {
        throw new PayrollConfigurationError('Formula cannot be empty.', 'FORMULA_EMPTY');
    }
    const trimmed = formula.trim();
    const allowedPattern = /^[A-Z0-9_.+\-*/() ]+$/i;
    if (!allowedPattern.test(trimmed)) {
        throw new PayrollConfigurationError(`Formula "${trimmed}" contains unsupported characters.`, 'FORMULA_SYNTAX_ERROR');
    }
    // Normalize context keys to uppercase and bind ERF <-> EPF alias when one is present
    const upperCtx = {};
    for (const [k, v] of Object.entries(context || {})) {
        if (v !== undefined && v !== null && Number.isFinite(Number(v))) {
            upperCtx[k.trim().toUpperCase()] = Number(v);
        }
    }
    if (upperCtx.ERF !== undefined && upperCtx.EPF === undefined)
        upperCtx.EPF = upperCtx.ERF;
    if (upperCtx.EPF !== undefined && upperCtx.ERF === undefined)
        upperCtx.ERF = upperCtx.EPF;
    if (upperCtx.CONV !== undefined && upperCtx.CONVEYANCE === undefined)
        upperCtx.CONVEYANCE = upperCtx.CONV;
    if (upperCtx.CONVEYANCE !== undefined && upperCtx.CONV === undefined)
        upperCtx.CONV = upperCtx.CONVEYANCE;
    if (upperCtx.OT !== undefined && upperCtx.OVERTIME === undefined)
        upperCtx.OVERTIME = upperCtx.OT;
    if (upperCtx.OVERTIME !== undefined && upperCtx.OT === undefined)
        upperCtx.OT = upperCtx.OVERTIME;
    const tokens = [];
    let i = 0;
    while (i < trimmed.length) {
        const ch = trimmed[i];
        if (ch === ' ') {
            i++;
            continue;
        }
        if (ch === '(') {
            tokens.push({ type: 'LPAREN' });
            i++;
            continue;
        }
        if (ch === ')') {
            tokens.push({ type: 'RPAREN' });
            i++;
            continue;
        }
        if (ch === '+' || ch === '-' || ch === '*' || ch === '/') {
            tokens.push({ type: 'OP', value: ch });
            i++;
            continue;
        }
        if (/[0-9.]/.test(ch)) {
            let numStr = '';
            let dots = 0;
            while (i < trimmed.length && /[0-9.]/.test(trimmed[i])) {
                if (trimmed[i] === '.')
                    dots++;
                numStr += trimmed[i];
                i++;
            }
            if (dots > 1 || numStr === '.') {
                throw new PayrollConfigurationError(`Invalid numeric literal "${numStr}" in formula "${trimmed}".`, 'FORMULA_SYNTAX_ERROR');
            }
            tokens.push({ type: 'NUM', value: new Decimal(numStr) });
            continue;
        }
        if (/[A-Za-z_]/.test(ch)) {
            let ident = '';
            while (i < trimmed.length && /[A-Za-z0-9_]/.test(trimmed[i])) {
                ident += trimmed[i];
                i++;
            }
            const key = ident.toUpperCase();
            if (upperCtx[key] === undefined) {
                throw new PayrollConfigurationError(`Unresolved formula variable "${key}" in expression "${trimmed}".`, 'FORMULA_UNKNOWN_VARIABLE', [{ variable: key, formula: trimmed }]);
            }
            tokens.push({ type: 'NUM', value: new Decimal(upperCtx[key]) });
            continue;
        }
        throw new PayrollConfigurationError(`Unexpected token "${ch}" in formula "${trimmed}".`, 'FORMULA_SYNTAX_ERROR');
    }
    if (tokens.length === 0) {
        throw new PayrollConfigurationError('Formula contains no evaluable tokens.', 'FORMULA_EMPTY');
    }
    let pos = 0;
    const peek = () => tokens[pos];
    const consume = () => tokens[pos++];
    const parseFactor = () => {
        const tok = peek();
        if (!tok) {
            throw new PayrollConfigurationError(`Unexpected end of formula "${trimmed}".`, 'FORMULA_SYNTAX_ERROR');
        }
        if (tok.type === 'LPAREN') {
            consume();
            const val = parseExpression();
            const nextTok = peek();
            if (!nextTok || nextTok.type !== 'RPAREN') {
                throw new PayrollConfigurationError(`Unclosed parenthesis in formula "${trimmed}".`, 'FORMULA_SYNTAX_ERROR');
            }
            consume();
            return val;
        }
        if (tok.type === 'OP' && (tok.value === '+' || tok.value === '-')) {
            consume();
            const inner = parseFactor();
            return tok.value === '-' ? inner.negated() : inner;
        }
        if (tok.type === 'NUM') {
            consume();
            return tok.value;
        }
        throw new PayrollConfigurationError(`Unexpected operator in formula "${trimmed}".`, 'FORMULA_SYNTAX_ERROR');
    };
    const parseTerm = () => {
        let left = parseFactor();
        while (pos < tokens.length) {
            const tok = peek();
            if (tok && tok.type === 'OP' && (tok.value === '*' || tok.value === '/')) {
                consume();
                const right = parseFactor();
                if (tok.value === '*') {
                    left = left.times(right);
                }
                else {
                    if (right.isZero()) {
                        throw new PayrollConfigurationError(`Division by zero in formula "${trimmed}".`, 'FORMULA_DIVISION_BY_ZERO');
                    }
                    left = left.dividedBy(right);
                }
            }
            else {
                break;
            }
        }
        return left;
    };
    const parseExpression = () => {
        let left = parseTerm();
        while (pos < tokens.length) {
            const tok = peek();
            if (tok && tok.type === 'OP' && (tok.value === '+' || tok.value === '-')) {
                consume();
                const right = parseTerm();
                left = tok.value === '+' ? left.plus(right) : left.minus(right);
            }
            else {
                break;
            }
        }
        return left;
    };
    const result = parseExpression();
    if (pos < tokens.length) {
        throw new PayrollConfigurationError(`Unexpected trailing tokens in formula "${trimmed}".`, 'FORMULA_SYNTAX_ERROR');
    }
    if (!result.isFinite() || result.isNaN()) {
        throw new PayrollConfigurationError(`Formula "${trimmed}" produced a non-finite result.`, 'FORMULA_NON_FINITE');
    }
    return result;
};
export const evaluateFormulaStrict = (formula, context) => {
    return evaluateFormulaRaw(formula, context)
        .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
        .toNumber();
};
export const evaluateFormula = (formula, context) => {
    if (!formula || typeof formula !== 'string')
        return 0;
    try {
        return evaluateFormulaStrict(formula, context);
    }
    catch {
        return 0;
    }
};
/**
 * Validates an entire Payroll Settings component list for duplicate symbols, duplicate PF definitions,
 * invalid eligibility rules, unknown formula variables, syntax errors, and circular dependencies.
 */
export const validateSalaryComponents = (components) => {
    const errors = [];
    const seenCodes = new Set();
    let activePfCount = 0;
    for (const comp of components || []) {
        const code = String(comp.code || '').trim().toUpperCase();
        if (!code) {
            errors.push(`Component "${comp.name || 'Unnamed'}" is missing a component code.`);
            continue;
        }
        if (seenCodes.has(code)) {
            errors.push(`Duplicate component symbol "${code}" detected.`);
        }
        seenCodes.add(code);
        if (comp.active && comp.type === 'DEDUCTION' && getStatutoryComponentKind(comp) === 'PF') {
            activePfCount++;
            if (activePfCount > 1) {
                errors.push(`Multiple active Provident Fund (PF/EPF/ERF) deduction components detected ("${code}"). Only one active PF deduction is permitted.`);
            }
        }
        const elig = validateComponentEligibility(comp);
        if (!elig.isValid && elig.error) {
            errors.push(`Component "${comp.name || code}": ${elig.error}`);
        }
        if (comp.calculationMethod === 'FORMULA') {
            const fCheck = validateFormula(comp.formula || '', {
                currentComponentCode: code,
                allComponents: components.map((c) => ({
                    code: c.code,
                    formula: c.formula,
                    calculationMethod: c.calculationMethod,
                })),
                allowedVariables: [...Array.from(seenCodes), 'ERF', 'EPF'],
            });
            if (!fCheck.isValid) {
                errors.push(`Component "${comp.name || code}" formula error: ${fCheck.error}`);
            }
            else {
                // Test-evaluate with positive sample inputs to catch division by zero or invalid operator placement
                const sampleCtx = {
                    BASIC: 6000, HRA: 5250, DA: 3000, CONV: 750, CONVEYANCE: 750,
                    OT: 1111.11, OVERTIME: 1111.11, GROSS: 16111.11, CTC: 15000,
                    DAILY_SALARY: 500, WORKING_DAYS: 24, PAID_DAYS: 30, UNPAID_DAYS: 0,
                    LATE_COUNT: 0, LEAVE_DAYS: 0, INCENTIVE: 0, BONUS: 0, REWARD: 0,
                    ATTENDANCE_BONUS: 0, ERF: 1170, EPF: 1170, ESIC: 120.83,
                };
                for (const c of components) {
                    const uc = String(c.code || '').trim().toUpperCase();
                    if (uc && sampleCtx[uc] === undefined)
                        sampleCtx[uc] = 100;
                }
                try {
                    evaluateFormulaRaw(comp.formula || '', sampleCtx);
                }
                catch (err) {
                    errors.push(`Component "${comp.name || code}" formula evaluation failed: ${err?.message || err}`);
                }
            }
        }
    }
    return { isValid: errors.length === 0, errors };
};
export const validateFormula = (formula, options) => {
    if (!formula || !formula.trim()) {
        return { isValid: false, error: 'Formula cannot be empty' };
    }
    const trimmed = formula.trim();
    let balance = 0;
    for (const ch of trimmed) {
        if (ch === '(')
            balance++;
        if (ch === ')')
            balance--;
        if (balance < 0)
            return { isValid: false, error: 'Unbalanced parentheses' };
    }
    if (balance !== 0)
        return { isValid: false, error: 'Unclosed parenthesis' };
    const allowed = /^[A-Z0-9_.+\-*/() ]+$/i;
    if (!allowed.test(trimmed)) {
        return { isValid: false, error: 'Formula contains unsupported special characters' };
    }
    const compact = trimmed.replace(/\s+/g, '');
    if (/\(\)/.test(compact) || /^[*/]|[+\-*/]$/.test(compact) || /[+\-*/]{2,}/.test(compact) || /\([*/]/.test(compact) || /[+\-*/]\)/.test(compact)) {
        return { isValid: false, error: 'Formula contains invalid operator syntax' };
    }
    const rawTokens = trimmed.match(/\b[A-Za-z_][A-Za-z0-9_]*\b/g) || [];
    const referencedVariables = Array.from(new Set(rawTokens.map(t => t.toUpperCase())));
    const allowedSet = new Set(STANDARD_PAYROLL_VARIABLES);
    options?.allowedVariables?.forEach(v => v && allowedSet.add(v.trim().toUpperCase()));
    options?.allComponents?.forEach(c => c?.code && allowedSet.add(c.code.trim().toUpperCase()));
    const unknownVars = referencedVariables.filter(v => !allowedSet.has(v));
    if (unknownVars.length > 0) {
        return { isValid: false, error: `Unknown variable(s): ${unknownVars.join(', ')}`, referencedVariables };
    }
    const selfCode = options?.currentComponentCode?.trim().toUpperCase();
    if (selfCode) {
        if (referencedVariables.includes(selfCode)) {
            return { isValid: false, error: `Circular dependency detected: ${selfCode} cannot reference itself`, referencedVariables };
        }
        if (options?.allComponents && options.allComponents.length > 0) {
            const compMap = new Map();
            options.allComponents.forEach(c => {
                const code = (c.code || '').trim().toUpperCase();
                if (!code)
                    return;
                const fStr = code === selfCode ? trimmed : (c.calculationMethod === 'FORMULA' ? (c.formula || '') : '');
                const deps = (fStr.match(/\b[A-Za-z_][A-Za-z0-9_]*\b/g) || []).map(t => t.toUpperCase());
                compMap.set(code, Array.from(new Set(deps)));
            });
            compMap.set(selfCode, referencedVariables);
            const visited = new Set();
            const visiting = new Set();
            const findCycle = (node, path) => {
                if (visiting.has(node))
                    return [...path, node];
                if (visited.has(node))
                    return null;
                visiting.add(node);
                for (const next of compMap.get(node) || []) {
                    if (compMap.has(next)) {
                        const cycle = findCycle(next, [...path, node]);
                        if (cycle)
                            return cycle;
                    }
                }
                visiting.delete(node);
                visited.add(node);
                return null;
            };
            const cycle = findCycle(selfCode, []);
            if (cycle) {
                return { isValid: false, error: `Circular dependency detected: ${cycle.join(' → ')}`, referencedVariables };
            }
        }
    }
    return { isValid: true, referencedVariables };
};
export class PayrollConfigurationError extends Error {
    code;
    details;
    constructor(message, code = 'PF_CONFIGURATION_ERROR', details = []) {
        super(message);
        this.name = 'PayrollConfigurationError';
        this.code = code;
        this.details = details;
    }
}
/**
 * Validates and computes fixed salary components from percentages.
 * Percentages must sum to exactly 100.
 */
export const computeSalaryStructure = (input) => {
    const monthly = new Decimal(input.monthlySalary);
    const basicPct = new Decimal(input.basicPercentage);
    const daPct = new Decimal(input.daPercentage);
    const convPct = new Decimal(input.conveyancePercentage);
    const hraPct = new Decimal(input.hraPercentage);
    const pctSum = basicPct.plus(daPct).plus(convPct).plus(hraPct);
    if (monthly.isNegative()) {
        throw new Error('Monthly salary cannot be negative');
    }
    if (basicPct.isNegative() || daPct.isNegative() || convPct.isNegative() || hraPct.isNegative()) {
        throw new Error('Salary component percentages cannot be negative');
    }
    // Tolerant to small floating point precision in input (0.01)
    if (!pctSum.minus(100).abs().lessThanOrEqualTo(0.01)) {
        throw new Error(`Salary structure percentages must sum to 100% (current sum: ${pctSum.toString()}%)`);
    }
    const basicSalary = monthly.times(basicPct).dividedBy(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const da = monthly.times(daPct).dividedBy(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const conveyance = monthly.times(convPct).dividedBy(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const hra = monthly.times(hraPct).dividedBy(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const fixedGross = basicSalary.plus(da).plus(conveyance).plus(hra).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    return {
        monthlySalary: monthly.toDecimalPlaces(2).toNumber(),
        basicSalary: basicSalary.toNumber(),
        da: da.toNumber(),
        conveyance: conveyance.toNumber(),
        hra: hra.toNumber(),
        fixedGross: fixedGross.toNumber(),
        percentagesSum: pctSum.toNumber(),
        isValid: true,
    };
};
/**
 * Calculates Provident Fund (PF) contribution according to business policy.
 * Default PF Base = Basic + DA + Conveyance
 * Default PF Rate = 12%
 */
export const calculatePF = (basic, da, conveyance, hra, attendanceBonus, overtime, otherEarnings, pfEnabled, pfRate, wageComponents) => {
    if (!pfEnabled) {
        return {
            pfBase: new Decimal(0),
            pfRateApplied: new Decimal(0),
            pfAmount: new Decimal(0),
        };
    }
    // Strict rule: If PF is enabled, configuration must be valid. Never silently set PF = 0!
    if (pfRate === null || pfRate === undefined || isNaN(pfRate) || pfRate <= 0) {
        throw new PayrollConfigurationError('PF configuration is required to calculate payroll', 'PF_CONFIGURATION_ERROR', ['pf_rate is missing, disabled or invalid while pf_enabled is TRUE']);
    }
    const rate = new Decimal(pfRate);
    let base = new Decimal(0);
    if (wageComponents) {
        if (wageComponents.basic !== false)
            base = base.plus(basic);
        if (wageComponents.da !== false)
            base = base.plus(da);
        if (wageComponents.conveyance !== false)
            base = base.plus(conveyance);
        if (wageComponents.hra === true)
            base = base.plus(hra);
        if (wageComponents.attendance_bonus === true)
            base = base.plus(attendanceBonus);
        if (wageComponents.overtime === true)
            base = base.plus(overtime);
        if (wageComponents.other_earnings === true)
            base = base.plus(otherEarnings);
    }
    else {
        // Default standard project formula: Basic + DA + Conveyance
        base = basic.plus(da).plus(conveyance);
    }
    const pfAmount = base.times(rate).dividedBy(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    return {
        pfBase: base.toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
        pfRateApplied: rate,
        pfAmount,
    };
};
/**
 * Calculates ESIC contribution according to project business policy.
 * ESIC Base = Basic + DA + Conveyance + HRA + Attendance Bonus + Overtime + Other Earnings
 * Default ESIC Rate = 0.75%
 * Wage ceiling threshold: default ₹21,000
 */
export const calculateESIC = (basic, da, conveyance, hra, attendanceBonus, overtime, otherEarnings, grossSalary, esicEnabled, esicRate, threshold, wageComponents, isContributionPeriodContinuation, options) => {
    if (!esicEnabled) {
        return {
            esicBase: new Decimal(0),
            esicRateApplied: new Decimal(0),
            esicAmount: new Decimal(0),
            employerEsicRateApplied: new Decimal(0),
            employerEsicAmount: new Decimal(0),
            esicCovered: false,
        };
    }
    const wageCeiling = new Decimal(threshold ?? 21000);
    const eligibilityWage = options?.excludeOtFromEligibility
        ? Decimal.max(0, grossSalary.minus(overtime))
        : grossSalary;
    const isCovered = options?.esicCovered === true ||
        Boolean(isContributionPeriodContinuation) ||
        eligibilityWage.lessThanOrEqualTo(wageCeiling);
    // If eligibility wage exceeds statutory ceiling and employee is NOT covered / continuing, exempt
    if (!isCovered) {
        return {
            esicBase: new Decimal(0),
            esicRateApplied: new Decimal(0),
            esicAmount: new Decimal(0),
            employerEsicRateApplied: new Decimal(0),
            employerEsicAmount: new Decimal(0),
            esicCovered: false,
        };
    }
    const rate = new Decimal(esicRate ?? 0.75);
    const employerRate = new Decimal(options?.employerEsicRate ?? 3.25);
    let base = new Decimal(0);
    if (wageComponents) {
        if (wageComponents.basic !== false)
            base = base.plus(basic);
        if (wageComponents.da !== false)
            base = base.plus(da);
        if (wageComponents.conveyance !== false)
            base = base.plus(conveyance);
        if (wageComponents.hra !== false)
            base = base.plus(hra);
        if (wageComponents.attendance_bonus !== false)
            base = base.plus(attendanceBonus);
        if (wageComponents.overtime !== false)
            base = base.plus(overtime);
        if (wageComponents.other_earnings !== false)
            base = base.plus(otherEarnings);
    }
    else {
        // Default project formula: Basic + DA + Conveyance + HRA + Attendance Bonus + Overtime + Other Earnings
        base = basic
            .plus(da)
            .plus(conveyance)
            .plus(hra)
            .plus(attendanceBonus)
            .plus(overtime)
            .plus(otherEarnings);
    }
    const esicAmount = base.times(rate).dividedBy(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const employerEsicAmount = base.times(employerRate).dividedBy(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    return {
        esicBase: base.toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
        esicRateApplied: rate,
        esicAmount,
        employerEsicRateApplied: employerRate,
        employerEsicAmount,
        esicCovered: true,
    };
};
/**
 * Calculates Loss of Pay (LOP) based on attendance and working days.
 * Daily Salary = Monthly Salary / Working Days
 * LOP = Daily Salary * LOP Days
 */
export const calculateLOP = (monthlySalary, workingDays, lopDays) => {
    if (workingDays <= 0 || lopDays <= 0) {
        return {
            dailySalary: workingDays > 0 ? monthlySalary.dividedBy(workingDays).toDecimalPlaces(2) : new Decimal(0),
            lopAmount: new Decimal(0),
        };
    }
    const daysCount = new Decimal(workingDays);
    const unpaidDays = new Decimal(lopDays);
    const dailySalary = monthlySalary.dividedBy(daysCount).toDecimalPlaces(4, Decimal.ROUND_HALF_UP);
    const lopAmount = dailySalary.times(unpaidDays).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    return {
        dailySalary: dailySalary.toDecimalPlaces(2),
        lopAmount,
    };
};
/**
 * Main calculation engine: orchestrates authoritative Calendar Day Based Payroll calculation.
 * All computations use Decimal for full financial accuracy.
 */
export const computeFullPayroll = (input) => {
    const configured = input.configuredComponents || [];
    const activeConfiguredEarnings = configured.filter((c) => c.type === 'EARNING' && c.active);
    const activeConfiguredDeductions = configured.filter((c) => c.type === 'DEDUCTION' && c.active);
    const isCeo = isCeoOrOwnerEmployee({
        employeeId: input.employeeId,
        id: input.employeeContext?.id,
        role: input.employeeContext?.role,
        department: input.employeeContext?.department,
        designation: input.employeeContext?.designation,
    });
    // Nominal Monthly CTC (kept strictly distinct from earned/prorated pay)
    const nominalCtc = Number(input.employeeContext?.monthlyCtc ?? input.monthlySalary) || 0;
    const effectiveMonthlySalary = Number(input.monthlySalary) || nominalCtc;
    // 1. Resolve Full Monthly Earning Components (Payroll Settings-driven when configured, fallback to salary_structure percentages)
    const nominalEligCtx = {
        id: input.employeeContext?.id || input.employeeId,
        employeeId: input.employeeId,
        monthlyCtc: nominalCtc,
        basicSalary: input.employeeContext?.basicSalary ?? new Decimal(effectiveMonthlySalary).times(input.basicPercentage || 40).dividedBy(100).toNumber(),
        grossSalary: effectiveMonthlySalary,
        withPf: input.withPf !== undefined ? input.withPf : true,
        payrollMonth: input.payrollMonth,
        payrollYear: input.payrollYear,
        isContributionPeriodContinuation: input.employeeContext?.isContributionPeriodContinuation,
        ...(input.employeeContext || {}),
    };
    const baseEarningCodes = new Set(['BASIC', 'DA', 'HRA', 'CONV', 'CONVEYANCE']);
    const configuredBaseEarnings = activeConfiguredEarnings.filter((c) => baseEarningCodes.has(String(c.code || '').trim().toUpperCase()));
    let fullBasic;
    let fullDa;
    let fullConveyance;
    let fullHra;
    let fullFixedGross;
    let basicPctUsed = input.basicPercentage;
    let daPctUsed = input.daPercentage;
    let convPctUsed = input.conveyancePercentage;
    let hraPctUsed = input.hraPercentage;
    const earningConfigsByCode = new Map();
    const componentEvaluationsAudit = {};
    if (configuredBaseEarnings.length > 0) {
        let bDec = new Decimal(0);
        let dDec = new Decimal(0);
        let cDec = new Decimal(0);
        let hDec = new Decimal(0);
        // Evaluate BASIC first so any component referencing BASIC percentage/formula has nominal BASIC
        const orderedBase = [...configuredBaseEarnings].sort((a, b) => {
            const ca = String(a.code || '').toUpperCase();
            const cb = String(b.code || '').toUpperCase();
            if (ca === 'BASIC')
                return -1;
            if (cb === 'BASIC')
                return 1;
            return 0;
        });
        const nominalFormulaCtx = {
            CTC: effectiveMonthlySalary,
            GROSS: effectiveMonthlySalary,
            BASIC: 0,
            HRA: 0,
            DA: 0,
            CONV: 0,
            CONVEYANCE: 0,
            OT: 0,
            OVERTIME: 0,
        };
        for (const comp of orderedBase) {
            const code = String(comp.code || '').trim().toUpperCase();
            const eligible = isComponentEligible(comp, nominalEligCtx);
            let amt = new Decimal(0);
            if (eligible) {
                if (comp.calculationMethod === 'PERCENTAGE') {
                    const baseRef = comp.percentageBase === 'BASIC'
                        ? bDec
                        : new Decimal(effectiveMonthlySalary);
                    amt = baseRef.times(comp.defaultValue || 0).dividedBy(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
                }
                else if (comp.calculationMethod === 'FIXED_AMOUNT') {
                    amt = new Decimal(comp.defaultValue || 0).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
                }
                else if (comp.calculationMethod === 'FORMULA' && comp.formula) {
                    amt = evaluateFormulaRaw(comp.formula, nominalFormulaCtx).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
                }
            }
            earningConfigsByCode.set(code, comp);
            nominalFormulaCtx[code] = amt.toNumber();
            if (code === 'CONV')
                nominalFormulaCtx.CONVEYANCE = amt.toNumber();
            if (code === 'CONVEYANCE')
                nominalFormulaCtx.CONV = amt.toNumber();
            if (code === 'BASIC') {
                bDec = amt;
                if (comp.calculationMethod === 'PERCENTAGE')
                    basicPctUsed = comp.defaultValue;
            }
            else if (code === 'DA') {
                dDec = amt;
                if (comp.calculationMethod === 'PERCENTAGE')
                    daPctUsed = comp.defaultValue;
            }
            else if (code === 'CONV' || code === 'CONVEYANCE') {
                cDec = amt;
                if (comp.calculationMethod === 'PERCENTAGE')
                    convPctUsed = comp.defaultValue;
            }
            else if (code === 'HRA') {
                hDec = amt;
                if (comp.calculationMethod === 'PERCENTAGE')
                    hraPctUsed = comp.defaultValue;
            }
            componentEvaluationsAudit[code] = {
                id: comp.id,
                name: comp.name,
                type: comp.type,
                method: comp.calculationMethod,
                percentage: comp.defaultValue,
                percentageBase: comp.percentageBase,
                formula: comp.formula || null,
                eligible,
                nominalMonthlyAmount: amt.toNumber(),
            };
        }
        fullBasic = bDec;
        fullDa = dDec;
        fullConveyance = cDec;
        fullHra = hDec;
        fullFixedGross = fullBasic.plus(fullDa).plus(fullConveyance).plus(fullHra).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    }
    else {
        const structure = computeSalaryStructure({
            monthlySalary: effectiveMonthlySalary,
            basicPercentage: input.basicPercentage,
            daPercentage: input.daPercentage,
            conveyancePercentage: input.conveyancePercentage,
            hraPercentage: input.hraPercentage,
        });
        fullBasic = new Decimal(structure.basicSalary);
        fullDa = new Decimal(structure.da);
        fullConveyance = new Decimal(structure.conveyance);
        fullHra = new Decimal(structure.hra);
        fullFixedGross = new Decimal(structure.fixedGross);
    }
    // 2. Calendar Day Based Attendance & Payable Days Breakdown
    const calBreakdown = calculateCalendarDayPayrollAttendance({
        month: input.payrollMonth,
        year: input.payrollYear,
        employeeId: input.employeeId,
        employeeUuid: input.employeeContext?.id,
        joiningDate: input.joiningDate ?? input.attendance?.joiningDate ?? input.employeeContext?.joiningDate,
        exitDate: input.exitDate ?? input.attendance?.exitDate,
        weeklyOff: input.weeklyOff ?? input.attendance?.weeklyOff,
        weeklySchedules: input.weeklySchedules ?? input.attendance?.weeklySchedules,
        holidays: input.holidays ?? input.attendance?.holidays,
        employeeLocation: input.employeeContext?.branchId,
        attendanceRecords: input.attendanceRecords ?? input.attendance?.attendanceRecords,
        leaveRequests: input.leaveRequests ?? input.attendance?.leaveRequests,
        sandwichPolicies: input.sandwichPolicies ?? input.attendance?.sandwichPolicies,
        weekOffEligibilityPolicy: input.weekOffEligibilityPolicy,
        autoConvertPendingToLop: input.autoConvertPendingToLop,
        lopEnabled: input.settings?.lopEnabled !== false,
        isCeo,
        evaluationCutoffDate: input.evaluationCutoffDate,
        explicitLopDays: input.attendance?.lopDays,
        explicitPaidLeaveDays: input.attendance?.paidLeaveDays,
        explicitUnpaidLeaveDays: input.attendance?.unpaidLeaveDays,
        explicitAbsentDays: input.attendance?.absentDays,
        explicitHalfDays: input.attendance?.halfDays,
        explicitPresentDays: input.attendance?.presentDays,
    });
    const calendarDays = calBreakdown.calendarDays;
    const eligibleDays = calBreakdown.eligibleDays;
    const paidDays = calBreakdown.paidDays;
    const lopDays = calBreakdown.lopDays;
    const scheduledWorkingDays = calBreakdown.scheduledWorkingDays;
    const presentDays = calBreakdown.presentDays;
    const paidWeekOffDays = calBreakdown.paidWeekOffDays;
    const paidHolidayDays = calBreakdown.paidHolidayDays;
    const paidLeaveDays = calBreakdown.paidLeaveDays;
    // Resolve Configured Salary Divisor
    const resolvedDivisor = resolvePayrollSalaryDivisor({
        month: input.payrollMonth,
        year: input.payrollYear,
        divisorMode: input.salaryDivisorMode || input.overtimePolicy?.divisorMode || 'FIXED_DAYS',
        fixedDivisorDays: input.customSalaryDivisor || input.attendance.workingDays || input.settings.standardWorkingDays || 26,
    });
    // 3. Prorate Fixed Monthly Earnings ONCE by Paid Days / Total Calendar Days
    let basic = fullBasic;
    let da = fullDa;
    let conveyance = fullConveyance;
    let hra = fullHra;
    let fixedGross = fullFixedGross;
    if (!isCeo && paidDays < calendarDays) {
        if (paidDays <= 0 || calendarDays <= 0) {
            basic = new Decimal(0);
            da = new Decimal(0);
            conveyance = new Decimal(0);
            hra = new Decimal(0);
            fixedGross = new Decimal(0);
        }
        else {
            const paidDec = new Decimal(paidDays);
            const calDec = new Decimal(calendarDays);
            fixedGross = fullFixedGross.times(paidDec).dividedBy(calDec).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
            basic = fullBasic.times(paidDec).dividedBy(calDec).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
            da = fullDa.times(paidDec).dividedBy(calDec).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
            conveyance = fullConveyance.times(paidDec).dividedBy(calDec).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
            hra = fullHra.times(paidDec).dividedBy(calDec).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
            const componentSum = basic.plus(da).plus(conveyance).plus(hra);
            const diff = fixedGross.minus(componentSum);
            if (!diff.isZero() && diff.abs().lessThanOrEqualTo(0.05)) {
                if (hra.greaterThan(0)) {
                    hra = hra.plus(diff).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
                }
                else if (basic.greaterThan(0)) {
                    basic = basic.plus(diff).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
                }
            }
        }
    }
    const prorationRatio = isCeo || paidDays >= calendarDays || calendarDays <= 0
        ? new Decimal(1)
        : new Decimal(paidDays).dividedBy(calendarDays);
    // 4. Additional Earnings & Department-Based Overtime Calculation
    const attBonus = isCeo ? new Decimal(0) : new Decimal(input.earnings?.attendanceBonus ?? 0);
    let otHours = isCeo ? new Decimal(0) : new Decimal(input.earnings?.overtimeHours ?? 0);
    let otRate = isCeo ? new Decimal(0) : new Decimal(input.earnings?.overtimeRate ?? 0);
    let otAmount = isCeo ? new Decimal(0) : new Decimal(input.earnings?.overtimeAmount ?? 0);
    let overtimeAudit = null;
    const hasPolicyDrivenOtInputs = Boolean(!isCeo &&
        (input.overtimePolicy ||
            (input.departmentOtPolicies && input.departmentOtPolicies.length > 0) ||
            (input.approvedOvertimeRecords && input.approvedOvertimeRecords.length > 0)));
    // When department OT policies / approved OT records are present AND caller did not pass explicit override OT amount
    if (hasPolicyDrivenOtInputs && otAmount.isZero() && otHours.isZero()) {
        overtimeAudit = computeDepartmentAwareOvertime({
            employeeId: input.employeeId,
            employeeUuid: input.employeeContext?.id,
            departmentId: input.employeeContext?.departmentId,
            departmentName: input.employeeContext?.department,
            role: input.employeeContext?.role,
            designation: input.employeeContext?.designation,
            isCeo,
            payrollMonth: input.payrollMonth,
            payrollYear: input.payrollYear,
            monthlyCtc: nominalCtc,
            fullBasic: fullBasic.toNumber(),
            fullDa: fullDa.toNumber(),
            fullFixedGross: fullFixedGross.toNumber(),
            overtimePolicy: input.overtimePolicy,
            departmentOtPolicies: input.departmentOtPolicies,
            employeeOtPolicies: input.employeeOtPolicies,
            approvedOvertimeRecords: input.approvedOvertimeRecords,
            attendanceRecords: input.attendanceRecords ?? input.attendance?.attendanceRecords,
            fallbackDivisorMode: input.salaryDivisorMode,
            fallbackDivisorDays: resolvedDivisor.divisorDays,
        });
        otHours = new Decimal(overtimeAudit.totalHours);
        otRate = new Decimal(overtimeAudit.displayHourlyRate);
        otAmount = new Decimal(overtimeAudit.payableAmount);
    }
    else if (!isCeo && otAmount.isZero() && otHours.greaterThan(0)) {
        if (input.earnings?.overtimeWageBase || input.earnings?.overtimeMultiplier) {
            const enterpriseOt = calculateEnterpriseOvertimeRateAndAmount({
                approvedHours: otHours.toNumber(),
                wageBaseMode: input.earnings?.overtimeWageBase || (otRate.greaterThan(0) ? 'FIXED_HOURLY' : 'GROSS'),
                basicSalary: fullBasic.toNumber(),
                daSalary: fullDa.toNumber(),
                grossSalary: fullFixedGross.toNumber(),
                monthlyCtc: nominalCtc,
                fixedHourlyRate: otRate.toNumber() || 100,
                divisorDays: resolvedDivisor.divisorDays,
                dailyPaidHours: input.earnings?.standardShiftHours || 9,
                multiplier: input.earnings?.overtimeMultiplier || '1x Salary',
            });
            otRate = new Decimal(enterpriseOt.hourlyRate);
            otAmount = new Decimal(enterpriseOt.calculatedAmount);
        }
        else if (otRate.greaterThan(0)) {
            otAmount = otHours.times(otRate).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
        }
    }
    const bonus = new Decimal(input.earnings?.bonus ?? 0);
    const incentive = new Decimal(input.earnings?.incentive ?? 0);
    const commission = new Decimal(input.earnings?.commission ?? 0);
    const otherEarnings = new Decimal(input.earnings?.otherEarnings ?? 0);
    // 5. Authoritative Period-Wide Late Attendance Policy Evaluation
    let lateEvaluation = null;
    if (!isCeo && input.latePolicy) {
        lateEvaluation = evaluateMonthlyLatePolicyForPayroll({
            employee: {
                id: input.employeeContext?.id,
                employeeId: input.employeeId,
                department: input.employeeContext?.department,
                designation: input.employeeContext?.designation,
                workShift: input.assignedShift?.shiftName,
                attendanceMethod: input.attendanceMethod,
            },
            attendanceRecords: input.attendanceRecords ?? input.attendance?.attendanceRecords ?? [],
            policy: input.latePolicy,
            shifts: input.shifts || [],
            assignedShift: input.assignedShift || null,
            fullMonthlyBasic: fullBasic.toNumber(),
            calendarDays,
            payrollMonth: input.payrollMonth,
            payrollYear: input.payrollYear,
            isCeo,
        });
    }
    const lateDeductionDec = new Decimal(lateEvaluation?.deductionAmount ?? 0).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    // Dynamic eligibility context: keep nominal Monthly CTC distinct from earned/prorated gross!
    const eligibilityCtx = {
        id: input.employeeContext?.id || input.employeeId,
        employeeId: input.employeeId,
        monthlyCtc: nominalCtc,
        basicSalary: fullBasic.toNumber(),
        grossSalary: fullFixedGross.toNumber(),
        regularGrossExcludingOt: fixedGross.plus(attBonus).toNumber(),
        withPf: input.withPf !== undefined ? input.withPf : true,
        payrollMonth: input.payrollMonth,
        payrollYear: input.payrollYear,
        isContributionPeriodContinuation: input.employeeContext?.isContributionPeriodContinuation,
        ...(input.employeeContext || {}),
    };
    let customEarningsSum = new Decimal(0);
    const customEarningsBreakdown = [];
    const baseSkipCodes = new Set(['BASIC', 'DA', 'HRA', 'CONV', 'CONVEYANCE', 'OT', 'OVERTIME']);
    // Canonical formula context using earned/prorated components + exact persisted OT money amount
    const formulaCtx = {
        BASIC: basic.toNumber(),
        DA: da.toNumber(),
        CONV: conveyance.toNumber(),
        CONVEYANCE: conveyance.toNumber(),
        HRA: hra.toNumber(),
        OT: otAmount.toNumber(),
        OVERTIME: otAmount.toNumber(),
        ATTENDANCE_BONUS: attBonus.toNumber(),
        BONUS: bonus.toNumber(),
        INCENTIVE: incentive.toNumber(),
        REWARD: 0,
        GROSS: fixedGross.plus(otAmount).toNumber(),
        CTC: nominalCtc,
        DAILY_SALARY: calendarDays > 0 ? new Decimal(effectiveMonthlySalary).dividedBy(calendarDays).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber() : 0,
        WORKING_DAYS: scheduledWorkingDays,
        PAID_DAYS: paidDays,
        UNPAID_DAYS: lopDays,
        LEAVE_DAYS: paidLeaveDays,
        LATE_COUNT: lateEvaluation?.lateCount ?? 0,
    };
    // Evaluate additional non-base configured active earnings
    for (const comp of activeConfiguredEarnings) {
        const code = (comp.code || '').toUpperCase().trim();
        if (baseSkipCodes.has(code))
            continue;
        if (comp.calculationMethod === 'ATTENDANCE_OT' && otAmount.greaterThan(0))
            continue;
        const eligible = isComponentEligible(comp, eligibilityCtx);
        let amount = new Decimal(0);
        if (eligible) {
            if (comp.calculationMethod === 'FIXED_AMOUNT') {
                amount = new Decimal(comp.defaultValue || 0).times(prorationRatio).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
            }
            else if (comp.calculationMethod === 'PERCENTAGE') {
                const baseVal = comp.percentageBase === 'BASIC'
                    ? basic
                    : (comp.percentageBase === 'GROSS' ? fixedGross : new Decimal(nominalCtc).times(prorationRatio));
                amount = baseVal.times(comp.defaultValue || 0).dividedBy(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
            }
            else if (comp.calculationMethod === 'ATTENDANCE_OT') {
                amount = otAmount;
            }
            else if (comp.calculationMethod === 'FORMULA' && comp.formula) {
                amount = evaluateFormulaRaw(comp.formula, formulaCtx).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
            }
            if (code) {
                formulaCtx[code] = amount.toNumber();
            }
            if (amount.greaterThan(0)) {
                customEarningsSum = customEarningsSum.plus(amount);
                customEarningsBreakdown.push({
                    name: comp.name,
                    code,
                    category: 'EARNING',
                    amount: amount.toNumber(),
                    isConfidential: Boolean(comp.isConfidential),
                    description: comp.calculationMethod === 'PERCENTAGE'
                        ? `${comp.defaultValue}% of ${comp.percentageBase || 'CTC'} | Paid ${paidDays}/${calendarDays} days`
                        : comp.calculationMethod === 'FORMULA'
                            ? `Formula: ${comp.formula}`
                            : comp.calculationMethod === 'ATTENDANCE_OT'
                                ? 'Attendance-Based Overtime (OT)'
                                : `Fixed ₹${comp.defaultValue} | Paid ${paidDays}/${calendarDays} days`,
                });
            }
        }
        componentEvaluationsAudit[code || comp.id] = {
            id: comp.id,
            name: comp.name,
            type: comp.type,
            method: comp.calculationMethod,
            formula: comp.formula || null,
            eligible,
            amount: amount.toNumber(),
        };
    }
    // Gross Earnings = Prorated Fixed Gross + Attendance Bonus + Payable OT (once!) + Bonus + Incentive + Commission + Other + Custom Earnings
    const grossSalary = fixedGross
        .plus(attBonus)
        .plus(otAmount)
        .plus(bonus)
        .plus(incentive)
        .plus(commission)
        .plus(otherEarnings)
        .plus(customEarningsSum)
        .toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    eligibilityCtx.grossSalary = grossSalary.toNumber();
    eligibilityCtx.regularGrossExcludingOt = grossSalary.minus(otAmount).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber();
    formulaCtx.GROSS = grossSalary.toNumber();
    // 6. Deductions — Driven by Saved Active Payroll Settings Components (ERF/EPF, ESIC, PT, Custom)
    //    Falls back to legacy payroll_settings table ONLY when no matching component exists in configuredComponents.
    const isPfEligible = input.withPf !== undefined ? input.withPf : true;
    const configuredPfComp = configured.find((c) => c.type === 'DEDUCTION' && getStatutoryComponentKind(c) === 'PF');
    const configuredEsicComp = configured.find((c) => c.type === 'DEDUCTION' && getStatutoryComponentKind(c) === 'ESIC');
    const configuredPtComp = configured.find((c) => c.type === 'DEDUCTION' && getStatutoryComponentKind(c) === 'PT');
    const evaluateConfiguredDeduction = (comp) => {
        if (!comp.active) {
            return { eligible: false, rawAmount: new Decimal(0), amount: new Decimal(0), description: 'Disabled' };
        }
        const eligible = isComponentEligible(comp, eligibilityCtx);
        if (!eligible) {
            return { eligible: false, rawAmount: new Decimal(0), amount: new Decimal(0), description: 'Ineligible' };
        }
        let rawAmt = new Decimal(0);
        let desc = '';
        if (comp.calculationMethod === 'FIXED_AMOUNT') {
            rawAmt = new Decimal(comp.defaultValue || 0);
            desc = `Fixed ₹${comp.defaultValue}`;
        }
        else if (comp.calculationMethod === 'PERCENTAGE') {
            const baseVal = comp.percentageBase === 'BASIC'
                ? basic
                : (comp.percentageBase === 'CTC' ? new Decimal(nominalCtc) : grossSalary);
            rawAmt = baseVal.times(comp.defaultValue || 0).dividedBy(100);
            desc = `${comp.defaultValue}% of ${comp.percentageBase || 'GROSS'}`;
        }
        else if (comp.calculationMethod === 'ATTENDANCE_OT') {
            rawAmt = otAmount;
            desc = 'Attendance-Based Overtime (OT)';
        }
        else if (comp.calculationMethod === 'FORMULA') {
            if (!comp.formula || !comp.formula.trim()) {
                throw new PayrollConfigurationError(`Component "${comp.name}" (${comp.code}) has empty formula.`, 'FORMULA_EMPTY');
            }
            rawAmt = evaluateFormulaRaw(comp.formula, formulaCtx);
            desc = `Formula: ${comp.formula}`;
        }
        const rounded = Decimal.max(0, rawAmt).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
        return { eligible: true, rawAmount: rawAmt, amount: rounded, description: desc };
    };
    // PF / ERF Evaluation
    let pfBase = new Decimal(0);
    let pfRateApplied = new Decimal(0);
    let pfAmount = new Decimal(0);
    let pfLabel = 'Provident Fund (EPF)';
    let pfCode = 'EPF';
    let pfDesc = '';
    let pfConfidential = false;
    if (configuredPfComp) {
        pfLabel = configuredPfComp.name;
        pfCode = String(configuredPfComp.code || 'ERF').trim().toUpperCase();
        pfConfidential = Boolean(configuredPfComp.isConfidential);
        const pfEval = isPfEligible
            ? evaluateConfiguredDeduction(configuredPfComp)
            : { eligible: false, rawAmount: new Decimal(0), amount: new Decimal(0), description: 'Exempt (Without PF)' };
        pfAmount = pfEval.amount;
        pfBase = basic.plus(da).plus(conveyance).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
        pfRateApplied = pfEval.eligible ? new Decimal(configuredPfComp.calculationMethod === 'PERCENTAGE' ? configuredPfComp.defaultValue : 12) : new Decimal(0);
        pfDesc = pfEval.description;
        formulaCtx[pfCode] = pfAmount.toNumber();
        if (pfCode === 'ERF' && formulaCtx.EPF === undefined)
            formulaCtx.EPF = pfAmount.toNumber();
        if (pfCode === 'EPF' && formulaCtx.ERF === undefined)
            formulaCtx.ERF = pfAmount.toNumber();
        componentEvaluationsAudit[pfCode] = {
            id: configuredPfComp.id,
            name: configuredPfComp.name,
            code: pfCode,
            active: configuredPfComp.active,
            method: configuredPfComp.calculationMethod,
            formula: configuredPfComp.formula || null,
            eligible: pfEval.eligible,
            rawAmount: pfEval.rawAmount.toFixed(6),
            amount: pfAmount.toNumber(),
            inputs: { BASIC: formulaCtx.BASIC, DA: formulaCtx.DA, CONV: formulaCtx.CONV, HRA: formulaCtx.HRA },
        };
    }
    else {
        const pfEnabled = isPfEligible && input.settings.pfEnabled;
        const pfResult = calculatePF(basic, da, conveyance, hra, attBonus, otAmount, otherEarnings, pfEnabled, input.settings.pfRate, input.settings.pfWageComponents);
        pfBase = pfResult.pfBase;
        pfRateApplied = pfResult.pfRateApplied;
        pfAmount = pfResult.pfAmount;
        pfDesc = `${pfRateApplied.toString()}% on Base ₹${pfBase.toString()}`;
        formulaCtx.EPF = pfAmount.toNumber();
        formulaCtx.ERF = pfAmount.toNumber();
    }
    const employerPfRate = pfAmount.greaterThan(0) ? new Decimal(12) : new Decimal(0);
    const employerPfAmount = pfAmount.greaterThan(0)
        ? pfBase.times(employerPfRate).dividedBy(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
        : new Decimal(0);
    // ESIC Evaluation
    let esicBase = new Decimal(0);
    let esicRateApplied = new Decimal(0);
    let esicAmount = new Decimal(0);
    let employerEsicRate = new Decimal(0);
    let employerEsicAmount = new Decimal(0);
    let esicCovered = false;
    let esicLabel = 'ESIC Employee Contribution';
    let esicCode = 'ESIC';
    let esicDesc = '';
    let esicConfidential = false;
    if (configuredEsicComp) {
        esicLabel = configuredEsicComp.name;
        esicCode = String(configuredEsicComp.code || 'ESIC').trim().toUpperCase();
        esicConfidential = Boolean(configuredEsicComp.isConfidential);
        const esicEval = isPfEligible
            ? evaluateConfiguredDeduction(configuredEsicComp)
            : { eligible: false, rawAmount: new Decimal(0), amount: new Decimal(0), description: 'Exempt' };
        esicCovered = esicEval.eligible;
        esicAmount = esicEval.amount;
        esicBase = esicEval.eligible
            ? basic.plus(hra).plus(da).plus(conveyance).plus(otAmount).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
            : new Decimal(0);
        esicRateApplied = esicEval.eligible ? new Decimal(configuredEsicComp.calculationMethod === 'PERCENTAGE' ? configuredEsicComp.defaultValue : 0.75) : new Decimal(0);
        employerEsicRate = esicEval.eligible ? new Decimal(3.25) : new Decimal(0);
        employerEsicAmount = esicEval.eligible
            ? esicBase.times(employerEsicRate).dividedBy(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
            : new Decimal(0);
        esicDesc = esicEval.description;
        formulaCtx[esicCode] = esicAmount.toNumber();
        componentEvaluationsAudit[esicCode] = {
            id: configuredEsicComp.id,
            name: configuredEsicComp.name,
            code: esicCode,
            active: configuredEsicComp.active,
            method: configuredEsicComp.calculationMethod,
            formula: configuredEsicComp.formula || null,
            eligibilityType: configuredEsicComp.eligibilityType || 'ALL',
            eligibilityBase: configuredEsicComp.eligibilityBase || 'CTC',
            eligibilityOperator: configuredEsicComp.eligibilityOperator || '<=',
            eligibilityLimit: configuredEsicComp.eligibilityLimit ?? 21000,
            evaluatedSalaryFieldValue: configuredEsicComp.eligibilityBase === 'GROSS' ? eligibilityCtx.grossSalary : nominalCtc,
            eligible: esicEval.eligible,
            rawAmount: esicEval.rawAmount.toFixed(6),
            amount: esicAmount.toNumber(),
            inputs: {
                BASIC: formulaCtx.BASIC,
                HRA: formulaCtx.HRA,
                DA: formulaCtx.DA,
                CONV: formulaCtx.CONV,
                OT: formulaCtx.OT,
                GROSS: formulaCtx.GROSS,
                CTC: formulaCtx.CTC,
            },
        };
    }
    else {
        const esicEnabled = isPfEligible && input.settings.esicEnabled;
        const esicResult = calculateESIC(basic, da, conveyance, hra, attBonus, otAmount, otherEarnings, grossSalary, esicEnabled, input.settings.esicRate, input.settings.esicSalaryThreshold, input.settings.esicWageComponents, input.employeeContext?.isContributionPeriodContinuation, {
            excludeOtFromEligibility: input.employeeContext?.excludeOtFromEsicEligibility,
            esicCovered: input.employeeContext?.esicCovered,
            employerEsicRate: 3.25,
        });
        esicBase = esicResult.esicBase;
        esicRateApplied = esicResult.esicRateApplied;
        esicAmount = esicResult.esicAmount;
        employerEsicRate = esicResult.employerEsicRateApplied;
        employerEsicAmount = esicResult.employerEsicAmount;
        esicCovered = esicResult.esicCovered;
        esicDesc = `${esicRateApplied.toString()}% on Base ₹${esicBase.toString()}`;
        formulaCtx.ESIC = esicAmount.toNumber();
    }
    // 7. Professional Tax (PT)
    let ptAmount = new Decimal(0);
    if (configuredPtComp) {
        const ptEval = evaluateConfiguredDeduction(configuredPtComp);
        ptAmount = ptEval.amount;
        componentEvaluationsAudit[configuredPtComp.code || 'PT'] = {
            id: configuredPtComp.id,
            name: configuredPtComp.name,
            eligible: ptEval.eligible,
            amount: ptAmount.toNumber(),
        };
    }
    else if (input.settings.professionalTaxEnabled && grossSalary.greaterThan(0)) {
        ptAmount = new Decimal(input.settings.professionalTaxAmount ?? 200).toDecimalPlaces(2);
    }
    // 8. Calendar-Day Daily Salary & Informational LOP Amount (NOT subtracted a second time from Gross!)
    const dailySalaryDec = calendarDays > 0
        ? new Decimal(effectiveMonthlySalary).dividedBy(calendarDays).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
        : new Decimal(0);
    const lopAmountDec = isCeo || lopDays <= 0 || calendarDays <= 0
        ? new Decimal(0)
        : new Decimal(effectiveMonthlySalary).times(lopDays).dividedBy(calendarDays).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    // 9. Advance Loan Recovery, Other Deductions & Additional Custom Deductions
    const advanceRecovery = new Decimal(input.deductions?.advanceRecovery ?? 0);
    const loanRecovery = new Decimal(input.deductions?.loanRecovery ?? 0);
    const otherDeductions = new Decimal(input.deductions?.otherDeductions ?? 0);
    let customDeductionsSum = new Decimal(0);
    const customDeductionsBreakdown = [];
    for (const comp of activeConfiguredDeductions) {
        const statKind = getStatutoryComponentKind(comp);
        if (statKind === 'PF' || statKind === 'ESIC' || statKind === 'PT')
            continue;
        const code = (comp.code || '').toUpperCase().trim();
        const evalRes = evaluateConfiguredDeduction(comp);
        if (code) {
            formulaCtx[code] = evalRes.amount.toNumber();
        }
        componentEvaluationsAudit[code || comp.id] = {
            id: comp.id,
            name: comp.name,
            type: comp.type,
            method: comp.calculationMethod,
            formula: comp.formula || null,
            eligible: evalRes.eligible,
            rawAmount: evalRes.rawAmount.toFixed(6),
            amount: evalRes.amount.toNumber(),
        };
        if (evalRes.amount.greaterThan(0)) {
            customDeductionsSum = customDeductionsSum.plus(evalRes.amount);
            customDeductionsBreakdown.push({
                name: comp.isConfidential ? 'Other Deduction' : comp.name,
                code,
                category: 'DEDUCTION',
                amount: evalRes.amount.toNumber(),
                isConfidential: Boolean(comp.isConfidential),
                description: comp.isConfidential ? undefined : evalRes.description,
            });
        }
    }
    // Total Deductions = PF + ESIC + PT + Late Attendance Deduction + Advance + Loan + Other + Custom Deductions
    const totalDeductions = pfAmount
        .plus(esicAmount)
        .plus(ptAmount)
        .plus(lateDeductionDec)
        .plus(advanceRecovery)
        .plus(loanRecovery)
        .plus(otherDeductions)
        .plus(customDeductionsSum)
        .toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    // Final Net Salary = Gross Earnings - Total Deductions (exact to the paisa)
    const netSalary = Decimal.max(0, grossSalary.minus(totalDeductions)).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const amountInWords = amountToIndianWords(netSalary.toNumber());
    // Earnings Breakdown (exact labels from Payroll Settings when configured)
    const paidDescSuffix = `Paid ${paidDays}/${calendarDays} days`;
    const basicCompCfg = earningConfigsByCode.get('BASIC');
    const hraCompCfg = earningConfigsByCode.get('HRA');
    const daCompCfg = earningConfigsByCode.get('DA');
    const convCompCfg = earningConfigsByCode.get('CONV') || earningConfigsByCode.get('CONVEYANCE');
    const earningsBreakdown = [];
    if (basic.greaterThan(0) || configuredBaseEarnings.length === 0) {
        earningsBreakdown.push({
            name: basicCompCfg?.name || 'Basic Salary',
            code: 'BASIC',
            category: 'EARNING',
            amount: basic.toNumber(),
            description: `${basicPctUsed}% of CTC | ${paidDescSuffix}`,
        });
    }
    if (hra.greaterThan(0) || configuredBaseEarnings.length === 0) {
        earningsBreakdown.push({
            name: hraCompCfg?.name || 'House Rent Allowance (HRA)',
            code: 'HRA',
            category: 'EARNING',
            amount: hra.toNumber(),
            description: `${hraPctUsed}% of CTC | ${paidDescSuffix}`,
        });
    }
    if (da.greaterThan(0) || configuredBaseEarnings.length === 0) {
        earningsBreakdown.push({
            name: daCompCfg?.name || 'Dearness Allowance (DA)',
            code: 'DA',
            category: 'EARNING',
            amount: da.toNumber(),
            description: `${daPctUsed}% of CTC | ${paidDescSuffix}`,
        });
    }
    if (conveyance.greaterThan(0) || configuredBaseEarnings.length === 0) {
        earningsBreakdown.push({
            name: convCompCfg?.name || 'Conveyance Allowance',
            code: 'CONV',
            category: 'EARNING',
            amount: conveyance.toNumber(),
            description: `${convPctUsed}% of CTC | ${paidDescSuffix}`,
        });
    }
    if (attBonus.greaterThan(0)) {
        earningsBreakdown.push({ name: 'Attendance Bonus', code: 'ATTENDANCE_BONUS', category: 'EARNING', amount: attBonus.toNumber() });
    }
    if (otAmount.greaterThan(0)) {
        const otHrsDisplay = otHours.toNumber();
        const otRateDisplay = otRate.toNumber();
        const multDisplay = overtimeAudit ? `${overtimeAudit.multiplier}x` : '1x';
        earningsBreakdown.push({
            name: otHrsDisplay > 0 ? `Overtime (OT) — ${otHrsDisplay} hrs` : 'Overtime (OT)',
            code: 'OT',
            category: 'EARNING',
            amount: otAmount.toNumber(),
            description: overtimeAudit
                ? `${overtimeAudit.totalHours} hrs @ ₹${overtimeAudit.displayHourlyRate}/hr (${multDisplay}, ${overtimeAudit.rateMethod}, ${overtimeAudit.divisorDays}d/${overtimeAudit.dailyPaidHours}h)`
                : `${otHrsDisplay} hrs @ ₹${otRateDisplay}/hr`,
        });
    }
    if (bonus.greaterThan(0)) {
        earningsBreakdown.push({ name: 'Bonus', code: 'BONUS', category: 'EARNING', amount: bonus.toNumber() });
    }
    if (incentive.greaterThan(0)) {
        earningsBreakdown.push({ name: 'Performance Incentive', code: 'INCENTIVE', category: 'EARNING', amount: incentive.toNumber() });
    }
    if (commission.greaterThan(0)) {
        earningsBreakdown.push({ name: 'Sales Commission', code: 'COMMISSION', category: 'EARNING', amount: commission.toNumber() });
    }
    if (otherEarnings.greaterThan(0)) {
        earningsBreakdown.push({ name: 'Other Earnings', code: 'OTHER', category: 'EARNING', amount: otherEarnings.toNumber() });
    }
    earningsBreakdown.push(...customEarningsBreakdown);
    const deductionsBreakdown = [];
    if (pfAmount.greaterThan(0)) {
        deductionsBreakdown.push({
            name: pfConfidential ? 'Statutory Deduction' : pfLabel,
            code: pfCode,
            category: 'DEDUCTION',
            amount: pfAmount.toNumber(),
            isConfidential: pfConfidential,
            description: pfConfidential ? undefined : pfDesc,
        });
    }
    if (esicAmount.greaterThan(0)) {
        deductionsBreakdown.push({
            name: esicConfidential ? 'Statutory Deduction' : esicLabel,
            code: esicCode,
            category: 'DEDUCTION',
            amount: esicAmount.toNumber(),
            isConfidential: esicConfidential,
            description: esicConfidential ? undefined : esicDesc,
        });
    }
    if (ptAmount.greaterThan(0)) {
        deductionsBreakdown.push({ name: 'Professional Tax (PT)', code: 'PT', category: 'DEDUCTION', amount: ptAmount.toNumber() });
    }
    if (lateDeductionDec.greaterThan(0)) {
        deductionsBreakdown.push({
            name: lateEvaluation?.isConfidential ? (lateEvaluation.genericCategoryLabel || 'OTHERS') : 'Late Attendance Deduction',
            code: 'LATE_DEDUCTION',
            category: 'DEDUCTION',
            amount: lateDeductionDec.toNumber(),
            isConfidential: Boolean(lateEvaluation?.isConfidential),
            description: lateEvaluation?.isConfidential ? undefined : (lateEvaluation?.ruleApplied || 'Late attendance penalty'),
        });
    }
    if (advanceRecovery.greaterThan(0)) {
        deductionsBreakdown.push({ name: 'Advance Salary Recovery', code: 'ADVANCE', category: 'DEDUCTION', amount: advanceRecovery.toNumber() });
    }
    if (loanRecovery.greaterThan(0)) {
        deductionsBreakdown.push({ name: 'Loan Recovery (EMI)', code: 'LOAN', category: 'DEDUCTION', amount: loanRecovery.toNumber() });
    }
    if (otherDeductions.greaterThan(0)) {
        deductionsBreakdown.push({ name: 'Other Deductions', code: 'OTHER_DED', category: 'DEDUCTION', amount: otherDeductions.toNumber() });
    }
    deductionsBreakdown.push(...customDeductionsBreakdown);
    const calculationAudit = {
        calculatedAt: new Date().toISOString(),
        settingsVersion: input.settingsVersion || 1,
        nominalMonthlyCtc: nominalCtc,
        effectiveSalaryStructureBase: effectiveMonthlySalary,
        ctcVsStructureDelta: Number((effectiveMonthlySalary - nominalCtc).toFixed(2)),
        calendarDays,
        paidDays,
        lopDays,
        prorationFactor: prorationRatio.toFixed(6),
        formulaInputs: formulaCtx,
        components: componentEvaluationsAudit,
        overtimeAudit,
        latePolicyAudit: lateEvaluation,
        reconciliation: {
            earningsSum: earningsBreakdown.reduce((s, i) => s.plus(i.amount), new Decimal(0)).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber(),
            grossSalary: grossSalary.toNumber(),
            deductionsSum: deductionsBreakdown.reduce((s, i) => s.plus(i.amount), new Decimal(0)).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber(),
            totalDeductions: totalDeductions.toNumber(),
            netSalary: netSalary.toNumber(),
            amountInWords,
        },
    };
    return {
        employeeId: input.employeeId,
        payrollMonth: input.payrollMonth,
        payrollYear: input.payrollYear,
        withPf: isPfEligible,
        monthlySalary: effectiveMonthlySalary,
        basicSalary: basic.toNumber(),
        da: da.toNumber(),
        conveyance: conveyance.toNumber(),
        hra: hra.toNumber(),
        fixedGross: fixedGross.toNumber(),
        attendanceBonus: attBonus.toNumber(),
        overtimeHours: otHours.toNumber(),
        overtimeRate: otRate.toNumber(),
        overtimeAmount: otAmount.toNumber(),
        bonus: bonus.toNumber(),
        incentive: incentive.toNumber(),
        commission: commission.toNumber(),
        otherEarnings: otherEarnings.toNumber(),
        grossSalary: grossSalary.toNumber(),
        pfBase: pfBase.toNumber(),
        pfRate: pfRateApplied.toNumber(),
        pfAmount: pfAmount.toNumber(),
        employerPfRate: employerPfRate.toNumber(),
        employerPfAmount: employerPfAmount.toNumber(),
        esicBase: esicBase.toNumber(),
        esicRate: esicRateApplied.toNumber(),
        esicAmount: esicAmount.toNumber(),
        employerEsicRate: employerEsicRate.toNumber(),
        employerEsicAmount: employerEsicAmount.toNumber(),
        esicCovered,
        otVariableAmount: otAmount.toNumber(),
        professionalTax: ptAmount.toNumber(),
        calendarDays,
        calendarDaysInMonth: calendarDays,
        eligibleDays,
        workingDays: scheduledWorkingDays,
        scheduledWorkingDays,
        salaryDivisorUsed: overtimeAudit?.divisorDays ?? resolvedDivisor.divisorDays,
        salaryDivisorMode: overtimeAudit?.divisorMode ?? resolvedDivisor.modeUsed,
        presentDays,
        paidWeekOffDays,
        paidHolidayDays,
        overlappingHolidayDays: calBreakdown.overlappingHolidayDays,
        paidLeaveDays,
        lopDays,
        paidDays,
        totalPaidDays: paidDays,
        pendingAttendanceDays: calBreakdown.pendingAttendanceDays,
        dailySalary: dailySalaryDec.toNumber(),
        lopAmount: lopAmountDec.toNumber(),
        lateAttendanceDeduction: lateDeductionDec.toNumber(),
        lateCount: lateEvaluation?.lateCount ?? 0,
        latePolicyDetails: lateEvaluation?.ruleApplied || 'No deduction',
        advanceRecovery: advanceRecovery.toNumber(),
        loanRecovery: loanRecovery.toNumber(),
        otherDeductions: otherDeductions.toNumber(),
        totalDeductions: totalDeductions.toNumber(),
        netSalary: netSalary.toNumber(),
        amountInWords,
        settingsVersion: input.settingsVersion || 1,
        calculationAudit,
        earningsBreakdown,
        deductionsBreakdown,
    };
};
//# sourceMappingURL=calculationEngine.js.map