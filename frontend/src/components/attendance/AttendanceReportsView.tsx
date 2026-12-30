import React, { useState, useMemo, useEffect, useDeferredValue } from 'react';
import { useHRMS } from '../../context/HRMSContext';
import { FilterReportsModal, FilterReportsState, initialFilterReportsState } from '../common/FilterReportsModal';
import { DateInput } from '../common/DateInput';
import {
  Calendar,
  UserX,
  UserCheck,
  Clock,
  LogOut,
  CircleDot,
  Timer,
  ClipboardList,
  SlidersHorizontal,
  Download,
  FileText,
  Search,
  CheckCircle2,
  AlertCircle,
  Home,
  Flame,
  MapPin,
  X,
  Plus,
  ChevronDown,
  ChevronRight,
  PhoneCall,
  Users,
  PhoneMissed,
  Contact
} from 'lucide-react';
import { isModuleEntitledForUser } from '../../utils/roleAccess';
import { callTrackingService, type CallReportType } from '../../services/callTrackingService';
import { CallTrackingReportTable } from '../call-tracking/CallTrackingReportTable';
import { toNum, formatCurrency } from '../../utils/numbers';
import { formatDateDDMMYYYY, normalizeToYYYYMMDD, formatTimeDisplay } from '../../utils/dateUtils';
import { resolveProvisionalBiometricCheckout } from '../../utils/biometricCheckoutDisplay';
import { downloadCSV, downloadExcel, downloadPDF } from '../../utils/exportUtils';
import { downloadPagarBookMusterRollExcel } from '../../utils/pagarBookMusterRollExporter';
import { ExportDropdown } from '../common/ExportDropdown';
import { MusterRollModule } from './MusterRollModule';
import { ManualAttendanceEntryModal } from './ManualAttendanceEntryModal';
import { AttendanceRecord } from '../../types/hrms';
import { isAttendanceExemptEmployee, isOwnerOrCEO } from '../../data/hrmsInitialData';
import {
  calculateEnterpriseOvertimeRateAndAmount,
  formatHoursAndMinutes,
  formatRecordWorkingAndOtDurations,
  resolveEmployeeOtEligibility,
  calculateDailyOvertimeFromWorkedMinutes,
  resolveOvernightAttendanceSession,
  isEffectiveLateAttendanceRecord,
  isNonWorkingOtStatus,
  resolveCanonicalWorkedMinutes,
  deduplicateAttendanceRecordsByEmpDate,
  aggregateEmployeeOvertimeSummary
} from '../../services/attendanceCalculationEngine';

export type ReportTypeKey =
  | 'muster'
  | 'absent'
  | 'present'
  | 'late'
  | 'early'
  | 'halfday'
  | 'overtime'
  | 'leave'
  | 'remote'
  | 'call_daily'
  | 'call_employee'
  | 'call_missed'
  | 'call_lead';

const CALL_REPORT_TYPE_MAP: Partial<Record<ReportTypeKey, CallReportType>> = {
  call_daily: 'daily_call',
  call_employee: 'employee_wise',
  call_missed: 'missed_calls',
  call_lead: 'lead_wise',
};

interface AttendanceReportsViewProps {
  onOpenFilter?: () => void;
  filterReports?: FilterReportsState;
  title?: string;
  subtitle?: string;
  includeCallReports?: boolean;
}

export const AttendanceReportsView: React.FC<AttendanceReportsViewProps> = ({
  onOpenFilter,
  filterReports: externalFilterReports,
  title,
  subtitle,
  includeCallReports = false
}) => {
  const {
    employees,
    attendanceRecords,
    leaveRequests,
    departments,
    currentUser,
    shifts,
    holidayPolicies,
    businessSettings,
    companyInfo,
    overtimePolicy,
    departmentOtPolicies,
    employeeOtPolicies,
    payrollSettingsConfig,
    attendancePolicies,
    masterAttendancePolicies
  } = useHRMS();

  const isHrOrCeo =
    currentUser?.role === 'Super Admin' ||
    currentUser?.role === 'CEO' ||
    currentUser?.role === 'HR Manager' ||
    currentUser?.role === 'HR Admin' ||
    currentUser?.role === 'Management';

  const showCallTrackingReports =
    includeCallReports && isModuleEntitledForUser('call_tracking', currentUser);

  const [isManualAttendanceModalOpen, setIsManualAttendanceModalOpen] = useState<boolean>(false);

  // Filter Modal & Active Filters State
  const [isFilterModalOpen, setIsFilterModalOpen] = useState<boolean>(false);
  const [activeFilters, setActiveFilters] = useState<FilterReportsState>(() => {
    return externalFilterReports || initialFilterReportsState;
  });

  useEffect(() => {
    if (externalFilterReports) {
      setActiveFilters(externalFilterReports);
    }
  }, [externalFilterReports]);

  const handleOpenFilter = () => {
    if (onOpenFilter) onOpenFilter();
    setIsFilterModalOpen(true);
  };

  const handleApplyFilter = (newFilters: FilterReportsState) => {
    setActiveFilters(newFilters);
    setIsFilterModalOpen(false);
  };

  const handleResetFilter = () => {
    setActiveFilters(initialFilterReportsState);
    setIsFilterModalOpen(false);
  };

  const activeFilterCount = useMemo(() => {
    let count = 0;
    count += (activeFilters.branches || []).length;
    count += (activeFilters.departments || []).length;
    const branchDepts = activeFilters.branchDepartments || {};
    Object.values(branchDepts).forEach(depts => {
      count += depts.length;
    });
    count += (activeFilters.shifts || []).length;
    count += (activeFilters.employmentTypes || []).length;
    count += (activeFilters.modesOfWork || []).length;
    return count;
  }, [activeFilters]);

  // Date Range (default: 1st of current month to today)
  const currentMonthInfo = useMemo(() => {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return {
      monthStart: `${y}-${m}-01`,
      today: `${y}-${m}-${day}`
    };
  }, []);

  const [fromDate, setFromDate] = useState<string>(currentMonthInfo.monthStart);
  const [toDate, setToDate] = useState<string>(currentMonthInfo.today);
  const [selectedReportType, setSelectedReportType] = useState<ReportTypeKey>('muster');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const [reportSortMode, setReportSortMode] = useState<'day_then_emp' | 'emp_then_day' | 'emp_summary'>('day_then_emp');
  const [expandedOtEmpKey, setExpandedOtEmpKey] = useState<string | null>(null);

  useEffect(() => {
    if (selectedReportType !== 'overtime' && reportSortMode === 'emp_summary') {
      setReportSortMode('day_then_emp');
    }
    setExpandedOtEmpKey(null);
  }, [selectedReportType, fromDate, toDate]);

  // O(1) employee lookup & code/numeric-key cache (eliminates O(N^2 log N) scans inside sort comparators)
  const employeeLookup = useMemo(() => {
    const byKey = new Map<string, (typeof employees)[number]>();
    const codeByKey = new Map<string, string>();
    const numByCode = new Map<string, number>();
    for (let i = 0; i < employees.length; i++) {
      const e = employees[i];
      const code = String(e.employeeId || '').trim();
      const codeLow = code.toLowerCase();
      const idLow = String(e.id || '').trim().toLowerCase();
      if (codeLow) {
        byKey.set(codeLow, e);
        codeByKey.set(codeLow, code);
      }
      if (idLow) {
        byKey.set(idLow, e);
        codeByKey.set(idLow, code || String(e.id || '').trim());
      }
      if (code && !numByCode.has(code)) {
        const parsed = parseInt(code.replace(/\D+/g, ''), 10);
        numByCode.set(code, isNaN(parsed) ? Number.MAX_SAFE_INTEGER : parsed);
      }
    }
    return { byKey, codeByKey, numByCode };
  }, [employees]);

  const resolveEmployeeCode = (empIdOrCode?: string): string => {
    if (!empIdOrCode) return '';
    const clean = String(empIdOrCode).trim();
    return employeeLookup.codeByKey.get(clean.toLowerCase()) || clean;
  };

  const compareEmpCodes = (idA?: string, idB?: string): number => {
    const codeA = resolveEmployeeCode(idA);
    const codeB = resolveEmployeeCode(idB);
    const numA = employeeLookup.numByCode.get(codeA) ?? parseInt(codeA.replace(/\D+/g, ''), 10);
    const numB = employeeLookup.numByCode.get(codeB) ?? parseInt(codeB.replace(/\D+/g, ''), 10);
    if (!isNaN(numA) && !isNaN(numB) && numA !== numB) {
      return numA - numB;
    }
    return codeA.localeCompare(codeB, undefined, { numeric: true, sensitivity: 'base' });
  };

  const compareDateAndEmp = (
    dateRawA?: string,
    empIdA?: string,
    dateRawB?: string,
    empIdB?: string,
    mode: 'day_then_emp' | 'emp_then_day' | 'emp_summary' = reportSortMode
  ): number => {
    const dA = normalizeToYYYYMMDD(dateRawA || '') || '9999-12-31';
    const dB = normalizeToYYYYMMDD(dateRawB || '') || '9999-12-31';
    if (mode === 'emp_then_day' || mode === 'emp_summary') {
      const empCmp = compareEmpCodes(empIdA, empIdB);
      if (empCmp !== 0) return empCmp;
      return dA.localeCompare(dB);
    }
    const dateCmp = dA.localeCompare(dB);
    if (dateCmp !== 0) return dateCmp;
    return compareEmpCodes(empIdA, empIdB);
  };

  // Generate array of date strings between fromDate and toDate
  const dateRangeList = useMemo(() => {
    const normFrom = normalizeToYYYYMMDD(fromDate) || currentMonthInfo.monthStart;
    const normTo = normalizeToYYYYMMDD(toDate) || currentMonthInfo.today;
    const [startStr, endStr] = normFrom <= normTo ? [normFrom, normTo] : [normTo, normFrom];

    const dates: string[] = [];
    try {
      const [y1, m1, d1] = startStr.split('-').map(n => parseInt(n, 10));
      const [y2, m2, d2] = endStr.split('-').map(n => parseInt(n, 10));
      const current = new Date(y1, m1 - 1, d1, 12, 0, 0);
      const end = new Date(y2, m2 - 1, d2, 12, 0, 0);
      let count = 0;
      while (current <= end && count < 366) {
        const y = current.getFullYear();
        const m = String(current.getMonth() + 1).padStart(2, '0');
        const d = String(current.getDate()).padStart(2, '0');
        dates.push(`${y}-${m}-${d}`);
        current.setDate(current.getDate() + 1);
        count++;
      }
    } catch {
      dates.push(currentMonthInfo.today);
    }
    return dates.length > 0 ? dates : [currentMonthInfo.today];
  }, [fromDate, toDate, currentMonthInfo]);

  // Filtered employees based on Scope Filters
  const filteredEmployees = useMemo(() => {
    return employees.filter(emp => {
      if (isAttendanceExemptEmployee(emp) || isOwnerOrCEO(emp)) return false;

      // Strictly show active employees in attendance reports
      const statusStr = (emp.status || '').toLowerCase().trim();
      const accountStatusStr = ((emp as any).accountStatus || '').toLowerCase().trim();
      const profileStatusStr = ((emp as any).profile_data?.status || '').toLowerCase().trim();
      if (
        statusStr === 'inactive' ||
        statusStr === 'terminated' ||
        accountStatusStr === 'deactivated' ||
        accountStatusStr === 'disabled' ||
        profileStatusStr === 'inactive' ||
        (emp as any).isActive === false ||
        emp.employeeId === 'EMP-000'
      ) {
        return false;
      }

      // Scope filters: branch
      if (activeFilters.branches && activeFilters.branches.length > 0) {
        const empBranch = (emp.workLocation || (emp as any).branch || '').toLowerCase().trim();
        const matchesBranch = activeFilters.branches.some(b => {
          const target = b.toLowerCase().trim();
          return empBranch === target || empBranch.includes(target) || target.includes(empBranch);
        });
        if (!matchesBranch) return false;
      }

      // Scope filters: department
      if (activeFilters.departments && activeFilters.departments.length > 0) {
        const empDept = (emp.department || '').toLowerCase().trim();
        const matchesDept = activeFilters.departments.some(d => {
          const target = d.toLowerCase().trim();
          return empDept === target || empDept.includes(target) || target.includes(empDept);
        });
        if (!matchesDept) return false;
      }

      // Legacy Scope filters: branch / department
      const branchDepts = activeFilters.branchDepartments || {};
      const activeBranches = Object.keys(branchDepts);
      if (activeBranches.length > 0) {
        let matchesBranchDept = false;
        for (const branch of activeBranches) {
          const depts = branchDepts[branch] || [];
          if (depts.length === 0 || depts.includes(emp.department)) {
            matchesBranchDept = true;
            break;
          }
        }
        if (!matchesBranchDept) return false;
      }

      // Employment types
      if (activeFilters.employmentTypes && activeFilters.employmentTypes.length > 0) {
        if (!activeFilters.employmentTypes.includes(emp.employmentType)) return false;
      }

      // Shift filter based on Company Shifts
      if (activeFilters.shifts && activeFilters.shifts.length > 0) {
        const empShift = emp.workShift ||
          shifts.find(s => s.assignments?.some(a => a.employeeId === emp.employeeId || a.employeeId === emp.id))?.shiftName ||
          shifts[0]?.shiftName;
        const matchesShift = activeFilters.shifts.some(selectedShift =>
          empShift && (
            empShift === selectedShift ||
            empShift.toLowerCase().includes(selectedShift.toLowerCase()) ||
            selectedShift.toLowerCase().includes(empShift.toLowerCase())
          )
        );
        if (!matchesShift) return false;
      }

      // Search
      if (deferredSearchQuery.trim()) {
        const q = deferredSearchQuery.toLowerCase();
        const fullName = `${emp.firstName} ${emp.lastName}`.toLowerCase();
        if (!fullName.includes(q) && !emp.employeeId.toLowerCase().includes(q) && !emp.department.toLowerCase().includes(q)) {
          return false;
        }
      }

      return true;
    }).sort((a, b) => compareEmpCodes(a.employeeId, b.employeeId));
  }, [employees, activeFilters, deferredSearchQuery, shifts, employeeLookup]);

  // Attendance Records inside date range & matching employees
  const filteredAttendance = useMemo(() => {
    const validEmpCodes = new Set(filteredEmployees.map(e => (e.employeeId || '').toLowerCase().trim()));
    const validEmpUids = new Set(filteredEmployees.map(e => (e.id || '').toLowerCase().trim()));

    const normFrom = normalizeToYYYYMMDD(fromDate) || '1970-01-01';
    const normTo = normalizeToYYYYMMDD(toDate) || '2099-12-31';
    const [startStr, endStr] = normFrom <= normTo ? [normFrom, normTo] : [normTo, normFrom];

    const matched: { rec: AttendanceRecord; dateKey: string; code: string; num: number }[] = [];
    for (let i = 0; i < attendanceRecords.length; i++) {
      const r = attendanceRecords[i];
      const rDate = normalizeToYYYYMMDD(r.date || r.shiftDate);
      if (!rDate || rDate < startStr || rDate > endStr) continue;
      const rEmp = (r.employeeId || '').toLowerCase().trim();
      if (!validEmpCodes.has(rEmp) && !validEmpUids.has(rEmp)) continue;
      const code = employeeLookup.codeByKey.get(rEmp) || String(r.employeeId || '').trim();
      const num = employeeLookup.numByCode.get(code) ?? Number.MAX_SAFE_INTEGER;
      matched.push({ rec: r, dateKey: rDate, code, num });
    }
    matched.sort((a, b) => {
      if (reportSortMode === 'emp_then_day') {
        if (a.num !== b.num) return a.num - b.num;
        if (a.code !== b.code) return a.code < b.code ? -1 : 1;
        return a.dateKey < b.dateKey ? -1 : a.dateKey > b.dateKey ? 1 : 0;
      }
      if (a.dateKey !== b.dateKey) return a.dateKey < b.dateKey ? -1 : 1;
      if (a.num !== b.num) return a.num - b.num;
      return a.code < b.code ? -1 : a.code > b.code ? 1 : 0;
    });
    return matched.map(m => m.rec);
  }, [attendanceRecords, fromDate, toDate, filteredEmployees, reportSortMode, employeeLookup]);

  // Filtered Leave Requests based on Scope Filters, Search Query, and Date Range
  const filteredLeaveRequests = useMemo(() => {
    const validEmpCodes = new Set(filteredEmployees.map(e => (e.employeeId || '').toLowerCase().trim()));
    const validEmpUids = new Set(filteredEmployees.map(e => (e.id || '').toLowerCase().trim()));

    return leaveRequests.filter(l => {
      // Scope to active employees only
      const lEmp = (l.employeeId || '').toLowerCase().trim();
      if (lEmp && !validEmpCodes.has(lEmp) && !validEmpUids.has(lEmp)) {
        return false;
      }

      // Scope filters: branch
      if (activeFilters.branches && activeFilters.branches.length > 0) {
        const leaveBranch = ((l as any).workLocation || (l as any).branch || '').toLowerCase().trim();
        if (leaveBranch) {
          const matchesBranch = activeFilters.branches.some(b => {
            const target = b.toLowerCase().trim();
            return leaveBranch === target || leaveBranch.includes(target) || target.includes(leaveBranch);
          });
          if (!matchesBranch) return false;
        }
      }

      // Scope filters: department
      if (activeFilters.departments && activeFilters.departments.length > 0) {
        const leaveDept = (l.department || '').toLowerCase().trim();
        const matchesDept = activeFilters.departments.some(d => {
          const target = d.toLowerCase().trim();
          return leaveDept === target || leaveDept.includes(target) || target.includes(leaveDept);
        });
        if (!matchesDept) return false;
      }

      // Legacy Scope filters: branch / department
      const branchDepts = activeFilters.branchDepartments || {};
      const activeBranches = Object.keys(branchDepts);
      if (activeBranches.length > 0) {
        let matchesBranchDept = false;
        for (const branch of activeBranches) {
          const depts = branchDepts[branch] || [];
          if (depts.length === 0 || depts.includes(l.department)) {
            matchesBranchDept = true;
            break;
          }
        }
        if (!matchesBranchDept) return false;
      }

      // Search Query filter (matches employee name, ID, department, leave type, reason, or status)
      if (deferredSearchQuery.trim()) {
        const q = deferredSearchQuery.toLowerCase().trim();
        const matchesName = (l.employeeName || '').toLowerCase().includes(q);
        const matchesId = (l.employeeId || '').toLowerCase().includes(q);
        const matchesDept = (l.department || '').toLowerCase().includes(q);
        const matchesType = (l.leaveType || '').toLowerCase().includes(q);
        const matchesReason = (l.reason || '').toLowerCase().includes(q);
        const matchesStatus = (l.status || '').toLowerCase().includes(q);

        if (!matchesName && !matchesId && !matchesDept && !matchesType && !matchesReason && !matchesStatus) {
          return false;
        }
      }

      // Date Range overlap check (leave overlaps [fromDate, toDate])
      // Only enforce date boundary if user isn't searching for a specific employee
      if (fromDate && toDate && !deferredSearchQuery.trim()) {
        const normFrom = normalizeToYYYYMMDD(fromDate);
        const normTo = normalizeToYYYYMMDD(toDate);
        const [startStr, endStr] = normFrom <= normTo ? [normFrom, normTo] : [normTo, normFrom];
        const leaveStart = normalizeToYYYYMMDD(l.startDate);
        const leaveEnd = normalizeToYYYYMMDD(l.endDate);
        if (leaveStart > endStr || leaveEnd < startStr) {
          return false;
        }
      }

      return true;
    }).sort((a, b) =>
      compareDateAndEmp(a.startDate, a.employeeId, b.startDate, b.employeeId, reportSortMode)
    );
  }, [leaveRequests, activeFilters, deferredSearchQuery, fromDate, toDate, filteredEmployees, reportSortMode, employeeLookup]);

  // Format date display (e.g. 01/09/2026)
  const formatDateDisplay = (isoStr: string) => {
    return formatDateDDMMYYYY(isoStr);
  };

  const isWorkFromHomeRequest = (leaveType?: string): boolean => {
    const type = (leaveType || '').toLowerCase();
    return type.includes('work from home') || type.includes('wfh') || type.includes('home');
  };

  const isRemoteDutyRequest = (leaveType?: string): boolean => {
    const type = (leaveType || '').toLowerCase();
    return (
      isWorkFromHomeRequest(type) ||
      type.includes('field') ||
      type.includes('visit') ||
      type.includes('duty') ||
      type.includes('office') ||
      type.includes('wfo')
    );
  };

  const actualLeaveRequests = filteredLeaveRequests.filter(l => !isWorkFromHomeRequest(l.leaveType));

  // Helper to parse time string like "09:00 AM", "14:30", "2:15 PM" or ISO strings to minutes from midnight
  const parseTimeToMinutes = (timeStr?: string | null): number => {
    if (!timeStr) return 0;
    const clean = String(timeStr).trim();
    if (!clean || clean === '--:--' || clean === '-' || clean === '—' || clean === 'N/A') return 0;

    // Handle full ISO datetime string (e.g. 2026-10-06T12:48:30.277+00:00)
    if (clean.includes('T') || clean.includes('Z') || (clean.includes('-') && clean.includes(':'))) {
      let parsed: Date;
      if (clean.endsWith('Z') || clean.includes('+') || /-[0-9]{2}:?[0-9]{2}$/.test(clean)) {
        parsed = new Date(clean);
      } else {
        parsed = new Date(clean.includes('T') ? (clean.endsWith('Z') ? clean : clean + 'Z') : clean.replace(/\s+/, 'T') + 'Z');
      }
      if (!isNaN(parsed.getTime())) {
        const istStr = parsed.toLocaleTimeString('en-US', {
          timeZone: 'Asia/Kolkata',
          hour: '2-digit',
          minute: '2-digit',
          hour12: false
        });
        const parts = istStr.split(':').map(Number);
        let h = parts[0];
        if (h === 24) h = 0;
        return h * 60 + parts[1];
      }
    }

    const match = clean.match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)?$/i);
    if (!match) return 0;
    let hours = parseInt(match[1], 10);
    const mins = parseInt(match[2], 10);
    const meridiem = match[3]?.toUpperCase();
    if (meridiem === 'PM' && hours < 12) hours += 12;
    if (meridiem === 'AM' && hours === 12) hours = 0;
    return hours * 60 + mins;
  };

  // Helper to calculate exact canonical working hours (respecting break-adjusted Manual Punch workingHours)
  const getRecordWorkingDuration = (r: AttendanceRecord): { minutes: number; text: string; decimalHours: number; isPending: boolean } => {
    const canonical = resolveCanonicalWorkedMinutes(r, { overtimePolicy });
    if (canonical.isPending) {
      return { minutes: 0, text: 'In Progress', decimalHours: 0, isPending: true };
    }
    if (canonical.workedMinutes > 0) {
      const h = Math.floor(canonical.workedMinutes / 60);
      const m = canonical.workedMinutes % 60;
      return {
        minutes: canonical.workedMinutes,
        text: `${h}h ${String(m).padStart(2, '0')}m`,
        decimalHours: canonical.workingHours,
        isPending: false,
      };
    }
    return { minutes: 0, text: '0h 00m', decimalHours: 0, isPending: false };
  };

  // Canonical daily OT evaluator shared by Overtime Hours table, Present Report, and CSV/Excel/PDF exports
  const evaluateOvertimeReportRow = (r: AttendanceRecord) => {
    if (isNonWorkingOtStatus((r as any).effectiveStatus || r.status)) return null;
    const recDate = normalizeToYYYYMMDD(r.date || r.shiftDate);
    const empObj = employeeLookup.byKey.get(String(r.employeeId || '').trim().toLowerCase());
    if (empObj && isOwnerOrCEO(empObj)) return null;

    const elig = resolveEmployeeOtEligibility(
      empObj || { id: r.employeeId, employeeId: r.employeeId, department: r.department },
      departmentOtPolicies,
      employeeOtPolicies,
      overtimePolicy,
      recDate
    );
    if (!elig.isEligible) return null;

    const canonicalWork = resolveCanonicalWorkedMinutes(r, {
      attendanceDate: recDate,
      overtimePolicy,
    });
    const workedMinutes = canonicalWork.workedMinutes;

    const dailyOt = calculateDailyOvertimeFromWorkedMinutes({
      workedMinutes,
      paidWorkingMinutes: elig.paidWorkingMinutes,
      eligibilityMinutes: elig.otEligibleAfterMinutes,
      roundToNearest30Minutes: elig.roundOtToNearest30Mins,
    });
    if (dailyOt.otMinutes <= 0) return null;

    const policyMult =
      overtimePolicy?.defaultMultiplier === '2x Salary' ||
        overtimePolicy?.defaultMultiplier === '1.5x Salary' ||
        overtimePolicy?.defaultMultiplier === '1x Salary'
        ? overtimePolicy.defaultMultiplier
        : overtimePolicy?.regularMultiplier === 2
          ? '2x Salary'
          : overtimePolicy?.regularMultiplier === 1.5
            ? '1.5x Salary'
            : '1x Salary';

    const otCalc = calculateEnterpriseOvertimeRateAndAmount({
      employee: empObj || { employeeId: r.employeeId, department: r.department },
      approvedOtHours: dailyOt.otHours,
      approvedOtMinutes: dailyOt.otMinutes,
      dateStr: recDate,
      payrollConfig: payrollSettingsConfig,
      overtimePolicy,
      departmentOtPolicies,
      employeeOtPolicies,
      rateType: policyMult
    });

    const multLabel =
      otCalc.multiplierFactor === 2
        ? '2x Salary (Statutory Rate)'
        : otCalc.multiplierFactor === 1.5
          ? '1.5x Salary'
          : '1x Salary (Standard Rate)';

    return {
      record: r,
      paidWorkingMinutes: elig.paidWorkingMinutes,
      workedMinutes,
      otMinutes: dailyOt.otMinutes,
      otHours: dailyOt.otHours,
      otAmount: otCalc.overtimeAmount,
      multLabel,
    };
  };

  // Deduplicated daily OT rows & per-employee monthly totals (prevents duplicate-date double counting)
  const deduplicatedOvertimeRows = useMemo(() => {
    const uniqueAtt = deduplicateAttendanceRecordsByEmpDate(
      filteredAttendance,
      (rec) => resolveEmployeeCode(rec.employeeId)
    );
    return uniqueAtt
      .map(r => evaluateOvertimeReportRow(r))
      .filter((row): row is NonNullable<ReturnType<typeof evaluateOvertimeReportRow>> => row !== null)
      .sort((a, b) =>
        compareDateAndEmp(
          a.record.date || a.record.shiftDate,
          a.record.employeeId,
          b.record.date || b.record.shiftDate,
          b.record.employeeId,
          reportSortMode
        )
      );
  }, [
    filteredAttendance,
    employeeLookup,
    departmentOtPolicies,
    employeeOtPolicies,
    overtimePolicy,
    payrollSettingsConfig,
    reportSortMode
  ]);

  const overtimeEmployeeSummaries = useMemo(() => {
    const daySorted = [...deduplicatedOvertimeRows].sort((a, b) =>
      compareDateAndEmp(
        a.record.date || a.record.shiftDate,
        a.record.employeeId,
        b.record.date || b.record.shiftDate,
        b.record.employeeId,
        'emp_then_day'
      )
    );
    return aggregateEmployeeOvertimeSummary(daySorted, resolveEmployeeCode).sort((a, b) =>
      compareEmpCodes(a.empCode, b.empCode)
    );
  }, [deduplicatedOvertimeRows, employeeLookup]);

  // O(1) pre-indexed employee shift lookup (eliminates repeated employees.find + shifts.find per report row)
  const activeMasterGraceMins = useMemo(() => {
    const active = (masterAttendancePolicies || []).find(p => p.status === 'Active');
    if (active && Number.isFinite(Number(active.graceTimeMinutes)) && Number(active.graceTimeMinutes) >= 0) {
      return Number(active.graceTimeMinutes);
    }
    return null;
  }, [masterAttendancePolicies]);

  const employeeShiftCache = useMemo(() => {
    const map = new Map<string, { name: string; startTime: string; endTime: string; gracePeriodMins: number; totalHours: number }>();
    const shiftByAssignedEmp = new Map<string, (typeof shifts)[number]>();
    for (let i = 0; i < shifts.length; i++) {
      const s = shifts[i];
      const assigns = s.assignments || [];
      for (let j = 0; j < assigns.length; j++) {
        const a = assigns[j];
        const aId = (typeof a === 'string' ? a : a?.employeeId || '').toLowerCase().trim();
        const isActive = typeof a === 'string' || a?.status !== 'INACTIVE';
        if (isActive && aId && !shiftByAssignedEmp.has(aId)) {
          shiftByAssignedEmp.set(aId, s);
        }
      }
    }
    for (let i = 0; i < employees.length; i++) {
      const emp = employees[i];
      const empCode = (emp.employeeId || '').toLowerCase().trim();
      const empUid = (emp.id || '').toLowerCase().trim();
      const rawShiftName = (emp.workShift || '').trim();
      const cleanShiftName = (rawShiftName.includes('(') ? rawShiftName.split('(')[0] : rawShiftName).toLowerCase().trim();
      const byAssignment = (empCode ? shiftByAssignedEmp.get(empCode) : undefined) || (empUid ? shiftByAssignedEmp.get(empUid) : undefined);
      const byName = !byAssignment && cleanShiftName
        ? shifts.find(s => {
          const sId = (s.id || '').toLowerCase().trim();
          const sName = (s.shiftName || '').toLowerCase().trim();
          return sId === cleanShiftName || sName === cleanShiftName || sName === rawShiftName.toLowerCase() || sName.includes(cleanShiftName) || cleanShiftName.includes(sName);
        })
        : undefined;
      const matchedShift = byAssignment || byName;
      const resolvedHours =
        Number(matchedShift?.workingHours) > 0
          ? Number(matchedShift?.workingHours)
          : rawShiftName.toLowerCase().includes('9:30-6') || rawShiftName.includes('09:30 - 18:00')
            ? 8.5
            : 9;
      const info = {
        name: matchedShift?.shiftName || rawShiftName || 'General Shift',
        startTime: matchedShift?.startTime || '09:00 AM',
        endTime: matchedShift?.endTime || '06:00 PM',
        gracePeriodMins: activeMasterGraceMins ?? matchedShift?.gracePeriodMins ?? 40,
        totalHours: resolvedHours,
      };
      if (empCode) map.set(empCode, info);
      if (empUid) map.set(empUid, info);
    }
    return map;
  }, [employees, shifts, activeMasterGraceMins]);

  const DEFAULT_SHIFT_INFO = { name: 'General Shift', startTime: '09:00 AM', endTime: '06:00 PM', gracePeriodMins: activeMasterGraceMins ?? 40, totalHours: 9 };

  // Helper to get employee shift details (O(1) lookup)
  const getEmployeeShift = (empId?: string) => {
    const cleanId = (empId || '').toLowerCase().trim();
    return (cleanId && employeeShiftCache.get(cleanId)) || DEFAULT_SHIFT_INFO;
  };

  const hasCompletedPunchOut = (record: AttendanceRecord): boolean =>
    Boolean(record.checkOut && record.checkOut !== '--:--' && record.checkOut.trim() !== '' && !record.checkOut.toLowerCase().includes('progress'));

  const isLateArrivalRecord = (record: AttendanceRecord): boolean => {
    if (record.status === 'Absent' || record.status === 'Holiday' || record.status === 'Week Off' || record.status === 'On Leave') return false;
    const empMethodLow = String(record.attendanceMethod || record.canonicalAttendanceMethod || '').toLowerCase();
    if (empMethodLow.includes('flexible') || empMethodLow.includes('tracking')) return false;
    if (record.checkIn && record.checkIn !== '--:--') {
      const shift = getEmployeeShift(record.employeeId);
      const inM = parseTimeToMinutes(record.checkIn);
      const startM = parseTimeToMinutes(shift.startTime);
      if (inM > 0 && startM > 0) {
        return inM > (startM + shift.gracePeriodMins);
      }
    }
    return isEffectiveLateAttendanceRecord(record);
  };

  const isEarlyDepartureRecord = (record: AttendanceRecord): boolean => {
    if (record.status === 'Absent') return false;
    if (!hasCompletedPunchOut(record)) return false;
    if (resolveProvisionalBiometricCheckout(record, { shifts }).isProvisionalPending) return false;

    const shift = getEmployeeShift(record.employeeId);
    const inM = parseTimeToMinutes(record.checkIn);
    let outM = parseTimeToMinutes(record.checkOut);
    const endM = parseTimeToMinutes(shift.endTime);
    if (outM <= 0 || endM <= 0) return false;

    // Cross-midnight checkout (e.g., 09:00 AM -> 02:00 AM next day): add 24h so post-midnight OT
    // is NEVER falsely flagged as an Early Departure!
    if (inM > 0 && outM < inM) {
      outM += 24 * 60;
    }

    // Early departure is about leaving before shift end. Short duration after a late
    // arrival belongs in Late Arrivals, not Early Departures.
    return outM < endM;
  };

  const isHalfDayRecord = (record: AttendanceRecord): boolean => {
    if (resolveProvisionalBiometricCheckout(record, { shifts }).isProvisionalPending) return false;
    const st = String(record.status || '').toLowerCase().trim();
    if (st === 'half day' || st === 'half-day' || st === 'hd') return true;
    if (st === 'absent' || st === 'holiday' || st === 'week off' || st === 'on leave') return false;
    if (st.includes('wfh') || st.includes('home') || st.includes('field') || st.includes('visit') || st.includes('duty')) return false;

    const methodNorm = String(record.method || '').toLowerCase().trim();
    const reasonNorm = String(record.reason || '').toLowerCase();
    if (
      methodNorm === 'manual punch' ||
      methodNorm === 'manual' ||
      reasonNorm.includes('manual attendance') ||
      reasonNorm.includes('regularized from muster roll')
    ) {
      return false;
    }

    const shift = getEmployeeShift(record.employeeId);
    const stdHours = shift.totalHours || 9;
    const dur = getRecordWorkingDuration(record);
    if (dur.isPending) return false;
    const workedHours = dur.decimalHours > 0 ? dur.decimalHours : toNum(record.workingHours);
    return workedHours > 0 && workedHours < stdHours * 0.7;
  };

  // Report Types Metadata
  const reportCards = [
    {
      key: 'muster' as ReportTypeKey,
      title: 'Muster Roll',
      subtitle: 'Monthly calendar view',
      icon: <Calendar size={20} color="#0891b2" />,
      iconBg: '#ecfeff'
    },
    {
      key: 'absent' as ReportTypeKey,
      title: 'Absent Report',
      subtitle: 'List of absentees',
      icon: <UserX size={19} color="#ef4444" />,
      iconBg: '#fee2e2'
    },
    {
      key: 'present' as ReportTypeKey,
      title: 'Present Report',
      subtitle: 'List of present employees',
      icon: <UserCheck size={19} color="#10b981" />,
      iconBg: '#dcfce7'
    },
    {
      key: 'halfday' as ReportTypeKey,
      title: 'Half Day Report',
      subtitle: '< 70% shift hrs (0.5 salary)',
      icon: <CircleDot size={19} color="#c2410c" />,
      iconBg: '#ffedd5'
    },
    {
      key: 'late' as ReportTypeKey,
      title: 'Late Arrivals',
      subtitle: 'Tardy check-ins report',
      icon: <Clock size={19} color="#f59e0b" />,
      iconBg: '#fef3c7'
    },
    {
      key: 'early' as ReportTypeKey,
      title: 'Early Departures',
      subtitle: 'Left before shift end',
      icon: <LogOut size={19} color="#06b6d4" />,
      iconBg: '#cffafe'
    },
    {
      key: 'remote' as ReportTypeKey,
      title: 'Field Visit & Work From Home (WFH)',
      subtitle: 'Field & home work logs',
      icon: <MapPin size={19} color="#0891b2" />,
      iconBg: '#cffafe'
    },
    {
      key: 'overtime' as ReportTypeKey,
      title: 'Overtime Hours',
      subtitle: 'Calculated overtime list',
      icon: <Flame size={19} color="#f97316" />,
      iconBg: '#ffedd5'
    },
    {
      key: 'leave' as ReportTypeKey,
      title: 'Leave Report',
      subtitle: 'Approved leaves',
      icon: <ClipboardList size={19} color="#64748b" />,
      iconBg: '#f1f5f9'
    },
    ...(showCallTrackingReports
      ? [
          {
            key: 'call_daily' as ReportTypeKey,
            title: 'Daily Call Report',
            subtitle: 'Daily call summary by employee',
            icon: <PhoneCall size={19} color="#0E7490" />,
            iconBg: '#ecfeff'
          },
          {
            key: 'call_employee' as ReportTypeKey,
            title: 'Employee-wise Call Report',
            subtitle: 'Calls, talk time & target %',
            icon: <Users size={19} color="#0284c7" />,
            iconBg: '#e0f2fe'
          },
          {
            key: 'call_missed' as ReportTypeKey,
            title: 'Missed Calls Report',
            subtitle: 'Missed calls & callback status',
            icon: <PhoneMissed size={19} color="#dc2626" />,
            iconBg: '#fee2e2'
          },
          {
            key: 'call_lead' as ReportTypeKey,
            title: 'Lead-wise Call Report',
            subtitle: 'Call activity grouped by lead',
            icon: <Contact size={19} color="#059669" />,
            iconBg: '#dcfce7'
          }
        ]
      : [])
  ];

  const activeCallReportType = CALL_REPORT_TYPE_MAP[selectedReportType];

  useEffect(() => {
    if (!showCallTrackingReports && activeCallReportType) {
      setSelectedReportType('muster');
    }
  }, [showCallTrackingReports, activeCallReportType]);

  // Export helpers for CSV, Excel, and PDF
  const getStructuredReportData = () => {
    let columns: { key: string; label: string }[] = [];
    let data: Record<string, any>[] = [];

    if (selectedReportType === 'muster') {
      columns = [
        { key: 'empId', label: 'Employee ID' },
        { key: 'name', label: 'Employee Name' },
        { key: 'dept', label: 'Department' },
        ...dateRangeList.map(d => ({ key: `day_${d}`, label: formatDateDisplay(d) })),
        { key: 'present', label: 'Present (P/WFH/FV)' },
        { key: 'absent', label: 'Absent (A)' },
        { key: 'holiday', label: 'Holidays (H)' },
        { key: 'rate', label: 'Attendance %' }
      ];

      filteredEmployees.forEach(emp => {
        const empCode = (emp.employeeId || '').toLowerCase().trim();
        const empUid = (emp.id || '').toLowerCase().trim();
        let pCount = 0;
        let aCount = 0;
        let hCount = 0;
        let eligibleWorkingDays = 0;

        const row: Record<string, any> = {
          empId: emp.employeeId,
          name: `${emp.firstName} ${emp.lastName}`,
          dept: emp.department
        };

        dateRangeList.forEach(d => {
          const isFuture = d > currentMonthInfo.today;
          const dateObj = new Date(d + 'T12:00:00');
          const isSunday = dateObj.getDay() === 0;
          const isHoliday = (holidayPolicies || []).some(h => normalizeToYYYYMMDD(h.date) === d);

          if (isFuture) {
            row[`day_${d}`] = '-';
            return;
          }

          const rec = filteredAttendance.find(r => {
            const rEmp = (r.employeeId || '').toLowerCase().trim();
            const rDate = normalizeToYYYYMMDD(r.date || r.shiftDate);
            return (rEmp === empCode || rEmp === empUid) && rDate === d;
          });

          const st = (rec?.status || '').toLowerCase();
          const hasPunch = Boolean(rec?.checkIn && rec.checkIn !== '--:--');

          const approvedLeave = filteredLeaveRequests.find(l => {
            const lEmp = (l.employeeId || '').toLowerCase().trim();
            if (lEmp !== empCode && lEmp !== empUid) return false;
            if (l.status !== 'Approved') return false;
            const s = normalizeToYYYYMMDD(l.startDate);
            const e = normalizeToYYYYMMDD(l.endDate) || s;
            return s <= d && e >= d;
          });
          const approvedLeaveType = (approvedLeave?.leaveType || '').toLowerCase();

          // Explicit manual Absent override on a Sunday/Holiday stays Absent (A)
          if (st === 'absent' && !approvedLeave) {
            eligibleWorkingDays++;
            aCount++;
            row[`day_${d}`] = 'A';
            return;
          }

          // If Sunday or Official Holiday AND not overridden by an explicit attendance record or approved leave -> Holiday (H)
          if ((isSunday || isHoliday) && !rec && !approvedLeave) {
            hCount++;
            row[`day_${d}`] = 'H';
            return;
          }
          if (st === 'holiday' || st === 'week off' || (rec?.method || '').toLowerCase().includes('holiday')) {
            hCount++;
            row[`day_${d}`] = 'H';
            return;
          }

          eligibleWorkingDays++;

          if (approvedLeave && (approvedLeaveType.includes('wfh') || approvedLeaveType.includes('home') || approvedLeaveType.includes('wfo') || approvedLeaveType.includes('office'))) {
            pCount++;
            row[`day_${d}`] = 'WFH';
          } else if (approvedLeave && (approvedLeaveType.includes('field') || approvedLeaveType.includes('visit') || approvedLeaveType.includes('duty'))) {
            pCount++;
            row[`day_${d}`] = 'FV';
          } else if (st.includes('field') || st.includes('visit') || st.includes('duty') || (rec?.method || '').toLowerCase().includes('field')) {
            pCount++;
            row[`day_${d}`] = 'FV';
          } else if (st.includes('wfh') || st.includes('home') || st.includes('wfo') || st.includes('office')) {
            pCount++;
            row[`day_${d}`] = 'WFH';
          } else if (approvedLeave) {
            const isUnpaid = approvedLeaveType.includes('unpaid') || approvedLeaveType.includes('lwp') || approvedLeaveType.includes('loss of pay') || (approvedLeave.paidDaysCount !== undefined && approvedLeave.paidDaysCount <= 0 && (approvedLeave.unpaidDaysCount || 0) > 0);
            if (isUnpaid) {
              aCount++;
              row[`day_${d}`] = 'UL';
            } else {
              pCount++;
              row[`day_${d}`] = 'PL';
            }
          } else if (rec && isHalfDayRecord(rec)) {
            pCount += 0.5;
            aCount += 0.5;
            row[`day_${d}`] = 'HD';
          } else if (st === 'present' || st === 'late' || (hasPunch && st !== 'absent')) {
            pCount++;
            row[`day_${d}`] = 'P';
          } else {
            aCount++;
            row[`day_${d}`] = 'A';
          }
        });

        row.present = pCount;
        row.absent = aCount;
        row.holiday = hCount;
        row.rate = eligibleWorkingDays > 0 ? `${Math.round((pCount / eligibleWorkingDays) * 100)}%` : '100%';
        data.push(row);
      });
    } else if (selectedReportType === 'absent') {
      columns = [
        { key: 'empId', label: 'Employee ID' },
        { key: 'name', label: 'Employee Name' },
        { key: 'dept', label: 'Department' },
        { key: 'date', label: 'Date of Absence' },
        { key: 'phone', label: 'Contact Phone' },
        { key: 'status', label: 'Status' }
      ];

      filteredEmployees.forEach(emp => {
        const empCode = (emp.employeeId || '').toLowerCase().trim();
        const empUid = (emp.id || '').toLowerCase().trim();

        dateRangeList.forEach(d => {
          if (d > currentMonthInfo.today) return;
          const dateObj = new Date(d + 'T12:00:00');
          const isSunday = dateObj.getDay() === 0;
          const isHoliday = (holidayPolicies || []).some(h => normalizeToYYYYMMDD(h.date) === d);

          const rec = filteredAttendance.find(r => {
            const rEmp = (r.employeeId || '').toLowerCase().trim();
            const rDate = normalizeToYYYYMMDD(r.date || r.shiftDate);
            return (rEmp === empCode || rEmp === empUid) && rDate === d;
          });

          // Skip Sundays/Holidays unless HR/CEO explicitly marked the employee Absent on that date
          if ((isSunday || isHoliday) && rec?.status !== 'Absent') return;

          const recStatus = (rec?.status as string || '').toLowerCase();
          const isPresentOrDuty = Boolean(rec && (
            recStatus === 'present' ||
            recStatus === 'late' ||
            recStatus.includes('wfo') ||
            recStatus.includes('office') ||
            recStatus.includes('field') ||
            recStatus.includes('visit') ||
            recStatus.includes('duty') ||
            recStatus.includes('home') ||
            recStatus === 'half day' ||
            (rec.checkIn && rec.checkIn !== '--:--')
          ));
          if (isPresentOrDuty) return;

          const isLeaveOrDuty = filteredLeaveRequests.some(l => {
            const lEmp = (l.employeeId || '').toLowerCase().trim();
            if (lEmp !== empCode && lEmp !== empUid) return false;
            if (l.status !== 'Approved') return false;
            const s = normalizeToYYYYMMDD(l.startDate);
            const e = normalizeToYYYYMMDD(l.endDate) || s;
            return s <= d && e >= d;
          });
          if (isLeaveOrDuty) return;

          if (!rec || rec.status === 'Absent') {
            data.push({
              empId: emp.employeeId,
              name: `${emp.firstName} ${emp.lastName}`,
              dept: emp.department,
              date: formatDateDisplay(d),
              _isoDate: d,
              phone: emp.phone || emp.email || 'N/A',
              status: 'Absent'
            });
          }
        });
      });
      data.sort((a, b) => compareDateAndEmp(a._isoDate, a.empId, b._isoDate, b.empId, reportSortMode));
    } else if (selectedReportType === 'present') {
      columns = [
        { key: 'empId', label: 'Employee ID' },
        { key: 'name', label: 'Employee Name' },
        { key: 'dept', label: 'Department' },
        { key: 'date', label: 'Date' },
        { key: 'checkIn', label: 'Check In' },
        { key: 'checkOut', label: 'Check Out' },
        { key: 'workingHours', label: 'Working Hours' },
        { key: 'otAmount', label: 'OT Amount' },
        { key: 'fineAmount', label: 'Fine Amount' },
        { key: 'verification', label: 'Verification / Status' }
      ];

      filteredAttendance.filter(r => {
        const st = (r.status || '').toLowerCase();
        const hasPunch = Boolean(r.checkIn && r.checkIn !== '--:--');
        return st === 'present' || st === 'late' || st.includes('wfo') || st.includes('office') || st.includes('field') || st.includes('visit') || st.includes('duty') || st.includes('home') || hasPunch;
      }).forEach(r => {
        const st = (r.status || '').toLowerCase();
        const rDate = normalizeToYYYYMMDD(r.date || r.shiftDate);
        const hasApprovedWfh = filteredLeaveRequests.some(l => {
          if (l.status !== 'Approved' || !isWorkFromHomeRequest(l.leaveType)) return false;
          const s = normalizeToYYYYMMDD(l.startDate);
          const e = normalizeToYYYYMMDD(l.endDate) || s;
          return l.employeeId === r.employeeId && rDate >= s && rDate <= e;
        });
        const isField = st.includes('field') || st.includes('visit') || st.includes('duty') || (r.method || '').toLowerCase().includes('field');
        const isWfo = st.includes('wfo') || st.includes('office') || st.includes('wfh') || st.includes('home') || hasApprovedWfh;
        const isLate = isLateArrivalRecord(r);
        const provisional = resolveProvisionalBiometricCheckout(r, { shifts });
        const dur = getRecordWorkingDuration(r);
        const evaluatedOt = provisional.isProvisionalPending ? null : evaluateOvertimeReportRow(r);
        const otAmountVal = evaluatedOt ? evaluatedOt.otAmount : 0;
        const fineAmt = toNum((r as any).fineAmount ?? (r as any).penaltyAmount ?? (r as any).lateFine ?? 0);

        const sourceTag =
          r.punchSource ||
          ((r.method || '').toLowerCase().includes('biometric') && (r.method || '').toLowerCase().includes('mobile')
            ? 'Mobile + Biometric'
            : (r.method || '').toLowerCase().includes('biometric')
              ? 'Biometric'
              : (r.method || '').toLowerCase().includes('manual')
                ? 'Manual'
                : 'Mobile');
        data.push({
          empId: r.employeeId,
          name: r.employeeName,
          dept: r.department,
          date: formatDateDisplay(r.date),
          checkIn: formatTimeDisplay(r.checkIn, '--:--'),
          checkOut: provisional.isProvisionalPending
            ? `Checked In${provisional.lastPunchDisplay ? ` (Last punch: ${provisional.lastPunchDisplay})` : ''}`
            : (r.checkOut && r.checkOut !== '--:--' && !r.checkOut.toLowerCase().includes('progress') ? formatTimeDisplay(r.checkOut, '--:--') : 'In Progress'),
          workingHours: provisional.isProvisionalPending || dur.isPending ? 'In Progress' : dur.text,
          otAmount: formatCurrency(otAmountVal),
          fineAmount: formatCurrency(Math.round(fineAmt)),
          verification: provisional.isProvisionalPending
            ? `Checked In (${sourceTag})`
            : isField
              ? `Field Visit (${sourceTag})`
              : isWfo
                ? `Work From Home (${sourceTag})`
                : isLate
                  ? `Late Punch (${sourceTag})`
                  : `${sourceTag}${r.method && r.method !== sourceTag ? ` · ${r.method}` : ''}`
        });
      });
    } else if (selectedReportType === 'late') {
      columns = [
        { key: 'empId', label: 'Employee ID' },
        { key: 'name', label: 'Employee Name' },
        { key: 'dept', label: 'Department' },
        { key: 'date', label: 'Date' },
        { key: 'shiftTime', label: 'Shift Time' },
        { key: 'checkIn', label: 'Actual Punch In' },
        { key: 'delay', label: 'Delay Duration' },
        { key: 'fineAmount', label: 'Fine Amount' }
      ];
      filteredAttendance.filter(r => {
        return isLateArrivalRecord(r);
      }).forEach(r => {
        const shift = getEmployeeShift(r.employeeId);
        const inM = parseTimeToMinutes(r.checkIn);
        const startM = parseTimeToMinutes(shift.startTime);
        const diff = Math.max(0, inM - startM);
        const h = Math.floor(diff / 60);
        const m = diff % 60;
        const fineAmt = toNum((r as any).fineAmount ?? (r as any).penaltyAmount ?? (r as any).lateFine ?? 0);
        data.push({
          empId: r.employeeId,
          name: r.employeeName,
          dept: r.department,
          date: formatDateDisplay(r.date),
          shiftTime: shift.startTime,
          checkIn: formatTimeDisplay(r.checkIn, '--:--'),
          delay: diff > 0 ? (h > 0 ? `+${h}h ${m}m` : `+${m} mins`) : 'On Time',
          fineAmount: formatCurrency(Math.round(fineAmt))
        });
      });
    } else if (selectedReportType === 'early') {
      columns = [
        { key: 'empId', label: 'Employee ID' },
        { key: 'name', label: 'Employee Name' },
        { key: 'dept', label: 'Department' },
        { key: 'date', label: 'Date' },
        { key: 'shiftTiming', label: 'Shift Timing' },
        { key: 'checkIn', label: 'Punch In' },
        { key: 'checkOut', label: 'Punch Out' },
        { key: 'earlyBy', label: 'Early Departure' },
        { key: 'workingHours', label: 'Working Hours' }
      ];
      filteredAttendance.filter(r => {
        return isEarlyDepartureRecord(r);
      }).forEach(r => {
        const shift = getEmployeeShift(r.employeeId);
        const outM = parseTimeToMinutes(r.checkOut);
        const endM = parseTimeToMinutes(shift.endTime);
        const diff = Math.max(0, endM - outM);
        const h = Math.floor(diff / 60);
        const m = diff % 60;
        const dur = getRecordWorkingDuration(r);
        data.push({
          empId: r.employeeId,
          name: r.employeeName,
          dept: r.department,
          date: formatDateDisplay(r.date),
          shiftTiming: `${shift.startTime} - ${shift.endTime}`,
          checkIn: formatTimeDisplay(r.checkIn, '--:--'),
          checkOut: formatTimeDisplay(r.checkOut, '--:--'),
          earlyBy: h > 0 ? `${h}h ${m}m early` : `${m} mins early`,
          workingHours: dur.text
        });
      });
    } else if (selectedReportType === 'remote') {
      columns = [
        { key: 'empId', label: 'Employee ID' },
        { key: 'name', label: 'Employee Name' },
        { key: 'dept', label: 'Department' },
        { key: 'date', label: 'Date' },
        { key: 'checkIn', label: 'Check In' },
        { key: 'checkOut', label: 'Check Out' },
        { key: 'workingHours', label: 'Working Hours' },
        { key: 'mode', label: 'Deployment / Type' }
      ];
      filteredAttendance.filter(r => {
        const st = (r.status || '').toLowerCase();
        const method = (r.method || '').toLowerCase();
        const isField = st.includes('field') || st.includes('visit') || st.includes('duty') || method.includes('field');
        const isWfo = st.includes('wfo') || st.includes('office');
        const isWfh = st.includes('wfh') || st.includes('home');
        const rDate = normalizeToYYYYMMDD(r.date || r.shiftDate);
        const isLeaveMatch = filteredLeaveRequests.some(l => {
          if (l.employeeId !== r.employeeId || !isRemoteDutyRequest(l.leaveType) || l.status !== 'Approved') return false;
          const s = normalizeToYYYYMMDD(l.startDate);
          const e = normalizeToYYYYMMDD(l.endDate) || s;
          return rDate >= s && rDate <= e;
        });
        return isField || isWfo || isWfh || isLeaveMatch;
      }).forEach(r => {
        const st = (r.status || '').toLowerCase();
        const method = (r.method || '').toLowerCase();
        const isField = st.includes('field') || st.includes('visit') || st.includes('duty') || method.includes('field');
        const dur = getRecordWorkingDuration(r);
        data.push({
          empId: r.employeeId,
          name: r.employeeName,
          dept: r.department,
          date: formatDateDisplay(r.date),
          checkIn: formatTimeDisplay(r.checkIn, '--:--'),
          checkOut: r.checkOut && r.checkOut !== '--:--' && !r.checkOut.toLowerCase().includes('progress') ? formatTimeDisplay(r.checkOut, '--:--') : 'In Progress',
          workingHours: dur.isPending ? 'In Progress' : dur.text,
          mode: isField ? 'Field Visit' : 'Work From Home (WFH)'
        });
      });
      filteredLeaveRequests.filter(l => l.status === 'Approved' && isRemoteDutyRequest(l.leaveType)).forEach(l => {
        const hasAttendanceRow = filteredAttendance.some(r => {
          if (r.employeeId !== l.employeeId) return false;
          const rDate = normalizeToYYYYMMDD(r.date || r.shiftDate);
          const start = normalizeToYYYYMMDD(l.startDate);
          const end = normalizeToYYYYMMDD(l.endDate) || start;
          return !!rDate && rDate >= start && rDate <= end;
        });
        if (hasAttendanceRow) return;

        const mode = isWorkFromHomeRequest(l.leaveType) || l.leaveType.toLowerCase().includes('office') || l.leaveType.toLowerCase().includes('wfo')
          ? 'Work From Home (WFH)'
          : 'Field Visit';
        data.push({
          empId: l.employeeId,
          name: l.employeeName,
          dept: l.department,
          date: l.startDate === l.endDate ? formatDateDisplay(l.startDate) : `${formatDateDisplay(l.startDate)} - ${formatDateDisplay(l.endDate)}`,
          checkIn: '--:--',
          checkOut: '--:--',
          workingHours: 'Approved Request',
          mode
        });
      });
    } else if (selectedReportType === 'overtime') {
      if (reportSortMode === 'emp_summary') {
        columns = [
          { key: 'empId', label: 'Employee ID' },
          { key: 'name', label: 'Employee Name' },
          { key: 'dept', label: 'Department' },
          { key: 'otDays', label: 'OT Days' },
          { key: 'standardHours', label: 'Standard Hours' },
          { key: 'totalHours', label: 'Total Worked Hours' },
          { key: 'otHours', label: 'Total OT Hours' },
          { key: 'rate', label: 'Multiplier' },
          { key: 'otAmount', label: 'Total OT Amount' }
        ];
        overtimeEmployeeSummaries.forEach(empRow => {
          data.push({
            empId: empRow.empCode,
            name: empRow.employeeName,
            dept: empRow.department,
            otDays: `${empRow.otDays} ${empRow.otDays === 1 ? 'day' : 'days'}`,
            standardHours: formatHoursAndMinutes(empRow.totalStandardMinutes / 60),
            totalHours: formatHoursAndMinutes(empRow.totalWorkedMinutes / 60),
            otHours: `+${formatHoursAndMinutes(empRow.totalOtMinutes / 60)}`,
            rate: empRow.multLabel,
            otAmount: formatCurrency(empRow.totalOtAmount)
          });
        });
        if (overtimeEmployeeSummaries.length > 0) {
          const grandDays = overtimeEmployeeSummaries.reduce((s, r) => s + r.otDays, 0);
          const grandStdMins = overtimeEmployeeSummaries.reduce((s, r) => s + r.totalStandardMinutes, 0);
          const grandWorkedMins = overtimeEmployeeSummaries.reduce((s, r) => s + r.totalWorkedMinutes, 0);
          const grandOtMins = overtimeEmployeeSummaries.reduce((s, r) => s + r.totalOtMinutes, 0);
          const grandOtAmt = Math.round((overtimeEmployeeSummaries.reduce((s, r) => s + r.totalOtAmount, 0) + Number.EPSILON) * 100) / 100;
          data.push({
            empId: 'TOTAL',
            name: `${overtimeEmployeeSummaries.length} ${overtimeEmployeeSummaries.length === 1 ? 'Employee' : 'Employees'}`,
            dept: '',
            otDays: `${grandDays} ${grandDays === 1 ? 'day' : 'days'}`,
            standardHours: formatHoursAndMinutes(grandStdMins / 60),
            totalHours: formatHoursAndMinutes(grandWorkedMins / 60),
            otHours: `+${formatHoursAndMinutes(grandOtMins / 60)}`,
            rate: '',
            otAmount: formatCurrency(grandOtAmt)
          });
        }
      } else {
        columns = [
          { key: 'empId', label: 'Employee ID' },
          { key: 'name', label: 'Employee Name' },
          { key: 'dept', label: 'Department' },
          { key: 'date', label: 'Date' },
          { key: 'checkIn', label: 'Punch In' },
          { key: 'checkOut', label: 'Punch Out' },
          { key: 'standardHours', label: 'Standard Hours' },
          { key: 'totalHours', label: 'Total Hours' },
          { key: 'otHours', label: 'OT Logged' },
          { key: 'rate', label: 'Multiplier' },
          { key: 'otAmount', label: 'OT Amount' }
        ];
        deduplicatedOvertimeRows.forEach(row => {
          const r = row.record;
          const punchInDisplay = formatTimeDisplay(r.checkIn, '--:--');
          const punchOutDisplay =
            r.checkOut && r.checkOut !== '--:--' && !r.checkOut.toLowerCase().includes('progress')
              ? formatTimeDisplay(r.checkOut, '--:--')
              : r.checkOut && r.checkOut.toLowerCase().includes('progress')
                ? 'In Progress'
                : '--:--';
          data.push({
            empId: resolveEmployeeCode(r.employeeId),
            name: r.employeeName,
            dept: r.department,
            date: formatDateDisplay(r.date),
            checkIn: punchInDisplay,
            checkOut: punchOutDisplay,
            standardHours: formatHoursAndMinutes(row.paidWorkingMinutes / 60),
            totalHours: formatHoursAndMinutes(row.workedMinutes / 60),
            otHours: `+${formatHoursAndMinutes(row.otMinutes / 60)}`,
            rate: row.multLabel,
            otAmount: formatCurrency(row.otAmount)
          });
        });
      }
    } else if (selectedReportType === 'leave') {
      columns = [
        { key: 'empId', label: 'Employee ID' },
        { key: 'name', label: 'Employee Name' },
        { key: 'dept', label: 'Department' },
        { key: 'leaveType', label: 'Leave Type' },
        { key: 'startDate', label: 'From Date' },
        { key: 'endDate', label: 'To Date' },
        { key: 'daysCount', label: 'Days' },
        { key: 'reason', label: 'Reason' },
        { key: 'status', label: 'Status' }
      ];
      actualLeaveRequests.forEach(l => {
        const days = l.daysCount || (() => {
          if (l.startDate && l.endDate) {
            const s = new Date(l.startDate).getTime();
            const e = new Date(l.endDate).getTime();
            return Math.max(1, Math.round((e - s) / (1000 * 60 * 60 * 24)) + 1);
          }
          return 1;
        })();
        data.push({
          empId: l.employeeId,
          name: l.employeeName,
          dept: l.department,
          leaveType: l.leaveType,
          startDate: formatDateDisplay(l.startDate),
          endDate: formatDateDisplay(l.endDate),
          daysCount: `${days} ${days === 1 ? 'day' : 'days'}`,
          reason: l.reason || 'Personal Leave',
          status: l.status
        });
      });
    } else if (selectedReportType === 'halfday') {
      columns = [
        { key: 'empId', label: 'Employee ID' },
        { key: 'name', label: 'Employee Name' },
        { key: 'dept', label: 'Department' },
        { key: 'date', label: 'Date' },
        { key: 'checkIn', label: 'Check In' },
        { key: 'checkOut', label: 'Check Out' },
        { key: 'workingHours', label: 'Worked Hours' },
        { key: 'shiftHours', label: 'Shift Hours' },
        { key: 'status', label: 'Salary Status' }
      ];
      filteredAttendance.filter(r => isHalfDayRecord(r)).forEach(r => {
        const shift = getEmployeeShift(r.employeeId);
        const dur = getRecordWorkingDuration(r);
        data.push({
          empId: r.employeeId,
          name: r.employeeName,
          dept: r.department,
          date: formatDateDisplay(r.date),
          checkIn: formatTimeDisplay(r.checkIn, '--:--'),
          checkOut: formatTimeDisplay(r.checkOut, '--:--'),
          workingHours: dur.text,
          shiftHours: formatHoursAndMinutes(shift.totalHours || 9),
          status: 'Half Day (0.5 Day Salary)'
        });
      });
    } else {
      columns = [
        { key: 'id', label: 'Record ID' },
        { key: 'empId', label: 'Employee ID' },
        { key: 'name', label: 'Name' },
        { key: 'dept', label: 'Department' },
        { key: 'date', label: 'Date' },
        { key: 'status', label: 'Status' },
        { key: 'workingHours', label: 'Hours' }
      ];
      filteredAttendance.forEach(r => {
        const dur = getRecordWorkingDuration(r);
        data.push({
          id: r.id,
          empId: r.employeeId,
          name: r.employeeName,
          dept: r.department,
          date: formatDateDisplay(r.date),
          status: r.status,
          workingHours: dur.text
        });
      });
    }

    const numberedColumns = [{ key: 'sNo', label: 'S.No' }, ...columns];
    const numberedData = data.map((row, idx) => ({
      sNo: idx + 1,
      ...row,
      empId: resolveEmployeeCode(row.empId) || row.empId
    }));

    return { columns: numberedColumns, data: numberedData };
  };

  const handleExportCSV = () => {
    const fStr = normalizeToYYYYMMDD(fromDate);
    const tStr = normalizeToYYYYMMDD(toDate);
    if (activeCallReportType) {
      void callTrackingService.exportReport(activeCallReportType, 'csv', {
        dateFrom: fStr,
        dateTo: tStr,
      });
      return;
    }
    const { columns, data } = getStructuredReportData();
    downloadCSV(data, `Attendance_${selectedReportType.toUpperCase()}_Report_${fStr}_to_${tStr}`, columns);
  };

  const handleExportExcel = () => {
    const fStr = normalizeToYYYYMMDD(fromDate);
    const tStr = normalizeToYYYYMMDD(toDate);
    if (activeCallReportType) {
      void callTrackingService.exportReport(activeCallReportType, 'xlsx', {
        dateFrom: fStr,
        dateTo: tStr,
      });
      return;
    }
    if (selectedReportType === 'muster') {
      downloadPagarBookMusterRollExcel(
        filteredEmployees,
        attendanceRecords,
        leaveRequests,
        fStr,
        tStr,
        businessSettings?.businessName || companyInfo?.companyName || 'BUSINZ',
        shifts,
        holidayPolicies,
        {
          overtimePolicy,
          departmentOtPolicies,
          employeeOtPolicies,
          payrollSettingsConfig,
          attendancePolicies
        }
      );
      return;
    }
    const { columns, data } = getStructuredReportData();
    downloadExcel(data, `Attendance_${selectedReportType.toUpperCase()}_Report_${fStr}_to_${tStr}`, columns);
  };

  const handleExportPDF = () => {
    const fStr = normalizeToYYYYMMDD(fromDate);
    const tStr = normalizeToYYYYMMDD(toDate);
    if (activeCallReportType) {
      void callTrackingService.exportReport(activeCallReportType, 'pdf', {
        dateFrom: fStr,
        dateTo: tStr,
      });
      return;
    }
    const { columns, data } = getStructuredReportData();
    downloadPDF(data, `Attendance ${selectedReportType.toUpperCase()} Report (${formatDateDisplay(fromDate)} to ${formatDateDisplay(toDate)})`, `Attendance_${selectedReportType.toUpperCase()}_Report_${fStr}_to_${tStr}`, columns);
  };

  return (
    <div style={{ backgroundColor: '#ffffff', borderRadius: '14px', border: '1px solid #e2e8f0', padding: '28px', marginTop: '12px' }}>

      {/* 1. Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '24px', flexWrap: 'wrap', gap: '16px' }}>
        <div>
          <h1 style={{ fontSize: '1.35rem', fontWeight: 800, color: '#0f172a', margin: 0, letterSpacing: '-0.02em' }}>
            {title || (showCallTrackingReports ? 'Reports' : 'Attendance Reports')}
          </h1>
          <p style={{ fontSize: '0.86rem', color: '#64748b', margin: '4px 0 0' }}>
            {subtitle ||
              (showCallTrackingReports
                ? 'Generate attendance, muster roll, leave, overtime, and call tracking reports.'
                : 'Generate detailed attendance, muster roll, and leave reports.')}
          </p>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
          {isHrOrCeo && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setIsManualAttendanceModalOpen(true)}
              title="Manual Attendance"
              aria-label="Manual Attendance"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                borderRadius: '10px',
                width: '38px',
                height: '38px',
                padding: 0,
                fontSize: '0.84rem',
                fontWeight: 700,
                backgroundColor: '#0E7490',
                borderColor: '#0E7490',
                boxShadow: '0 2px 8px rgba(14, 116, 144, 0.25)',
                color: '#FFFFFF'
              }}
            >
              <Plus size={18} strokeWidth={2.5} />
            </button>
          )}

          <ExportDropdown
            onExportExcel={handleExportExcel}
            onExportPDF={handleExportPDF}
            onExportCSV={handleExportCSV}
            label="Download"
          />
        </div>
      </div>

      {/* 2. FROM DATE / TO DATE */}
      <div className="attendance-report-date-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '20px', marginBottom: '20px' }}>

        {/* FROM DATE */}
        <div>
          <label style={{ display: 'block', fontSize: '0.74rem', fontWeight: 800, color: '#475569', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: '6px' }}>
            FROM DATE
          </label>
          <div style={{ position: 'relative' }}>
            <DateInput
              className="form-control"
              value={normalizeToYYYYMMDD(fromDate) || fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              style={{
                width: '100%',
                padding: '10px 14px',
                fontSize: '0.88rem',
                borderRadius: '8px',
                border: '1px solid #cbd5e1',
                color: '#0f172a',
                fontWeight: 600,
                backgroundColor: '#ffffff'
              }}
            />
          </div>
        </div>

        {/* TO DATE */}
        <div>
          <label style={{ display: 'block', fontSize: '0.74rem', fontWeight: 800, color: '#475569', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: '6px' }}>
            TO DATE
          </label>
          <div style={{ position: 'relative' }}>
            <DateInput
              className="form-control"
              value={normalizeToYYYYMMDD(toDate) || toDate}
              onChange={(e) => setToDate(e.target.value)}
              style={{
                width: '100%',
                padding: '10px 14px',
                fontSize: '0.88rem',
                borderRadius: '8px',
                border: '1px solid #cbd5e1',
                color: '#0f172a',
                fontWeight: 600,
                backgroundColor: '#ffffff'
              }}
            />
          </div>
        </div>

      </div>

      {/* 3. SCOPE FILTERS */}
      <div style={{ marginBottom: '24px' }}>
        <label style={{ display: 'block', fontSize: '0.74rem', fontWeight: 800, color: '#475569', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: '6px' }}>
          SCOPE FILTERS
        </label>
        <div style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          backgroundColor: activeFilterCount > 0 ? '#ECFEFF' : '#f8fafc',
          border: activeFilterCount > 0 ? '1px solid #A5F3FC' : '1px solid #e2e8f0',
          borderRadius: '10px',
          padding: '12px 18px',
          flexWrap: 'wrap',
          gap: '12px'
        }}>
          <div>
            <span style={{ fontSize: '0.85rem', color: activeFilterCount > 0 ? '#0E7490' : '#475569', fontWeight: activeFilterCount > 0 ? 700 : 500 }}>
              {activeFilterCount > 0
                ? `Active Filters (${activeFilterCount} selected): Department, shift, and employment filters are applied.`
                : 'Department, shift, employment type, and work mode. Defaults include all filters (can be adjusted).'
              }
            </span>
            {activeFilterCount > 0 && (
              <button
                type="button"
                onClick={handleResetFilter}
                style={{
                  marginLeft: '12px',
                  background: 'none',
                  border: 'none',
                  color: '#EF4444',
                  fontSize: '0.78rem',
                  fontWeight: 700,
                  textDecoration: 'underline',
                  cursor: 'pointer',
                  padding: 0
                }}
              >
                Reset All Filters
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={handleOpenFilter}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '7px',
              padding: '7px 16px',
              borderRadius: '8px',
              border: '1.5px solid #0E7490',
              backgroundColor: activeFilterCount > 0 ? '#0E7490' : '#ffffff',
              color: activeFilterCount > 0 ? '#ffffff' : '#0E7490',
              fontSize: '0.82rem',
              fontWeight: 700,
              cursor: 'pointer',
              boxShadow: '0 1px 3px rgba(14, 116, 144, 0.15)',
              transition: 'all 0.15s ease'
            }}
          >
            <SlidersHorizontal size={14} color={activeFilterCount > 0 ? '#ffffff' : '#0E7490'} />
            <span>Filters</span>
            {activeFilterCount > 0 && (
              <span style={{
                backgroundColor: '#ffffff',
                color: '#0E7490',
                borderRadius: '9999px',
                padding: '1px 6px',
                fontSize: '11px',
                fontWeight: 800
              }}>
                {activeFilterCount}
              </span>
            )}
          </button>
        </div>
      </div>

      {/* 4. SELECT REPORT TYPE */}
      <div style={{ marginBottom: '24px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
          <label style={{ display: 'block', fontSize: '0.74rem', fontWeight: 800, color: '#475569', textTransform: 'uppercase', letterSpacing: '0.04em', margin: 0 }}>
            SELECT REPORT TYPE
          </label>
          <span style={{ fontSize: '0.72rem', color: '#0E7490', fontWeight: 700 }} className="report-active-pill-label">
            Active: {reportCards.find(c => c.key === selectedReportType)?.title}
          </span>
        </div>

        {/* Mobile Horizontal Scrollable Pills */}
        <div className="report-type-mobile-pills">
          {reportCards.map(card => {
            const isSelected = selectedReportType === card.key;
            return (
              <button
                key={card.key}
                type="button"
                onClick={() => setSelectedReportType(card.key)}
                className={`report-mobile-pill ${isSelected ? 'active' : ''}`}
              >
                {card.title}
              </button>
            );
          })}
        </div>

        <div className="report-type-cards-grid report-type-desktop-grid">
          {reportCards.map(card => {
            const isSelected = selectedReportType === card.key;
            return (
              <button
                key={card.key}
                type="button"
                onClick={() => setSelectedReportType(card.key)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '14px',
                  padding: '12px 16px',
                  borderRadius: '10px',
                  border: isSelected ? '2px solid #0E7490' : '1px solid #e2e8f0',
                  backgroundColor: isSelected ? '#ECFEFF' : '#ffffff',
                  boxShadow: isSelected ? '0 2px 8px rgba(14, 116, 144, 0.2)' : '0 1px 2px rgba(0,0,0,0.02)',
                  cursor: 'pointer',
                  textAlign: 'left',
                  transition: 'all 0.15s ease'
                }}
              >
                <div style={{
                  width: '38px',
                  height: '38px',
                  borderRadius: card.key === 'muster' ? '8px' : '99px',
                  backgroundColor: card.iconBg,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0
                }}>
                  {card.icon}
                </div>
                <div>
                  <div style={{ fontSize: '0.88rem', fontWeight: 800, color: isSelected ? '#0E7490' : '#1e293b' }}>
                    {card.title}
                  </div>
                  <div style={{ fontSize: '0.76rem', color: isSelected ? '#155E75' : '#64748b', marginTop: '2px' }}>
                    {card.subtitle}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* DIVIDER */}
      <hr style={{ border: 'none', borderBottom: '1px solid #e2e8f0', margin: '24px 0' }} />

      {/* 5. GENERATED REPORT DATA TABLE */}
      <div>

        {/* Table Toolbar */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', flexWrap: 'wrap', gap: '12px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
            <h3 style={{ fontSize: '1.05rem', fontWeight: 800, color: '#0f172a', margin: 0 }}>
              {reportCards.find(c => c.key === selectedReportType)?.title}
            </h3>
            <span style={{
              backgroundColor: '#f0fdf4',
              color: '#15803d',
              border: '1px solid #bbf7d0',
              fontSize: '0.72rem',
              fontWeight: 700,
              padding: '2px 8px',
              borderRadius: '6px'
            }}>
              {formatDateDisplay(fromDate)} to {formatDateDisplay(toDate)}
            </span>

            {selectedReportType !== 'muster' && !activeCallReportType && (
              <div style={{ display: 'inline-flex', alignItems: 'center', backgroundColor: '#f1f5f9', padding: '3px', borderRadius: '8px', border: '1px solid #e2e8f0', gap: '3px' }}>
                <button
                  type="button"
                  onClick={() => setReportSortMode('day_then_emp')}
                  style={{
                    border: 'none',
                    borderRadius: '6px',
                    padding: '4px 10px',
                    fontSize: '0.73rem',
                    fontWeight: 700,
                    cursor: 'pointer',
                    backgroundColor: reportSortMode === 'day_then_emp' ? '#0E7490' : 'transparent',
                    color: reportSortMode === 'day_then_emp' ? '#ffffff' : '#475569',
                    transition: 'all 0.15s ease'
                  }}
                  title="Sort by Date (Day 1, 2, 3, 4...) then Employee Code (VRM-001, 002, 003...)"
                >
                  📅 Day-Wise (1→31) & Emp (1→9)
                </button>
                <button
                  type="button"
                  onClick={() => setReportSortMode('emp_then_day')}
                  style={{
                    border: 'none',
                    borderRadius: '6px',
                    padding: '4px 10px',
                    fontSize: '0.73rem',
                    fontWeight: 700,
                    cursor: 'pointer',
                    backgroundColor: reportSortMode === 'emp_then_day' ? '#0E7490' : 'transparent',
                    color: reportSortMode === 'emp_then_day' ? '#ffffff' : '#475569',
                    transition: 'all 0.15s ease'
                  }}
                  title="Sort by Employee Code (VRM-001, 002, 003...) then Date (Day 1, 2, 3, 4...)"
                >
                  👤 Employee-Wise (1→9) & Day (1→31)
                </button>
                {selectedReportType === 'overtime' && (
                  <button
                    type="button"
                    data-testid="ot-employee-total-btn"
                    onClick={() => setReportSortMode('emp_summary')}
                    style={{
                      border: 'none',
                      borderRadius: '6px',
                      padding: '4px 10px',
                      fontSize: '0.73rem',
                      fontWeight: 700,
                      cursor: 'pointer',
                      backgroundColor: reportSortMode === 'emp_summary' ? '#0E7490' : 'transparent',
                      color: reportSortMode === 'emp_summary' ? '#ffffff' : '#475569',
                      transition: 'all 0.15s ease'
                    }}
                    title="Consolidated monthly total OT hours and OT amount per employee"
                  >
                    📊 Employee Total (Monthly)
                  </button>
                )}
              </div>
            )}
          </div>

          <div style={{ position: 'relative', minWidth: '260px' }}>
            <Search size={15} color="#94a3b8" style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)' }} />
            <input
              type="text"
              placeholder="Search employee, ID, or dept..."
              className="form-control"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              style={{ paddingLeft: '32px', paddingRight: searchQuery ? '28px' : '12px', fontSize: '0.82rem', padding: '6px 12px 6px 32px', borderRadius: '8px' }}
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                style={{
                  position: 'absolute',
                  right: '8px',
                  top: '50%',
                  transform: 'translateY(-50%)',
                  background: 'none',
                  border: 'none',
                  color: '#94a3b8',
                  cursor: 'pointer',
                  padding: '2px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center'
                }}
                title="Clear search"
              >
                <X size={14} />
              </button>
            )}
          </div>
        </div>

        {/* Dynamic Table Content based on Report Type */}
        {activeCallReportType ? (
          <CallTrackingReportTable
            reportType={activeCallReportType}
            dateFrom={normalizeToYYYYMMDD(fromDate) || fromDate}
            dateTo={normalizeToYYYYMMDD(toDate) || toDate}
            searchQuery={deferredSearchQuery}
          />
        ) : selectedReportType === 'muster' ? (
          <MusterRollModule
            searchQueryProp={deferredSearchQuery}
            fromDateProp={fromDate}
            toDateProp={toDate}
          />
        ) : (
          <div style={{ overflowX: 'auto', border: '1px solid #e2e8f0', borderRadius: '10px' }}>
            {/* B. ABSENT REPORT VIEW */}
            {selectedReportType === 'absent' && (
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem' }}>
                <thead>
                  <tr style={{ backgroundColor: '#f8fafc', borderBottom: '1px solid #e2e8f0', color: '#475569', textAlign: 'left' }}>
                    <th style={{ padding: '10px 14px', fontWeight: 700, width: '52px' }}>#</th>
                    <th style={{ padding: '10px 14px', fontWeight: 700 }}>Employee</th>
                    <th style={{ padding: '10px 14px', fontWeight: 700 }}>Department</th>
                    <th style={{ padding: '10px 14px', fontWeight: 700 }}>Date of Absence</th>
                    <th style={{ padding: '10px 14px', fontWeight: 700 }}>Contact Info</th>
                    <th style={{ padding: '10px 14px', fontWeight: 700 }}>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {(() => {
                    const absentRows: Array<{ emp: any; date: string }> = [];
                    filteredEmployees.forEach(emp => {
                      const empCode = (emp.employeeId || '').toLowerCase().trim();
                      const empUid = (emp.id || '').toLowerCase().trim();

                      dateRangeList.forEach(d => {
                        // 1. Exclude future dates
                        if (d > currentMonthInfo.today) return;

                        // 2. Find any attendance record for this employee and date
                        const rec = filteredAttendance.find(r => {
                          const rEmp = (r.employeeId || '').toLowerCase().trim();
                          const rDate = normalizeToYYYYMMDD(r.date || r.shiftDate);
                          return (rEmp === empCode || rEmp === empUid) && rDate === d;
                        });

                        // 3. Exclude Sundays (Weekly Off) and Official Company Holidays unless HR/CEO explicitly marked Absent
                        const dateObj = new Date(d + 'T12:00:00');
                        const isSunday = dateObj.getDay() === 0;
                        const isHoliday = (holidayPolicies || []).some(h => normalizeToYYYYMMDD(h.date) === d);
                        if ((isSunday || isHoliday) && rec?.status !== 'Absent') return;

                        // 4. Check if employee is present, late, WFO, Field Visit, or has a valid punch
                        const recStatus = (rec?.status as string || '').toLowerCase();
                        const isPresentOrDuty = Boolean(rec && (
                          recStatus === 'present' ||
                          recStatus === 'late' ||
                          recStatus.includes('wfo') ||
                          recStatus.includes('office') ||
                          recStatus.includes('field') ||
                          recStatus.includes('visit') ||
                          recStatus.includes('duty') ||
                          recStatus.includes('home') ||
                          recStatus === 'half day' ||
                          (rec.checkIn && rec.checkIn !== '--:--')
                        ));
                        if (isPresentOrDuty) return;

                        // 5. Check if employee is on approved leave or WFO/Field Visit
                        const isLeaveOrDuty = filteredLeaveRequests.some(l => {
                          const lEmp = (l.employeeId || '').toLowerCase().trim();
                          if (lEmp !== empCode && lEmp !== empUid) return false;
                          if (l.status !== 'Approved') return false;
                          const s = normalizeToYYYYMMDD(l.startDate);
                          const e = normalizeToYYYYMMDD(l.endDate) || s;
                          return s <= d && e >= d;
                        });
                        if (isLeaveOrDuty) return;

                        // If no punch or marked Absent on a past working day -> Absent!
                        if (!rec || rec.status === 'Absent') {
                          absentRows.push({ emp, date: d });
                        }
                      });
                    });

                    absentRows.sort((a, b) =>
                      compareDateAndEmp(a.date, a.emp.employeeId, b.date, b.emp.employeeId, reportSortMode)
                    );

                    if (absentRows.length === 0) {
                      return (
                        <tr>
                          <td colSpan={6} style={{ padding: '36px', textAlign: 'center', color: '#16a34a', fontWeight: 700 }}>
                            ✅ No absentees logged for the selected working dates!
                          </td>
                        </tr>
                      );
                    }

                    return absentRows.map((item, idx) => (
                      <tr key={`${item.emp.id}-${item.date}-${idx}`} style={{ borderBottom: '1px solid #f1f5f9' }}>
                        <td style={{ padding: '10px 14px', fontWeight: 700, color: '#64748b' }}>{idx + 1}</td>
                        <td style={{ padding: '10px 14px' }}>
                          <div style={{ fontWeight: 700, color: '#0f172a' }}>{item.emp.firstName} {item.emp.lastName}</div>
                          <div style={{ fontSize: '0.74rem', color: '#64748b' }}>{item.emp.employeeId}</div>
                        </td>
                        <td style={{ padding: '10px 14px', color: '#475569' }}>{item.emp.department}</td>
                        <td style={{ padding: '10px 14px', color: '#0f172a', fontWeight: 600 }}>{formatDateDisplay(item.date)}</td>
                        <td style={{ padding: '10px 14px', color: '#64748b' }}>{item.emp.phone || item.emp.email || 'N/A'}</td>
                        <td style={{ padding: '10px 14px' }}>
                          <span style={{ backgroundColor: '#fee2e2', color: '#b91c1c', border: '1px solid #fca5a5', padding: '3px 10px', borderRadius: '6px', fontWeight: 700, fontSize: '0.75rem' }}>
                            Absent
                          </span>
                        </td>
                      </tr>
                    ));
                  })()}
                </tbody>
              </table>
            )}

            {/* C. PRESENT REPORT VIEW */}
            {selectedReportType === 'present' && (
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem' }}>
                <thead>
                  <tr style={{ backgroundColor: '#f8fafc', borderBottom: '1px solid #e2e8f0', color: '#475569', textAlign: 'left' }}>
                    <th style={{ padding: '10px 14px', fontWeight: 700, width: '52px' }}>#</th>
                    <th style={{ padding: '10px 14px', fontWeight: 700 }}>Employee</th>
                    <th style={{ padding: '10px 14px', fontWeight: 700 }}>Date</th>
                    <th style={{ padding: '10px 14px', fontWeight: 700 }}>Check In</th>
                    <th style={{ padding: '10px 14px', fontWeight: 700 }}>Check Out</th>
                    <th style={{ padding: '10px 14px', fontWeight: 700 }}>Working Hours</th>
                    <th style={{ padding: '10px 14px', fontWeight: 700 }}>Verification / Status</th>
                  </tr>
                </thead>
                <tbody>
                  {(() => {
                    const presentList = filteredAttendance.filter(r => {
                      const st = (r.status || '').toLowerCase();
                      const hasPunch = Boolean(r.checkIn && r.checkIn !== '--:--');
                      return st === 'present' || st === 'late' || st.includes('wfo') || st.includes('office') || st.includes('field') || st.includes('visit') || st.includes('duty') || st.includes('home') || hasPunch;
                    });

                    if (presentList.length === 0) {
                      return (
                        <tr>
                          <td colSpan={7} style={{ padding: '36px', textAlign: 'center', color: '#94a3b8', fontWeight: 600 }}>
                            No present records found for this date range.
                          </td>
                        </tr>
                      );
                    }

                    return presentList.map((r, idx) => {
                      const st = (r.status || '').toLowerCase();
                      const rDate = normalizeToYYYYMMDD(r.date || r.shiftDate);
                      const hasApprovedWfh = filteredLeaveRequests.some(l => {
                        if (l.status !== 'Approved' || !isWorkFromHomeRequest(l.leaveType)) return false;
                        const s = normalizeToYYYYMMDD(l.startDate);
                        const e = normalizeToYYYYMMDD(l.endDate) || s;
                        return l.employeeId === r.employeeId && rDate >= s && rDate <= e;
                      });
                      const isWfo = st.includes('wfo') || st.includes('office') || st.includes('wfh') || st.includes('home') || hasApprovedWfh;
                      const isField = st.includes('field') || st.includes('visit') || st.includes('duty') || (r.method || '').toLowerCase().includes('field');
                      const isLate = isLateArrivalRecord(r);
                      const provisional = resolveProvisionalBiometricCheckout(r, { shifts });
                      const dur = getRecordWorkingDuration(r);

                      return (
                        <tr key={r.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                          <td style={{ padding: '10px 14px', fontWeight: 700, color: '#64748b' }}>{idx + 1}</td>
                          <td style={{ padding: '10px 14px' }}>
                            <div style={{ fontWeight: 700, color: '#0f172a' }}>{r.employeeName}</div>
                            <div style={{ fontSize: '0.74rem', color: '#64748b' }}>{resolveEmployeeCode(r.employeeId)} • {r.department}</div>
                          </td>
                          <td style={{ padding: '10px 14px', fontWeight: 600 }}>{formatDateDisplay(r.date)}</td>
                          <td style={{ padding: '10px 14px', color: isField ? '#0E7490' : isWfo ? '#4338CA' : isLate ? '#D97706' : '#15803d', fontWeight: 700 }}>
                            {formatTimeDisplay(r.checkIn, '--:--')}
                          </td>
                          <td style={{ padding: '10px 14px', color: provisional.isProvisionalPending ? '#0E7490' : '#475569' }}>
                            {provisional.isProvisionalPending ? (
                              <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                                <span style={{ fontWeight: 700 }}>Checked In</span>
                                {provisional.lastPunchDisplay && (
                                  <span style={{ fontSize: '0.72rem', color: '#64748b', fontWeight: 600 }}>
                                    Last punch: {provisional.lastPunchDisplay}
                                  </span>
                                )}
                              </div>
                            ) : (
                              r.checkOut && r.checkOut !== '--:--' && !r.checkOut.toLowerCase().includes('progress') ? formatTimeDisplay(r.checkOut, '--:--') : 'In Progress'
                            )}
                          </td>
                          <td style={{ padding: '10px 14px', fontWeight: 700, color: (provisional.isProvisionalPending || dur.isPending) ? '#0284c7' : '#0f172a' }}>
                            {provisional.isProvisionalPending || dur.isPending ? 'In Progress' : dur.text}
                          </td>
                          <td style={{ padding: '10px 14px' }}>
                            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px' }}>
                              {provisional.isProvisionalPending ? (
                                <span style={{ backgroundColor: '#ECFEFF', color: '#0E7490', border: '1px solid #A5F3FC', padding: '3px 8px', borderRadius: '6px', fontSize: '0.75rem', fontWeight: 700 }}>
                                  Checked In
                                </span>
                              ) : isField ? (
                                <span style={{ backgroundColor: '#CFFAFE', color: '#0E7490', border: '1px solid #67E8F9', padding: '3px 8px', borderRadius: '6px', fontSize: '0.75rem', fontWeight: 700 }}>
                                  🚗 Field Visit
                                </span>
                              ) : isWfo ? (
                                <span style={{ backgroundColor: '#E0E7FF', color: '#4338CA', border: '1px solid #A5B4FC', padding: '3px 8px', borderRadius: '6px', fontSize: '0.75rem', fontWeight: 700 }}>
                                  🏠 Work From Home (WFH)
                                </span>
                              ) : isLate ? (
                                <span style={{ backgroundColor: '#FEF3C7', color: '#B45309', border: '1px solid #FDE68A', padding: '3px 8px', borderRadius: '6px', fontSize: '0.75rem', fontWeight: 700 }}>
                                  ⏱️ Late Punch
                                </span>
                              ) : null}
                              <span style={{
                                backgroundColor: r.punchSource === 'Biometric' ? '#ECFEFF' : r.punchSource === 'Mobile + Biometric' ? '#EFF6FF' : '#f0fdf4',
                                color: r.punchSource === 'Biometric' ? '#0E7490' : r.punchSource === 'Mobile + Biometric' ? '#1D4ED8' : '#15803d',
                                border: `1px solid ${r.punchSource === 'Biometric' ? '#A5F3FC' : r.punchSource === 'Mobile + Biometric' ? '#BFDBFE' : '#bbf7d0'}`,
                                padding: '3px 8px',
                                borderRadius: '6px',
                                fontSize: '0.75rem',
                                fontWeight: 600
                              }}>
                                {r.punchSource || r.method || 'Mobile'}
                              </span>
                            </div>
                          </td>
                        </tr>
                      );
                    });
                  })()}
                </tbody>
              </table>
            )}

            {/* D. LATE REPORT VIEW */}
            {selectedReportType === 'late' && (
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem' }}>
                <thead>
                  <tr style={{ backgroundColor: '#f8fafc', borderBottom: '1px solid #e2e8f0', color: '#475569', textAlign: 'left' }}>
                    <th style={{ padding: '10px 14px', fontWeight: 700, width: '52px' }}>#</th>
                    <th style={{ padding: '10px 14px', fontWeight: 700 }}>Employee</th>
                    <th style={{ padding: '10px 14px', fontWeight: 700 }}>Date</th>
                    <th style={{ padding: '10px 14px', fontWeight: 700 }}>Shift Time</th>
                    <th style={{ padding: '10px 14px', fontWeight: 700 }}>Actual Punch In</th>
                    <th style={{ padding: '10px 14px', fontWeight: 700 }}>Delay Duration</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredAttendance.filter(r => {
                    return isLateArrivalRecord(r);
                  }).length === 0 ? (
                    <tr>
                      <td colSpan={6} style={{ padding: '30px', textAlign: 'center', color: '#16a34a', fontWeight: 600 }}>
                        No latecomers recorded in this timeframe!
                      </td>
                    </tr>
                  ) : (
                    filteredAttendance.filter(r => {
                      return isLateArrivalRecord(r);
                    }).map((r, idx) => {
                      const shift = getEmployeeShift(r.employeeId);
                      const inM = parseTimeToMinutes(r.checkIn);
                      const startM = parseTimeToMinutes(shift.startTime);
                      const diff = Math.max(0, inM - startM);
                      const h = Math.floor(diff / 60);
                      const m = diff % 60;
                      return (
                        <tr key={r.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                          <td style={{ padding: '10px 14px', fontWeight: 700, color: '#64748b' }}>{idx + 1}</td>
                          <td style={{ padding: '10px 14px' }}>
                            <div style={{ fontWeight: 700, color: '#0f172a' }}>{r.employeeName}</div>
                            <div style={{ fontSize: '0.74rem', color: '#64748b' }}>{resolveEmployeeCode(r.employeeId)} • {r.department}</div>
                          </td>
                          <td style={{ padding: '10px 14px', fontWeight: 600 }}>{formatDateDisplay(r.date)}</td>
                          <td style={{ padding: '10px 14px', color: '#64748b' }}>{shift.startTime}</td>
                          <td style={{ padding: '10px 14px', color: '#d97706', fontWeight: 700 }}>{formatTimeDisplay(r.checkIn, '--:--')}</td>
                          <td style={{ padding: '10px 14px', color: '#b45309', fontWeight: 700 }}>
                            {diff > 0 ? (h > 0 ? `+${h}h ${m}m` : `+${m} mins`) : 'On Time'}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            )}

            {/* E. EARLY DEPARTURES REPORT VIEW */}
            {selectedReportType === 'early' && (
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem' }}>
                <thead>
                  <tr style={{ backgroundColor: '#f8fafc', borderBottom: '1px solid #e2e8f0', color: '#475569', textAlign: 'left' }}>
                    <th style={{ padding: '10px 14px', fontWeight: 700, width: '52px' }}>#</th>
                    <th style={{ padding: '10px 14px', fontWeight: 700 }}>Employee</th>
                    <th style={{ padding: '10px 14px', fontWeight: 700 }}>Date</th>
                    <th style={{ padding: '10px 14px', fontWeight: 700 }}>Shift Timing</th>
                    <th style={{ padding: '10px 14px', fontWeight: 700 }}>Punch In</th>
                    <th style={{ padding: '10px 14px', fontWeight: 700 }}>Punch Out</th>
                    <th style={{ padding: '10px 14px', fontWeight: 700 }}>Early Departure</th>
                    <th style={{ padding: '10px 14px', fontWeight: 700 }}>Working Hours</th>
                  </tr>
                </thead>
                <tbody>
                  {(() => {
                    const earlyList = filteredAttendance.filter(r => {
                      return isEarlyDepartureRecord(r);
                    });

                    if (earlyList.length === 0) {
                      return (
                        <tr>
                          <td colSpan={8} style={{ padding: '36px', textAlign: 'center', color: '#0891b2', fontWeight: 600 }}>
                            No early departures recorded for this date range!
                          </td>
                        </tr>
                      );
                    }

                    return earlyList.map((r, idx) => {
                      const shift = getEmployeeShift(r.employeeId);
                      const outM = parseTimeToMinutes(r.checkOut);
                      const endM = parseTimeToMinutes(shift.endTime);
                      const diff = Math.max(0, endM - outM);
                      const h = Math.floor(diff / 60);
                      const m = diff % 60;
                      const dur = getRecordWorkingDuration(r);
                      return (
                        <tr key={r.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                          <td style={{ padding: '10px 14px', fontWeight: 700, color: '#64748b' }}>{idx + 1}</td>
                          <td style={{ padding: '10px 14px' }}>
                            <div style={{ fontWeight: 700, color: '#0f172a' }}>{r.employeeName}</div>
                            <div style={{ fontSize: '0.74rem', color: '#64748b' }}>{resolveEmployeeCode(r.employeeId)} • {r.department}</div>
                          </td>
                          <td style={{ padding: '10px 14px', fontWeight: 600 }}>{formatDateDisplay(r.date)}</td>
                          <td style={{ padding: '10px 14px', color: '#64748b' }}>{shift.startTime} - {shift.endTime}</td>
                          <td style={{ padding: '10px 14px', color: '#0f172a', fontWeight: 600 }}>{formatTimeDisplay(r.checkIn, '--:--')}</td>
                          <td style={{ padding: '10px 14px', color: '#0e7490', fontWeight: 700 }}>{formatTimeDisplay(r.checkOut, '--:--')}</td>
                          <td style={{ padding: '10px 14px', color: '#0891b2', fontWeight: 700 }}>
                            {h > 0 ? `${h}h ${m}m early` : `${m} mins early`}
                          </td>
                          <td style={{ padding: '10px 14px', fontWeight: 700 }}>{dur.text}</td>
                        </tr>
                      );
                    });
                  })()}
                </tbody>
              </table>
            )}

            {/* F. FIELD VISIT, WFO & WFH REPORT VIEW */}
            {selectedReportType === 'remote' && (
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem' }}>
                <thead>
                  <tr style={{ backgroundColor: '#f8fafc', borderBottom: '1px solid #e2e8f0', color: '#475569', textAlign: 'left' }}>
                    <th style={{ padding: '10px 14px', fontWeight: 700, width: '52px' }}>#</th>
                    <th style={{ padding: '10px 14px', fontWeight: 700 }}>Employee</th>
                    <th style={{ padding: '10px 14px', fontWeight: 700 }}>Date</th>
                    <th style={{ padding: '10px 14px', fontWeight: 700 }}>Check In</th>
                    <th style={{ padding: '10px 14px', fontWeight: 700 }}>Check Out</th>
                    <th style={{ padding: '10px 14px', fontWeight: 700 }}>Working Hours</th>
                    <th style={{ padding: '10px 14px', fontWeight: 700 }}>Log Type / Deployment</th>
                  </tr>
                </thead>
                <tbody>
                  {(() => {
                    const attendanceRemoteList = filteredAttendance.filter(r => {
                      const st = (r.status || '').toLowerCase();
                      const method = (r.method || '').toLowerCase();
                      const isField = st.includes('field') || st.includes('visit') || st.includes('duty') || method.includes('field');
                      const isWfo = st.includes('wfo') || st.includes('office');
                      const isWfh = st.includes('wfh') || st.includes('home');
                      const rDate = normalizeToYYYYMMDD(r.date || r.shiftDate);
                      const isLeaveMatch = filteredLeaveRequests.some(l => {
                        if (l.employeeId !== r.employeeId || !isRemoteDutyRequest(l.leaveType) || l.status !== 'Approved') return false;
                        const s = normalizeToYYYYMMDD(l.startDate);
                        const e = normalizeToYYYYMMDD(l.endDate) || s;
                        return rDate >= s && rDate <= e;
                      });
                      return isField || isWfo || isWfh || isLeaveMatch;
                    });

                    const remoteLeaveList = filteredLeaveRequests.filter(l => {
                      if (l.status !== 'Approved' || !isRemoteDutyRequest(l.leaveType)) return false;
                      return !attendanceRemoteList.some(r => {
                        if (r.employeeId !== l.employeeId) return false;
                        const rDate = normalizeToYYYYMMDD(r.date || r.shiftDate);
                        const start = normalizeToYYYYMMDD(l.startDate);
                        const end = normalizeToYYYYMMDD(l.endDate) || start;
                        return !!rDate && rDate >= start && rDate <= end;
                      });
                    });

                    if (attendanceRemoteList.length === 0 && remoteLeaveList.length === 0) {
                      return (
                        <tr>
                          <td colSpan={7} style={{ padding: '36px', textAlign: 'center', color: '#0e7490', fontWeight: 600 }}>
                            No Field Visit or WFH records logged for this date range.
                          </td>
                        </tr>
                      );
                    }

                    const combinedRemoteItems = [
                      ...attendanceRemoteList.map(r => ({ kind: 'attendance' as const, r, sortDate: r.date || r.shiftDate, sortEmp: r.employeeId })),
                      ...remoteLeaveList.map(l => ({ kind: 'leave' as const, l, sortDate: l.startDate, sortEmp: l.employeeId }))
                    ].sort((a, b) => compareDateAndEmp(a.sortDate, a.sortEmp, b.sortDate, b.sortEmp, reportSortMode));

                    return combinedRemoteItems.map((item, idx) => {
                      if (item.kind === 'attendance') {
                        const r = item.r;
                        const st = (r.status || '').toLowerCase();
                        const method = (r.method || '').toLowerCase();
                        const isField = st.includes('field') || st.includes('visit') || st.includes('duty') || method.includes('field');
                        const isWfo = st.includes('wfo') || st.includes('office') || st.includes('wfh') || st.includes('home');
                        const dur = getRecordWorkingDuration(r);

                        return (
                          <tr key={r.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                            <td style={{ padding: '10px 14px', fontWeight: 700, color: '#64748b' }}>{idx + 1}</td>
                            <td style={{ padding: '10px 14px' }}>
                              <div style={{ fontWeight: 700, color: '#0f172a' }}>{r.employeeName}</div>
                              <div style={{ fontSize: '0.74rem', color: '#64748b' }}>{resolveEmployeeCode(r.employeeId)} • {r.department}</div>
                            </td>
                            <td style={{ padding: '10px 14px', fontWeight: 600 }}>{formatDateDisplay(r.date)}</td>
                            <td style={{ padding: '10px 14px', color: isField ? '#0E7490' : isWfo ? '#4338CA' : '#6D28D9', fontWeight: 700 }}>
                              {formatTimeDisplay(r.checkIn, '--:--')}
                            </td>
                            <td style={{ padding: '10px 14px', color: '#475569' }}>
                              {r.checkOut && r.checkOut !== '--:--' && !r.checkOut.toLowerCase().includes('progress') ? formatTimeDisplay(r.checkOut, '--:--') : 'In Progress'}
                            </td>
                            <td style={{ padding: '10px 14px', fontWeight: 700, color: dur.isPending ? '#0284c7' : '#0f172a' }}>
                              {dur.isPending ? 'In Progress' : dur.text}
                            </td>
                            <td style={{ padding: '10px 14px' }}>
                              {isField ? (
                                <span style={{ backgroundColor: '#CFFAFE', color: '#0E7490', border: '1px solid #67E8F9', padding: '3px 8px', borderRadius: '6px', fontSize: '0.75rem', fontWeight: 700 }}>
                                  🚗 Field Visit
                                </span>
                              ) : (
                                <span style={{ backgroundColor: '#E0E7FF', color: '#4338CA', border: '1px solid #A5B4FC', padding: '3px 8px', borderRadius: '6px', fontSize: '0.75rem', fontWeight: 700 }}>
                                  🏠 Work From Home (WFH)
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      }

                      const l = item.l;
                      const isWfh = isWorkFromHomeRequest(l.leaveType);
                      const isWfo = (l.leaveType || '').toLowerCase().includes('office') || (l.leaveType || '').toLowerCase().includes('wfo');
                      return (
                        <tr key={`remote-leave-${l.id}`} style={{ borderBottom: '1px solid #f1f5f9' }}>
                          <td style={{ padding: '10px 14px', fontWeight: 700, color: '#64748b' }}>{idx + 1}</td>
                          <td style={{ padding: '10px 14px' }}>
                            <div style={{ fontWeight: 700, color: '#0f172a' }}>{l.employeeName}</div>
                            <div style={{ fontSize: '0.74rem', color: '#64748b' }}>{resolveEmployeeCode(l.employeeId)} - {l.department}</div>
                          </td>
                          <td style={{ padding: '10px 14px', fontWeight: 600 }}>
                            {l.startDate === l.endDate ? formatDateDisplay(l.startDate) : `${formatDateDisplay(l.startDate)} - ${formatDateDisplay(l.endDate)}`}
                          </td>
                          <td style={{ padding: '10px 14px', color: '#94a3b8', fontWeight: 700 }}>--:--</td>
                          <td style={{ padding: '10px 14px', color: '#94a3b8' }}>--:--</td>
                          <td style={{ padding: '10px 14px', fontWeight: 700, color: '#0f172a' }}>Approved Request</td>
                          <td style={{ padding: '10px 14px' }}>
                            <span style={{
                              backgroundColor: (isWfh || isWfo) ? '#E0E7FF' : '#CFFAFE',
                              color: (isWfh || isWfo) ? '#4338CA' : '#0E7490',
                              border: `1px solid ${(isWfh || isWfo) ? '#A5B4FC' : '#67E8F9'}`,
                              padding: '3px 8px',
                              borderRadius: '6px',
                              fontSize: '0.75rem',
                              fontWeight: 700
                            }}>
                              {(isWfh || isWfo) ? 'Work From Home (WFH)' : 'Field Visit'}
                            </span>
                          </td>
                        </tr>
                      );
                    });
                  })()}
                </tbody>
              </table>
            )}

            {/* G. HALF-DAY VIEW */}
            {selectedReportType === 'halfday' && (
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem' }}>
                <thead>
                  <tr style={{ backgroundColor: '#f8fafc', borderBottom: '1px solid #e2e8f0', color: '#475569', textAlign: 'left' }}>
                    <th style={{ padding: '10px 14px', fontWeight: 700, width: '52px' }}>#</th>
                    <th style={{ padding: '10px 14px', fontWeight: 700 }}>Employee</th>
                    <th style={{ padding: '10px 14px', fontWeight: 700 }}>Date</th>
                    <th style={{ padding: '10px 14px', fontWeight: 700 }}>Check In</th>
                    <th style={{ padding: '10px 14px', fontWeight: 700 }}>Check Out</th>
                    <th style={{ padding: '10px 14px', fontWeight: 700 }}>Worked Hours</th>
                    <th style={{ padding: '10px 14px', fontWeight: 700 }}>Shift Hours</th>
                    <th style={{ padding: '10px 14px', fontWeight: 700 }}>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredAttendance.filter(r => isHalfDayRecord(r)).length === 0 ? (
                    <tr>
                      <td colSpan={8} style={{ padding: '30px', textAlign: 'center', color: '#94a3b8' }}>
                        No half-day records for this date range.
                      </td>
                    </tr>
                  ) : (
                    filteredAttendance.filter(r => isHalfDayRecord(r)).map((r, idx) => {
                      const shift = getEmployeeShift(r.employeeId);
                      const dur = getRecordWorkingDuration(r);
                      return (
                        <tr key={r.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                          <td style={{ padding: '10px 14px', fontWeight: 700, color: '#64748b' }}>{idx + 1}</td>
                          <td style={{ padding: '10px 14px' }}>
                            <div style={{ fontWeight: 700, color: '#0f172a' }}>{r.employeeName}</div>
                            <div style={{ fontSize: '0.74rem', color: '#64748b' }}>{resolveEmployeeCode(r.employeeId)} • {r.department}</div>
                          </td>
                          <td style={{ padding: '10px 14px', fontWeight: 600 }}>{formatDateDisplay(r.date)}</td>
                          <td style={{ padding: '10px 14px', color: '#0f172a', fontWeight: 600 }}>{formatTimeDisplay(r.checkIn, '--:--')}</td>
                          <td style={{ padding: '10px 14px', color: '#475569' }}>{formatTimeDisplay(r.checkOut, '--:--')}</td>
                          <td style={{ padding: '10px 14px', fontWeight: 700, color: '#c2410c' }}>{dur.text}</td>
                          <td style={{ padding: '10px 14px', color: '#64748b' }}>{shift.totalHours || 9} hrs</td>
                          <td style={{ padding: '10px 14px' }}>
                            <span style={{ backgroundColor: '#ffedd5', color: '#c2410c', border: '1px solid #fdba74', padding: '3px 8px', borderRadius: '6px', fontSize: '0.75rem', fontWeight: 700 }}>
                              HD — Half Day (0.5 Salary)
                            </span>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            )}

            {/* H. OVERTIME VIEW */}
            {selectedReportType === 'overtime' && reportSortMode === 'emp_summary' && (
              <table data-testid="overtime-employee-summary-table" style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem' }}>
                <thead>
                  <tr style={{ backgroundColor: '#f8fafc', borderBottom: '1px solid #e2e8f0', color: '#475569', textAlign: 'left' }}>
                    <th style={{ padding: '10px 14px', fontWeight: 700, width: '52px' }}>#</th>
                    <th style={{ padding: '10px 14px', fontWeight: 700 }}>Employee</th>
                    <th style={{ padding: '10px 14px', fontWeight: 700, textAlign: 'right' }}>OT Days</th>
                    <th style={{ padding: '10px 14px', fontWeight: 700, textAlign: 'right' }}>Standard Hours</th>
                    <th style={{ padding: '10px 14px', fontWeight: 700, textAlign: 'right' }}>Total Worked</th>
                    <th style={{ padding: '10px 14px', fontWeight: 700, textAlign: 'right' }}>Total OT Hours</th>
                    <th style={{ padding: '10px 14px', fontWeight: 700 }}>Multiplier</th>
                    <th style={{ padding: '10px 14px', fontWeight: 700, textAlign: 'right' }}>Total OT Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {overtimeEmployeeSummaries.length === 0 ? (
                    <tr>
                      <td colSpan={8} style={{ padding: '36px', textAlign: 'center', color: '#64748b', fontWeight: 600 }}>
                        No overtime logged for this timeframe.
                      </td>
                    </tr>
                  ) : (
                    <>
                      {overtimeEmployeeSummaries.map((empSum, idx) => {
                        const isExpanded = expandedOtEmpKey === empSum.empKey;
                        return (
                          <React.Fragment key={empSum.empKey}>
                            <tr
                              onClick={() => setExpandedOtEmpKey(prev => (prev === empSum.empKey ? null : empSum.empKey))}
                              style={{
                                borderBottom: '1px solid #f1f5f9',
                                cursor: 'pointer',
                                backgroundColor: isExpanded ? '#ECFEFF' : '#ffffff',
                                transition: 'background-color 0.15s ease'
                              }}
                              title="Click to view day-by-day OT breakdown"
                            >
                              <td style={{ padding: '11px 14px', fontWeight: 700, color: '#64748b' }}>{idx + 1}</td>
                              <td style={{ padding: '11px 14px' }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                  {isExpanded ? <ChevronDown size={15} color="#0E7490" /> : <ChevronRight size={15} color="#94a3b8" />}
                                  <div>
                                    <div style={{ fontWeight: 700, color: '#0f172a' }}>{empSum.employeeName}</div>
                                    <div style={{ fontSize: '0.74rem', color: '#64748b' }}>{empSum.empCode} • {empSum.department}</div>
                                  </div>
                                </div>
                              </td>
                              <td style={{ padding: '11px 14px', textAlign: 'right', fontWeight: 700, color: '#334155', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
                                {empSum.otDays} {empSum.otDays === 1 ? 'day' : 'days'}
                              </td>
                              <td style={{ padding: '11px 14px', textAlign: 'right', color: '#64748b', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
                                {formatHoursAndMinutes(empSum.totalStandardMinutes / 60)}
                              </td>
                              <td style={{ padding: '11px 14px', textAlign: 'right', fontWeight: 700, color: '#0f172a', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
                                {formatHoursAndMinutes(empSum.totalWorkedMinutes / 60)}
                              </td>
                              <td style={{ padding: '11px 14px', textAlign: 'right', fontWeight: 800, color: '#0E7490', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
                                +{formatHoursAndMinutes(empSum.totalOtMinutes / 60)}
                              </td>
                              <td style={{ padding: '11px 14px' }}>
                                <span style={{ backgroundColor: '#DCFCE7', color: '#15803D', border: '1px solid #BBF7D0', padding: '3px 8px', borderRadius: '6px', fontSize: '0.74rem', fontWeight: 700, whiteSpace: 'nowrap' }}>
                                  {empSum.multLabel}
                                </span>
                              </td>
                              <td style={{ padding: '11px 14px', textAlign: 'right', fontWeight: 800, color: '#15803D', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
                                {formatCurrency(empSum.totalOtAmount)}
                              </td>
                            </tr>
                            {isExpanded && (
                              <tr style={{ backgroundColor: '#f8fafc', borderBottom: '1px solid #e2e8f0' }}>
                                <td colSpan={8} style={{ padding: '10px 18px 14px 44px' }}>
                                  <div style={{ fontSize: '0.74rem', fontWeight: 700, color: '#475569', marginBottom: '8px' }}>
                                    Day-by-Day OT Breakdown — {empSum.employeeName} ({empSum.empCode})
                                  </div>
                                  <div style={{ border: '1px solid #e2e8f0', borderRadius: '10px', overflow: 'hidden', backgroundColor: '#ffffff' }}>
                                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.78rem' }}>
                                      <thead>
                                        <tr style={{ backgroundColor: '#f1f5f9', borderBottom: '1px solid #e2e8f0', color: '#64748b', textAlign: 'left' }}>
                                          <th style={{ padding: '7px 12px', fontWeight: 700 }}>Date</th>
                                          <th style={{ padding: '7px 12px', fontWeight: 700 }}>Punch In</th>
                                          <th style={{ padding: '7px 12px', fontWeight: 700 }}>Punch Out</th>
                                          <th style={{ padding: '7px 12px', fontWeight: 700, textAlign: 'right' }}>Standard</th>
                                          <th style={{ padding: '7px 12px', fontWeight: 700, textAlign: 'right' }}>Worked</th>
                                          <th style={{ padding: '7px 12px', fontWeight: 700, textAlign: 'right' }}>OT Logged</th>
                                          <th style={{ padding: '7px 12px', fontWeight: 700, textAlign: 'right' }}>OT Amount</th>
                                        </tr>
                                      </thead>
                                      <tbody>
                                        {empSum.rows.map((dayRow) => {
                                          const r = dayRow.record;
                                          const pIn = formatTimeDisplay(r.checkIn, '--:--');
                                          const pOut =
                                            r.checkOut && r.checkOut !== '--:--' && !r.checkOut.toLowerCase().includes('progress')
                                              ? formatTimeDisplay(r.checkOut, '--:--')
                                              : r.checkOut && r.checkOut.toLowerCase().includes('progress')
                                                ? 'In Progress'
                                                : '--:--';
                                          return (
                                            <tr key={r.id || `${empSum.empKey}_${r.date}`} style={{ borderBottom: '1px solid #f1f5f9' }}>
                                              <td style={{ padding: '7px 12px', fontWeight: 600, color: '#0f172a', whiteSpace: 'nowrap' }}>{formatDateDisplay(r.date)}</td>
                                              <td style={{ padding: '7px 12px', color: '#334155', whiteSpace: 'nowrap' }}>{pIn}</td>
                                              <td style={{ padding: '7px 12px', color: '#475569', whiteSpace: 'nowrap' }}>{pOut}</td>
                                              <td style={{ padding: '7px 12px', textAlign: 'right', color: '#64748b', fontVariantNumeric: 'tabular-nums' }}>{formatHoursAndMinutes(dayRow.paidWorkingMinutes / 60)}</td>
                                              <td style={{ padding: '7px 12px', textAlign: 'right', fontWeight: 600, color: '#0f172a', fontVariantNumeric: 'tabular-nums' }}>{formatHoursAndMinutes(dayRow.workedMinutes / 60)}</td>
                                              <td style={{ padding: '7px 12px', textAlign: 'right', fontWeight: 700, color: '#0E7490', fontVariantNumeric: 'tabular-nums' }}>+{formatHoursAndMinutes(dayRow.otMinutes / 60)}</td>
                                              <td style={{ padding: '7px 12px', textAlign: 'right', fontWeight: 700, color: '#15803D', fontVariantNumeric: 'tabular-nums' }}>{formatCurrency(dayRow.otAmount)}</td>
                                            </tr>
                                          );
                                        })}
                                      </tbody>
                                    </table>
                                  </div>
                                </td>
                              </tr>
                            )}
                          </React.Fragment>
                        );
                      })}
                      {(() => {
                        const grandDays = overtimeEmployeeSummaries.reduce((s, r) => s + r.otDays, 0);
                        const grandStdMins = overtimeEmployeeSummaries.reduce((s, r) => s + r.totalStandardMinutes, 0);
                        const grandWorkedMins = overtimeEmployeeSummaries.reduce((s, r) => s + r.totalWorkedMinutes, 0);
                        const grandOtMins = overtimeEmployeeSummaries.reduce((s, r) => s + r.totalOtMinutes, 0);
                        const grandOtAmt = Math.round((overtimeEmployeeSummaries.reduce((s, r) => s + r.totalOtAmount, 0) + Number.EPSILON) * 100) / 100;
                        return (
                          <tr style={{ backgroundColor: '#ECFEFF', borderTop: '2px solid #A5F3FC' }}>
                            <td colSpan={2} style={{ padding: '11px 14px', fontWeight: 800, color: '#0E7490', fontSize: '0.78rem' }}>
                              TOTAL OVERTIME SUMMARY ({overtimeEmployeeSummaries.length} {overtimeEmployeeSummaries.length === 1 ? 'Employee' : 'Employees'})
                            </td>
                            <td style={{ padding: '11px 14px', textAlign: 'right', fontWeight: 800, color: '#0E7490', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
                              {grandDays} {grandDays === 1 ? 'day' : 'days'}
                            </td>
                            <td style={{ padding: '11px 14px', textAlign: 'right', fontWeight: 700, color: '#475569', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
                              {formatHoursAndMinutes(grandStdMins / 60)}
                            </td>
                            <td style={{ padding: '11px 14px', textAlign: 'right', fontWeight: 800, color: '#0f172a', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
                              {formatHoursAndMinutes(grandWorkedMins / 60)}
                            </td>
                            <td style={{ padding: '11px 14px', textAlign: 'right', fontWeight: 800, color: '#0E7490', fontSize: '0.84rem', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
                              +{formatHoursAndMinutes(grandOtMins / 60)}
                            </td>
                            <td style={{ padding: '11px 14px' }} />
                            <td style={{ padding: '11px 14px', textAlign: 'right', fontWeight: 800, color: '#15803D', fontSize: '0.86rem', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
                              {formatCurrency(grandOtAmt)}
                            </td>
                          </tr>
                        );
                      })()}
                    </>
                  )}
                </tbody>
              </table>
            )}

            {selectedReportType === 'overtime' && reportSortMode !== 'emp_summary' && (
              <table data-testid="overtime-report-table" style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem' }}>
                <thead>
                  <tr style={{ backgroundColor: '#f8fafc', borderBottom: '1px solid #e2e8f0', color: '#475569', textAlign: 'left' }}>
                    <th style={{ padding: '10px 14px', fontWeight: 700, width: '52px' }}>#</th>
                    <th style={{ padding: '10px 14px', fontWeight: 700 }}>Employee</th>
                    <th style={{ padding: '10px 14px', fontWeight: 700 }}>Date</th>
                    <th style={{ padding: '10px 14px', fontWeight: 700 }}>Punch In</th>
                    <th style={{ padding: '10px 14px', fontWeight: 700 }}>Punch Out</th>
                    <th style={{ padding: '10px 14px', fontWeight: 700 }}>Standard Hours</th>
                    <th style={{ padding: '10px 14px', fontWeight: 700 }}>Total Hours</th>
                    <th style={{ padding: '10px 14px', fontWeight: 700 }}>OT Logged</th>
                    <th style={{ padding: '10px 14px', fontWeight: 700 }}>Multiplier</th>
                    <th style={{ padding: '10px 14px', fontWeight: 700, textAlign: 'right' }}>OT Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {(() => {
                    const otRows = deduplicatedOvertimeRows;

                    if (otRows.length === 0) {
                      return (
                        <tr>
                          <td colSpan={10} style={{ padding: '36px', textAlign: 'center', color: '#64748b', fontWeight: 600 }}>
                            No overtime logged for this timeframe.
                          </td>
                        </tr>
                      );
                    }

                    let totalOtMinutesSum = 0;
                    let totalOtAmountSum = 0;

                    const renderedRows = otRows.map((row, idx) => {
                      const r = row.record;
                      const punchInDisplay = formatTimeDisplay(r.checkIn, '--:--');
                      const punchOutDisplay =
                        r.checkOut && r.checkOut !== '--:--' && !r.checkOut.toLowerCase().includes('progress')
                          ? formatTimeDisplay(r.checkOut, '--:--')
                          : r.checkOut && r.checkOut.toLowerCase().includes('progress')
                            ? 'In Progress'
                            : '--:--';

                      totalOtMinutesSum += row.otMinutes;
                      totalOtAmountSum += row.otAmount;

                      return (
                        <tr key={r.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                          <td style={{ padding: '10px 14px', fontWeight: 700, color: '#64748b' }}>{idx + 1}</td>
                          <td style={{ padding: '10px 14px' }}>
                            <div style={{ fontWeight: 700, color: '#0f172a' }}>{r.employeeName}</div>
                            <div style={{ fontSize: '0.74rem', color: '#64748b' }}>{resolveEmployeeCode(r.employeeId)} • {r.department}</div>
                          </td>
                          <td style={{ padding: '10px 14px', fontWeight: 600, whiteSpace: 'nowrap' }}>{formatDateDisplay(r.date)}</td>
                          <td style={{ padding: '10px 14px', color: '#0f172a', fontWeight: 600, whiteSpace: 'nowrap' }}>{punchInDisplay}</td>
                          <td style={{ padding: '10px 14px', color: '#475569', fontWeight: 600, whiteSpace: 'nowrap' }}>{punchOutDisplay}</td>
                          <td style={{ padding: '10px 14px', color: '#64748b', whiteSpace: 'nowrap' }}>{formatHoursAndMinutes(row.paidWorkingMinutes / 60)}</td>
                          <td style={{ padding: '10px 14px', fontWeight: 700, whiteSpace: 'nowrap' }}>{formatHoursAndMinutes(row.workedMinutes / 60)}</td>
                          <td style={{ padding: '10px 14px', color: '#0E7490', fontWeight: 800, whiteSpace: 'nowrap' }}>+{formatHoursAndMinutes(row.otMinutes / 60)}</td>
                          <td style={{ padding: '10px 14px' }}>
                            <span style={{ backgroundColor: '#DCFCE7', color: '#15803D', border: '1px solid #BBF7D0', padding: '3px 8px', borderRadius: '6px', fontSize: '0.74rem', fontWeight: 700, whiteSpace: 'nowrap' }}>
                              {row.multLabel}
                            </span>
                          </td>
                          <td style={{ padding: '10px 14px', textAlign: 'right', fontWeight: 800, color: '#15803D', whiteSpace: 'nowrap' }}>
                            {formatCurrency(row.otAmount)}
                          </td>
                        </tr>
                      );
                    });

                    return (
                      <>
                        {renderedRows}
                        <tr style={{ backgroundColor: '#ECFEFF', borderTop: '2px solid #A5F3FC' }}>
                          <td colSpan={7} style={{ padding: '10px 14px', fontWeight: 800, color: '#0E7490', fontSize: '0.78rem' }}>
                            TOTAL OVERTIME SUMMARY
                          </td>
                          <td style={{ padding: '10px 14px', fontWeight: 800, color: '#0E7490', fontSize: '0.82rem', whiteSpace: 'nowrap' }}>
                            +{formatHoursAndMinutes(totalOtMinutesSum / 60)}
                          </td>
                          <td style={{ padding: '10px 14px' }} />
                          <td style={{ padding: '10px 14px', textAlign: 'right', fontWeight: 800, color: '#15803D', fontSize: '0.84rem', whiteSpace: 'nowrap' }}>
                            {formatCurrency(Math.round((totalOtAmountSum + Number.EPSILON) * 100) / 100)}
                          </td>
                        </tr>
                      </>
                    );
                  })()}
                </tbody>
              </table>
            )}

            {/* I. LEAVE REPORT VIEW */}
            {selectedReportType === 'leave' && (
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem' }}>
                <thead>
                  <tr style={{ backgroundColor: '#f8fafc', borderBottom: '1px solid #e2e8f0', color: '#475569', textAlign: 'left' }}>
                    <th style={{ padding: '10px 14px', fontWeight: 700, width: '52px' }}>#</th>
                    <th style={{ padding: '10px 14px', fontWeight: 700 }}>Employee</th>
                    <th style={{ padding: '10px 14px', fontWeight: 700 }}>Leave Type</th>
                    <th style={{ padding: '10px 14px', fontWeight: 700 }}>From Date</th>
                    <th style={{ padding: '10px 14px', fontWeight: 700 }}>To Date</th>
                    <th style={{ padding: '10px 14px', fontWeight: 700 }}>Days</th>
                    <th style={{ padding: '10px 14px', fontWeight: 700 }}>Reason</th>
                    <th style={{ padding: '10px 14px', fontWeight: 700 }}>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {actualLeaveRequests.length === 0 ? (
                    <tr>
                      <td colSpan={8} style={{ padding: '36px', textAlign: 'center', color: '#94a3b8' }}>
                        {searchQuery.trim() ? (
                          <span>No leave requests match "<strong>{searchQuery}</strong>".</span>
                        ) : (
                          <span>No leave requests found for the selected date range.</span>
                        )}
                      </td>
                    </tr>
                  ) : (
                    actualLeaveRequests.map((l, idx) => {
                      const days = l.daysCount || (() => {
                        if (l.startDate && l.endDate) {
                          const s = new Date(l.startDate).getTime();
                          const e = new Date(l.endDate).getTime();
                          return Math.max(1, Math.round((e - s) / (1000 * 60 * 60 * 24)) + 1);
                        }
                        return 1;
                      })();

                      return (
                        <tr key={l.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                          <td style={{ padding: '10px 14px', fontWeight: 700, color: '#64748b' }}>{idx + 1}</td>
                          <td style={{ padding: '10px 14px' }}>
                            <div style={{ fontWeight: 700, color: '#0f172a' }}>{l.employeeName}</div>
                            <div style={{ fontSize: '0.74rem', color: '#64748b' }}>{resolveEmployeeCode(l.employeeId)} • {l.department}</div>
                          </td>
                          <td style={{ padding: '10px 14px', fontWeight: 700, color: '#0f172a' }}>{l.leaveType}</td>
                          <td style={{ padding: '10px 14px', color: '#475569' }}>{formatDateDisplay(l.startDate)}</td>
                          <td style={{ padding: '10px 14px', color: '#475569' }}>{formatDateDisplay(l.endDate)}</td>
                          <td style={{ padding: '10px 14px', fontWeight: 700 }}>{days} {days === 1 ? 'day' : 'days'}</td>
                          <td style={{ padding: '10px 14px', color: '#64748b' }}>{l.reason || 'Personal Leave'}</td>
                          <td style={{ padding: '10px 14px' }}>
                            <span style={{
                              backgroundColor: l.status === 'Approved' ? '#dcfce7' : l.status === 'Pending' ? '#fef3c7' : '#fee2e2',
                              color: l.status === 'Approved' ? '#15803d' : l.status === 'Pending' ? '#b45309' : '#b91c1c',
                              padding: '3px 8px',
                              borderRadius: '6px',
                              fontSize: '0.75rem',
                              fontWeight: 700
                            }}>
                              {l.status}
                            </span>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            )}
          </div>
        )}

      </div>

      <ManualAttendanceEntryModal
        isOpen={isManualAttendanceModalOpen}
        onClose={() => setIsManualAttendanceModalOpen(false)}
      />

      <FilterReportsModal
        isOpen={isFilterModalOpen}
        onClose={() => setIsFilterModalOpen(false)}
        currentFilters={activeFilters}
        onApply={handleApplyFilter}
        onReset={handleResetFilter}
      />

    </div>
  );
};
