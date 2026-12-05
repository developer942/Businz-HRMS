import React, { useState, useMemo, useDeferredValue, useEffect, useRef } from 'react';
import { useHRMS } from '../../context/HRMSContext';
import { CreditCard, IndianRupee, CheckCircle2, FileText, Download, X, Edit3, ShieldAlert, ShieldCheck, Printer, RefreshCw, Eye, Search, Send } from 'lucide-react';
import { PayrollRecord, Employee } from '../../types/hrms';
import { isOwnerOrCEO } from '../../data/hrmsInitialData';
import { SalaryComponentConfig } from '../../types/settings';
import { toNum, formatCurrency } from '../../utils/numbers';
import { downloadElementAsPDF, downloadElementAsDirectPdf, downloadPayslipAsWord, printElement, downloadCSV, downloadExcel, downloadPDF } from '../../utils/exportUtils';
import { formatDateDDMMYYYY } from '../../utils/dateUtils';
import { ExportDropdown } from '../common/ExportDropdown';
import { CalendarMonthYearFilter } from '../common/CalendarMonthYearFilter';
import { StandardFloatingActionBar } from '../common/StandardFloatingActionBar';
import { StandardTablePagination } from '../common/StandardTablePagination';
import { getMonthInfo } from '../../utils/monthUtils';
import {
  AuthorizedSignatory,
  CompanyFooter,
  CompanyHeader,
  DynamicAmountTable,
  AmountLine,
  EmployeeDetailsGrid,
  NetPaySection,
  buildCompanyDocumentProfile,
  mapPayrollLines
} from '../documents/CompanyDocumentParts';
import {
  resolveEmployeeWithPf,
  isComponentEligible,
  getCalendarDaysInMonth,
  resolvePayrollSalaryDivisor,
  formatPayslipOvertimeForViewer,
  resolveMonthNumber,
  calculateCalendarDayPayrollAttendance
} from '../../services/policyEngine';
import { EmployeeSalaryEligibilityContext } from '../../types/settings';
import {
  buildEmployeeMonthlyAttendanceOtReport,
  formatHoursAndMinutes
} from '../../services/attendanceCalculationEngine';
import type { XlsxColumnFormat, XlsxHorizontalAlign } from '../../utils/exportUtils';
import { Clock } from 'lucide-react';

export const PayrollManagement: React.FC = () => {
  const {
    payrollRecords,
    processPayrollBatch,
    recalculatePayrollBatch,
    updatePayrollRecordAdvanceDeduction,
    sendPayrollRecordsToAccounts,
    markPayrollRecordsPaid,
    setActiveModule,
    employees,
    currentUser,
    hasPermission,
    businessSettings,
    masterAttendancePolicies,
    masterLeavePolicies,
    activeLoanPolicy,
    loanPolicies,
    loanRecords,
    payrollSettingsConfig,
    companyInfo,
    companyBranches,
    departments,
    overtimeRequests,
    overtimePolicy,
    departmentOtPolicies,
    employeeOtPolicies,
    shifts,
    attendanceRecords,
    leaveRequests,
    holidayPolicies,
    weeklySchedules,
    sandwichPolicies
  } = useHRMS();

  const [selectedPayslip, setSelectedPayslip] = useState<PayrollRecord | null>(null);
  const [previewRecord, setPreviewRecord] = useState<PayrollRecord | null>(null);
  const [isDownloadingPdf, setIsDownloadingPdf] = useState<boolean>(false);
  const [isDownloadingWord, setIsDownloadingWord] = useState<boolean>(false);
  const [isExportingExcel, setIsExportingExcel] = useState<boolean>(false);

  // Multi-row selection state
  const [selectedPayslipIds, setSelectedPayslipIds] = useState<string[]>([]);

  // Advance Salary / Loan Recovery ("Others") Editing State
  const [editingAdvance, setEditingAdvance] = useState<{ recordId: string; employeeName: string; currentAmount: number } | null>(null);
  const [advanceInputVal, setAdvanceInputVal] = useState<number>(0);

  // Pagination state (Standardized to [5, 10] per design system)
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(10);
  const documentProfile = useMemo(
    () => buildCompanyDocumentProfile(companyInfo, businessSettings, companyBranches),
    [companyInfo, businessSettings, companyBranches]
  );

  // Define strict approval authority: CEO, Super Admin, HR Manager, HR Admin
  const isApprovalAuthority =
    ['CEO', 'Super Admin', 'HR Manager', 'HR Admin'].includes(currentUser.role) ||
    (currentUser as any).designation?.toLowerCase().includes('ceo') ||
    (currentUser as any).designation?.toLowerCase().includes('managing director');

  // Define Accounts Department users: Finance Manager or Accounts/Finance department/designation
  const isAccountsUser =
    currentUser.role === 'Finance Manager' ||
    (currentUser.department && (currentUser.department.toLowerCase().includes('accounts') || currentUser.department.toLowerCase().includes('finance'))) ||
    (currentUser.designation && (currentUser.designation.toLowerCase().includes('account') || currentUser.designation.toLowerCase().includes('finance')));

  // CEO / Managing Director (CEO login uses 'Super Admin')
  const isCEOUser =
    currentUser.role === 'CEO' ||
    currentUser.role === 'Super Admin' ||
    (currentUser as any).designation?.toLowerCase().includes('ceo') ||
    (currentUser as any).designation?.toLowerCase().includes('managing director');

  const isEmployeeRole = currentUser.role === 'Employee' && !isAccountsUser && !isCEOUser && !isApprovalAuthority;
  const isPrivilegedViewer = isApprovalAuthority && !isAccountsUser;
  const canProcessPayroll = isApprovalAuthority && !isAccountsUser;

  // Full payroll register: Visible to CEO/Super Admin, Accounts team, and HR/Approval Authority
  const canViewAllPayroll = isCEOUser || isAccountsUser || isApprovalAuthority;
  // Sending payroll to Accounts for payment distribution is available to HR / CEO / Accounts
  const canMarkPaid = isCEOUser || isApprovalAuthority || isAccountsUser;

  const myEmployeeId = (currentUser.employeeId || '').trim().toLowerCase();
  const currentMonthInfo = useMemo(() => getMonthInfo(), []);

  const ALL_MONTH_NAMES = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'
  ];

  const availableYears = useMemo(() => {
    const yearSet = new Set<number>([2024, 2025, 2026, 2027, currentMonthInfo.year]);
    payrollRecords.forEach(r => {
      if (r.year && !isNaN(Number(r.year))) {
        yearSet.add(Number(r.year));
      }
    });
    return Array.from(yearSet).sort((a, b) => b - a);
  }, [payrollRecords, currentMonthInfo.year]);

  const [selectedMonth, setSelectedMonth] = useState<string>(() => currentMonthInfo.monthLong);
  const [selectedYear, setSelectedYear] = useState<number>(() => currentMonthInfo.year);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const [isMobileViewport, setIsMobileViewport] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth <= 1024 : false
  );
  const [isProcessingBatch, setIsProcessingBatch] = useState<boolean>(false);
  const [isAutoSyncingBatch, setIsAutoSyncingBatch] = useState<boolean>(false);
  const [isMarkingPaid, setIsMarkingPaid] = useState<boolean>(false);
  const batchActionLockRef = useRef<boolean>(false);
  const lastAutoSyncedSigRef = useRef<string>('');
  const markPaidLockRef = useRef<boolean>(false);
  const savingAdvanceLockRef = useRef<boolean>(false);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(max-width: 1024px)');
    const onChange = (e: MediaQueryListEvent) => setIsMobileViewport(e.matches);
    setIsMobileViewport(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const employeeByKeyMap = useMemo(() => {
    const map = new Map<string, Employee>();
    for (const e of employees) {
      if (e.employeeId) map.set(e.employeeId, e);
      if (e.id) map.set(e.id, e);
    }
    return map;
  }, [employees]);

  const deptByKeyMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const d of departments) {
      if (d.id) map.set(d.id, d.name);
      if (d.name) map.set(d.name.toLowerCase(), d.name);
      if (d.code) map.set(d.code.toLowerCase(), d.name);
    }
    return map;
  }, [departments]);

  const approvedOtByEmpKeyMap = useMemo(() => {
    const map = new Map<string, typeof overtimeRequests>();
    for (const ot of overtimeRequests || []) {
      if (ot.status !== 'Approved' && (ot.status as string) !== 'Partially Approved' && ot.status !== 'Paid') continue;
      if (!ot.employeeId) continue;
      const arr = map.get(ot.employeeId);
      if (arr) arr.push(ot);
      else map.set(ot.employeeId, [ot]);
    }
    return map;
  }, [overtimeRequests]);

  const activeBatch = useMemo(() => {
    return {
      month: selectedMonth,
      year: selectedYear,
      label: `${selectedMonth} ${selectedYear}`
    };
  }, [selectedMonth, selectedYear]);

  const activeMonthName = activeBatch.month;
  const activeYear = activeBatch.year;

  const batchCalendarDays = useMemo(
    () => getCalendarDaysInMonth(activeMonthName, activeYear),
    [activeMonthName, activeYear]
  );

  const batchSalaryDivisor = useMemo(
    () =>
      resolvePayrollSalaryDivisor({
        month: activeMonthName,
        year: activeYear,
        divisorMode: payrollSettingsConfig?.salaryDivisorMode || overtimePolicy?.divisorMode || 'FIXED_DAYS',
        fixedDivisorDays: payrollSettingsConfig?.standardWorkingDaysPerMonth || overtimePolicy?.customDivisorDays || 26
      }),
    [activeMonthName, activeYear, payrollSettingsConfig, overtimePolicy]
  );

  const resolveDepartmentName = (rawDept?: string, emp?: Employee): string => {
    const candidate = rawDept || emp?.department || emp?.departmentId;
    if (!candidate) return 'General';
    const matchedName = deptByKeyMap.get(candidate) || deptByKeyMap.get(String(candidate).toLowerCase());
    if (matchedName) return matchedName;
    if (emp?.department && !emp.department.includes('-')) return emp.department;
    if (candidate.toLowerCase() === '2fa75c7b-6333-4535-b3a7-ea3f6dee1cec' || candidate.toLowerCase().includes('hr')) return 'HR';
    if (candidate.length >= 32 && candidate.includes('-')) return 'General';
    return String(candidate);
  };

  const getEmployeeForPayroll = (p: PayrollRecord) => employeeByKeyMap.get(p.employeeId);

  const getEmployeeApprovedOt = (p: PayrollRecord) => {
    const recHours = toNum(p.overtimeHours || 0);
    const recAmount = toNum(p.overtimeAmount || 0);
    const recRate = toNum(p.overtimeRate || 0);
    if (recHours > 0 || recAmount > 0) {
      return {
        hours: recHours,
        amount: recAmount,
        rate: recRate || (recHours > 0 ? Math.round((recAmount / recHours) * 100) / 100 : 0)
      };
    }

    const emp = employeeByKeyMap.get(p.employeeId);
    const targetMonthNum = resolveMonthNumber(p.month || activeMonthName);
    const targetYear = Number(p.year || activeYear);
    const monthPrefix = `${targetYear}-${String(targetMonthNum).padStart(2, '0')}`;
    const targetPayrollMonthLabel = `${p.month || activeMonthName} ${targetYear}`.toLowerCase();

    const seenDates = new Set<string>();
    let totalMinutes = 0;
    let totalAmount = 0;
    let lastRate = 0;

    const candidateOts: typeof overtimeRequests = [];
    const seenOtObjs = new Set<any>();
    const addKeyOts = (key?: string) => {
      if (!key) return;
      const list = approvedOtByEmpKeyMap.get(key);
      if (!list) return;
      for (const item of list) {
        if (!seenOtObjs.has(item)) {
          seenOtObjs.add(item);
          candidateOts.push(item);
        }
      }
    };
    addKeyOts(p.employeeId);
    if (emp?.id) addKeyOts(emp.id);
    if (emp?.employeeId) addKeyOts(emp.employeeId);

    candidateOts.forEach(ot => {
      const isCurrentMonthDate = (ot.date || '').startsWith(monthPrefix) && !ot.isBackdatedArrear;
      const arrearMonthLabel = (
        ot.targetPayrollMonth && ot.targetPayrollYear
          ? `${ot.targetPayrollMonth} ${ot.targetPayrollYear}`
          : (ot as any).payrollMonth || ''
      ).trim().toLowerCase();
      const isTargetedArrear =
        Boolean(ot.isBackdatedArrear) &&
        arrearMonthLabel === targetPayrollMonthLabel;
      if (!isCurrentMonthDate && !isTargetedArrear) return;

      const dedupKey = `${p.employeeId}__${ot.date}`;
      if (seenDates.has(dedupKey)) return;
      seenDates.add(dedupKey);

      const rawHrs = toNum(ot.approvedOtHours ?? (ot as any).approvedHours ?? ot.otHours ?? (ot as any).requestedHours ?? 0);
      const mins =
        typeof ot.approvedOtMinutes === 'number' && ot.approvedOtMinutes > 0
          ? Math.round(ot.approvedOtMinutes)
          : Math.round(rawHrs * 60);
      const amt = toNum(ot.otAmount ?? (ot as any).calculatedAmount ?? 0);
      totalMinutes += mins;
      totalAmount += amt;
      const rateVal = toNum(ot.hourlyRate ?? (ot as any).appliedRatePerHour ?? 0);
      if (rateVal > 0) {
        lastRate = rateVal;
      }
    });

    const totalHours = Math.round(((totalMinutes / 60) + Number.EPSILON) * 100) / 100;
    totalAmount = Math.round((totalAmount + Number.EPSILON) * 100) / 100;
    return {
      hours: totalHours,
      minutes: totalMinutes,
      amount: totalAmount,
      rate: lastRate || (totalMinutes > 0 ? Math.round((totalAmount / (totalMinutes / 60)) * 100) / 100 : 0)
    };
  };

  const visibleRecords = useMemo(() => {
    // 1. Role-based visibility
    let records = canViewAllPayroll
      ? payrollRecords
      : payrollRecords.filter(p => {
        const recEmpId = (p.employeeId || '').trim().toLowerCase();
        if (myEmployeeId) return recEmpId === myEmployeeId;
        return (p.employeeName || '').trim().toLowerCase() === (currentUser.name || '').trim().toLowerCase();
      });

    // Exclude CEO / Owner records and Inactive staff from payroll registers and payouts
    records = records.filter(p => {
      const emp = employeeByKeyMap.get(p.employeeId);
      if (!emp) return false;
      if (isOwnerOrCEO(emp)) return false;
      if (emp.status && String(emp.status).trim().toLowerCase() !== 'active') return false;
      const desig = (p.designation || emp.designation || '').toUpperCase();
      const dept = (p.department || emp.department || '').toUpperCase();
      const empId = (p.employeeId || emp.employeeId || '').toUpperCase();
      const empName = (p.employeeName || `${emp.firstName} ${emp.lastName}`).toLowerCase();
      if (empId === 'VRM-001' || empId === 'EMP-000') return false;
      if (desig === 'CEO' || dept === 'CEO' || desig.includes('CHIEF EXECUTIVE') || desig.includes('OWNER') || desig.includes('MANAGING DIRECTOR')) return false;
      if (empName.includes('velmurugan')) return false;
      return true;
    });

    // 2. Filter to active batch month and year
    if (activeBatch) {
      records = records.filter(p => {
        const m = (p.month || '').trim().toLowerCase();
        const y = Number(p.year);
        return m === activeBatch.month.toLowerCase() && (!y || y === activeBatch.year);
      });
    }

    // 3. STRICT DEDUPLICATION: within this batch, ensure each employee appears only ONCE!
    const dedupedMap = new Map<string, PayrollRecord>();
    for (const p of records) {
      const empKey = (p.employeeId || p.id).trim().toLowerCase();
      if (!dedupedMap.has(empKey)) {
        dedupedMap.set(empKey, p);
      } else {
        const existing = dedupedMap.get(empKey)!;
        // Keep the one with non-zero net salary or newer id
        if ((toNum(p.netSalary) > 0 && toNum(existing.netSalary) === 0) || String(p.id) > String(existing.id)) {
          dedupedMap.set(empKey, p);
        }
      }
    }

    let dedupedList = Array.from(dedupedMap.values());

    // 4. Filter by search query (Name, Employee ID, Department, Designation, Status) using deferred value
    if (deferredSearchQuery.trim()) {
      const q = deferredSearchQuery.toLowerCase().trim();
      dedupedList = dedupedList.filter(p => {
        const emp = employeeByKeyMap.get(p.employeeId);
        const deptName = resolveDepartmentName(p.department, emp).toLowerCase();
        const empName = String(p.employeeName || '').toLowerCase();
        const fullName = `${emp?.firstName || ''} ${emp?.lastName || ''}`.trim().toLowerCase();
        const empId = String(p.employeeId || emp?.employeeId || '').toLowerCase();
        const desig = String(p.designation || emp?.designation || '').toLowerCase();
        const st = String(p.status || '').toLowerCase();
        return (
          empName.includes(q) ||
          fullName.includes(q) ||
          empId.includes(q) ||
          deptName.includes(q) ||
          desig.includes(q) ||
          st.includes(q)
        );
      });
    }

    return dedupedList;
  }, [payrollRecords, canViewAllPayroll, myEmployeeId, currentUser.name, activeBatch, deferredSearchQuery, employeeByKeyMap, deptByKeyMap]);

  const unpaidVisibleIds = visibleRecords
    .filter(p => p.status !== 'Paid' && p.status !== 'Sent to Accounts')
    .map(p => p.id);
  const sentToAccountsCount = visibleRecords.filter(p => p.status === 'Sent to Accounts').length;
  const selectedUnpaidIds = selectedPayslipIds.filter(id => unpaidVisibleIds.includes(id));

  const handleProcessPayroll = async () => {
    if (batchActionLockRef.current || isProcessingBatch || isAutoSyncingBatch) return;
    batchActionLockRef.current = true;
    setIsProcessingBatch(true);
    try {
      await processPayrollBatch(activeMonthName, activeYear);
    } finally {
      batchActionLockRef.current = false;
      setIsProcessingBatch(false);
    }
  };

  // Automatic silent payroll sync whenever attendance, leaves, or OT change for the selected unpaid batch
  const activeMonthNum = resolveMonthNumber(activeMonthName);
  const activeMonthPrefix = `${activeYear}-${String(activeMonthNum).padStart(2, '0')}`;
  const unpaidBatchCount = useMemo(
    () =>
      payrollRecords.filter(
        p =>
          String(p.month || '').toLowerCase() === activeMonthName.toLowerCase() &&
          Number(p.year) === activeYear &&
          p.status !== 'Paid' &&
          p.status !== 'Sent to Accounts' &&
          !p.isLocked
      ).length,
    [payrollRecords, activeMonthName, activeYear]
  );

  const hasFlaggedNeedsRecalc = useMemo(
    () =>
      payrollRecords.some(
        p =>
          String(p.month || '').toLowerCase() === activeMonthName.toLowerCase() &&
          Number(p.year) === activeYear &&
          p.status !== 'Paid' &&
          p.status !== 'Sent to Accounts' &&
          Boolean((p as any).needsRecalculation)
      ),
    [payrollRecords, activeMonthName, activeYear]
  );

  const payrollAutoSyncSignature = useMemo(() => {
    const attSig = (attendanceRecords || [])
      .filter(a => String(a.date || a.shiftDate || '').startsWith(activeMonthPrefix))
      .map(a => `${a.employeeId}|${a.date || a.shiftDate}|${a.status}|${a.checkIn || ''}|${a.checkOut || ''}|${a.workingHours || 0}|${a.method || ''}`)
      .sort()
      .join(';');
    const leaveSig = (leaveRequests || [])
      .filter(l => String(l.startDate || '').startsWith(activeMonthPrefix) || String(l.endDate || '').startsWith(activeMonthPrefix))
      .map(l => `${l.employeeId}|${l.startDate}|${l.endDate}|${l.status}|${l.leaveType}`)
      .sort()
      .join(';');
    const otSig = (overtimeRequests || [])
      .filter(o => String((o as any).date || (o as any).otDate || '').startsWith(activeMonthPrefix))
      .map(o => `${o.employeeId}|${(o as any).date || (o as any).otDate}|${o.status}|${(o as any).approvedHours ?? (o as any).requestedHours ?? 0}`)
      .sort()
      .join(';');
    return `${activeMonthPrefix}::att=${attSig}::lv=${leaveSig}::ot=${otSig}`;
  }, [attendanceRecords, leaveRequests, overtimeRequests, activeMonthPrefix]);

  useEffect(() => {
    if (!canProcessPayroll || unpaidBatchCount === 0) return;
    const needsSync = hasFlaggedNeedsRecalc || (lastAutoSyncedSigRef.current !== '' && lastAutoSyncedSigRef.current !== payrollAutoSyncSignature);
    if (!needsSync) {
      lastAutoSyncedSigRef.current = payrollAutoSyncSignature;
      return;
    }

    const timer = window.setTimeout(async () => {
      if (batchActionLockRef.current || isProcessingBatch) return;
      batchActionLockRef.current = true;
      setIsAutoSyncingBatch(true);
      lastAutoSyncedSigRef.current = payrollAutoSyncSignature;
      try {
        await recalculatePayrollBatch(activeMonthName, activeYear, false, true);
      } finally {
        batchActionLockRef.current = false;
        setIsAutoSyncingBatch(false);
      }
    }, 250);

    return () => window.clearTimeout(timer);
  }, [canProcessPayroll, unpaidBatchCount, hasFlaggedNeedsRecalc, payrollAutoSyncSignature, activeMonthName, activeYear, isProcessingBatch, recalculatePayrollBatch]);

  const formatPayrollCompHeader = (comp: SalaryComponentConfig): string => {
    const rawName = String(comp.name || '').trim();
    const lower = rawName.toLowerCase();
    let shortLabel = rawName;
    if (lower.includes('basic')) shortLabel = 'Basic';
    else if (lower.includes('house rent') || lower === 'hra') shortLabel = 'HRA';
    else if (lower.includes('dearness') || lower === 'da') shortLabel = 'DA';
    else if (lower.includes('conveyance')) shortLabel = 'Conveyance';
    else if (rawName === rawName.toUpperCase()) {
      shortLabel = rawName.replace(/\w\S*/g, w => w[0].toUpperCase() + w.slice(1).toLowerCase());
    }
    return comp.calculationMethod === 'PERCENTAGE' ? `${shortLabel} (${comp.defaultValue}%)` : shortLabel;
  };

  const getEmployeeInitials = (name?: string): string => {
    const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) return 'EM';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
  };

  const paidVisibleCount = visibleRecords.filter(p => p.status === 'Paid').length;

  const handleMarkPaid = (ids: string[]) => {
    if (!canMarkPaid || ids.length === 0 || markPaidLockRef.current) return;
    markPaidLockRef.current = true;
    setIsMarkingPaid(true);
    try {
      // Forward salary records to Accounts Payment Disbursement queue (only Accounts distributes the amount)
      sendPayrollRecordsToAccounts(ids);
      setSelectedPayslipIds(prev => prev.filter(id => !ids.includes(id)));
    } finally {
      window.setTimeout(() => {
        markPaidLockRef.current = false;
        setIsMarkingPaid(false);
      }, 600);
    }
  };

  const totalEntries = visibleRecords.length;
  const startIndex = (currentPage - 1) * pageSize;
  const paginatedRecords = visibleRecords.slice(startIndex, startIndex + pageSize);
  const displayedRecords = (isEmployeeRole || isMobileViewport) ? visibleRecords : paginatedRecords;

  const totalPayout = visibleRecords.reduce((acc, curr) => acc + toNum(curr.netSalary), 0);
  const totalStaffIncluded = new Set(
    visibleRecords.map(record => record.employeeId || record.id).filter(Boolean)
  ).size;
  const processedCount = visibleRecords.filter(p => p.status === 'Processed' || p.status === 'Paid').length;
  const totalBatchOtStats = useMemo(() => {
    return visibleRecords.reduce(
      (acc, rec) => {
        const ot = getEmployeeApprovedOt(rec);
        acc.hours = Math.round((acc.hours + ot.hours) * 100) / 100;
        acc.amount += ot.amount;
        if (ot.hours > 0 || ot.amount > 0) acc.employeesCount += 1;
        return acc;
      },
      { hours: 0, amount: 0, employeesCount: 0 }
    );
  }, [visibleRecords, overtimeRequests]);

  const handleTogglePayslip = (id: string) => {
    setSelectedPayslipIds(prev =>
      prev.includes(id) ? prev.filter(pId => pId !== id) : [...prev, id]
    );
  };

  const handleToggleSelectAll = () => {
    if (paginatedRecords.length > 0 && paginatedRecords.every(p => selectedPayslipIds.includes(p.id))) {
      setSelectedPayslipIds(prev => prev.filter(id => !paginatedRecords.some(p => p.id === id)));
    } else {
      const pageIds = paginatedRecords.map(p => p.id);
      setSelectedPayslipIds(prev => Array.from(new Set([...prev, ...pageIds])));
    }
  };

  const openAdvanceModal = (p: PayrollRecord) => {
    setEditingAdvance({
      recordId: p.id,
      employeeName: p.employeeName,
      currentAmount: toNum(p.advanceDeduction || 0)
    });
    setAdvanceInputVal(toNum(p.advanceDeduction || 0));
  };

  const handleSaveAdvanceDeduction = () => {
    if (!editingAdvance || savingAdvanceLockRef.current) return;
    savingAdvanceLockRef.current = true;
    try {
      updatePayrollRecordAdvanceDeduction(editingAdvance.recordId, advanceInputVal);
      if (selectedPayslip && selectedPayslip.id === editingAdvance.recordId) {
        setSelectedPayslip(prev => prev ? { ...prev, advanceDeduction: advanceInputVal } : null);
      }
      setEditingAdvance(null);
    } finally {
      window.setTimeout(() => { savingAdvanceLockRef.current = false; }, 400);
    }
  };

  // Active Policy visibility flags
  const activeAttPolicy = masterAttendancePolicies.find(p => p.status === 'Active');
  const activeLeavePolicy = masterLeavePolicies.find(p => p.status === 'Active');
  const activeLoanPol = activeLoanPolicy || loanPolicies.find(p => p.status === 'Active');
  const isAttGeneric = activeAttPolicy ? activeAttPolicy.deductionVisibility === 'GENERIC' : true;
  const isLeaveGeneric = activeLeavePolicy ? activeLeavePolicy.deductionVisibility === 'GENERIC' : true;
  const isLoanGeneric = activeLoanPol ? activeLoanPol.payslipVisibility === 'GENERIC' : true;

  // Dynamic Salary Components from Payroll Settings
  const activeEarnings = useMemo(() => {
    return (payrollSettingsConfig?.components || []).filter(c => c.active && c.type === 'EARNING');
  }, [payrollSettingsConfig]);

  const activeDeductions = useMemo(() => {
    return (payrollSettingsConfig?.components || []).filter(c => c.active && c.type === 'DEDUCTION');
  }, [payrollSettingsConfig]);

  // Evaluates a salary component's dynamic value for an employee payroll record
  const getComponentValue = (comp: SalaryComponentConfig, p: PayrollRecord, emp?: Employee): number => {
    // Component must be active and employee must be eligible
    if (!comp.active) return 0;

    const basic = toNum(p.basicSalary);
    const basicComp = activeEarnings.find(c => c.code === 'BASIC' || c.name.toLowerCase().includes('basic'));
    const basicPercent = (basicComp?.calculationMethod === 'PERCENTAGE' && basicComp.defaultValue > 0) ? basicComp.defaultValue : 40;
    const ctc = emp?.salaryDetails?.monthlyCtc || (basicPercent > 0 ? Math.round(basic / (basicPercent / 100)) : basic);

    const eligibilityCtx: EmployeeSalaryEligibilityContext = {
      id: emp?.id || p.employeeId,
      employeeId: emp?.employeeId || p.employeeId,
      monthlyCtc: ctc,
      basicSalary: basic,
      grossSalary: toNum(p.grossSalary) || ctc,
      withPf: p.withPf !== undefined ? p.withPf : (emp ? resolveEmployeeWithPf(emp) : true),
    };

    if (!isComponentEligible(comp, eligibilityCtx)) {
      return 0;
    }

    const code = (comp.code || '').toUpperCase().trim();

    if (Array.isArray(p.earningsBreakdown) && p.earningsBreakdown.length > 0) {
      const matchedLine = p.earningsBreakdown.find(
        e => e.name.trim().toLowerCase() === comp.name.trim().toLowerCase()
      );
      if (matchedLine) return toNum(matchedLine.amount);
    }

    // Direct matches if available on PayrollRecord
    if (code === 'BASIC') {
      return basic;
    }
    if (code === 'DA' && p.da !== undefined) {
      return toNum(p.da);
    }
    if (code === 'HRA' && p.hra !== undefined) {
      return toNum(p.hra);
    }
    if ((code === 'CONV' || code === 'CONVEYANCE') && p.conveyance !== undefined) {
      return toNum(p.conveyance);
    }

    // Check employee allowances object if present
    if (emp && emp.allowances) {
      const custom = (emp.allowances as any)[comp.code.toLowerCase()] ?? (emp.allowances as any)[comp.code];
      if (custom !== undefined && custom !== null && toNum(custom) > 0) {
        return toNum(custom);
      }
    }

    // Calculate dynamically based on component calculationMethod
    if (comp.calculationMethod === 'PERCENTAGE') {
      const basicComp = activeEarnings.find(c => c.code === 'BASIC' || c.name.toLowerCase().includes('basic'));
      const basicPercent = (basicComp?.calculationMethod === 'PERCENTAGE' && basicComp.defaultValue > 0) ? basicComp.defaultValue : 40;
      const ctc = emp?.salaryDetails?.monthlyCtc || (basicPercent > 0 ? Math.round(basic / (basicPercent / 100)) : basic);
      const base = comp.percentageBase === 'BASIC' ? basic : ctc;
      return Math.round((base * (comp.defaultValue || 0)) / 100);
    }

    if (comp.calculationMethod === 'FIXED_AMOUNT') {
      return toNum(comp.defaultValue || 0);
    }

    return 0;
  };

  // Dynamic salary formula banner text
  const salaryFormulaText = useMemo(() => {
    if (activeEarnings.length === 0) {
      return 'Salary Formula: Basic Salary + Allowances (Custom components can be configured in Settings → Payroll Settings)';
    }
    const parts = activeEarnings.map(c => {
      if (c.calculationMethod === 'PERCENTAGE') {
        return `${c.name} (${c.defaultValue}%)`;
      }
      if (c.calculationMethod === 'FIXED_AMOUNT') {
        return `${c.name} (${formatCurrency(c.defaultValue)})`;
      }
      return c.name;
    });
    const totalPercent = activeEarnings
      .filter(c => c.calculationMethod === 'PERCENTAGE' && (c.percentageBase === 'CTC' || !c.percentageBase))
      .reduce((sum, c) => sum + c.defaultValue, 0);
    return `Salary Formula: ${parts.join(' + ')}${totalPercent > 0 ? ` = ${totalPercent}% CTC` : ''}`;
  }, [activeEarnings]);

  const formatPayrollMonth = (p: PayrollRecord) => {
    const rawMonth = String(p.month || '').trim();
    if (/^\d{4}-\d{2}/.test(rawMonth)) {
      const date = new Date(`${rawMonth.slice(0, 7)}-01T00:00:00`);
      if (!Number.isNaN(date.getTime())) {
        return date.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
      }
    }
    return `${rawMonth || 'Payroll'} ${p.year || ''}`.trim();
  };

  const getRecordCalendarSummary = (p: PayrollRecord) => {
    const emp = getEmployeeForPayroll(p);
    const mNum = resolveMonthNumber(p.month || activeMonthName);
    const yNum = Number(p.year || activeYear);
    const fallbackCalDays = getCalendarDaysInMonth(mNum, yNum);

    if (
      p.calendarDays !== undefined &&
      p.paidWeekOffDays !== undefined &&
      p.paidHolidayDays !== undefined
    ) {
      const calendarDays = toNum(p.calendarDays || p.calendarDaysInMonth) || fallbackCalDays;
      const eligibleDays = toNum(p.eligibleDays ?? calendarDays);
      const workingDays = toNum(p.workingDays ?? p.scheduledWorkingDays);
      const presentDays = toNum(p.presentDays);
      const paidWeekOffDays = toNum(p.paidWeekOffDays);
      const paidHolidayDays = toNum(p.paidHolidayDays);
      const paidLeaveDays = toNum(p.paidLeaveDays ?? p.paidLeaves);
      const lopDays = toNum(p.lopDays ?? p.unpaidLeaves);
      const totalPaidDays = toNum(p.totalPaidDays ?? p.paidDays ?? Math.max(0, eligibleDays - lopDays));
      return {
        calendarDays,
        eligibleDays,
        workingDays,
        presentDays,
        paidWeekOffDays,
        paidHolidayDays,
        paidLeaveDays,
        lopDays,
        totalPaidDays,
      };
    }

    const calc = calculateCalendarDayPayrollAttendance({
      month: mNum,
      year: yNum,
      joiningDate: emp?.joiningDate || emp?.dateOfJoining,
      exitDate: emp?.exitDate || emp?.relievingDate || emp?.lastWorkingDate || emp?.terminationDate,
      weeklyOff: emp?.shiftDetails?.weeklyOff,
      weeklySchedules,
      employeeId: p.employeeId,
      department: emp?.department || p.department,
      holidays: holidayPolicies,
      attendanceRecords,
      leaveRequests,
      sandwichPolicies,
      explicitLopDays: p.lopDays ?? p.unpaidLeaves,
      explicitPaidLeaveDays: p.paidLeaveDays ?? p.paidLeaves,
    });

    return {
      calendarDays: calc.calendarDays,
      eligibleDays: calc.eligibleDays,
      workingDays: calc.workingDays,
      presentDays: calc.presentDays,
      paidWeekOffDays: calc.paidWeekOffDays,
      paidHolidayDays: calc.paidHolidayDays,
      paidLeaveDays: calc.paidLeaveDays,
      lopDays: calc.lopDays,
      totalPaidDays: calc.totalPaidDays,
    };
  };

  const getPayslipRows = (p: PayrollRecord) => {
    const calSummary = getRecordCalendarSummary(p);
    const calendarDays = calSummary.calendarDays;
    const paidDays = calSummary.totalPaidDays;
    const earnings: AmountLine[] = mapPayrollLines(p.earningsBreakdown).map(line => ({
      ...line,
      description: line.description
        ? line.description.replace(/Paid\s+[\d.]+\/[\d.]+\s+days/i, `Paid ${paidDays}/${calendarDays} days`)
        : line.description,
    }));
    const deductions = mapPayrollLines(p.deductionsBreakdown);
    const emp = getEmployeeForPayroll(p);
    const withPf = p.withPf ?? resolveEmployeeWithPf(emp);

    // 1. Ensure all active configured earnings are reflected (e.g. HRA, BASIC, DA, CONV)
    if (activeEarnings.length > 0) {
      const basicAmt = toNum(p.basicSalary) || (emp ? toNum(emp.basicSalary) : 0);
      const basicComp = activeEarnings.find(c => c.code === 'BASIC' || c.name.toLowerCase().includes('basic'));
      const basicPercent = (basicComp?.calculationMethod === 'PERCENTAGE' && basicComp.defaultValue > 0) ? basicComp.defaultValue : 40;
      const totalCtc = toNum(emp?.salaryDetails?.monthlyCtc || (emp as any)?.monthlyCtc) || (basicAmt > 0 && basicPercent > 0 ? Math.round(basicAmt / (basicPercent / 100)) : 15000);
      const factor = calendarDays > 0 ? paidDays / calendarDays : 1;

      activeEarnings.forEach(comp => {
        const compCode = (comp.code || '').trim().toUpperCase();
        const compName = (comp.name || '').trim().toLowerCase();
        const hasComp = earnings.some(e => {
          const lbl = e.label.trim().toLowerCase();
          return lbl.includes(compName) || (compCode && (lbl === compCode.toLowerCase() || lbl.includes(`(${compCode.toLowerCase()})`)));
        });

        if (!hasComp) {
          let compAmt = 0;
          if (compCode === 'HRA' && toNum(p.hra) > 0) {
            compAmt = toNum(p.hra);
          } else if (compCode === 'DA' && toNum(p.da) > 0) {
            compAmt = toNum(p.da);
          } else if ((compCode === 'CONV' || compCode === 'CONVEYANCE') && toNum(p.conveyance) > 0) {
            compAmt = toNum(p.conveyance);
          } else if (comp.calculationMethod === 'PERCENTAGE') {
            const base = comp.percentageBase === 'BASIC' ? basicAmt : totalCtc;
            compAmt = Math.round(((base * (comp.defaultValue || 0)) / 100) * factor);
          } else if (comp.calculationMethod === 'FIXED_AMOUNT') {
            compAmt = Math.round((comp.defaultValue || 0) * factor);
          }

          if (compAmt > 0) {
            earnings.push({
              label: comp.name.trim(),
              amount: compAmt,
              description: comp.calculationMethod === 'PERCENTAGE'
                ? `${comp.defaultValue}% of ${comp.percentageBase || 'CTC'} | Paid ${paidDays}/${calendarDays} days`
                : `Paid ${paidDays}/${calendarDays} days`
            });
          }
        }
      });
    }

    if (earnings.length === 0) {
      const basic = toNum(p.basicSalary);
      const allowances = toNum(p.allowances);
      if (basic > 0) earnings.push({ label: 'Basic Salary', amount: basic, description: `Paid ${paidDays}/${calendarDays} days` });
      if (toNum(p.da) > 0) earnings.push({ label: 'Dearness Allowance', amount: toNum(p.da), description: `Paid ${paidDays}/${calendarDays} days` });
      if (toNum(p.hra) > 0) earnings.push({ label: 'House Rent Allowance', amount: toNum(p.hra), description: `Paid ${paidDays}/${calendarDays} days` });
      if (toNum(p.conveyance) > 0) earnings.push({ label: 'Conveyance Allowance', amount: toNum(p.conveyance), description: `Paid ${paidDays}/${calendarDays} days` });
      if (allowances > 0 && !p.da && !p.hra && !p.conveyance) earnings.push({ label: 'Allowances', amount: allowances, description: `Paid ${paidDays}/${calendarDays} days` });
      if (toNum(p.attendanceBonus) > 0) earnings.push({ label: 'Attendance Bonus', amount: toNum(p.attendanceBonus) });
      if (toNum(p.overtimeAmount) > 0) earnings.push({ label: 'Overtime Earnings', amount: toNum(p.overtimeAmount) });
      if (toNum(p.bonus) > 0) earnings.push({ label: 'Bonus', amount: toNum(p.bonus) });
      if (toNum(p.rewardEarnings) > 0) earnings.push({ label: 'Rewards / Incentives', amount: toNum(p.rewardEarnings) });
    }

    // Apply Payslip Overtime Visibility Settings without altering actual gross/net earnings or statutory disclosures
    const ot = getEmployeeApprovedOt(p);
    const otVisibility = payrollSettingsConfig?.payslipOvertimeVisibility || overtimePolicy?.payslipVisibility;
    if (ot.amount > 0) {
      const otView = formatPayslipOvertimeForViewer({
        overtimeHours: ot.hours,
        overtimeAmount: ot.amount,
        overtimeRate: ot.rate,
        divisorUsed: p.salaryDivisorUsed || batchSalaryDivisor.divisorDays,
        shiftHours: 9,
        visibility: otVisibility
      });
      const otIdx = earnings.findIndex(e => /overtime|\bot\b/i.test(e.label));
      const formattedOtLine: AmountLine = {
        label: otView.showAmount ? otView.label : 'Variable / Extra Duty Allowance',
        amount: ot.amount,
        description: otView.description
      };
      if (otIdx >= 0) {
        earnings[otIdx] = formattedOtLine;
      } else {
        earnings.push(formattedOtLine);
      }
    }

    // 2. Fallback deductions if deductions array was empty
    if (deductions.length === 0) {
      if (toNum(p.epfDeduction) > 0) deductions.push({ label: 'EPF Employee Contribution', amount: toNum(p.epfDeduction), description: 'As per Payroll Settings PF formula' });
      if (toNum(p.esiDeduction) > 0) deductions.push({ label: 'ESIC Employee Contribution', amount: toNum(p.esiDeduction), description: 'As per Payroll Settings ESIC formula' });
      if (toNum(p.professionalTax) > 0) deductions.push({ label: 'Professional Tax', amount: toNum(p.professionalTax) });
      if (toNum(p.taxDeduction) > 0 && deductions.length === 0) deductions.push({ label: 'Statutory / Tax Deductions', amount: toNum(p.taxDeduction) });
      if (toNum(p.lateAttendanceDeduction) > 0) deductions.push({ label: 'Late Attendance Deduction', amount: toNum(p.lateAttendanceDeduction) });
      if (toNum(p.advanceDeduction) > 0) deductions.push({ label: 'Advance Salary / Loan Recovery', amount: toNum(p.advanceDeduction) });
    }

    // 3. Deduplicate Statutory Contributions (prevent EPF/ERF & ESIC showing twice)
    const hasPfDeduction = deductions.some(row =>
      /provident|epf|\berf\b|\bpf\b/i.test(row.label)
    );
    const hasEsiDeduction = deductions.some(row =>
      /insurance|esic|\besi\b/i.test(row.label)
    );

    if (withPf) {
      if (!hasPfDeduction && toNum(p.epfDeduction) > 0) {
        deductions.push({ label: 'EPF Employee Contribution', amount: toNum(p.epfDeduction), description: 'As per Payroll Settings PF formula' });
      }
      if (!hasEsiDeduction && toNum(p.esiDeduction) > 0) {
        deductions.push({ label: 'ESIC Employee Contribution', amount: toNum(p.esiDeduction), description: 'As per Payroll Settings ESIC formula' });
      }
    } else {
      if (!hasPfDeduction) {
        deductions.push({ label: 'EPF Employee Contribution', amount: 0, description: 'Exempt (Without PF/ESIC Scheme — Employee Profile)' });
      }
      if (!hasEsiDeduction) {
        deductions.push({ label: 'ESIC Contribution', amount: 0, description: 'Exempt (Without PF/ESIC Scheme — Employee Profile)' });
      }
    }

    // Clean up any double additions that might already exist in p.deductionsBreakdown
    const seenDeductions = new Set<string>();
    const uniqueDeductions: AmountLine[] = [];
    for (const d of deductions) {
      const normalizedKey = /provident|epf|\berf\b|\bpf\b/i.test(d.label) ? 'PF_STATUTORY'
        : /insurance|esic|\besi\b/i.test(d.label) ? 'ESI_STATUTORY'
          : d.label.trim().toLowerCase();
      if (!seenDeductions.has(normalizedKey)) {
        seenDeductions.add(normalizedKey);
        uniqueDeductions.push(d);
      }
    }

    const grossEarnings = earnings.reduce((sum, row) => sum + toNum(row.amount), 0) || toNum(p.grossSalary);
    const derivedDeductions = uniqueDeductions.reduce((sum, row) => sum + toNum(row.amount), 0);
    const totalDeductions = toNum(p.totalDeductions) > 0 ? toNum(p.totalDeductions) : derivedDeductions;
    const netPay = Math.max(0, grossEarnings - totalDeductions);

    return {
      earnings,
      deductions: uniqueDeductions,
      grossEarnings,
      totalDeductions,
      netPay,
      calSummary
    };
  };

  // Export Handlers (Excel, PDF, CSV) — aligned 23-column payroll register with Bank Details & OT-eligible totals
  const getPayrollExportData = (includeTotalsRow: boolean = false) => {
    const round2 = (v: number) => Math.round((toNum(v) + Number.EPSILON) * 100) / 100;

    const columnDefs: Array<{
      key: string;
      label: string;
      align: XlsxHorizontalAlign;
      format: XlsxColumnFormat;
      minWidth: number;
    }> = [
        { key: 'employeeName', label: 'Employee Name', align: 'left', format: 'text', minWidth: 24 },
        { key: 'bankName', label: 'Bank Name', align: 'left', format: 'text', minWidth: 18 },
        { key: 'accountNumber', label: 'Account Number', align: 'center', format: 'text', minWidth: 22 },
        { key: 'ifscCode', label: 'IFSC Code', align: 'center', format: 'text', minWidth: 15 },
        { key: 'employeeCtc', label: 'Employee CTC', align: 'right', format: 'currency', minWidth: 15 },
        { key: 'overallWorkingDays', label: 'Overall Working Days', align: 'center', format: 'number', minWidth: 20 },
        { key: 'presentDays', label: 'Present Days', align: 'center', format: 'number', minWidth: 14 },
        { key: 'absentDays', label: 'Absent Days', align: 'center', format: 'number', minWidth: 13 },
        { key: 'weekOff', label: 'Week Off', align: 'center', format: 'number', minWidth: 11 },
        { key: 'holiday', label: 'Holiday', align: 'center', format: 'number', minWidth: 11 },
        { key: 'paidLeave', label: 'Paid Leave', align: 'center', format: 'number', minWidth: 12 },
        { key: 'salaryDays', label: 'Salary Days', align: 'center', format: 'number', minWidth: 13 },
        { key: 'otTotalTime', label: 'OT Total Time', align: 'center', format: 'text', minWidth: 15 },
        { key: 'otAmount', label: 'OT Amount', align: 'right', format: 'currency', minWidth: 14 },
        { key: 'basic', label: 'Basic', align: 'right', format: 'currency', minWidth: 14 },
        { key: 'da', label: 'DA', align: 'right', format: 'currency', minWidth: 13 },
        { key: 'conv', label: 'Conv', align: 'right', format: 'currency', minWidth: 12 },
        { key: 'hra', label: 'HRA', align: 'right', format: 'currency', minWidth: 14 },
        { key: 'gross', label: 'Gross', align: 'right', format: 'currency', minWidth: 15 },
        { key: 'esic', label: 'ESIC', align: 'right', format: 'currency', minWidth: 12 },
        { key: 'pf', label: 'PF', align: 'right', format: 'currency', minWidth: 13 },
        { key: 'lateDed', label: 'Late Ded', align: 'right', format: 'currency', minWidth: 13 },
        { key: 'salaryAdvanceEmi', label: 'Salary Advance / EMI', align: 'right', format: 'currency', minWidth: 21 },
        { key: 'totalOverallDed', label: 'Total Overall Ded', align: 'right', format: 'currency', minWidth: 18 },
        { key: 'netSalary', label: 'Net Salary', align: 'right', format: 'currency', minWidth: 16 }
      ];

    const columns = columnDefs.map(({ key, label }) => ({ key, label }));
    let totalEligibleOtHours = 0;

    const data = visibleRecords.map(p => {
      const emp = getEmployeeForPayroll(p);
      const resolvedDept = resolveDepartmentName(p.department, emp);
      const ot = getEmployeeApprovedOt(p);
      const payslip = getPayslipRows(p);
      const cal = payslip.calSummary;
      const monthlyCtc = toNum(emp?.salaryDetails?.monthlyCtc || (emp as any)?.monthlyCtc)
        || (toNum(emp?.basicSalary) > 0 ? Math.round(toNum(emp?.basicSalary) / 0.4) : 0);

      // Authoritative OT eligibility & monthly OT Total Time + Amount (strictly ONLY for OT-eligible employees)
      const otReport = buildEmployeeMonthlyAttendanceOtReport({
        employee: emp
          ? {
            ...emp,
            department: resolvedDept,
            salaryDetails: {
              ...(emp.salaryDetails || {}),
              monthlyCtc: monthlyCtc || emp.salaryDetails?.monthlyCtc
            }
          }
          : {
            employeeId: p.employeeId,
            firstName: p.employeeName,
            department: resolvedDept,
            basicSalary: p.basicSalary,
            salaryDetails: { monthlyCtc }
          },
        attendanceRecords,
        overtimeRequests,
        overtimePolicy,
        departmentOtPolicies,
        employeeOtPolicies,
        payrollConfig: payrollSettingsConfig,
        shifts,
        month: p.month || activeMonthName,
        year: Number(p.year || activeYear)
      });

      const isOtEligible = !otReport.excluded && otReport.showOtFields;
      const resolvedOtHrs = isOtEligible
        ? round2(ot.hours > 0 ? ot.hours : otReport.totalApprovedOtHours)
        : 0;
      const resolvedOtAmt = isOtEligible
        ? round2(ot.amount > 0 ? ot.amount : otReport.totalApprovedOtAmount)
        : 0;

      if (isOtEligible) {
        totalEligibleOtHours = round2(totalEligibleOtHours + resolvedOtHrs);
      }

      const findEarning = (pattern: RegExp, compCodes: string[], fallbackVal: number) => {
        const line = payslip.earnings.find(e => pattern.test(e.label));
        if (line) return round2(line.amount);
        const comp = activeEarnings.find(
          c => compCodes.includes((c.code || '').trim().toUpperCase()) || pattern.test(c.name || '')
        );
        if (comp) return round2(getComponentValue(comp, p, emp));
        return round2(fallbackVal);
      };

      const findDeduction = (pattern: RegExp, fallbackVal: number) => {
        const line = payslip.deductions.find(d => pattern.test(d.label));
        return line ? round2(line.amount) : round2(fallbackVal);
      };

      const basicVal = findEarning(/basic/i, ['BASIC'], toNum(p.basicSalary));
      const daVal = findEarning(/dearness|\bda\b/i, ['DA'], toNum(p.da ?? 0));
      const convVal = findEarning(/conveyance|\bconv\b/i, ['CONV', 'CONVEYANCE'], toNum(p.conveyance ?? 0));
      const hraVal = findEarning(/house\s*rent|\bhra\b/i, ['HRA'], toNum(p.hra ?? 0));

      const esiVal = findDeduction(/insurance|esic|\besi\b/i, toNum(p.esiDeduction || 0));
      const pfVal = findDeduction(/provident|epf|\berf\b|\bpf\b/i, toNum(p.epfDeduction || 0));
      const lateVal = findDeduction(/late/i, toNum(p.lateAttendanceDeduction || 0));
      const advVal = findDeduction(/advance|loan/i, toNum(p.advanceDeduction || 0));

      const resolvedEmployeeName =
        (p.employeeName && p.employeeName.trim() && p.employeeName.trim().toLowerCase() !== 'staff')
          ? p.employeeName.trim()
          : (emp ? `${emp.firstName || ''} ${emp.lastName || ''}`.trim() : '') || p.employeeId;

      const bankName = String(
        emp?.bankDetails?.bankName || (emp as any)?.bankName || (emp as any)?.bank_name || ''
      ).trim() || '—';
      const accountNumber = String(
        emp?.bankDetails?.accountNumber || (emp as any)?.bankAccountNumber || (emp as any)?.accountNumber || (emp as any)?.account_number || ''
      ).trim() || '—';
      const ifscCode = String(
        emp?.bankDetails?.ifscCode || (emp as any)?.ifscCode || (emp as any)?.ifsc_code || ''
      ).trim().toUpperCase() || '—';

      return {
        employeeName: resolvedEmployeeName,
        bankName,
        accountNumber,
        ifscCode,
        employeeCtc: round2(monthlyCtc),
        overallWorkingDays: cal.calendarDays,
        presentDays: cal.presentDays,
        absentDays: cal.lopDays,
        weekOff: cal.paidWeekOffDays,
        holiday: cal.paidHolidayDays,
        paidLeave: cal.paidLeaveDays,
        salaryDays: cal.totalPaidDays,
        otTotalTime: isOtEligible ? formatHoursAndMinutes(resolvedOtHrs) : '—',
        otAmount: isOtEligible ? resolvedOtAmt : ('—' as any),
        basic: basicVal,
        da: daVal,
        conv: convVal,
        hra: hraVal,
        gross: round2(payslip.grossEarnings),
        esic: esiVal,
        pf: pfVal,
        lateDed: lateVal,
        salaryAdvanceEmi: advVal,
        totalOverallDed: round2(payslip.totalDeductions),
        netSalary: round2(payslip.netPay)
      };
    });

    if (includeTotalsRow && data.length > 0) {
      const sumKey = (k: keyof (typeof data)[number]) => round2(data.reduce((acc, r) => acc + toNum(r[k]), 0));
      data.push({
        employeeName: `TOTAL (${data.length} Employee${data.length === 1 ? '' : 's'})`,
        bankName: '',
        accountNumber: '',
        ifscCode: '',
        employeeCtc: sumKey('employeeCtc'),
        overallWorkingDays: '' as any,
        presentDays: sumKey('presentDays'),
        absentDays: sumKey('absentDays'),
        weekOff: sumKey('weekOff'),
        holiday: sumKey('holiday'),
        paidLeave: sumKey('paidLeave'),
        salaryDays: sumKey('salaryDays'),
        otTotalTime: totalEligibleOtHours > 0 ? formatHoursAndMinutes(totalEligibleOtHours) : '0h 00m',
        otAmount: sumKey('otAmount'),
        basic: sumKey('basic'),
        da: sumKey('da'),
        conv: sumKey('conv'),
        hra: sumKey('hra'),
        gross: sumKey('gross'),
        esic: sumKey('esic'),
        pf: sumKey('pf'),
        lateDed: sumKey('lateDed'),
        salaryAdvanceEmi: sumKey('salaryAdvanceEmi'),
        totalOverallDed: sumKey('totalOverallDed'),
        netSalary: sumKey('netSalary')
      });
    }

    return { columns, columnDefs, data };
  };

  const buildPayrollExportFileBase = () =>
    `Payroll_Register_${String(activeMonthName).replace(/\s+/g, '_')}_${activeYear}`;

  const handleExportCSV = () => {
    const { columns, data } = getPayrollExportData(false);
    downloadCSV(data, buildPayrollExportFileBase(), columns);
  };

  const handleExportExcel = async () => {
    if (isExportingExcel) return;
    setIsExportingExcel(true);
    try {
      const { columns, columnDefs, data } = getPayrollExportData(true);
      const totalRowNumber = data.length + 1; // Row 1 is header; last data row is TOTAL
      await downloadExcel(data, buildPayrollExportFileBase(), columns, {
        boldRows: data.length > 0 ? [1, totalRowNumber] : [1],
        sheetName: `${activeMonthName} ${activeYear} Payroll`,
        styledTable: true,
        totalRow: data.length > 0 ? totalRowNumber : undefined,
        columnAlignments: columnDefs.map(c => c.align),
        columnFormats: columnDefs.map(c => c.format),
        minColumnWidths: columnDefs.map(c => c.minWidth),
        freezeHeader: true
      });
    } finally {
      setIsExportingExcel(false);
    }
  };

  const handleExportPDF = () => {
    const { columns, data } = getPayrollExportData(false);
    downloadPDF(data, `Monthly Processed Payroll Register (${activeMonthName} ${activeYear})`, buildPayrollExportFileBase(), columns);
  };

  return (
    <div className="payroll-mgmt-page">
      {/* Page Header */}
      <div className="payroll-mgmt-header">
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
            <h1 className="payroll-mgmt-title">
              {!canViewAllPayroll ? 'My Payroll & Payslips' : 'Payroll Management'}
            </h1>
            {canProcessPayroll && visibleRecords.length > 0 && (
              <span
                className={`payroll-sync-pill ${isAutoSyncingBatch ? 'payroll-sync-pill--syncing' : ''}`}
                title="Payroll automatically recalculates whenever Manual Attendance or Muster Roll is updated"
              >
                <span className="payroll-sync-dot" />
                {isAutoSyncingBatch ? 'Syncing attendance changes...' : 'Auto-synced with attendance'}
              </span>
            )}
          </div>
          <p className="payroll-mgmt-subtitle">
            {!canViewAllPayroll
              ? 'Review your monthly salary breakdown, attendance deductions, and downloadable payslips.'
              : `Manage ${activeMonthName} ${activeYear} salaries, overtime payouts, statutory deductions, and disbursement.`}
          </p>
        </div>

        <div className="payroll-header-actions">
          {canProcessPayroll && (
            <button
              type="button"
              className={visibleRecords.length > 0 ? 'payroll-btn-secondary' : 'payroll-btn-primary'}
              disabled={isProcessingBatch || isAutoSyncingBatch}
              onClick={handleProcessPayroll}
            >
              <CreditCard size={15} />
              <span>{isProcessingBatch ? 'Processing...' : `Process ${activeMonthName} ${activeYear} Batch`}</span>
            </button>
          )}
          {canMarkPaid && (
            <button
              type="button"
              className="payroll-btn-primary"
              disabled={unpaidVisibleIds.length === 0 || isMarkingPaid}
              onClick={() => handleMarkPaid(unpaidVisibleIds)}
              title="Send all unpaid salary records to Accounts for payment distribution"
            >
              <IndianRupee size={15} />
              <span>{isMarkingPaid ? 'Sending...' : `Mark All as Paid (${unpaidVisibleIds.length})`}</span>
            </button>
          )}
          {isAccountsUser && !isCEOUser && sentToAccountsCount > 0 && (
            <button
              type="button"
              className="payroll-btn-secondary"
              onClick={() => setActiveModule('accounts_payment')}
              title="Open Accounts Payment Disbursement to distribute salaries"
            >
              <Send size={15} />
              <span>Go to Accounts Disbursement ({sentToAccountsCount})</span>
            </button>
          )}
        </div>
      </div>

      {canProcessPayroll && !canViewAllPayroll && (
        <div style={{
          display: 'flex',
          alignItems: 'center',
          gap: '10px',
          padding: '12px 16px',
          borderRadius: '12px',
          backgroundColor: '#ECFEFF',
          border: '1px solid #A5F3FC',
          color: '#155E75',
          fontSize: '0.85rem',
          fontWeight: 500
        }}>
          <ShieldAlert size={18} color="#0E7490" />
          <span>
            You can process the payroll batch. The full employee payroll register is visible only to the Accounts team and CEO — below are your own payslips.
          </span>
        </div>
      )}

      {/* KPI Cards */}
      <div className="payroll-kpi-grid">
        <div className="payroll-kpi-card">
          <div className="payroll-kpi-top">
            <span className="payroll-kpi-label">
              {canViewAllPayroll ? `Total ${activeMonthName} Net Payout` : 'My Total Net Pay'}
            </span>
            <span className="payroll-kpi-icon payroll-kpi-icon--teal">
              <IndianRupee size={17} />
            </span>
          </div>
          <div className="payroll-kpi-value">{formatCurrency(totalPayout)}</div>
          <div className="payroll-kpi-meta">Net disbursable payout for {activeMonthName}</div>
        </div>

        <div className="payroll-kpi-card">
          <div className="payroll-kpi-top">
            <span className="payroll-kpi-label">
              {canViewAllPayroll ? 'Total Staff Included' : 'Payslips Available'}
            </span>
            <span className="payroll-kpi-icon payroll-kpi-icon--blue">
              <CreditCard size={17} />
            </span>
          </div>
          <div className="payroll-kpi-value">{canViewAllPayroll ? totalStaffIncluded : visibleRecords.length}</div>
          <div className="payroll-kpi-meta">Active employees in salary cycle</div>
        </div>

        <div className="payroll-kpi-card">
          <div className="payroll-kpi-top">
            <span className="payroll-kpi-label">Processed Payroll Runs</span>
            <span className="payroll-kpi-icon payroll-kpi-icon--emerald">
              <CheckCircle2 size={17} />
            </span>
          </div>
          <div className="payroll-kpi-value">{processedCount}</div>
          <div className="payroll-kpi-meta">
            {paidVisibleCount} paid • {unpaidVisibleIds.length} awaiting payout
          </div>
        </div>

        <div className="payroll-kpi-card">
          <div className="payroll-kpi-top">
            <span className="payroll-kpi-label">
              {canViewAllPayroll ? 'Approved Overtime' : 'My Approved Overtime'}
            </span>
            <span className="payroll-kpi-icon payroll-kpi-icon--amber">
              <Clock size={17} />
            </span>
          </div>
          <div className="payroll-kpi-value">{formatCurrency(totalBatchOtStats.amount)}</div>
          <div className="payroll-kpi-meta">
            {totalBatchOtStats.hours} hrs ({totalBatchOtStats.employeesCount} eligible)
          </div>
        </div>
      </div>

      {/* Payroll Records Table Card */}
      <div className="payroll-table-card">
        <div className="payroll-table-toolbar">
          <div className="payroll-toolbar-left">
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <h3 className="payroll-toolbar-title">
                {!canViewAllPayroll ? 'My Payslips History' : `${activeMonthName} ${activeYear} Payroll`}
              </h3>
              <span className="payroll-count-badge">{visibleRecords.length}</span>
            </div>
            <CalendarMonthYearFilter
              month={selectedMonth}
              year={selectedYear}
              onMonthChange={(m) => {
                setSelectedMonth(m);
                setCurrentPage(1);
                setSelectedPayslipIds([]);
              }}
              onYearChange={(y) => {
                setSelectedYear(Number(y));
                setCurrentPage(1);
                setSelectedPayslipIds([]);
              }}
              allowAll={false}
              years={availableYears}
            />
          </div>

          <div className="payroll-toolbar-right">
            {canViewAllPayroll && (
              <div className="payroll-search-box">
                <Search size={15} color="#94A3B8" className="payroll-search-icon" />
                <input
                  type="text"
                  className="payroll-search-input"
                  value={searchQuery}
                  onChange={e => {
                    setSearchQuery(e.target.value);
                    setCurrentPage(1);
                  }}
                  placeholder="Search employee, ID, or dept..."
                  aria-label="Search payroll employees"
                />
                {searchQuery && (
                  <button
                    type="button"
                    className="payroll-search-clear"
                    onClick={() => {
                      setSearchQuery('');
                      setCurrentPage(1);
                    }}
                    title="Clear search"
                  >
                    <X size={14} />
                  </button>
                )}
              </div>
            )}

            {canViewAllPayroll && (
              <ExportDropdown
                onExportExcel={handleExportExcel}
                onExportPDF={handleExportPDF}
                onExportCSV={handleExportCSV}
                disabled={visibleRecords.length === 0 || isExportingExcel}
              />
            )}
          </div>
        </div>

        <div className="table-responsive payroll-desktop-table payroll-table-scroll">
          <table className="hrms-table payroll-clean-table">
            <thead>
              <tr>
                {!isEmployeeRole && (
                  <th style={{ width: '44px', minWidth: '44px', textAlign: 'center', padding: '12px 10px' }}>
                    <input
                      type="checkbox"
                      checked={displayedRecords.length > 0 && displayedRecords.every(p => selectedPayslipIds.includes(p.id))}
                      onChange={handleToggleSelectAll}
                      style={{ accentColor: '#0E7490', cursor: 'pointer', width: '16px', height: '16px' }}
                      aria-label="Select all payslips"
                    />
                  </th>
                )}
                <th style={{ textAlign: 'left', minWidth: '185px' }}>Employee</th>
                <th style={{ textAlign: 'left', minWidth: '105px' }}>Department</th>
                {activeEarnings.length > 0 ? (
                  activeEarnings.map(comp => (
                    <th key={comp.id} style={{ textAlign: 'right', minWidth: '96px', whiteSpace: 'nowrap' }}>
                      {formatPayrollCompHeader(comp)}
                    </th>
                  ))
                ) : (
                  <>
                    <th style={{ textAlign: 'right', minWidth: '96px' }}>Basic</th>
                    <th style={{ textAlign: 'right', minWidth: '96px' }}>Allowances</th>
                  </>
                )}
                <th style={{ textAlign: 'right', minWidth: '90px', whiteSpace: 'nowrap' }}>OT Pay</th>
                <th style={{ textAlign: 'right', minWidth: '96px', whiteSpace: 'nowrap' }}>Deductions</th>
                <th style={{ textAlign: 'center', minWidth: '132px', whiteSpace: 'nowrap' }}>Payable Days</th>
                <th style={{ textAlign: 'right', minWidth: '108px', whiteSpace: 'nowrap' }}>Net Salary</th>
                <th style={{ textAlign: 'center', minWidth: '112px', whiteSpace: 'nowrap' }}>Status</th>
                <th className="payroll-sticky-action-col" style={{ textAlign: 'right', minWidth: '162px', whiteSpace: 'nowrap' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {displayedRecords.length === 0 ? (
                <tr>
                  <td
                    colSpan={isEmployeeRole ? (activeEarnings.length > 0 ? activeEarnings.length + 7 : 8) : (activeEarnings.length > 0 ? activeEarnings.length + 8 : 9)}
                    style={{ textAlign: 'center', padding: '44px 20px', color: '#64748B' }}
                  >
                    No payslip records found for {activeMonthName} {activeYear}.
                  </td>
                </tr>
              ) : (
                displayedRecords.map(p => {
                  const isSelected = selectedPayslipIds.includes(p.id);
                  const emp = employees.find(e => e.employeeId === p.employeeId || e.id === p.employeeId);
                  const basic = toNum(p.basicSalary);
                  const statutoryTax = toNum(p.epfDeduction || 0) + toNum(p.esiDeduction || 0) + toNum(p.professionalTax || 0);
                  const ot = getEmployeeApprovedOt(p);
                  const cal = getRecordCalendarSummary(p);

                  return (
                    <tr
                      key={p.id}
                      className={isSelected ? 'payroll-row-selected' : undefined}
                    >
                      {!isEmployeeRole && (
                        <td style={{ textAlign: 'center', verticalAlign: 'middle', width: '44px', minWidth: '44px', padding: '12px 10px' }} onClick={e => e.stopPropagation()}>
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => handleTogglePayslip(p.id)}
                            style={{ accentColor: '#0E7490', cursor: 'pointer', width: '16px', height: '16px' }}
                            aria-label={`Select payslip for ${p.employeeName}`}
                          />
                        </td>
                      )}
                      <td style={{ textAlign: 'left', minWidth: '185px' }}>
                        <div className="payroll-emp-cell">
                          <span className="payroll-emp-avatar" aria-hidden="true">
                            {getEmployeeInitials(p.employeeName)}
                          </span>
                          <div style={{ minWidth: 0 }}>
                            <div className="payroll-emp-name" title={p.employeeName}>{p.employeeName}</div>
                            <div className="payroll-emp-meta">
                              <span>{p.employeeId}</span>
                              {p.withPf === false ? (
                                <span className="payroll-pf-tag payroll-pf-tag--none">No PF</span>
                              ) : (
                                <span className="payroll-pf-tag payroll-pf-tag--active">PF</span>
                              )}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td style={{ textAlign: 'left', color: '#475569', fontSize: '0.80rem', fontWeight: 500 }}>
                        {resolveDepartmentName(p.department, emp)}
                      </td>
                      {activeEarnings.length > 0 ? (
                        activeEarnings.map(comp => {
                          const val = getComponentValue(comp, p, emp);
                          return (
                            <td key={comp.id} className="payroll-num-cell">
                              {formatCurrency(val)}
                            </td>
                          );
                        })
                      ) : (
                        <>
                          <td className="payroll-num-cell">{formatCurrency(basic)}</td>
                          <td className="payroll-num-cell">+{formatCurrency(p.allowances)}</td>
                        </>
                      )}
                      <td className="payroll-num-cell">
                        {ot.hours > 0 || ot.amount > 0 ? (
                          <div>
                            <strong style={{ color: '#0E7490' }}>+{formatCurrency(ot.amount)}</strong>
                            <div style={{ fontSize: '0.70rem', color: '#0369A1', fontWeight: 600 }}>
                              {ot.hours}h{ot.rate > 0 ? ` @ ₹${ot.rate}` : ''}
                            </div>
                          </div>
                        ) : (
                          <span style={{ color: '#94A3B8', fontSize: '0.78rem' }}>₹0.00</span>
                        )}
                      </td>
                      <td className="payroll-num-cell" style={{ color: statutoryTax > 0 ? '#DC2626' : '#94A3B8' }}>
                        {statutoryTax > 0 ? `-${formatCurrency(statutoryTax)}` : '₹0.00'}
                      </td>
                      <td style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>
                        <div style={{ fontWeight: 700, color: '#0F172A', fontSize: '0.82rem', fontVariantNumeric: 'tabular-nums' }}>
                          {cal.totalPaidDays} / {cal.calendarDays} days
                        </div>
                        <div style={{ fontSize: '0.68rem', color: '#64748B', marginTop: '2px', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                          <span>P:{cal.presentDays} · WO:{cal.paidWeekOffDays}{cal.paidHolidayDays > 0 ? ` · H:${cal.paidHolidayDays}` : ''}{cal.paidLeaveDays > 0 ? ` · PL:${cal.paidLeaveDays}` : ''}</span>
                          {cal.lopDays > 0 && (
                            <span style={{ padding: '0 5px', borderRadius: '4px', backgroundColor: '#FEF2F2', color: '#B91C1C', fontWeight: 700 }}>
                              LOP {cal.lopDays}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="payroll-num-cell">
                        <strong style={{ color: '#0F172A', fontSize: '0.88rem' }}>{formatCurrency(p.netSalary)}</strong>
                      </td>
                      <td style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>
                        <span
                          className={`payroll-status-pill ${
                            p.status === 'Paid'
                              ? 'payroll-status-pill--paid'
                              : p.status === 'Sent to Accounts'
                                ? 'payroll-status-pill--accounts'
                                : 'payroll-status-pill--processed'
                          }`}
                        >
                          <span className="payroll-status-dot" />
                          {p.status}
                        </span>
                      </td>
                      <td className="payroll-sticky-action-col" style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                        <div style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'flex-end', gap: '5px' }}>
                          <button
                            type="button"
                            className="payroll-icon-btn"
                            onClick={() => setPreviewRecord(p)}
                            title="Payroll Preview"
                            aria-label="Payroll Preview"
                          >
                            <Eye size={15} />
                          </button>
                          <button
                            type="button"
                            className="payroll-icon-btn"
                            onClick={() => setSelectedPayslip(p)}
                            title="View Payslip"
                            aria-label="View Payslip"
                          >
                            <FileText size={15} />
                          </button>
                          {canMarkPaid && p.status !== 'Paid' && p.status !== 'Sent to Accounts' && (
                            <button
                              type="button"
                              className="payroll-mark-paid-btn"
                              onClick={() => handleMarkPaid([p.id])}
                              title={`Send ${formatCurrency(p.netSalary)} for ${p.employeeName} to Accounts`}
                            >
                              <IndianRupee size={12} />
                              <span>Mark Paid</span>
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Mobile Payslip Cards (Mounted only on Mobile/Tablet <= 1024px) */}
        {isMobileViewport && (
        <div className="payroll-mobile-cards" style={{ padding: '12px' }}>
          {displayedRecords.length === 0 ? (
            <div style={{ textAlign: 'center', padding: '36px 16px', background: '#FFFFFF', borderRadius: '14px', border: '1px solid #E2E8F0' }}>
              <FileText size={36} color="#94A3B8" style={{ margin: '0 auto 10px' }} />
              <div style={{ fontWeight: 750, fontSize: '0.92rem', color: '#1E293B' }}>No Payslips Available</div>
              <p style={{ fontSize: '0.78rem', color: '#64748B', margin: '4px 0 0' }}>No salary records found for the selected period.</p>
            </div>
          ) : (
            displayedRecords.map(p => {
              const emp = employeeByKeyMap.get(p.employeeId);
              const basic = toNum(p.basicSalary);
              const advance = toNum(p.advanceDeduction || 0);
              const statutoryTax = toNum(p.epfDeduction || 0) + toNum(p.esiDeduction || 0) + toNum(p.professionalTax || 0);
              const cal = getRecordCalendarSummary(p);

              return (
                <div key={p.id} className="mobile-payroll-card">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px' }}>
                    <div>
                      <div style={{ fontSize: '0.92rem', fontWeight: 800, color: '#0F172A' }}>{p.employeeName}</div>
                      <div style={{ fontSize: '0.74rem', color: '#64748B', marginTop: '2px' }}>
                        {p.employeeId} • {resolveDepartmentName(p.department, emp)}
                      </div>
                    </div>
                    <span className={`status-pill ${p.status === 'Paid' ? 'approved' : 'cyan'}`}>
                      {p.status}
                    </span>
                  </div>

                  <div style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    background: '#ECFEFF',
                    padding: '10px 12px',
                    borderRadius: '10px',
                    border: '1px solid #A5F3FC'
                  }}>
                    <div>
                      <div style={{ fontSize: '0.68rem', fontWeight: 700, textTransform: 'uppercase', color: '#0E7490' }}>Net Salary Payout</div>
                      <div style={{ fontSize: '0.74rem', color: '#64748B' }}>
                        Paid {cal.totalPaidDays} / {cal.calendarDays} days (Work: {cal.workingDays}, WO: {cal.paidWeekOffDays}, LOP: {cal.lopDays})
                      </div>
                    </div>
                    <div style={{ fontSize: '1.25rem', fontWeight: 800, color: '#0E7490' }}>
                      {formatCurrency(p.netSalary)}
                    </div>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '8px', background: '#F8FAFC', padding: '10px 12px', borderRadius: '10px' }}>
                    <div>
                      <div style={{ fontSize: '0.68rem', fontWeight: 600, color: '#64748B', textTransform: 'uppercase' }}>Basic Salary</div>
                      <div style={{ fontSize: '0.82rem', fontWeight: 700, color: '#1E293B' }}>{formatCurrency(basic)}</div>
                    </div>
                    <div>
                      <div style={{ fontSize: '0.68rem', fontWeight: 600, color: '#64748B', textTransform: 'uppercase' }}>Approved OT</div>
                      <div style={{ fontSize: '0.82rem', fontWeight: 700, color: '#0E7490' }}>
                        {(() => {
                          const mobOt = getEmployeeApprovedOt(p);
                          return mobOt.hours > 0 || mobOt.amount > 0
                            ? `+${formatCurrency(mobOt.amount)} (${mobOt.hours}h)`
                            : '₹0.00';
                        })()}
                      </div>
                    </div>
                    <div>
                      <div style={{ fontSize: '0.68rem', fontWeight: 600, color: '#64748B', textTransform: 'uppercase' }}>Deductions</div>
                      <div style={{ fontSize: '0.82rem', fontWeight: 700, color: '#E11D48' }}>
                        -{formatCurrency(advance + statutoryTax)}
                      </div>
                    </div>
                  </div>

                  <div style={{ display: 'flex', gap: '8px', marginTop: '2px' }}>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => setPreviewRecord(p)}
                      style={{ borderRadius: '10px', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px' }}
                    >
                      <Eye size={14} />
                      <span>Preview</span>
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => setSelectedPayslip(p)}
                      style={{ flex: 1, borderRadius: '10px', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px' }}
                    >
                      <FileText size={14} />
                      <span>View Payslip</span>
                    </button>
                    {canMarkPaid && p.status !== 'Paid' && p.status !== 'Sent to Accounts' && (
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => handleMarkPaid([p.id])}
                        style={{ borderRadius: '10px', backgroundColor: '#0E7490', borderColor: '#0E7490', fontWeight: 700 }}
                      >
                        <IndianRupee size={14} /> Pay
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
        )}

        {/* Standardized Table Pagination */}
        {!isEmployeeRole && (
          <StandardTablePagination
            currentPage={currentPage}
            totalEntries={totalEntries}
            pageSize={pageSize}
            onPageChange={setCurrentPage}
            onPageSizeChange={setPageSize}
            pageSizeOptions={[5, 10]}
          />
        )}
      </div>

      {/* Floating Action Bar per AGENTS.md */}
      {!isEmployeeRole && (
        <StandardFloatingActionBar
          selectedCount={selectedPayslipIds.length}
          onClearSelection={() => setSelectedPayslipIds([])}
          onEdit={selectedPayslipIds.length === 1 ? () => {
            const rec = visibleRecords.find(p => p.id === selectedPayslipIds[0]);
            if (rec) setSelectedPayslip(rec);
          } : undefined}
          customActions={canMarkPaid && selectedUnpaidIds.length > 0 ? (
            <button
              className="action-bar-btn"
              onClick={() => handleMarkPaid(selectedUnpaidIds)}
              title="Mark selected salaries as paid"
            >
              <IndianRupee size={14} />
              <span>Mark Paid ({selectedUnpaidIds.length})</span>
            </button>
          ) : undefined}
        />
      )}

      {/* Modal: Edit Advance / Loan Recovery ("Others") */}
      {editingAdvance && (
        <div className="modal-overlay" style={{ zIndex: 20000 }}>
          <div className="modal-content" style={{ maxWidth: '420px', borderRadius: '16px', border: '1px solid #E2E8F0' }}>
            <div className="modal-header" style={{ padding: '16px 20px', borderBottom: '1px solid #E2E8F0' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <Edit3 size={18} color="#0E7490" />
                <h3 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 700, color: '#0F172A' }}>
                  Edit Advance Salary / Loan Recovery
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setEditingAdvance(null)}
                style={{ border: 'none', background: 'transparent', cursor: 'pointer' }}
              >
                <X size={18} />
              </button>
            </div>
            <div className="modal-body" style={{ padding: '18px 20px' }}>
              <div style={{ backgroundColor: '#F8FAFC', border: '1px solid #E2E8F0', borderRadius: '8px', padding: '10px 12px', marginBottom: '16px', fontSize: '0.82rem' }}>
                <div>Employee: <strong>{editingAdvance.employeeName}</strong></div>
                <div style={{ color: '#64748B', marginTop: '2px' }}>Deduction Category: <strong>Others (Advance / Loan Recovery)</strong></div>
              </div>

              <div className="form-group" style={{ marginBottom: '16px' }}>
                <label style={{ fontSize: '0.82rem', fontWeight: 600, color: '#334155', display: 'block', marginBottom: '6px' }}>
                  Monthly Recovery Amount (₹)
                </label>
                <input
                  type="number"
                  min="0"
                  step="100"
                  className="form-control"
                  value={advanceInputVal}
                  onChange={(e) => setAdvanceInputVal(Math.max(0, Number(e.target.value) || 0))}
                  style={{ fontSize: '1.1rem', fontWeight: 700, color: '#0E7490', width: '100%' }}
                  placeholder="0"
                  autoFocus
                />
                <span style={{ fontSize: '0.72rem', color: '#64748B', marginTop: '6px', display: 'block' }}>
                  Adjustable by HR, CEO, and Accounts team. Set to ₹0.00 to pause or defer deduction for this run.
                </span>
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '20px' }}>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setEditingAdvance(null)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  style={{ backgroundColor: '#0E7490', border: 'none', display: 'inline-flex', alignItems: 'center', gap: '6px' }}
                  onClick={handleSaveAdvanceDeduction}
                >
                  Save Recovery Amount
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Payroll Preview Modal (Requirement 11) */}
      {previewRecord && (() => {
        const emp = getEmployeeForPayroll(previewRecord);
        const rows = getPayslipRows(previewRecord);
        const cal = rows.calSummary;
        const monthLabel = formatPayrollMonth(previewRecord);

        return (
          <div className="modal-overlay" style={{ zIndex: 19000 }}>
            <div className="modal-content" style={{ maxWidth: '680px', width: '100%', borderRadius: '16px', border: '1px solid #E2E8F0' }}>
              <div className="modal-header" style={{ padding: '16px 20px', borderBottom: '1px solid #E2E8F0', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div>
                  <h2 style={{ margin: 0, fontSize: '1.12rem', fontWeight: 800, color: '#0F172A' }}>
                    Payroll Preview — {previewRecord.employeeName}
                  </h2>
                  <div style={{ fontSize: '0.78rem', color: '#64748B', marginTop: '2px' }}>
                    {previewRecord.employeeId} • {resolveDepartmentName(previewRecord.department, emp)} • {monthLabel}
                  </div>
                </div>
                <button
                  type="button"
                  className="close-btn"
                  onClick={() => setPreviewRecord(null)}
                  aria-label="Close Preview"
                >
                  <X size={20} />
                </button>
              </div>

              <div className="modal-body" style={{ padding: '18px 20px' }}>
                {/* 8-Item Attendance & Calendar Day Breakdown Grid */}
                <div style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(135px, 1fr))',
                  gap: '10px',
                  marginBottom: '16px'
                }}>
                  {[
                    { label: 'Calendar Days', value: cal.calendarDays, color: '#0F172A', bg: '#F8FAFC' },
                    { label: 'Working Days', value: cal.workingDays, color: '#0F172A', bg: '#F8FAFC' },
                    { label: 'Present Days', value: cal.presentDays, color: '#0369A1', bg: '#F0F9FF' },
                    { label: 'Paid Week Off', value: cal.paidWeekOffDays, color: '#0E7490', bg: '#ECFEFF' },
                    { label: 'Paid Holiday', value: cal.paidHolidayDays, color: '#0E7490', bg: '#ECFEFF' },
                    { label: 'Paid Leave', value: cal.paidLeaveDays, color: '#15803D', bg: '#F0FDF4' },
                    { label: 'LOP Days', value: cal.lopDays, color: cal.lopDays > 0 ? '#DC2626' : '#64748B', bg: cal.lopDays > 0 ? '#FEF2F2' : '#F8FAFC' },
                    { label: 'Total Paid Days', value: `${cal.totalPaidDays} / ${cal.calendarDays}`, color: '#0E7490', bg: '#ECFEFF' }
                  ].map(item => (
                    <div
                      key={item.label}
                      style={{
                        backgroundColor: item.bg,
                        border: '1px solid #E2E8F0',
                        borderRadius: '10px',
                        padding: '10px 12px'
                      }}
                    >
                      <div style={{ fontSize: '0.7rem', fontWeight: 700, color: '#64748B', textTransform: 'uppercase' }}>
                        {item.label}
                      </div>
                      <div style={{ fontSize: '1.05rem', fontWeight: 800, color: item.color, marginTop: '4px' }}>
                        {item.value}
                      </div>
                    </div>
                  ))}
                </div>

                {/* Financial Summary Cards: Gross Salary | Deductions | Net Pay */}
                <div style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))',
                  gap: '10px',
                  marginBottom: '16px'
                }}>
                  <div style={{ background: '#F8FAFC', border: '1px solid #E2E8F0', borderRadius: '10px', padding: '12px' }}>
                    <div style={{ fontSize: '0.72rem', fontWeight: 700, color: '#64748B', textTransform: 'uppercase' }}>Gross Salary</div>
                    <div style={{ fontSize: '1.15rem', fontWeight: 800, color: '#0E7490', marginTop: '4px' }}>{formatCurrency(rows.grossEarnings)}</div>
                  </div>
                  <div style={{ background: '#FEF2F2', border: '1px solid #FECACA', borderRadius: '10px', padding: '12px' }}>
                    <div style={{ fontSize: '0.72rem', fontWeight: 700, color: '#991B1B', textTransform: 'uppercase' }}>Deductions</div>
                    <div style={{ fontSize: '1.15rem', fontWeight: 800, color: '#E11D48', marginTop: '4px' }}>{formatCurrency(rows.totalDeductions)}</div>
                  </div>
                  <div style={{ background: '#ECFDF5', border: '1px solid #A7F3D0', borderRadius: '10px', padding: '12px' }}>
                    <div style={{ fontSize: '0.72rem', fontWeight: 700, color: '#065F46', textTransform: 'uppercase' }}>Net Pay</div>
                    <div style={{ fontSize: '1.2rem', fontWeight: 800, color: '#059669', marginTop: '4px' }}>{formatCurrency(rows.netPay)}</div>
                  </div>
                </div>

                <DynamicAmountTable
                  earnings={rows.earnings}
                  deductions={rows.deductions}
                  grossEarnings={rows.grossEarnings}
                  totalDeductions={rows.totalDeductions}
                  showDescription={true}
                />

                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '14px' }}>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => setPreviewRecord(null)}
                  >
                    Close
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    style={{ backgroundColor: '#0E7490', borderColor: '#0E7490', display: 'inline-flex', alignItems: 'center', gap: '6px' }}
                    onClick={() => {
                      const target = previewRecord;
                      setPreviewRecord(null);
                      setSelectedPayslip(target);
                    }}
                  >
                    <FileText size={14} /> Open Official Payslip
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Printable Payslip Modal */}
      {selectedPayslip && (() => {
        const emp = getEmployeeForPayroll(selectedPayslip);
        const rows = getPayslipRows(selectedPayslip);
        const cal = rows.calSummary;
        const paidDays = cal.totalPaidDays;
        const monthLabel = formatPayrollMonth(selectedPayslip);
        const fileMonth = monthLabel.replace(/\s+/g, '_');

        const basicAmt = toNum(selectedPayslip.basicSalary) || (emp ? toNum(emp.basicSalary) : 0);
        const basicComp = activeEarnings.find(c => c.code === 'BASIC' || c.name.toLowerCase().includes('basic'));
        const basicPercent = (basicComp?.calculationMethod === 'PERCENTAGE' && basicComp.defaultValue > 0) ? basicComp.defaultValue : 40;
        const computedCtc = toNum(emp?.salaryDetails?.monthlyCtc || (emp as any)?.monthlyCtc || emp?.grossSalary) ||
          (basicAmt > 0 && basicPercent > 0 ? Math.round(basicAmt / (basicPercent / 100)) : 0) ||
          (paidDays > 0 && cal.calendarDays > 0 ? Math.round((toNum(rows.grossEarnings) / paidDays) * cal.calendarDays) : 0);
        const payslipOt = getEmployeeApprovedOt(selectedPayslip);
        const otVis = payrollSettingsConfig?.payslipOvertimeVisibility || overtimePolicy?.payslipVisibility;
        const showOtHours = (otVis?.showOtHoursOnPayslip ?? true) && payslipOt.hours > 0;

        return (
          <div className="modal-overlay">
            <div className="modal-content" style={{ maxWidth: '780px', width: '100%', minWidth: 0, boxSizing: 'border-box' }}>
              <div className="modal-header payslip-modal-header">
                <div className="payslip-modal-header-top">
                  <h2>Official Employee Payslip</h2>
                  <button type="button" className="close-btn payslip-close-mobile" onClick={() => setSelectedPayslip(null)} aria-label="Close">
                    <X size={20} />
                  </button>
                </div>
                <div className="payslip-modal-actions">
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => printElement('printable-payslip-content', `Payslip_${selectedPayslip.employeeName.replace(/\s+/g, '_')}_${fileMonth}`, documentProfile.companyName)}
                    style={{ display: 'flex', alignItems: 'center', gap: '6px' }}
                  >
                    <Printer size={14} /> Print
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={async () => {
                      setIsDownloadingWord(true);
                      try {
                        await downloadPayslipAsWord({
                          filename: `Payslip_${selectedPayslip.employeeName.replace(/\s+/g, '_')}_${fileMonth}`,
                          companyProfile: documentProfile,
                          employeeName: selectedPayslip.employeeName,
                          employeeId: selectedPayslip.employeeId,
                          department: resolveDepartmentName(selectedPayslip.department, emp),
                          designation: selectedPayslip.designation,
                          dateOfJoining: formatDateDDMMYYYY(emp?.joiningDate || emp?.dateOfJoining) || '—',
                          employeeCtc: computedCtc > 0 ? formatCurrency(computedCtc) : '—',
                          bankAccount: emp?.bankDetails?.accountNumber || '—',
                          pan: emp?.salaryDetails?.panNumber || '—',
                          uan: emp?.salaryDetails?.uanNumber || '—',
                          workingDays: cal.workingDays,
                          paidDays: `${cal.totalPaidDays} / ${cal.calendarDays}`,
                          approvedOtHours: showOtHours ? `${payslipOt.hours} hrs` : undefined,
                          monthLabel,
                          status: selectedPayslip.status,
                          calendarDays: cal.calendarDays,
                          presentDays: cal.presentDays,
                          paidWeekOffDays: cal.paidWeekOffDays,
                          paidHolidayDays: cal.paidHolidayDays,
                          paidLeaveDays: cal.paidLeaveDays,
                          lopDays: cal.lopDays,
                          totalPaidDays: cal.totalPaidDays,
                          earnings: rows.earnings,
                          deductions: rows.deductions,
                          grossEarnings: rows.grossEarnings,
                          totalDeductions: rows.totalDeductions,
                          netPay: rows.netPay,
                          showDescription: Boolean((payrollSettingsConfig?.payslipOvertimeVisibility || overtimePolicy?.payslipVisibility)?.showOtCalculationDetailsOnPayslip)
                        });
                      } catch (err) {
                        console.error('Direct Word download error:', err);
                      } finally {
                        setIsDownloadingWord(false);
                      }
                    }}
                    disabled={isDownloadingWord}
                    style={{ display: 'flex', alignItems: 'center', gap: '6px', opacity: isDownloadingWord ? 0.75 : 1 }}
                  >
                    <FileText size={14} /> {isDownloadingWord ? 'Downloading Word...' : 'Download Word'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={async () => {
                      setIsDownloadingPdf(true);
                      try {
                        await downloadElementAsDirectPdf('printable-payslip-content', `Payslip_${selectedPayslip.employeeName.replace(/\s+/g, '_')}_${fileMonth}`, documentProfile.companyName);
                      } catch (err) {
                        console.error('Direct PDF download error:', err);
                      } finally {
                        setIsDownloadingPdf(false);
                      }
                    }}
                    disabled={isDownloadingPdf}
                    style={{ display: 'flex', alignItems: 'center', gap: '6px', backgroundColor: '#0E7490', border: 'none', opacity: isDownloadingPdf ? 0.75 : 1 }}
                  >
                    <Download size={14} /> {isDownloadingPdf ? 'Downloading PDF...' : 'Download PDF'}
                  </button>
                  <button type="button" className="close-btn payslip-close-desktop" onClick={() => setSelectedPayslip(null)} aria-label="Close">
                    <X size={20} />
                  </button>
                </div>
              </div>
              <div className="modal-body" style={{ minWidth: 0, boxSizing: 'border-box' }}>
                <div className="payslip-container" id="printable-payslip-content">
                  <CompanyHeader
                    profile={documentProfile}
                    title={`Payslip for ${monthLabel}`}
                    rightMeta={[
                      { label: 'Status', value: selectedPayslip.status }
                    ]}
                  />

                  {(() => {
                    return (
                      <>
                        <EmployeeDetailsGrid
                          rows={[
                            { label: 'Employee Name', value: selectedPayslip.employeeName },
                            { label: 'Employee ID', value: selectedPayslip.employeeId },
                            { label: 'Department', value: resolveDepartmentName(selectedPayslip.department, emp) },
                            { label: 'Designation', value: selectedPayslip.designation },
                            { label: 'Date of Joining', value: formatDateDDMMYYYY(emp?.joiningDate || emp?.dateOfJoining) || '—' },
                            { label: 'Employee CTC', value: computedCtc > 0 ? formatCurrency(computedCtc) : '—' },
                            { label: 'Bank Account', value: emp?.bankDetails?.accountNumber },
                            { label: 'PAN', value: emp?.salaryDetails?.panNumber },
                            { label: 'UAN', value: emp?.salaryDetails?.uanNumber },
                            { label: 'Working Days', value: cal.workingDays },
                            { label: 'Paid Days', value: `${cal.totalPaidDays} / ${cal.calendarDays}` },
                            ...(showOtHours ? [{ label: 'Approved OT Hours', value: `${payslipOt.hours} hrs` }] : []),
                            { label: 'Payroll Month', value: monthLabel },
                            { label: 'Payment Status', value: selectedPayslip.status }
                          ]}
                        />

                        {/* Attendance & Calendar Day Breakdown Strip (Printed on Payslip & PDF) */}
                        <div
                          className="employee-details-grid-doc"
                          style={{
                            display: 'grid',
                            gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
                            gap: '6px 12px',
                            backgroundColor: '#f8fafc',
                            border: '1px solid #e2e8f0',
                            borderRadius: '8px',
                            padding: '8px 12px',
                            fontSize: '0.74rem',
                            marginBottom: '12px',
                            pageBreakInside: 'avoid'
                          }}
                        >
                          <div>
                            <span style={{ color: '#64748b', fontWeight: 700 }}>Calendar Days: </span>
                            <span style={{ color: '#0f172a', fontWeight: 700 }}>{cal.calendarDays}</span>
                          </div>
                          <div>
                            <span style={{ color: '#64748b', fontWeight: 700 }}>Working Days: </span>
                            <span style={{ color: '#0f172a', fontWeight: 700 }}>{cal.workingDays}</span>
                          </div>
                          <div>
                            <span style={{ color: '#64748b', fontWeight: 700 }}>Present Days: </span>
                            <span style={{ color: '#0f172a', fontWeight: 700 }}>{cal.presentDays}</span>
                          </div>
                          <div>
                            <span style={{ color: '#64748b', fontWeight: 700 }}>Paid Week Off: </span>
                            <span style={{ color: '#0E7490', fontWeight: 700 }}>{cal.paidWeekOffDays}</span>
                          </div>
                          <div>
                            <span style={{ color: '#64748b', fontWeight: 700 }}>Paid Holiday: </span>
                            <span style={{ color: '#0E7490', fontWeight: 700 }}>{cal.paidHolidayDays}</span>
                          </div>
                          <div>
                            <span style={{ color: '#64748b', fontWeight: 700 }}>Paid Leave: </span>
                            <span style={{ color: '#15803d', fontWeight: 700 }}>{cal.paidLeaveDays}</span>
                          </div>
                          <div>
                            <span style={{ color: '#64748b', fontWeight: 700 }}>LOP Days: </span>
                            <span style={{ color: cal.lopDays > 0 ? '#dc2626' : '#0f172a', fontWeight: 700 }}>{cal.lopDays}</span>
                          </div>
                          <div>
                            <span style={{ color: '#64748b', fontWeight: 700 }}>Total Paid Days: </span>
                            <span style={{ color: '#0E7490', fontWeight: 800 }}>{cal.totalPaidDays}</span>
                          </div>
                        </div>
                      </>
                    );
                  })()}

                  <DynamicAmountTable
                    earnings={rows.earnings}
                    deductions={rows.deductions}
                    grossEarnings={rows.grossEarnings}
                    totalDeductions={rows.totalDeductions}
                    showDescription={true}
                  />

                  <NetPaySection netPay={rows.netPay} />
                  <AuthorizedSignatory profile={documentProfile} />
                  <CompanyFooter profile={documentProfile} />
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Legacy payslip renderer disabled: new renderer above uses processed payroll output only. */}
      {false && (() => {
        const selectedPayslip = null as unknown as PayrollRecord;
        const basicSalary = toNum(selectedPayslip.basicSalary);
        const da = toNum(selectedPayslip.da ?? Math.round(basicSalary * 0.5));
        const conveyance = toNum(selectedPayslip.conveyance ?? Math.round(basicSalary * 0.125));
        const hra = toNum(selectedPayslip.hra ?? Math.round(basicSalary * 0.875));
        const attBonus = toNum(selectedPayslip.attendanceBonus || 0);
        const otAmount = toNum(selectedPayslip.overtimeAmount || 0);
        const rewardBonus = toNum(selectedPayslip.bonus) + toNum(selectedPayslip.rewardEarnings || 0);

        const totalGross = basicSalary + da + conveyance + hra + attBonus + otAmount + rewardBonus;

        const isWithPf = selectedPayslip.withPf !== undefined
          ? selectedPayslip.withPf
          : (toNum(selectedPayslip.epfDeduction) > 0);

        const epfDeduction = isWithPf
          ? toNum(selectedPayslip.epfDeduction || Math.round((basicSalary + da + conveyance) * 0.12))
          : 0;
        const esiDeduction = isWithPf
          ? toNum(selectedPayslip.esiDeduction || (totalGross <= 21000 ? Math.round(totalGross * 0.0075) : 0))
          : 0;
        const ptDeduction = toNum(selectedPayslip.professionalTax || 0);
        const advanceRecovery = toNum(selectedPayslip.advanceDeduction || 0);
        const leaveDeduction = toNum(selectedPayslip.leaveDeduction || 0);
        const lateDeduction = toNum(selectedPayslip.lateAttendanceDeduction || 0);

        const totalDeductions = epfDeduction + esiDeduction + ptDeduction + advanceRecovery + leaveDeduction + lateDeduction;
        const netSalary = Math.max(0, totalGross - totalDeductions);

        return (
          <div className="modal-overlay">
            <div className="modal-content" style={{ maxWidth: '720px' }}>
              <div className="modal-header">
                <h2>Official Employee Payslip</h2>
                <div style={{ display: 'flex', gap: '8px' }}>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => downloadElementAsPDF('printable-payslip-content', `Payslip_${selectedPayslip.employeeName.replace(/\s+/g, '_')}_${selectedPayslip.month}_${selectedPayslip.year}`)}
                    style={{ display: 'flex', alignItems: 'center', gap: '6px', backgroundColor: '#0E7490', border: 'none' }}
                  >
                    <Download size={14} /> Download PDF
                  </button>
                  <button onClick={() => setSelectedPayslip(null)}><X size={20} /></button>
                </div>
              </div>
              <div className="modal-body">
                <div className="payslip-container" id="printable-payslip-content">
                  <div className="payslip-header">
                    <div>
                      <h2 style={{ fontSize: '1.25rem', fontWeight: 800, color: '#0E7490' }}>
                        {businessSettings?.businessName || 'Businz'}
                      </h2>
                      <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                        {businessSettings?.address || 'Plot 42, Heavy Industrial Growth Estate, Guindy, Chennai, Tamil Nadu - 600032'}
                      </p>
                    </div>
                    <div style={{ textAlign: 'right' }}>
                      <h3 style={{ fontSize: '1rem', fontWeight: 700 }}>PAYSLIP: {selectedPayslip.month.toUpperCase()} {selectedPayslip.year}</h3>
                    </div>
                  </div>

                  {/* Scheme & Details Banner */}
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', backgroundColor: isWithPf ? '#ECFDF5' : '#FFFBEB', border: isWithPf ? '1px solid #A7F3D0' : '1px solid #FDE68A', padding: '8px 12px', borderRadius: 'var(--radius-sm)', marginBottom: '14px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      {isWithPf ? <ShieldCheck size={16} color="#059669" /> : <ShieldAlert size={16} color="#D97706" />}
                      <span style={{ fontSize: '0.82rem', fontWeight: 700, color: isWithPf ? '#065F46' : '#92400E' }}>
                        Salary Scheme: {isWithPf ? 'With PF & ESIC Deductions (Active)' : 'Without PF & ESIC (Probation / < 6 Months Policy)'}
                      </span>
                    </div>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '12px', fontSize: '0.82rem', marginBottom: '20px', backgroundColor: '#f8fafc', padding: '12px', borderRadius: 'var(--radius-sm)' }}>
                    <div><strong>Employee Name:</strong> {selectedPayslip.employeeName}</div>
                    <div><strong>Employee ID:</strong> {selectedPayslip.employeeId}</div>
                    <div><strong>Department:</strong> {selectedPayslip.department}</div>
                    <div><strong>Designation:</strong> {selectedPayslip.designation}</div>
                    <div>
                      <strong>Attendance:</strong> {selectedPayslip.presentDays} / {selectedPayslip.workingDays} days
                      {selectedPayslip.presentDays === selectedPayslip.workingDays && (
                        <span style={{ marginLeft: '6px', fontSize: '0.7rem', padding: '1px 6px', borderRadius: '4px', backgroundColor: '#DCFCE7', color: '#166534', fontWeight: 600 }}>
                          100% Perfect Attendance
                        </span>
                      )}
                    </div>
                    <div><strong>Payment Status:</strong> <span className="status-pill approved">{selectedPayslip.status}</span></div>
                  </div>

                  <table className="payslip-table">
                    <thead>
                      <tr style={{ backgroundColor: '#f1f5f9' }}>
                        <th style={{ width: '35%' }}>Earnings & Allowances</th>
                        <th style={{ width: '15%', textAlign: 'right' }}>Amount (₹)</th>
                        <th style={{ width: '35%' }}>Deductions & Recoveries</th>
                        <th style={{ width: '15%', textAlign: 'right' }}>Amount (₹)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(() => {
                        const emp = employees.find(e => e.employeeId === selectedPayslip.employeeId || e.id === selectedPayslip.employeeId);
                        const earningsList: { label: string; amount: number; isBold?: boolean; isGreen?: boolean; sub?: string }[] = [];

                        if (activeEarnings.length > 0) {
                          activeEarnings.forEach(comp => {
                            earningsList.push({
                              label: `${comp.name} ${comp.calculationMethod === 'PERCENTAGE' ? `(${comp.defaultValue}%)` : ''}`,
                              amount: getComponentValue(comp, selectedPayslip, emp)
                            });
                          });
                        } else {
                          earningsList.push({ label: 'Basic Salary', amount: basicSalary });
                          if (da > 0) earningsList.push({ label: 'Dearness Allowance (DA)', amount: da });
                          if (conveyance > 0) earningsList.push({ label: 'Conveyance Allowance', amount: conveyance });
                          if (hra > 0) earningsList.push({ label: 'House Rent Allowance (HRA)', amount: hra });
                        }

                        if (attBonus > 0) {
                          earningsList.push({ label: 'Attendance Bonus', amount: attBonus, isGreen: true, sub: 'Awarded for 0 LOP in Month' });
                        }
                        if (otAmount > 0) {
                          earningsList.push({ label: 'Overtime Earnings', amount: otAmount });
                        }
                        if (rewardBonus > 0) {
                          earningsList.push({ label: 'Performance Bonus & Rewards', amount: rewardBonus });
                        }

                        const deductionsList: { label: string; amount: number; isRed?: boolean; sub?: string; isExempt?: boolean }[] = [];
                        deductionsList.push({
                          label: 'EPF Employee Contribution (12%)',
                          amount: epfDeduction,
                          isExempt: !isWithPf,
                          sub: !isWithPf ? 'Exempt (Without PF/ESIC Scheme)' : undefined
                        });
                        deductionsList.push({
                          label: 'ESIC Contribution (0.75%)',
                          amount: esiDeduction,
                          isExempt: !isWithPf,
                          sub: !isWithPf ? 'Exempt (Without PF/ESIC Scheme)' : undefined
                        });
                        if (ptDeduction > 0) {
                          deductionsList.push({ label: 'Professional Tax (PT)', amount: ptDeduction });
                        }
                        if (advanceRecovery > 0) {
                          const remainingBal = loanRecords.find(r => r.employeeId === selectedPayslip.employeeId && (r.status === 'Active' || r.status === 'Disbursed'))?.outstandingBalance;
                          deductionsList.push({
                            label: 'Others (Advance Salary / Loan Recovery)',
                            amount: advanceRecovery,
                            isRed: true,
                            sub: remainingBal ? `Remaining Balance: ${formatCurrency(remainingBal)}` : undefined
                          });
                        }
                        if (leaveDeduction > 0) {
                          deductionsList.push({ label: 'Loss of Pay (Unpaid Leave Deduction)', amount: leaveDeduction, isRed: true });
                        }
                        if (lateDeduction > 0) {
                          deductionsList.push({ label: 'Late Attendance Penalty', amount: lateDeduction, isRed: true });
                        }

                        const maxRows = Math.max(earningsList.length, deductionsList.length);
                        return Array.from({ length: maxRows }).map((_, idx) => {
                          const earn = earningsList[idx];
                          const ded = deductionsList[idx];
                          return (
                            <tr key={idx}>
                              <td>
                                {earn ? (
                                  <>
                                    <span>{earn.label}</span>
                                    {earn.sub && <span style={{ display: 'block', fontSize: '0.68rem', color: '#059669' }}>{earn.sub}</span>}
                                  </>
                                ) : ''}
                              </td>
                              <td style={{ textAlign: 'right', color: earn?.isGreen ? '#059669' : 'inherit', fontWeight: earn?.isGreen ? 700 : 400 }}>
                                {earn ? formatCurrency(earn.amount) : ''}
                              </td>
                              <td>
                                {ded ? (
                                  <>
                                    <span>{ded.label}</span>
                                    {ded.sub && (
                                      <span style={{ display: 'block', fontSize: '0.68rem', color: ded.isExempt ? '#D97706' : '#64748B' }}>
                                        {ded.sub}
                                      </span>
                                    )}
                                  </>
                                ) : ''}
                              </td>
                              <td style={{
                                textAlign: 'right',
                                color: ded?.isRed ? 'var(--accent-rose)' : (ded?.isExempt ? '#94A3B8' : 'inherit'),
                                fontWeight: ded?.isRed ? 600 : 400
                              }}>
                                {ded ? (ded.amount > 0 ? (ded.isRed ? `-${formatCurrency(ded.amount)}` : formatCurrency(ded.amount)) : (ded.isExempt ? '₹0.00' : '₹0.00')) : ''}
                              </td>
                            </tr>
                          );
                        });
                      })()}

                      <tr style={{ fontWeight: 800, backgroundColor: '#f8fafc' }}>
                        <td>Total Gross Earnings</td>
                        <td style={{ textAlign: 'right', color: '#0E7490' }}>{formatCurrency(totalGross)}</td>
                        <td>Total Deductions</td>
                        <td style={{ textAlign: 'right', color: 'var(--accent-rose)' }}>{formatCurrency(totalDeductions)}</td>
                      </tr>
                    </tbody>
                  </table>

                  <div style={{ borderTop: '2px solid var(--primary-600)', paddingTop: '14px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <div>
                      <span style={{ fontSize: '1rem', fontWeight: 800 }}>NET PAYABLE SALARY:</span>
                      <p style={{ fontSize: '0.72rem', color: '#64748B', margin: '2px 0 0 0' }}>
                        Direct Bank Transfer to Registered Account
                      </p>
                    </div>
                    <span style={{ fontSize: '1.5rem', fontWeight: 800, color: 'var(--accent-emerald)' }}>
                      {formatCurrency(netSalary)}
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
};
