import React, { useState, useMemo, useEffect } from 'react';
import { useHRMS } from '../../context/HRMSContext';
import { FilterReportsModal, FilterReportsState, initialFilterReportsState } from '../common/FilterReportsModal';
import type { AttendanceCategoryType } from './AttendanceCategoryModal';

const AttendanceCategoryModal = React.lazy(() =>
  import('./AttendanceCategoryModal').then(m => ({ default: m.AttendanceCategoryModal }))
);
const EmployeeProfile = React.lazy(() =>
  import('../employees/EmployeeProfile').then(m => ({ default: m.EmployeeProfile }))
);
import { TodayAttendanceCard } from './TodayAttendanceCard';
import { EmployeeMonthlyAttendanceCard } from './EmployeeMonthlyAttendanceCard';
import { CeoDashboardView } from './CeoDashboardView';
import { Employee, AttendanceRecord, LeaveRequest, TaskItem, HolidayItem } from '../../types/hrms';
import { formatDateDDMMYYYY, formatTimeDisplay } from '../../utils/dateUtils';
import { getMonthInfo, getLocalDateStr, isDateInMonth, countLeaveDaysInMonth } from '../../utils/monthUtils';
import { isAttendanceExemptEmployee } from '../../data/hrmsInitialData';
import { getEmployeeTotalLeaveSummary } from '../../services/leaveQuotaService';
import {
  buildEmployeeMonthlyAttendanceOtReport,
  buildEmployeeMonthlyAttendanceCalendar,
  formatHoursAndMinutes,
} from '../../services/attendanceCalculationEngine';
import { formatCurrency } from '../../utils/numbers';
import { pettyCashService } from '../../services/pettyCashService';
import { 
  Users, 
  UserCheck, 
  UserX, 
  Clock, 
  LogOut,
  TrendingUp, 
  Calendar, 
  CalendarDays,
  CalendarCheck,
  Gift, 
  Award,
  CheckCircle2,
  XCircle,
  ArrowUpRight,
  Filter,
  CheckSquare,
  ChevronRight,
  X,
  MapPin,
  CreditCard,
  IndianRupee,
  Banknote,
  Wallet,
  FileText,
  User,
  Receipt,
  Navigation,
  ScanLine,
  MessageCircle,
  Coins
} from 'lucide-react';

export const Dashboard: React.FC = React.memo(() => {
  const { 
    currentUser, 
    employees, 
    attendanceRecords, 
    leaveRequests, 
    tasks,
    enhancedTasks = [],
    departments = [],
    approveLeave,
    rejectLeave,
    setActiveModule,
    hasPermission,
    shifts,
    faceLogs,
    holidayPolicies,
    masterLeavePolicies,
    leavePolicies,
    fieldAssignments,
    weeklySchedules,
    expenses = [],
    loanRecords = [],
    overtimeRequests = [],
    overtimePolicy,
    departmentOtPolicies = [],
    employeeOtPolicies = [],
    payrollSettingsConfig,
    isInitialDataLoading,
    assets = [],
    payrollRecords = [],
    candidates = []
  } = useHRMS();

  const isDashboardHydrating = Boolean(isInitialDataLoading && employees.length === 0 && attendanceRecords.length === 0);
  const renderMetricSkeleton = (width = '56px', height = '1.2em') => (
    <span
      aria-busy="true"
      aria-label="Loading"
      style={{
        display: 'inline-block',
        width,
        height,
        borderRadius: '6px',
        backgroundColor: '#E2E8F0',
        verticalAlign: 'middle',
        opacity: 0.75,
      }}
    />
  );

  const isCEO = 
    currentUser.role === 'CEO' || 
    currentUser.role === 'Super Admin' || 
    currentUser.designation === 'CEO' || 
    (currentUser.designation && currentUser.designation.toLowerCase().includes('ceo')) || 
    currentUser.employeeId === 'EMP-000';
  const isAccountsStaff = 
    currentUser.role === 'Finance Manager' ||
    (currentUser.department && (
      currentUser.department.toLowerCase().includes('account') ||
      currentUser.department.toLowerCase().includes('finance')
    ));
  const isHR =
    !isCEO &&
    !isAccountsStaff &&
    (
      currentUser.role === 'HR Admin' ||
      currentUser.role === 'HR Manager' ||
      currentUser.role === 'HR' ||
      (Boolean(currentUser.department) && /\bhr\b|human\s*resource/i.test(currentUser.department)) ||
      (Boolean(currentUser.designation) && /\bhr\b|human\s*resource/i.test(currentUser.designation))
    );
  const canApproveLeave = isCEO || isHR;
  const isEmployee = (currentUser.role === 'Employee' || isAccountsStaff) && !isCEO && !isHR;
  const [profileModalEmployee, setProfileModalEmployee] = useState<Employee | null>(null);
  const [selectedCategory, setSelectedCategory] = useState<AttendanceCategoryType | null>(null);
  const [isOtDetailsModalOpen, setIsOtDetailsModalOpen] = useState<boolean>(false);
  const [pendingPettyCashCount, setPendingPettyCashCount] = useState<number>(0);
  const [activeCustodianId, setActiveCustodianId] = useState<string | null>(null);
  const todayStr = getLocalDateStr();

  // Active Petty Cash Custodian detection for Quick Actions
  useEffect(() => {
    let active = true;
    pettyCashService
      .getActiveCustodianAccount()
      .then(acc => {
        if (active && acc) {
          setActiveCustodianId(acc.custodian_id || acc.custodian_employee_id);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const isCustodian = Boolean(activeCustodianId) && (
    currentUser.id === activeCustodianId || 
    currentUser.employeeId === activeCustodianId
  );

  // Current month's daily overtime report (only computed when rendering Employee Dashboard)
  const employeeMonthlyOtReport = useMemo(() => {
    if (!isEmployee) {
      return {
        excluded: true,
        showOtFields: false,
        eligibilityReason: 'Admin dashboard view',
        eligibilitySource: 'Admin view',
        rows: [],
        totalShiftWorkHours: 0,
        totalApprovedOtHours: 0,
        totalApprovedOtAmount: 0,
      };
    }
    const month = getMonthInfo();
    const userEmpId = (currentUser.employeeId || currentUser.id || '').trim().toLowerCase();
    const userName = (currentUser.name || '').trim().toLowerCase();
    const matchedEmpObj = (employees || []).find(e => {
      const eCode = (e.employeeId || '').trim().toLowerCase();
      const eId = (e.id || '').trim().toLowerCase();
      const eName = `${e.firstName} ${e.lastName}`.trim().toLowerCase();
      return (userEmpId && (eCode === userEmpId || eId === userEmpId)) || (userName && eName === userName);
    });
    return buildEmployeeMonthlyAttendanceOtReport({
      employee: matchedEmpObj || currentUser,
      attendanceRecords,
      overtimeRequests,
      overtimePolicy,
      departmentOtPolicies,
      employeeOtPolicies,
      payrollConfig: payrollSettingsConfig,
      shifts,
      month: month.monthIndex + 1,
      year: month.year
    });
  }, [
    isEmployee,
    currentUser,
    employees,
    attendanceRecords,
    overtimeRequests,
    overtimePolicy,
    departmentOtPolicies,
    employeeOtPolicies,
    payrollSettingsConfig,
    shifts
  ]);

  const employeeOtHours = employeeMonthlyOtReport.totalApprovedOtHours;
  const employeeOtAmount = employeeMonthlyOtReport.totalApprovedOtAmount;

  useEffect(() => {
    if (isEmployee) return;
    let active = true;
    pettyCashService
      .getRequests()
      .then(reqs => {
        if (!active) return;
        const pending = (reqs || []).filter(
          r => r.status === 'PENDING_CEO_APPROVAL' || (r.status as string) === 'PENDING'
        ).length;
        setPendingPettyCashCount(pending);
      })
      .catch(() => {
        if (active) setPendingPettyCashCount(0);
      });
    return () => {
      active = false;
    };
  }, [isEmployee]);

  const normalizeKey = (value?: string | null) => (value || '').trim().toLowerCase();
  const employeeFullName = (emp: Employee) => `${emp.firstName} ${emp.lastName}`.trim();
  const attendanceRecordDate = (record: AttendanceRecord) => (record.shiftDate || record.date || '').slice(0, 10);
  const isTodayAttendanceRecord = (record: AttendanceRecord) => attendanceRecordDate(record) === todayStr;
  const doesAttendanceMatchEmployee = (record: AttendanceRecord, emp: Employee) => {
    const recId = normalizeKey(record.employeeId);
    const empId = normalizeKey(emp.employeeId);
    const empUuid = normalizeKey(emp.id);
    if (recId && ((empId && recId === empId) || (empUuid && recId === empUuid))) return true;

    const recName = normalizeKey(record.employeeName);
    const fullName = normalizeKey(employeeFullName(emp));
    return !!recName && !!fullName && recName === fullName;
  };
  const doesLeaveCoverToday = (leave: LeaveRequest) => {
    const start = (leave.startDate || '').slice(0, 10);
    const end = (leave.endDate || leave.startDate || '').slice(0, 10);
    return leave.status === 'Approved' && !!start && start <= todayStr && todayStr <= end;
  };
  const doesLeaveMatchEmployee = (leave: LeaveRequest, emp: Employee) => {
    const leaveId = normalizeKey(leave.employeeId);
    const empId = normalizeKey(emp.employeeId);
    const empUuid = normalizeKey(emp.id);
    if (leaveId && ((empId && leaveId === empId) || (empUuid && leaveId === empUuid))) return true;

    const leaveName = normalizeKey(leave.employeeName);
    const fullName = normalizeKey(employeeFullName(emp));
    return !!leaveName && !!fullName && leaveName === fullName;
  };

  // Current user's individual attendance metrics for Employee Dashboard (short-circuited for CEO/HR views)
  const employeeAttendanceStats = useMemo(() => {
    const month = getMonthInfo();
    if (!isEmployee) {
      return {
        todayStatus: 'Not Marked',
        checkInTime: '--:--',
        checkOutTime: '--:--',
        attendanceRate: 0,
        adjPresent: 0,
        workedDays: 0,
        fullPresentDays: 0,
        halfDays: 0,
        paidLeaveDays: 0,
        holidaysCount: 0,
        paidDays: 0,
        calendarDaysElapsed: 0,
        totalWorkingDays: 0,
        scheduledWorkingDays: 0,
        adjLeave: 0,
        remainingLeaves: 0,
        annualQuota: 0,
        leaveBalances: [],
        shiftName: 'NORMAL SHIFT',
        shiftTimes: '09:30 - 18:30',
        monthLabel: month.label
      };
    }
    const userEmpId = (currentUser.employeeId || currentUser.id || '').trim().toLowerCase();
    const userName = (currentUser.name || '').trim().toLowerCase();
    const userEmail = (currentUser.email || '').trim().toLowerCase();

    const currentEmpObj = employees.find(e => {
      const eCode = (e.employeeId || '').trim().toLowerCase();
      const eId = (e.id || '').trim().toLowerCase();
      const eEmail = (e.email || '').trim().toLowerCase();
      const eName = `${e.firstName} ${e.lastName}`.trim().toLowerCase();
      return (
        (userEmpId && (eCode === userEmpId || eId === userEmpId)) ||
        (userEmail && eEmail === userEmail) ||
        (userName && eName === userName)
      );
    });

    const validIds = new Set(
      [currentUser.employeeId, currentUser.id, currentEmpObj?.employeeId, currentEmpObj?.id]
        .filter(Boolean)
        .map(id => String(id).trim().toLowerCase())
    );
    const validNames = new Set(
      [currentUser.name, currentEmpObj ? `${currentEmpObj.firstName} ${currentEmpObj.lastName}`.trim() : '']
        .filter(Boolean)
        .map(n => String(n).trim().toLowerCase())
    );

    const matchesCurrentUser = (employeeId?: string, employeeName?: string) => {
      const recId = (employeeId || '').trim().toLowerCase();
      if (recId && validIds.has(recId)) return true;

      const recName = (employeeName || '').trim().toLowerCase();
      return !!recName && validNames.has(recName);
    };

    // Match today's attendance record (local today date or shiftDate), prioritizing Manual Override / complete records
    const todayCandidates = attendanceRecords.filter(
      a => matchesCurrentUser(a.employeeId, a.employeeName) && isTodayAttendanceRecord(a)
    );
    const todayRecord =
      todayCandidates.find(a => String(a.method || '') === 'Manual Punch' || String(a.method || '') === 'Manual Override') ||
      todayCandidates.find(a => Boolean(a.checkIn && a.checkIn.trim() !== '' && a.checkIn !== '--:--')) ||
      todayCandidates[0];

    // Authoritative shared Month-to-Date Calendar calculation (matches Attendance Log & Payroll 100%)
    const monthlyCalendar = buildEmployeeMonthlyAttendanceCalendar({
      month: month.monthKey,
      todayStr,
      employee: (currentEmpObj || currentUser) as any,
      employeeId: currentEmpObj?.employeeId || currentUser.employeeId || currentUser.id,
      employeeUuid: currentEmpObj?.id || currentUser.id,
      employeeName: currentEmpObj
        ? `${currentEmpObj.firstName} ${currentEmpObj.lastName}`.trim()
        : currentUser.name,
      department: currentEmpObj?.department || currentUser.department || 'General',
      joiningDate: currentEmpObj?.joiningDate || currentEmpObj?.dateOfJoining,
      exitDate: currentEmpObj?.exitDate || currentEmpObj?.relievingDate,
      weeklyOff: currentEmpObj?.shiftDetails?.weeklyOff,
      weeklySchedules,
      holidays: holidayPolicies,
      employeeLocation: currentEmpObj?.workLocation || (currentEmpObj as any)?.branch,
      attendanceRecords,
      leaveRequests,
    });

    const totalWorkingDays = monthlyCalendar.scheduledWorkingDays;
    const workedDays = monthlyCalendar.workedDays;
    const fullPresentDays = monthlyCalendar.fullPresentDays;
    const halfDays = monthlyCalendar.halfDays;
    const paidLeaveDays = monthlyCalendar.paidLeaveDays;
    const holidaysCount = monthlyCalendar.holidaysCount;
    const paidDays = monthlyCalendar.paidDays;
    const calendarDaysElapsed = monthlyCalendar.calendarDaysElapsed;
    const attendanceRate =
      totalWorkingDays > 0 ? Math.min(100, Math.round((workedDays / totalWorkingDays) * 100)) : 0;

    // Resolve assigned shift: check employee profile workShift first, then shift assignments, then default shift
    const rawEmpWorkShift = (currentEmpObj?.workShift || '').trim();
    const cleanEmpWorkShiftName = rawEmpWorkShift.includes('(')
      ? rawEmpWorkShift.split('(')[0].trim()
      : rawEmpWorkShift;

    const userShift =
      (rawEmpWorkShift
        ? (shifts || []).find(
            s =>
              s.id?.trim().toLowerCase() === rawEmpWorkShift.toLowerCase() ||
              s.shiftName?.trim().toLowerCase() === rawEmpWorkShift.toLowerCase() ||
              s.shiftName?.trim().toLowerCase() === cleanEmpWorkShiftName.toLowerCase()
          )
        : undefined) ||
      (shifts || []).find(s =>
        s.assignments?.some(a => validIds.has((a.employeeId || '').trim().toLowerCase()))
      ) ||
      (shifts || [])[0];

    const rawShiftName = userShift?.shiftName || cleanEmpWorkShiftName || 'NORMAL SHIFT';
    const cleanShiftName = rawShiftName.includes('(') ? rawShiftName.split('(')[0].trim() : rawShiftName;
    const parsedShiftRange = rawEmpWorkShift.match(/\(([^)]+)\)/)?.[1]?.trim();
    const resolvedShiftTimes = userShift
      ? `${userShift.startTime} - ${userShift.endTime}`
      : parsedShiftRange || '09:30 - 18:30';

    // Today punch time (Authoritative saved attendance record only: '--:--' if not punched in)
    const hasSavedCheckIn = Boolean(
      todayRecord &&
        todayRecord.status !== 'Absent' &&
        todayRecord.checkIn &&
        todayRecord.checkIn.trim() !== '' &&
        todayRecord.checkIn !== '--:--'
    );
    const checkInTime = hasSavedCheckIn ? formatTimeDisplay(todayRecord?.checkIn, '--:--') : '--:--';
    const checkOutTime =
      hasSavedCheckIn && todayRecord?.checkOut
        ? formatTimeDisplay(todayRecord.checkOut, '--:--')
        : '--:--';
    const rawTodayStatus = todayRecord?.status;
    const effectiveTodayStatus =
      rawTodayStatus === 'Late' && todayRecord?.lateStatus === 'On Time'
        ? 'Present'
        : rawTodayStatus;

    const todayStatus =
      effectiveTodayStatus &&
      (hasSavedCheckIn ||
        effectiveTodayStatus === 'Absent' ||
        effectiveTodayStatus === 'On Leave' ||
        (effectiveTodayStatus as string) === 'Holiday')
        ? effectiveTodayStatus
        : 'Not Marked';

    // Dynamically calculate leave balances from active master leave policies
    const leaveSummary = getEmployeeTotalLeaveSummary(
      currentEmpObj?.employeeId || currentUser.employeeId,
      currentEmpObj ? `${currentEmpObj.firstName} ${currentEmpObj.lastName}`.trim() : currentUser.name,
      masterLeavePolicies,
      leavePolicies,
      leaveRequests,
      currentEmpObj
    );

    return {
      todayStatus,
      checkInTime,
      checkOutTime,
      attendanceRate,
      adjPresent: workedDays,
      workedDays,
      fullPresentDays,
      halfDays,
      paidLeaveDays,
      holidaysCount,
      paidDays,
      calendarDaysElapsed,
      totalWorkingDays,
      scheduledWorkingDays: totalWorkingDays,
      adjLeave: leaveSummary.totalPaidUsed,
      remainingLeaves: leaveSummary.totalPaidRemaining,
      annualQuota: leaveSummary.totalAnnualQuota,
      leaveBalances: leaveSummary.balances,
      shiftName: cleanShiftName,
      shiftTimes: resolvedShiftTimes,
      monthLabel: month.label
    };
  }, [isEmployee, currentUser, attendanceRecords, leaveRequests, faceLogs, shifts, todayStr, masterLeavePolicies, leavePolicies, employees, holidayPolicies, weeklySchedules]);

  // Dynamically calculate upcoming holidays from holiday policies (strictly from today onwards, NO past holidays)
  const upcomingHolidaysList = useMemo(() => {
    if (!holidayPolicies || holidayPolicies.length === 0) return [];
    const todayStr = getLocalDateStr();

    // Strictly holidays from today onwards (h.date >= todayStr), sorted chronologically (nearest upcoming first)
    const futureHolidays = [...holidayPolicies]
      .filter(h => h && h.date && h.date >= todayStr)
      .sort((a, b) => a.date.localeCompare(b.date));

    return futureHolidays.slice(0, 5);
  }, [holidayPolicies]);

  const formatHolidayInfo = (holiday: HolidayItem) => {
    try {
      const [y, m, d] = holiday.date.split('-').map(Number);
      const dateObj = new Date(y, m - 1, d);
      const day = String(d).padStart(2, '0');
      const month = dateObj.toLocaleDateString('en-GB', { month: 'short' }).toUpperCase();
      const year = y;
      const weekday = dateObj.toLocaleDateString('en-US', { weekday: 'long' });
      const dateText = `${day} ${month} ${year} (${weekday})`;
      
      let typeLabel = 'Company Holiday';
      if (holiday.type === 'Compulsory' || holiday.type === 'Mandatory') {
        typeLabel = 'Paid Company Holiday';
      } else if (holiday.type === 'Local Holiday') {
        typeLabel = 'Local / Special Holiday';
      } else if (holiday.type === 'Special Leave') {
        typeLabel = 'Special Declared Leave';
      } else if (holiday.type === 'Festival') {
        typeLabel = 'Festival Holiday';
      } else {
        typeLabel = `${holiday.type} Holiday`;
      }

      // Calculate days until holiday
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      const targetDate = new Date(y, m - 1, d);
      targetDate.setHours(0, 0, 0, 0);
      const diffDays = Math.ceil((targetDate.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
      const countdownText = diffDays === 0 ? 'Today!' : diffDays === 1 ? 'Tomorrow' : diffDays > 1 ? `In ${diffDays} days` : null;

      return { day, month, year, weekday, dateText, typeLabel, countdownText };
    } catch {
      return { 
        day: '01', 
        month: 'HOL', 
        year: 2026, 
        weekday: 'Holiday', 
        dateText: holiday.date, 
        typeLabel: 'Company Holiday',
        countdownText: null 
      };
    }
  };

  const getEmployeeForLeave = (l: LeaveRequest): Employee => {
    const found = employees.find(e => 
      (l.employeeId && e.employeeId === l.employeeId) ||
      `${e.firstName} ${e.lastName}`.trim().toLowerCase() === l.employeeName.trim().toLowerCase() ||
      e.firstName.toLowerCase() === l.employeeName.trim().toLowerCase()
    );
    if (found) return found;

    const nameParts = (l.employeeName || 'Staff Member').trim().split(' ');
    const firstName = nameParts[0] || 'Staff';
    const lastName = nameParts.slice(1).join(' ') || 'Member';

    return {
      id: l.employeeId || `EMP-TEMP-${Date.now()}`,
      employeeId: l.employeeId || 'EMP-TEMP',
      firstName,
      lastName,
      email: `${firstName.toLowerCase()}.${lastName.toLowerCase()}@vrm.com`,
      phone: '+91 98401 23456',
      dob: '1993-05-15',
      gender: 'Female',
      address: 'Businz HQ, Chennai',
      department: l.department || 'Operations',
      designation: 'Executive',
      reportingManagerId: employees[0]?.employeeId || 'EMP-000',
      reportingManagerName: employees[0] ? `${employees[0].firstName} ${employees[0].lastName}`.trim() : 'Velmurugan',
      joiningDate: '2023-06-15',
      employmentType: 'Full-Time',
      status: 'Active',
      avatar: '',
      basicSalary: 45000,
      allowances: { hra: 18000, transport: 4000, medical: 3000, special: 8000 },
      bankDetails: { bankName: 'HDFC Bank', accountNumber: '****5566', ifscCode: 'HDFC0001234', branch: 'Chennai' },
      attendanceMethod: 'Face Scan',
      gpsAllowed: true,
      faceRegistered: true,
      documents: []
    };
  };

  // Filter Reports State (matching reference filter modal)
  const [showFilterModal, setShowFilterModal] = useState<boolean>(false);
  const [filterReports, setFilterReports] = useState<FilterReportsState>(initialFilterReportsState);

  const selectedBranchDepts = Object.entries(filterReports.branchDepartments || {}).flatMap(([branch, depts]) => 
    depts.map(dept => ({ branch, dept }))
  );

  const activeFilterCount = 
    (filterReports.branches || []).length +
    (filterReports.departments || []).length +
    selectedBranchDepts.length + 
    filterReports.shifts.length + 
    filterReports.employmentTypes.length + 
    filterReports.modesOfWork.length;

  // Filtered workforce (exclude Super Admin / Businz Admin and Inactive employees)
  const filteredEmployees = employees.filter(emp => {
    if (
      emp.employeeId === 'EMP-000' || 
      emp.email?.toLowerCase() === 'admin@businz.com' ||
      emp.email?.toLowerCase() === 'developer@businz.com' ||
      emp.designation === 'Super Administrator'
    ) {
      return false;
    }
    // Dashboard strictly monitors Active workforce (exclude Inactive / Resigned / Terminated employees)
    if (emp.status && emp.status.toLowerCase() !== 'active') {
      return false;
    }
    // Dynamic Branch Filter
    if (filterReports.branches && filterReports.branches.length > 0) {
      const empBranch = (emp.workLocation || (emp as any).branch || '').toLowerCase().trim();
      const matchesBranch = filterReports.branches.some(b => {
        const target = b.toLowerCase().trim();
        return empBranch === target || empBranch.includes(target) || target.includes(empBranch);
      });
      if (!matchesBranch) return false;
    }
    // Dynamic Department Filter
    if (filterReports.departments && filterReports.departments.length > 0) {
      const empDept = (emp.department || '').toLowerCase().trim();
      const matchesDept = filterReports.departments.some(d => {
        const target = d.toLowerCase().trim();
        return empDept === target || empDept.includes(target) || target.includes(empDept);
      });
      if (!matchesDept) return false;
    }
    if (selectedBranchDepts.length > 0) {
      const match = selectedBranchDepts.some(({ dept }) => 
        emp.department.toLowerCase().includes(dept.toLowerCase()) || 
        dept.toLowerCase().includes(emp.department.toLowerCase())
      );
      if (!match) return false;
    }
    if (filterReports.employmentTypes.length > 0) {
      if (emp.employmentType && !filterReports.employmentTypes.includes(emp.employmentType)) {
        return false;
      }
    }
    if (filterReports.shifts && filterReports.shifts.length > 0) {
      const empShift = emp.workShift || 
        shifts.find(s => s.assignments?.some(a => a.employeeId === emp.employeeId || a.employeeId === emp.id))?.shiftName || 
        shifts[0]?.shiftName;
      const matchesShift = filterReports.shifts.some(selectedShift => 
        empShift && (
          empShift === selectedShift || 
          empShift.toLowerCase().includes(selectedShift.toLowerCase()) || 
          selectedShift.toLowerCase().includes(empShift.toLowerCase())
        )
      );
      if (!matchesShift) return false;
    }
    return true;
  });

  const attendanceWorkforceEmployees = filteredEmployees.filter(emp => !isAttendanceExemptEmployee(emp));
  const filteredEmpIds = new Set(attendanceWorkforceEmployees.map(e => e.employeeId));
  const hasActiveFilters = activeFilterCount > 0;

  // Compute live stats from context data matching AttendanceCategoryModal logic
  const todayAttendanceRecords = attendanceRecords.filter(isTodayAttendanceRecord);
  const filteredAttendance = hasActiveFilters
    ? todayAttendanceRecords.filter(a => filteredEmpIds.has(a.employeeId))
    : todayAttendanceRecords;

  const totalStaff = attendanceWorkforceEmployees.length;

  const hasValidCheckIn = (att?: AttendanceRecord) =>
    Boolean(
      att &&
      att.status !== 'Absent' &&
      att.status !== 'On Leave' &&
      att.checkIn &&
      att.checkIn.trim() !== '' &&
      att.checkIn !== '--:--'
    );

  // Present = actual check-in punch recorded (or Work From Home). A "Present" record with a missed check-in is not present.
  const presentEmployees = attendanceWorkforceEmployees.filter(emp => {
    const att = filteredAttendance.find(a => doesAttendanceMatchEmployee(a, emp));
    return att && (hasValidCheckIn(att) || att.status === 'Work From Home');
  });

  const earlyEmployees = attendanceWorkforceEmployees.filter(emp => {
    const att = filteredAttendance.find(a => doesAttendanceMatchEmployee(a, emp));
    return att && hasValidCheckIn(att) && att.checkOut && (
      (att.workingHours > 0 && att.workingHours < 7.5) || 
      att.status === 'Half Day'
    );
  });

  const missClockOutEmployees = attendanceWorkforceEmployees.filter(emp => {
    const att = filteredAttendance.find(a => doesAttendanceMatchEmployee(a, emp));
    return att && hasValidCheckIn(att) && !att.checkOut;
  });

  const presentEmpKeySet = new Set(
    presentEmployees.map(emp => normalizeKey(emp.employeeId || emp.id))
  );
  const absentEmployees = attendanceWorkforceEmployees.filter(
    emp => !presentEmpKeySet.has(normalizeKey(emp.employeeId || emp.id))
  );

  const presentToday = presentEmployees.length;
  const absentToday = absentEmployees.length;
  const earlyClockOut = earlyEmployees.length;
  const missClockOut = missClockOutEmployees.length;

  const activeDepartmentsCount = useMemo(() => {
    const empDepts = new Set(
      filteredEmployees
        .map(e => (e.department || '').trim())
        .filter(d => d && d.toLowerCase() !== 'general')
    );
    if (empDepts.size > 0) return empDepts.size;
    return (departments || []).filter(d => d.name && d.name.trim().toLowerCase() !== 'general').length;
  }, [filteredEmployees, departments]);

  const presentRatePct = totalStaff > 0 ? Math.round((presentToday / totalStaff) * 100) : 0;
  const absentRatePct = totalStaff > 0 ? Math.round((absentToday / totalStaff) * 100) : 0;
  
  const pendingLeaves = leaveRequests.filter(l => l.status === 'Pending');

  // Unify enhancedTasks (PostgreSQL synced) with legacy tasks so Dashboard and Tasks module match 100%
  const allUnifiedTasks = useMemo<TaskItem[]>(() => {
    const mappedEnhanced: TaskItem[] = (enhancedTasks || []).map(et => {
      const firstAssignee = et.assignees?.[0];
      const isCompleted =
        et.overallStatus === 'COMPLETED' ||
        et.overallStatus === 'CLOSED' ||
        (et.assignees?.length > 0 &&
          et.assignees.every(a => a.individualStatus === 'Completed' || a.progressPercentage === 100));
      return {
        id: et.id,
        title: et.title,
        description: et.description || '',
        assignedEmployeeId: firstAssignee?.employeeId || et.responsiblePersonId || '',
        assignedEmployeeName: firstAssignee?.employeeName || et.responsiblePersonName || 'Staff',
        department: et.department || currentUser.department || 'General',
        assignedBy: et.assignedBy || et.createdBy || 'Management',
        priority: (et.priority || 'Medium') as TaskItem['priority'],
        dueDate: et.dueDate,
        status: isCompleted ? 'Completed' : 'In Progress',
        createdAt: et.createdAt || todayStr
      };
    });
    const seenIds = new Set(mappedEnhanced.map(t => t.id));
    const legacyOnly = (tasks || []).filter(t => !seenIds.has(t.id));
    return [...mappedEnhanced, ...legacyOnly];
  }, [enhancedTasks, tasks, currentUser.department, todayStr]);

  const dueTasks = allUnifiedTasks.filter(t => t.status !== 'Completed');

  // Filter tasks belonging strictly to currently logged in user (for Employee & HR Dashboard)
  const ownTasks = useMemo<TaskItem[]>(() => {
    const userEmpId = (currentUser.employeeId || currentUser.id || '').trim().toLowerCase();
    const userName = (currentUser.name || '').trim().toLowerCase();
    const currentEmpObj = employees.find(e => {
      const eCode = (e.employeeId || '').trim().toLowerCase();
      const eId = (e.id || '').trim().toLowerCase();
      const eName = `${e.firstName} ${e.lastName}`.trim().toLowerCase();
      return (userEmpId && (eCode === userEmpId || eId === userEmpId)) || (userName && eName === userName);
    });
    const validIds = new Set(
      [currentUser.employeeId, currentUser.id, currentEmpObj?.employeeId, currentEmpObj?.id]
        .filter(Boolean)
        .map(id => String(id).trim().toLowerCase())
    );

    const fromEnhanced: TaskItem[] = (enhancedTasks || [])
      .filter(et => {
        if (et.overallStatus === 'COMPLETED' || et.overallStatus === 'CLOSED') return false;
        const matchedAssignee = (et.assignees || []).find(a => {
          const aId = (a.employeeId || '').trim().toLowerCase();
          const aName = (a.employeeName || '').trim().toLowerCase();
          return (
            (aId && validIds.has(aId)) ||
            (userName && aName && (aName === userName || aName.includes(userName) || userName.includes(aName)))
          );
        });
        if (matchedAssignee) {
          return matchedAssignee.individualStatus !== 'Completed' && matchedAssignee.progressPercentage !== 100;
        }
        const respId = (et.responsiblePersonId || '').trim().toLowerCase();
        return Boolean(respId && validIds.has(respId));
      })
      .map(et => ({
        id: et.id,
        title: et.title,
        description: et.description || '',
        assignedEmployeeId: currentUser.employeeId || currentUser.id,
        assignedEmployeeName: currentUser.name,
        department: currentEmpObj?.department || currentUser.department || 'General',
        assignedBy: et.assignedBy || et.createdBy || 'Management',
        priority: (et.priority || 'Medium') as TaskItem['priority'],
        dueDate: et.dueDate,
        status: 'In Progress',
        createdAt: et.createdAt || todayStr
      }));

    const seenIds = new Set(fromEnhanced.map(t => t.id));
    const fromLegacy = (tasks || []).filter(task => {
      if (seenIds.has(task.id) || task.status === 'Completed') return false;
      const taskEmpId = (task.assignedEmployeeId || '').trim().toLowerCase();
      const taskEmpName = (task.assignedEmployeeName || '').trim().toLowerCase();
      if (taskEmpId && validIds.has(taskEmpId)) return true;
      if (userName && taskEmpName) {
        if (taskEmpName === userName || taskEmpName.includes(userName) || userName.includes(taskEmpName)) return true;
      }
      return false;
    });

    return [...fromEnhanced, ...fromLegacy];
  }, [enhancedTasks, tasks, currentUser, employees, todayStr]);

  const showOrgTasks = isCEO || isHR;
  const displayedTasks = showOrgTasks ? dueTasks : ownTasks;

  // Metrics for Today's Attendance Donut Card
  const totalAttendanceCount = totalStaff;
  const lateEmployees = attendanceWorkforceEmployees.filter(emp => {
    const att = filteredAttendance.find(a => doesAttendanceMatchEmployee(a, emp));
    return att && hasValidCheckIn(att) && (
      att.status === 'Late' ||
      (att.lateStatus && typeof att.lateStatus === 'string' && att.lateStatus.toLowerCase().includes('late') && att.lateStatus !== 'On Time')
    );
  });
  const donutLate = lateEmployees.length;
  const donutPresent = Math.max(0, presentToday - donutLate);
  const donutLeave = absentEmployees.filter(emp =>
    filteredAttendance.some(a => doesAttendanceMatchEmployee(a, emp) && a.status === 'On Leave') ||
    leaveRequests.some(l => doesLeaveMatchEmployee(l, emp) && doesLeaveCoverToday(l))
  ).length;
  const donutAbsent = Math.max(0, absentToday - donutLeave);

  // Dynamic Celebrations derived from real employees
  const celebrations = useMemo(() => {
    const today = new Date();
    const curMonth = today.getMonth() + 1;
    const curDay = today.getDate();
    const results: Array<{ id: string; name: string; type: 'Birthday' | 'Anniversary'; label: string }> = [];

    filteredEmployees.forEach(emp => {
      if (emp.dob) {
        const parts = emp.dob.split('-').map(Number);
        const m = parts[1];
        const d = parts[2];
        if (m === curMonth && Math.abs(d - curDay) <= 7) {
          results.push({
            id: `bday-${emp.id}`,
            name: `${emp.firstName} ${emp.lastName}`.trim(),
            type: 'Birthday',
            label: d === curDay ? 'Birthday Today! 🎂' : `Birthday on ${d}/${m} 🎂`
          });
        }
      }
      if (emp.joiningDate) {
        const parts = emp.joiningDate.split('-').map(Number);
        const y = parts[0];
        const m = parts[1];
        const d = parts[2];
        const years = today.getFullYear() - y;
        if (years > 0 && m === curMonth && Math.abs(d - curDay) <= 7) {
          results.push({
            id: `anniv-${emp.id}`,
            name: `${emp.firstName} ${emp.lastName}`.trim(),
            type: 'Anniversary',
            label: `${years} Year${years > 1 ? 's' : ''} Work Anniversary 🎉`
          });
        }
      }
    });

    return results;
  }, [filteredEmployees]);

  const getGreeting = () => {
    const hr = new Date().getHours();
    if (hr < 12) return 'Good Morning';
    if (hr < 17) return 'Good Afternoon';
    return 'Good Evening';
  };

  // Authoritative Executive CEO Dashboard (Unchanged for CEO / Super Admin / Admin; HR uses dedicated HR Dashboard below)
  if (!isEmployee && !isHR) {
    return (
      <div className="ceo-dashboard-page-wrapper" style={{ width: '100%', minWidth: 0, paddingBottom: '48px' }}>
        <CeoDashboardView
          currentUser={currentUser}
          employees={employees}
          filteredEmployees={filteredEmployees}
          attendanceRecords={attendanceRecords}
          todayAttendanceRecords={todayAttendanceRecords}
          leaveRequests={leaveRequests}
          pendingLeaves={pendingLeaves}
          allUnifiedTasks={allUnifiedTasks}
          expenses={expenses}
          loanRecords={loanRecords}
          assets={assets}
          departments={departments}
          payrollRecords={payrollRecords}
          candidates={candidates}
          totalStaff={totalStaff}
          presentToday={presentToday}
          absentToday={absentToday}
          donutPresent={donutPresent}
          donutLate={donutLate}
          donutLeave={donutLeave}
          donutAbsent={donutAbsent}
          presentRatePct={presentRatePct}
          absentRatePct={absentRatePct}
          activeDepartmentsCount={activeDepartmentsCount}
          setActiveModule={setActiveModule}
          onSelectCategory={setSelectedCategory}
          onOpenFilterModal={() => setShowFilterModal(true)}
          filterReports={filterReports}
          activeFilterCount={activeFilterCount}
          setFilterReports={setFilterReports}
          isHydrating={isDashboardHydrating}
        />

        {/* Modal: Category Drill-down */}
        {selectedCategory && (
          <React.Suspense fallback={null}>
            <AttendanceCategoryModal
              category={selectedCategory}
              onClose={() => setSelectedCategory(null)}
              onSelectEmployee={(emp) => {
                setSelectedCategory(null);
                setProfileModalEmployee(emp);
              }}
              employees={filteredEmployees}
              attendanceRecords={filteredAttendance}
              leaveRequests={leaveRequests}
            />
          </React.Suspense>
        )}

        {/* Modal: Employee Profile Detail */}
        {profileModalEmployee && (
          <React.Suspense fallback={null}>
            <EmployeeProfile
              key={profileModalEmployee.id || profileModalEmployee.employeeId}
              employee={profileModalEmployee}
              onClose={() => setProfileModalEmployee(null)}
            />
          </React.Suspense>
        )}

        {/* Modal: Dashboard Filter Reports */}
        <FilterReportsModal
          isOpen={showFilterModal}
          onClose={() => setShowFilterModal(false)}
          currentFilters={filterReports}
          onApply={(newFilters) => setFilterReports(newFilters)}
          onReset={() => setFilterReports(initialFilterReportsState)}
        />
      </div>
    );
  }

  return (
    <div>
      {/* ============================================================
          MOBILE-OPTIMIZED DASHBOARD VIEW (Visible on Mobile < 768px)
          Authoritative Personal & Role-Scoped Metrics (Matches Desktop Data 100%)
          ============================================================ */}
      <div className="dashboard-mobile-view">
        {isEmployee ? (
          <div className="employee-mobile-dashboard" data-testid="employee-mobile-dashboard">
            {/* 1. Greeting Banner Card with Avatar Graphic */}
            <div className="mobile-greeting-card">
              <div className="mobile-greeting-text">
                <div className="mobile-greeting-time">{getGreeting()}</div>
                <h2 className="mobile-greeting-name" data-testid="mobile-employee-name">{currentUser.name}!</h2>
                <div className="mobile-greeting-sub">Have a productive day!</div>
              </div>
              <div className="mobile-greeting-avatar-circle">
                {currentUser.avatar ? (
                  <img src={currentUser.avatar} alt={currentUser.name} />
                ) : (
                  <div className="mobile-greeting-avatar-art">
                    <User size={28} color="#0E7490" />
                  </div>
                )}
              </div>
            </div>

            {/* 2. 2x2 Personal KPI Metric Cards (Uniform 3-Tier Layout, Identical Height & Alignment) */}
            <div className="mobile-kpi-grid" data-testid="mobile-personal-kpi-grid">
                {/* 1. Top-Left: Worked Days */}
                <div
                  className="mobile-kpi-card"
                  data-testid="mobile-kpi-present-days"
                  onClick={() => setActiveModule('attendance_log')}
                >
                  <div className="mobile-kpi-top">
                    <div className="mobile-kpi-icon-box green">
                      <CheckCircle2 size={14} color="#16A34A" />
                    </div>
                    <span className="mobile-kpi-label">Worked Days</span>
                  </div>
                  <div className="mobile-kpi-metric-main">
                    <span className="mobile-kpi-value">
                      {isDashboardHydrating ? renderMetricSkeleton('64px') : `${employeeAttendanceStats.workedDays} / ${employeeAttendanceStats.scheduledWorkingDays}`}
                    </span>
                  </div>
                  <div className="mobile-kpi-badge-wrap">
                    <span className="mobile-kpi-trend green">
                      Full: {employeeAttendanceStats.fullPresentDays}
                      {employeeAttendanceStats.halfDays > 0 ? ` · Half: ${employeeAttendanceStats.halfDays}` : ''}
                    </span>
                  </div>
                </div>

                {/* 2. Top-Right: My Shift */}
                <div
                  className="mobile-kpi-card"
                  data-testid="mobile-kpi-shift-timings"
                  onClick={() => setActiveModule('shifts')}
                >
                  <div className="mobile-kpi-top">
                    <div className="mobile-kpi-icon-box amber">
                      <Clock size={14} color="#D97706" />
                    </div>
                    <span className="mobile-kpi-label">My Shift</span>
                  </div>
                  <div className="mobile-kpi-metric-main">
                    <span className="mobile-kpi-value shift">
                      {employeeAttendanceStats.shiftTimes}
                    </span>
                  </div>
                  <div className="mobile-kpi-badge-wrap">
                    <span className="mobile-kpi-trend neutral">{employeeAttendanceStats.shiftName || 'NORMAL SHIFT'}</span>
                  </div>
                </div>

                {/* 3. Bottom-Left: Leave Balance */}
                <div
                  className="mobile-kpi-card"
                  data-testid="mobile-kpi-leave-balance"
                  onClick={() => setActiveModule('leaves')}
                >
                  <div className="mobile-kpi-top">
                    <div className="mobile-kpi-icon-box purple">
                      <CalendarDays size={14} color="#7C3AED" />
                    </div>
                    <span className="mobile-kpi-label">Leave Balance</span>
                  </div>
                  <div className="mobile-kpi-metric-main">
                    <span className="mobile-kpi-value">
                      {isDashboardHydrating ? renderMetricSkeleton('58px') : `${employeeAttendanceStats.remainingLeaves} Days`}
                    </span>
                  </div>
                  <div className="mobile-kpi-badge-wrap">
                    <span className="mobile-kpi-trend purple">{employeeAttendanceStats.adjLeave} Days Taken</span>
                  </div>
                </div>

                {/* 4. Bottom-Right: OT Overtime */}
                <div
                  className="mobile-kpi-card"
                  data-testid="mobile-kpi-overtime"
                  onClick={() => setIsOtDetailsModalOpen(true)}
                >
                  <div className="mobile-kpi-top">
                    <div className="mobile-kpi-icon-box cyan">
                      <Clock size={14} color="#0891B2" />
                    </div>
                    <span className="mobile-kpi-label">Monthly OT</span>
                  </div>
                  <div className="mobile-kpi-metric-main">
                    <span className="mobile-kpi-value">
                      {isDashboardHydrating ? renderMetricSkeleton('52px') : `${employeeOtHours} hrs`}
                    </span>
                  </div>
                  <div className="mobile-kpi-badge-wrap">
                    <span className="mobile-kpi-trend green">{formatCurrency(employeeOtAmount)}</span>
                  </div>
                </div>
              </div>

            {/* 3. Today's Attendance Card (Authoritative Status + Check In / Check Out) */}
            <div className="mobile-attendance-card" data-testid="mobile-today-attendance-card">
              <div
                className="mobile-attendance-header"
                style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
              >
                <span className="mobile-attendance-title">Today's Attendance</span>
                <span
                  data-testid="mobile-today-status"
                  style={{
                    fontSize: '0.74rem',
                    fontWeight: 700,
                    padding: '3px 10px',
                    borderRadius: '9999px',
                    backgroundColor:
                      employeeAttendanceStats.todayStatus === 'Present' ||
                      employeeAttendanceStats.todayStatus === 'Work From Home'
                        ? '#DCFCE7'
                        : employeeAttendanceStats.todayStatus === 'Late' ||
                          employeeAttendanceStats.todayStatus === 'Half Day'
                        ? '#FEF3C7'
                        : '#F1F5F9',
                    color:
                      employeeAttendanceStats.todayStatus === 'Present' ||
                      employeeAttendanceStats.todayStatus === 'Work From Home'
                        ? '#15803D'
                        : employeeAttendanceStats.todayStatus === 'Late' ||
                          employeeAttendanceStats.todayStatus === 'Half Day'
                        ? '#B45309'
                        : '#475569'
                  }}
                >
                  {employeeAttendanceStats.todayStatus}
                </span>
              </div>
              <div className="mobile-attendance-timing-box">
                <div className="mobile-timing-cell">
                  <span className="mobile-timing-label">Check In</span>
                  <div
                    className={`mobile-timing-value ${
                      employeeAttendanceStats.checkInTime === '--:--' ? 'muted' : ''
                    }`}
                    data-testid="mobile-checkin-time"
                  >
                    {employeeAttendanceStats.checkInTime !== '--:--' ? (
                      <span className="timing-dot-active" />
                    ) : (
                      <Clock size={13} color="#94A3B8" />
                    )}
                    <span>{employeeAttendanceStats.checkInTime || '--:--'}</span>
                  </div>
                </div>
                <div className="mobile-timing-divider" />
                <div className="mobile-timing-cell">
                  <span className="mobile-timing-label">Check Out</span>
                  <div
                    className={`mobile-timing-value ${
                      employeeAttendanceStats.checkOutTime === '--:--' ? 'muted' : ''
                    }`}
                    data-testid="mobile-checkout-time"
                  >
                    {employeeAttendanceStats.checkOutTime !== '--:--' ? (
                      <span className="timing-dot-active" />
                    ) : (
                      <Clock size={13} color="#94A3B8" />
                    )}
                    <span>{employeeAttendanceStats.checkOutTime || '--:--'}</span>
                  </div>
                </div>
              </div>
              <button 
                type="button" 
                className="mobile-mark-attendance-btn"
                onClick={() => setActiveModule('face_attendance')}
              >
                <MapPin size={17} />
                <span>Mark Attendance</span>
              </button>
            </div>

            {/* 4. Quick Actions 3x3 Grid (Apple-inspired Minimal Grid, 9 Items) */}
            <div className="mobile-quick-actions-card">
              <div className="mobile-quick-actions-title">Quick Actions</div>
              <div className="mobile-quick-actions-grid">
                {/* Row 1: Task | Claim | Tracking */}
                <button type="button" className="mobile-quick-action-item" onClick={() => setActiveModule('tasks')}>
                  <div className="quick-action-icon-bg blue">
                    <CheckSquare size={20} color="#2563EB" />
                  </div>
                  <span>My Task</span>
                </button>

                <button type="button" className="mobile-quick-action-item" onClick={() => setActiveModule('field_allowance')}>
                  <div className="quick-action-icon-bg yellow">
                    <Receipt size={20} color="#D97706" />
                  </div>
                  <span>Claim</span>
                </button>

                <button type="button" className="mobile-quick-action-item" onClick={() => setActiveModule('tracking')}>
                  <div className="quick-action-icon-bg mint">
                    <Navigation size={20} color="#0E7490" />
                  </div>
                  <span>Tracking</span>
                </button>

                {/* Row 2: Advance Salary | Card Scanner | My Performance */}
                <button type="button" className="mobile-quick-action-item" onClick={() => setActiveModule('advance_salary')}>
                  <div className="quick-action-icon-bg orange">
                    <Wallet size={20} color="#EA580C" />
                  </div>
                  <span>{isAccountsStaff ? 'Advance Salary' : 'My Advance Salary'}</span>
                </button>

                <button type="button" className="mobile-quick-action-item" onClick={() => setActiveModule('customer_data')}>
                  <div className="quick-action-icon-bg purple">
                    <ScanLine size={20} color="#7C3AED" />
                  </div>
                  <span>Card Scanner</span>
                </button>

                <button type="button" className="mobile-quick-action-item" onClick={() => setActiveModule('performance')}>
                  <div className="quick-action-icon-bg cyan">
                    <TrendingUp size={20} color="#0891B2" />
                  </div>
                  <span>My Performance</span>
                </button>

                {/* Row 3: Payslip | WhatsApp CRM | Payment Disbursement (Accounts) or Petty Cash (Custodian) or Shift */}
                <button type="button" className="mobile-quick-action-item" onClick={() => setActiveModule('payroll')}>
                  <div className="quick-action-icon-bg orange">
                    <CreditCard size={20} color="#EA580C" />
                  </div>
                  <span>{isAccountsStaff ? 'My Payslip' : 'Payslip'}</span>
                </button>

                <button type="button" className="mobile-quick-action-item" onClick={() => setActiveModule('whatsapp_crm')}>
                  <div className="quick-action-icon-bg green">
                    <MessageCircle size={20} color="#16A34A" />
                  </div>
                  <span>WhatsApp CRM</span>
                </button>

                {isAccountsStaff ? (
                  <button type="button" className="mobile-quick-action-item" onClick={() => setActiveModule('accounts_payment')}>
                    <div className="quick-action-icon-bg yellow">
                      <Banknote size={20} color="#D97706" />
                    </div>
                    <span>Payment Disbursement</span>
                  </button>
                ) : isCustodian ? (
                  <button type="button" className="mobile-quick-action-item" onClick={() => setActiveModule('petty_cash')}>
                    <div className="quick-action-icon-bg yellow">
                      <Coins size={20} color="#D97706" />
                    </div>
                    <span>Petty Cash</span>
                  </button>
                ) : (
                  <button type="button" className="mobile-quick-action-item" onClick={() => setActiveModule('shifts')}>
                    <div className="quick-action-icon-bg cyan">
                      <Clock size={20} color="#0891B2" />
                    </div>
                    <span>My Shift</span>
                  </button>
                )}
              </div>
            </div>

            {/* 5. Compact Mobile Summary: My Tasks & Celebrations (Matches Desktop Data) */}
            <div className="mobile-quick-actions-card" data-testid="mobile-my-tasks-card">
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  marginBottom: '8px'
                }}
              >
                <span className="mobile-quick-actions-title" style={{ margin: 0 }}>
                  My Tasks ({ownTasks.length})
                </span>
                <button
                  type="button"
                  onClick={() => setActiveModule('tasks')}
                  style={{
                    background: 'none',
                    border: 'none',
                    color: '#0E7490',
                    fontSize: '0.76rem',
                    fontWeight: 700,
                    cursor: 'pointer',
                    padding: 0
                  }}
                >
                  Manage →
                </button>
              </div>
              {ownTasks.length === 0 ? (
                <div style={{ fontSize: '0.8rem', color: '#64748B' }}>No pending tasks assigned to you</div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                  {ownTasks.slice(0, 3).map(t => (
                    <div
                      key={t.id}
                      onClick={() => setActiveModule('tasks')}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        padding: '8px 10px',
                        borderRadius: '10px',
                        border: '1px solid #E2E8F0',
                        backgroundColor: '#F8FAFC',
                        fontSize: '0.8rem',
                        cursor: 'pointer'
                      }}
                    >
                      <span style={{ fontWeight: 700, color: '#0F172A', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {t.title}
                      </span>
                      <span style={{ fontSize: '0.72rem', fontWeight: 600, color: '#D97706', flexShrink: 0, marginLeft: '8px' }}>
                        {formatDateDDMMYYYY(t.dueDate)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : (
          /* CEO & Management Mobile Dashboard (Authoritative Backend Data) */
          <div className="ceo-mobile-dashboard" data-testid="ceo-mobile-dashboard">
            {/* 1. Welcome Greeting */}
            <div className="mobile-greeting-card ceo">
              <div className="mobile-greeting-text">
                <div className="mobile-greeting-time">Welcome back,</div>
                <h2 className="mobile-greeting-name">{currentUser.name}!</h2>
                <div className="mobile-greeting-sub">Here is today's overview.</div>
              </div>
              <div className="mobile-greeting-avatar-circle ceo">
                {currentUser.avatar ? (
                  <img src={currentUser.avatar} alt={currentUser.name} />
                ) : (
                  <div className="mobile-ceo-avatar-badge">
                    <span>{(currentUser.name || 'C').charAt(0).toUpperCase()}</span>
                  </div>
                )}
              </div>
            </div>

            {/* 2. Key Metrics Row / 4-grid */}
            <div className="ceo-mobile-metrics-grid">
              <div className="ceo-metric-card" onClick={() => setSelectedCategory('total')}>
                <span className="ceo-metric-label">Total Staff</span>
                <div className="ceo-metric-val">{isDashboardHydrating ? renderMetricSkeleton('40px') : totalStaff}</div>
                <span className="ceo-metric-trend green">{isDashboardHydrating ? 'Loading…' : `${activeDepartmentsCount} Depts`}</span>
              </div>
              <div className="ceo-metric-card" onClick={() => setSelectedCategory('present')}>
                <span className="ceo-metric-label">Present Today</span>
                <div className="ceo-metric-val" style={{ color: '#059669' }}>{isDashboardHydrating ? renderMetricSkeleton('40px') : presentToday}</div>
                <span className="ceo-metric-trend green">{isDashboardHydrating ? 'Loading…' : `${presentRatePct}% On Duty`}</span>
              </div>
              <div className="ceo-metric-card" onClick={() => setSelectedCategory('absent')}>
                <span className="ceo-metric-label">Absent Today</span>
                <div className="ceo-metric-val" style={{ color: absentToday > 0 ? '#DC2626' : 'inherit' }}>{isDashboardHydrating ? renderMetricSkeleton('40px') : absentToday}</div>
                <span className="ceo-metric-trend red">{isDashboardHydrating ? 'Loading…' : `${absentRatePct}% Absent`}</span>
              </div>
              <div className="ceo-metric-card" onClick={() => setActiveModule('leaves')}>
                <span className="ceo-metric-label">Leave Pending</span>
                <div className="ceo-metric-val" style={{ color: pendingLeaves.length > 0 ? '#7C3AED' : 'inherit' }}>{isDashboardHydrating ? renderMetricSkeleton('32px') : pendingLeaves.length}</div>
                <span className="ceo-metric-trend purple">Pending</span>
              </div>
            </div>

            {/* 3. Pending Approvals Card List */}
            <div className="ceo-mobile-section-card">
              <div className="ceo-mobile-section-header">
                <span className="ceo-mobile-section-title">Pending Approvals</span>
              </div>
              <div className="ceo-approvals-list">
                <div className="ceo-approval-item" onClick={() => setActiveModule('leaves')}>
                  <div className="ceo-approval-left">
                    <div className="ceo-approval-icon-box orange">
                      <CalendarDays size={18} color="#EA580C" />
                    </div>
                    <span className="ceo-approval-name">Leave Requests</span>
                  </div>
                  <div className="ceo-approval-right">
                    <span className="ceo-approval-badge">{pendingLeaves.length}</span>
                    <ChevronRight size={16} color="#94A3B8" />
                  </div>
                </div>

                <div className="ceo-approval-item" onClick={() => setActiveModule('field_allowance')}>
                  <div className="ceo-approval-left">
                    <div className="ceo-approval-icon-box orange">
                      <CreditCard size={18} color="#EA580C" />
                    </div>
                    <span className="ceo-approval-name">Finance &amp; Claims</span>
                  </div>
                  <div className="ceo-approval-right">
                    <span className="ceo-approval-badge">{(expenses || []).filter(e => e.status === 'Pending Manager' || e.status === 'Pending Finance').length}</span>
                    <ChevronRight size={16} color="#94A3B8" />
                  </div>
                </div>

                <div className="ceo-approval-item" onClick={() => setActiveModule('advance_salary')}>
                  <div className="ceo-approval-left">
                    <div className="ceo-approval-icon-box orange">
                      <Banknote size={18} color="#EA580C" />
                    </div>
                    <span className="ceo-approval-name">Advance Salary</span>
                  </div>
                  <div className="ceo-approval-right">
                    <span className="ceo-approval-badge">{(loanRecords || []).filter(l => l.status === 'Pending').length}</span>
                    <ChevronRight size={16} color="#94A3B8" />
                  </div>
                </div>

                <div className="ceo-approval-item" onClick={() => setActiveModule('petty_cash')}>
                  <div className="ceo-approval-left">
                    <div className="ceo-approval-icon-box orange">
                      <Wallet size={18} color="#EA580C" />
                    </div>
                    <span className="ceo-approval-name">Petty Cash</span>
                  </div>
                  <div className="ceo-approval-right">
                    <span className="ceo-approval-badge">{pendingPettyCashCount}</span>
                    <ChevronRight size={16} color="#94A3B8" />
                  </div>
                </div>
              </div>
            </div>

            {/* 4. Quick Reports 2x2 Grid */}
            <div className="ceo-mobile-section-card">
              <div className="ceo-mobile-section-header">
                <span className="ceo-mobile-section-title">Quick Reports</span>
              </div>
              <div className="ceo-reports-grid">
                <div className="ceo-report-tile" onClick={() => setActiveModule('reports')}>
                  <div className="ceo-report-icon-box cyan">
                    <CalendarCheck size={18} color="#0891B2" />
                  </div>
                  <span className="ceo-report-name">Attendance Report</span>
                </div>

                <div className="ceo-report-tile" onClick={() => setActiveModule('payroll')}>
                  <div className="ceo-report-icon-box teal">
                    <CreditCard size={18} color="#0E7490" />
                  </div>
                  <span className="ceo-report-name">Payroll Summary</span>
                </div>

                <div className="ceo-report-tile" onClick={() => setActiveModule('tasks')}>
                  <div className="ceo-report-icon-box amber">
                    <CheckSquare size={18} color="#D97706" />
                  </div>
                  <span className="ceo-report-name">Tasks</span>
                </div>

                <div className="ceo-report-tile" onClick={() => setActiveModule('tracking')}>
                  <div className="ceo-report-icon-box green">
                    <MapPin size={18} color="#16A34A" />
                  </div>
                  <span className="ceo-report-name">Tracking</span>
                </div>

                <div className="ceo-report-tile" onClick={() => setActiveModule('customer_data')}>
                  <div className="ceo-report-icon-box purple">
                    <ScanLine size={18} color="#7C3AED" />
                  </div>
                  <span className="ceo-report-name">Card Scanner</span>
                </div>

                <div className="ceo-report-tile" onClick={() => setActiveModule('whatsapp_crm')}>
                  <div className="ceo-report-icon-box green">
                    <MessageCircle size={18} color="#16A34A" />
                  </div>
                  <span className="ceo-report-name">WhatsApp CRM</span>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* ============================================================
          DESKTOP DASHBOARD VIEW (Visible on Desktop >= 769px)
          HR Control Room & Unchanged Employee/Accounts Dashboard
          ============================================================ */}
      <div
        className={isHR ? 'dashboard-desktop-view hr-dashboard-desktop-view' : 'dashboard-desktop-view'}
        data-testid={isHR ? 'hr-dashboard-view' : 'employee-dashboard-view'}
      >
        {/* Welcome Banner Card (ControlRoom Style) */}
        <div className="welcome-banner-card">
        <div>
          <h1 className="welcome-banner-title">Welcome back, {currentUser.name}!</h1>
          <p className="welcome-banner-subtitle">
            Here is your workforce output overview, attendance progress & shift efficiency metrics for today.
          </p>
        </div>
        <div className="welcome-banner-actions" style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          {!isEmployee && (
            <>
              <button 
                type="button" 
                className="att-filter-btn"
                onClick={() => setShowFilterModal(true)}
                title="Filter Attendance"
                aria-label="Filter Attendance"
                style={{ 
                  borderRadius: '12px', 
                  width: activeFilterCount > 0 ? 'auto' : '40px',
                  height: '40px',
                  padding: activeFilterCount > 0 ? '0 10px' : 0, 
                  fontSize: '0.84rem', 
                  fontWeight: 600, 
                  display: 'inline-flex', 
                  alignItems: 'center', 
                  justifyContent: 'center',
                  gap: '6px',
                  border: activeFilterCount > 0 ? '1.5px solid #0E7490' : '1px solid #E2E8F0',
                  backgroundColor: activeFilterCount > 0 ? '#ECFEFF' : '#FFFFFF',
                  color: activeFilterCount > 0 ? '#0E7490' : '#475569',
                  cursor: 'pointer',
                  boxShadow: '0 1px 2px rgba(0, 0, 0, 0.04)',
                  transition: 'all 0.15s ease'
                }}
              >
                <Filter size={17} color={activeFilterCount > 0 ? '#0E7490' : '#475569'} />
                {activeFilterCount > 0 && (
                  <span className="att-filter-btn-badge">{activeFilterCount}</span>
                )}
              </button>
              <button 
                type="button"
                className="btn btn-secondary" 
                onClick={() => setActiveModule('attendance')}
                title="View Attendance Reports"
                aria-label="View Reports"
                style={{ 
                  display: 'inline-flex', 
                  alignItems: 'center', 
                  justifyContent: 'center',
                  width: '40px',
                  height: '40px',
                  padding: 0,
                  borderRadius: '12px', 
                  fontWeight: 600, 
                  border: '1px solid #E2E8F0',
                  backgroundColor: '#FFFFFF',
                  color: '#475569',
                  cursor: 'pointer',
                  boxShadow: '0 1px 2px rgba(0, 0, 0, 0.04)',
                  transition: 'all 0.15s ease'
                }}
              >
                <TrendingUp size={17} />
              </button>
            </>
          )}
          {!isCEO && !isHR && (
            <button 
              type="button"
              className="btn btn-primary" 
              onClick={() => setActiveModule('face_attendance')}
              style={{ 
                display: 'flex', 
                alignItems: 'center', 
                gap: '8px', 
                borderRadius: '12px', 
                padding: '9px 18px', 
                fontWeight: 700, 
                fontSize: '0.84rem', 
                backgroundColor: '#0E7490', 
                borderColor: '#0E7490',
                boxShadow: '0 2px 8px rgba(14, 116, 144, 0.2)'
              }}
            >
              <UserCheck size={16} strokeWidth={2.5} /> <span>Face Scan</span>
            </button>
          )}
        </div>
      </div>

      {/* Active Filter Chips Bar */}
      {activeFilterCount > 0 && !isEmployee && (
        <div className="card" style={{ padding: '10px 16px', marginBottom: '20px', borderRadius: '12px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', fontSize: '0.82rem' }}>
            <span style={{ fontWeight: 700, color: '#475569' }}>Active Filters ({activeFilterCount}):</span>
            {(filterReports.branches || []).map(branch => (
              <span key={branch} className="badge badge-info" style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                Branch: {branch}
                <X 
                  size={12} 
                  style={{ cursor: 'pointer' }} 
                  onClick={() => setFilterReports(prev => ({ ...prev, branches: prev.branches.filter(b => b !== branch) }))} 
                />
              </span>
            ))}
            {(filterReports.departments || []).map(dept => (
              <span key={dept} className="badge badge-primary" style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                Dept: {dept}
                <X 
                  size={12} 
                  style={{ cursor: 'pointer' }} 
                  onClick={() => setFilterReports(prev => ({ ...prev, departments: prev.departments.filter(d => d !== dept) }))} 
                />
              </span>
            ))}
            {selectedBranchDepts.map(({ branch, dept }) => (
              <span key={`${branch}-${dept}`} className="badge badge-info" style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                {branch}: {dept}
                <X 
                  size={12} 
                  style={{ cursor: 'pointer' }} 
                  onClick={() => {
                    const currentBranchDepts = (filterReports.branchDepartments || {})[branch] || [];
                    const updated = currentBranchDepts.filter(d => d !== dept);
                    const newBranchDepts = { ...(filterReports.branchDepartments || {}) };
                    if (updated.length === 0) delete newBranchDepts[branch];
                    else newBranchDepts[branch] = updated;
                    setFilterReports(prev => ({ ...prev, branchDepartments: newBranchDepts }));
                  }} 
                />
              </span>
            ))}
            {filterReports.shifts.map(shift => (
              <span key={shift} className="badge badge-warning" style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                {shift}
                <X 
                  size={12} 
                  style={{ cursor: 'pointer' }} 
                  onClick={() => setFilterReports(prev => ({ ...prev, shifts: prev.shifts.filter(s => s !== shift) }))} 
                />
              </span>
            ))}
            {filterReports.employmentTypes.map(empType => (
              <span key={empType} className="badge badge-secondary" style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                {empType}
                <X 
                  size={12} 
                  style={{ cursor: 'pointer' }} 
                  onClick={() => setFilterReports(prev => ({ ...prev, employmentTypes: prev.employmentTypes.filter(t => t !== empType) }))} 
                />
              </span>
            ))}
            {filterReports.modesOfWork.map(mode => (
              <span key={mode} className="badge badge-success" style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                {mode.split(' ')[0]}
                <X 
                  size={12} 
                  style={{ cursor: 'pointer' }} 
                  onClick={() => setFilterReports(prev => ({ ...prev, modesOfWork: prev.modesOfWork.filter(m => m !== mode) }))} 
                />
              </span>
            ))}
            <button 
              onClick={() => setFilterReports(initialFilterReportsState)}
              style={{ fontSize: '0.78rem', color: '#0891b2', fontWeight: 600, textDecoration: 'underline', background: 'none', border: 'none', cursor: 'pointer' }}
            >
              Reset All
            </button>
          </div>
        </div>
      )}

      {/* Top 5 KPI Cards: Unified Metric Card Layout matching AdvanceSalary */}
      <div 
        className="kpi-grid compact"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(5, minmax(0, 1fr))',
          gap: '10px',
          marginBottom: '16px'
        }}
      >
        {isEmployee ? (
          <>
            {/* 1. Today's Attendance Status */}
            <div 
              className="kpi-card compact"
              data-testid="desktop-kpi-today-status"
              onClick={() => setActiveModule('face_attendance')}
              style={{ cursor: 'pointer' }}
            >
              <div className="kpi-card-header">
                <span>TODAY'S STATUS</span>
                <UserCheck size={15} color="#059669" />
              </div>
              <div className="kpi-card-body">
                <div className="kpi-value" data-testid="desktop-today-status" style={{ color: '#059669' }}>
                  {isDashboardHydrating ? renderMetricSkeleton('84px') : employeeAttendanceStats.todayStatus}
                </div>
                <div className="kpi-caption" style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
                  <span className="kpi-trend-badge green" data-testid="desktop-checkin-time">
                    {isDashboardHydrating ? 'Loading…' : `In: ${employeeAttendanceStats.checkInTime}`}
                  </span>
                  <span data-testid="desktop-checkout-time">
                    {isDashboardHydrating
                      ? ''
                      : employeeAttendanceStats.checkOutTime !== '--:--'
                      ? `Out: ${employeeAttendanceStats.checkOutTime}`
                      : employeeAttendanceStats.checkInTime !== '--:--'
                      ? 'Face Verified'
                      : 'Out: --:--'}
                  </span>
                </div>
              </div>
            </div>

            {/* 2. Monthly Overtime (Replaced Monthly Attendance % card) */}
            <div 
              className="kpi-card compact"
              data-testid="desktop-kpi-monthly-ot"
              onClick={() => setIsOtDetailsModalOpen(true)}
              style={{ cursor: 'pointer' }}
            >
              <div className="kpi-card-header">
                <span>MONTHLY OT</span>
                <Clock size={15} color="#0891B2" />
              </div>
              <div className="kpi-card-body">
                <div className="kpi-value" style={{ color: '#0E7490' }}>
                  {isDashboardHydrating ? renderMetricSkeleton('64px') : (
                    <>
                      {employeeOtHours} <span style={{ fontSize: '0.85rem', fontWeight: 600, color: '#64748B' }}>hrs</span>
                    </>
                  )}
                </div>
                <div className="kpi-caption" style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
                  <span className="kpi-trend-badge green" style={{ border: 'none' }}>{isDashboardHydrating ? 'Loading…' : formatCurrency(employeeOtAmount)}</span>
                  <span>{employeeAttendanceStats.monthLabel}</span>
                </div>
              </div>
            </div>

            {/* 3. Worked Days */}
            <div 
              className="kpi-card compact"
              data-testid="desktop-kpi-present-days"
              onClick={() => setActiveModule('attendance_log')}
              style={{ cursor: 'pointer' }}
              title={`Full Present Days: ${employeeAttendanceStats.fullPresentDays} | Half Day: ${employeeAttendanceStats.halfDays} | Paid Leave: ${employeeAttendanceStats.paidLeaveDays} | Holidays: ${employeeAttendanceStats.holidaysCount} | Paid Days: ${employeeAttendanceStats.paidDays}/${employeeAttendanceStats.calendarDaysElapsed}`}
            >
              <div className="kpi-card-header">
                <span>WORKED DAYS</span>
                <CheckCircle2 size={15} color="#10B981" />
              </div>
              <div className="kpi-card-body">
                <div className="kpi-value" style={{ color: '#0F172A' }}>
                  {isDashboardHydrating ? renderMetricSkeleton('68px') : (
                    <>
                      {employeeAttendanceStats.workedDays} <span style={{ fontSize: '0.85rem', fontWeight: 600, color: '#64748B' }}>/ {employeeAttendanceStats.scheduledWorkingDays}</span>
                    </>
                  )}
                </div>
                <div className="kpi-caption" style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
                  <span className="kpi-trend-badge green" style={{ border: 'none' }}>
                    {isDashboardHydrating ? 'Loading…' : (
                      <>
                        Full: {employeeAttendanceStats.fullPresentDays}
                        {employeeAttendanceStats.halfDays > 0 ? ` · Half: ${employeeAttendanceStats.halfDays}` : ''}
                      </>
                    )}
                  </span>
                  {!isDashboardHydrating && <span>Paid: {employeeAttendanceStats.paidDays}/{employeeAttendanceStats.calendarDaysElapsed}</span>}
                </div>
              </div>
            </div>

            {/* 4. My Rostered Shift */}
            <div 
              className="kpi-card compact"
              data-testid="desktop-kpi-shift-timings"
              onClick={() => setActiveModule('shifts')}
              style={{ cursor: 'pointer' }}
            >
              <div className="kpi-card-header">
                <span>MY SHIFT TIMINGS</span>
                <Clock size={15} color="#F59E0B" />
              </div>
              <div className="kpi-card-body">
                <div className="kpi-value" style={{ fontSize: '1.14rem', color: '#B45309', whiteSpace: 'nowrap' }}>
                  {isDashboardHydrating ? renderMetricSkeleton('92px') : employeeAttendanceStats.shiftTimes}
                </div>
                <div className="kpi-caption" style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
                  <span className="kpi-trend-badge amber">{isDashboardHydrating ? 'Loading…' : employeeAttendanceStats.shiftName}</span>
                  <span>9h Regular</span>
                </div>
              </div>
            </div>

            {/* 5. Available Leave Balance */}
            <div 
              className="kpi-card compact"
              data-testid="desktop-kpi-leave-balance"
              onClick={() => setActiveModule('leaves')}
              style={{ cursor: 'pointer' }}
              title={employeeAttendanceStats.leaveBalances?.filter(b => b.isPaid).map(b => `${b.name}: ${b.remainingDays} left of ${b.annualQuota}d`).join(' | ') || 'Leave Balance'}
            >
              <div className="kpi-card-header">
                <span>LEAVE BALANCE</span>
                <CalendarDays size={15} color="#8B5CF6" />
              </div>
              <div className="kpi-card-body">
                <div className="kpi-value" style={{ color: '#7C3AED' }}>
                  {isDashboardHydrating ? renderMetricSkeleton('68px') : (
                    <>
                      {employeeAttendanceStats.remainingLeaves} <span style={{ fontSize: '0.85rem', fontWeight: 600, color: '#64748B' }}>Days</span>
                    </>
                  )}
                </div>
                <div className="kpi-caption" style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
                  <span className="kpi-trend-badge purple">{isDashboardHydrating ? 'Loading…' : `${employeeAttendanceStats.adjLeave} Days Taken`}</span>
                  {!isDashboardHydrating && <span>Annual ({employeeAttendanceStats.remainingLeaves} of {employeeAttendanceStats.annualQuota || 14}d)</span>}
                </div>
              </div>
            </div>
          </>
        ) : (
          <>
            {/* 1. Total Staff */}
            <div 
              className="kpi-card compact"
              onClick={() => setSelectedCategory('total')}
            >
              <div className="kpi-card-header">
                <span>TOTAL STAFF</span>
                <Users size={15} color="#64748B" />
              </div>
              <div className="kpi-card-body">
                <div className="kpi-value">{isDashboardHydrating ? renderMetricSkeleton('44px') : totalStaff}</div>
                <div className="kpi-caption" style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
                  <span className="kpi-trend-badge green">{isDashboardHydrating ? 'Syncing' : 'Active'}</span>
                  <span>{isDashboardHydrating ? 'Loading…' : `${activeDepartmentsCount} Active Depts`}</span>
                </div>
              </div>
            </div>

            {/* 2. Present Today */}
            <div 
              className="kpi-card compact"
              onClick={() => setSelectedCategory('present')}
            >
              <div className="kpi-card-header">
                <span>PRESENT TODAY</span>
                <UserCheck size={15} color="#059669" />
              </div>
              <div className="kpi-card-body">
                <div className="kpi-value" style={{ color: '#059669' }}>{isDashboardHydrating ? renderMetricSkeleton('44px') : presentToday}</div>
                <div className="kpi-caption" style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
                  <span className="kpi-trend-badge green">{isDashboardHydrating ? '—' : `${presentRatePct}%`}</span>
                  <span>Active On Duty</span>
                </div>
              </div>
            </div>

            {/* 3. Absent Today */}
            <div 
              className="kpi-card compact"
              onClick={() => setSelectedCategory('absent')}
            >
              <div className="kpi-card-header">
                <span>ABSENT TODAY</span>
                <UserX size={15} color="#DC2626" />
              </div>
              <div className="kpi-card-body">
                <div className="kpi-value" style={{ color: absentToday > 0 ? '#DC2626' : 'inherit' }}>
                  {isDashboardHydrating ? renderMetricSkeleton('44px') : absentToday}
                </div>
                <div className="kpi-caption" style={{ display: 'flex', alignItems: 'center', gap: '5px', flexWrap: 'wrap' }}>
                  <span className="kpi-trend-badge red">{isDashboardHydrating ? '—' : `${absentRatePct}%`}</span>
                  <span>Unplanned Leave</span>
                </div>
              </div>
            </div>

            {/* 4. Early Punch Out */}
            <div 
              className="kpi-card compact"
              onClick={() => setSelectedCategory('early')}
            >
              <div className="kpi-card-header">
                <span>EARLY PUNCH OUT</span>
                <LogOut size={15} color="#D97706" />
              </div>
              <div className="kpi-card-body">
                <div className="kpi-value" style={{ color: earlyClockOut > 0 ? '#B45309' : 'inherit' }}>
                  {isDashboardHydrating ? renderMetricSkeleton('40px') : earlyClockOut}
                </div>
                <div className="kpi-caption" style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
                  <span className="kpi-trend-badge amber">Left Early</span>
                  <span>Before Shift End</span>
                </div>
              </div>
            </div>

            {/* 5. Missed Punch */}
            <div 
              className="kpi-card compact"
              onClick={() => setSelectedCategory('missed')}
            >
              <div className="kpi-card-header">
                <span>MISSED PUNCH</span>
                <Clock size={15} color="#8B5CF6" />
              </div>
              <div className="kpi-card-body">
                <div className="kpi-value" style={{ color: missClockOut > 0 ? '#7C3AED' : 'inherit' }}>
                  {isDashboardHydrating ? renderMetricSkeleton('40px') : missClockOut}
                </div>
                <div className="kpi-caption" style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
                  <span className="kpi-trend-badge purple">Pending</span>
                  <span>No Evening Punch</span>
                </div>
              </div>
            </div>
          </>
        )}
      </div>

      {/* Second Row Widgets (ControlRoom Uniform Grid: Same Size All Boxes) */}
      <div className={isHR ? 'dashboard-widget-grid hr-dashboard-widget-grid' : 'dashboard-widget-grid'}>
        {/* 1. Today's Attendance Donut Card (Employee view shows own Monthly Attendance Chart) */}
        {isEmployee ? (
          <EmployeeMonthlyAttendanceCard
            onOpenAttendance={() => setActiveModule('face_attendance')}
            onOpenLeaves={() => setActiveModule('leaves')}
          />
        ) : (
          <TodayAttendanceCard
            total={totalAttendanceCount}
            present={donutPresent}
            absent={donutAbsent}
            leave={donutLeave}
            late={donutLate}
            onSelectCategory={(cat) => setSelectedCategory(cat)}
            onOpenLeaves={() => setActiveModule('leaves')}
          />
        )}

        {/* 2. Employee: My Leave & Time-Off Hub vs Admin: Pending Leave Approvals */}
        {isEmployee ? (
          <div className="dashboard-widget-card">
            <div className="dashboard-widget-header">
              <h3 
                className="dashboard-widget-title"
                style={{ cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '8px' }}
                onClick={() => setActiveModule('leaves')}
              >
                <CalendarDays size={16} color="#0891B2" />
                <span>UPCOMING HOLIDAYS</span>
              </h3>
            </div>

            <div 
              className="dashboard-widget-body"
              style={{
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
                height: '100%',
                padding: '0'
              }}
            >
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', flex: 1, overflowY: 'auto' }}>
                {upcomingHolidaysList.length === 0 ? (
                  <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '8px', padding: '16px', color: '#64748B' }}>
                    <Calendar size={32} color="#CBD5E1" />
                    <p style={{ fontSize: '0.84rem', margin: 0, fontWeight: 500 }}>No upcoming holidays scheduled</p>
                  </div>
                ) : (
                  upcomingHolidaysList.map((h, idx) => {
                    const { day, month, weekday, typeLabel, countdownText } = formatHolidayInfo(h);
                    return (
                      <div 
                        key={`${h.id}-${idx}`}
                        onClick={() => setActiveModule('leaves')}
                        style={{ 
                          display: 'flex', 
                          alignItems: 'center', 
                          gap: '11px', 
                          padding: '8px 12px', 
                          background: idx === 0 
                            ? 'linear-gradient(135deg, #ECFEFF 0%, #F0FDFA 50%, #FFFFFF 100%)' 
                            : '#F8FAFC', 
                          border: idx === 0 ? '1.5px solid #CFFAFE' : '1px solid #E2E8F0', 
                          borderRadius: '12px',
                          boxShadow: idx === 0 ? '0 2px 6px rgba(14, 116, 144, 0.05)' : 'none',
                          cursor: 'pointer',
                          transition: 'all 0.15s ease'
                        }}
                        title="Click to view full Holiday & Leave Calendar"
                      >
                        {/* Modern Calendar Date Tile */}
                        <div style={{
                          width: '42px',
                          height: '44px',
                          borderRadius: '8px',
                          overflow: 'hidden',
                          boxShadow: '0 2px 4px rgba(14, 116, 144, 0.12)',
                          border: '1px solid #BAE6FD',
                          background: '#FFFFFF',
                          display: 'flex',
                          flexDirection: 'column',
                          alignItems: 'center',
                          flexShrink: 0
                        }}>
                          <div style={{
                            width: '100%',
                            background: 'linear-gradient(135deg, #0E7490, #0891B2)',
                            color: '#FFFFFF',
                            fontSize: '0.60rem',
                            fontWeight: 800,
                            textAlign: 'center',
                            padding: '2px 0',
                            letterSpacing: '0.06em'
                          }}>
                            {month}
                          </div>
                          <div style={{
                            flex: 1,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            fontSize: '1.05rem',
                            fontWeight: 800,
                            color: '#0F172A',
                            lineHeight: 1
                          }}>
                            {day}
                          </div>
                        </div>

                        {/* Content Details */}
                        <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0 }}>

                          <div style={{ 
                            fontSize: '0.82rem', 
                            fontWeight: 800, 
                            color: '#0F172A', 
                            marginTop: '2px',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap'
                          }}>
                            {h.name}
                          </div>

                          <div style={{ 
                            fontSize: '0.68rem', 
                            color: '#64748B', 
                            display: 'flex', 
                            alignItems: 'center', 
                            gap: '6px', 
                            marginTop: '1px',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap'
                          }}>
                            <span>{weekday}</span>
                            <span>•</span>
                            <span style={{ color: '#0E7490', fontWeight: 600 }}>{typeLabel}</span>
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>
        ) : (
          /* Admin / CEO: Pending Leave Approvals */
          <div className="dashboard-widget-card">
            <div className="dashboard-widget-header">
              <h3 className="dashboard-widget-title">
                <Calendar size={18} />
                <span>Pending Leaves ({pendingLeaves.length})</span>
              </h3>
              <button 
                className="dashboard-widget-link"
                onClick={() => setActiveModule('leaves')}
              >
                Manage →
              </button>
            </div>

            <div className="dashboard-widget-body">
              {pendingLeaves.length === 0 ? (
                <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '8px', padding: '16px' }}>
                  <Calendar size={30} color="#94A3B8" />
                  <p style={{ fontSize: '0.84rem', color: '#64748B', margin: 0, fontWeight: 500 }}>
                    No pending leave approvals
                  </p>
                  <button 
                    className="btn btn-secondary btn-sm"
                    style={{ fontSize: '0.78rem', padding: '4px 12px', marginTop: '4px' }}
                    onClick={() => setActiveModule('leaves')}
                  >
                    Leave Management →
                  </button>
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                  {pendingLeaves.map((l, idx) => (
                    <div 
                      key={`${l.id}-${idx}`} 
                      onClick={() => setActiveModule('leaves')}
                      style={{
                        padding: '10px 12px',
                        borderRadius: '10px',
                        backgroundColor: '#F8FAFC',
                        border: '1px solid #E2E8F0',
                        transition: 'all 0.15s ease',
                        cursor: 'pointer'
                      }}
                      title="Click to open in Leave Management"
                      onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = '#F1F5F9')}
                      onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = '#F8FAFC')}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
                        <span 
                          style={{ 
                            fontWeight: 700, 
                            fontSize: '0.86rem', 
                            color: '#0E7490'
                          }}
                        >
                          {l.employeeName}
                        </span>
                        <span style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          fontSize: '0.68rem',
                          fontWeight: 700,
                          padding: '1px 8px',
                          borderRadius: '999px',
                          backgroundColor: '#EFF6FF',
                          color: '#1E40AF',
                          lineHeight: 1.3
                        }}>
                          {l.leaveType}
                        </span>
                      </div>
                      <p 
                        style={{ fontSize: '0.75rem', color: '#64748B', margin: '0 0 6px 0' }}
                      >
                        {formatDateDDMMYYYY(l.startDate)} to {formatDateDDMMYYYY(l.endDate)} ({l.daysCount} {l.daysCount === 1 ? 'day' : 'days'})
                      </p>
                      {canApproveLeave ? (
                        <div style={{ display: 'flex', gap: '6px', justifyContent: 'flex-end', marginTop: '6px' }}>
                          <button 
                            className="btn btn-success btn-sm" 
                            style={{ width: '28px', height: '24px', minWidth: '28px', padding: 0, borderRadius: '6px', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
                            onClick={(e) => {
                              e.stopPropagation();
                              approveLeave(l.id, `${currentUser.name} (${currentUser.role})`);
                            }}
                            title="Approve"
                            aria-label="Approve"
                          >
                            <CheckCircle2 size={14} />
                          </button>
                          <button 
                            className="btn btn-danger btn-sm" 
                            style={{ width: '28px', height: '24px', minWidth: '28px', padding: 0, borderRadius: '6px', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
                            onClick={(e) => {
                              e.stopPropagation();
                              rejectLeave(l.id, `${currentUser.name} (${currentUser.role})`);
                            }}
                            title="Reject"
                            aria-label="Reject"
                          >
                            <XCircle size={14} />
                          </button>
                        </div>
                      ) : (
                        <span style={{
                          fontSize: '0.72rem',
                          fontWeight: 700,
                          display: 'block',
                          textAlign: 'center',
                          padding: '3px 8px',
                          borderRadius: '999px',
                          backgroundColor: '#EFF6FF',
                          color: '#1E40AF'
                        }}>
                          Awaiting HR Approval
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* 3. Tasks: Tasks Due Soon (HR / CEO) vs My Tasks (Employee / Accounts) */}
        <div className="dashboard-widget-card">
          <div className="dashboard-widget-header">
            <h3 
              className="dashboard-widget-title"
              style={{ cursor: 'pointer' }}
              onClick={() => setActiveModule('tasks')}
              title={showOrgTasks ? "Click to view all tasks" : "Click to view your assigned tasks"}
            >
              <CheckSquare size={16} color="#0891B2" />
              <span>{showOrgTasks ? `Tasks Due Soon (${dueTasks.length})` : `My Tasks (${ownTasks.length})`}</span>
            </h3>
            <button 
              className="dashboard-widget-link"
              onClick={() => setActiveModule('tasks')}
            >
              Manage →
            </button>
          </div>

          <div className="dashboard-widget-body">
            {displayedTasks.length === 0 ? (
              <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '8px', padding: '16px' }}>
                <CheckSquare size={30} color="#94A3B8" />
                <p style={{ fontSize: '0.84rem', color: '#64748B', margin: 0, fontWeight: 500 }}>
                  {showOrgTasks ? 'No upcoming tasks due' : 'No pending tasks assigned to you'}
                </p>
                <button 
                  className="btn btn-secondary btn-sm"
                  style={{ fontSize: '0.78rem', padding: '4px 12px', marginTop: '4px' }}
                  onClick={() => setActiveModule('tasks')}
                >
                  {showOrgTasks ? 'Go to Tasks →' : 'Go to My Tasks →'}
                </button>
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {displayedTasks.map((t, idx) => (
                  <div
                    key={`${t.id}-${idx}`}
                    onClick={isHR ? () => setActiveModule('tasks') : undefined}
                    style={{
                    padding: '10px 12px',
                    borderRadius: '10px',
                    border: '1px solid #E2E8F0',
                    backgroundColor: '#FFFFFF',
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'center',
                    gap: '6px',
                    minHeight: '64px',
                    boxSizing: 'border-box',
                    cursor: isHR ? 'pointer' : 'default',
                    transition: 'all 0.15s ease'
                  }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', minWidth: 0 }}>
                      <span 
                        style={{ 
                          fontWeight: 700, 
                          fontSize: '0.84rem', 
                          color: '#0B1A2D',
                          whiteSpace: 'nowrap',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          minWidth: 0,
                          flex: 1
                        }}
                        title={t.title}
                      >
                        {t.title}
                      </span>
                      <span 
                        className={`priority-pill ${t.priority.toLowerCase()}`} 
                        style={{ fontSize: '0.68rem', padding: '1px 7px', flexShrink: 0, whiteSpace: 'nowrap' }}
                      >
                        {t.priority}
                      </span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', fontSize: '0.74rem', color: '#64748B', minWidth: 0 }}>
                      <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0, flex: 1 }}>
                        {showOrgTasks ? `Assigned: ${t.assignedEmployeeName}` : `Assigned by: ${t.assignedBy || 'Management'}`}
                      </span>
                      <span style={{ fontWeight: 600, color: '#D97706', whiteSpace: 'nowrap', flexShrink: 0 }}>
                        Due: {formatDateDDMMYYYY(t.dueDate)}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* 4. Celebrations */}
        <div className="dashboard-widget-card">
          <div className="dashboard-widget-header">
            <h3 className="dashboard-widget-title">
              <Gift size={16} color="#D97706" />
              <span>Celebrations</span>
            </h3>
            <span className="dashboard-widget-badge" style={{ color: '#D97706', backgroundColor: '#FEF3C7', borderColor: '#FDE68A' }}>
              {celebrations.length} This Week
            </span>
          </div>

          <div className="dashboard-widget-body">
            {celebrations.length === 0 ? (
              <div style={{ textAlign: 'center', padding: '36px 16px', color: '#64748B', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '100%' }}>
                <Gift size={32} color="#CBD5E1" style={{ marginBottom: '10px' }} />
                <div style={{ fontWeight: 600, fontSize: '0.88rem', color: '#475569' }}>No celebrations this week</div>
                <div style={{ fontSize: '0.75rem', color: '#94A3B8', marginTop: '4px' }}>Upcoming birthdays and work anniversaries will appear here.</div>
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                {celebrations.map((c: { id: string; name: string; type: 'Birthday' | 'Anniversary'; label: string }) => (
                  <div
                    key={c.id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '12px',
                      padding: '12px',
                      backgroundColor: c.type === 'Birthday' ? '#FEF3C7' : '#EEF2FF',
                      border: `1px solid ${c.type === 'Birthday' ? '#FDE68A' : '#E0E7FF'}`,
                      borderRadius: '10px'
                    }}
                  >
                    {c.type === 'Birthday' ? <Gift size={22} color="#D97706" /> : <Award size={22} color="#4338CA" />}
                    <div>
                      <div style={{ fontWeight: 700, fontSize: '0.86rem', color: c.type === 'Birthday' ? '#92400E' : '#3730A3' }}>{c.name}</div>
                      <div style={{ fontSize: '0.75rem', color: c.type === 'Birthday' ? '#B45309' : '#4338CA' }}>{c.label}</div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
      </div>

      {/* FILTER REPORTS MODAL */}
      <FilterReportsModal
        isOpen={showFilterModal}
        onClose={() => setShowFilterModal(false)}
        currentFilters={filterReports}
        onApply={(newFilters) => setFilterReports(newFilters)}
        onReset={() => setFilterReports(initialFilterReportsState)}
      />

      {/* FULL-PAGE EMPLOYEE PROFILE FOCUSED ON LEAVE HISTORY */}
      {profileModalEmployee && (() => {
        const liveEmp = employees.find(e => (e.id && (e.id === profileModalEmployee.id || e.id === profileModalEmployee.employeeId)) || (e.employeeId && (e.employeeId === profileModalEmployee.employeeId || e.employeeId === profileModalEmployee.id))) || profileModalEmployee;
        return (
          <React.Suspense fallback={null}>
            <EmployeeProfile
              key={liveEmp.id || liveEmp.employeeId}
              employee={liveEmp}
              onClose={() => setProfileModalEmployee(null)}
              onUpdate={(updatedEmp) => setProfileModalEmployee(updatedEmp)}
              initialTab="leave"
            />
          </React.Suspense>
        );
      })()}

      {/* ATTENDANCE CATEGORY FULL MODAL (TOTAL, ABSENT, PRESENT, EARLY, MISSED) */}
      {selectedCategory && (
        <React.Suspense fallback={null}>
          <AttendanceCategoryModal
            category={selectedCategory}
            onClose={() => setSelectedCategory(null)}
            onSelectEmployee={(emp) => {
              setSelectedCategory(null);
              setProfileModalEmployee(emp);
            }}
            employees={filteredEmployees}
            attendanceRecords={filteredAttendance}
            leaveRequests={leaveRequests}
            shifts={shifts}
            weeklySchedules={weeklySchedules}
            holidayPolicies={holidayPolicies}
            fieldAssignments={fieldAssignments}
            currentUser={currentUser}
          />
        </React.Suspense>
      )}

      {/* DAILY OVERTIME (OT HRS & AMOUNT) MODAL (DESKTOP & MOBILE) */}
      {isOtDetailsModalOpen && (
        <div
          data-testid="monthly-ot-details-modal"
          onClick={() => setIsOtDetailsModalOpen(false)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 9999,
            backgroundColor: 'rgba(15, 23, 42, 0.48)',
            backdropFilter: 'blur(3px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '12px'
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: '100%',
              maxWidth: '780px',
              maxHeight: '88vh',
              backgroundColor: '#FFFFFF',
              borderRadius: '20px',
              border: '1px solid #E2E8F0',
              boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.12)',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden'
            }}
          >
            {/* Header */}
            <div style={{
              padding: '14px 18px',
              borderBottom: '1px solid #E2E8F0',
              backgroundColor: '#F8FAFC',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '10px'
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <div style={{
                  width: '36px',
                  height: '36px',
                  borderRadius: '10px',
                  backgroundColor: '#ECFEFF',
                  color: '#0E7490',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0
                }}>
                  <Clock size={18} />
                </div>
                <div>
                  <h3 style={{ margin: 0, fontSize: '0.98rem', fontWeight: 800, color: '#0F172A' }}>
                    Daily Overtime (OT Hrs & Amount) — {employeeAttendanceStats.monthLabel}
                  </h3>
                  <div style={{ fontSize: '0.74rem', color: '#64748B', fontWeight: 600 }}>
                    {currentUser.name} ({currentUser.employeeId}) • {currentUser.department || 'General'}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsOtDetailsModalOpen(false)}
                aria-label="Close modal"
                style={{
                  width: '32px',
                  height: '32px',
                  borderRadius: '8px',
                  border: 'none',
                  backgroundColor: 'transparent',
                  color: '#64748B',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center'
                }}
              >
                <X size={18} />
              </button>
            </div>

            {/* Summary Strip */}
            <div style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(3, 1fr)',
              gap: '8px',
              padding: '12px 18px 0'
            }}>
              <div style={{ backgroundColor: '#F8FAFC', padding: '8px 10px', borderRadius: '10px', border: '1px solid #E2E8F0', textAlign: 'center' }}>
                <div style={{ fontSize: '0.64rem', fontWeight: 700, color: '#64748B', textTransform: 'uppercase' }}>Working Hrs</div>
                <div style={{ fontSize: '0.92rem', fontWeight: 800, color: '#0F172A' }}>{employeeMonthlyOtReport.totalShiftWorkHours} hrs</div>
              </div>
              <div style={{ backgroundColor: '#ECFEFF', padding: '8px 10px', borderRadius: '10px', border: '1px solid #A5F3FC', textAlign: 'center' }}>
                <div style={{ fontSize: '0.64rem', fontWeight: 700, color: '#0E7490', textTransform: 'uppercase' }}>Total OT Hrs</div>
                <div style={{ fontSize: '0.92rem', fontWeight: 800, color: '#0E7490' }}>{employeeOtHours} hrs</div>
              </div>
              <div style={{ backgroundColor: '#F0FDF4', padding: '8px 10px', borderRadius: '10px', border: '1px solid #BBF7D0', textAlign: 'center' }}>
                <div style={{ fontSize: '0.64rem', fontWeight: 700, color: '#15803D', textTransform: 'uppercase' }}>OT Amount</div>
                <div style={{ fontSize: '0.92rem', fontWeight: 800, color: '#15803D' }}>{formatCurrency(employeeOtAmount)}</div>
              </div>
            </div>

            {/* Daily Table Body */}
            <div style={{ flex: 1, overflowY: 'auto', padding: '14px 18px 18px' }}>
              {employeeMonthlyOtReport.rows.length === 0 ? (
                <div style={{
                  padding: '32px 16px',
                  textAlign: 'center',
                  backgroundColor: '#F8FAFC',
                  borderRadius: '12px',
                  border: '1px dashed #CBD5E1',
                  color: '#64748B',
                  fontSize: '0.84rem',
                  fontWeight: 600
                }}>
                  No attendance or overtime records found for {employeeAttendanceStats.monthLabel}.
                </div>
              ) : (
                <div style={{ overflowX: 'auto', border: '1px solid #E2E8F0', borderRadius: '12px' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.78rem' }}>
                    <thead>
                      <tr style={{ backgroundColor: '#F8FAFC', borderBottom: '1px solid #E2E8F0', textAlign: 'left' }}>
                        <th style={{ padding: '9px 12px', fontWeight: 800, color: '#475569', fontSize: '0.7rem', letterSpacing: '0.04em' }}>DATE</th>
                        <th style={{ padding: '9px 12px', fontWeight: 800, color: '#475569', fontSize: '0.7rem', letterSpacing: '0.04em' }}>SHIFT TIME</th>
                        <th style={{ padding: '9px 12px', fontWeight: 800, color: '#475569', fontSize: '0.7rem', letterSpacing: '0.04em', textAlign: 'right' }}>SHIFT WORK HRS</th>
                        <th style={{ padding: '9px 12px', fontWeight: 800, color: '#0E7490', fontSize: '0.7rem', letterSpacing: '0.04em', textAlign: 'right' }}>OT HRS</th>
                        <th style={{ padding: '9px 12px', fontWeight: 800, color: '#0E7490', fontSize: '0.7rem', letterSpacing: '0.04em', textAlign: 'right' }}>OT AMOUNT</th>
                      </tr>
                    </thead>
                    <tbody>
                      {employeeMonthlyOtReport.rows.map((row) => (
                        <tr key={row.id} style={{ borderBottom: '1px solid #F1F5F9' }}>
                          <td style={{ padding: '9px 12px', fontWeight: 700, color: '#0F172A', whiteSpace: 'nowrap' }}>
                            {formatDateDDMMYYYY(row.date)}
                          </td>
                          <td style={{ padding: '9px 12px', color: '#334155' }}>
                            <div style={{ fontWeight: 600 }}>{row.shiftTime}</div>
                            <div style={{ fontSize: '0.68rem', color: '#64748B' }}>{row.punchTimeDisplay}</div>
                          </td>
                          <td style={{ padding: '9px 12px', textAlign: 'right', fontWeight: 700, color: '#0F172A', whiteSpace: 'nowrap' }}>
                            {formatHoursAndMinutes(row.shiftWorkHrs)}
                          </td>
                          <td style={{ padding: '9px 12px', textAlign: 'right', fontWeight: 700, color: row.otHrs > 0 ? '#0E7490' : '#94A3B8', whiteSpace: 'nowrap' }}>
                            {row.otHrs > 0 ? formatHoursAndMinutes(row.otHrs) : '0h 00m'}
                          </td>
                          <td style={{ padding: '9px 12px', textAlign: 'right', fontWeight: 800, color: row.otAmount > 0 ? '#15803D' : '#94A3B8', whiteSpace: 'nowrap' }}>
                            {formatCurrency(row.otAmount)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr style={{ backgroundColor: '#ECFEFF', borderTop: '2px solid #A5F3FC' }}>
                        <td colSpan={3} style={{ padding: '10px 12px', fontWeight: 800, color: '#0E7490', fontSize: '0.74rem' }}>
                          TOTAL OT HOURS: {formatHoursAndMinutes(employeeOtHours)}
                        </td>
                        <td colSpan={2} style={{ padding: '10px 12px', textAlign: 'right', fontWeight: 800, color: '#0E7490', fontSize: '0.8rem' }}>
                          TOTAL OT AMOUNT: {formatCurrency(employeeOtAmount)}
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
});
