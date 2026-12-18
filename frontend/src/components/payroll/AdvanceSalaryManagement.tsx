import React, { useState, useMemo, useEffect } from 'react';
import { useHRMS } from '../../context/HRMSContext';
import { 
  LoanRecord, 
  LoanRequestStatus, 
  LoanRepaymentInstallment 
} from '../../types/hrms';
import { formatDateDDMMYYYY } from '../../utils/dateUtils';
import { getLocalDateStr } from '../../utils/monthUtils';
import { DateInput } from '../common/DateInput';
import { 
  Banknote, 
  Plus, 
  Search, 
  Filter, 
  CheckCircle2, 
  XCircle, 
  Clock, 
  AlertCircle, 
  UserCheck, 
  ShieldCheck, 
  Calendar, 
  IndianRupee, 
  Calculator,
  FileText, 
  Download, 
  Check, 
  X, 
  ArrowRight,
  TrendingUp,
  CreditCard,
  Receipt,
  Eye,
  Send,
  HelpCircle,
  History,
  SlidersHorizontal,
  Wallet,
  Maximize2,
  Minimize2,
  RefreshCw
} from 'lucide-react';
import { toNum, formatCurrency } from '../../utils/numbers';
import { downloadElementAsPDF, downloadCSV, downloadExcel, downloadPDF, ExportColumn } from '../../utils/exportUtils';
import { ExportDropdown } from '../common/ExportDropdown';
import { StandardTablePagination } from '../common/StandardTablePagination';
import {
  CalendarMonthYearFilter,
  getCurrentCalendarMonthYear,
  matchesCalendarMonthYear,
} from '../common/CalendarMonthYearFilter';
import { 
  getTodayKolkata, 
  validateRequestDate, 
  checkDuplicateAdvanceRequest, 
  PAST_DATE_ERROR_MESSAGE, 
  DUPLICATE_REQUEST_ERROR_MESSAGE 
} from '../../utils/requestValidation';
import { handleFormKeyDown, preventSpaceEnterPropagation } from '../../utils/keyboardUtils';
import { isCeoRole, isHrRole, isAccountsRole } from '../../utils/roleAccess';

interface AdvanceSalaryManagementProps {
  openAddModal?: boolean;
  onCloseQuickAdd?: () => void;
}

export const AdvanceSalaryManagement: React.FC<AdvanceSalaryManagementProps> = ({
  openAddModal = false,
  onCloseQuickAdd
}) => {
  const { 
    currentUser, 
    activeCompanyId,
    employees, 
    loanRecords, 
    loanRecordsLoading,
    loanRecordsError,
    loanSummary,
    refreshLoanRecords,
    loanPolicies, 
    activeLoanPolicy, 
    calculateEmployeeLoanEligibility, 
    submitLoanRequest, 
    reviewLoanRequest, 
    disburseLoan, 
    recordManualRepayment 
  } = useHRMS();

  // Always load fresh authoritative Advance Salary records from backend on mount and company/user change
  useEffect(() => {
    void refreshLoanRecords();
  }, [activeCompanyId, currentUser.id, currentUser.employeeId]);

  // Strict role-based authority: CEO, HR, Accounts, or Employee
  const isAccountsUser = isAccountsRole(currentUser);
  const isCEOUser = isCeoRole(currentUser);
  const isHRUser = isHrRole(currentUser);

  const approvalByPolicy = activeLoanPolicy?.approvalBy || 'HR_OR_CEO';
  const isApprovalAuthority = approvalByPolicy === 'CEO' ? isCEOUser : (isCEOUser || isHRUser);

  // Accounts staff and regular employees view/apply for their own advances
  const isEmployeeRole = !isCEOUser && !isHRUser;
  const isViewingAsEmployee = isEmployeeRole;

  const isHrEmployeeRecord = (employeeId?: string, employeeName?: string) => {
    const nameKey = (employeeName || '').trim().toLowerCase();
    const emp = employees.find(e => {
      const fullName = `${e.firstName} ${e.lastName}`.trim().toLowerCase();
      return Boolean(employeeId && (e.employeeId === employeeId || e.id === employeeId)) || Boolean(nameKey && fullName === nameKey);
    });
    const role = String((emp as any)?.role || '').toLowerCase();
    const dept = String(emp?.department || '').toLowerCase();
    const designation = String(emp?.designation || '').toLowerCase();
    return role.includes('hr') || dept.includes('hr') || dept.includes('human resource') || designation.includes('hr');
  };

  // Target Employee for Personal Advance Salary Application (Strictly own application)
  const targetEmployee = useMemo(() => {
    const userCode = String(currentUser.employeeId || '').trim().toLowerCase();
    const userId = String(currentUser.id || '').trim().toLowerCase();
    const userEmail = String(currentUser.email || '').trim().toLowerCase();
    const userName = String(currentUser.name || '').trim().toLowerCase();

    const found = employees.find(e =>
      (userCode && String(e.employeeId || '').trim().toLowerCase() === userCode) ||
      (userId && String(e.id || '').trim().toLowerCase() === userId) ||
      (userEmail && String(e.email || '').trim().toLowerCase() === userEmail) ||
      (userName && `${e.firstName || ''} ${e.lastName || ''}`.trim().toLowerCase() === userName)
    ) || employees[0];

    if (found) return found;

    return {
      id: currentUser.id || currentUser.employeeId || 'EMP-001',
      employeeId: currentUser.employeeId || 'EMP-001',
      firstName: currentUser.name?.split(' ')[0] || 'Admin',
      lastName: currentUser.name?.split(' ').slice(1).join(' ') || 'User',
      email: currentUser.email || 'developer@businz.com',
      department: currentUser.department || 'Management',
      designation: currentUser.designation || currentUser.role || 'Staff',
      basicSalary: 30000,
      joiningDate: '2023-01-01',
      role: currentUser.role || 'Employee'
    } as any;
  }, [employees, currentUser]);

  const targetEmployeeId = targetEmployee?.employeeId || currentUser.employeeId || employees[0]?.employeeId || '';

  // Employee Self-Service Eligibility
  const employeeEligibility = useMemo(() => {
    return calculateEmployeeLoanEligibility(targetEmployee?.employeeId || targetEmployeeId);
  }, [targetEmployee, targetEmployeeId, calculateEmployeeLoanEligibility, activeLoanPolicy, loanRecords]);

  // Month & Year Filter (defaults to Current Month)
  const initialCalendarPeriod = useMemo(() => getCurrentCalendarMonthYear(), []);
  const [selectedMonth, setSelectedMonth] = useState<string>(initialCalendarPeriod.month);
  const [selectedYear, setSelectedYear] = useState<string>(initialCalendarPeriod.year);
  const isAllPeriodSelected = selectedMonth === 'ALL' && selectedYear === 'ALL';

  const matchesLoanMonthYear = (record: LoanRecord, month: string, year: string): boolean => {
    if (month === 'ALL' && year === 'ALL') return true;
    if (matchesCalendarMonthYear(record.requestedDate, month, year)) return true;
    if (matchesCalendarMonthYear(record.disbursementDetails?.disbursedAt, month, year)) return true;
    if (matchesCalendarMonthYear(record.deductionStartMonth, month, year)) return true;
    if (
      (record.repaymentSchedule || []).some(
        (inst) =>
          matchesCalendarMonthYear(inst.periodMonth, month, year) ||
          matchesCalendarMonthYear(inst.deductedAt, month, year)
      )
    ) {
      return true;
    }
    return false;
  };

  const monthScopedLoanRecords = useMemo(() => {
    if (isAllPeriodSelected) return loanRecords;
    return loanRecords.filter((r) => matchesLoanMonthYear(r, selectedMonth, selectedYear));
  }, [loanRecords, selectedMonth, selectedYear, isAllPeriodSelected]);

  // Employee's own loans (case-insensitive matching across employee code, UUID, and email)
  const myLoans = useMemo(() => {
    const identityKeys = new Set(
      [
        targetEmployee?.employeeId,
        targetEmployee?.id,
        targetEmployeeId,
        currentUser.employeeId,
        currentUser.id,
        currentUser.email,
      ]
        .map(v => String(v || '').trim().toLowerCase())
        .filter(Boolean)
    );
    return monthScopedLoanRecords.filter(r => {
      const recEmpId = String(r.employeeId || '').trim().toLowerCase();
      const recUuid = String((r as any).employeeUuid || '').trim().toLowerCase();
      return (recEmpId && identityKeys.has(recEmpId)) || (recUuid && identityKeys.has(recUuid));
    });
  }, [monthScopedLoanRecords, targetEmployeeId, targetEmployee, currentUser.employeeId, currentUser.id, currentUser.email]);

  const myActiveLoans = useMemo(() => {
    return myLoans.filter(r => (r.status === 'Active' || r.status === 'Disbursed') && toNum(r.outstandingBalance) > 0);
  }, [myLoans]);

  const myTotalActiveAmount = myActiveLoans.reduce((sum, r) => sum + toNum(r.disbursedAmount || r.approvedAmount || r.requestedAmount), 0);
  const myTotalOutstanding = myActiveLoans.reduce((sum, r) => sum + toNum(r.outstandingBalance), 0);
  const myTotalMonthlyEMI = myActiveLoans.reduce((sum, r) => sum + toNum(r.monthlyDeduction), 0);

  // Admin Tab & Filter State
  type AdminTab = 'all' | 'pending' | 'approved' | 'active' | 'rejected' | 'closed';
  const [adminTab, setAdminTab] = useState<AdminTab>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [departmentFilter, setDepartmentFilter] = useState('ALL');
  const [typeFilter, setTypeFilter] = useState('ALL');
  const [selectedRowIds, setSelectedRowIds] = useState<string[]>([]);

  // Standard Pagination State (Strictly [5, 10] per design guidelines)
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);


  // Reset page when filters or tab change
  useEffect(() => {
    setCurrentPage(1);
  }, [adminTab, departmentFilter, typeFilter, searchQuery, selectedMonth, selectedYear]);


  // Modals & Drawers
  const [isRequestModalOpen, setIsRequestModalOpen] = useState(false);
  const [selectedRecordForDetail, setSelectedRecordForDetail] = useState<LoanRecord | null>(null);
  const [reviewModalRecord, setReviewModalRecord] = useState<LoanRecord | null>(null);
  const [isReviewFullScreen, setIsReviewFullScreen] = useState(false);
  const [disbursementModalRecord, setDisbursementModalRecord] = useState<LoanRecord | null>(null);
  const [manualRepaymentModalRecord, setManualRepaymentModalRecord] = useState<LoanRecord | null>(null);
  const [scheduleModalRecord, setScheduleModalRecord] = useState<LoanRecord | null>(null);
  const [isMobileKpiExpanded, setIsMobileKpiExpanded] = useState(false);

  const getLocalDateString = (offsetDays: number = 0) => {
    const date = new Date();
    date.setDate(date.getDate() + offsetDays);
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  };

  const getFutureRequestDateString = () => getTodayKolkata();
  const [isSubmittingLoan, setIsSubmittingLoan] = useState<boolean>(false);

  // Sync quick add modal trigger from header
  useEffect(() => {
    if (openAddModal && !isCEOUser) {
      openRequestModal();
    }
  }, [openAddModal]);

  // Request Form State
  const [requestFormData, setRequestFormData] = useState<{
    requestType: 'Advance Salary' | 'Employee Loan';
    requestedAmount: number;
    installmentMonths: number;
    purpose: string;
    reasonDetails: string;
    neededByDate: string;
  }>({
    requestType: 'Advance Salary',
    requestedAmount: 30000,
    installmentMonths: 3,
    purpose: 'Emergency Medical & Personal Expense',
    reasonDetails: '',
    neededByDate: getFutureRequestDateString()
  });

  const normalizeRepaymentMonthsInput = (value: string, maxMonths: number, minMonths: number = 1): number => {
    const digitsOnly = value.replace(/\D/g, '');
    if (!digitsOnly) return 0;
    const withoutLeadingZeros = digitsOnly.replace(/^0+/, '') || '0';
    const parsed = Number(withoutLeadingZeros);
    if (!Number.isFinite(parsed)) return minMonths;
    const safeMax = Math.max(maxMonths || 12, minMonths);
    return Math.min(Math.max(parsed, 0), safeMax);
  };

  const getTodayDateString = () => {
    const today = new Date();
    const year = today.getFullYear();
    const month = String(today.getMonth() + 1).padStart(2, '0');
    const day = String(today.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  };

  const upcomingPayrollCycles = useMemo(() => {
    const now = new Date();
    return Array.from({ length: 12 }).map((_, idx) => {
      const d = new Date(now.getFullYear(), now.getMonth() + idx, 1);
      const val = d.toLocaleString('en-US', { month: 'short', year: 'numeric' });
      const full = d.toLocaleString('en-US', { month: 'long', year: 'numeric' });
      return { val, label: `${full} Cycle` };
    });
  }, []);

  // Review Form State
  const [reviewFormData, setReviewFormData] = useState<{
    action: 'Approve' | 'Reject';
    approvedAmount: number;
    approvedMonths: number;
    monthlyDeduction: number;
    deductionStartMonth: string;
    internalHrNotes: string;
    employeeVisibleNotes: string;
    rejectionReason: string;
  }>({
    action: 'Approve',
    approvedAmount: 0,
    approvedMonths: 0,
    monthlyDeduction: 0,
    deductionStartMonth: 'Nov 2026',
    internalHrNotes: '',
    employeeVisibleNotes: '',
    rejectionReason: 'Request exceeds allowable repayment ratio or eligibility guidelines.'
  });

  // Disbursement Form State
  const [disbursementFormData, setDisbursementFormData] = useState<{
    disbursedDate: string;
    disbursedAmount: number;
    paymentMode: 'NEFT' | 'IMPS' | 'Cheque' | 'Cash';
    transactionRef: string;
    notes: string;
  }>({
    disbursedDate: getTodayDateString(),
    disbursedAmount: 0,
    paymentMode: 'NEFT',
    transactionRef: '',
    notes: 'Disbursed to primary salary account.'
  });

  // Manual Repayment Form State
  const [manualRepaymentFormData, setManualRepaymentFormData] = useState<{
    amount: number;
    repaymentDate: string;
    paymentMode: 'Cash' | 'Bank Transfer' | 'Cheque' | 'UPI' | 'NEFT' | 'Other';
    referenceNumber: string;
    notes: string;
  }>({
    amount: 10000,
    repaymentDate: getLocalDateStr(),
    paymentMode: 'Bank Transfer',
    referenceNumber: '',
    notes: 'Direct voluntary repayment received.'
  });

  // Toast / Feedback State
  const [feedbackBanner, setFeedbackBanner] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [requestModalError, setRequestModalError] = useState<string | null>(null);
  const showFeedback = (type: 'success' | 'error', message: string) => {
    setFeedbackBanner({ type, message });
    setTimeout(() => setFeedbackBanner(null), 5000);
  };

  // Department options merged from both active directory and historical loan records
  const availableDepartments = useMemo(() => {
    const deptSet = new Set<string>();
    employees.forEach(e => {
      if (e.department && String(e.department).trim()) deptSet.add(String(e.department).trim());
    });
    loanRecords.forEach(r => {
      if (r.department && String(r.department).trim()) deptSet.add(String(r.department).trim());
    });
    return Array.from(deptSet).sort((a, b) => a.localeCompare(b));
  }, [employees, loanRecords]);

  // Filtered Records for Admin Table
  const filteredRecords = useMemo(() => {
    return monthScopedLoanRecords.filter(record => {
      // Tab filter
      if (adminTab === 'pending' && record.status !== 'Pending' && record.status !== 'Under Review') return false;
      if (adminTab === 'approved' && record.status !== 'Approved') return false;
      if (adminTab === 'active' && !((record.status === 'Active' || record.status === 'Disbursed') && toNum(record.outstandingBalance) > 0)) return false;
      if (adminTab === 'rejected' && record.status !== 'Rejected') return false;
      if (adminTab === 'closed' && record.status !== 'Closed') return false;

      // Department filter (case-insensitive)
      if (departmentFilter !== 'ALL' && String(record.department || '').trim().toLowerCase() !== departmentFilter.trim().toLowerCase()) return false;

      // Type filter
      if (typeFilter !== 'ALL') {
        if (typeFilter === 'Advance Salary') {
          if (record.requestType !== 'Advance Salary' && (record.requestType as string) !== 'Salary Advance') return false;
        } else if (record.requestType !== typeFilter) {
          return false;
        }
      }

      // Search query (null-safe)
      if (searchQuery.trim()) {
        const q = searchQuery.trim().toLowerCase();
        const matchesName = String(record.employeeName || '').toLowerCase().includes(q);
        const matchesId = String(record.employeeId || '').toLowerCase().includes(q);
        const matchesReqId = String(record.id || '').toLowerCase().includes(q);
        const matchesPurpose = String(record.purpose || '').toLowerCase().includes(q);
        const matchesDept = String(record.department || '').toLowerCase().includes(q);
        if (!matchesName && !matchesId && !matchesReqId && !matchesPurpose && !matchesDept) return false;
      }

      return true;
    });
  }, [monthScopedLoanRecords, adminTab, departmentFilter, typeFilter, searchQuery]);

  // Admin KPI metrics (scoped to selected Month & Year; uses backend summary when viewing All Time)
  const adminKPIs = useMemo(() => {
    if (isAllPeriodSelected && loanSummary) {
      return {
        totalPending: toNum(loanSummary.pendingReviewsCount),
        totalActiveCount: toNum(loanSummary.activeLoanAccountsCount),
        totalOutstanding: toNum(loanSummary.totalOutstandingBalance),
        thisMonthDeductions: toNum(loanSummary.monthlyPayrollDeductionRun),
        closedCount: toNum(loanSummary.closedCount)
      };
    }

    const totalPending = monthScopedLoanRecords.filter(r => r.status === 'Pending' || r.status === 'Under Review').length;
    const activeList = monthScopedLoanRecords.filter(r => (r.status === 'Active' || r.status === 'Disbursed') && toNum(r.outstandingBalance) > 0);
    const totalActiveCount = activeList.length;
    const totalOutstanding = activeList.reduce((sum, r) => sum + toNum(r.outstandingBalance), 0);
    const thisMonthDeductions = activeList.reduce((sum, r) => {
      if (!isAllPeriodSelected && Array.isArray(r.repaymentSchedule) && r.repaymentSchedule.length > 0) {
        const matchingInst = r.repaymentSchedule.find(inst =>
          matchesCalendarMonthYear(inst.periodMonth, selectedMonth, selectedYear)
        );
        if (matchingInst) {
          return sum + toNum(matchingInst.scheduledAmount);
        }
      }
      return sum + toNum(r.monthlyDeduction);
    }, 0);
    const closedCount = monthScopedLoanRecords.filter(r => r.status === 'Closed').length;

    return {
      totalPending,
      totalActiveCount,
      totalOutstanding,
      thisMonthDeductions,
      closedCount
    };
  }, [monthScopedLoanRecords, loanSummary, isAllPeriodSelected, selectedMonth, selectedYear]);

  // Paginated records for desktop table (adheres strictly to [5, 10] StandardTablePagination)
  const totalPages = Math.max(1, Math.ceil(filteredRecords.length / pageSize));
  const safePage = Math.min(currentPage, totalPages);
  const paginatedRecords = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return filteredRecords.slice(start, start + pageSize);
  }, [filteredRecords, safePage, pageSize]);

  // Export Handlers (Excel, PDF, CSV)
  const getAdvanceExportData = () => {
    const columns = [
      { key: 'id', label: 'Ref ID' },
      { key: 'employeeId', label: 'Employee ID' },
      { key: 'employeeName', label: 'Employee Name' },
      { key: 'department', label: 'Department' },
      { key: 'requestType', label: 'Type' },
      { key: 'requestedAmount', label: 'Requested (₹)' },
      { key: 'approvedAmount', label: 'Approved (₹)' },
      { key: 'approvedMonths', label: 'Tenure (Mos)' },
      { key: 'monthlyDeduction', label: 'Monthly EMI (₹)' },
      { key: 'outstandingBalance', label: 'Outstanding (₹)' },
      { key: 'status', label: 'Status' },
      { key: 'requestedDate', label: 'Requested Date' }
    ];
    const data = filteredRecords.map(r => ({
      id: r.id,
      employeeId: r.employeeId,
      employeeName: r.employeeName,
      department: r.department,
      requestType: r.requestType,
      requestedAmount: r.requestedAmount,
      approvedAmount: r.approvedAmount || 0,
      approvedMonths: r.approvedMonths || r.installmentMonths,
      monthlyDeduction: r.monthlyDeduction,
      outstandingBalance: r.outstandingBalance,
      status: r.status,
      requestedDate: formatDateDDMMYYYY(r.requestedDate)
    }));
    return { columns, data };
  };

  const handleExportCSV = () => {
    const { columns, data } = getAdvanceExportData();
    downloadCSV(data, `Loan_Advance_Records_${new Date().toISOString().slice(0, 10)}`, columns);
  };

  const handleExportExcel = () => {
    const { columns, data } = getAdvanceExportData();
    downloadExcel(data, `Loan_Advance_Records_${new Date().toISOString().slice(0, 10)}`, columns);
  };

  const handleExportPDF = () => {
    const { columns, data } = getAdvanceExportData();
    downloadPDF(data, 'Advance Salary Register', `Advance_Salary_Records_${new Date().toISOString().slice(0, 10)}`, columns);
  };

  const handleSelectAll = (checked: boolean) => {
    if (checked) {
      setSelectedRowIds(paginatedRecords.map(r => r.id));
    } else {
      setSelectedRowIds([]);
    }
  };

  const handleSelectRow = (id: string) => {
    setSelectedRowIds(prev => 
      prev.includes(id) ? prev.filter(item => item !== id) : [...prev, id]
    );
  };

  // Open Request Modal (Strictly for applicant's own advance salary)
  const openRequestModal = () => {
    const empId = targetEmployee?.employeeId || currentUser?.employeeId || 'EMP-001';
    const elig = calculateEmployeeLoanEligibility(empId);
    const effectiveSalary =
      elig.monthlySalary ||
      toNum(targetEmployee.salaryDetails?.monthlyCtc) ||
      toNum((targetEmployee as any).monthlyCtc) ||
      toNum(targetEmployee.grossSalary) ||
      (toNum(targetEmployee.basicSalary) > 0 ? Math.round(toNum(targetEmployee.basicSalary) / 0.4) : 0);
    const maxAmt = elig.maxEligibleAmount > 0 ? elig.maxEligibleAmount : effectiveSalary;
    const requestDate = getFutureRequestDateString();
    const policyRepayType = elig.policy?.repaymentType || 'MONTHLY_EMI';
    const policyMinMonths = Math.max(1, toNum(elig.policy?.minRepaymentMonths) || 1);
    const policyMaxMonths = Math.max(policyMinMonths, toNum(elig.policy?.maxRepaymentMonths) || 6);
    const defaultMonths = policyRepayType === 'FULL' ? 1 : policyMaxMonths;
    const initialAmt = Math.min(10000, maxAmt);
    setRequestFormData({
      requestType: 'Advance Salary',
      requestedAmount: initialAmt,
      installmentMonths: defaultMonths,
      purpose: 'Emergency Medical & Personal Expense',
      reasonDetails: '',
      neededByDate: requestDate
    });
    setRequestModalError(null);
    setIsRequestModalOpen(true);
  };

  // Submit Loan Request Handler (Strictly for applicant's own advance salary)
  const handleRequestSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setRequestModalError(null);
    const elig = calculateEmployeeLoanEligibility(targetEmployee.employeeId);

    if (!elig.isEligible) {
      const msg = elig.ineligibleReason || 'You are not eligible to apply for advance salary.';
      setRequestModalError(msg);
      showFeedback('error', msg);
      return;
    }

    const requestedAmount = toNum(requestFormData.requestedAmount);
    const isAdvanceSalary = requestFormData.requestType === 'Advance Salary';
    const effectiveSalary =
      elig.monthlySalary ||
      toNum(targetEmployee.salaryDetails?.monthlyCtc) ||
      toNum((targetEmployee as any).monthlyCtc) ||
      toNum(targetEmployee.grossSalary) ||
      (toNum(targetEmployee.basicSalary) > 0 ? Math.round(toNum(targetEmployee.basicSalary) / 0.4) : 0);
    const maxAllowedLimit = elig.maxEligibleAmount > 0 ? elig.maxEligibleAmount : effectiveSalary;

    if (requestedAmount <= 0) {
      const msg = 'Please enter a valid requested amount greater than zero.';
      setRequestModalError(msg);
      showFeedback('error', msg);
      return;
    }

    if (requestedAmount > maxAllowedLimit) {
      const msg = `Requested amount cannot exceed your maximum policy limit of ${formatCurrency(maxAllowedLimit)}.`;
      setRequestModalError(msg);
      showFeedback('error', msg);
      return;
    }

    const policyRepayType = elig.policy?.repaymentType || 'MONTHLY_EMI';
    const isFullOnly = policyRepayType === 'FULL' && isAdvanceSalary;
    const minMonths = Math.max(1, toNum(elig.policy?.minRepaymentMonths) || 1);
    const maxMonths = Math.max(minMonths, toNum(elig.policy?.maxRepaymentMonths) || 6);

    const effectiveMonths = isFullOnly ? 1 : toNum(requestFormData.installmentMonths);

    if (!isFullOnly && (!effectiveMonths || effectiveMonths < minMonths || effectiveMonths > maxMonths)) {
      const msg = `Repayment period must be between ${minMonths} and ${maxMonths} months per Advance Salary Policy.`;
      setRequestModalError(msg);
      showFeedback('error', msg);
      return;
    }

    const reasonReq = elig.policy?.reasonRequired ?? true;
    if (reasonReq && !requestFormData.purpose.trim()) {
      const msg = 'Please enter a valid Purpose / Reason as required by policy.';
      setRequestModalError(msg);
      showFeedback('error', msg);
      return;
    }

    if (isSubmittingLoan) return;

    const dateVal = validateRequestDate(requestFormData.neededByDate);
    if (!dateVal.valid) {
      const msg = dateVal.error || PAST_DATE_ERROR_MESSAGE;
      setRequestModalError(msg);
      showFeedback('error', msg);
      return;
    }

    if (!elig.policy?.allowPreviousPending) {
      const dupCheck = checkDuplicateAdvanceRequest(loanRecords, targetEmployee.employeeId, requestFormData.neededByDate);
      if (dupCheck.hasDuplicate) {
        const msg = dupCheck.error || DUPLICATE_REQUEST_ERROR_MESSAGE;
        setRequestModalError(msg);
        showFeedback('error', msg);
        return;
      }
    }

    setIsSubmittingLoan(true);
    try {
      const now = new Date();
      const startOffset = elig.policy?.deductionStart === 'CURRENT_MONTH' ? 0 : 1;
      const startDate = new Date(now.getFullYear(), now.getMonth() + startOffset, 1);
      const defaultDeductionMonth = startDate.toLocaleString('en-US', { month: 'short', year: 'numeric' });
      const monthlyEMI = Math.round(requestedAmount / (effectiveMonths || 1));

      const res = await submitLoanRequest({
        employeeId: targetEmployee.employeeId,
        employeeName: `${targetEmployee.firstName} ${targetEmployee.lastName}`,
        department: targetEmployee.department,
        designation: targetEmployee.designation,
        policyId: elig.policy.id,
        policyName: elig.policy.policyName,
        requestType: requestFormData.requestType,
        basicSalary: effectiveSalary,
        eligibleLimitAmount: elig.maxEligibleAmount,
        requestedAmount,
        installmentMonths: effectiveMonths,
        monthlyDeduction: monthlyEMI,
        deductionStartMonth: defaultDeductionMonth,
        purpose: requestFormData.purpose.trim() || 'General Advance Salary Request',
        reasonDetails: requestFormData.reasonDetails,
        neededByDate: requestFormData.neededByDate
      });

      if (res.success) {
        setRequestModalError(null);
        showFeedback('success', effectiveMonths === 1
          ? `Advance Salary request submitted (Ref: ${res.loanId}). ${formatCurrency(requestedAmount)} will be auto-deducted from your ${defaultDeductionMonth} salary.`
          : `Advance Salary request submitted (Ref: ${res.loanId}) for ${effectiveMonths} months (${formatCurrency(monthlyEMI)}/mo starting ${defaultDeductionMonth}).`);
        setIsRequestModalOpen(false);
        if (onCloseQuickAdd) onCloseQuickAdd();
      } else {
        const msg = res.message || 'Unable to submit advance salary request. Please try again.';
        setRequestModalError(msg);
        showFeedback('error', msg);
      }
    } finally {
      setIsSubmittingLoan(false);
    }
  };

  const isAdvanceType = (t?: string) => t === 'Advance Salary' || t === 'Salary Advance';

  // Open Review Modal
  const openReviewModal = (record: LoanRecord) => {
    setReviewModalRecord(record);
    const amt = record.approvedAmount || record.requestedAmount;
    const isFullOnly = activeLoanPolicy?.repaymentType === 'FULL';
    const months = isFullOnly ? 1 : Math.max(1, toNum(record.approvedMonths || record.installmentMonths) || 1);
    const startOffset = activeLoanPolicy?.deductionStart === 'CURRENT_MONTH' ? 0 : 1;
    const defaultStartDate = new Date(new Date().getFullYear(), new Date().getMonth() + startOffset, 1);
    const defaultDeductionMonth = defaultStartDate.toLocaleString('en-US', { month: 'short', year: 'numeric' });
    setReviewFormData({
      action: 'Approve',
      approvedAmount: amt,
      approvedMonths: months,
      monthlyDeduction: months === 1 ? amt : (record.monthlyDeduction || Math.round(amt / months)),
      deductionStartMonth: record.deductionStartMonth || defaultDeductionMonth,
      internalHrNotes: record.internalHrNotes || '',
      employeeVisibleNotes: record.employeeVisibleNotes || '',
      rejectionReason: record.rejectionReason || 'Request does not meet current organizational loan criteria.'
    });
  };

  const handleReviewSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reviewModalRecord) return;
    // Approval / rejection is strictly HR & CEO only (Accounts only disburse)
    if (!isApprovalAuthority) {
      showFeedback('error', 'Only HR or CEO can approve or reject advance salary requests.');
      return;
    }
    if (!isCEOUser && isHrEmployeeRecord(reviewModalRecord.employeeId, reviewModalRecord.employeeName)) {
      showFeedback('error', 'HR staff advance salary requests can be approved or rejected only by CEO.');
      return;
    }

    const res = await reviewLoanRequest(reviewModalRecord.id, {
      action: reviewFormData.action,
      approvedAmount: reviewFormData.action === 'Approve' ? reviewFormData.approvedAmount : undefined,
      approvedMonths: reviewFormData.action === 'Approve' ? reviewFormData.approvedMonths : undefined,
      monthlyDeduction: reviewFormData.action === 'Approve' ? reviewFormData.monthlyDeduction : undefined,
      deductionStartMonth: reviewFormData.action === 'Approve' ? reviewFormData.deductionStartMonth : undefined,
      internalHrNotes: reviewFormData.internalHrNotes,
      employeeVisibleNotes: reviewFormData.employeeVisibleNotes,
      rejectionReason: reviewFormData.action === 'Reject' ? reviewFormData.rejectionReason : undefined
    });

    if (res && res.success === false) {
      showFeedback('error', res.message || 'Unable to save review decision. Please try again.');
      return;
    }

    showFeedback('success', `Request ${reviewModalRecord.id} successfully ${reviewFormData.action === 'Approve' ? 'Approved' : 'Rejected'}!`);
    setReviewModalRecord(null);
  };

  // Open Disbursement Modal
  const openDisbursementModal = (record: LoanRecord) => {
    setDisbursementModalRecord(record);
    setDisbursementFormData({
      disbursedDate: getTodayDateString(),
      disbursedAmount: record.approvedAmount || record.requestedAmount,
      paymentMode: 'NEFT',
      transactionRef: `NEFT-VRM-${Math.floor(10000000 + Math.random() * 90000000)}`,
      notes: 'Disbursed via bank transfer to employee salary account.'
    });
  };

  const handleDisbursementSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!disbursementModalRecord) return;
    // Money hand-over is done strictly by the Accounts team after HR/CEO approval
    if (!isAccountsUser) {
      showFeedback('error', 'Only the Accounts team can disburse approved advance salary amounts.');
      return;
    }

    const res = await disburseLoan(disbursementModalRecord.id, {
      disbursedDate: disbursementFormData.disbursedDate,
      disbursedAmount: disbursementFormData.disbursedAmount,
      paymentMode: disbursementFormData.paymentMode,
      transactionRef: disbursementFormData.transactionRef,
      notes: disbursementFormData.notes
    });

    if (res && res.success === false) {
      showFeedback('error', res.message || 'Unable to disburse advance salary. Please try again.');
      return;
    }

    showFeedback('success', `Loan ${disbursementModalRecord.id} disbursed successfully! Monthly deductions will commence as scheduled.`);
    setDisbursementModalRecord(null);
  };

  // Open Manual Repayment Modal
  const openManualRepaymentModal = (record: LoanRecord) => {
    setManualRepaymentModalRecord(record);
    setManualRepaymentFormData({
      amount: Math.min(record.monthlyDeduction || 10000, record.outstandingBalance),
      repaymentDate: getLocalDateStr(),
      paymentMode: 'Bank Transfer',
      referenceNumber: `TRX-${Date.now().toString().slice(-6)}`,
      notes: 'Direct repayment received.'
    });
  };

  const handleManualRepaymentSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualRepaymentModalRecord) return;

    const res = await recordManualRepayment(manualRepaymentModalRecord.id, {
      amount: Number(manualRepaymentFormData.amount),
      repaymentDate: manualRepaymentFormData.repaymentDate,
      paymentMode: manualRepaymentFormData.paymentMode,
      referenceNumber: manualRepaymentFormData.referenceNumber,
      notes: manualRepaymentFormData.notes
    });

    if (res && res.success === false) {
      showFeedback('error', res.message || 'Unable to record repayment. Please try again.');
      return;
    }

    showFeedback('success', `Manual repayment of ${formatCurrency(manualRepaymentFormData.amount)} recorded successfully!`);
    setManualRepaymentModalRecord(null);
  };

  const formatTenureShort = (months: number) => {
    const n = Math.max(1, Math.round(toNum(months) || 1));
    return `${n} ${n === 1 ? 'Mo' : 'Mos'}`;
  };

  const formatTenureLong = (months: number) => {
    const n = Math.max(1, Math.round(toNum(months) || 1));
    return `${n} ${n === 1 ? 'Month' : 'Months'}`;
  };

  const formatAuditTimestamp = (raw?: string): string => {
    const s = String(raw || '').trim();
    if (!s) return '—';
    if (/^\d{4}-\d{2}-\d{2}T/.test(s)) {
      const dt = new Date(s);
      if (!Number.isNaN(dt.getTime())) {
        return dt.toLocaleString('en-IN', {
          timeZone: 'Asia/Kolkata',
          day: '2-digit',
          month: 'short',
          year: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
          hour12: true,
        });
      }
    }
    const localMatch = s.match(/^(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2})/);
    if (localMatch) {
      const dt = new Date(
        Number(localMatch[1]),
        Number(localMatch[2]) - 1,
        Number(localMatch[3]),
        Number(localMatch[4]),
        Number(localMatch[5])
      );
      if (!Number.isNaN(dt.getTime())) {
        return dt.toLocaleString('en-IN', {
          day: '2-digit',
          month: 'short',
          year: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
          hour12: true,
        });
      }
    }
    return s;
  };

  const formatAuditActor = (performedBy?: string, role?: string): string => {
    const actor = String(performedBy || 'System').trim();
    const r = String(role || '').trim();
    if (!r) return actor;
    const escapedRole = r.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`\\(${escapedRole}\\)$`, 'i').test(actor) || actor.toLowerCase() === r.toLowerCase()) {
      return actor;
    }
    return `${actor} · ${r}`;
  };

  // Status Badge Formatter (single crisp icon, zero duplicate CSS dot)
  const renderStatusBadge = (status: LoanRequestStatus) => {
    switch (status) {
      case 'Pending':
      case 'Under Review':
        return (
          <span className="adv-status-badge pending">
            <Clock size={12} /> {status}
          </span>
        );
      case 'Approved':
        return (
          <span className="adv-status-badge approved">
            <CheckCircle2 size={12} /> Approved (Pending Disb.)
          </span>
        );
      case 'Active':
      case 'Disbursed':
        return (
          <span className="adv-status-badge active">
            <CheckCircle2 size={12} /> Active / Repaying
          </span>
        );
      case 'Closed':
        return (
          <span className="adv-status-badge closed">
            <Receipt size={12} /> Closed (₹0.00 Bal)
          </span>
        );
      case 'Rejected':
        return (
          <span className="adv-status-badge rejected">
            <XCircle size={12} /> Rejected
          </span>
        );
      default:
        return <span className="adv-status-badge pending">{status}</span>;
    }
  };

  const handleDownloadVoucher = (record: LoanRecord) => {
    const columns: ExportColumn[] = [
      { label: 'Parameter', key: 'field' },
      { label: 'Details', key: 'value' }
    ];
    const approvedDate = record.ceoApproval?.approvedAt || record.hrApproval?.approvedAt || record.requestedDate;
    const approver = record.ceoApproval?.approvedBy || record.hrApproval?.approvedBy || 'HR & CEO Executive Approval';
    const data = [
      { field: 'Voucher Reference', value: `ADV-VCHR-${record.id}` },
      { field: 'Sanction / Application Date', value: formatDateDDMMYYYY(approvedDate) },
      { field: 'Employee Code', value: record.employeeId },
      { field: 'Employee Name', value: record.employeeName },
      { field: 'Department', value: record.department },
      { field: 'Designation', value: record.designation },
      { field: 'Advance Request Type', value: record.requestType },
      { field: 'Sanctioned Advance Amount', value: formatCurrency(record.approvedAmount || record.requestedAmount) },
      { field: 'Repayment Tenure', value: `${record.approvedMonths || record.installmentMonths} Months` },
      { field: 'Monthly EMI Recovery', value: formatCurrency(record.monthlyDeduction) },
      { field: 'Current Status', value: record.status },
      { field: 'Approval Authority', value: approver },
      { field: 'Notes / Purpose', value: record.internalHrNotes || record.purpose || 'Approved for advance salary disbursement' }
    ];
    downloadPDF(data, `Advance Salary Payout Voucher - ${record.employeeName}`, `Advance_Voucher_${record.employeeId}_${record.id}`, columns);
  };

  return (
    <div className="adv-page">
      {/* Toast Banner (centered below header so it never overlaps top-right notification toasts or hides behind modals) */}
      {feedbackBanner && (
        <div style={{
          position: 'fixed',
          top: '84px',
          left: '50%',
          transform: 'translateX(-50%)',
          zIndex: 30000,
          maxWidth: 'calc(100vw - 32px)',
          padding: '12px 20px',
          borderRadius: '12px',
          backgroundColor: feedbackBanner.type === 'success' ? '#ECFDF5' : '#FEF2F2',
          border: `1px solid ${feedbackBanner.type === 'success' ? '#A7F3D0' : '#FECACA'}`,
          color: feedbackBanner.type === 'success' ? '#065F46' : '#991B1B',
          boxShadow: '0 10px 25px rgba(15, 23, 42, 0.14)',
          display: 'flex',
          alignItems: 'center',
          gap: '10px',
          fontSize: '0.84rem',
          fontWeight: 700
        }}>
          {feedbackBanner.type === 'success' ? <CheckCircle2 size={18} style={{ flexShrink: 0 }} /> : <AlertCircle size={18} style={{ flexShrink: 0 }} />}
          <span>{feedbackBanner.message}</span>
        </div>
      )}

      {/* Page Header */}
      <div className="adv-header">
        <div style={{ flex: '1 1 auto', minWidth: 0 }}>
          <h1 className="adv-header-title">
            {isViewingAsEmployee ? 'My Advance Salary' : 'Advance Salary Management'}
          </h1>
        </div>

        <div className="adv-header-actions">
          <CalendarMonthYearFilter
            variant="icon"
            month={selectedMonth}
            year={selectedYear}
            onMonthChange={setSelectedMonth}
            onYearChange={setSelectedYear}
            allowAll
          />

          {/* Refresh authoritative Advance Salary data */}
          <button
            type="button"
            className="adv-icon-btn"
            onClick={() => void refreshLoanRecords()}
            disabled={loanRecordsLoading}
            title="Refresh Advance Salary Records"
            aria-label="Refresh Advance Salary Records"
            style={{ cursor: loanRecordsLoading ? 'wait' : 'pointer' }}
          >
            <RefreshCw size={16} className={loanRecordsLoading ? 'animate-spin' : ''} />
          </button>

          {/* Export Report Dropdown (Excel, PDF, CSV) */}
          {!isViewingAsEmployee && (
            <ExportDropdown 
              onExportExcel={handleExportExcel}
              onExportPDF={handleExportPDF}
              onExportCSV={handleExportCSV}
            />
          )}

          {/* Create / Request Advance Salary Button (hidden for CEO) */}
          {!isCEOUser && (
            <button 
              type="button" 
              className="btn btn-primary"
              onClick={openRequestModal}
              title="Request Advance Salary"
              aria-label="Request Advance Salary"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '7px',
                borderRadius: '10px',
                height: '38px',
                padding: '0 14px',
                fontWeight: 700,
                fontSize: '0.82rem',
                backgroundColor: '#0E7490',
                borderColor: '#0E7490',
                cursor: 'pointer',
                boxShadow: '0 2px 8px rgba(14, 116, 144, 0.22)',
                whiteSpace: 'nowrap'
              }}
            >
              <Plus size={16} strokeWidth={2.5} /> Request Advance
            </button>
          )}
        </div>
      </div>

      {/* Authoritative API Load Error Banner — Never mask server errors as 0 records */}
      {loanRecordsError && (
        <div
          role="alert"
          data-testid="advance-salary-error-banner"
          style={{
            padding: '14px 18px',
            borderRadius: '12px',
            backgroundColor: '#FEF2F2',
            border: '1px solid #FECACA',
            color: '#991B1B',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '12px',
            flexWrap: 'wrap'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', fontSize: '0.86rem', fontWeight: 600 }}>
            <AlertCircle size={18} style={{ flexShrink: 0 }} />
            <span>Failed to load advance salary records: {loanRecordsError}</span>
          </div>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => void refreshLoanRecords()}
            disabled={loanRecordsLoading}
            style={{
              borderRadius: '8px',
              padding: '6px 12px',
              fontSize: '0.78rem',
              fontWeight: 700,
              borderColor: '#FCA5A5',
              color: '#991B1B',
              backgroundColor: '#FFFFFF',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px'
            }}
          >
            <RefreshCw size={13} /> Retry
          </button>
        </div>
      )}

      {/* ========================================================
          1. EMPLOYEE SELF-SERVICE VIEW
          ======================================================== */}
      {isViewingAsEmployee ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
          {/* Employee KPI Cards - Desktop */}
          <div className="adv-kpi-grid advance-salary-desktop-kpi">
            <div className="adv-kpi-card">
              <div className="adv-kpi-top">
                <span className="adv-kpi-label">Maximum Eligible Limit</span>
                <div className="adv-kpi-icon teal"><Calculator size={17} /></div>
              </div>
              <div>
                <div className="adv-kpi-value" style={{ color: '#0E7490' }}>
                  {formatCurrency(employeeEligibility.maxEligibleAmount)}
                </div>
                <div className="adv-kpi-sub" style={{ marginTop: '4px' }}>
                  Based on: {employeeEligibility.policy?.maxSalaryPercent ?? 100}% of Monthly Salary ({formatCurrency(employeeEligibility.monthlySalary)})
                </div>
              </div>
            </div>

            <div className="adv-kpi-card">
              <div className="adv-kpi-top">
                <span className="adv-kpi-label">Active Loan Sanctioned</span>
                <div className="adv-kpi-icon blue"><Banknote size={17} /></div>
              </div>
              <div>
                <div className="adv-kpi-value">
                  {myTotalActiveAmount > 0 ? formatCurrency(myTotalActiveAmount) : 'No Active Loan'}
                </div>
                <div className="adv-kpi-sub" style={{ marginTop: '4px' }}>
                  {myActiveLoans.length} active account{myActiveLoans.length === 1 ? '' : 's'}
                </div>
              </div>
            </div>

            <div className="adv-kpi-card">
              <div className="adv-kpi-top">
                <span className="adv-kpi-label">Outstanding Balance</span>
                <div className="adv-kpi-icon amber"><Receipt size={17} /></div>
              </div>
              <div>
                <div className="adv-kpi-value" style={{ color: myTotalOutstanding > 0 ? '#B45309' : '#15803D' }}>
                  {formatCurrency(myTotalOutstanding)}
                </div>
                <div className="adv-kpi-sub" style={{ marginTop: '4px' }}>
                  Remaining recoverable amount
                </div>
              </div>
            </div>

            <div className="adv-kpi-card">
              <div className="adv-kpi-top">
                <span className="adv-kpi-label">Monthly Deduction (EMI)</span>
                <div className="adv-kpi-icon purple"><CreditCard size={17} /></div>
              </div>
              <div>
                <div className="adv-kpi-value">
                  {formatCurrency(myTotalMonthlyEMI)}
                </div>
                <div className="adv-kpi-sub" style={{ marginTop: '4px' }}>
                  Deduction start: {employeeEligibility.policy?.deductionStart === 'CURRENT_MONTH' ? 'Current Month' : 'Next Month'} ({employeeEligibility.policy?.repaymentType === 'FULL' ? 'Full' : `Up to ${employeeEligibility.policy?.maxRepaymentMonths ?? 6} Mos EMI`})
                </div>
              </div>
            </div>
          </div>

          {/* Employee KPI - Mobile 2-Column Summary + Expandable info */}
          <div className="advance-salary-mobile-kpi">
            <div className="advance-salary-summary-2col">
              <div className="advance-salary-summary-box highlight">
                <div className="advance-salary-summary-label">
                  <span>Eligible Limit</span>
                  <Calculator size={13} color="#0E7490" />
                </div>
                <div className="advance-salary-summary-val">{formatCurrency(employeeEligibility.maxEligibleAmount)}</div>
                <div className="advance-salary-summary-caption">Max Policy Limit</div>
              </div>
              <div className="advance-salary-summary-box">
                <div className="advance-salary-summary-label">
                  <span>Outstanding</span>
                  <Receipt size={13} color={myTotalOutstanding > 0 ? '#B45309' : '#166534'} />
                </div>
                <div className="advance-salary-summary-val" style={{ color: myTotalOutstanding > 0 ? '#B45309' : '#166534' }}>
                  {formatCurrency(myTotalOutstanding)}
                </div>
                <div className="advance-salary-summary-caption" style={{ color: '#64748B' }}>To Recover</div>
              </div>
            </div>
            <button 
              type="button" 
              className="advance-salary-expand-btn"
              onClick={() => setIsMobileKpiExpanded(prev => !prev)}
            >
              <span>{isMobileKpiExpanded ? 'Hide Loan Sanction & EMI ▲' : 'View Loan Sanction & Monthly EMI ▼'}</span>
            </button>
            {isMobileKpiExpanded && (
              <div className="advance-salary-summary-2col" style={{ marginTop: '2px' }}>
                <div className="advance-salary-summary-box">
                  <div className="advance-salary-summary-label">
                    <span>Active Loan</span>
                    <Banknote size={13} color="#2563EB" />
                  </div>
                  <div className="advance-salary-summary-val" style={{ fontSize: '1rem' }}>
                    {myTotalActiveAmount > 0 ? formatCurrency(myTotalActiveAmount) : 'None'}
                  </div>
                  <div className="advance-salary-summary-caption" style={{ color: '#64748B' }}>{myActiveLoans.length} active account{myActiveLoans.length === 1 ? '' : 's'}</div>
                </div>
                <div className="advance-salary-summary-box">
                  <div className="advance-salary-summary-label">
                    <span>Monthly EMI</span>
                    <CreditCard size={13} color="#7C3AED" />
                  </div>
                  <div className="advance-salary-summary-val" style={{ fontSize: '1rem' }}>
                    {formatCurrency(myTotalMonthlyEMI)}
                  </div>
                  <div className="advance-salary-summary-caption" style={{ color: '#64748B' }}>Payroll deduction</div>
                </div>
              </div>
            )}
          </div>

          {/* Employee Loan Applications & Active Records Table */}
          <div className="adv-table-card">
            <div style={{ padding: '16px 20px', borderBottom: '1px solid #E7ECF3', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}>
              <div>
                <h3 style={{ fontSize: '1.02rem', fontWeight: 800, margin: 0, color: '#0F172A' }}>
                  My Advance Salary Accounts
                </h3>
                <p style={{ fontSize: '0.78rem', color: '#64748B', margin: '3px 0 0' }}>
                  Statement of your requested amounts, approved terms, monthly deductions, and settlement status.
                </p>
              </div>
              <span className="adv-count-pill">
                <strong style={{ color: '#0E7490' }}>{myLoans.length}</strong> {myLoans.length === 1 ? 'record' : 'records'}
              </span>
            </div>

            {/* Desktop Table View */}
            <div className="table-responsive advance-salary-desktop-table">
              <table className="hrms-table advance-salary-admin-table">
                <thead>
                  <tr>
                    <th>Ref ID</th>
                    <th>Request Date</th>
                    <th>Loan Type</th>
                    <th>Requested Amt</th>
                    <th>Approved Amt</th>
                    <th>Tenure</th>
                    <th>Monthly EMI</th>
                    <th>Outstanding</th>
                    <th>Status</th>
                    <th>Schedule</th>
                  </tr>
                </thead>
                <tbody>
                  {loanRecordsLoading && myLoans.length === 0 ? (
                    <tr>
                      <td colSpan={10} style={{ textAlign: 'center', padding: '40px', color: 'var(--color-text-secondary)' }}>
                        <RefreshCw size={28} color="#0E7490" className="animate-spin" style={{ margin: '0 auto 10px' }} />
                        <div style={{ fontWeight: 700, fontSize: '0.92rem', color: '#1E293B' }}>Loading Advance Salary Records...</div>
                      </td>
                    </tr>
                  ) : loanRecordsError && myLoans.length === 0 ? (
                    <tr>
                      <td colSpan={10} style={{ textAlign: 'center', padding: '40px', color: '#991B1B' }}>
                        <AlertCircle size={34} color="#DC2626" style={{ margin: '0 auto 10px' }} />
                        <div style={{ fontWeight: 700, fontSize: '0.95rem' }}>Unable to Load Advance Salary Records</div>
                        <p style={{ fontSize: '0.8rem', margin: '4px 0 12px' }}>{loanRecordsError}</p>
                        <button type="button" className="btn btn-secondary btn-sm" onClick={() => void refreshLoanRecords()} style={{ borderRadius: '8px' }}>
                          <RefreshCw size={13} /> Retry
                        </button>
                      </td>
                    </tr>
                  ) : myLoans.length === 0 ? (
                    <tr>
                      <td colSpan={10} style={{ textAlign: 'center', padding: '40px', color: 'var(--color-text-secondary)' }}>
                        <Wallet size={36} color="#94A3B8" style={{ margin: '0 auto 12px' }} />
                        <div style={{ fontWeight: 700, fontSize: '0.95rem' }}>No Advance Salary Requests Found</div>
                        <p style={{ fontSize: '0.8rem', margin: '4px 0 0' }}>Click "Request Advance Salary" above to submit a new application.</p>
                      </td>
                    </tr>
                  ) : (
                    myLoans.map(loan => (
                      <tr key={loan.id}>
                        <td><strong style={{ color: '#0E7490' }}>{loan.id}</strong></td>
                        <td style={{ whiteSpace: 'nowrap' }}>{formatDateDDMMYYYY(loan.requestedDate)}</td>
                        <td><span style={{ fontWeight: 600 }}>{loan.requestType}</span></td>
                        <td>{formatCurrency(loan.requestedAmount)}</td>
                        <td>
                          {loan.approvedAmount ? (
                            <strong style={{ color: '#166534' }}>{formatCurrency(loan.approvedAmount)}</strong>
                          ) : (
                            <span style={{ color: '#94A3B8' }}>Pending</span>
                          )}
                        </td>
                        <td>{formatTenureShort(loan.approvedMonths || loan.installmentMonths)}</td>
                        <td>
                          <strong style={{ color: '#0E7490' }}>
                            {formatCurrency(loan.monthlyDeduction)}
                          </strong>
                        </td>
                        <td>
                          <span style={{ 
                            fontWeight: 800, 
                            color: loan.outstandingBalance > 0 ? '#B45309' : '#166534' 
                          }}>
                            {formatCurrency(loan.outstandingBalance)}
                          </span>
                        </td>
                        <td>{renderStatusBadge(loan.status)}</td>
                        <td>
                          <button 
                            type="button" 
                            className="btn btn-secondary btn-sm"
                            onClick={() => setScheduleModalRecord(loan)}
                            style={{ display: 'flex', alignItems: 'center', gap: '6px', borderRadius: '8px', fontSize: '0.74rem' }}
                          >
                            <Calendar size={13} /> View Schedule
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            {/* Mobile Cards View */}
            <div className="advance-salary-mobile-cards" style={{ padding: '12px' }}>
              {loanRecordsLoading && myLoans.length === 0 ? (
                <div style={{ textAlign: 'center', padding: '36px 16px', background: '#FFFFFF', borderRadius: '14px', border: '1px solid #E2E8F0' }}>
                  <RefreshCw size={28} color="#0E7490" className="animate-spin" style={{ margin: '0 auto 10px' }} />
                  <div style={{ fontWeight: 750, fontSize: '0.92rem', color: '#1E293B' }}>Loading Advance Salary Records...</div>
                </div>
              ) : loanRecordsError && myLoans.length === 0 ? (
                <div style={{ textAlign: 'center', padding: '36px 16px', background: '#FEF2F2', borderRadius: '14px', border: '1px solid #FECACA', color: '#991B1B' }}>
                  <AlertCircle size={32} color="#DC2626" style={{ margin: '0 auto 10px' }} />
                  <div style={{ fontWeight: 750, fontSize: '0.92rem' }}>Unable to Load Advance Salary Records</div>
                  <p style={{ fontSize: '0.78rem', margin: '4px 0 14px' }}>{loanRecordsError}</p>
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => void refreshLoanRecords()} style={{ borderRadius: '10px', padding: '8px 16px', fontWeight: 700 }}>
                    <RefreshCw size={14} /> Retry
                  </button>
                </div>
              ) : myLoans.length === 0 ? (
                <div style={{ textAlign: 'center', padding: '36px 16px', background: '#FFFFFF', borderRadius: '14px', border: '1px solid #E2E8F0' }}>
                  <Wallet size={36} color="#94A3B8" style={{ margin: '0 auto 10px' }} />
                  <div style={{ fontWeight: 750, fontSize: '0.92rem', color: '#1E293B' }}>No Advance Salary Requests Found</div>
                  <p style={{ fontSize: '0.78rem', color: '#64748B', margin: '4px 0 14px' }}>Submit an advance request against your eligible limit.</p>
                  {!isCEOUser && (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={openRequestModal}
                      style={{ borderRadius: '10px', padding: '8px 16px', fontWeight: 700 }}
                    >
                      <Plus size={15} /> Request Advance Salary
                    </button>
                  )}
                </div>
              ) : (
                myLoans.map(loan => (
                  <div key={loan.id} className="mobile-advance-card">
                    <div className="mobile-advance-card-header">
                      <div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                          <span style={{ fontWeight: 800, color: '#0E7490', fontSize: '0.84rem' }}>{loan.id}</span>
                          <span style={{ fontSize: '0.72rem', background: '#EFF6FF', color: '#1D4ED8', padding: '2px 6px', borderRadius: '6px', fontWeight: 700 }}>
                            {loan.requestType}
                          </span>
                        </div>
                        <div className="mobile-advance-card-sub">{formatDateDDMMYYYY(loan.requestedDate)}</div>
                      </div>
                      <div>{renderStatusBadge(loan.status)}</div>
                    </div>

                    <div className="mobile-advance-card-grid">
                      <div>
                        <div className="mobile-advance-card-field-label">Requested</div>
                        <div className="mobile-advance-card-field-val" style={{ color: '#0F172A' }}>{formatCurrency(loan.requestedAmount)}</div>
                      </div>
                      <div>
                        <div className="mobile-advance-card-field-label">Approved</div>
                        <div className="mobile-advance-card-field-val" style={{ color: loan.approvedAmount ? '#166534' : '#94A3B8' }}>
                          {loan.approvedAmount ? formatCurrency(loan.approvedAmount) : 'Pending'}
                        </div>
                      </div>
                      <div>
                        <div className="mobile-advance-card-field-label">Monthly EMI</div>
                        <div className="mobile-advance-card-field-val" style={{ color: '#0E7490' }}>{formatCurrency(loan.monthlyDeduction)}</div>
                      </div>
                      <div>
                        <div className="mobile-advance-card-field-label">Outstanding</div>
                        <div className="mobile-advance-card-field-val" style={{ color: loan.outstandingBalance > 0 ? '#B45309' : '#166534' }}>
                          {formatCurrency(loan.outstandingBalance)}
                        </div>
                      </div>
                    </div>

                    <div className="mobile-advance-card-actions">
                      <button 
                        type="button" 
                        className="btn btn-secondary btn-sm"
                        onClick={() => setScheduleModalRecord(loan)}
                        style={{ width: '100%', borderRadius: '10px' }}
                      >
                        <Calendar size={14} /> View Repayment Schedule
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      ) : (
        /* ========================================================
           2. HR & CEO ADMIN MANAGEMENT VIEW
           ======================================================== */
        <div style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
          {/* Admin KPI Cards - Desktop */}
          <div className="adv-kpi-grid advance-salary-desktop-kpi">
            <div
              className={`adv-kpi-card is-clickable${adminTab === 'pending' ? ' is-active' : ''}`}
              onClick={() => setAdminTab(adminTab === 'pending' ? 'all' : 'pending')}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setAdminTab(adminTab === 'pending' ? 'all' : 'pending'); } }}
            >
              <div className="adv-kpi-top">
                <span className="adv-kpi-label">Pending HR/CEO Reviews</span>
                <div className="adv-kpi-icon amber"><Clock size={17} /></div>
              </div>
              <div>
                <div className="adv-kpi-value" style={{ color: adminKPIs.totalPending > 0 ? '#B45309' : '#0F172A' }}>
                  {adminKPIs.totalPending}
                </div>
                <div className="adv-kpi-sub" style={{ marginTop: '4px' }}>
                  Awaiting review &amp; sanction
                </div>
              </div>
            </div>

            <div
              className={`adv-kpi-card is-clickable${adminTab === 'active' ? ' is-active' : ''}`}
              onClick={() => setAdminTab(adminTab === 'active' ? 'all' : 'active')}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setAdminTab(adminTab === 'active' ? 'all' : 'active'); } }}
            >
              <div className="adv-kpi-top">
                <span className="adv-kpi-label">Active Loan Accounts</span>
                <div className="adv-kpi-icon teal"><CheckCircle2 size={17} /></div>
              </div>
              <div>
                <div className="adv-kpi-value" style={{ color: adminKPIs.totalActiveCount > 0 ? '#0E7490' : '#0F172A' }}>
                  {adminKPIs.totalActiveCount}
                </div>
                <div className="adv-kpi-sub" style={{ marginTop: '4px' }}>
                  Under automated salary deduction
                </div>
              </div>
            </div>

            <div
              className="adv-kpi-card is-clickable"
              onClick={() => setAdminTab('all')}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setAdminTab('all'); } }}
            >
              <div className="adv-kpi-top">
                <span className="adv-kpi-label">Total Outstanding Balance</span>
                <div className="adv-kpi-icon blue"><Receipt size={17} /></div>
              </div>
              <div>
                <div className="adv-kpi-value">
                  {formatCurrency(adminKPIs.totalOutstanding)}
                </div>
                <div className="adv-kpi-sub" style={{ marginTop: '4px' }}>
                  Total recoverable company asset
                </div>
              </div>
            </div>

            <div className="adv-kpi-card">
              <div className="adv-kpi-top">
                <span className="adv-kpi-label">Monthly Payroll Deduction Run</span>
                <div className="adv-kpi-icon emerald"><CreditCard size={17} /></div>
              </div>
              <div>
                <div className="adv-kpi-value" style={{ color: adminKPIs.thisMonthDeductions > 0 ? '#059669' : '#0F172A' }}>
                  {formatCurrency(adminKPIs.thisMonthDeductions)}
                </div>
                <div className="adv-kpi-sub" style={{ marginTop: '4px' }}>
                  Scheduled payroll deductions
                </div>
              </div>
            </div>
          </div>

          {/* Admin KPI - Mobile 2-Column Summary + Expandable info */}
          <div className="advance-salary-mobile-kpi">
            <div className="advance-salary-summary-2col">
              <div 
                className="advance-salary-summary-box highlight" 
                onClick={() => setAdminTab('pending')} 
                style={{ cursor: 'pointer', border: adminTab === 'pending' ? '2px solid #0E7490' : undefined }}
              >
                <div className="advance-salary-summary-label">
                  <span>Pending Reviews</span>
                  <Clock size={13} color="#D97706" />
                </div>
                <div className="advance-salary-summary-val" style={{ color: adminKPIs.totalPending > 0 ? '#B45309' : '#0F172A' }}>
                  {adminKPIs.totalPending}
                </div>
                <div className="advance-salary-summary-caption">Awaiting review</div>
              </div>
              <div 
                className="advance-salary-summary-box" 
                onClick={() => setAdminTab('all')} 
                style={{ cursor: 'pointer', border: adminTab === 'all' ? '2px solid #0E7490' : undefined }}
              >
                <div className="advance-salary-summary-label">
                  <span>Total Outstanding</span>
                  <Receipt size={13} color="#0E7490" />
                </div>
                <div className="advance-salary-summary-val">{formatCurrency(adminKPIs.totalOutstanding)}</div>
                <div className="advance-salary-summary-caption" style={{ color: '#64748B' }}>Recoverable balance</div>
              </div>
            </div>
            <button 
              type="button" 
              className="advance-salary-expand-btn"
              onClick={() => setIsMobileKpiExpanded(prev => !prev)}
            >
              <span>{isMobileKpiExpanded ? 'Hide Active Accounts & Deductions ▲' : 'View Active Accounts & Deductions ▼'}</span>
            </button>
            {isMobileKpiExpanded && (
              <div className="advance-salary-summary-2col" style={{ marginTop: '2px' }}>
                <div 
                  className="advance-salary-summary-box"
                  onClick={() => setAdminTab('active')} 
                  style={{ cursor: 'pointer', border: adminTab === 'active' ? '2px solid #0E7490' : undefined }}
                >
                  <div className="advance-salary-summary-label">
                    <span>Active Accounts</span>
                    <CheckCircle2 size={13} color="#166534" />
                  </div>
                  <div className="advance-salary-summary-val">{adminKPIs.totalActiveCount}</div>
                  <div className="advance-salary-summary-caption" style={{ color: '#64748B' }}>Salary deductions</div>
                </div>
                <div className="advance-salary-summary-box">
                  <div className="advance-salary-summary-label">
                    <span>Monthly Deductions</span>
                    <CreditCard size={13} color="#0E7490" />
                  </div>
                  <div className="advance-salary-summary-val">{formatCurrency(adminKPIs.thisMonthDeductions)}</div>
                  <div className="advance-salary-summary-caption" style={{ color: '#64748B' }}>Scheduled run</div>
                </div>
              </div>
            )}
          </div>

          {/* Clean Filter Bar with Unified Dropdowns */}
          <div className="adv-filter-bar">
            <div className="adv-filter-controls">
              {/* Search Bar */}
              <div className="adv-search-box">
                <Search size={15} color="#94A3B8" style={{ flexShrink: 0 }} />
                <input
                  type="text"
                  className="adv-search-input"
                  placeholder="Search employee, ID, purpose..."
                  value={searchQuery}
                  onChange={e => setSearchQuery(e.target.value)}
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 0, color: '#94A3B8', display: 'inline-flex' }}
                    title="Clear search"
                  >
                    <X size={14} />
                  </button>
                )}
              </div>

              {/* Status Dropdown Filter */}
              <select
                id="advance-salary-status-filter"
                className={`adv-select${adminTab !== 'all' ? ' is-filtered' : ''}`}
                value={adminTab}
                onChange={e => setAdminTab(e.target.value as AdminTab)}
                aria-label="Filter records by status"
                style={{ minWidth: '190px' }}
              >
                <option value="all">All Records ({monthScopedLoanRecords.length})</option>
                <option value="pending">Pending Reviews ({adminKPIs.totalPending})</option>
                <option value="approved">Approved (Ready to Disburse) ({monthScopedLoanRecords.filter(r => r.status === 'Approved').length})</option>
                <option value="active">Active Loans ({adminKPIs.totalActiveCount})</option>
                <option value="closed">Closed / Repaid ({adminKPIs.closedCount})</option>
                <option value="rejected">Rejected ({monthScopedLoanRecords.filter(r => r.status === 'Rejected').length})</option>
              </select>

              {/* Department Dropdown */}
              <select
                className={`adv-select${departmentFilter !== 'ALL' ? ' is-filtered' : ''}`}
                value={departmentFilter}
                onChange={e => setDepartmentFilter(e.target.value)}
                aria-label="Filter records by department"
                style={{ minWidth: '148px' }}
              >
                <option value="ALL">All Departments</option>
                {availableDepartments.map(d => (
                  <option key={d} value={d}>{d}</option>
                ))}
              </select>

              {/* Loan Type Dropdown */}
              <select
                className={`adv-select${typeFilter !== 'ALL' ? ' is-filtered' : ''}`}
                value={typeFilter}
                onChange={e => setTypeFilter(e.target.value)}
                aria-label="Filter records by loan type"
                style={{ minWidth: '146px' }}
              >
                <option value="ALL">All Loan Types</option>
                <option value="Advance Salary">Advance Salary</option>
                <option value="Employee Loan">Employee Loan</option>
              </select>

              {/* Clear Filter button */}
              {(departmentFilter !== 'ALL' || typeFilter !== 'ALL' || searchQuery.trim() !== '' || adminTab !== 'all') && (
                <button
                  type="button"
                  onClick={() => {
                    setDepartmentFilter('ALL');
                    setTypeFilter('ALL');
                    setSearchQuery('');
                    setAdminTab('all');
                  }}
                  style={{
                    height: '38px',
                    padding: '0 12px',
                    borderRadius: '10px',
                    border: '1px solid #E2E8F0',
                    background: '#F8FAFC',
                    color: '#475569',
                    fontSize: '0.78rem',
                    fontWeight: 600,
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '5px'
                  }}
                >
                  <X size={13} /> Clear
                </button>
              )}
            </div>

            {/* Showing count */}
            <div className="adv-count-pill">
              Showing <strong style={{ color: '#0E7490' }}>{filteredRecords.length}</strong> of {loanRecords.length} records
            </div>
          </div>

          {/* Admin Table adhering to Standard Table Rules */}
          <div className="adv-table-card">
            <div className="table-responsive advance-salary-desktop-table">
              <table className="hrms-table advance-salary-admin-table">
                <thead>
                  <tr>
                    <th>Employee</th>
                    <th>Department</th>
                    <th>Type</th>
                    <th>Requested</th>
                    <th>Eligible Limit</th>
                    <th>Tenure / EMI</th>
                    <th>Active Loans</th>
                    <th>Date</th>
                    <th>Status</th>
                    <th style={{ textAlign: 'right' }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {loanRecordsLoading && paginatedRecords.length === 0 ? (
                    <tr>
                      <td colSpan={10} style={{ textAlign: 'center', padding: '48px 24px', color: 'var(--color-text-secondary)' }}>
                        <RefreshCw size={28} color="#0E7490" className="animate-spin" style={{ margin: '0 auto 10px' }} />
                        <div style={{ fontWeight: 700, fontSize: '0.95rem', color: '#1E293B' }}>Loading advance salary records...</div>
                      </td>
                    </tr>
                  ) : loanRecordsError && paginatedRecords.length === 0 ? (
                    <tr>
                      <td colSpan={10} style={{ textAlign: 'center', padding: '48px 24px', color: '#991B1B' }}>
                        <AlertCircle size={36} color="#DC2626" style={{ margin: '0 auto 10px' }} />
                        <div style={{ fontWeight: 700, fontSize: '0.95rem' }}>Unable to load advance salary records</div>
                        <p style={{ fontSize: '0.8rem', margin: '4px 0 12px', color: '#991B1B' }}>{loanRecordsError}</p>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => void refreshLoanRecords()}
                          style={{ borderRadius: '8px', padding: '6px 14px', fontWeight: 700 }}
                        >
                          <RefreshCw size={13} /> Retry
                        </button>
                      </td>
                    </tr>
                  ) : paginatedRecords.length === 0 ? (
                    <tr>
                      <td colSpan={10} style={{ textAlign: 'center', padding: '48px 24px', color: 'var(--color-text-secondary)' }}>
                        <Banknote size={36} color="#94A3B8" style={{ margin: '0 auto 10px' }} />
                        <div style={{ fontWeight: 700, fontSize: '0.95rem', color: '#1E293B' }}>No loan requests matching current filter</div>
                        <p style={{ fontSize: '0.8rem', margin: '4px 0 0', color: '#64748B' }}>
                          Try adjusting search terms, department, or selecting another status tab.
                        </p>
                      </td>
                    </tr>
                  ) : (
                    paginatedRecords.map(record => {
                      const isSelected = selectedRowIds.includes(record.id);
                      const empInitials = record.employeeName
                        ? record.employeeName.split(' ').map(n => n[0]).join('').slice(0, 2).toUpperCase()
                        : 'EM';
                      return (
                        <tr 
                          key={record.id}
                          style={{
                            backgroundColor: isSelected ? '#ECFEFF' : undefined,
                            borderLeft: isSelected ? '4px solid #0E7490' : undefined
                          }}
                        >
                          <td>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                              <div style={{
                                width: '34px',
                                height: '34px',
                                borderRadius: '9px',
                                backgroundColor: '#ECFEFF',
                                border: '1px solid #CFFAFE',
                                color: '#0E7490',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                fontWeight: 800,
                                fontSize: '0.76rem',
                                flexShrink: 0
                              }}>
                                {empInitials}
                              </div>
                              <div style={{ minWidth: 0, maxWidth: '152px' }}>
                                <div style={{ fontWeight: 700, color: '#0F172A', fontSize: '0.84rem', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', lineHeight: 1.25 }}>
                                  {record.employeeName}
                                </div>
                                <span style={{ fontSize: '0.69rem', color: '#64748B', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', display: 'block', marginTop: '1px' }} title={`${record.employeeId} · ${record.id}`}>
                                  {record.employeeId} · {record.id}
                                </span>
                              </div>
                            </div>
                          </td>
                          <td>
                            <div style={{ fontSize: '0.8rem', fontWeight: 600, color: '#1E293B', whiteSpace: 'nowrap' }}>{record.department}</div>
                            <span style={{ fontSize: '0.69rem', color: '#64748B', whiteSpace: 'nowrap' }}>{record.designation}</span>
                          </td>
                          <td>
                            <span className={`adv-type-badge ${record.requestType.includes('Advance') ? 'advance' : 'loan'}`}>
                              {(record.requestType as string) === 'Salary Advance' ? 'Advance Salary' : record.requestType}
                            </span>
                          </td>
                          <td className="adv-num" style={{ whiteSpace: 'nowrap' }}>
                            <div style={{ fontWeight: 700, fontSize: '0.84rem', color: '#0F172A' }}>
                              {formatCurrency(record.requestedAmount)}
                            </div>
                            {toNum(record.approvedAmount) > 0 && toNum(record.approvedAmount) !== toNum(record.requestedAmount) && (
                              <div style={{ fontSize: '0.69rem', color: '#15803D', fontWeight: 700 }}>
                                Sanctioned: {formatCurrency(record.approvedAmount)}
                              </div>
                            )}
                          </td>
                          <td className="adv-num" style={{ whiteSpace: 'nowrap' }}>
                            <span style={{ fontSize: '0.82rem', color: '#0E7490', fontWeight: 700 }}>
                              {formatCurrency(record.eligibleLimitAmount)}
                            </span>
                          </td>
                          <td className="adv-num" style={{ whiteSpace: 'nowrap' }}>
                            <div style={{ fontSize: '0.8rem', fontWeight: 650, color: '#1E293B' }}>
                              {formatTenureShort(record.approvedMonths || record.installmentMonths)}
                            </div>
                            <span style={{ fontSize: '0.69rem', color: '#64748B' }}>
                              {formatCurrency(record.monthlyDeduction)}/mo
                            </span>
                          </td>
                          <td style={{ whiteSpace: 'nowrap' }}>
                            <span style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              padding: '3px 7px',
                              borderRadius: '9999px',
                              fontSize: '0.7rem',
                              fontWeight: 700,
                              backgroundColor: '#F1F5F9',
                              color: '#334155',
                              border: '1px solid #E2E8F0',
                              whiteSpace: 'nowrap'
                            }}>
                              {loanRecords.filter(r => String(r.employeeId || '').trim().toLowerCase() === String(record.employeeId || '').trim().toLowerCase() && (r.status === 'Active' || r.status === 'Disbursed') && toNum(r.outstandingBalance) > 0).length} Active
                            </span>
                          </td>
                          <td className="adv-num" style={{ fontSize: '0.76rem', color: '#64748B', whiteSpace: 'nowrap' }}>
                            {formatDateDDMMYYYY(record.requestedDate)}
                          </td>
                          <td style={{ whiteSpace: 'nowrap' }}>{renderStatusBadge(record.status)}</td>
                          <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                            <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: '5px', flexWrap: 'nowrap' }}>
                              {/* Pending Review & Accept Action - Strictly HR and CEO only */}
                              {(record.status === 'Pending' || record.status === 'Under Review') && (
                                isApprovalAuthority ? (
                                  <button 
                                    type="button" 
                                    className="btn btn-primary btn-sm"
                                    onClick={() => openReviewModal(record)}
                                    style={{ 
                                      height: '30px',
                                      padding: '0 10px', 
                                      fontSize: '0.72rem', 
                                      borderRadius: '8px', 
                                      backgroundColor: '#0E7490', 
                                      borderColor: '#0E7490', 
                                      fontWeight: 700,
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      gap: '4px',
                                      whiteSpace: 'nowrap',
                                      boxShadow: '0 1px 4px rgba(14, 116, 144, 0.22)'
                                    }}
                                    title="Review and Accept Request"
                                  >
                                    <Check size={12} strokeWidth={2.5} /> Accept / Review
                                  </button>
                                ) : (
                                  <span style={{ fontSize: '0.7rem', color: '#B45309', fontWeight: 700, padding: '4px 8px', borderRadius: '8px', background: '#FEF3C7', border: '1px solid #FDE68A' }}>
                                    Awaiting HR/CEO
                                  </span>
                                )
                              )}

                              {/* Approved Action - Disburse (hand over amount) strictly by Accounts after HR/CEO approval */}
                              {record.status === 'Approved' && (
                                isAccountsUser ? (
                                  <button 
                                    type="button" 
                                    className="btn btn-primary btn-sm"
                                    onClick={() => openDisbursementModal(record)}
                                    style={{ height: '30px', padding: '0 10px', fontSize: '0.72rem', borderRadius: '8px', backgroundColor: '#0891B2', borderColor: '#0891B2', fontWeight: 700 }}
                                  >
                                    Disburse
                                  </button>
                                ) : (
                                  <span style={{ height: '30px', display: 'inline-flex', alignItems: 'center', fontSize: '0.7rem', color: '#15803D', fontWeight: 700, padding: '0 8px', borderRadius: '8px', background: '#DCFCE7', border: '1px solid #BBF7D0' }}>
                                    {isApprovalAuthority ? 'Sent to Accounts' : 'Approved by HR/CEO'}
                                  </span>
                                )
                              )}

                              {/* Download Voucher Button - Accessible to Accounts & HR/CEO */}
                              {(record.status === 'Approved' || record.status === 'Active' || record.status === 'Disbursed' || record.status === 'Closed') && (
                                <button 
                                  type="button" 
                                  className="btn btn-secondary btn-sm"
                                  onClick={() => handleDownloadVoucher(record)}
                                  style={{ 
                                    height: '30px',
                                    padding: '0 8px', 
                                    fontSize: '0.71rem', 
                                    borderRadius: '8px', 
                                    color: '#0E7490', 
                                    fontWeight: 700, 
                                    border: '1px solid #A5F3FC',
                                    background: '#ECFEFF',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '4px'
                                  }}
                                  title="Download Official Advance Salary Payout Voucher"
                                >
                                  <Download size={12} /> Voucher
                                </button>
                              )}

                              {/* Active -> Manual Repayment Action (HR/CEO/Accounts) */}
                              {(record.status === 'Active' || record.status === 'Disbursed') && record.outstandingBalance > 0 && (isApprovalAuthority || isAccountsUser) && (
                                <button 
                                  type="button" 
                                  className="adv-action-icon-btn"
                                  onClick={() => openManualRepaymentModal(record)}
                                  title="Record Manual Repayment"
                                >
                                  <IndianRupee size={13} />
                                </button>
                              )}

                              {/* View Details / Dossier */}
                              <button 
                                type="button" 
                                className="adv-action-icon-btn"
                                onClick={() => setSelectedRecordForDetail(record)}
                                title="View Dossier & Audits"
                                aria-label={`View dossier for ${record.employeeName}`}
                              >
                                <Eye size={13} />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            {/* Standardized Table Pagination Footer ([5, 10] per VRM Design System) */}
            {filteredRecords.length > 0 && (
              <StandardTablePagination
                currentPage={safePage}
                totalEntries={filteredRecords.length}
                pageSize={pageSize}
                onPageChange={(page) => setCurrentPage(page)}
                onPageSizeChange={(size) => {
                  setPageSize(size);
                  setCurrentPage(1);
                }}
                pageSizeOptions={[5, 10]}
              />
            )}

            {/* Mobile Cards View for Admin */}
            <div className="advance-salary-mobile-cards" style={{ padding: '12px' }}>
              {loanRecordsLoading && paginatedRecords.length === 0 ? (
                <div style={{ textAlign: 'center', padding: '36px 16px', background: '#FFFFFF', borderRadius: '14px', border: '1px solid #E2E8F0' }}>
                  <RefreshCw size={28} color="#0E7490" className="animate-spin" style={{ margin: '0 auto 10px' }} />
                  <div style={{ fontWeight: 750, fontSize: '0.92rem', color: '#1E293B' }}>Loading advance salary records...</div>
                </div>
              ) : loanRecordsError && paginatedRecords.length === 0 ? (
                <div style={{ textAlign: 'center', padding: '36px 16px', background: '#FEF2F2', borderRadius: '14px', border: '1px solid #FECACA', color: '#991B1B' }}>
                  <AlertCircle size={32} color="#DC2626" style={{ margin: '0 auto 10px' }} />
                  <div style={{ fontWeight: 750, fontSize: '0.92rem' }}>Unable to load advance salary records</div>
                  <p style={{ fontSize: '0.78rem', margin: '4px 0 14px' }}>{loanRecordsError}</p>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => void refreshLoanRecords()}
                    style={{ borderRadius: '10px', padding: '8px 16px', fontWeight: 700 }}
                  >
                    <RefreshCw size={14} /> Retry
                  </button>
                </div>
              ) : paginatedRecords.length === 0 ? (
                <div style={{ textAlign: 'center', padding: '36px 16px', background: '#FFFFFF', borderRadius: '14px', border: '1px solid #E2E8F0' }}>
                  <Banknote size={36} color="#94A3B8" style={{ margin: '0 auto 10px' }} />
                  <div style={{ fontWeight: 750, fontSize: '0.92rem', color: '#1E293B' }}>No Loan Requests Found</div>
                  <p style={{ fontSize: '0.78rem', color: '#64748B', margin: '4px 0 14px' }}>Try adjusting search terms, department, or selecting another tab.</p>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      setDepartmentFilter('ALL');
                      setTypeFilter('ALL');
                      setSearchQuery('');
                      setAdminTab('all');
                    }}
                    style={{ borderRadius: '10px', padding: '8px 16px', fontWeight: 650 }}
                  >
                    Reset Filters
                  </button>
                </div>
              ) : (
                paginatedRecords.map(record => {
                  const empInitials = record.employeeName
                    ? record.employeeName.split(' ').map(n => n[0]).join('').slice(0, 2).toUpperCase()
                    : 'EM';
                  return (
                    <div key={record.id} className="mobile-advance-card">
                      <div className="mobile-advance-card-header">
                        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                          <div style={{
                            width: '34px',
                            height: '34px',
                            borderRadius: '8px',
                            backgroundColor: '#ECFEFF',
                            color: '#0E7490',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            fontWeight: 800,
                            fontSize: '0.76rem',
                            flexShrink: 0
                          }}>
                            {empInitials}
                          </div>
                          <div>
                            <div className="mobile-advance-card-title">{record.employeeName}</div>
                            <div className="mobile-advance-card-sub">{record.department} • {record.employeeId}</div>
                          </div>
                        </div>
                        <div>{renderStatusBadge(record.status)}</div>
                      </div>

                      <div style={{ display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' }}>
                        <span style={{ fontSize: '0.72rem', background: '#EFF6FF', color: '#1D4ED8', padding: '2px 8px', borderRadius: '6px', fontWeight: 700 }}>
                          {(record.requestType as string) === 'Salary Advance' ? 'Advance Salary' : record.requestType}
                        </span>
                        <span style={{ fontSize: '0.72rem', color: '#64748B' }}>
                          Ref: <strong style={{ color: '#0E7490' }}>{record.id}</strong>
                        </span>
                        <span style={{ fontSize: '0.72rem', color: '#94A3B8' }}>•</span>
                        <span style={{ fontSize: '0.72rem', color: '#64748B' }}>{formatDateDDMMYYYY(record.requestedDate)}</span>
                      </div>

                      <div className="mobile-advance-card-grid">
                        <div>
                          <div className="mobile-advance-card-field-label">Requested</div>
                          <div className="mobile-advance-card-field-val" style={{ color: '#0F172A' }}>{formatCurrency(record.requestedAmount)}</div>
                        </div>
                        <div>
                          <div className="mobile-advance-card-field-label">Sanctioned</div>
                          <div className="mobile-advance-card-field-val" style={{ color: record.approvedAmount ? '#166534' : '#64748B' }}>
                            {record.approvedAmount ? formatCurrency(record.approvedAmount) : 'Pending Review'}
                          </div>
                        </div>
                        <div>
                          <div className="mobile-advance-card-field-label">Eligible Limit</div>
                          <div className="mobile-advance-card-field-val" style={{ color: '#0E7490' }}>{formatCurrency(record.eligibleLimitAmount)}</div>
                        </div>
                        <div>
                          <div className="mobile-advance-card-field-label">Tenure / EMI</div>
                          <div className="mobile-advance-card-field-val">{record.approvedMonths || record.installmentMonths} Mos • {formatCurrency(record.monthlyDeduction)}/mo</div>
                        </div>
                      </div>

                      <div className="mobile-advance-card-actions">
                        {(record.status === 'Pending' || record.status === 'Under Review') && isApprovalAuthority && (
                          <button 
                            type="button" 
                            className="btn btn-primary btn-sm"
                            onClick={() => openReviewModal(record)}
                            style={{ borderRadius: '8px', fontWeight: 700 }}
                          >
                            <Check size={14} /> Accept / Review
                          </button>
                        )}
                        {record.status === 'Approved' && isAccountsUser && (
                          <button 
                            type="button" 
                            className="btn btn-primary btn-sm"
                            onClick={() => openDisbursementModal(record)}
                            style={{ borderRadius: '8px', backgroundColor: '#0891B2', fontWeight: 700 }}
                          >
                            Disburse
                          </button>
                        )}
                        {(record.status === 'Approved' || record.status === 'Active' || record.status === 'Disbursed' || record.status === 'Closed') && (
                          <button 
                            type="button" 
                            className="btn btn-secondary btn-sm"
                            onClick={() => handleDownloadVoucher(record)}
                            style={{ borderRadius: '8px' }}
                          >
                            <Download size={13} /> Voucher
                          </button>
                        )}
                        <button 
                          type="button" 
                          className="btn btn-secondary btn-sm"
                          onClick={() => setScheduleModalRecord(record)}
                          style={{ borderRadius: '8px' }}
                        >
                          <Calendar size={13} /> Schedule
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* Floating Action Bar (Standard VRM Table Rule) */}
          {selectedRowIds.length > 0 && (
            <div style={{
              position: 'fixed',
              bottom: '24px',
              left: '50%',
              transform: 'translateX(-50%)',
              zIndex: 9000,
              backgroundColor: '#0F172A',
              color: '#FFFFFF',
              padding: '12px 24px',
              borderRadius: '9999px',
              boxShadow: '0 10px 25px rgba(0,0,0,0.25)',
              display: 'flex',
              alignItems: 'center',
              gap: '16px',
              fontSize: '0.85rem',
              fontWeight: 700
            }}>
              <span>{selectedRowIds.length} Selected</span>
              <span style={{ opacity: 0.4 }}>|</span>
              {isApprovalAuthority && (
              <button 
                type="button"
                onClick={() => {
                  const target = loanRecords.find(r => r.id === selectedRowIds[0] && r.status === 'Pending');
                  if (target) openReviewModal(target);
                  else showFeedback('error', 'Select a Pending request to review.');
                }}
                style={{ background: 'none', border: 'none', color: '#38BDF8', cursor: 'pointer', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '6px' }}
              >
                Review &amp; Accept
              </button>
              )}
              <button 
                type="button"
                onClick={() => setSelectedRowIds([])}
                style={{ background: 'none', border: 'none', color: '#94A3B8', cursor: 'pointer', display: 'flex', alignItems: 'center' }}
              >
                ✕
              </button>
            </div>
          )}
        </div>
      )}

      {/* ========================================================
          MODAL 1: REQUEST LOAN MODAL (LIVE VALIDATION & ESTIMATOR)
          ======================================================== */}
      {isRequestModalOpen && (() => {
        const modalEmp = targetEmployee;
        const modalElig = calculateEmployeeLoanEligibility(modalEmp.employeeId);
        const isAdvanceRequest = requestFormData.requestType === 'Advance Salary';
        const effectiveSalary =
          modalElig.monthlySalary ||
          toNum(modalEmp.salaryDetails?.monthlyCtc) ||
          toNum((modalEmp as any).monthlyCtc) ||
          toNum(modalEmp.grossSalary) ||
          (toNum(modalEmp.basicSalary) > 0 ? Math.round(toNum(modalEmp.basicSalary) / 0.4) : 0);
        const advanceMaxEligible = modalElig.maxEligibleAmount > 0 ? modalElig.maxEligibleAmount : effectiveSalary;
        const policyRepayType = modalElig?.policy?.repaymentType || 'MONTHLY_EMI';
        const isFullRecoveryOnly = policyRepayType === 'FULL' && isAdvanceRequest;
        const minRepayMonths = Math.max(1, toNum(modalElig?.policy?.minRepaymentMonths) || 1);
        const maxRepayMonths = Math.max(minRepayMonths, toNum(modalElig?.policy?.maxRepaymentMonths) || 6);
        const startOffset = modalElig?.policy?.deductionStart === 'CURRENT_MONTH' ? 0 : 1;
        const nextSalaryMonthLabel = new Date(new Date().getFullYear(), new Date().getMonth() + startOffset, 1)
          .toLocaleString('en-US', { month: 'long', year: 'numeric' });
        const activeMonths = isFullRecoveryOnly ? 1 : Math.max(1, toNum(requestFormData.installmentMonths) || 1);
        const liveMonthlyEmi = Math.round(toNum(requestFormData.requestedAmount) / activeMonths);
        const isReasonRequired = modalElig?.policy?.reasonRequired ?? true;

        return (
          <div className="modal-overlay" style={{ zIndex: 20000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '16px' }}>
            <div className="modal-content" style={{ maxWidth: '640px', width: '95%', borderRadius: '20px', maxHeight: 'calc(100dvh - 24px)', display: 'flex', flexDirection: 'column', backgroundColor: '#ffffff', boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.25)', overflow: 'hidden' }}>
              {/* Pinned Modal Header */}
              <div className="modal-header" style={{ padding: '20px 24px', borderBottom: '1px solid #E2E8F0', display: 'flex', alignItems: 'center', justifyContent: 'space-between', backgroundColor: '#ffffff', flexShrink: 0 }}>
                <div>
                  <h3 style={{ fontSize: '1.2rem', fontWeight: 800, margin: 0, color: 'var(--color-text-primary)' }}>
                    {isAdvanceRequest ? 'Request Advance Salary' : 'Request Employee Loan'}
                  </h3>
                  <p style={{ fontSize: '0.78rem', color: 'var(--color-text-secondary)', margin: '3px 0 0' }}>
                    Calculated against your monthly salary: {formatCurrency(effectiveSalary)} ({modalElig?.policy?.maxSalaryPercent ?? 100}% Policy Limit)
                  </p>
                </div>
                <button 
                  type="button" 
                  onClick={() => {
                    setIsRequestModalOpen(false);
                    if (onCloseQuickAdd) onCloseQuickAdd();
                  }}
                  style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#64748B', display: 'flex', alignItems: 'center', justifyContent: 'center', width: '32px', height: '32px', borderRadius: '8px', padding: 0 }}
                  aria-label="Close modal"
                >
                  <X size={20} />
                </button>
              </div>

              {/* Scrollable Modal Body */}
              <div className="modal-body" style={{ padding: '20px 24px', overflowY: 'auto', flex: '1 1 auto' }}>
                <form id="advance-salary-request-form" onSubmit={handleRequestSubmit} onKeyDown={handleFormKeyDown} style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>

                  {/* Submission Error Alert (always visible inside modal above overlay) */}
                  {requestModalError && (
                    <div
                      role="alert"
                      data-testid="advance-salary-submit-error"
                      style={{
                        padding: '12px 16px',
                        backgroundColor: '#FEF2F2',
                        border: '1px solid #FECACA',
                        borderRadius: '10px',
                        display: 'flex',
                        alignItems: 'flex-start',
                        gap: '10px',
                        fontSize: '0.82rem',
                        fontWeight: 600,
                        color: '#991B1B'
                      }}
                    >
                      <AlertCircle size={18} style={{ flexShrink: 0, marginTop: '1px' }} />
                      <span>{requestModalError}</span>
                    </div>
                  )}

                  {/* Ineligibility Alert */}
                  {!modalElig.isEligible && (
                    <div style={{
                      padding: '12px 16px',
                      backgroundColor: '#FEF3C7',
                      border: '1px solid #FDE68A',
                      borderRadius: '10px',
                      display: 'flex',
                      alignItems: 'flex-start',
                      gap: '10px',
                      fontSize: '0.8rem',
                      color: '#92400E'
                    }}>
                      <AlertCircle size={18} style={{ flexShrink: 0, marginTop: '2px' }} />
                      <div>
                        <strong style={{ display: 'block', marginBottom: '2px' }}>Policy Notice:</strong>
                        <span>{modalElig.ineligibleReason}</span>
                      </div>
                    </div>
                  )}

                  {/* Perfectly Balanced Row 1 */}
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '16px' }}>
                    <div className="form-group" style={{ marginBottom: 0 }}>
                      <label style={{ fontSize: '0.82rem', fontWeight: 700, color: '#334155', marginBottom: '6px', display: 'block' }}>
                        Request Type <span style={{ color: '#EF4444' }}>*</span>
                      </label>
                      <select 
                        className="form-control"
                        value={requestFormData.requestType}
                        onChange={e => {
                          const nextType = e.target.value as 'Advance Salary' | 'Employee Loan';
                          const nextFullOnly = policyRepayType === 'FULL' && nextType === 'Advance Salary';
                          setRequestFormData(prev => ({
                            ...prev,
                            requestType: nextType,
                            installmentMonths: nextFullOnly ? 1 : Math.min(Math.max(prev.installmentMonths || maxRepayMonths, minRepayMonths), maxRepayMonths),
                            requestedAmount: Math.min(prev.requestedAmount || 0, advanceMaxEligible)
                          }));
                        }}
                        style={{ height: '42px', borderRadius: '10px', border: '1px solid #CBD5E1', fontSize: '0.85rem' }}
                      >
                        <option value="Advance Salary">Advance Salary</option>
                        <option value="Employee Loan">Employee Loan</option>
                      </select>
                    </div>

                    <div className="form-group" style={{ marginBottom: 0 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                        <label style={{ fontSize: '0.82rem', fontWeight: 700, color: '#334155', margin: 0 }}>
                          Requested Amount (₹) <span style={{ color: '#EF4444' }}>*</span>
                        </label>
                        <span style={{ fontSize: '0.72rem', color: '#0E7490', fontWeight: 600 }}>
                          Max: {formatCurrency(advanceMaxEligible)}
                        </span>
                      </div>
                      <input 
                        type="text"
                        inputMode="numeric"
                        placeholder={`Up to ${formatCurrency(advanceMaxEligible)}`}
                        required
                        className="form-control"
                        value={requestFormData.requestedAmount > 0 ? requestFormData.requestedAmount : ''}
                        onChange={e => {
                          const digitsOnly = e.target.value.replace(/\D/g, '');
                          if (!digitsOnly) {
                            setRequestFormData(prev => ({ ...prev, requestedAmount: 0 }));
                            return;
                          }
                          let numVal = Number(digitsOnly);
                          if (numVal > advanceMaxEligible) {
                            numVal = advanceMaxEligible;
                          }
                          setRequestFormData(prev => ({
                            ...prev,
                            requestedAmount: numVal
                          }));
                        }}
                        style={{ height: '42px', borderRadius: '10px', border: '1px solid #CBD5E1', fontSize: '0.85rem' }}
                      />
                    </div>
                  </div>

                  {/* Perfectly Balanced Row 2 */}
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '16px' }}>
                    {isFullRecoveryOnly ? (
                      <div className="form-group" style={{ marginBottom: 0 }}>
                        <label style={{ fontSize: '0.82rem', fontWeight: 700, color: '#334155', marginBottom: '6px', display: 'block' }}>
                          Recovery
                        </label>
                        <div
                          id="advance-salary-recovery-info"
                          style={{
                            minHeight: '42px',
                            padding: '8px 12px',
                            borderRadius: '10px',
                            border: '1px solid #A5F3FC',
                            backgroundColor: '#ECFEFF',
                            display: 'flex',
                            flexDirection: 'column',
                            justifyContent: 'center',
                            gap: '2px'
                          }}
                        >
                          <span style={{ fontSize: '0.84rem', fontWeight: 700, color: '#0E7490' }}>
                            Full deduction · {nextSalaryMonthLabel} salary
                          </span>
                          <span style={{ fontSize: '0.72rem', color: '#64748B' }}>
                            {formatCurrency(toNum(requestFormData.requestedAmount))} auto-deducted at {nextSalaryMonthLabel} payroll
                          </span>
                        </div>
                      </div>
                    ) : (
                    <div className="form-group" style={{ marginBottom: 0 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                        <label htmlFor="repayment-period-months" style={{ fontSize: '0.82rem', fontWeight: 700, color: '#334155', margin: 0 }}>
                          Repayment Period (Months) <span style={{ color: '#EF4444' }}>*</span>
                        </label>
                        <span style={{ fontSize: '0.72rem', color: '#0E7490', fontWeight: 600 }}>
                          Allowed: {minRepayMonths}–{maxRepayMonths} mos
                        </span>
                      </div>
                      <input 
                        id="repayment-period-months"
                        type="text"
                        inputMode="numeric"
                        pattern="[0-9]*"
                        required
                        className="form-control"
                        value={requestFormData.installmentMonths > 0 ? requestFormData.installmentMonths : ''}
                        onChange={e => {
                          const months = normalizeRepaymentMonthsInput(e.target.value, maxRepayMonths, minRepayMonths);
                          setRequestFormData(prev => ({ ...prev, installmentMonths: months }));
                        }}
                        onBlur={() => {
                          const current = Number(requestFormData.installmentMonths);
                          const months = (!current || isNaN(current) || current < minRepayMonths)
                            ? minRepayMonths
                            : Math.min(current, maxRepayMonths);
                          setRequestFormData(prev => ({ ...prev, installmentMonths: months }));
                        }}
                        style={{ height: '42px', borderRadius: '10px', border: '1px solid #CBD5E1', fontSize: '0.85rem' }}
                      />
                      <span style={{ fontSize: '0.69rem', color: '#0E7490', fontWeight: 600, display: 'block', marginTop: '3px' }}>
                        Monthly EMI: {formatCurrency(liveMonthlyEmi)}/mo × {activeMonths} {activeMonths === 1 ? 'month' : 'months'} · Starts {nextSalaryMonthLabel}
                      </span>
                    </div>
                    )}

                    <div className="form-group" style={{ marginBottom: 0 }}>
                      <label style={{ fontSize: '0.82rem', fontWeight: 700, color: '#334155', marginBottom: '6px', display: 'block' }}>
                        Funds Needed By Date (Future Date Only) <span style={{ color: '#EF4444' }}>*</span>
                      </label>
            <DateInput
                        required
                        className="form-control"
                        min={getFutureRequestDateString()}
                        value={requestFormData.neededByDate}
                        onChange={e => {
                          const requestDate = getFutureRequestDateString();
                          const selectedDate = e.target.value;
                          setRequestFormData({
                            ...requestFormData,
                            neededByDate: !selectedDate || selectedDate < requestDate ? requestDate : selectedDate
                          });
                        }}
                        onBlur={() => {
                          const requestDate = getFutureRequestDateString();
                          if (!requestFormData.neededByDate || requestFormData.neededByDate < requestDate) {
                            setRequestFormData(prev => ({
                              ...prev,
                              neededByDate: requestDate
                            }));
                          }
                        }}
                        style={{ height: '42px', borderRadius: '10px', border: '1px solid #CBD5E1', fontSize: '0.85rem' }}
                      />
                      <span style={{ fontSize: '0.69rem', color: '#64748B', display: 'block', marginTop: '3px' }}>
                        Allowed: {formatDateDDMMYYYY(getFutureRequestDateString())} onwards. Past dates blocked.
                      </span>
                    </div>
                  </div>

                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label style={{ fontSize: '0.82rem', fontWeight: 700, color: '#334155', marginBottom: '6px', display: 'block' }}>
                      Purpose / Reason {isReasonRequired && <span style={{ color: '#EF4444' }}>*</span>}
                    </label>
                    <input 
                      type="text"
                      required={isReasonRequired}
                      placeholder="e.g. Medical Emergency, Higher Education, Home Renovation"
                      className="form-control"
                      value={requestFormData.purpose}
                      onChange={e => setRequestFormData({ ...requestFormData, purpose: e.target.value })}
                      onKeyDown={preventSpaceEnterPropagation}
                      style={{ height: '42px', borderRadius: '10px', border: '1px solid #CBD5E1', fontSize: '0.85rem' }}
                    />
                  </div>

                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label style={{ fontSize: '0.82rem', fontWeight: 700, color: '#334155', marginBottom: '6px', display: 'block' }}>
                      Additional Details & Notes (Optional)
                    </label>
                    <textarea 
                      rows={2}
                      placeholder="Specify hospital name, admission date, or urgency details..."
                      className="form-control"
                      value={requestFormData.reasonDetails}
                      onChange={e => setRequestFormData({ ...requestFormData, reasonDetails: e.target.value })}
                      onKeyDown={preventSpaceEnterPropagation}
                      style={{ borderRadius: '10px', border: '1px solid #CBD5E1', fontSize: '0.85rem', resize: 'vertical' }}
                    />
                  </div>

                </form>
              </div>

              {/* Pinned Modal Footer (Always Visible) */}
              <div className="modal-footer" style={{ padding: '16px 24px', borderTop: '1px solid #E2E8F0', backgroundColor: '#F8FAFC', display: 'flex', justifyContent: 'flex-end', gap: '12px', flexShrink: 0 }}>
                <button 
                  type="button" 
                  className="btn btn-secondary"
                  onClick={() => {
                    setIsRequestModalOpen(false);
                    if (onCloseQuickAdd) onCloseQuickAdd();
                  }}
                  style={{ borderRadius: '10px', padding: '9px 18px', fontWeight: 600, fontSize: '0.85rem' }}
                >
                  Cancel
                </button>
                <button 
                  type="submit" 
                  form="advance-salary-request-form"
                  disabled={isSubmittingLoan}
                  className="btn btn-primary"
                  style={{ 
                    borderRadius: '10px', 
                    padding: '9px 20px', 
                    fontWeight: 700, 
                    fontSize: '0.85rem', 
                    display: 'inline-flex', 
                    alignItems: 'center', 
                    gap: '8px', 
                    backgroundColor: '#0E7490', 
                    borderColor: '#0E7490',
                    opacity: isSubmittingLoan ? 0.7 : 1,
                    cursor: isSubmittingLoan ? 'not-allowed' : 'pointer'
                  }}
                >
                  <Send size={15} /> {isSubmittingLoan ? 'Submitting...' : 'Submit Advance Salary Request'}
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* ========================================================
          MODAL 2: HR / CEO REVIEW & APPROVAL MODAL (CLEAN CENTERED DIALOG)
          ======================================================== */}
      {reviewModalRecord && (
        <div 
          className="modal-overlay" 
          style={{ 
            zIndex: 20000,
            backgroundColor: 'rgba(15, 23, 42, 0.55)',
            backdropFilter: 'blur(5px)',
            padding: isReviewFullScreen ? '14px' : '20px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center'
          }}
        >
          <div 
            className="modal-content" 
            style={{ 
              width: isReviewFullScreen ? '96vw' : '100%',
              maxWidth: isReviewFullScreen ? '1120px' : '760px',
              height: isReviewFullScreen ? '92vh' : 'auto',
              maxHeight: isReviewFullScreen ? '92dvh' : 'calc(100dvh - 36px)',
              borderRadius: '20px',
              backgroundColor: '#FFFFFF',
              boxShadow: '0 24px 48px -12px rgba(15, 23, 42, 0.22)',
              border: '1px solid #E7ECF3',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
              transition: 'all 0.2s cubic-bezier(0.16, 1, 0.3, 1)'
            }}
          >
            {/* Fixed Header */}
            <div className="modal-header" style={{ 
              padding: '18px 24px', 
              borderBottom: '1px solid #E7ECF3', 
              display: 'flex', 
              alignItems: 'center', 
              justifyContent: 'space-between',
              flexShrink: 0,
              background: '#FFFFFF',
              gap: '14px'
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px', minWidth: 0, flex: 1 }}>
                <div style={{ 
                  width: '40px', 
                  height: '40px', 
                  borderRadius: '12px', 
                  background: '#ECFEFF', 
                  border: '1px solid #CFFAFE', 
                  display: 'flex', 
                  alignItems: 'center', 
                  justifyContent: 'center',
                  flexShrink: 0
                }}>
                  <ShieldCheck size={20} color="#0E7490" />
                </div>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                    <h3 style={{ fontSize: '1.1rem', fontWeight: 800, margin: 0, color: '#0F172A', whiteSpace: 'nowrap' }}>
                      Review Advance Request
                    </h3>
                    <span style={{ 
                      fontSize: '0.73rem', 
                      fontWeight: 700, 
                      padding: '2px 8px', 
                      borderRadius: '6px',
                      background: '#F1F5F9',
                      color: '#0E7490',
                      border: '1px solid #E2E8F0',
                      whiteSpace: 'nowrap'
                    }}>
                      {reviewModalRecord.id}
                    </span>
                    <span className="adv-status-badge pending">
                      <Clock size={11} /> Pending Review
                    </span>
                  </div>
                  <p style={{ fontSize: '0.78rem', color: '#64748B', margin: '3px 0 0', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    Applicant: <strong style={{ color: '#1E293B' }}>{reviewModalRecord.employeeName}</strong> ({reviewModalRecord.employeeId}) · {reviewModalRecord.department}
                  </p>
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0 }}>
                <button 
                  type="button" 
                  className="adv-action-icon-btn"
                  onClick={() => setIsReviewFullScreen(!isReviewFullScreen)}
                  title={isReviewFullScreen ? 'Restore compact modal' : 'Expand to full screen'}
                >
                  {isReviewFullScreen ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
                </button>
                <button 
                  type="button" 
                  className="adv-action-icon-btn"
                  onClick={() => setReviewModalRecord(null)}
                  title="Close"
                  aria-label="Close review modal"
                >
                  <X size={16} />
                </button>
              </div>
            </div>

            {/* Scrollable Form Body */}
            <form onSubmit={handleReviewSubmit} onKeyDown={handleFormKeyDown} style={{ display: 'flex', flexDirection: 'column', flex: 1, overflow: 'hidden', margin: 0 }}>
              <div style={{ 
                flex: 1, 
                overflowY: 'auto', 
                padding: '20px 24px', 
                background: '#F7F9FC',
                display: 'flex',
                flexDirection: 'column',
                gap: '16px'
              }}>
                {/* Applicant Summary Strip */}
                <div style={{ 
                  padding: '16px 18px', 
                  backgroundColor: '#FFFFFF', 
                  borderRadius: '14px', 
                  border: '1px solid #E7ECF3',
                  display: 'grid',
                  gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
                  gap: '12px'
                }}>
                  <div>
                    <span style={{ color: '#64748B', fontSize: '0.71rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', display: 'block', marginBottom: '4px' }}>Requested Amount</span>
                    <div className="adv-num" style={{ fontWeight: 800, fontSize: '1.12rem', color: '#0F172A' }}>{formatCurrency(reviewModalRecord.requestedAmount)}</div>
                  </div>
                  <div>
                    <span style={{ color: '#64748B', fontSize: '0.71rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', display: 'block', marginBottom: '4px' }}>Eligible Limit</span>
                    <div className="adv-num" style={{ fontWeight: 800, fontSize: '1.12rem', color: '#0E7490' }}>{formatCurrency(reviewModalRecord.eligibleLimitAmount)}</div>
                  </div>
                  <div>
                    <span style={{ color: '#64748B', fontSize: '0.71rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', display: 'block', marginBottom: '4px' }}>Tenure Requested</span>
                    <div style={{ fontWeight: 800, fontSize: '1.12rem', color: '#0F172A' }}>{formatTenureLong(reviewModalRecord.installmentMonths)}</div>
                  </div>
                  <div style={{ gridColumn: 'span 3', borderTop: '1px solid #F1F5F9', paddingTop: '10px' }}>
                    <span style={{ color: '#64748B', fontSize: '0.71rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', display: 'block', marginBottom: '3px' }}>Purpose &amp; Context</span>
                    <div style={{ fontWeight: 600, fontSize: '0.84rem', color: '#1E293B' }}>{reviewModalRecord.purpose}</div>
                    {reviewModalRecord.reasonDetails && (
                      <div style={{ fontSize: '0.76rem', color: '#64748B', marginTop: '3px', lineHeight: 1.4 }}>{reviewModalRecord.reasonDetails}</div>
                    )}
                  </div>
                </div>

                {/* Action Decision Toggle */}
                <div style={{ 
                  background: '#FFFFFF', 
                  borderRadius: '14px', 
                  border: '1px solid #E7ECF3', 
                  padding: '14px 18px'
                }}>
                  <label style={{ fontSize: '0.71rem', fontWeight: 700, color: '#64748B', marginBottom: '10px', display: 'block', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                    Select Action Decision
                  </label>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '12px' }}>
                    <button
                      type="button"
                      onClick={() => setReviewFormData({ ...reviewFormData, action: 'Approve' })}
                      style={{
                        padding: '11px 14px',
                        borderRadius: '12px',
                        border: reviewFormData.action === 'Approve' ? '1.5px solid #0E7490' : '1px solid #E2E8F0',
                        backgroundColor: reviewFormData.action === 'Approve' ? '#ECFEFF' : '#FFFFFF',
                        color: reviewFormData.action === 'Approve' ? '#0E7490' : '#475569',
                        fontWeight: 700,
                        fontSize: '0.85rem',
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: '8px',
                        transition: 'all 0.15s ease',
                        boxShadow: reviewFormData.action === 'Approve' ? '0 2px 8px rgba(14, 116, 144, 0.12)' : 'none'
                      }}
                    >
                      <CheckCircle2 size={17} /> Accept / Approve Request
                    </button>
                    <button
                      type="button"
                      onClick={() => setReviewFormData({ ...reviewFormData, action: 'Reject' })}
                      style={{
                        padding: '11px 14px',
                        borderRadius: '12px',
                        border: reviewFormData.action === 'Reject' ? '1.5px solid #EF4444' : '1px solid #E2E8F0',
                        backgroundColor: reviewFormData.action === 'Reject' ? '#FEF2F2' : '#FFFFFF',
                        color: reviewFormData.action === 'Reject' ? '#DC2626' : '#475569',
                        fontWeight: 700,
                        fontSize: '0.85rem',
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: '8px',
                        transition: 'all 0.15s ease',
                        boxShadow: reviewFormData.action === 'Reject' ? '0 2px 8px rgba(239, 68, 68, 0.12)' : 'none'
                      }}
                    >
                      <XCircle size={17} /> Reject Request
                    </button>
                  </div>
                </div>

                {/* Form Controls Card */}
                <div style={{ 
                  background: '#FFFFFF', 
                  borderRadius: '14px', 
                  border: '1px solid #E7ECF3', 
                  padding: '18px'
                }}>
                  {reviewFormData.action === 'Approve' ? (
                    <div style={{ display: 'grid', gridTemplateColumns: isReviewFullScreen ? 'repeat(4, minmax(0, 1fr))' : 'repeat(2, minmax(0, 1fr))', gap: '14px' }}>
                      <div className="form-group" style={{ marginBottom: 0 }}>
                        <label style={{ fontSize: '0.76rem', fontWeight: 700, color: '#334155', marginBottom: '6px', display: 'block' }}>
                          Approved Amount (₹) <span style={{ color: '#EF4444' }}>*</span>
                        </label>
                        <input 
                          type="number"
                          max={reviewModalRecord.eligibleLimitAmount}
                          className="form-control adv-modal-input adv-num"
                          value={reviewFormData.approvedAmount}
                          onChange={e => {
                            const amt = Number(e.target.value);
                            const isFullOnly = activeLoanPolicy?.repaymentType === 'FULL';
                            setReviewFormData({
                              ...reviewFormData,
                              approvedAmount: amt,
                              monthlyDeduction: isFullOnly
                                ? amt
                                : Math.round(amt / (reviewFormData.approvedMonths || 1))
                            });
                          }}
                        />
                      </div>

                      {activeLoanPolicy?.repaymentType === 'FULL' ? (
                        <div className="form-group" style={{ marginBottom: 0 }}>
                          <label style={{ fontSize: '0.76rem', fontWeight: 700, color: '#334155', marginBottom: '6px', display: 'block' }}>
                            Recovery
                          </label>
                          <input
                            type="text"
                            readOnly
                            className="form-control adv-modal-input"
                            value="Full deduction (1 Month)"
                            style={{ backgroundColor: '#ECFEFF', color: '#0E7490', fontWeight: 700, borderColor: '#A5F3FC' }}
                          />
                        </div>
                      ) : (
                      <div className="form-group" style={{ marginBottom: 0 }}>
                        <label style={{ fontSize: '0.76rem', fontWeight: 700, color: '#334155', marginBottom: '6px', display: 'block' }}>
                          Approved Tenure (Months) <span style={{ color: '#EF4444' }}>*</span>
                        </label>
                        <input 
                          type="number"
                          min={1}
                          max={activeLoanPolicy?.maxRepaymentMonths || 36}
                          className="form-control adv-modal-input adv-num"
                          value={reviewFormData.approvedMonths}
                          onChange={e => {
                            const m = Math.max(1, Number(e.target.value) || 1);
                            setReviewFormData({
                              ...reviewFormData,
                              approvedMonths: m,
                              monthlyDeduction: Math.round(reviewFormData.approvedAmount / m)
                            });
                          }}
                        />
                      </div>
                      )}

                      <div className="form-group" style={{ marginBottom: 0 }}>
                        <label style={{ fontSize: '0.76rem', fontWeight: 700, color: '#334155', marginBottom: '6px', display: 'block' }}>
                          {activeLoanPolicy?.repaymentType === 'FULL' ? 'Deduction Amount (₹)' : 'Monthly Deduction (₹)'}
                        </label>
                        <input 
                          type="number"
                          className="form-control adv-modal-input adv-num"
                          value={reviewFormData.monthlyDeduction}
                          readOnly={activeLoanPolicy?.repaymentType === 'FULL'}
                          onChange={e => setReviewFormData({ ...reviewFormData, monthlyDeduction: Number(e.target.value) })}
                        />
                      </div>

                      <div className="form-group" style={{ marginBottom: 0 }}>
                        <label style={{ fontSize: '0.76rem', fontWeight: 700, color: '#334155', marginBottom: '6px', display: 'block' }}>
                          Deduction Start Month
                        </label>
                        <select 
                          className="form-control adv-modal-input"
                          value={reviewFormData.deductionStartMonth}
                          onChange={e => setReviewFormData({ ...reviewFormData, deductionStartMonth: e.target.value })}
                        >
                          {upcomingPayrollCycles.map(c => (
                            <option key={c.val} value={c.val}>{c.label}</option>
                          ))}
                        </select>
                      </div>

                      <div className="form-group" style={{ gridColumn: isReviewFullScreen ? 'span 2' : 'span 1', marginBottom: 0 }}>
                        <label style={{ fontSize: '0.76rem', fontWeight: 700, color: '#334155', marginBottom: '6px', display: 'block' }}>
                          Employee Visible Notes
                        </label>
                        <input 
                          type="text"
                          className="form-control adv-modal-input"
                          placeholder="e.g. Approved. Funds will be credited after verification."
                          value={reviewFormData.employeeVisibleNotes}
                          onChange={e => setReviewFormData({ ...reviewFormData, employeeVisibleNotes: e.target.value })}
                        />
                      </div>

                      <div className="form-group" style={{ gridColumn: isReviewFullScreen ? 'span 2' : 'span 1', marginBottom: 0 }}>
                        <label style={{ fontSize: '0.76rem', fontWeight: 700, color: '#334155', marginBottom: '6px', display: 'block' }}>
                          Internal HR Confidential Notes
                        </label>
                        <input 
                          type="text"
                          className="form-control adv-modal-input"
                          placeholder="Verified salary and tenure. Sanction recommended."
                          value={reviewFormData.internalHrNotes}
                          onChange={e => setReviewFormData({ ...reviewFormData, internalHrNotes: e.target.value })}
                        />
                      </div>
                    </div>
                  ) : (
                    <div className="form-group" style={{ marginBottom: 0 }}>
                      <label style={{ fontSize: '0.76rem', fontWeight: 700, color: '#334155', marginBottom: '6px', display: 'block' }}>
                        Rejection Reason <span style={{ color: '#EF4444' }}>*</span>
                      </label>
                      <textarea 
                        rows={3}
                        className="form-control"
                        required
                        placeholder="Please specify detailed rationale for rejecting this loan request..."
                        value={reviewFormData.rejectionReason}
                        onChange={e => setReviewFormData({ ...reviewFormData, rejectionReason: e.target.value })}
                        onKeyDown={preventSpaceEnterPropagation}
                        style={{ borderRadius: '10px', border: '1px solid #CBD5E1', fontSize: '0.85rem', padding: '10px 12px', resize: 'vertical' }}
                      />
                    </div>
                  )}
                </div>
              </div>

              {/* Fixed Footer Actions */}
              <div style={{ 
                padding: '14px 24px', 
                borderTop: '1px solid #E7ECF3', 
                background: '#FFFFFF',
                flexShrink: 0,
                display: 'flex', 
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '12px'
              }}>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '0.78rem', color: '#64748B' }}>
                  <span>Action Selected:</span>
                  <span style={{
                    padding: '2px 9px',
                    borderRadius: '9999px',
                    fontWeight: 700,
                    fontSize: '0.74rem',
                    backgroundColor: reviewFormData.action === 'Approve' ? '#ECFEFF' : '#FEF2F2',
                    color: reviewFormData.action === 'Approve' ? '#0E7490' : '#DC2626',
                    border: `1px solid ${reviewFormData.action === 'Approve' ? '#A5F3FC' : '#FECACA'}`
                  }}>
                    {reviewFormData.action}
                  </span>
                </div>
                <div style={{ display: 'flex', gap: '10px' }}>
                  <button 
                    type="button" 
                    className="btn btn-secondary"
                    onClick={() => setReviewModalRecord(null)}
                    style={{ borderRadius: '10px', padding: '9px 18px', fontWeight: 600, fontSize: '0.84rem' }}
                  >
                    Cancel
                  </button>
                  <button 
                    type="submit" 
                    className={`btn ${reviewFormData.action === 'Approve' ? 'btn-primary' : 'btn-danger'}`}
                    style={{
                      borderRadius: '10px',
                      padding: '9px 20px',
                      fontWeight: 700,
                      fontSize: '0.84rem',
                      backgroundColor: reviewFormData.action === 'Approve' ? '#0E7490' : '#DC2626',
                      borderColor: reviewFormData.action === 'Approve' ? '#0E7490' : '#DC2626'
                    }}
                  >
                    {reviewFormData.action === 'Approve' ? 'Accept & Approve Request' : 'Confirm Rejection'}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ========================================================
          MODAL 3: LOAN DISBURSEMENT MODAL (CLEAN CENTERED DIALOG)
          ======================================================== */}
      {disbursementModalRecord && (
        <div className="modal-overlay" style={{
          zIndex: 20000,
          backgroundColor: 'rgba(15, 23, 42, 0.55)',
          backdropFilter: 'blur(5px)',
          padding: '20px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center'
        }}>
          <div className="modal-content" style={{
            maxWidth: '660px',
            width: '100%',
            maxHeight: 'calc(100dvh - 36px)',
            borderRadius: '20px',
            backgroundColor: '#FFFFFF',
            border: '1px solid #E7ECF3',
            boxShadow: '0 24px 48px -12px rgba(15, 23, 42, 0.22)',
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden'
          }}>
            <div className="modal-header" style={{
              display: 'flex', alignItems: 'center', justifyContent: 'space-between',
              padding: '18px 24px',
              borderBottom: '1px solid #E7ECF3',
              backgroundColor: '#FFFFFF',
              flexShrink: 0
            }}>
              <div>
                <h3 style={{ fontSize: '1.15rem', fontWeight: 800, margin: 0, color: '#0F172A' }}>
                  Execute Loan Disbursement
                </h3>
                <p style={{ fontSize: '0.78rem', color: '#64748B', margin: '3px 0 0' }}>
                  Sanctioned Account: <strong style={{ color: '#0E7490' }}>{disbursementModalRecord.id}</strong> · {disbursementModalRecord.employeeName}
                </p>
              </div>
              <button
                type="button"
                className="adv-action-icon-btn"
                onClick={() => setDisbursementModalRecord(null)}
                aria-label="Close disbursement modal"
              >
                <X size={16} />
              </button>
            </div>

            <div style={{ flex: 1, overflowY: 'auto', padding: '20px 24px', backgroundColor: '#F7F9FC' }}>
              <form id="disbursement-form" onSubmit={handleDisbursementSubmit} onKeyDown={handleFormKeyDown} style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                <div style={{ padding: '12px 16px', background: '#ECFEFF', borderRadius: '12px', fontSize: '0.82rem', color: '#0E7490', border: '1px solid #A5F3FC' }}>
                  <strong>Note:</strong> Disbursing activates automated monthly payroll recovery starting <strong>{disbursementModalRecord.deductionStartMonth || 'Next Month'}</strong>.
                </div>

                <div style={{ background: '#FFFFFF', borderRadius: '14px', border: '1px solid #E7ECF3', padding: '18px', display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '14px' }}>
                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label style={{ fontSize: '0.76rem', fontWeight: 700, color: '#334155', marginBottom: '6px', display: 'block' }}>Disbursement Date <span style={{ color: '#EF4444' }}>*</span></label>
                    <DateInput
                      required className="form-control adv-modal-input"
                      value={disbursementFormData.disbursedDate}
                      onChange={e => setDisbursementFormData({ ...disbursementFormData, disbursedDate: e.target.value })}
                    />
                  </div>

                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label style={{ fontSize: '0.76rem', fontWeight: 700, color: '#334155', marginBottom: '6px', display: 'block' }}>Disbursed Amount (₹) <span style={{ color: '#EF4444' }}>*</span></label>
                    <input
                      type="number" required className="form-control adv-modal-input adv-num"
                      value={disbursementFormData.disbursedAmount}
                      onChange={e => setDisbursementFormData({ ...disbursementFormData, disbursedAmount: Number(e.target.value) })}
                    />
                  </div>

                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label style={{ fontSize: '0.76rem', fontWeight: 700, color: '#334155', marginBottom: '6px', display: 'block' }}>Payment Mode <span style={{ color: '#EF4444' }}>*</span></label>
                    <select
                      className="form-control adv-modal-input"
                      value={disbursementFormData.paymentMode}
                      onChange={e => setDisbursementFormData({ ...disbursementFormData, paymentMode: e.target.value as any })}
                    >
                      <option value="NEFT">NEFT (Direct Bank Transfer)</option>
                      <option value="IMPS">IMPS (Instant Transfer)</option>
                      <option value="Cheque">Company Cheque</option>
                      <option value="Cash">Cash Voucher</option>
                    </select>
                  </div>

                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label style={{ fontSize: '0.76rem', fontWeight: 700, color: '#334155', marginBottom: '6px', display: 'block' }}>Transaction Reference <span style={{ color: '#EF4444' }}>*</span></label>
                    <input
                      type="text" required placeholder="e.g. NEFT-VRM-89217340"
                      className="form-control adv-modal-input"
                      value={disbursementFormData.transactionRef}
                      onChange={e => setDisbursementFormData({ ...disbursementFormData, transactionRef: e.target.value })}
                    />
                  </div>

                  <div className="form-group" style={{ gridColumn: 'span 2', marginBottom: 0 }}>
                    <label style={{ fontSize: '0.76rem', fontWeight: 700, color: '#334155', marginBottom: '6px', display: 'block' }}>Disbursement Notes</label>
                    <input
                      type="text" className="form-control adv-modal-input"
                      value={disbursementFormData.notes}
                      onChange={e => setDisbursementFormData({ ...disbursementFormData, notes: e.target.value })}
                    />
                  </div>
                </div>
              </form>
            </div>

            <div style={{
              display: 'flex', justifyContent: 'flex-end', gap: '10px',
              padding: '14px 24px',
              borderTop: '1px solid #E7ECF3',
              backgroundColor: '#FFFFFF',
              flexShrink: 0
            }}>
              <button
                type="button" className="btn btn-secondary"
                onClick={() => setDisbursementModalRecord(null)}
                style={{ borderRadius: '10px', padding: '9px 18px', fontWeight: 600, fontSize: '0.84rem' }}
              >
                Cancel
              </button>
              <button
                type="submit" form="disbursement-form" className="btn btn-primary"
                style={{ borderRadius: '10px', padding: '9px 20px', fontWeight: 700, fontSize: '0.84rem', backgroundColor: '#0E7490', borderColor: '#0E7490' }}
              >
                Confirm Disbursement
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================
          MODAL 4: MANUAL REPAYMENT MODAL
          ======================================================== */}
      {manualRepaymentModalRecord && (
        <div className="modal-overlay" style={{ zIndex: 20000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '16px', backgroundColor: 'rgba(15, 23, 42, 0.6)', backdropFilter: 'blur(4px)' }}>
          <div className="modal-content" style={{ maxWidth: '560px', width: '100%', maxHeight: 'calc(100dvh - 24px)', borderRadius: '20px', backgroundColor: '#FFFFFF', boxShadow: '0 25px 50px -12px rgba(15, 23, 42, 0.25)', overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
            
            {/* Modal Header */}
            <div className="modal-header" style={{ padding: '20px 24px', borderBottom: '1px solid #E2E8F0', display: 'flex', alignItems: 'center', justifyContent: 'space-between', backgroundColor: '#FFFFFF', flexShrink: 0 }}>
              <div>
                <h3 style={{ fontSize: '1.25rem', fontWeight: 800, margin: 0, color: 'var(--color-text-primary)' }}>
                  Record Manual Direct Repayment
                </h3>
                <p style={{ fontSize: '0.8rem', color: 'var(--color-text-secondary)', margin: '4px 0 0', display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <span>Loan Ref: <strong style={{ color: '#0E7490' }}>{manualRepaymentModalRecord.id}</strong></span>
                  <span>•</span>
                  <span>Outstanding: <strong style={{ color: '#0F172A' }}>{formatCurrency(manualRepaymentModalRecord.outstandingBalance)}</strong></span>
                </p>
              </div>
              <button 
                type="button" 
                onClick={() => setManualRepaymentModalRecord(null)}
                style={{ 
                  background: 'transparent', 
                  border: 'none', 
                  cursor: 'pointer', 
                  color: '#64748B', 
                  width: '32px', 
                  height: '32px', 
                  borderRadius: '8px', 
                  display: 'inline-flex', 
                  alignItems: 'center', 
                  justifyContent: 'center',
                  padding: 0,
                  transition: 'background-color 0.15s'
                }}
                onMouseEnter={e => (e.currentTarget.style.backgroundColor = '#F1F5F9')}
                onMouseLeave={e => (e.currentTarget.style.backgroundColor = 'transparent')}
                aria-label="Close modal"
              >
                <X size={20} />
              </button>
            </div>

            {/* Modal Body */}
            <div className="modal-body" style={{ padding: '24px', overflowY: 'auto', flex: '1 1 auto' }}>
              {/* Informative Summary Badge */}
              <div style={{ padding: '12px 16px', backgroundColor: '#ECFEFF', borderRadius: '12px', border: '1px solid #CFFAFE', display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '20px' }}>
                <div>
                  <span style={{ fontSize: '0.72rem', color: '#0E7490', textTransform: 'uppercase', fontWeight: 700, letterSpacing: '0.5px' }}>Borrower</span>
                  <div style={{ fontSize: '0.9rem', fontWeight: 700, color: '#0F172A' }}>
                    {manualRepaymentModalRecord.employeeName} <span style={{ fontSize: '0.78rem', color: '#64748B', fontWeight: 500 }}>({manualRepaymentModalRecord.employeeId})</span>
                  </div>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <span style={{ fontSize: '0.72rem', color: '#64748B', textTransform: 'uppercase', fontWeight: 700, letterSpacing: '0.5px' }}>Current Outstanding</span>
                  <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#0E7490' }}>
                    {formatCurrency(manualRepaymentModalRecord.outstandingBalance)}
                  </div>
                </div>
              </div>

              <form id="manual-repayment-form" onSubmit={handleManualRepaymentSubmit} onKeyDown={handleFormKeyDown} style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '16px' }}>
                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label style={{ fontSize: '0.82rem', fontWeight: 700, color: '#334155', marginBottom: '6px', display: 'block' }}>
                      Payment Amount (₹) <span style={{ color: '#EF4444' }}>*</span>
                    </label>
                    <input 
                      type="number"
                      min="1"
                      max={manualRepaymentModalRecord.outstandingBalance}
                      required
                      className="form-control"
                      style={{ height: '42px', borderRadius: '10px', border: '1px solid #CBD5E1', padding: '0 14px', fontSize: '0.9rem' }}
                      value={manualRepaymentFormData.amount}
                      onChange={e => setManualRepaymentFormData({ ...manualRepaymentFormData, amount: Number(e.target.value) })}
                    />
                  </div>

                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label style={{ fontSize: '0.82rem', fontWeight: 700, color: '#334155', marginBottom: '6px', display: 'block' }}>
                      Payment Date <span style={{ color: '#EF4444' }}>*</span>
                    </label>
                    <DateInput
                      required
                      className="form-control"
                      style={{ height: '42px', borderRadius: '10px', border: '1px solid #CBD5E1', padding: '0 14px', fontSize: '0.9rem' }}
                      value={manualRepaymentFormData.repaymentDate}
                      onChange={e => setManualRepaymentFormData({ ...manualRepaymentFormData, repaymentDate: e.target.value })}
                    />
                  </div>

                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label style={{ fontSize: '0.82rem', fontWeight: 700, color: '#334155', marginBottom: '6px', display: 'block' }}>
                      Payment Mode <span style={{ color: '#EF4444' }}>*</span>
                    </label>
                    <select 
                      className="form-control"
                      style={{ height: '42px', borderRadius: '10px', border: '1px solid #CBD5E1', padding: '0 14px', fontSize: '0.9rem', backgroundColor: '#FFFFFF' }}
                      value={manualRepaymentFormData.paymentMode}
                      onChange={e => setManualRepaymentFormData({ ...manualRepaymentFormData, paymentMode: e.target.value as any })}
                    >
                      <option value="Bank Transfer">Bank Transfer (NEFT / IMPS)</option>
                      <option value="UPI">UPI / GPay / PhonePe</option>
                      <option value="Cash">Cash Deposit</option>
                      <option value="Cheque">Bank Cheque</option>
                      <option value="Other">Other</option>
                    </select>
                  </div>

                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label style={{ fontSize: '0.82rem', fontWeight: 700, color: '#334155', marginBottom: '6px', display: 'block' }}>
                      Receipt / Ref Number
                    </label>
                    <input 
                      type="text"
                      placeholder="e.g. TRX-020973 or UPI-9218274"
                      className="form-control"
                      style={{ height: '42px', borderRadius: '10px', border: '1px solid #CBD5E1', padding: '0 14px', fontSize: '0.9rem' }}
                      value={manualRepaymentFormData.referenceNumber}
                      onChange={e => setManualRepaymentFormData({ ...manualRepaymentFormData, referenceNumber: e.target.value })}
                    />
                  </div>

                  <div className="form-group" style={{ gridColumn: 'span 2', marginBottom: 0 }}>
                    <label style={{ fontSize: '0.82rem', fontWeight: 700, color: '#334155', marginBottom: '6px', display: 'block' }}>
                      Notes / Remarks
                    </label>
                    <input 
                      type="text"
                      placeholder="Direct voluntary repayment received."
                      className="form-control"
                      style={{ height: '42px', borderRadius: '10px', border: '1px solid #CBD5E1', padding: '0 14px', fontSize: '0.9rem' }}
                      value={manualRepaymentFormData.notes}
                      onChange={e => setManualRepaymentFormData({ ...manualRepaymentFormData, notes: e.target.value })}
                    />
                  </div>
                </div>
              </form>
            </div>

            {/* Modal Footer */}
            <div className="modal-footer" style={{ padding: '16px 24px', borderTop: '1px solid #E2E8F0', backgroundColor: '#F8FAFC', display: 'flex', justifyContent: 'flex-end', gap: '12px', flexShrink: 0 }}>
              <button 
                type="button" 
                className="btn btn-secondary"
                onClick={() => setManualRepaymentModalRecord(null)}
                style={{ borderRadius: '10px', padding: '9px 18px', fontWeight: 600, fontSize: '0.85rem' }}
              >
                Cancel
              </button>
              <button 
                type="submit" 
                form="manual-repayment-form"
                className="btn btn-primary"
                style={{ borderRadius: '10px', padding: '9px 22px', fontWeight: 700, fontSize: '0.85rem', backgroundColor: '#0E7490', borderColor: '#0E7490' }}
              >
                Record Payment
              </button>
            </div>

          </div>
        </div>
      )}

      {/* ========================================================
          MODAL 5: REPAYMENT SCHEDULE & AUDIT TRAIL MODAL
          ======================================================== */}
      {(selectedRecordForDetail || scheduleModalRecord) && (
        (() => {
          const rec = selectedRecordForDetail || scheduleModalRecord!;
          const isSanctioned =
            rec.status === 'Approved' ||
            rec.status === 'Active' ||
            rec.status === 'Disbursed' ||
            rec.status === 'Closed';
          const isRejected = rec.status === 'Rejected';
          const initials = rec.employeeName
            ? rec.employeeName.split(' ').map(n => n[0]).join('').slice(0, 2).toUpperCase()
            : 'EM';
          const schedCount = Array.isArray(rec.repaymentSchedule) ? rec.repaymentSchedule.length : 0;

          return (
            <div
              className="modal-overlay"
              style={{
                zIndex: 20000,
                backgroundColor: 'rgba(15, 23, 42, 0.55)',
                backdropFilter: 'blur(5px)',
                padding: '20px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center'
              }}
            >
              <div
                className="modal-content"
                style={{
                  maxWidth: '760px',
                  width: '100%',
                  maxHeight: 'calc(100dvh - 36px)',
                  borderRadius: '20px',
                  backgroundColor: '#FFFFFF',
                  border: '1px solid #E7ECF3',
                  boxShadow: '0 24px 48px -12px rgba(15, 23, 42, 0.22)',
                  display: 'flex',
                  flexDirection: 'column',
                  overflow: 'hidden'
                }}
              >
                <div
                  className="modal-header"
                  style={{
                    padding: '18px 24px',
                    borderBottom: '1px solid #E7ECF3',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '14px',
                    backgroundColor: '#FFFFFF',
                    flexShrink: 0
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '12px', minWidth: 0 }}>
                    <div style={{
                      width: '40px',
                      height: '40px',
                      borderRadius: '12px',
                      backgroundColor: '#ECFEFF',
                      border: '1px solid #CFFAFE',
                      color: '#0E7490',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontWeight: 800,
                      fontSize: '0.84rem',
                      flexShrink: 0
                    }}>
                      {initials}
                    </div>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                        <h3 style={{ fontSize: '1.1rem', fontWeight: 800, margin: 0, color: '#0F172A' }}>
                          Advance Account Dossier
                        </h3>
                        <span style={{
                          fontSize: '0.73rem',
                          fontWeight: 700,
                          padding: '2px 8px',
                          borderRadius: '6px',
                          background: '#F1F5F9',
                          color: '#0E7490',
                          border: '1px solid #E2E8F0'
                        }}>
                          {rec.id}
                        </span>
                      </div>
                      <p style={{ fontSize: '0.78rem', color: '#64748B', margin: '3px 0 0' }}>
                        <strong style={{ color: '#1E293B' }}>{rec.employeeName}</strong> ({rec.employeeId}) · {rec.department}
                      </p>
                    </div>
                  </div>

                  <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexShrink: 0 }}>
                    <button 
                      type="button" 
                      className="btn btn-secondary btn-sm"
                      onClick={() => downloadElementAsPDF('printable-loan-schedule', `Loan_Schedule_${rec.id}`)}
                      style={{ height: '32px', borderRadius: '8px', display: 'inline-flex', alignItems: 'center', gap: '6px', padding: '0 12px', fontWeight: 600, fontSize: '0.78rem' }}
                    >
                      <Download size={13} /> PDF
                    </button>
                    <button 
                      type="button" 
                      className="adv-action-icon-btn"
                      onClick={() => { setSelectedRecordForDetail(null); setScheduleModalRecord(null); }}
                      title="Close"
                      aria-label="Close"
                    >
                      <X size={16} />
                    </button>
                  </div>
                </div>

                <div 
                  id="printable-loan-schedule" 
                  className="modal-body" 
                  style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '18px', padding: '20px 24px', backgroundColor: '#F7F9FC' }}
                >
                  {/* Account Summary Strip */}
                  <div style={{ 
                    display: 'grid', 
                    gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', 
                    gap: '12px', 
                    padding: '16px 18px', 
                    backgroundColor: '#FFFFFF', 
                    borderRadius: '14px',
                    border: '1px solid #E7ECF3'
                  }}>
                    <div>
                      <span style={{ fontSize: '0.7rem', fontWeight: 700, color: '#64748B', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                        {isSanctioned ? 'Sanctioned' : 'Requested'}
                      </span>
                      <strong className="adv-num" style={{ display: 'block', color: '#0F172A', fontSize: '1.12rem', fontWeight: 800, marginTop: '4px' }}>
                        {formatCurrency(isSanctioned ? (rec.approvedAmount || rec.requestedAmount) : rec.requestedAmount)}
                      </strong>
                    </div>
                    <div>
                      <span style={{ fontSize: '0.7rem', fontWeight: 700, color: '#64748B', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                        Monthly EMI
                      </span>
                      <strong className="adv-num" style={{ display: 'block', color: isRejected ? '#94A3B8' : '#0E7490', fontSize: '1.12rem', fontWeight: 800, marginTop: '4px' }}>
                        {isRejected ? '—' : formatCurrency(rec.monthlyDeduction)}
                      </strong>
                    </div>
                    <div>
                      <span style={{ fontSize: '0.7rem', fontWeight: 700, color: '#64748B', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                        Outstanding
                      </span>
                      <strong className="adv-num" style={{ display: 'block', color: rec.outstandingBalance > 0 ? '#B45309' : '#15803D', fontSize: '1.12rem', fontWeight: 800, marginTop: '4px' }}>
                        {formatCurrency(rec.outstandingBalance)}
                      </strong>
                    </div>
                    <div>
                      <span style={{ fontSize: '0.7rem', fontWeight: 700, color: '#64748B', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                        Status
                      </span>
                      <div style={{ marginTop: '6px' }}>{renderStatusBadge(rec.status)}</div>
                    </div>
                  </div>

                  {/* Purpose / Rejection Context */}
                  {(rec.purpose || (isRejected && rec.rejectionReason)) && (
                    <div style={{
                      padding: '12px 16px',
                      backgroundColor: isRejected ? '#FEF2F2' : '#FFFFFF',
                      border: `1px solid ${isRejected ? '#FECACA' : '#E7ECF3'}`,
                      borderRadius: '12px',
                      fontSize: '0.82rem',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '4px'
                    }}>
                      {rec.purpose && (
                        <div style={{ color: '#334155' }}>
                          <strong style={{ color: '#0F172A' }}>Purpose:</strong> {rec.purpose}
                        </div>
                      )}
                      {isRejected && rec.rejectionReason && (
                        <div style={{ color: '#B91C1C', fontWeight: 600 }}>
                          <strong>Rejection Reason:</strong> {rec.rejectionReason}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Monthly Repayment Installments */}
                  <div style={{ backgroundColor: '#FFFFFF', borderRadius: '14px', border: '1px solid #E7ECF3', padding: '16px 18px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
                      <h4 style={{ fontSize: '0.9rem', fontWeight: 800, color: '#0F172A', margin: 0 }}>
                        Monthly Repayment Schedule
                      </h4>
                      {!isRejected && (
                        <span className="adv-count-pill" style={{ fontSize: '0.72rem', padding: '3px 10px' }}>
                          {schedCount} {schedCount === 1 ? 'Installment' : 'Installments'}
                        </span>
                      )}
                    </div>

                    {isRejected ? (
                      <div style={{
                        padding: '16px',
                        borderRadius: '10px',
                        backgroundColor: '#F8FAFC',
                        border: '1px dashed #CBD5E1',
                        color: '#64748B',
                        fontSize: '0.82rem',
                        textAlign: 'center'
                      }}>
                        No repayment schedule — this advance request was rejected and no salary deductions will occur.
                      </div>
                    ) : schedCount === 0 ? (
                      <div style={{
                        padding: '16px',
                        borderRadius: '10px',
                        backgroundColor: '#F8FAFC',
                        border: '1px dashed #CBD5E1',
                        color: '#64748B',
                        fontSize: '0.82rem',
                        textAlign: 'center'
                      }}>
                        Repayment schedule will be generated upon sanction &amp; disbursement.
                      </div>
                    ) : (
                      <div className="table-responsive" style={{ border: '1px solid #E7ECF3', borderRadius: '10px', overflow: 'hidden' }}>
                        <table className="hrms-table advance-salary-admin-table" style={{ fontSize: '0.8rem', margin: 0, width: '100%' }}>
                          <thead>
                            <tr>
                              <th style={{ width: '48px', textAlign: 'center' }}>#</th>
                              <th>Month / Cycle</th>
                              <th style={{ textAlign: 'right' }}>Scheduled EMI</th>
                              <th style={{ textAlign: 'right' }}>Actual Deducted</th>
                              <th style={{ textAlign: 'right' }}>Remaining Balance</th>
                              <th style={{ textAlign: 'center', width: '112px' }}>Status</th>
                            </tr>
                          </thead>
                          <tbody>
                            {rec.repaymentSchedule.map((inst: LoanRepaymentInstallment) => (
                              <tr key={inst.installmentNumber}>
                                <td style={{ textAlign: 'center', color: '#64748B', fontWeight: 600 }}>{inst.installmentNumber}</td>
                                <td><strong style={{ color: '#0F172A' }}>{inst.periodMonth}</strong></td>
                                <td className="adv-num" style={{ textAlign: 'right', fontWeight: 600 }}>{formatCurrency(inst.scheduledAmount)}</td>
                                <td className="adv-num" style={{ textAlign: 'right', color: inst.actualDeducted > 0 ? '#15803D' : '#64748B', fontWeight: 700 }}>
                                  {formatCurrency(inst.actualDeducted)}
                                </td>
                                <td className="adv-num" style={{ textAlign: 'right', fontWeight: 600 }}>{formatCurrency(inst.remainingBalance)}</td>
                                <td style={{ textAlign: 'center' }}>
                                  <span className={`adv-status-badge ${inst.status === 'Deducted' ? 'active' : 'pending'}`}>
                                    {inst.status}
                                  </span>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>

                  {/* Audit Trail (Color-Coded Timeline with Formatted IST Timestamps & Deduplicated Actors) */}
                  {!isViewingAsEmployee && rec.auditLogs && rec.auditLogs.length > 0 && (
                    <div style={{ backgroundColor: '#FFFFFF', borderRadius: '14px', border: '1px solid #E7ECF3', padding: '16px 18px' }}>
                      <h4 style={{ fontSize: '0.9rem', fontWeight: 800, color: '#0F172A', margin: '0 0 12px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <History size={16} color="#0E7490" /> Audit Log &amp; Lifecycle Trail
                      </h4>
                      <div className="adv-timeline">
                        {rec.auditLogs.map((log: any) => {
                          const actionLower = String(log.action || '').toLowerCase();
                          const isRejLog = actionLower.includes('reject');
                          const isApprLog = actionLower.includes('approv') || actionLower.includes('disburs') || actionLower.includes('repay');
                          const toneClass = isRejLog ? 'is-rejected' : isApprLog ? 'is-approved' : '';
                          const titleColor = isRejLog ? '#DC2626' : isApprLog ? '#15803D' : '#0E7490';
                          return (
                            <div key={log.id} className={`adv-timeline-item ${toneClass}`}>
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', flexWrap: 'wrap', marginBottom: '4px' }}>
                                <strong style={{ color: titleColor, fontSize: '0.83rem' }}>{log.action}</strong>
                                <span style={{ color: '#64748B', fontSize: '0.72rem', fontWeight: 600 }}>
                                  {formatAuditTimestamp(log.timestamp)}
                                </span>
                              </div>
                              <div style={{ color: '#334155', fontWeight: 600, fontSize: '0.78rem' }}>
                                {formatAuditActor(log.performedBy, log.performedByRole)}
                              </div>
                              {log.newValue && (
                                <div style={{ color: isRejLog ? '#B91C1C' : '#15803D', marginTop: '4px', fontWeight: 600, fontSize: '0.78rem' }}>
                                  {log.newValue}
                                </div>
                              )}
                              {log.notes && (
                                <div style={{ color: '#64748B', marginTop: '3px', fontSize: '0.76rem' }}>{log.notes}</div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>

                <div 
                  className="modal-footer" 
                  style={{ 
                    padding: '14px 24px', 
                    borderTop: '1px solid #E7ECF3', 
                    display: 'flex', 
                    justifyContent: 'flex-end', 
                    backgroundColor: '#FFFFFF',
                    flexShrink: 0
                  }}
                >
                  <button 
                    type="button" 
                    className="btn btn-secondary" 
                    onClick={() => { setSelectedRecordForDetail(null); setScheduleModalRecord(null); }}
                    style={{ borderRadius: '10px', padding: '8px 20px', fontSize: '0.84rem', fontWeight: 600 }}
                  >
                    Close
                  </button>
                </div>
              </div>
            </div>
          );
        })()
      )}
    </div>
  );
};

export default AdvanceSalaryManagement;
