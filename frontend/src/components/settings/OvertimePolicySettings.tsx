import React, { useState, useMemo, useRef, useEffect } from 'react';
import {
  Sliders,
  Calculator,
  Search,
  Plus,
  X,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Check,
  Edit3,
  Save,
  AlertCircle,
  Clock,
  Calendar,
  ShieldCheck,
  Eye,
  UserCheck
} from 'lucide-react';
import { useHRMS } from '../../context/HRMSContext';
import {
  isDefaultOtEligibleDepartment,
  getCalendarDaysInMonth,
  resolvePayrollSalaryDivisor,
  calculateEnterpriseOvertimeRateAndAmount,
  resolvePolicyDailyOtConfig
} from '../../services/attendanceCalculationEngine';
import {
  OtWageBaseMode,
  OtSalaryDivisorMode,
  IndividualOtException,
  OvertimeMultiplierType,
  OvertimePolicy,
  DepartmentOtPolicy,
  EmployeeOtPolicy
} from '../../types/attendanceEnterprise';
import { isOwnerOrCEO } from '../../data/hrmsInitialData';
import { supabaseDirect } from '../../services/supabaseDirectService';

const PREVIEW_MONTH_OPTIONS = [
  { value: '2026-01', label: 'Jan 2026 (31 Days)' },
  { value: '2026-02', label: 'Feb 2026 (28 Days)' },
  { value: '2028-02', label: 'Feb 2028 (29 Days - Leap)' },
  { value: '2026-04', label: 'Apr 2026 (30 Days)' },
  { value: '2026-11', label: 'Nov 2026 (30 Days)' },
  { value: '2026-12', label: 'Dec 2026 (31 Days)' },
];

export const OvertimePolicySettings: React.FC = () => {
  const {
    departments,
    departmentOtPolicies,
    employeeOtPolicies,
    overtimePolicy,
    updateOvertimePolicy,
    updateDepartmentOtPolicy,
    updateEmployeeOtPolicy,
    payrollSettingsConfig,
    updatePayrollSettingsConfig,
    employees,
    currentUser,
    addNotification
  } = useHRMS();

  const isHrOrCeo =
    currentUser?.role === 'CEO' ||
    currentUser?.role === 'HR' ||
    currentUser?.role === 'HR Manager' ||
    currentUser?.role === 'HR Admin' ||
    currentUser?.role === 'Super Admin' ||
    currentUser?.role === 'Management' ||
    currentUser?.role === 'ERP Administrator';

  const normalizeOtAllowed = (value: unknown, fallback = false): boolean => {
    if (typeof value === 'boolean') return value;
    if (typeof value === 'string') {
      const normalized = value.trim().toLowerCase();
      if (['no', 'false', '0', 'off', 'disabled'].includes(normalized)) return false;
      if (['yes', 'true', '1', 'on', 'enabled'].includes(normalized)) return true;
    }
    return fallback;
  };

  // Load all non-CEO organization departments dynamically from database
  const activeDepartmentPolicies = useMemo(() => {
    return departments
      .filter(dept => {
        const cleanName = (dept.name || '').trim().toUpperCase();
        return cleanName !== 'CEO' && cleanName !== 'OWNER' && cleanName !== 'BOARD';
      })
      .map(dept => {
        const normalizedDeptId = dept.id.toLowerCase();
        const normalizedDeptName = dept.name.toLowerCase();
        const defaultEligible = isDefaultOtEligibleDepartment(dept.name);
        const existing = departmentOtPolicies.find(
          p =>
            p.department.toLowerCase() === normalizedDeptName ||
            p.id.toLowerCase() === normalizedDeptId ||
            p.id.toLowerCase() === `dot-${normalizedDeptId}` ||
            p.id.toLowerCase() ===
            `dot-${normalizedDeptName.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`
        );
        return existing
          ? {
            ...existing,
            otAllowed: normalizeOtAllowed((existing as any).otAllowed, defaultEligible),
          }
          : {
            id: `DOT-${dept.id}`,
            department: dept.name,
            otAllowed: defaultEligible,
            policyId: 'OTP-001',
            maxOtHoursDaily: overtimePolicy.maximumDailyOtHours || 4.0,
            maxOtHoursMonthly: overtimePolicy.maximumMonthlyOtHours || 60,
            minOtDurationMinutes: overtimePolicy.minimumOtDurationMinutes || 30,
            approvalRequired: overtimePolicy.approvalRequired ?? true,
            calculationMethod: 'Shift End Based' as const,
            standardShiftHours: overtimePolicy.defaultDailyPaidHours || 9,
            rateCalculationHoursPerDay: overtimePolicy.rateCalculationHoursPerDay || overtimePolicy.defaultDailyPaidHours || 9,
            otEligibleAfterMinutes: overtimePolicy.otEligibleAfterMinutes,
            roundOtToNearest30Mins: overtimePolicy.roundOtToNearest30Mins,
          };
      });
  }, [departments, departmentOtPolicies, overtimePolicy]);

  const enabledDepartments = useMemo(
    () => activeDepartmentPolicies.filter(d => d.otAllowed),
    [activeDepartmentPolicies]
  );

  const activeEmployeeExceptions = useMemo(
    () => employeeOtPolicies.filter(ep => !isOwnerOrCEO(ep as any)),
    [employeeOtPolicies]
  );

  const resolvePolicyMultiplierLabel = (mult?: OvertimeMultiplierType, regularMult?: number): OvertimeMultiplierType => {
    if (mult === '2x Salary' || mult === '1.5x Salary' || mult === '1x Salary') return mult;
    if (regularMult === 2) return '2x Salary';
    if (regularMult === 1.5) return '1.5x Salary';
    if (regularMult === 1) return '1x Salary';
    return '2x Salary';
  };

  const formatDivisorLabel = (mode?: OtSalaryDivisorMode): string => {
    switch (mode || 'CALENDAR_DAYS') {
      case 'CALENDAR_DAYS':
        return 'Automatic Month Days (28/29/30/31)';
      case 'FIXED_26':
        return 'Statutory 26 Days';
      case 'FIXED_30':
        return 'Fixed 30 Days';
      case 'WORKING_DAYS':
        return 'Paid Working Days';
      case 'COMPANY_DIVISOR':
      case 'STATUTORY_DIVISOR':
        return 'Configured / Statutory Divisor';
      default:
        return 'Automatic Month Days (28/29/30/31)';
    }
  };

  const formatMultiplierDisplay = (mult: OvertimeMultiplierType): string => {
    if (mult === '2x Salary') return '2× Salary (Statutory Rate)';
    if (mult === '1.5x Salary') return '1.5× Salary';
    return '1× Salary (Standard Rate)';
  };

  const formatMinutesCompact = (totalMinutes: number): string => {
    const safe = Math.max(0, Math.round(totalMinutes));
    const h = Math.floor(safe / 60);
    const m = safe % 60;
    if (m === 0) return `${h}h`;
    return `${h}h ${m}m`;
  };

  const formatDateDisplay = (isoDate?: string): string => {
    if (!isoDate) return '01-11-2026';
    const clean = isoDate.split('T')[0];
    const parts = clean.split('-');
    if (parts.length === 3) {
      return `${parts[2]}-${parts[1]}-${parts[0]}`;
    }
    return clean;
  };

  // =========================================================================
  // MODAL STATE & DRAFT FORM STATE (All edits remain local until Save Policy)
  // =========================================================================
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [modalMode, setModalMode] = useState<'create' | 'edit'>('edit');
  const [isSaving, setIsSaving] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [saveSuccessBanner, setSaveSuccessBanner] = useState<string | null>(null);

  // Draft Policy Fields inside Modal
  const [draftSelectedDepts, setDraftSelectedDepts] = useState<string[]>([]);
  const [isDeptDropdownOpen, setIsDeptDropdownOpen] = useState(false);
  const [deptSearchQuery, setDeptSearchQuery] = useState('');
  const deptDropdownRef = useRef<HTMLDivElement | null>(null);

  const [draftCalcMethod, setDraftCalcMethod] = useState<'SALARY_BASED' | 'FIXED_HOURLY'>('SALARY_BASED');
  const [draftWageBase, setDraftWageBase] = useState<OtWageBaseMode>('GROSS');
  const [draftFixedHourlyRate, setDraftFixedHourlyRate] = useState<string>('100');
  const [draftDivisorMode, setDraftDivisorMode] = useState<OtSalaryDivisorMode>('CALENDAR_DAYS');
  const [draftPaidHoursPerDay, setDraftPaidHoursPerDay] = useState<string>('9');
  const [draftRateCalcHoursPerDay, setDraftRateCalcHoursPerDay] = useState<string>('9');
  const [draftEligibleAfterHours, setDraftEligibleAfterHours] = useState<string>('9');
  const [draftEligibleAfterMins, setDraftEligibleAfterMins] = useState<string>('30');
  const [draftRoundOtToNearest30Mins, setDraftRoundOtToNearest30Mins] = useState<boolean>(false);
  const [draftMultiplier, setDraftMultiplier] = useState<OvertimeMultiplierType>('2x Salary');
  const [draftEffectiveFrom, setDraftEffectiveFrom] = useState<string>('2026-11-01');
  const [draftEnabled, setDraftEnabled] = useState<boolean>(true);
  const [draftApprovalRequired, setDraftApprovalRequired] = useState<boolean>(true);
  const [draftPayslipVis, setDraftPayslipVis] = useState({
    showOtHoursOnPayslip: true,
    showOtAmountOnPayslip: true,
    showOtRateOnPayslip: true,
    showOtCalculationDetailsOnPayslip: false,
    showEmployerContributionOnPayslip: false,
  });

  // Calculation Preview State inside Modal (reference only, never persisted as attendance/payroll)
  const [previewSalary, setPreviewSalary] = useState<string>('15000');
  const [previewMonth, setPreviewMonth] = useState<string>('2026-11');
  const [previewPaidHours, setPreviewPaidHours] = useState<string>('9');
  const [previewOtHours, setPreviewOtHours] = useState<string>('10');

  // Advanced Settings Accordion inside Modal
  const [showAdvancedInModal, setShowAdvancedInModal] = useState(false);
  const [draftEmployeeExceptions, setDraftEmployeeExceptions] = useState<EmployeeOtPolicy[]>([]);
  const [employeeSearchQuery, setEmployeeSearchQuery] = useState('');
  const [selectedExceptionEmpId, setSelectedExceptionEmpId] = useState<string>('');
  const [exceptionMode, setExceptionMode] = useState<IndividualOtException>('Allow OT');
  const [statutoryFlag, setStatutoryFlag] = useState<boolean>(false);
  const [exceptionCustomRate, setExceptionCustomRate] = useState<string>('');
  const [exceptionEffectiveFrom, setExceptionEffectiveFrom] = useState<string>('2026-11-01');
  const [exceptionEffectiveTo, setExceptionEffectiveTo] = useState<string>('');
  const [exceptionReason, setExceptionReason] = useState<string>('');

  // Close department dropdown when clicking outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (deptDropdownRef.current && !deptDropdownRef.current.contains(event.target as Node)) {
        setIsDeptDropdownOpen(false);
      }
    };
    if (isDeptDropdownOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [isDeptDropdownOpen]);

  const openPolicyModal = (mode: 'create' | 'edit') => {
    setModalMode(mode);
    setModalError(null);
    setIsDeptDropdownOpen(false);
    setDeptSearchQuery('');
    setShowAdvancedInModal(false);

    const currentEnabledDeptNames = activeDepartmentPolicies
      .filter(d => d.otAllowed)
      .map(d => d.department);

    const defaultDeptNames = activeDepartmentPolicies
      .filter(d => isDefaultOtEligibleDepartment(d.department))
      .map(d => d.department);

    setDraftSelectedDepts(
      currentEnabledDeptNames.length > 0 ? currentEnabledDeptNames : defaultDeptNames
    );

    const isFixed = overtimePolicy.wageBase === 'FIXED_HOURLY';
    setDraftCalcMethod(isFixed ? 'FIXED_HOURLY' : 'SALARY_BASED');
    setDraftWageBase(
      overtimePolicy.wageBase && overtimePolicy.wageBase !== 'FIXED_HOURLY'
        ? overtimePolicy.wageBase
        : 'GROSS'
    );
    setDraftFixedHourlyRate(String(overtimePolicy.fixedRatePerHour || 100));
    setDraftDivisorMode(overtimePolicy.divisorMode || 'CALENDAR_DAYS');

    const paidHrsNum = Number(overtimePolicy.defaultDailyPaidHours) || 9;
    const paidHrs = String(paidHrsNum);
    setDraftPaidHoursPerDay(paidHrs);

    const rateCalcHrsNum =
      Number(overtimePolicy.rateCalculationHoursPerDay) > 0
        ? Number(overtimePolicy.rateCalculationHoursPerDay)
        : paidHrsNum;
    const rateCalcHrs = String(rateCalcHrsNum);
    setDraftRateCalcHoursPerDay(rateCalcHrs);

    const hasExplicitElig =
      overtimePolicy.otEligibleAfterMinutes !== undefined &&
      overtimePolicy.otEligibleAfterMinutes !== null &&
      Number.isFinite(Number(overtimePolicy.otEligibleAfterMinutes));
    const resolvedEligMins = hasExplicitElig
      ? Math.max(Math.round(paidHrsNum * 60), Math.round(Number(overtimePolicy.otEligibleAfterMinutes)))
      : mode === 'create'
        ? Math.min(24 * 60, Math.round(paidHrsNum * 60) + 30)
        : Math.round(paidHrsNum * 60);
    setDraftEligibleAfterHours(String(Math.floor(resolvedEligMins / 60)));
    setDraftEligibleAfterMins(String(resolvedEligMins % 60));
    setDraftRoundOtToNearest30Mins(Boolean(overtimePolicy.roundOtToNearest30Mins));

    const resolvedMult = resolvePolicyMultiplierLabel(
      overtimePolicy.defaultMultiplier,
      overtimePolicy.regularMultiplier
    );
    setDraftMultiplier(resolvedMult);
    setDraftEffectiveFrom(overtimePolicy.effectiveFrom || '2026-11-01');
    setDraftEnabled(overtimePolicy.enabled !== false);
    setDraftApprovalRequired(overtimePolicy.approvalRequired ?? true);

    setDraftPayslipVis({
      showOtHoursOnPayslip: true,
      showOtAmountOnPayslip: true,
      showOtRateOnPayslip: true,
      showOtCalculationDetailsOnPayslip: false,
      showEmployerContributionOnPayslip: false,
      ...(overtimePolicy?.payslipVisibility || {}),
      ...(payrollSettingsConfig?.payslipOvertimeVisibility || {}),
    });

    // Reset sample preview to clean benchmark defaults (₹15,000, Nov 2026, saved Rate Calc Hrs/Day, 0.5 OT hrs)
    setPreviewSalary('15000');
    setPreviewMonth('2026-11');
    setPreviewPaidHours(rateCalcHrs);
    setPreviewOtHours('0.5');

    // Clone employee exceptions for draft editing
    setDraftEmployeeExceptions(activeEmployeeExceptions.map(e => ({ ...e })));
    setSelectedExceptionEmpId('');
    setExceptionCustomRate('');
    setExceptionEffectiveTo('');
    setExceptionReason('');
    setStatutoryFlag(false);

    setIsModalOpen(true);
  };

  const handleCancelModal = () => {
    if (isSaving) return;
    setModalError(null);
    setIsDeptDropdownOpen(false);
    setIsModalOpen(false);
  };

  const toggleDraftDepartment = (deptName: string) => {
    setDraftSelectedDepts(prev =>
      prev.includes(deptName) ? prev.filter(d => d !== deptName) : [...prev, deptName]
    );
    setModalError(null);
  };

  const filteredModalDepartments = useMemo(() => {
    const q = deptSearchQuery.trim().toLowerCase();
    if (!q) return activeDepartmentPolicies;
    return activeDepartmentPolicies.filter(d => d.department.toLowerCase().includes(q));
  }, [activeDepartmentPolicies, deptSearchQuery]);

  // Live Calculation Preview inside Modal (uses the SAME multiplier selected in the policy form)
  const previewResult = useMemo(() => {
    const [yearPart, monthPart] = (previewMonth || '2026-11').split('-');
    const yearNum = Number(yearPart) || 2026;
    const monthNum = Number(monthPart) || 11;
    const calendarDays = getCalendarDaysInMonth(monthNum, yearNum);

    const divisorResolved = resolvePayrollSalaryDivisor({
      month: monthNum,
      year: yearNum,
      payrollConfig: payrollSettingsConfig,
      overtimePolicy: {
        ...overtimePolicy,
        divisorMode: draftDivisorMode,
      },
      divisorModeOverride: draftDivisorMode,
    });

    const divisorDays = divisorResolved.divisorDays || calendarDays;
    const salaryNum = Math.max(0, Number(String(previewSalary).replace(/,/g, '')) || 0);
    const paidHoursNum = Math.max(
      1,
      Number(previewPaidHours) || Number(draftRateCalcHoursPerDay) || Number(draftPaidHoursPerDay) || 9
    );
    const otHoursNum = Math.max(0, Number(previewOtHours) || 0);

    const calc = calculateEnterpriseOvertimeRateAndAmount({
      approvedOtHours: otHoursNum,
      wageBaseMode: draftCalcMethod === 'SALARY_BASED' ? draftWageBase : 'FIXED_HOURLY',
      basicSalary: salaryNum,
      grossSalary: salaryNum,
      monthlyCtc: salaryNum,
      fixedHourlyRate: Math.max(0, Number(draftFixedHourlyRate) || 100),
      divisor: divisorDays,
      dailyPaidHours: paidHoursNum,
      rateCalculationHours: paidHoursNum,
      multiplier: draftMultiplier,
      month: monthNum,
      year: yearNum,
    });

    const dailyRate =
      draftCalcMethod === 'SALARY_BASED'
        ? divisorDays > 0
          ? Math.round(((salaryNum / divisorDays) + Number.EPSILON) * 100) / 100
          : 0
        : Math.round(((calc.baseHourlyRate * paidHoursNum) + Number.EPSILON) * 100) / 100;

    const shortMultiplier =
      draftMultiplier === '2x Salary'
        ? '2×'
        : draftMultiplier === '1.5x Salary'
          ? '1.5×'
          : '1×';

    const stdHrsNum = Math.max(1, Number(draftPaidHoursPerDay) || 9);
    const stdTotalMins = Math.round(stdHrsNum * 60);
    const eligH = parseInt(draftEligibleAfterHours, 10) || 0;
    const eligM = parseInt(draftEligibleAfterMins, 10) || 0;
    const eligTotalMins = Math.max(stdTotalMins, eligH * 60 + eligM);
    const sampleWorkedMins = eligTotalMins + 15;
    const sampleOtMins = Math.max(0, sampleWorkedMins - stdTotalMins);
    const sampleOtAmt = Math.round((((calc.baseHourlyRate * calc.multiplierFactor) * (sampleOtMins / 60)) + Number.EPSILON) * 100) / 100;

    return {
      divisorDays,
      dailyRate,
      baseHourlyRate: calc.baseHourlyRate,
      shortMultiplier,
      otAmount: calc.overtimeAmount,
      paidHoursNum,
      stdHrsNum,
      eligTotalMins,
      sampleWorkedMins,
      sampleOtMins,
      sampleOtAmt,
    };
  }, [
    previewSalary,
    previewMonth,
    previewPaidHours,
    previewOtHours,
    draftPaidHoursPerDay,
    draftRateCalcHoursPerDay,
    draftEligibleAfterHours,
    draftEligibleAfterMins,
    draftDivisorMode,
    draftCalcMethod,
    draftWageBase,
    draftFixedHourlyRate,
    draftMultiplier,
    overtimePolicy,
    payrollSettingsConfig,
  ]);

  // Employee Exceptions inside Advanced Settings
  const filteredModalEmployees = useMemo(() => {
    const q = employeeSearchQuery.trim().toLowerCase();
    const eligibleEmps = employees.filter(emp => !isOwnerOrCEO(emp));
    if (!q) return eligibleEmps;
    return eligibleEmps.filter(
      emp =>
        `${emp.firstName} ${emp.lastName}`.toLowerCase().includes(q) ||
        (emp.employeeId || '').toLowerCase().includes(q) ||
        (emp.department || '').toLowerCase().includes(q)
    );
  }, [employees, employeeSearchQuery]);

  const handleStageEmployeeException = () => {
    if (!selectedExceptionEmpId) return;
    const emp = employees.find(
      e => e.employeeId === selectedExceptionEmpId || e.id === selectedExceptionEmpId
    );
    if (!emp || isOwnerOrCEO(emp)) return;

    const empId = emp.employeeId || emp.id;
    const deptDefault = draftSelectedDepts.some(
      d => d.trim().toLowerCase() === (emp.department || '').trim().toLowerCase()
    );

    const newException: EmployeeOtPolicy = {
      id: `EOP-${empId}`,
      employeeId: empId,
      employeeName: `${emp.firstName} ${emp.lastName}`.trim(),
      department: emp.department,
      otAllowed: exceptionMode === 'Allow OT' ? true : exceptionMode === 'Block OT' ? false : deptDefault,
      maxOtDaily: Number(overtimePolicy.maximumDailyOtHours) || 4,
      maxOtMonthly: Number(overtimePolicy.maximumMonthlyOtHours) || 60,
      approvalRequired: draftApprovalRequired,
      individualException: exceptionMode,
      individualOtException: exceptionMode,
      departmentDefaultOt: deptDefault,
      statutoryEntitlement: statutoryFlag,
      customHourlyRate: exceptionCustomRate ? Number(exceptionCustomRate) : undefined,
      effectiveFrom: exceptionEffectiveFrom || draftEffectiveFrom,
      effectiveTo: exceptionEffectiveTo || undefined,
      notes:
        exceptionReason.trim() ||
        `Configured by ${currentUser?.name || currentUser?.role || 'HR'}`,
    };

    setDraftEmployeeExceptions(prev => {
      const existsIdx = prev.findIndex(p => p.employeeId === empId || p.id === `EOP-${empId}`);
      if (existsIdx >= 0) {
        return prev.map((item, idx) => (idx === existsIdx ? newException : item));
      }
      return [...prev, newException];
    });

    setSelectedExceptionEmpId('');
    setExceptionCustomRate('');
    setExceptionEffectiveTo('');
    setExceptionReason('');
    setStatutoryFlag(false);
  };

  const handleRemoveDraftException = (empId: string) => {
    setDraftEmployeeExceptions(prev =>
      prev.map(ep =>
        ep.employeeId === empId
          ? {
            ...ep,
            individualException: 'Follow Department Policy',
            individualOtException: 'Follow Department Policy',
            statutoryEntitlement: false,
            customHourlyRate: undefined,
          }
          : ep
      )
    );
  };

  // =========================================================================
  // SAVE POLICY HANDLER — Validates, persists to PostgreSQL, updates context
  // =========================================================================
  const handleSavePolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isHrOrCeo || isSaving) return;

    setModalError(null);

    // 1. Validate mandatory fields
    if (draftEnabled && draftSelectedDepts.length === 0) {
      setModalError('Please select at least one eligible department when Overtime Policy is enabled.');
      return;
    }

    const paidHoursNum = Number(draftPaidHoursPerDay);
    if (!Number.isFinite(paidHoursNum) || paidHoursNum <= 0 || paidHoursNum > 24) {
      setModalError('Standard Working Hours / Day must be a valid number between 1 and 24 hours.');
      return;
    }

    const rateCalcHoursNum = Number(draftRateCalcHoursPerDay);
    if (!Number.isFinite(rateCalcHoursNum) || rateCalcHoursNum <= 0 || rateCalcHoursNum > 24) {
      setModalError('Rate Calculation Hours / Day must be a valid number between 1 and 24 hours.');
      return;
    }

    const eligHoursNum = draftEligibleAfterHours.trim() === '' ? 0 : Number(draftEligibleAfterHours);
    const eligMinsNum = draftEligibleAfterMins.trim() === '' ? 0 : Number(draftEligibleAfterMins);
    if (
      !Number.isFinite(eligHoursNum) ||
      !Number.isInteger(eligHoursNum) ||
      eligHoursNum < 0 ||
      eligHoursNum > 24 ||
      !Number.isFinite(eligMinsNum) ||
      !Number.isInteger(eligMinsNum) ||
      eligMinsNum < 0 ||
      eligMinsNum > 59
    ) {
      setModalError('OT Eligible After must have valid whole hours (0–24) and minutes (0–59).');
      return;
    }

    const paidWorkingMinutes = Math.round(paidHoursNum * 60);
    const eligibilityMinutes = eligHoursNum * 60 + eligMinsNum;
    if (eligibilityMinutes < paidWorkingMinutes || eligibilityMinutes > 24 * 60) {
      setModalError(
        `OT Eligible After (${formatMinutesCompact(eligibilityMinutes)}) must be greater than or equal to Standard Working Hours / Day (${formatMinutesCompact(paidWorkingMinutes)}) and at most 24h.`
      );
      return;
    }

    if (!draftEffectiveFrom || !draftEffectiveFrom.trim()) {
      setModalError('Please select a valid Effective From date.');
      return;
    }

    const fixedRateNum = Number(draftFixedHourlyRate);
    if (draftCalcMethod === 'FIXED_HOURLY' && (!Number.isFinite(fixedRateNum) || fixedRateNum <= 0)) {
      setModalError('Please enter a valid Fixed Hourly Rate greater than ₹0.');
      return;
    }

    const numericMultiplier =
      draftMultiplier === '2x Salary' ? 2.0 : draftMultiplier === '1.5x Salary' ? 1.5 : 1.0;

    const nextOvertimePolicy: OvertimePolicy = {
      ...overtimePolicy,
      id: overtimePolicy.id || 'OTP-001',
      policyName: overtimePolicy.policyName || 'Company Overtime (OT) Policy',
      enabled: draftEnabled,
      wageBase: draftCalcMethod === 'SALARY_BASED' ? draftWageBase : 'FIXED_HOURLY',
      rateMethod:
        draftCalcMethod === 'SALARY_BASED' ? 'Daily Salary Based' : 'Fixed Amount Per Hour',
      fixedRatePerHour:
        draftCalcMethod === 'FIXED_HOURLY' ? fixedRateNum : overtimePolicy.fixedRatePerHour || 100,
      divisorMode: draftDivisorMode,
      defaultDailyPaidHours: paidHoursNum,
      rateCalculationHoursPerDay: rateCalcHoursNum,
      otEligibleAfterMinutes: eligibilityMinutes,
      roundOtToNearest30Mins: draftRoundOtToNearest30Mins,
      defaultMultiplier: draftMultiplier,
      rateType: draftMultiplier,
      regularMultiplier: numericMultiplier,
      weekendMultiplier: Math.max(numericMultiplier, overtimePolicy.weekendMultiplier || 2.0),
      holidayMultiplier: Math.max(numericMultiplier, overtimePolicy.holidayMultiplier || 2.0),
      statutoryMultiplier: 2.0,
      effectiveFrom: draftEffectiveFrom,
      approvalRequired: draftApprovalRequired,
      payslipVisibility: draftPayslipVis,
      version: Math.max(2, Number(overtimePolicy.version ?? 2)),
    };

    const selectedLowerSet = new Set(draftSelectedDepts.map(d => d.trim().toLowerCase()));

    const nextDepartmentPolicies: DepartmentOtPolicy[] = activeDepartmentPolicies.map(dept => {
      const isSelected = selectedLowerSet.has(dept.department.trim().toLowerCase());
      return {
        ...dept,
        otAllowed: isSelected,
        standardShiftHours: paidHoursNum,
        rateCalculationHoursPerDay: rateCalcHoursNum,
        otEligibleAfterMinutes: eligibilityMinutes,
        roundOtToNearest30Mins: draftRoundOtToNearest30Mins,
        approvalRequired: draftApprovalRequired,
        defaultMultiplier: draftMultiplier,
        effectiveFrom: draftEffectiveFrom,
      };
    });

    setIsSaving(true);
    try {
      // 2. Persist directly to PostgreSQL database (company_settings table)
      const restOnline = supabaseDirect.isRestAvailable();
      const [savedPolicyOk, savedDeptsOk, savedEmpsOk] = await Promise.all([
        supabaseDirect.saveCompanySetting('overtime_policy_data', nextOvertimePolicy),
        supabaseDirect.saveCompanySetting('department_ot_policies_data', nextDepartmentPolicies),
        supabaseDirect.saveCompanySetting('employee_ot_policies_data', draftEmployeeExceptions),
      ]);

      // If REST API was online and any database write explicitly failed, keep modal open and show error
      if (restOnline && supabaseDirect.isRestAvailable() && (!savedPolicyOk || !savedDeptsOk || !savedEmpsOk)) {
        setModalError(
          'Failed to save Overtime Policy to the database. Your changes have been preserved—please try again.'
        );
        setIsSaving(false);
        return;
      }

      // 3. Synchronize HRMSContext & localStorage state
      updateOvertimePolicy(nextOvertimePolicy);

      nextDepartmentPolicies.forEach(dept => {
        updateDepartmentOtPolicy(dept.id, {
          department: dept.department,
          otAllowed: dept.otAllowed,
          standardShiftHours: paidHoursNum,
          rateCalculationHoursPerDay: rateCalcHoursNum,
          otEligibleAfterMinutes: eligibilityMinutes,
          roundOtToNearest30Mins: draftRoundOtToNearest30Mins,
          approvalRequired: draftApprovalRequired,
          defaultMultiplier: draftMultiplier,
          effectiveFrom: draftEffectiveFrom,
        });
      });

      draftEmployeeExceptions.forEach(exc => {
        updateEmployeeOtPolicy(exc.employeeId, exc);
      });

      if (updatePayrollSettingsConfig) {
        const payrollUpdates: Record<string, any> = {
          payslipOvertimeVisibility: draftPayslipVis,
        };
        if (draftDivisorMode === 'CALENDAR_DAYS') {
          payrollUpdates.salaryDivisorMode = 'CALENDAR_DAYS';
        } else if (draftDivisorMode === 'WORKING_DAYS') {
          payrollUpdates.salaryDivisorMode = 'WORKING_DAYS';
        } else if (draftDivisorMode === 'FIXED_26') {
          payrollUpdates.salaryDivisorMode = 'FIXED_DAYS';
          payrollUpdates.standardWorkingDaysPerMonth = 26;
        } else if (draftDivisorMode === 'FIXED_30') {
          payrollUpdates.salaryDivisorMode = 'FIXED_DAYS';
          payrollUpdates.standardWorkingDaysPerMonth = 30;
        }
        updatePayrollSettingsConfig(payrollUpdates);
      }

      if (addNotification) {
        addNotification({
          title: modalMode === 'create' ? 'Overtime Policy Created' : 'Overtime Policy Saved',
          message: `Overtime Policy saved (${draftSelectedDepts.length} eligible department${draftSelectedDepts.length === 1 ? '' : 's'}, ${formatMultiplierDisplay(draftMultiplier)}).`,
          priority: 'Normal',
          category: 'Attendance',
        });
      }

      setSaveSuccessBanner(
        `Overtime Policy saved successfully (${draftSelectedDepts.join(', ') || 'No departments enabled'}).`
      );
      setTimeout(() => setSaveSuccessBanner(null), 4000);

      // 4. Close modal only after successful save
      setIsModalOpen(false);
    } catch (err: any) {
      setModalError(
        err?.message || 'An unexpected error occurred while saving the Overtime Policy. Please try again.'
      );
    } finally {
      setIsSaving(false);
    }
  };

  // Current saved summary values for the main page card
  const isMasterEnabled = overtimePolicy.enabled !== false;
  const isSalaryBased = (overtimePolicy.wageBase || 'GROSS') !== 'FIXED_HOURLY';
  const savedWageBase: OtWageBaseMode =
    overtimePolicy.wageBase && overtimePolicy.wageBase !== 'FIXED_HOURLY'
      ? overtimePolicy.wageBase
      : 'GROSS';
  const savedDivisorMode: OtSalaryDivisorMode = overtimePolicy.divisorMode || 'CALENDAR_DAYS';
  const savedDailyRule = resolvePolicyDailyOtConfig({ overtimePolicy });
  const savedRateCalcHours = savedDailyRule.rateCalculationHours;
  const savedEligibleAfterMinutes = savedDailyRule.eligibilityMinutes;
  const savedRoundOtToNearest30 = savedDailyRule.roundToNearest30Minutes;
  const savedSampleHourlyRate = Math.round((((15000 / 30) / Math.max(1, savedRateCalcHours)) + Number.EPSILON) * 100) / 100;
  const savedMultiplier = resolvePolicyMultiplierLabel(
    overtimePolicy.defaultMultiplier,
    overtimePolicy.regularMultiplier
  );
  const savedEffectiveFrom = overtimePolicy.effectiveFrom || '2026-11-01';
  const hasConfiguredPolicy = Boolean(overtimePolicy && overtimePolicy.id);

  const visibleExceptionList = useMemo(
    () =>
      draftEmployeeExceptions.filter(
        ep =>
          (ep.individualOtException &&
            ep.individualOtException !== 'Follow Department Policy' &&
            ep.individualOtException !== 'Follow Department' &&
            ep.individualOtException !== 'Default to Department') ||
          ep.statutoryEntitlement
      ),
    [draftEmployeeExceptions]
  );

  const savedExceptionCount = activeEmployeeExceptions.filter(
    e =>
      (e.individualOtException &&
        e.individualOtException !== 'Follow Department Policy' &&
        e.individualOtException !== 'Follow Department' &&
        e.individualOtException !== 'Default to Department') ||
      e.statutoryEntitlement
  ).length;

  const modalRuleSummary = useMemo(() => {
    const eligH = parseInt(draftEligibleAfterHours, 10) || 0;
    const eligM = parseInt(draftEligibleAfterMins, 10) || 0;
    const eligStr = eligM > 0 ? `${eligH}h ${eligM}m` : `${eligH}h`;
    const multShort = draftMultiplier.replace(' Salary', '').replace('x', '×');
    return `${draftSelectedDepts.length} depts · Std ${draftPaidHoursPerDay || '9'}h · Rate ÷${draftRateCalcHoursPerDay || '9'}h · >${eligStr} · ${multShort}`;
  }, [
    draftSelectedDepts.length,
    draftPaidHoursPerDay,
    draftRateCalcHoursPerDay,
    draftEligibleAfterHours,
    draftEligibleAfterMins,
    draftMultiplier,
  ]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
      {/* Save Success Toast Banner */}
      {saveSuccessBanner && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '10px',
            padding: '11px 14px',
            borderRadius: '12px',
            backgroundColor: '#F0FDF4',
            border: '1px solid #BBF7D0',
            color: '#15803D',
            fontSize: '0.82rem',
            fontWeight: 600,
          }}
        >
          <CheckCircle2 size={17} style={{ flexShrink: 0 }} />
          <span>{saveSuccessBanner}</span>
        </div>
      )}

      {/* MAIN PAGE SINGLE CLEAN POLICY CARD (No redundant outer header or duplicate Edit button) */}
      {!hasConfiguredPolicy ? (
        <div
          style={{
            backgroundColor: '#FFFFFF',
            borderRadius: '16px',
            border: '1.5px dashed #CBD5E1',
            padding: '44px 24px',
            textAlign: 'center',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '10px',
          }}
        >
          <div className="lm-icon-box" style={{ width: '44px', height: '44px', borderRadius: '12px' }}>
            <Clock size={22} />
          </div>
          <div style={{ fontWeight: 700, fontSize: '1rem', color: '#1E293B' }}>
            No Overtime Policy Configured
          </div>
          <div style={{ color: '#64748B', fontSize: '0.83rem', maxWidth: '420px', lineHeight: 1.5 }}>
            Configure department overtime eligibility, monthly divisor, paid working hours, and multiplier rules.
          </div>
          {isHrOrCeo && (
            <button
              type="button"
              className="lm-btn-primary"
              style={{ marginTop: '4px' }}
              onClick={() => openPolicyModal('create')}
            >
              <Plus size={15} /> Create Policy
            </button>
          )}
        </div>
      ) : (
        <div className="lm-card">
          {/* Card Header */}
          <div className="lm-card-header">
            <div className="lm-card-identity">
              <div className="lm-icon-box">
                <Clock size={18} />
              </div>
              <div style={{ minWidth: 0 }}>
                <div className="lm-card-title-row">
                  <h4 className="lm-card-title">
                    {overtimePolicy.policyName || 'Company Overtime (OT) Policy'}
                  </h4>
                  <span className="lm-version-pill">v{overtimePolicy.version || 2}</span>
                  <span className="at-pill-badge is-teal">
                    {isSalaryBased ? 'Salary Based' : 'Fixed Hourly'}
                  </span>
                </div>
                <p className="lm-card-desc">
                  {isSalaryBased
                    ? 'Formula: Eligible Monthly Wages ÷ Month Days ÷ Rate Calc Hours × Approved OT × Multiplier'
                    : `Formula: ₹${overtimePolicy.fixedRatePerHour || 100}/hr × Approved OT Hours × Multiplier`}
                </p>
              </div>
            </div>

            <span className={`lm-status-pill ${isMasterEnabled ? 'is-active' : 'is-inactive'}`}>
              <span className="lm-status-dot" />
              {isMasterEnabled ? 'Enabled' : 'Disabled'}
            </span>
          </div>

          {/* Airy Soft-Teal Eligible Departments Strip */}
          <div className="ot-dept-section">
            <span className="lm-metric-label">
              Eligible Departments ({enabledDepartments.length} of {activeDepartmentPolicies.length})
            </span>
            <div className="ot-dept-list">
              {enabledDepartments.length > 0 ? (
                enabledDepartments.map(dept => (
                  <span key={dept.id} className="ot-dept-chip">
                    <Check size={11} strokeWidth={2.8} />
                    {dept.department}
                  </span>
                ))
              ) : (
                <span className="at-pill-badge is-amber">
                  No departments currently enabled for overtime
                </span>
              )}
            </div>
          </div>

          {/* Balanced 3×2 Core OT Parameters Grid */}
          <div className="ot-metrics-6">
            <div>
              <span className="lm-metric-label">Calculation Method</span>
              <div className="lm-metric-value is-accent">
                {isSalaryBased
                  ? `Salary Based (${savedWageBase === 'GROSS' ? 'Gross Salary' : savedWageBase === 'BASIC' ? 'Basic + DA' : 'Monthly CTC'})`
                  : `Fixed Rate (₹${overtimePolicy.fixedRatePerHour || 100}/hr)`}
              </div>
            </div>

            <div>
              <span className="lm-metric-label">Month Divisor</span>
              <div className="lm-metric-value">{formatDivisorLabel(savedDivisorMode)}</div>
            </div>

            <div>
              <span className="lm-metric-label">Standard Working Hours / Day</span>
              <div data-testid="saved-ot-paid-hours" className="lm-metric-value">
                {formatMinutesCompact(savedDailyRule.paidWorkingMinutes)} / day
              </div>
            </div>

            <div>
              <span className="lm-metric-label">Rate Calculation Hours / Day</span>
              <div data-testid="saved-ot-rate-calc-hours" className="lm-metric-value is-accent">
                {formatMinutesCompact(Math.round(savedRateCalcHours * 60))} / day
              </div>
            </div>

            <div>
              <span className="lm-metric-label">OT Eligible After</span>
              <div data-testid="saved-ot-eligible-after" className="lm-metric-value is-accent">
                &gt; {formatMinutesCompact(savedEligibleAfterMinutes)}
              </div>
            </div>

            <div>
              <span className="lm-metric-label">OT Multiplier</span>
              <div style={{ marginTop: '4px' }}>
                <span className="at-pill-badge is-green">
                  {formatMultiplierDisplay(savedMultiplier)}
                </span>
              </div>
            </div>
          </div>

          {/* Calm Metadata Chips Row */}
          <div className="lm-rules-row">
            <span className="lm-rule-chip is-scope">
              <Calendar size={12} />
              Effective {formatDateDisplay(savedEffectiveFrom)}
            </span>

            <span
              data-testid="saved-ot-rounding-status"
              className="lm-rule-chip"
            >
              <Clock size={12} />
              30m Rounding: {savedRoundOtToNearest30 ? 'ON (Midpoint Down)' : 'OFF (Exact Minutes)'}
            </span>

            <span className="lm-rule-chip">
              <ShieldCheck size={12} />
              {overtimePolicy.approvalRequired !== false
                ? 'HR / Manager Approval Required'
                : 'Auto-Approved'}
            </span>

            <span className="lm-rule-chip">
              <UserCheck size={12} />
              Employee Exceptions: {savedExceptionCount}
            </span>
          </div>

          {/* Clean Card Footer */}
          <div className="lm-card-footer">
            <div className="lm-footer-left">
              {isHrOrCeo ? (
                <>
                  <button
                    type="button"
                    className="lm-btn-edit"
                    onClick={() => openPolicyModal('edit')}
                  >
                    <Edit3 size={13} /> Edit Policy
                  </button>
                  <label className="lm-switch-wrap">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={isMasterEnabled}
                      aria-label="Toggle overtime policy enabled"
                      className={`lm-switch-track${isMasterEnabled ? ' is-on' : ''}`}
                      style={{ border: 'none', padding: 0, cursor: 'pointer' }}
                      onClick={async () => {
                        const nextState = !isMasterEnabled;
                        const updated: OvertimePolicy = { ...overtimePolicy, enabled: nextState };
                        await supabaseDirect.saveCompanySetting('overtime_policy_data', updated);
                        updateOvertimePolicy({ enabled: nextState });
                      }}
                    >
                      <span className="lm-switch-thumb" />
                    </button>
                    <span className="lm-switch-label">
                      {isMasterEnabled ? 'Enabled' : 'Disabled'}
                    </span>
                  </label>
                </>
              ) : (
                <span style={{ fontSize: '0.75rem', color: '#64748B', fontWeight: 600 }}>
                  Managed by CEO &amp; HR
                </span>
              )}
            </div>

            <span style={{ fontSize: '0.75rem', color: '#64748B' }}>
              Sample ₹15,000 (30d · {savedRateCalcHours}h calc):{' '}
              <strong style={{ color: '#1E293B' }}>₹{savedSampleHourlyRate.toFixed(2)}/hr</strong>
            </span>
          </div>
        </div>
      )}

      {/* =================================================================== */}
      {/* CLEAN CREATE / EDIT OVERTIME (OT) POLICY MODAL                      */}
      {/* =================================================================== */}
      {isModalOpen && (
        <div className="modal-overlay" onClick={handleCancelModal}>
          <div
            className="lm-modal ot-modal"
            onClick={e => e.stopPropagation()}
          >
            {/* MODAL HEADER */}
            <div className="lm-modal-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <div className="lm-icon-box" style={{ width: '36px', height: '36px', borderRadius: '10px' }}>
                  <Clock size={17} />
                </div>
                <div>
                  <h3 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 700, color: '#1E293B' }}>
                    {modalMode === 'create'
                      ? 'Create Overtime (OT) Policy'
                      : 'Edit Overtime (OT) Policy'}
                  </h3>
                  <p style={{ margin: '2px 0 0', fontSize: '0.76rem', color: '#64748B' }}>
                    Department eligibility, hourly rate formula, and rounding behavior
                  </p>
                </div>
              </div>
              <button
                type="button"
                className="close-btn"
                title="Close"
                onClick={handleCancelModal}
                style={{
                  background: 'none',
                  border: 'none',
                  cursor: isSaving ? 'not-allowed' : 'pointer',
                  color: '#64748B',
                  display: 'flex',
                  alignItems: 'center',
                  padding: '4px',
                }}
              >
                <X size={19} />
              </button>
            </div>

            {/* MODAL FORM */}
            <form
              onSubmit={handleSavePolicy}
              style={{
                display: 'flex',
                flexDirection: 'column',
                overflow: 'hidden',
                flex: 1,
                minHeight: 0,
              }}
            >
              {/* SCROLLABLE MODAL BODY (block container prevents flexbox from squishing preview/advanced cards) */}
              <div
                className="modal-body"
                data-testid="ot-policy-modal-body"
                style={{
                  display: 'block',
                  flex: 1,
                  minHeight: 0,
                  padding: '18px 24px 20px',
                  overflowY: 'auto',
                }}
              >
                <div style={{ display: 'flex', flexDirection: 'column', gap: '15px' }}>
                  {/* Validation / Save Error Alert */}
                  {modalError && (
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '10px',
                        padding: '10px 14px',
                        borderRadius: '10px',
                        backgroundColor: '#FEF2F2',
                        border: '1px solid #FECACA',
                        color: '#DC2626',
                        fontSize: '0.79rem',
                        fontWeight: 600,
                      }}
                    >
                      <AlertCircle size={16} style={{ flexShrink: 0 }} />
                      <span>{modalError}</span>
                    </div>
                  )}

                  {/* 1. APPLICABLE DEPARTMENTS */}
                  <div ref={deptDropdownRef} style={{ position: 'relative' }}>
                    <div className="lm-field-label">
                      <span>
                        Applicable Departments <span style={{ color: '#EF4444' }}>*</span>
                      </span>
                      <span className="lm-field-hint-badge">
                        {draftSelectedDepts.length} selected
                      </span>
                    </div>

                    <div
                      className={`ot-dept-box${isDeptDropdownOpen ? ' is-open' : ''}`}
                      onClick={() => setIsDeptDropdownOpen(prev => !prev)}
                    >
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center', flex: 1 }}>
                        {draftSelectedDepts.length > 0 ? (
                          draftSelectedDepts.map(deptName => (
                            <span
                              key={deptName}
                              className="ot-dept-chip is-removable"
                              onClick={e => {
                                e.stopPropagation();
                                toggleDraftDepartment(deptName);
                              }}
                            >
                              {deptName}
                              <X size={11} strokeWidth={2.5} />
                            </span>
                          ))
                        ) : (
                          <span style={{ fontSize: '0.82rem', color: '#94A3B8' }}>
                            Click to select eligible departments...
                          </span>
                        )}
                      </div>
                      <ChevronDown
                        size={16}
                        color="#64748B"
                        style={{
                          flexShrink: 0,
                          transform: isDeptDropdownOpen ? 'rotate(180deg)' : 'none',
                          transition: 'transform 0.15s ease',
                        }}
                      />
                    </div>

                    {/* Searchable Dropdown Popover */}
                    {isDeptDropdownOpen && (
                      <div
                        style={{
                          position: 'absolute',
                          top: '100%',
                          left: 0,
                          right: 0,
                          marginTop: '6px',
                          backgroundColor: '#FFFFFF',
                          borderRadius: '12px',
                          border: '1px solid #E2E8F0',
                          boxShadow: '0 12px 24px -6px rgba(15, 23, 42, 0.12)',
                          zIndex: 50,
                          padding: '10px',
                        }}
                      >
                        <div
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: '8px',
                            marginBottom: '8px',
                          }}
                        >
                          <div style={{ position: 'relative', flex: 1 }}>
                            <Search
                              size={13}
                              color="#94A3B8"
                              style={{
                                position: 'absolute',
                                left: '10px',
                                top: '50%',
                                transform: 'translateY(-50%)',
                              }}
                            />
                            <input
                              type="text"
                              value={deptSearchQuery}
                              onChange={e => setDeptSearchQuery(e.target.value)}
                              placeholder="Search departments..."
                              onClick={e => e.stopPropagation()}
                              className="ot-preview-input"
                              style={{ paddingLeft: '28px', fontWeight: 500 }}
                            />
                          </div>
                          <div style={{ display: 'flex', gap: '6px', flexShrink: 0 }}>
                            <button
                              type="button"
                              onClick={e => {
                                e.stopPropagation();
                                setDraftSelectedDepts(
                                  activeDepartmentPolicies
                                    .filter(d => isDefaultOtEligibleDepartment(d.department))
                                    .map(d => d.department)
                                );
                              }}
                              style={{
                                background: 'none',
                                border: 'none',
                                color: '#0E7490',
                                fontSize: '0.72rem',
                                fontWeight: 700,
                                cursor: 'pointer',
                                padding: '2px 4px',
                              }}
                            >
                              FLOOR &amp; Dispatch
                            </button>
                            <span style={{ color: '#CBD5E1' }}>·</span>
                            <button
                              type="button"
                              onClick={e => {
                                e.stopPropagation();
                                setDraftSelectedDepts(activeDepartmentPolicies.map(d => d.department));
                              }}
                              style={{
                                background: 'none',
                                border: 'none',
                                color: '#475569',
                                fontSize: '0.72rem',
                                fontWeight: 600,
                                cursor: 'pointer',
                                padding: '2px 4px',
                              }}
                            >
                              All
                            </button>
                            <span style={{ color: '#CBD5E1' }}>·</span>
                            <button
                              type="button"
                              onClick={e => {
                                e.stopPropagation();
                                setDraftSelectedDepts([]);
                              }}
                              style={{
                                background: 'none',
                                border: 'none',
                                color: '#64748B',
                                fontSize: '0.72rem',
                                fontWeight: 600,
                                cursor: 'pointer',
                                padding: '2px 4px',
                              }}
                            >
                              Clear
                            </button>
                          </div>
                        </div>

                        <div
                          style={{
                            maxHeight: '165px',
                            overflowY: 'auto',
                            display: 'grid',
                            gridTemplateColumns: 'repeat(auto-fill, minmax(168px, 1fr))',
                            gap: '6px',
                          }}
                        >
                          {filteredModalDepartments.map(dept => {
                            const isSelected = draftSelectedDepts.includes(dept.department);
                            return (
                              <button
                                key={dept.id}
                                type="button"
                                onClick={e => {
                                  e.stopPropagation();
                                  toggleDraftDepartment(dept.department);
                                }}
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: '8px',
                                  padding: '7px 10px',
                                  borderRadius: '8px',
                                  border: isSelected ? '1px solid #0E7490' : '1px solid #E2E8F0',
                                  backgroundColor: isSelected ? '#ECFEFF' : '#FFFFFF',
                                  color: isSelected ? '#0F172A' : '#475569',
                                  fontSize: '0.77rem',
                                  fontWeight: isSelected ? 700 : 500,
                                  cursor: 'pointer',
                                  textAlign: 'left',
                                }}
                              >
                                <span
                                  style={{
                                    width: '15px',
                                    height: '15px',
                                    borderRadius: '4px',
                                    backgroundColor: isSelected ? '#0E7490' : '#FFFFFF',
                                    border: isSelected ? 'none' : '1px solid #CBD5E1',
                                    color: '#FFFFFF',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    flexShrink: 0,
                                  }}
                                >
                                  {isSelected && <Check size={10} strokeWidth={3} />}
                                </span>
                                <span
                                  style={{
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                    whiteSpace: 'nowrap',
                                  }}
                                >
                                  {dept.department}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* 2. CALCULATION METHOD */}
                  <div>
                    <div className="lm-field-label">
                      <span>
                        Calculation Method <span style={{ color: '#EF4444' }}>*</span>
                      </span>
                    </div>

                    <div className="ot-method-grid">
                      <button
                        type="button"
                        className={`ot-method-card${draftCalcMethod === 'SALARY_BASED' ? ' is-active' : ''}`}
                        onClick={() => setDraftCalcMethod('SALARY_BASED')}
                      >
                        <span className="ot-method-radio" />
                        <div>
                          <div style={{ fontSize: '0.82rem', fontWeight: 700, color: '#1E293B' }}>
                            Salary Based Rate
                          </div>
                          <div style={{ fontSize: '0.72rem', color: '#64748B', marginTop: '2px' }}>
                            Derive hourly rate from monthly salary
                          </div>
                        </div>
                      </button>

                      <button
                        type="button"
                        className={`ot-method-card${draftCalcMethod === 'FIXED_HOURLY' ? ' is-active' : ''}`}
                        onClick={() => setDraftCalcMethod('FIXED_HOURLY')}
                      >
                        <span className="ot-method-radio" />
                        <div>
                          <div style={{ fontSize: '0.82rem', fontWeight: 700, color: '#1E293B' }}>
                            Fixed Hourly Rate
                          </div>
                          <div style={{ fontSize: '0.72rem', color: '#64748B', marginTop: '2px' }}>
                            Apply a flat ₹/hour overtime rate
                          </div>
                        </div>
                      </button>
                    </div>

                    {draftCalcMethod === 'FIXED_HOURLY' && (
                      <div style={{ marginTop: '10px', maxWidth: '220px' }}>
                        <label className="lm-field-label" htmlFor="ot-fixed-rate-input">
                          <span>
                            Fixed Hourly Rate <span style={{ color: '#EF4444' }}>*</span>
                          </span>
                        </label>
                        <div className="at-unit-field">
                          <input
                            id="ot-fixed-rate-input"
                            type="number"
                            min={1}
                            step="1"
                            value={draftFixedHourlyRate}
                            onChange={e => setDraftFixedHourlyRate(e.target.value)}
                          />
                          <span className="at-unit-suffix">₹ / hr</span>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* 3 & 4. TWO-COLUMN ROW: Monthly Divisor | OT Multiplier */}
                  <div className="lm-form-grid-2">
                    <div>
                      <label className="lm-field-label" htmlFor="ot-monthly-divisor">
                        <span>
                          Monthly Divisor <span style={{ color: '#EF4444' }}>*</span>
                        </span>
                      </label>
                      <select
                        id="ot-monthly-divisor"
                        data-testid="ot-monthly-divisor-select"
                        className="lm-select"
                        value={draftDivisorMode}
                        onChange={e => setDraftDivisorMode(e.target.value as OtSalaryDivisorMode)}
                      >
                        <option value="CALENDAR_DAYS">Automatic Month Days (28/29/30/31)</option>
                        <option value="FIXED_26">Statutory 26 Days</option>
                        <option value="FIXED_30">Fixed 30 Days</option>
                        <option value="WORKING_DAYS">Paid Working Days</option>
                        <option value="COMPANY_DIVISOR">Configured / Statutory Divisor</option>
                      </select>
                    </div>

                    <div>
                      <label className="lm-field-label" htmlFor="ot-multiplier">
                        <span>
                          OT Multiplier <span style={{ color: '#EF4444' }}>*</span>
                        </span>
                      </label>
                      <select
                        id="ot-multiplier"
                        data-testid="ot-multiplier-select"
                        className="lm-select"
                        value={draftMultiplier}
                        onChange={e => setDraftMultiplier(e.target.value as OvertimeMultiplierType)}
                      >
                        <option value="2x Salary">2× Salary (Statutory Rate)</option>
                        <option value="1.5x Salary">1.5× Salary</option>
                        <option value="1x Salary">1× Salary (Standard Rate)</option>
                      </select>
                    </div>
                  </div>

                  {/* 5 & 6. Standard Working Hours / Day | Rate Calculation Hours / Day (Independent Saved Fields) */}
                  <div className="lm-form-grid-2">
                    <div>
                      <label className="lm-field-label" htmlFor="ot-paid-hours">
                        <span>
                          Standard Working Hours / Day <span style={{ color: '#EF4444' }}>*</span>
                        </span>
                      </label>
                      <div className="at-unit-field">
                        <input
                          id="ot-paid-hours"
                          data-testid="ot-paid-hours-input"
                          type="number"
                          min={1}
                          max={24}
                          step="0.5"
                          value={draftPaidHoursPerDay}
                          onChange={e => setDraftPaidHoursPerDay(e.target.value)}
                        />
                        <span className="at-unit-suffix">hrs</span>
                      </div>
                      <div style={{ fontSize: '0.7rem', color: '#64748B', marginTop: '4px' }}>
                        Employee standard shift duration (e.g. 9h) — independent of rate divisor
                      </div>
                    </div>

                    <div>
                      <label className="lm-field-label" htmlFor="ot-rate-calc-hours">
                        <span>
                          Rate Calculation Hours / Day <span style={{ color: '#EF4444' }}>*</span>
                        </span>
                      </label>
                      <div className="at-unit-field">
                        <input
                          id="ot-rate-calc-hours"
                          data-testid="ot-rate-calc-hours-input"
                          type="number"
                          min={1}
                          max={24}
                          step="0.5"
                          value={draftRateCalcHoursPerDay}
                          onChange={e => {
                            setDraftRateCalcHoursPerDay(e.target.value);
                            setPreviewPaidHours(e.target.value);
                          }}
                        />
                        <span className="at-unit-suffix">hrs</span>
                      </div>
                      <div style={{ fontSize: '0.7rem', color: '#64748B', marginTop: '4px' }}>
                        Paid Hrs / Day for hourly rate (Daily Salary ÷ this, e.g. ₹500 ÷ 8 = ₹62.50/hr)
                      </div>
                    </div>
                  </div>

                  {/* 6b. OT Eligible After | Effective From */}
                  <div className="lm-form-grid-2" style={{ alignItems: 'start' }}>
                    <div>
                      <label className="lm-field-label" htmlFor="ot-eligible-hours">
                        <span>
                          OT Eligible After <span style={{ color: '#EF4444' }}>*</span>
                        </span>
                      </label>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                        <div className="at-unit-field">
                          <input
                            id="ot-eligible-hours"
                            data-testid="ot-eligible-after-hours-input"
                            type="number"
                            min={0}
                            max={24}
                            step="1"
                            value={draftEligibleAfterHours}
                            onChange={e => setDraftEligibleAfterHours(e.target.value)}
                          />
                          <span className="at-unit-suffix">hrs</span>
                        </div>
                        <div className="at-unit-field">
                          <input
                            aria-label="OT Eligible After Minutes"
                            data-testid="ot-eligible-after-mins-input"
                            type="number"
                            min={0}
                            max={59}
                            step="1"
                            value={draftEligibleAfterMins}
                            onChange={e => setDraftEligibleAfterMins(e.target.value)}
                          />
                          <span className="at-unit-suffix">mins</span>
                        </div>
                      </div>
                      <div style={{ fontSize: '0.7rem', color: '#64748B', marginTop: '4px' }}>
                        No OT up to this time; once exceeded, OT counts from Standard Working Hours (e.g. 9h 30m → 0m, 9h 31m → 31m, 9h 45m → 45m)
                      </div>
                    </div>

                    <div>
                      <label className="lm-field-label" htmlFor="ot-effective-from">
                        <span>
                          Effective From <span style={{ color: '#EF4444' }}>*</span>
                        </span>
                      </label>
                      <input
                        id="ot-effective-from"
                        data-testid="ot-effective-from-input"
                        type="date"
                        className="lm-input"
                        value={draftEffectiveFrom}
                        onChange={e => setDraftEffectiveFrom(e.target.value)}
                        required
                      />
                      <div style={{ fontSize: '0.7rem', color: '#64748B', marginTop: '4px' }}>
                        Policy applies to attendance from this date onwards
                      </div>
                    </div>
                  </div>

                  {/* 7. ROUND OT TO NEAREST 30 MINUTES SWITCH */}
                  <div className={`lm-rule-toggle-card${draftRoundOtToNearest30Mins ? ' is-on' : ''}`}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: '0.82rem', fontWeight: 700, color: '#1E293B' }}>
                        Round OT to nearest 30 minutes
                      </div>
                      <div style={{ fontSize: '0.72rem', color: '#64748B', marginTop: '2px', lineHeight: 1.4 }}>
                        {draftRoundOtToNearest30Mins
                          ? 'Rounds daily OT to nearest 30m (15m midpoint rounds down, e.g. 2h 45m → 2h 30m, 2h 46m → 3h 00m).'
                          : 'Keeps exact daily OT minutes after eligibility (worked minutes − standard working hours).'}
                      </div>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={draftRoundOtToNearest30Mins}
                        aria-label="Round OT to nearest 30 minutes"
                        data-testid="ot-round-30-toggle"
                        onClick={() => setDraftRoundOtToNearest30Mins(prev => !prev)}
                        className={`lm-switch-track${draftRoundOtToNearest30Mins ? ' is-on' : ''}`}
                        style={{ border: 'none', padding: 0, cursor: 'pointer' }}
                      >
                        <span className="lm-switch-thumb" />
                      </button>
                      <span
                        data-testid="ot-round-30-label"
                        style={{
                          fontSize: '0.76rem',
                          fontWeight: 700,
                          minWidth: '24px',
                          color: draftRoundOtToNearest30Mins ? '#0E7490' : '#64748B',
                        }}
                      >
                        {draftRoundOtToNearest30Mins ? 'ON' : 'OFF'}
                      </span>
                    </div>
                  </div>

                  {/* 8. Policy Status */}
                  <div
                    style={{
                      height: '44px',
                      padding: '0 14px',
                      borderRadius: '10px',
                      border: '1px solid #E7ECF3',
                      backgroundColor: '#F8FAFC',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                    }}
                  >
                    <div>
                      <span style={{ fontSize: '0.82rem', fontWeight: 700, color: '#1E293B' }}>
                        Policy Status
                      </span>
                      <span style={{ fontSize: '0.75rem', color: '#64748B', marginLeft: '8px' }}>
                        ({draftEnabled ? 'Enabled' : 'Disabled'})
                      </span>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={draftEnabled}
                      aria-label="Policy Status"
                      data-testid="ot-policy-status-toggle"
                      onClick={() => setDraftEnabled(prev => !prev)}
                      className={`lm-switch-track${draftEnabled ? ' is-on' : ''}`}
                      style={{ border: 'none', padding: 0, cursor: 'pointer' }}
                    >
                      <span className="lm-switch-thumb" />
                    </button>
                  </div>

                  {/* 9. CALCULATION PREVIEW (Always un-squished, height >= 170px) */}
                  <div data-testid="ot-calculation-preview-card" className="ot-preview-card">
                    <div className="ot-preview-header">
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <div
                          style={{
                            width: '26px',
                            height: '26px',
                            borderRadius: '7px',
                            backgroundColor: '#ECFEFF',
                            border: '1px solid #CFFAFE',
                            color: '#0E7490',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            flexShrink: 0,
                          }}
                        >
                          <Calculator size={14} />
                        </div>
                        <span style={{ fontSize: '0.82rem', fontWeight: 700, color: '#1E293B' }}>
                          Calculation Preview
                        </span>
                      </div>
                      <span className="lm-version-pill">Sample estimate</span>
                    </div>

                    <div style={{ padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
                      {/* 4 Sample Inputs */}
                      <div className="ot-preview-inputs">
                        <div>
                          <label style={{ display: 'block', fontSize: '0.7rem', fontWeight: 600, color: '#64748B', marginBottom: '4px' }}>
                            Monthly Salary (₹)
                          </label>
                          <input
                            type="number"
                            min={0}
                            step="500"
                            className="ot-preview-input"
                            value={previewSalary}
                            onChange={e => setPreviewSalary(e.target.value)}
                          />
                        </div>

                        <div>
                          <label style={{ display: 'block', fontSize: '0.7rem', fontWeight: 600, color: '#64748B', marginBottom: '4px' }}>
                            Month
                          </label>
                          <select
                            className="ot-preview-input"
                            value={previewMonth}
                            onChange={e => setPreviewMonth(e.target.value)}
                          >
                            {PREVIEW_MONTH_OPTIONS.map(opt => (
                              <option key={opt.value} value={opt.value}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div>
                          <label style={{ display: 'block', fontSize: '0.7rem', fontWeight: 600, color: '#64748B', marginBottom: '4px' }}>
                            Rate Calc Hrs / Day
                          </label>
                          <input
                            type="number"
                            min={1}
                            max={24}
                            step="0.5"
                            className="ot-preview-input"
                            data-testid="ot-preview-rate-calc-hours-input"
                            value={previewPaidHours}
                            onChange={e => {
                              setPreviewPaidHours(e.target.value);
                              setDraftRateCalcHoursPerDay(e.target.value);
                            }}
                          />
                        </div>

                        <div>
                          <label style={{ display: 'block', fontSize: '0.7rem', fontWeight: 600, color: '#64748B', marginBottom: '4px' }}>
                            OT Hours
                          </label>
                          <input
                            type="number"
                            min={0}
                            max={200}
                            step="0.5"
                            className="ot-preview-input"
                            value={previewOtHours}
                            onChange={e => setPreviewOtHours(e.target.value)}
                          />
                        </div>
                      </div>

                      {/* 4 Computed Output Cells */}
                      <div className="ot-preview-outputs">
                        <div className="ot-preview-cell">
                          <div style={{ fontSize: '0.68rem', color: '#64748B', fontWeight: 600 }}>Daily Rate</div>
                          <div style={{ fontSize: '0.92rem', fontWeight: 700, color: '#1E293B', marginTop: '2px' }}>
                            ₹{previewResult.dailyRate.toFixed(2)}
                          </div>
                        </div>

                        <div className="ot-preview-cell">
                          <div style={{ fontSize: '0.68rem', color: '#64748B', fontWeight: 600 }}>Hourly Rate</div>
                          <div style={{ fontSize: '0.92rem', fontWeight: 700, color: '#1E293B', marginTop: '2px' }}>
                            ₹{previewResult.baseHourlyRate.toFixed(2)}
                          </div>
                        </div>

                        <div className="ot-preview-cell is-last-plain">
                          <div style={{ fontSize: '0.68rem', color: '#64748B', fontWeight: 600 }}>Multiplier</div>
                          <div style={{ fontSize: '0.92rem', fontWeight: 700, color: '#1E293B', marginTop: '2px' }}>
                            {previewResult.shortMultiplier}
                          </div>
                        </div>

                        <div className="ot-preview-cell is-total">
                          <div style={{ fontSize: '0.68rem', color: '#15803D', fontWeight: 700 }}>OT Amount</div>
                          <div style={{ fontSize: '1rem', fontWeight: 800, color: '#15803D', marginTop: '1px' }}>
                            ₹
                            {previewResult.otAmount.toLocaleString('en-IN', {
                              minimumFractionDigits: 2,
                              maximumFractionDigits: 2,
                            })}
                          </div>
                        </div>
                      </div>

                      {/* Live Worked-Hours Example confirming Standard Hrs, Rate Calc Hrs & OT Eligible After */}
                      <div
                        style={{
                          fontSize: '0.72rem',
                          color: '#475569',
                          backgroundColor: '#F8FAFC',
                          border: '1px solid #E2E8F0',
                          borderRadius: '8px',
                          padding: '8px 10px',
                          lineHeight: 1.45,
                        }}
                      >
                        <strong style={{ color: '#0E7490' }}>Rule Check:</strong>{' '}
                        Standard {formatMinutesCompact(Math.round(previewResult.stdHrsNum * 60))} · Rate ÷{previewResult.paidHoursNum}h (₹{previewResult.baseHourlyRate.toFixed(2)}/hr) · ≤{formatMinutesCompact(previewResult.eligTotalMins)} = <strong>0m OT</strong> · Working{' '}
                        <strong>{formatMinutesCompact(previewResult.sampleWorkedMins)}</strong> ={' '}
                        <strong>{formatMinutesCompact(previewResult.sampleOtMins)} OT</strong> →{' '}
                        <strong style={{ color: '#15803D' }}>₹{previewResult.sampleOtAmt.toFixed(2)}</strong>
                      </div>
                    </div>
                  </div>

                  {/* 10. COLLAPSED ACCORDION: Advanced Settings */}
                  <div data-testid="ot-advanced-settings-card" className="ot-advanced-card">
                    <button
                      type="button"
                      className="ot-advanced-toggle"
                      onClick={() => setShowAdvancedInModal(prev => !prev)}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <Sliders size={14} color="#0E7490" />
                        <span style={{ fontSize: '0.79rem', fontWeight: 700 }}>
                          Advanced Settings (Exceptions, Wage Base &amp; Payslip Visibility)
                        </span>
                      </div>
                      {showAdvancedInModal ? (
                        <ChevronUp size={15} color="#64748B" />
                      ) : (
                        <ChevronDown size={15} color="#64748B" />
                      )}
                    </button>

                    {showAdvancedInModal && (
                      <div
                        style={{
                          padding: '14px',
                          borderTop: '1px solid #E7ECF3',
                          backgroundColor: '#FFFFFF',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '14px',
                        }}
                      >
                        <div className="lm-form-grid-2">
                          {draftCalcMethod === 'SALARY_BASED' && (
                            <div>
                              <label className="lm-field-label" style={{ fontSize: '0.75rem' }}>
                                Eligible Monthly Wage Base
                              </label>
                              <select
                                className="ot-preview-input"
                                value={draftWageBase}
                                onChange={e => setDraftWageBase(e.target.value as OtWageBaseMode)}
                              >
                                <option value="GROSS">Gross Salary (Default)</option>
                                <option value="BASIC">Basic + DA</option>
                                <option value="CTC">Monthly CTC</option>
                              </select>
                            </div>
                          )}

                          <div>
                            <label className="lm-field-label" style={{ fontSize: '0.75rem' }}>
                              Overtime Approval
                            </label>
                            <label
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: '8px',
                                height: '34px',
                                padding: '0 10px',
                                borderRadius: '8px',
                                border: '1px solid #E2E8F0',
                                backgroundColor: '#F8FAFC',
                                fontSize: '0.77rem',
                                fontWeight: 600,
                                color: '#1E293B',
                                cursor: 'pointer',
                                boxSizing: 'border-box',
                              }}
                            >
                              <input
                                type="checkbox"
                                checked={draftApprovalRequired}
                                onChange={e => setDraftApprovalRequired(e.target.checked)}
                                style={{ accentColor: '#0E7490' }}
                              />
                              Require HR / Manager Approval
                            </label>
                          </div>
                        </div>

                        {/* Compact Payslip Visibility */}
                        <div>
                          <div
                            style={{
                              fontSize: '0.74rem',
                              fontWeight: 700,
                              color: '#475569',
                              marginBottom: '6px',
                              display: 'flex',
                              alignItems: 'center',
                              gap: '5px',
                            }}
                          >
                            <Eye size={13} color="#0E7490" /> Payslip Visibility
                          </div>
                          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '8px' }}>
                            {(
                              [
                                { key: 'showOtAmountOnPayslip', label: 'Show OT Amount' },
                                { key: 'showOtHoursOnPayslip', label: 'Show OT Hours' },
                                { key: 'showOtCalculationDetailsOnPayslip', label: 'Show Formula' },
                              ] as const
                            ).map(item => (
                              <label
                                key={item.key}
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: '6px',
                                  padding: '6px 9px',
                                  borderRadius: '8px',
                                  border: `1px solid ${draftPayslipVis[item.key] ? '#A5F3FC' : '#E2E8F0'}`,
                                  backgroundColor: draftPayslipVis[item.key] ? '#ECFEFF' : '#F8FAFC',
                                  fontSize: '0.74rem',
                                  fontWeight: 600,
                                  color: '#1E293B',
                                  cursor: 'pointer',
                                }}
                              >
                                <input
                                  type="checkbox"
                                  checked={Boolean(draftPayslipVis[item.key])}
                                  onChange={e =>
                                    setDraftPayslipVis(prev => ({
                                      ...prev,
                                      [item.key]: e.target.checked,
                                    }))
                                  }
                                  style={{ accentColor: '#0E7490' }}
                                />
                                {item.label}
                              </label>
                            ))}
                          </div>
                        </div>

                        {/* Employee Overtime Exceptions (CEO Exempt) */}
                        <div style={{ borderTop: '1px solid #F1F5F9', paddingTop: '10px' }}>
                          <div
                            style={{
                              fontSize: '0.74rem',
                              fontWeight: 700,
                              color: '#475569',
                              marginBottom: '6px',
                              display: 'flex',
                              alignItems: 'center',
                              gap: '5px',
                            }}
                          >
                            <UserCheck size={13} color="#0E7490" /> Employee Exceptions (CEO Exempt)
                          </div>

                          <div
                            style={{
                              display: 'grid',
                              gridTemplateColumns: '1.2fr 0.9fr 0.8fr auto',
                              gap: '8px',
                              alignItems: 'end',
                            }}
                          >
                            <select
                              className="ot-preview-input"
                              value={selectedExceptionEmpId}
                              onChange={e => setSelectedExceptionEmpId(e.target.value)}
                            >
                              <option value="">Select employee...</option>
                              {filteredModalEmployees.map(emp => (
                                <option key={emp.id} value={emp.employeeId}>
                                  {emp.firstName} {emp.lastName} ({emp.department})
                                </option>
                              ))}
                            </select>

                            <select
                              className="ot-preview-input"
                              value={exceptionMode}
                              onChange={e =>
                                setExceptionMode(e.target.value as IndividualOtException)
                              }
                            >
                              <option value="Allow OT">Allow OT</option>
                              <option value="Block OT">Restrict OT</option>
                            </select>

                            <input
                              type="number"
                              min={0}
                              placeholder="Custom ₹/hr"
                              className="ot-preview-input"
                              value={exceptionCustomRate}
                              onChange={e => setExceptionCustomRate(e.target.value)}
                            />

                            <button
                              type="button"
                              disabled={!selectedExceptionEmpId}
                              onClick={handleStageEmployeeException}
                              className="lm-btn-primary"
                              style={{
                                height: '34px',
                                padding: '0 12px',
                                fontSize: '0.75rem',
                                opacity: selectedExceptionEmpId ? 1 : 0.45,
                                cursor: selectedExceptionEmpId ? 'pointer' : 'not-allowed',
                              }}
                            >
                              + Add
                            </button>
                          </div>

                          {visibleExceptionList.length > 0 && (
                            <div style={{ marginTop: '8px', display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                              {visibleExceptionList.map(ep => (
                                <span
                                  key={ep.id}
                                  className={`at-pill-badge ${ep.individualOtException === 'Block OT' ? 'is-red' : 'is-green'}`}
                                >
                                  {ep.employeeName}: {ep.individualOtException}
                                  {ep.customHourlyRate ? ` (₹${ep.customHourlyRate}/hr)` : ''}
                                  <button
                                    type="button"
                                    onClick={() => handleRemoveDraftException(ep.employeeId)}
                                    style={{
                                      background: 'none',
                                      border: 'none',
                                      padding: 0,
                                      cursor: 'pointer',
                                      color: 'inherit',
                                      display: 'inline-flex',
                                    }}
                                  >
                                    <X size={11} />
                                  </button>
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* STICKY MODAL FOOTER */}
              <div className="lm-modal-footer">
                <span className="lm-modal-summary">{modalRuleSummary}</span>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
                  <button
                    type="button"
                    className="lm-btn-ghost"
                    disabled={isSaving}
                    onClick={handleCancelModal}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="lm-btn-primary"
                    disabled={isSaving}
                    style={{ opacity: isSaving ? 0.7 : 1 }}
                  >
                    <Save size={14} />
                    {isSaving ? 'Saving Policy...' : 'Save Policy'}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
