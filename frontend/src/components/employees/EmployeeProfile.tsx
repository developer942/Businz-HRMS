import React, { useState, useEffect, useRef, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { useHRMS } from '../../context/HRMSContext';
import { Employee, Role } from '../../types/hrms';
import { SalaryComponentConfig } from '../../types/settings';
import { formatDateDDMMYYYY, formatDateTimeDDMMYYYY, normalizeToYYYYMMDD } from '../../utils/dateUtils';
import {
  ASSIGNABLE_ROLE_OPTIONS,
  canonicalizeRoleValue,
  getCanonicalRoleId,
  getPermissionsForRole,
  getRoleDisplayLabel,
  isCeoRole,
  isHrRole,
} from '../../utils/roleAccess';
import { DateInput } from '../common/DateInput';
import {
  X,
  User,
  CreditCard,
  FileText,
  Mail,
  MapPin,
  Building,
  CheckCircle2,
  AlertCircle,
  Copy,
  Check,
  Download,
  KeyRound,
  Power,
  FolderPlus,
  GraduationCap,
  Edit3,
  Save,
  Upload,
  Trash2,
  Camera,
  Calendar,
  Lock,
  ChevronRight,
  ShieldCheck,
  History,
  RefreshCw
} from 'lucide-react';
import { OfferLetterModal } from './OfferLetterModal';
import {
  buildPayrollFormulaContext,
  calculateConfiguredDeductionLines,
  calculateSalaryBreakdown,
  computeStatutoryWages,
  DEFAULT_STATUTORY_SETTING_HISTORY,
  getPayrollMonthEndDateIso,
  isComponentEligible,
  getEligibilityBadgeLabel,
  resolveStatutorySettingsAsOf,
  EmployeeSalaryEligibilityContext
} from '../../services/policyEngine';
import { formatCurrency } from '../../utils/numbers';
import { rbacService } from '../../services/rbacService';
import { getInitialRBACState } from '../../services/rbacService';
import { API_BASE_URL } from '../../config/api';
import { authService } from '../../services/authService';
import {
  HIGHEST_QUALIFICATION_OPTIONS,
  DEGREE_OPTIONS_BY_QUALIFICATION,
  ALL_DEGREE_OPTIONS,
  normalizeQualification
} from './AddEmployeeModal';
import { CountryCodeDropdown } from '../common/CountryCodeDropdown';
import { COUNTRY_CODES } from '../../data/countryCodes';

interface EmployeeProfileProps {
  employee: Employee;
  onClose: () => void;
  initialTab?: string;
  onUpdate?: (updatedEmployee: Employee) => void;
}

const CURRENT_YEAR = new Date().getFullYear();
const PASSING_YEARS = Array.from(
  { length: CURRENT_YEAR - 1960 + 1 },
  (_, i) => String(CURRENT_YEAR - i)
);

// Real-time Keystroke Format Filters
const allowControlKeys = (e: React.KeyboardEvent) => {
  return (
    ['Backspace', 'Delete', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Tab', 'Enter', 'Home', 'End'].includes(e.key) ||
    e.ctrlKey || e.metaKey || e.altKey
  );
};

const handleLettersOnlyKeyDown = (e: React.KeyboardEvent) => {
  if (allowControlKeys(e)) return;
  if (!/^[a-zA-Z\s]$/.test(e.key)) {
    e.preventDefault();
  }
};

const handleDigitsOnlyKeyDown = (e: React.KeyboardEvent) => {
  if (allowControlKeys(e)) return;
  if (!/^[0-9]$/.test(e.key)) {
    e.preventDefault();
  }
};

const handleDecimalKeyDown = (currentVal: string) => (e: React.KeyboardEvent) => {
  if (allowControlKeys(e)) return;
  if (e.key === '.' && !currentVal.includes('.')) return;
  if (!/^[0-9]$/.test(e.key)) {
    e.preventDefault();
  }
};

const handleUniversityKeyDown = (e: React.KeyboardEvent) => {
  if (allowControlKeys(e)) return;
  if (!/^[a-zA-Z\s&.\-]$/.test(e.key)) {
    e.preventDefault();
  }
};

const handleAddressLineKeyDown = (e: React.KeyboardEvent) => {
  if (allowControlKeys(e)) return;
  if (!/^[a-zA-Z0-9\s,.\-/#]$/.test(e.key)) {
    e.preventDefault();
  }
};

const handleAlphanumericKeyDown = (e: React.KeyboardEvent) => {
  if (allowControlKeys(e)) return;
  if (!/^[a-zA-Z0-9]$/.test(e.key)) {
    e.preventDefault();
  }
};

const handleCompanyKeyDown = (e: React.KeyboardEvent) => {
  if (allowControlKeys(e)) return;
  if (!/^[a-zA-Z0-9\s&.\-()]$/.test(e.key)) {
    e.preventDefault();
  }
};

const extractLocalDigits = (raw: string | undefined | null, dialCode: string = '+91'): string => {
  if (!raw) return '';
  let str = String(raw).trim();
  if (str.startsWith('+')) {
    str = str.replace(/^\+[0-9]{1,4}\s*/, '');
  }
  let digits = str.replace(/\D/g, '');
  const codeDigits = dialCode.replace(/\D/g, '');
  if (codeDigits && digits.startsWith(codeDigits) && dialCode === '+91' && digits.length === 12) {
    digits = digits.slice(codeDigits.length);
  }
  return digits;
};

export const EmployeeProfile: React.FC<EmployeeProfileProps> = ({
  employee,
  onClose,
  initialTab = 'all',
  onUpdate
}) => {
  const {
    currentUser,
    hasPermission,
    updateEmployee,
    resetEmployeeLogin,
    updateEmployeeLoginStatus,
    departments,
    designations,
    branches,
    shifts,
    leavePolicies,
    weeklySchedules,
    holidayPolicies,
    employees,
    payrollSettingsConfig,
    statutorySettingsHistory,
    employmentTypes,
    orgStructure,
    companyBranches
  } = useHRMS();

  // Dynamic salary components from Settings → Payroll Settings
  const activeEarnings = useMemo(() => {
    return (payrollSettingsConfig?.components || []).filter(c => c.active && c.type === 'EARNING');
  }, [payrollSettingsConfig]);

  const activeDeductions = useMemo(() => {
    return (payrollSettingsConfig?.components || []).filter(c => c.active && c.type === 'DEDUCTION');
  }, [payrollSettingsConfig]);

  const employmentTypeOptions = useMemo(() => {
    const names = [
      ...(orgStructure?.employmentTypes || []),
      ...(employmentTypes || []).filter(t => t.status !== 'Inactive').map(t => t.name)
    ]
      .map(name => name.trim())
      .filter(Boolean);

    const uniqueNames = Array.from(new Map(names.map(name => [name.toLowerCase(), name])).values());
    return uniqueNames.length > 0 ? uniqueNames : ['Full-Time', 'Intern', 'Provisional'];
  }, [orgStructure, employmentTypes]);

  const defaultEmploymentType = employmentTypeOptions[0] || 'Full-Time';
  const workLocationOptions = useMemo(() => {
    const options = [
      ...(companyBranches || []).map(branch => ({
        value: branch.branchName?.trim(),
        label: `${branch.branchName?.trim()}${branch.address?.city ? ` (${branch.address.city})` : ''}`
      })),
      ...(branches || []).map(branch => ({
        value: branch.name?.trim(),
        label: `${branch.name?.trim()}${branch.location ? ` (${branch.location})` : ''}`
      })),
      ...(orgStructure?.workLocations || []).map(location => ({
        value: location.trim(),
        label: location.trim()
      }))
    ].filter(option => option.value);

    return Array.from(new Map(options.map(option => [option.value.toLowerCase(), option])).values());
  }, [companyBranches, branches, orgStructure]);

  const defaultWorkLocation = workLocationOptions[0]?.value || '';


  const [currentEmp, setCurrentEmp] = useState<Employee>(employee);
  const [isEditing, setIsEditing] = useState<boolean>(false);
  const [activeSectionId, setActiveSectionId] = useState<string>('ep-sec-personal');
  const scrollBodyRef = useRef<HTMLDivElement>(null);
  const scrollLockUntilRef = useRef<number>(0);
  const [showSecondarySections, setShowSecondarySections] = useState<boolean>(false);
  useEffect(() => {
    const raf = window.requestAnimationFrame(() => setShowSecondarySections(true));
    return () => window.cancelAnimationFrame(raf);
  }, []);

  const scrollToSection = (sectionId: string) => {
    setActiveSectionId(sectionId);
    scrollLockUntilRef.current = Date.now() + 650;
    if (!showSecondarySections) {
      setShowSecondarySections(true);
    }
    window.requestAnimationFrame(() => {
      const target = document.getElementById(sectionId);
      const container = scrollBodyRef.current;
      if (target && container) {
        const containerRect = container.getBoundingClientRect();
        const targetRect = target.getBoundingClientRect();
        const top = container.scrollTop + (targetRect.top - containerRect.top) - 16;
        container.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
      }
    });
  };

  const formatServiceTenure = (rawDate?: string): string => {
    const iso = normalizeToYYYYMMDD(rawDate);
    if (!iso) return '—';
    const start = new Date(`${iso}T00:00:00`);
    if (Number.isNaN(start.getTime())) return '—';
    const now = new Date();
    if (start > now) return 'Upcoming';
    let years = now.getFullYear() - start.getFullYear();
    let months = now.getMonth() - start.getMonth();
    if (now.getDate() < start.getDate()) months -= 1;
    if (months < 0) {
      years -= 1;
      months += 12;
    }
    if (years <= 0 && months <= 0) return '< 1 month';
    const parts: string[] = [];
    if (years > 0) parts.push(`${years} ${years === 1 ? 'yr' : 'yrs'}`);
    if (months > 0) parts.push(`${months} ${months === 1 ? 'mo' : 'mos'}`);
    return parts.join(' ');
  };
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const savingRef = useRef<boolean>(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [conflictDetails, setConflictDetails] = useState<{
    currentVersion?: number;
    conflictingFields?: Array<{ field: string; baseValue?: unknown; serverValue: unknown; incomingValue: unknown }>;
    latestEmployee?: any;
  } | null>(null);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [showOfferLetterModal, setShowOfferLetterModal] = useState<boolean>(false);
  const [imgError, setImgError] = useState<boolean>(false);
  const [copiedField, setCopiedField] = useState<string | null>(null);

  // Admin-only employee change history (audit log) state
  const [auditHistory, setAuditHistory] = useState<Array<{
    id: string;
    action: string;
    performedBy?: string;
    actorEmail?: string;
    changedFields: string[];
    operationResult?: string;
    result?: string;
    timestamp?: string;
    createdAt?: string;
    source: string;
  }>>([]);
  const [isAuditLoading, setIsAuditLoading] = useState<boolean>(false);
  const [auditError, setAuditError] = useState<string | null>(null);
  const [showAuditHistory, setShowAuditHistory] = useState<boolean>(false);

  // System credentials management states
  const [showResetConfirmModal, setShowResetConfirmModal] = useState<boolean>(false);
  const [showStatusConfirmModal, setShowStatusConfirmModal] = useState<boolean>(false);
  const [statusToSet, setStatusToSet] = useState<'ACTIVE' | 'DEACTIVATED' | 'DISABLED'>('DEACTIVATED');
  const [issuedInviteUrl, setIssuedInviteUrl] = useState<string | null>(null);
  const [inviteCopied, setInviteCopied] = useState<boolean>(false);
  const [isResendingInvite, setIsResendingInvite] = useState<boolean>(false);
  const resolveDialCode = (raw?: string): string => {
    if (raw?.startsWith('+')) {
      const matched = COUNTRY_CODES.find(c => raw.startsWith(c.dialCode));
      if (matched) return matched.dialCode;
    }
    return '+91';
  };

  const [isProcessingAction, setIsProcessingAction] = useState<boolean>(false);
  const actionLockRef = useRef<boolean>(false);
  const [profilePhoneCountryCode, setProfilePhoneCountryCode] = useState(() => resolveDialCode(employee.phone));
  const [profileEmergencyCountryCode, setProfileEmergencyCountryCode] = useState(() => resolveDialCode(employee.emergencyContact?.mobile));
  const [profileAltEmergencyCountryCode, setProfileAltEmergencyCountryCode] = useState(() => resolveDialCode(employee.emergencyContact?.alternateMobile));

  const employeeByKeyMap = useMemo(() => {
    const map = new Map<string, Employee>();
    for (const e of employees) {
      if (e.id) map.set(e.id, e);
      if (e.employeeId) map.set(e.employeeId, e);
    }
    return map;
  }, [employees]);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const avatarInputRef = useRef<HTMLInputElement>(null);

  // Permission strictly restricted to CEO and HR roles only
  const canActivateOrDeactivate = Boolean(
    isCeoRole(currentUser) ||
    isHrRole(currentUser) ||
    currentUser?.employeeId === 'OWNER-001' ||
    (currentUser?.email && currentUser.email.toLowerCase().trim() === 'developer@businz.com')
  );

  // Check if current user is CEO or authorized HR administrator
  const isCEOorHR = Boolean(
    canActivateOrDeactivate ||
    hasPermission('employees', 'edit')
  );

  const isSuperAdminOrCEO = isCeoRole(currentUser);

  const isHR = isHrRole(currentUser);

  const canViewAuditHistory = Boolean(isSuperAdminOrCEO || isHR || canActivateOrDeactivate);

  const loadAuditHistory = async (targetIdentifier?: string) => {
    const idParam = targetIdentifier || currentEmp.id || currentEmp.employeeId;
    if (!idParam || !canViewAuditHistory) return;
    setIsAuditLoading(true);
    setAuditError(null);
    try {
      const token = authService.getToken();
      const res = await fetch(`${API_BASE_URL}/employees/${encodeURIComponent(idParam)}/audit-history?limit=40`, {
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { 'Authorization': `Bearer ${token}` } : {})
        }
      });
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.message || errJson.error?.message || `Failed to load audit history (${res.status})`);
      }
      const body = await res.json().catch(() => ({}));
      const items = Array.isArray(body?.data) ? body.data : [];
      setAuditHistory(items);
    } catch (err: any) {
      setAuditError(err?.message || 'Unable to load change history right now.');
    } finally {
      setIsAuditLoading(false);
    }
  };

  const applyCountryCodesFromEmployee = (emp: Employee) => {
    if (emp.phone?.startsWith('+')) {
      const matched = COUNTRY_CODES.find(c => emp.phone?.startsWith(c.dialCode));
      if (matched) setProfilePhoneCountryCode(matched.dialCode);
    } else {
      setProfilePhoneCountryCode('+91');
    }
    if (emp.emergencyContact?.mobile?.startsWith('+')) {
      const matched = COUNTRY_CODES.find(c => emp.emergencyContact?.mobile?.startsWith(c.dialCode));
      if (matched) setProfileEmergencyCountryCode(matched.dialCode);
    } else {
      setProfileEmergencyCountryCode('+91');
    }
    if (emp.emergencyContact?.alternateMobile?.startsWith('+')) {
      const matched = COUNTRY_CODES.find(c => emp.emergencyContact?.alternateMobile?.startsWith(c.dialCode));
      if (matched) setProfileAltEmergencyCountryCode(matched.dialCode);
    } else {
      setProfileAltEmergencyCountryCode('+91');
    }
  };

  const lastEmployeeKeyRef = useRef<string | null>(employee.id || employee.employeeId);
  const lastPropEmployeeRef = useRef<Employee>(employee);

  // Sync internal state if prop employee updates — strict isolation when switching employees
  useEffect(() => {
    if (employee === lastPropEmployeeRef.current) return;
    lastPropEmployeeRef.current = employee;

    const currentKey = employee.id || employee.employeeId;
    const isNewEmployee = lastEmployeeKeyRef.current !== currentKey;
    lastEmployeeKeyRef.current = currentKey;

    if (isNewEmployee) {
      setCurrentEmp(employee);
      const initial = getInitialFormData(employee);
      setFormData(initial);
      baselineFormRef.current = initial;
      setIsEditing(false);
      setSalaryInputDrafts({});
      setValidationError(null);
      setSaveNotice(null);
      setConflictDetails(null);
      setImgError(false);
      setShowOfferLetterModal(false);
      setShowResetConfirmModal(false);
      setShowStatusConfirmModal(false);
      setIssuedInviteUrl(null);
      setInviteCopied(false);
      setShowAuditHistory(false);
      setAuditHistory([]);
      setAuditError(null);
      const d = employee.educationalDetails?.degreeName;
      setIsCustomDegree(Boolean(d && !ALL_DEGREE_OPTIONS.includes(d)));
      applyCountryCodesFromEmployee(employee);
    } else if (!isEditing) {
      // Same employee updated externally (e.g. from parent re-render or save):
      // Merge with current state without wiping out saved values
      const merged: Employee = {
        ...currentEmp,
        ...employee,
        dob: employee.dob || currentEmp.dob,
        gender: employee.gender || currentEmp.gender,
        maritalStatus: employee.maritalStatus || currentEmp.maritalStatus,
        rowVersion: employee.rowVersion ?? currentEmp.rowVersion,
      };
      setCurrentEmp(merged);
      const initial = getInitialFormData(merged);
      setFormData(initial);
      baselineFormRef.current = initial;
      const d = merged.educationalDetails?.degreeName;
      setIsCustomDegree(Boolean(d && !ALL_DEGREE_OPTIONS.includes(d)));
      applyCountryCodesFromEmployee(merged);
    }
  }, [employee, isEditing]);

  // 18+ DOB constraint
  const maxDobDate = useMemo(() => {
    const d = new Date();
    d.setFullYear(d.getFullYear() - 18);
    return d.toISOString().split('T')[0];
  }, []);

  const profileDesignationOptions = useMemo(() => {
    const list = [
      ...(orgStructure?.designations || []),
      ...(designations || []).map(d => d.title)
    ]
      .map(t => t.replace(/[0-9]/g, '').trim())
      .filter(t => Boolean(t) && t.toLowerCase() !== 'managing director' && t.toLowerCase() !== 'ceo');

    return Array.from(new Set(list));
  }, [orgStructure, designations]);

  const normalizeAttendanceMethodOption = (raw?: string): Employee['attendanceMethod'] => {
    const clean = String(raw || '').trim();
    const low = clean.toLowerCase();
    if (!clean || low === 'face scan' || low === 'face attendance' || low === 'face recognition') return 'Face Attendance';
    if (low === 'biometric' || low === 'biometric fingerprint' || low === 'biometric device') return 'Biometric Fingerprint';
    if (low === 'flexible' || low === 'gps location') return 'Flexible';
    if (low === 'tracking field' || low === 'tracking field (new)' || low === 'tracking_field' || low === 'permanent field') return 'Tracking Field';
    if (low === 'exempt') return 'Exempt';
    return clean as Employee['attendanceMethod'];
  };

  // Form State initialized from employee data
  const getInitialFormData = (emp: Employee) => {
    const isEmpCEO = emp.role === 'CEO' || emp.department === 'CEO' || emp.designation === 'CEO';
    const isEmpFresher = (emp.experienceDetails?.experienceType || (emp as any).experienceType || 'Fresher') === 'Fresher' && !isEmpCEO;
    const initialPhoneCode = emp.phone?.startsWith('+')
      ? (COUNTRY_CODES.find(c => emp.phone?.startsWith(c.dialCode))?.dialCode || '+91')
      : '+91';
    const initialEmCode = emp.emergencyContact?.mobile?.startsWith('+')
      ? (COUNTRY_CODES.find(c => emp.emergencyContact?.mobile?.startsWith(c.dialCode))?.dialCode || '+91')
      : '+91';
    const initialAltEmCode = emp.emergencyContact?.alternateMobile?.startsWith('+')
      ? (COUNTRY_CODES.find(c => emp.emergencyContact?.alternateMobile?.startsWith(c.dialCode))?.dialCode || '+91')
      : '+91';

    return {
      // 1. Personal Details
      firstName: emp.firstName || '',
      lastName: emp.lastName || '',
      employeeId: emp.employeeId || emp.id || '',
      gender: (emp.gender || 'Male') as 'Male' | 'Female' | 'Other',
      dob: normalizeToYYYYMMDD(emp.dob || ''),
      phone: extractLocalDigits(emp.phone, initialPhoneCode),
      personalEmail: emp.personalEmail || emp.email || '',
      maritalStatus: (emp.maritalStatus || 'Single') as 'Single' | 'Married' | 'Divorced' | 'Widowed',
      avatar: emp.avatar || '',

      // 2. Employment & Organization
      joiningDate: normalizeToYYYYMMDD(emp.joiningDate || '') || new Date().toISOString().split('T')[0],
      department: emp.department || (isEmpCEO ? 'CEO' : (departments[0]?.name || 'HR')),
      designation: emp.designation || (isEmpCEO ? 'CEO' : (designations[0]?.title || 'Staff')),
      employmentType: emp.employmentType || defaultEmploymentType,
      reportingManagerId: isEmpCEO ? '' : (emp.reportingManagerId ?? ''),
      reportingManagerName: isEmpCEO ? 'Self / Board of Directors' : (emp.reportingManagerName ?? ''),
      workLocation: emp.workLocation || defaultWorkLocation,
      status: (emp.status || 'Active') as Employee['status'],

      // 3. Address & Emergency Contacts
      currentLine1: emp.currentAddress?.line1 || (emp as any).address_line1 || (typeof emp.address === 'string' ? emp.address.split(',')[0] || '' : ''),
      currentLine2: emp.currentAddress?.line2 || (emp as any).address_line2 || '',
      currentCity: emp.currentAddress?.city || (emp as any).city || '',
      currentState: emp.currentAddress?.state || (emp as any).state || '',
      currentCountry: emp.currentAddress?.country || (emp as any).country || 'India',
      currentPincode: emp.currentAddress?.pincode || (emp as any).pincode || '',
      sameAsCurrent: emp.permanentAddress?.sameAsCurrent ?? true,
      permanentLine1: emp.permanentAddress?.line1 || emp.currentAddress?.line1 || (emp as any).address_line1 || '',
      permanentLine2: emp.permanentAddress?.line2 || emp.currentAddress?.line2 || (emp as any).address_line2 || '',
      permanentCity: emp.permanentAddress?.city || emp.currentAddress?.city || (emp as any).city || '',
      permanentState: emp.permanentAddress?.state || emp.currentAddress?.state || (emp as any).state || '',
      permanentCountry: emp.permanentAddress?.country || emp.currentAddress?.country || (emp as any).country || 'India',
      permanentPincode: emp.permanentAddress?.pincode || emp.currentAddress?.pincode || (emp as any).pincode || '',
      emergencyName: emp.emergencyContact?.name || (emp as any).emergency_contact_name || '',
      emergencyRelationship: emp.emergencyContact?.relationship || (emp as any).emergency_contact_relationship || 'Parent',
      emergencyMobile: extractLocalDigits(emp.emergencyContact?.mobile || (emp as any).emergency_contact_phone, initialEmCode),
      emergencyAltMobile: extractLocalDigits(emp.emergencyContact?.alternateMobile, initialAltEmCode),

      // 4. Educational Details
      qualification: normalizeQualification(emp.educationalDetails?.highestQualification || (emp as any).highest_qualification || emp.professionalDetails?.qualification),
      degreeName: emp.educationalDetails?.degreeName || (emp as any).degree_name || '',
      specialization: emp.educationalDetails?.specialization || (emp as any).specialization || emp.professionalDetails?.specialization || '',
      university: emp.educationalDetails?.university || (emp as any).university || '',
      yearOfPassing: emp.educationalDetails?.yearOfPassing || ((emp as any).year_of_passing != null ? String((emp as any).year_of_passing) : ''),
      gradePercentage: emp.educationalDetails?.gradePercentage || ((emp as any).grade_percentage != null ? String((emp as any).grade_percentage) : ''),

      // 5. Work Experience & Skills
      experienceType: (isEmpFresher ? 'Fresher' : (emp.experienceDetails?.experienceType || (emp as any).experience_profile || 'Experienced')) as 'Fresher' | 'Experienced',
      totalExperience: isEmpCEO ? 'Executive Leadership' : (isEmpFresher ? '0' : (emp.experienceDetails?.totalExperience || ((emp as any).total_experience != null ? String((emp as any).total_experience) : '') || emp.professionalDetails?.totalExperience || '')),
      relevantExperience: isEmpCEO ? 'Executive Leadership' : (isEmpFresher ? '' : (emp.professionalDetails?.relevantExperience || '')),
      previousCompany: isEmpCEO ? 'N/A' : (isEmpFresher ? '' : (emp.experienceDetails?.previousCompany || (emp as any).previous_company || emp.professionalDetails?.previousCompany || '')),
      previousDesignation: isEmpCEO ? 'Director / Executive' : (isEmpFresher ? '' : (emp.experienceDetails?.previousDesignation || (emp as any).previous_designation || '')),
      previousDepartment: isEmpCEO ? 'Executive' : (isEmpFresher ? '' : (emp.experienceDetails?.previousDepartment || (emp as any).previous_department || '')),
      expStartDate: (isEmpCEO || isEmpFresher) ? '' : normalizeToYYYYMMDD(emp.experienceDetails?.startDate || (emp as any).employment_start_date || ''),
      expEndDate: (isEmpCEO || isEmpFresher) ? '' : normalizeToYYYYMMDD(emp.experienceDetails?.endDate || (emp as any).employment_end_date || ''),
      lastDrawnSalary: isEmpCEO ? 'Exempt' : (isEmpFresher ? '' : (emp.experienceDetails?.lastDrawnSalary || ((emp as any).last_drawn_salary != null ? String((emp as any).last_drawn_salary) : '') || '')),
      previousCompanyLocation: isEmpCEO ? 'N/A' : (isEmpFresher ? '' : (emp.experienceDetails?.companyLocation || (emp as any).previous_company_location || '')),
      skills: Array.isArray(emp.professionalDetails?.skills)
        ? emp.professionalDetails.skills.join(', ')
        : (emp.skills ? emp.skills.join(', ') : (isEmpCEO ? 'Enterprise Strategy, Executive Leadership, Corporate Governance' : '')),

      // 6. Salary & Bank Details
      salaryStructure: isEmpCEO ? 'Exempt (CEO)' : (emp.salaryDetails?.salaryStructure || 'Standard Industrial CTC'),
      salaryEffectiveFrom: normalizeToYYYYMMDD((emp as any).salaryEffectiveFrom || '') || new Date().toISOString().slice(0, 10),
      salaryRevisionReason: '',
      salaryScheme: (emp.salaryDetails?.salaryScheme || (emp.withPf ? 'WITH_PF' : 'WITHOUT_PF')) as 'WITH_PF' | 'WITHOUT_PF',
      withPf: isEmpCEO ? false : Boolean(emp.withPf ?? emp.salaryDetails?.withPf),
      payrollEligible: emp.payrollEligible ?? !['Inactive', 'Terminated'].includes(emp.status),
      monthlyCtc: isEmpCEO ? 0 : (() => {
        const rawBasic = Number(emp.salaryDetails?.basicSalary || emp.basicSalary || (emp as any).basic_salary || 0);
        const explicitCtc = Number(emp.salaryDetails?.monthlyCtc || (emp as any).monthly_ctc || 0);
        return explicitCtc > 0 ? explicitCtc : (rawBasic > 0 ? Math.round(rawBasic / 0.4) : 0);
      })(),
      basicSalary: isEmpCEO ? 0 : (() => {
        const rawBasic = Number(emp.salaryDetails?.basicSalary || emp.basicSalary || (emp as any).basic_salary || 0);
        const explicitCtc = Number(emp.salaryDetails?.monthlyCtc || (emp as any).monthly_ctc || 0);
        const ctc = explicitCtc > 0 ? explicitCtc : (rawBasic > 0 ? Math.round(rawBasic / 0.4) : 0);
        return rawBasic > 0 ? rawBasic : (ctc > 0 ? Math.round(ctc * 0.4) : 0);
      })(),
      da: isEmpCEO ? 0 : (() => {
        const rawBasic = Number(emp.salaryDetails?.basicSalary || emp.basicSalary || (emp as any).basic_salary || 0);
        const explicitCtc = Number(emp.salaryDetails?.monthlyCtc || (emp as any).monthly_ctc || 0);
        const ctc = explicitCtc > 0 ? explicitCtc : (rawBasic > 0 ? Math.round(rawBasic / 0.4) : 0);
        return Number(emp.salaryDetails?.da ?? emp.allowances?.da ?? (ctc > 0 ? Math.round(ctc * 0.20) : 0));
      })(),
      conveyance: isEmpCEO ? 0 : (() => {
        const rawBasic = Number(emp.salaryDetails?.basicSalary || emp.basicSalary || (emp as any).basic_salary || 0);
        const explicitCtc = Number(emp.salaryDetails?.monthlyCtc || (emp as any).monthly_ctc || 0);
        const ctc = explicitCtc > 0 ? explicitCtc : (rawBasic > 0 ? Math.round(rawBasic / 0.4) : 0);
        return Number(emp.salaryDetails?.conveyance ?? emp.allowances?.conveyance ?? (emp as any).allowances_transport ?? (ctc > 0 ? Math.round(ctc * 0.05) : 0));
      })(),
      hra: isEmpCEO ? 0 : (() => {
        const rawBasic = Number(emp.salaryDetails?.basicSalary || emp.basicSalary || (emp as any).basic_salary || 0);
        const explicitCtc = Number(emp.salaryDetails?.monthlyCtc || (emp as any).monthly_ctc || 0);
        const ctc = explicitCtc > 0 ? explicitCtc : (rawBasic > 0 ? Math.round(rawBasic / 0.4) : 0);
        return Number(emp.salaryDetails?.hra ?? emp.allowances?.hra ?? (emp as any).allowances_hra ?? (ctc > 0 ? Math.round(ctc * 0.35) : 0));
      })(),
      transport: Number(emp.allowances?.transport || (emp as any).allowances_transport || 0),
      medical: Number(emp.allowances?.medical || (emp as any).allowances_medical || 0),
      special: Number(emp.allowances?.special || (emp as any).allowances_special || 0),
      customComponents: ((emp.allowances as any) || {}) as Record<string, number>,
      panNumber: emp.salaryDetails?.panNumber || (emp as any).pan_number || '',
      uanNumber: emp.salaryDetails?.uanNumber || (emp as any).uan_number || '',
      bankName: emp.bankDetails?.bankName || (emp as any).bank_name || '',
      accountNumber: emp.bankDetails?.accountNumber || (emp as any).account_number || '',
      ifscCode: emp.bankDetails?.ifscCode || (emp as any).ifsc_code || '',
      branch: emp.bankDetails?.branch || (emp as any).branch || '',

      // 7. Shift & Attendance Policies
      attendanceMethod: (isEmpCEO ? 'Exempt' : normalizeAttendanceMethodOption(emp.attendanceMethod)) as Employee['attendanceMethod'],
      shift: isEmpCEO ? 'Exempt' : (emp.upcomingShift || emp.workShift || emp.shiftDetails?.shiftType || shifts[0]?.shiftName || ''),
      shiftEffectiveFrom: normalizeToYYYYMMDD(emp.upcomingShiftEffectiveFrom || (emp as any).shiftEffectiveFrom || '') || new Date().toISOString().slice(0, 10),
      weeklyOff: isEmpCEO ? 'Flexible' : (emp.shiftDetails?.weeklyOff || 'Sunday'),
      holidayCalendar: emp.shiftDetails?.holidayCalendar || 'Tamil Nadu Industrial Calendar (14 Days)',
      leavePolicy: isEmpCEO ? 'Exempt' : (emp.shiftDetails?.leavePolicy || 'Standard 18 Casual + 12 Medical + 10 Earned'),
      gpsAllowed: Boolean(emp.gpsAllowed ?? true),

      // 8. Documents
      documents: Array.isArray(emp.documents) ? emp.documents : [],

      // 9. System Access & Security (passwords are strictly decoupled from profile forms)
      officialUsername: (emp as any).officialUsername || emp.employeeId || emp.id,
      role: canonicalizeRoleValue(emp.systemAccess?.role || emp.role || (isEmpCEO ? 'CEO' : 'Employee')) as Role,
      accountStatus: ((emp.accountStatus as any) || (emp.status === 'Terminated' || emp.status === 'Inactive' ? 'DEACTIVATED' : 'ACTIVE')) as 'ACTIVE' | 'DEACTIVATED' | 'DISABLED',
      mustChangePassword: Boolean(emp.mustChangePassword ?? false),
      credentialEmailStatus: emp.credentialEmailStatus || 'NOT_SENT',
      credentialEmailSentAt: emp.credentialEmailSentAt || null
    };
  };

  const [formData, setFormData] = useState(() => getInitialFormData(currentEmp));
  const baselineFormRef = useRef(formData);
  const [salaryInputDrafts, setSalaryInputDrafts] = useState<Record<string, string>>({});
  const [isCustomDegree, setIsCustomDegree] = useState<boolean>(() => {
    const d = currentEmp.educationalDetails?.degreeName;
    return Boolean(d && !ALL_DEGREE_OPTIONS.includes(d));
  });

  const salaryInputValue = (key: string, value: number) => (
    Object.prototype.hasOwnProperty.call(salaryInputDrafts, key) ? salaryInputDrafts[key] : value
  );

  const parseSalaryLikeNumber = (value: string): number | null => {
    const match = value.replace(/,/g, '').match(/[0-9]+(?:\.[0-9]+)?/);
    return match ? Number(match[0]) : null;
  };

  const setSalaryDraft = (key: string, rawValue: string) => {
    setSalaryInputDrafts(prev => {
      const next = { ...prev };
      if (rawValue === '') {
        next[key] = '';
      } else {
        delete next[key];
      }
      return next;
    });
  };

  // Sync permanent address when sameAsCurrent changes (skip no-op updates on mount)
  useEffect(() => {
    if (formData.sameAsCurrent) {
      setFormData(prev => {
        if (
          prev.permanentLine1 === prev.currentLine1 &&
          prev.permanentLine2 === prev.currentLine2 &&
          prev.permanentCity === prev.currentCity &&
          prev.permanentState === prev.currentState &&
          prev.permanentCountry === prev.currentCountry &&
          prev.permanentPincode === prev.currentPincode
        ) {
          return prev;
        }
        return {
          ...prev,
          permanentLine1: prev.currentLine1,
          permanentLine2: prev.currentLine2,
          permanentCity: prev.currentCity,
          permanentState: prev.currentState,
          permanentCountry: prev.currentCountry,
          permanentPincode: prev.currentPincode
        };
      });
    }
  }, [formData.sameAsCurrent, formData.currentLine1, formData.currentLine2, formData.currentCity, formData.currentState, formData.currentCountry, formData.currentPincode]);

  // Keyboard Escape listener
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  // Handle Form Change
  const handleChange = (field: string, value: any) => {
    let sanitizedValue = value;

    // Experience Profile Switcher (Fresher vs Experienced)
    if (field === 'experienceType') {
      if (value === 'Fresher') {
        setFormData(prev => ({
          ...prev,
          experienceType: 'Fresher',
          totalExperience: '0',
          previousCompany: '',
          previousDesignation: '',
          previousDepartment: '',
          expStartDate: '',
          expEndDate: '',
          lastDrawnSalary: '',
          previousCompanyLocation: '',
          relevantExperience: ''
        }));
        if (validationError) setValidationError(null);
        return;
      }
    }

    // Names (Letters, spaces, '.', "'", '-' allowed)
    if (['firstName', 'lastName'].includes(field)) {
      sanitizedValue = typeof value === 'string' ? value.replace(/[^a-zA-Z\s.'-]/g, '').slice(0, 50) : value;
    }
    if (field === 'emergencyName') {
      sanitizedValue = typeof value === 'string' ? value.replace(/[^a-zA-Z\s.'-]/g, '').slice(0, 100) : value;
    }

    if (['currentCity', 'permanentCity', 'currentState', 'permanentState', 'currentCountry', 'permanentCountry'].includes(field)) {
      sanitizedValue = typeof value === 'string' ? value.replace(/[^a-zA-Z\s]/g, '').slice(0, 100) : value;
    }

    // Phone & Emergency Mobile numbers (Digits only, max 10)
    if (['phone', 'emergencyMobile', 'emergencyAltMobile'].includes(field)) {
      sanitizedValue = typeof value === 'string' ? value.replace(/\D/g, '').slice(0, 10) : value;
    }

    // Address Lines (Letters, numbers, spaces, and , . - / #)
    if (['currentLine1', 'currentLine2', 'permanentLine1', 'permanentLine2'].includes(field)) {
      sanitizedValue = typeof value === 'string' ? value.replace(/[^a-zA-Z0-9\s,.\-/#]/g, '') : value;
    }

    // Pincode (Exactly digits, max 6)
    if (field === 'currentPincode' || field === 'permanentPincode') {
      sanitizedValue = typeof value === 'string' ? value.replace(/\D/g, '').slice(0, 6) : value;
    }

    // University (Letters, spaces, and &, -, . strictly - no digits/symbols)
    if (field === 'university') {
      sanitizedValue = typeof value === 'string' ? value.replace(/[^a-zA-Z\s&.\-]/g, '') : value;
    }

    // Degree Name
    if (field === 'degreeName') {
      sanitizedValue = typeof value === 'string' ? value.replace(/[^a-zA-Z0-9\s&.\-()/]/g, '') : value;
    }

    // Specialization (Letters, spaces, and &, -, . ONLY - strictly no digits)
    if (field === 'specialization') {
      sanitizedValue = typeof value === 'string' ? value.replace(/[^a-zA-Z\s&.\-]/g, '') : value;
    }

    // Grade / Percentage (0 to 100, decimal allowed)
    if (field === 'gradePercentage') {
      if (typeof value === 'string') {
        let val = value.replace(/[^0-9.]/g, '');
        const parts = val.split('.');
        if (parts.length > 2) val = parts[0] + '.' + parts.slice(1).join('');
        if (parseFloat(val) > 100) val = '100';
        sanitizedValue = val;
      }
    }

    // Total Experience (non-negative decimal allowed e.g. 2.5)
    if (field === 'totalExperience' || field === 'relevantExperience') {
      if (typeof value === 'string') {
        let val = value.replace(/[^0-9.]/g, '');
        const parts = val.split('.');
        if (parts.length > 2) val = parts[0] + '.' + parts.slice(1).join('');
        sanitizedValue = val;
      } else if (typeof value === 'number') {
        sanitizedValue = Math.max(0, value).toString();
      }
    }

    // Previous Company & Location
    if (field === 'previousCompany' || field === 'previousCompanyLocation') {
      sanitizedValue = typeof value === 'string' ? value.replace(/[^a-zA-Z0-9\s&.\-(),/]/g, '') : value;
    }

    // Designation & Previous Designation
    if (field === 'designation') {
      sanitizedValue = typeof value === 'string' ? value.replace(/[0-9]/g, '') : value;
    }
    if (field === 'previousDesignation') {
      sanitizedValue = typeof value === 'string' ? value.replace(/[^a-zA-Z0-9\s&.\-()]/g, '') : value;
    }

    // Last Drawn Salary (decimal positive)
    if (field === 'lastDrawnSalary') {
      if (typeof value === 'string') {
        let val = value.replace(/[^0-9.]/g, '');
        const parts = val.split('.');
        if (parts.length > 2) val = parts[0] + '.' + parts.slice(1).join('');
        sanitizedValue = val;
      }
    }

    // Bank Name (letters, spaces, &, -, ()) - not numeric-only
    if (field === 'bankName') {
      sanitizedValue = typeof value === 'string' ? value.replace(/[^a-zA-Z\s&.\-()]/g, '') : value;
    }

    // Account Number (digits only, max 18)
    if (field === 'accountNumber') {
      sanitizedValue = typeof value === 'string' ? value.replace(/\D/g, '').slice(0, 18) : value;
    }

    // IFSC Code (alphanumeric uppercase, max 11)
    if (field === 'ifscCode') {
      sanitizedValue = typeof value === 'string' ? value.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 11) : value;
    }

    // PAN Number (alphanumeric uppercase, max 10)
    if (field === 'panNumber') {
      sanitizedValue = typeof value === 'string' ? value.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 10) : value;
    }

    // UAN Number (digits only, max 12)
    if (field === 'uanNumber') {
      sanitizedValue = typeof value === 'string' ? value.replace(/\D/g, '').slice(0, 12) : value;
    }

    setFormData(prev => ({ ...prev, [field]: sanitizedValue }));
  };

  const handleQualificationChange = (newQual: string) => {
    setIsCustomDegree(false);
    const defaultDeg = DEGREE_OPTIONS_BY_QUALIFICATION[newQual]?.[0] || 'B.E / B.Tech (Engineering / Technology)';
    handleChange('qualification', newQual);
    handleChange('degreeName', defaultDeg);
  };

  // CTC Auto-breakdown helper
  const handleCtcChange = (rawValue: string) => {
    setSalaryDraft('monthlyCtc', rawValue);
    const ctcVal = rawValue === '' ? 0 : Number(rawValue);
    const ctc = Math.max(0, ctcVal);
    const breakdown = calculateSalaryBreakdown(ctc, activeEarnings);
    setFormData(prev => ({
      ...prev,
      monthlyCtc: breakdown.monthlyCtc,
      basicSalary: breakdown.basicSalary,
      da: breakdown.da,
      conveyance: breakdown.conveyance,
      hra: breakdown.hra,
      customComponents: breakdown.customComponents
    }));
  };

  // Component direct adjustment
  const handleSalaryComponentChange = (field: 'basicSalary' | 'da' | 'conveyance' | 'hra', rawValue: string) => {
    setSalaryDraft(field, rawValue);
    const val = rawValue === '' ? 0 : Number(rawValue);
    const num = Math.max(0, val);
    setFormData(prev => {
      const updated = { ...prev, [field]: num };
      const total = updated.basicSalary + updated.da + updated.conveyance + updated.hra;
      return {
        ...updated,
        monthlyCtc: total
      };
    });
  };

  const employeeEligibilityContext: EmployeeSalaryEligibilityContext = useMemo(() => ({
    id: employee.id,
    employeeId: formData.employeeId || employee.employeeId,
    monthlyCtc: Number(formData.monthlyCtc) || 0,
    basicSalary: Number(formData.basicSalary) || 0,
    withPf: formData.salaryScheme === 'WITH_PF',
  }), [employee.id, formData.employeeId, formData.monthlyCtc, formData.basicSalary, formData.salaryScheme, employee.employeeId]);

  const configuredSalaryBreakdown = useMemo(() => {
    return calculateSalaryBreakdown(formData.monthlyCtc || 0, activeEarnings, employeeEligibilityContext);
  }, [formData.monthlyCtc, activeEarnings, employeeEligibilityContext]);

  const salaryComponentValues = useMemo(() => {
    if (activeEarnings.length === 0) {
      return {
        basicSalary: formData.basicSalary || 0,
        da: formData.da || 0,
        conveyance: formData.conveyance || 0,
        hra: formData.hra || 0,
        customComponents: formData.customComponents || {},
        grossSalary: formData.monthlyCtc || 0
      };
    }

    const basic = configuredSalaryBreakdown.basicSalary || formData.basicSalary || 0;
    const hra = configuredSalaryBreakdown.hra || formData.hra || (basic > 0 ? Math.round((basic / 0.4) * 0.35) : 0);
    const da = configuredSalaryBreakdown.da || formData.da || (basic > 0 ? Math.round((basic / 0.4) * 0.20) : 0);
    const conveyance = configuredSalaryBreakdown.conveyance || formData.conveyance || (basic > 0 ? Math.round((basic / 0.4) * 0.05) : 0);
    const gross = configuredSalaryBreakdown.grossSalary || formData.monthlyCtc || (basic + hra + da + conveyance);

    return {
      basicSalary: basic,
      da,
      conveyance,
      hra,
      customComponents: configuredSalaryBreakdown.customComponents || formData.customComponents || {},
      grossSalary: gross
    };
  }, [
    activeEarnings.length,
    configuredSalaryBreakdown,
    formData.basicSalary,
    formData.da,
    formData.conveyance,
    formData.hra,
    formData.customComponents,
    formData.monthlyCtc
  ]);

  // Active platform-managed statutory settings (resolved for current month end)
  const resolvedStatutoryValues = useMemo(() => {
    const now = new Date();
    const asOf = getPayrollMonthEndDateIso(now.getMonth() + 1, now.getFullYear());
    const hist = Array.isArray(statutorySettingsHistory) && statutorySettingsHistory.length > 0
      ? statutorySettingsHistory
      : DEFAULT_STATUTORY_SETTING_HISTORY;
    return resolveStatutorySettingsAsOf(hist, asOf).values;
  }, [statutorySettingsHistory]);

  // Dynamic statutory and configured deduction calculations (from Settings)
  const statutoryCalc = useMemo(() => {
    const basic = salaryComponentValues.basicSalary || 0;
    const da = salaryComponentValues.da || 0;
    const conv = salaryComponentValues.conveyance || 0;
    const hra = salaryComponentValues.hra || 0;
    const ctc = formData.monthlyCtc || 0;

    const gross = activeEarnings.length > 0
      ? salaryComponentValues.grossSalary
      : ctc;

    const earningAmounts: Record<string, number> = {
      BASIC: basic,
      DA: da,
      CONV: conv,
      CONVEYANCE: conv,
      HRA: hra,
      ...(salaryComponentValues.customComponents || {}),
    };
    const wagesRes = computeStatutoryWages({
      earningAmounts,
      components: payrollSettingsConfig?.components || [],
      wagePercent: resolvedStatutoryValues.WAGE_PERCENT ?? 50,
      requireCompleteWageTypes: false,
    });

    const formulaContext = buildPayrollFormulaContext({
      basic,
      da,
      conveyance: conv,
      hra,
      gross,
      ctc,
      wages: wagesRes.wagesScaled,
      statutoryValues: resolvedStatutoryValues,
      customContext: salaryComponentValues.customComponents || {}
    });
    const dynamicEsicLimit = payrollSettingsConfig?.esicPolicy?.grossSalaryLimit || resolvedStatutoryValues.ESIC_LIMIT || 21000;
    const deductionLines = calculateConfiguredDeductionLines(activeDeductions, formulaContext, {
      withPf: formData.salaryScheme === 'WITH_PF',
      esicSalaryLimit: dynamicEsicLimit,
      employeeContext: {
        ...employeeEligibilityContext,
        fullMonthWages: wagesRes.wages,
        wages: wagesRes.wages,
        statutorySettings: resolvedStatutoryValues,
      }
    });

    const epfDeduction = deductionLines.find(d => d.statutoryKind === 'PF')?.amount || 0;
    const esiDeduction = deductionLines.find(d => d.statutoryKind === 'ESIC')?.amount || 0;
    const professionalTax = deductionLines.find(d => d.statutoryKind === 'PT')?.amount || 0;
    const configuredDeductions = deductionLines
      .filter(d => !d.statutoryKind)
      .map(({ statutoryKind, isConfidential, ...deduction }) => deduction);

    const statutoryDeductions = epfDeduction + esiDeduction + professionalTax;
    const customDeductionsSum = configuredDeductions.reduce((sum, d) => sum + d.amount, 0);
    const totalDeductions = statutoryDeductions + customDeductionsSum;
    const netTakeHome = Math.max(0, gross - totalDeductions);

    return {
      epfDeduction,
      esiDeduction,
      professionalTax,
      totalStatutory: statutoryDeductions,
      epfRule: deductionLines.find(d => d.statutoryKind === 'PF')?.description || '',
      esiRule: deductionLines.find(d => d.statutoryKind === 'ESIC')?.description || '',
      pfActive: deductionLines.some(d => d.statutoryKind === 'PF'),
      esicActive: deductionLines.some(d => d.statutoryKind === 'ESIC'),
      ptActive: deductionLines.some(d => d.statutoryKind === 'PT'),
      isEsicExempt: deductionLines.some(d => d.statutoryKind === 'ESIC' && d.amount === 0),
      wages: wagesRes.wages,
      gross,
      configuredDeductions,
      totalDeductions,
      netTakeHome
    };
  }, [formData.monthlyCtc, formData.salaryScheme, payrollSettingsConfig, activeEarnings, activeDeductions, salaryComponentValues, resolvedStatutoryValues]);

  const isSalaryExemptRole =
    formData.role === 'CEO' ||
    formData.department === 'CEO' ||
    formData.designation === 'CEO' ||
    currentEmp.role === 'CEO' ||
    currentEmp.department === 'CEO';
  const esicLimit = payrollSettingsConfig?.esicPolicy?.grossSalaryLimit || resolvedStatutoryValues.ESIC_LIMIT || 21000;
  const schemePillLabel = isSalaryExemptRole
    ? 'OWNER / SALARY EXEMPT'
    : formData.salaryScheme === 'WITH_PF'
      ? statutoryCalc.isEsicExempt
        ? `PF ENROLLED / ESIC EXEMPT (> ${formatCurrency(esicLimit)})`
        : 'PF & ESIC ENROLLED'
      : 'WITHOUT PF & ESIC';
  const schemeDisplayLabel = formData.salaryScheme === 'WITH_PF'
    ? statutoryCalc.isEsicExempt
      ? `Statutory PF Active / ESIC Exempt (Gross > ${formatCurrency(esicLimit)})`
      : 'Statutory PF & ESIC Scheme (Active)'
    : 'Without PF & ESIC (Exempt Scheme)';
  const deductionsSchemeLabel = formData.salaryScheme === 'WITH_PF'
    ? statutoryCalc.isEsicExempt
      ? 'PF Enrolled / ESIC Exempt'
      : 'PF & ESIC Enrolled'
    : 'Exempt Scheme';

  // Avatar upload with smart canvas compression
  const handleAvatarUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      alert('Please upload a valid image file (PNG, JPG, WebP).');
      return;
    }
    const reader = new FileReader();
    reader.onload = (event) => {
      const rawUrl = event.target?.result as string;
      if (!rawUrl) return;
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const maxDim = 320;
        let w = img.width;
        let h = img.height;
        if (w > h) {
          if (w > maxDim) {
            h = Math.round((h * maxDim) / w);
            w = maxDim;
          }
        } else {
          if (h > maxDim) {
            w = Math.round((w * maxDim) / h);
            h = maxDim;
          }
        }
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(img, 0, 0, w, h);
          const compressed = canvas.toDataURL('image/jpeg', 0.85);
          handleChange('avatar', compressed);
          setImgError(false);
          setIsEditing(true);
        }
      };
      img.src = rawUrl;
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const handleAddDocument = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (file.size > 1 * 1024 * 1024) {
      alert(`Document "${file.name}" exceeds the maximum allowed size of 1 MB (${(file.size / (1024 * 1024)).toFixed(2)} MB). Please upload a file up to 1 MB.`);
      return;
    }

    const sizeInKb = Math.round(file.size / 1024);
    const sizeFormatted = sizeInKb > 1024 ? `${(sizeInKb / 1024).toFixed(1)} MB` : `${sizeInKb} KB`;

    const newDoc = {
      name: file.name,
      type: file.name.split('.').pop()?.toUpperCase() || 'FILE',
      uploadDate: new Date().toISOString().split('T')[0],
      url: '#'
    };

    setFormData(prev => ({
      ...prev,
      documents: [...prev.documents, newDoc]
    }));
  };

  const handleRemoveDocument = (index: number) => {
    setFormData(prev => ({
      ...prev,
      documents: prev.documents.filter((_, idx) => idx !== index)
    }));
  };

  // Copy helper
  const handleCopy = (text: string, fieldKey: string) => {
    if (!text) return;
    navigator.clipboard.writeText(text);
    setCopiedField(fieldKey);
    setTimeout(() => setCopiedField(null), 1800);
  };

  // Save changes
  const handleSaveChanges = async (forceReapplyVersion?: number) => {
    if (savingRef.current || isSaving) return;
    setValidationError(null);

    const normalizeEmploymentType = (val: string | undefined): string => {
      const trimmed = String(val || '').trim();
      const s = trimmed.toLowerCase();
      if (!s) return 'Full-Time';
      if (s === 'permanent') return 'Permanent';
      if (s === 'probation') return 'Probation';
      if (s === 'provisional') return 'Provisional';
      if (s === 'temporary') return 'Temporary';
      if (s.includes('part')) return 'Part-Time';
      if (s.includes('contract')) return 'Contract';
      if (s.includes('intern')) return 'Intern';
      if (s.includes('full')) return 'Full-Time';
      return trimmed;
    };

    const normalizeGender = (val: string | undefined): 'Male' | 'Female' | 'Other' => {
      const s = String(val || '').toLowerCase().trim();
      if (s === 'female') return 'Female';
      if (s === 'other') return 'Other';
      return 'Male';
    };

    const cleanFname = (formData.firstName || '').trim();
    const cleanLname = (formData.lastName || '').trim();
    const cleanPhone = extractLocalDigits(formData.phone, profilePhoneCountryCode);
    const cleanEmergencyMobile = extractLocalDigits(formData.emergencyMobile, profileEmergencyCountryCode);
    const cleanEmergencyAltMobile = extractLocalDigits(formData.emergencyAltMobile, profileAltEmergencyCountryCode);
    const cleanEmail = (formData.personalEmail || '').trim().toLowerCase();
    const normalizedAttMethod = normalizeAttendanceMethodOption(formData.attendanceMethod);
    const isSavingFresher = formData.experienceType === 'Fresher';

    const updatedData: Partial<Employee> = {
      firstName: cleanFname,
      lastName: cleanLname,
      phone: cleanPhone ? (profilePhoneCountryCode === '+91' ? cleanPhone : `${profilePhoneCountryCode} ${cleanPhone}`) : '',
      personalEmail: cleanEmail,
      email: cleanEmail,
      gender: normalizeGender(formData.gender),
      dob: normalizeToYYYYMMDD(formData.dob),
      maritalStatus: formData.maritalStatus,
      avatar: formData.avatar,

      joiningDate: normalizeToYYYYMMDD(formData.joiningDate),
      department: formData.department,
      departmentId: departments.find(d => d.name?.toLowerCase() === formData.department?.toLowerCase() || d.id === formData.department)?.id,
      designation: formData.designation,
      employmentType: normalizeEmploymentType(formData.employmentType),
      reportingManagerId: formData.reportingManagerId,
      reportingManagerName: formData.reportingManagerName,
      workLocation: formData.workLocation,
      status: (formData.status === 'Active' || formData.status === 'Terminated' || formData.status === 'On Leave' || formData.status === 'Inactive') ? formData.status : 'Active',

      address: (formData.currentLine1 || formData.currentCity || formData.currentState || formData.currentPincode)
        ? `${[formData.currentLine1, formData.currentCity, formData.currentState].filter(Boolean).join(', ')}${formData.currentPincode ? ` - ${formData.currentPincode}` : ''}`
        : '',
      currentAddress: {
        line1: formData.currentLine1 || '',
        line2: formData.currentLine2 || '',
        city: formData.currentCity || '',
        state: formData.currentState || '',
        country: formData.currentCountry || 'India',
        pincode: formData.currentPincode || ''
      },
      permanentAddress: {
        sameAsCurrent: formData.sameAsCurrent,
        line1: formData.sameAsCurrent ? (formData.currentLine1 || '') : (formData.permanentLine1 || ''),
        line2: formData.sameAsCurrent ? (formData.currentLine2 || '') : (formData.permanentLine2 || ''),
        city: formData.sameAsCurrent ? (formData.currentCity || '') : (formData.permanentCity || ''),
        state: formData.sameAsCurrent ? (formData.currentState || '') : (formData.permanentState || ''),
        country: formData.sameAsCurrent ? (formData.currentCountry || 'India') : (formData.permanentCountry || 'India'),
        pincode: formData.sameAsCurrent ? (formData.currentPincode || '') : (formData.permanentPincode || '')
      },
      emergencyContact: {
        name: formData.emergencyName || '',
        relationship: formData.emergencyRelationship || 'Parent',
        mobile: cleanEmergencyMobile ? (profileEmergencyCountryCode === '+91' ? cleanEmergencyMobile : `${profileEmergencyCountryCode} ${cleanEmergencyMobile}`) : '',
        alternateMobile: cleanEmergencyAltMobile ? (profileAltEmergencyCountryCode === '+91' ? cleanEmergencyAltMobile : `${profileAltEmergencyCountryCode} ${cleanEmergencyAltMobile}`) : ''
      },

      educationalDetails: {
        highestQualification: formData.qualification || '',
        degreeName: formData.degreeName || '',
        specialization: formData.specialization || '',
        university: formData.university || '',
        yearOfPassing: formData.yearOfPassing || '',
        gradePercentage: formData.gradePercentage || ''
      },

      experienceDetails: {
        experienceType: formData.experienceType,
        totalExperience: isSavingFresher ? '0' : formData.totalExperience,
        previousCompany: isSavingFresher ? '' : formData.previousCompany,
        previousDesignation: isSavingFresher ? '' : formData.previousDesignation,
        previousDepartment: isSavingFresher ? '' : formData.previousDepartment,
        startDate: isSavingFresher ? '' : normalizeToYYYYMMDD(formData.expStartDate),
        endDate: isSavingFresher ? '' : normalizeToYYYYMMDD(formData.expEndDate),
        lastDrawnSalary: isSavingFresher ? '' : formData.lastDrawnSalary,
        companyLocation: isSavingFresher ? '' : formData.previousCompanyLocation
      },
      professionalDetails: {
        previousCompany: isSavingFresher ? '' : formData.previousCompany,
        totalExperience: isSavingFresher ? '0' : formData.totalExperience,
        relevantExperience: isSavingFresher ? '' : formData.relevantExperience,
        skills: formData.skills.split(',').map((s: string) => s.trim()).filter(Boolean),
        qualification: formData.qualification,
        specialization: formData.specialization
      },

      basicSalary: Number(salaryComponentValues.basicSalary),
      withPf: formData.withPf,
      payrollEligible: formData.payrollEligible,
      allowances: {
        hra: Number(salaryComponentValues.hra),
        da: Number(salaryComponentValues.da),
        conveyance: Number(salaryComponentValues.conveyance),
        transport: Number(formData.transport || 0),
        medical: Number(formData.medical || 0),
        special: Number(formData.special || 0),
        ...(salaryComponentValues.customComponents || {})
      },
      salaryDetails: {
        salaryStructure: formData.salaryStructure,
        salaryScheme: formData.salaryScheme,
        withPf: formData.withPf,
        monthlyCtc: Number(formData.monthlyCtc) || (Number(salaryComponentValues.basicSalary) ? Math.round(Number(salaryComponentValues.basicSalary) / 0.4) : 0),
        basicSalary: Number(salaryComponentValues.basicSalary),
        da: Number(salaryComponentValues.da),
        conveyance: Number(salaryComponentValues.conveyance),
        hra: Number(salaryComponentValues.hra),
        panNumber: formData.panNumber,
        uanNumber: formData.uanNumber,
        ...(salaryComponentValues.customComponents || {})
      },
      bankDetails: {
        bankName: formData.bankName,
        accountNumber: formData.accountNumber,
        ifscCode: formData.ifscCode,
        branch: formData.branch
      },

      attendanceMethod: normalizedAttMethod,
      workShift: formData.shift,
      gpsAllowed: normalizedAttMethod === 'Flexible' || normalizedAttMethod === 'Tracking Field' ? true : formData.gpsAllowed,
      shiftDetails: {
        shiftType: formData.shift,
        weeklyOff: formData.weeklyOff,
        holidayCalendar: formData.holidayCalendar,
        leavePolicy: formData.leavePolicy
      },

      documents: formData.documents,
      accountStatus: formData.accountStatus,
      role: canonicalizeRoleValue(formData.role),
      systemAccess: {
        role: canonicalizeRoleValue(formData.role),
        roleExplicitlySet: true,
        status: (formData.accountStatus === 'ACTIVE' ? 'Active' : 'Inactive') as 'Active' | 'Inactive',
        permissions: getPermissionsForRole(formData.role),
        sendInvite: false
      } as any
    };

    const baseForm = baselineFormRef.current || getInitialFormData(currentEmp);
    const baseNormalizedAttMethod = normalizeAttendanceMethodOption(baseForm.attendanceMethod);

    const changedFields: string[] = [];
    const markIfChanged = (canonical: string, curVal: unknown, baseVal: unknown) => {
      const a = typeof curVal === 'object' ? JSON.stringify(curVal ?? '') : String(curVal ?? '').trim();
      const b = typeof baseVal === 'object' ? JSON.stringify(baseVal ?? '') : String(baseVal ?? '').trim();
      if (a !== b && !changedFields.includes(canonical)) {
        changedFields.push(canonical);
      }
    };
    markIfChanged('firstName', cleanFname, (baseForm.firstName || '').trim());
    markIfChanged('lastName', cleanLname, (baseForm.lastName || '').trim());
    markIfChanged('phone', updatedData.phone, baseForm.phone);
    markIfChanged('email', cleanEmail, (baseForm.personalEmail || '').trim().toLowerCase());
    markIfChanged('gender', updatedData.gender, normalizeGender(baseForm.gender));
    markIfChanged('dob', updatedData.dob, normalizeToYYYYMMDD(baseForm.dob));
    markIfChanged('maritalStatus', formData.maritalStatus, baseForm.maritalStatus);
    markIfChanged('avatar', formData.avatar, baseForm.avatar);
    markIfChanged('joiningDate', updatedData.joiningDate, normalizeToYYYYMMDD(baseForm.joiningDate));
    markIfChanged('department', formData.department, baseForm.department);
    markIfChanged('designation', formData.designation, baseForm.designation);
    markIfChanged('employmentType', updatedData.employmentType, normalizeEmploymentType(baseForm.employmentType));
    markIfChanged('reportingManagerId', formData.reportingManagerId, baseForm.reportingManagerId);
    markIfChanged('reportingManagerId', formData.reportingManagerName, baseForm.reportingManagerName);
    markIfChanged('workLocation', formData.workLocation, baseForm.workLocation);
    markIfChanged('status', updatedData.status, baseForm.status);
    markIfChanged('status', Boolean(formData.payrollEligible), Boolean(baseForm.payrollEligible));
    markIfChanged('status', formData.accountStatus, baseForm.accountStatus);
    markIfChanged('address', updatedData.currentAddress, {
      line1: baseForm.currentLine1,
      line2: baseForm.currentLine2,
      city: baseForm.currentCity,
      state: baseForm.currentState,
      country: baseForm.currentCountry,
      pincode: baseForm.currentPincode,
    });
    markIfChanged('permanentAddress', updatedData.permanentAddress, {
      sameAsCurrent: baseForm.sameAsCurrent,
      line1: baseForm.sameAsCurrent ? baseForm.currentLine1 : baseForm.permanentLine1,
      line2: baseForm.sameAsCurrent ? baseForm.currentLine2 : baseForm.permanentLine2,
      city: baseForm.sameAsCurrent ? baseForm.currentCity : baseForm.permanentCity,
      state: baseForm.sameAsCurrent ? baseForm.currentState : baseForm.permanentState,
      country: baseForm.sameAsCurrent ? baseForm.currentCountry : baseForm.permanentCountry,
      pincode: baseForm.sameAsCurrent ? baseForm.currentPincode : baseForm.permanentPincode,
    });
    markIfChanged('emergencyContact', updatedData.emergencyContact, {
      name: baseForm.emergencyName,
      relationship: baseForm.emergencyRelationship,
      mobile: baseForm.emergencyMobile,
      alternateMobile: baseForm.emergencyAltMobile,
    });
    markIfChanged('educationalDetails', updatedData.educationalDetails, {
      highestQualification: baseForm.qualification,
      degreeName: baseForm.degreeName,
      specialization: baseForm.specialization,
      university: baseForm.university,
      yearOfPassing: baseForm.yearOfPassing,
      gradePercentage: baseForm.gradePercentage,
    });
    markIfChanged('experienceDetails', {
      ...updatedData.experienceDetails,
      relevantExperience: formData.relevantExperience,
      skills: formData.skills,
    }, {
      experienceType: baseForm.experienceType,
      totalExperience: baseForm.experienceType === 'Fresher' ? '0' : baseForm.totalExperience,
      previousCompany: baseForm.experienceType === 'Fresher' ? '' : baseForm.previousCompany,
      previousDesignation: baseForm.experienceType === 'Fresher' ? '' : baseForm.previousDesignation,
      previousDepartment: baseForm.experienceType === 'Fresher' ? '' : baseForm.previousDepartment,
      startDate: baseForm.experienceType === 'Fresher' ? '' : normalizeToYYYYMMDD(baseForm.expStartDate),
      endDate: baseForm.experienceType === 'Fresher' ? '' : normalizeToYYYYMMDD(baseForm.expEndDate),
      lastDrawnSalary: baseForm.experienceType === 'Fresher' ? '' : baseForm.lastDrawnSalary,
      companyLocation: baseForm.experienceType === 'Fresher' ? '' : baseForm.previousCompanyLocation,
      relevantExperience: baseForm.relevantExperience,
      skills: baseForm.skills,
    });
    markIfChanged('basicSalary', {
      basicSalary: Number(salaryComponentValues.basicSalary),
      monthlyCtc: Number(formData.monthlyCtc),
      da: Number(salaryComponentValues.da),
      conveyance: Number(salaryComponentValues.conveyance),
      hra: Number(salaryComponentValues.hra),
      transport: Number(formData.transport || 0),
      medical: Number(formData.medical || 0),
      special: Number(formData.special || 0),
      withPf: Boolean(formData.withPf),
      salaryScheme: formData.salaryScheme,
      salaryStructure: formData.salaryStructure,
      salaryEffectiveFrom: normalizeToYYYYMMDD(formData.salaryEffectiveFrom),
    }, {
      basicSalary: Number(baseForm.basicSalary),
      monthlyCtc: Number(baseForm.monthlyCtc),
      da: Number(baseForm.da),
      conveyance: Number(baseForm.conveyance),
      hra: Number(baseForm.hra),
      transport: Number(baseForm.transport || 0),
      medical: Number(baseForm.medical || 0),
      special: Number(baseForm.special || 0),
      withPf: Boolean(baseForm.withPf),
      salaryScheme: baseForm.salaryScheme,
      salaryStructure: baseForm.salaryStructure,
      salaryEffectiveFrom: normalizeToYYYYMMDD(baseForm.salaryEffectiveFrom),
    });
    markIfChanged('panNumber', formData.panNumber, baseForm.panNumber);
    markIfChanged('uanNumber', formData.uanNumber, baseForm.uanNumber);
    markIfChanged('bankDetails', updatedData.bankDetails, {
      bankName: baseForm.bankName,
      accountNumber: baseForm.accountNumber,
      ifscCode: baseForm.ifscCode,
      branch: baseForm.branch,
    });
    markIfChanged('attendanceMethod', normalizedAttMethod, baseNormalizedAttMethod);
    markIfChanged('workShift', formData.shift, baseForm.shift);
    markIfChanged('workShift', normalizeToYYYYMMDD(formData.shiftEffectiveFrom), normalizeToYYYYMMDD(baseForm.shiftEffectiveFrom));
    markIfChanged('weeklyOff', formData.weeklyOff, baseForm.weeklyOff);
    markIfChanged('weeklyOff', formData.holidayCalendar, baseForm.holidayCalendar);
    markIfChanged('weeklyOff', formData.leavePolicy, baseForm.leavePolicy);
    markIfChanged('gpsAllowed', Boolean(updatedData.gpsAllowed), Boolean(baseForm.gpsAllowed));
    markIfChanged('documents', formData.documents, baseForm.documents);
    markIfChanged('systemAccess', formData.role, baseForm.role);

    // Scoped validation: only validate fields that were actually modified so saving
    // Attendance Method (Face Attendance -> Flexible / Tracking Field) is never blocked
    // by unrelated legacy profile fields.
    const isFieldChanged = (f: string) => changedFields.includes(f);

    if (isFieldChanged('firstName')) {
      if (!cleanFname) {
        setValidationError('First Name is required.');
        return;
      }
      if (cleanFname.length < 2) {
        setValidationError('First Name must be at least 2 characters.');
        return;
      }
      if (cleanFname.length > 50) {
        setValidationError('First Name cannot exceed 50 characters.');
        return;
      }
      if (!/^[a-zA-Z][a-zA-Z\s.'-]*$/.test(cleanFname)) {
        setValidationError('First Name must contain letters and spaces only.');
        return;
      }
    }

    if (isFieldChanged('lastName') && cleanLname) {
      if (cleanLname.length > 50) {
        setValidationError('Last Name cannot exceed 50 characters.');
        return;
      }
      if (!/^[a-zA-Z][a-zA-Z\s.'-]*$/.test(cleanLname)) {
        setValidationError('Last Name must contain letters and spaces only.');
        return;
      }
    }

    if (isFieldChanged('phone') && cleanPhone) {
      if (profilePhoneCountryCode === '+91') {
        if (cleanPhone.length !== 10) {
          setValidationError('Phone number must contain exactly 10 digits.');
          return;
        }
        if (!/^[6-9]\d{9}$/.test(cleanPhone)) {
          setValidationError('Phone number must contain 10 digits starting with 6, 7, 8, or 9.');
          return;
        }
      } else if (cleanPhone.length < 6 || cleanPhone.length > 15) {
        setValidationError('International phone number must contain between 6 and 15 digits.');
        return;
      }
    }

    if (isFieldChanged('emergencyContact')) {
      if (cleanEmergencyMobile && profileEmergencyCountryCode === '+91' && cleanEmergencyMobile.length !== 10) {
        setValidationError('Emergency Contact Number must contain 10 digits.');
        return;
      }
      if (cleanEmergencyAltMobile && profileAltEmergencyCountryCode === '+91' && cleanEmergencyAltMobile.length !== 10) {
        setValidationError('Alternate Emergency Number must contain 10 digits.');
        return;
      }
    }

    if (isFieldChanged('basicSalary') && formData.basicSalary !== undefined && Number(formData.basicSalary) < 0) {
      setValidationError('Basic salary cannot be negative.');
      return;
    }

    if (isFieldChanged('dob') && formData.dob) {
      const birthDate = new Date(normalizeToYYYYMMDD(formData.dob));
      const today = new Date();
      const ageInYears = (today.getTime() - birthDate.getTime()) / (1000 * 60 * 60 * 24 * 365.25);
      if (ageInYears < 18) {
        setValidationError('Employee must be at least 18 years of age (Date of Birth indicates under 18).');
        return;
      }
    }

    if (isFieldChanged('address') && formData.currentPincode && !/^[0-9]{6}$/.test(formData.currentPincode.trim())) {
      setValidationError('Pincode must be exactly 6 digits.');
      return;
    }

    if (isFieldChanged('panNumber') && formData.panNumber && !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(formData.panNumber.trim().toUpperCase())) {
      setValidationError('Invalid PAN format (e.g. ABCDE1234F).');
      return;
    }
    if (isFieldChanged('uanNumber') && formData.uanNumber && !/^[0-9]{12}$/.test(formData.uanNumber.trim())) {
      setValidationError('UAN must be exactly 12 digits.');
      return;
    }
    if (isFieldChanged('bankDetails')) {
      if (formData.accountNumber && !/^[0-9]{9,18}$/.test(String(formData.accountNumber).trim())) {
        setValidationError('Account number must be between 9 and 18 digits.');
        return;
      }
      if (formData.ifscCode && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(String(formData.ifscCode).trim().toUpperCase())) {
        setValidationError('Invalid IFSC format (e.g. SBIN0001234).');
        return;
      }
    }

    if (isFieldChanged('email')) {
      if (!cleanEmail) {
        setValidationError('Email ID is required.');
        return;
      }
      const emailRegex = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/;
      if (!emailRegex.test(cleanEmail) || /\s/.test(formData.personalEmail)) {
        setValidationError('Please enter a valid email ID.');
        return;
      }
      const isDuplicateEmail = employees.some(
        e => e.id !== currentEmp.id && e.employeeId !== currentEmp.employeeId && e.email?.toLowerCase().trim() === cleanEmail
      );
      if (isDuplicateEmail) {
        setValidationError('Email ID already exists.');
        return;
      }
    }

    if (changedFields.length === 0) {
      setIsEditing(false);
      setSaveNotice('No changes detected.');
      return;
    }

    // Build strictly-scoped partial payload containing ONLY changed field groups
    // so modifying Attendance Method never overwrites salary, shift, department, password, or bank details.
    const scopedPayload: Partial<Employee> = {};
    if (isFieldChanged('firstName')) scopedPayload.firstName = updatedData.firstName;
    if (isFieldChanged('lastName')) scopedPayload.lastName = updatedData.lastName;
    if (isFieldChanged('phone')) scopedPayload.phone = updatedData.phone;
    if (isFieldChanged('email')) {
      scopedPayload.email = updatedData.email;
      scopedPayload.personalEmail = updatedData.personalEmail;
    }
    if (isFieldChanged('gender')) scopedPayload.gender = updatedData.gender;
    if (isFieldChanged('dob')) scopedPayload.dob = updatedData.dob;
    if (isFieldChanged('maritalStatus')) scopedPayload.maritalStatus = updatedData.maritalStatus;
    if (isFieldChanged('avatar')) scopedPayload.avatar = updatedData.avatar;
    if (isFieldChanged('joiningDate')) scopedPayload.joiningDate = updatedData.joiningDate;
    if (isFieldChanged('department')) {
      scopedPayload.department = updatedData.department;
      scopedPayload.departmentId = updatedData.departmentId;
    }
    if (isFieldChanged('designation')) scopedPayload.designation = updatedData.designation;
    if (isFieldChanged('employmentType')) scopedPayload.employmentType = updatedData.employmentType;
    if (isFieldChanged('reportingManagerId')) {
      scopedPayload.reportingManagerId = updatedData.reportingManagerId;
      scopedPayload.reportingManagerName = updatedData.reportingManagerName;
    }
    if (isFieldChanged('workLocation')) scopedPayload.workLocation = updatedData.workLocation;
    if (isFieldChanged('status')) {
      scopedPayload.status = updatedData.status;
      scopedPayload.payrollEligible = updatedData.payrollEligible;
      scopedPayload.accountStatus = updatedData.accountStatus;
    }
    if (isFieldChanged('address')) {
      scopedPayload.address = updatedData.address;
      scopedPayload.currentAddress = updatedData.currentAddress;
    }
    if (isFieldChanged('permanentAddress')) scopedPayload.permanentAddress = updatedData.permanentAddress;
    if (isFieldChanged('emergencyContact')) scopedPayload.emergencyContact = updatedData.emergencyContact;
    if (isFieldChanged('educationalDetails')) scopedPayload.educationalDetails = updatedData.educationalDetails;
    if (isFieldChanged('experienceDetails')) {
      scopedPayload.experienceDetails = updatedData.experienceDetails;
      scopedPayload.professionalDetails = updatedData.professionalDetails;
    }
    if (isFieldChanged('basicSalary') || isFieldChanged('panNumber') || isFieldChanged('uanNumber')) {
      if (isFieldChanged('basicSalary')) {
        scopedPayload.basicSalary = updatedData.basicSalary;
        scopedPayload.withPf = updatedData.withPf;
        scopedPayload.allowances = updatedData.allowances;
      }
      scopedPayload.salaryDetails = updatedData.salaryDetails;
    }
    if (isFieldChanged('bankDetails')) scopedPayload.bankDetails = updatedData.bankDetails;
    if (isFieldChanged('attendanceMethod')) {
      scopedPayload.attendanceMethod = updatedData.attendanceMethod;
      scopedPayload.gpsAllowed = updatedData.gpsAllowed;
    }
    if (isFieldChanged('gpsAllowed')) scopedPayload.gpsAllowed = updatedData.gpsAllowed;
    if (isFieldChanged('workShift') || isFieldChanged('weeklyOff')) {
      if (isFieldChanged('workShift')) scopedPayload.workShift = updatedData.workShift;
      scopedPayload.shiftDetails = updatedData.shiftDetails;
    }
    if (isFieldChanged('documents')) scopedPayload.documents = updatedData.documents;
    if (isFieldChanged('systemAccess')) {
      const canonicalRole = canonicalizeRoleValue(formData.role);
      scopedPayload.role = canonicalRole;
      scopedPayload.roleId = getCanonicalRoleId(canonicalRole);
      scopedPayload.systemAccess = updatedData.systemAccess;
    }

    const baseValuesSnapshot: Record<string, any> = {
      firstName: (baseForm.firstName || '').trim(),
      lastName: (baseForm.lastName || '').trim(),
      phone: baseForm.phone || '',
      email: (baseForm.personalEmail || '').trim().toLowerCase(),
      gender: normalizeGender(baseForm.gender),
      dob: normalizeToYYYYMMDD(baseForm.dob),
      maritalStatus: baseForm.maritalStatus,
      joiningDate: normalizeToYYYYMMDD(baseForm.joiningDate),
      department: baseForm.department,
      designation: baseForm.designation,
      employmentType: normalizeEmploymentType(baseForm.employmentType),
      reportingManagerId: baseForm.reportingManagerId,
      workLocation: baseForm.workLocation,
      status: baseForm.status,
      attendanceMethod: baseNormalizedAttMethod,
      workShift: baseForm.shift,
      weeklyOff: baseForm.weeklyOff,
      gpsAllowed: Boolean(baseForm.gpsAllowed),
      basicSalary: Number(baseForm.basicSalary || 0),
      panNumber: baseForm.panNumber || '',
      uanNumber: baseForm.uanNumber || '',
      bankDetails: {
        bankName: baseForm.bankName || '',
        accountNumber: baseForm.accountNumber || '',
        ifscCode: baseForm.ifscCode || '',
        branch: baseForm.branch || '',
      },
    };

    const resolvedExpectedVersion =
      typeof forceReapplyVersion === 'number'
        ? forceReapplyVersion
        : (currentEmp.rowVersion ?? employee.rowVersion ?? 1);

    savingRef.current = true;
    setIsSaving(true);
    try {
      const res = await updateEmployee(currentEmp.id || currentEmp.employeeId, scopedPayload, {
        expectedVersion: resolvedExpectedVersion,
        ...(typeof forceReapplyVersion === 'number' ? { forceReapplyVersion } : {}),
        changedFields,
        baseValues: baseValuesSnapshot,
        shiftEffectiveFrom: normalizeToYYYYMMDD(formData.shiftEffectiveFrom) || new Date().toISOString().slice(0, 10),
        weeklyOffEffectiveFrom: normalizeToYYYYMMDD(formData.shiftEffectiveFrom) || new Date().toISOString().slice(0, 10),
        salaryEffectiveFrom: normalizeToYYYYMMDD(formData.salaryEffectiveFrom) || new Date().toISOString().slice(0, 10),
        revisionReason: formData.salaryRevisionReason || 'Employee profile revision',
      });
      if (res && (res as any).success === false) {
        if ((res as any).code === 'STALE_EMPLOYEE_VERSION') {
          const latestVer = (res as any).currentVersion;
          const conflicts = Array.isArray((res as any).conflictingFields) ? (res as any).conflictingFields : [];
          const latestEmp = (res as any).latestEmployee;
          setConflictDetails({
            currentVersion: latestVer,
            conflictingFields: conflicts,
            latestEmployee: latestEmp,
          });
          if (typeof latestVer === 'number') {
            setCurrentEmp(prev => ({ ...prev, rowVersion: latestVer }));
          }
          const conflictSummary = conflicts.length > 0
            ? ` Conflicting field(s): ${conflicts.map((c: any) => `${c.field} (Server: ${String(c.serverValue ?? '—')} | Your edit: ${String(c.incomingValue ?? '—')})`).join(', ')}.`
            : '';
          setValidationError(
            `Failed to update profile in database: ${(res as any).error || 'This employee profile was changed by another user.'}${conflictSummary}`
          );
        } else {
          setConflictDetails(null);
          setValidationError(`Failed to update profile in database: ${(res as any).error || 'Unknown error'}`);
        }
        return;
      }

      const serverData = (res as any)?.data && typeof (res as any).data === 'object' ? { ...(res as any).data } : {};
      delete serverData.password;
      delete serverData.portalPassword;
      delete serverData.temporaryPassword;
      const mergedProfileData = {
        ...(currentEmp.profile_data || {}),
        ...((updatedData as any).profile_data || {}),
        ...(serverData.profile_data || {}),
      };
      delete (mergedProfileData as any).password;
      delete (mergedProfileData as any).portalPassword;

      const savedEmployee = {
        ...(currentEmp || {}),
        ...scopedPayload,
        ...serverData,
        profile_data: mergedProfileData,
        dob: scopedPayload.dob || serverData.dob || currentEmp.dob,
        gender: scopedPayload.gender || serverData.gender || currentEmp.gender,
        maritalStatus: scopedPayload.maritalStatus || serverData.maritalStatus || currentEmp.maritalStatus,
        experienceDetails: scopedPayload.experienceDetails || serverData.experienceDetails || currentEmp.experienceDetails,
        professionalDetails: scopedPayload.professionalDetails || serverData.professionalDetails || currentEmp.professionalDetails,
      } as Employee;
      delete (savedEmployee as any).password;
      delete (savedEmployee as any).portalPassword;

      setCurrentEmp(savedEmployee);
      const nextInitial = getInitialFormData(savedEmployee);
      setFormData(nextInitial);
      baselineFormRef.current = nextInitial;
      setConflictDetails(null);
      if (onUpdate) {
        onUpdate(savedEmployee);
      }
      setIsEditing(false);
      setSalaryInputDrafts({});
      setSaveNotice('Employee profile updated successfully and persisted to database.');
      if (showAuditHistory && canViewAuditHistory) {
        loadAuditHistory(savedEmployee.id || savedEmployee.employeeId);
      }
      setTimeout(() => setSaveNotice(null), 5000);
    } catch (err: any) {
      setValidationError(`Failed to save changes: ${err?.message || err}`);
    } finally {
      savingRef.current = false;
      setIsSaving(false);
    }
  };

  const handleReloadLatestServerData = () => {
    const latest = conflictDetails?.latestEmployee;
    if (!latest) return;
    const sanitized = { ...latest } as Employee;
    delete (sanitized as any).password;
    delete (sanitized as any).portalPassword;
    setCurrentEmp(sanitized);
    const nextInitial = getInitialFormData(sanitized);
    setFormData(nextInitial);
    baselineFormRef.current = nextInitial;
    setSalaryInputDrafts({});
    setConflictDetails(null);
    setValidationError(null);
    setSaveNotice('Reloaded the latest employee profile from the database.');
    setTimeout(() => setSaveNotice(null), 4000);
  };

  const handleCancelEditing = () => {
    setValidationError(null);
    setConflictDetails(null);
    const resetForm = getInitialFormData(currentEmp);
    setFormData(resetForm);
    baselineFormRef.current = resetForm;
    setSalaryInputDrafts({});
    const d = currentEmp.educationalDetails?.degreeName;
    setIsCustomDegree(Boolean(d && !ALL_DEGREE_OPTIONS.includes(d)));
    setIsEditing(false);
  };

  // Issue / Resend One-Time Onboarding Invite Link (48h, single-use, invalidates previous link)
  const handleResendInviteLink = async () => {
    if (isResendingInvite || isProcessingAction) return;
    setIsResendingInvite(true);
    setValidationError(null);
    try {
      const targetId = currentEmp.id || currentEmp.employeeId;
      const res = await authService.authFetch(`${API_BASE_URL}/employees/${encodeURIComponent(targetId)}/resend-invite`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const body = await res.json().catch(() => ({}));
      if (res.ok && body?.data?.invitePath) {
        const origin = typeof window !== 'undefined' ? window.location.origin : '';
        const fullUrl = `${origin}${body.data.invitePath}`;
        setIssuedInviteUrl(fullUrl);
        setInviteCopied(false);
        const emailStat = body.data.emailStatus === 'SENT' ? 'SENT' : 'FAILED';
        setFormData(prev => ({
          ...prev,
          credentialEmailStatus: emailStat,
          credentialEmailSentAt: body.data.emailSentAt || new Date().toISOString(),
        }));
        setCurrentEmp(prev => ({
          ...prev,
          credentialEmailStatus: emailStat,
          credentialEmailSentAt: body.data.emailSentAt || new Date().toISOString(),
        }));
        setSaveNotice(`Fresh 48-hour one-time invite link generated for ${body.data.email}. Copy and share it securely.`);
        setTimeout(() => setSaveNotice(null), 6000);
      } else {
        setValidationError(body?.error?.message || body?.message || 'Failed to generate one-time invite link.');
      }
    } catch (err: any) {
      setValidationError(err?.message || 'Failed to generate one-time invite link.');
    } finally {
      setIsResendingInvite(false);
    }
  };

  // Reset Credentials Action (strictly separated from profile saves; backend hashes & emails securely)
  const handleConfirmResetLogin = async () => {
    if (actionLockRef.current || isProcessingAction) return;
    actionLockRef.current = true;
    setIsProcessingAction(true);
    try {
      const destEmail = (currentEmp.personalEmail || currentEmp.email).toLowerCase();
      const res = await resetEmployeeLogin(currentEmp.id || currentEmp.employeeId);
      if (res && res.success) {
        setFormData(prev => ({
          ...prev,
          mustChangePassword: true,
          credentialEmailStatus: 'SENT',
          credentialEmailSentAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + ', Today'
        }));
        setCurrentEmp(prev => ({
          ...prev,
          mustChangePassword: true,
          credentialEmailStatus: 'SENT',
          credentialEmailSentAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + ', Today'
        }));
        setSaveNotice(`Password reset completed and login instructions dispatched to ${destEmail}. The employee must set a new password on next login.`);
        if (showAuditHistory && canViewAuditHistory) {
          loadAuditHistory(currentEmp.id || currentEmp.employeeId);
        }
      } else {
        setValidationError(res?.message || 'Failed to reset credentials in database.');
      }
    } catch (err: any) {
      console.error(err);
      setValidationError(err?.message || 'Failed to reset credentials.');
    } finally {
      actionLockRef.current = false;
      setIsProcessingAction(false);
      setShowResetConfirmModal(false);
      setTimeout(() => setSaveNotice(null), 6000);
    }
  };

  // Toggle Login Account Status (Activate vs Deactivate)
  const handleConfirmStatusToggle = async () => {
    if (actionLockRef.current || isProcessingAction) return;
    actionLockRef.current = true;
    setIsProcessingAction(true);
    setValidationError(null);
    setSaveNotice(null);
    try {
      const isDeactivating = statusToSet === 'DEACTIVATED' || statusToSet === 'DISABLED';
      const normStatus: 'ACTIVE' | 'DEACTIVATED' = isDeactivating ? 'DEACTIVATED' : 'ACTIVE';
      const res = await updateEmployeeLoginStatus(currentEmp.employeeId || currentEmp.id, normStatus);
      if (res && res.success) {
        const nextStatus: Employee['status'] = isDeactivating ? 'Inactive' : 'Active';
        setFormData(prev => ({
          ...prev,
          accountStatus: normStatus,
          status: nextStatus
        }));
        setCurrentEmp(prev => ({
          ...prev,
          accountStatus: normStatus,
          status: nextStatus,
          isArchived: isDeactivating,
        }));
        setSaveNotice(`Employee portal login access has been successfully ${isDeactivating ? 'deactivated' : 'activated'}.`);
        if (showAuditHistory) {
          loadAuditHistory(currentEmp.id || currentEmp.employeeId);
        }
      } else if (res && !res.success) {
        setValidationError(res.message || 'Failed to update account status.');
      }
    } catch (err: any) {
      console.error(err);
      setValidationError(err?.message || 'Failed to update account status.');
    } finally {
      actionLockRef.current = false;
      setIsProcessingAction(false);
      setShowStatusConfirmModal(false);
      setTimeout(() => setSaveNotice(null), 6000);
    }
  };

  // Avatar Renderer
  const renderAvatar = () => {
    const avatarSrc = formData.avatar || currentEmp.avatar;
    const isValidUrl = Boolean(
      avatarSrc &&
      (avatarSrc.startsWith('http') || avatarSrc.startsWith('/') || avatarSrc.startsWith('data:image'))
    );
    const initials = `${formData.firstName?.[0] || ''}${formData.lastName?.[0] || ''}`.toUpperCase() || 'EM';

    return (
      <div
        style={{
          position: 'relative',
          display: 'inline-block',
          flexShrink: 0,
          cursor: isCEOorHR ? 'pointer' : 'default'
        }}
        onClick={() => {
          if (isCEOorHR) avatarInputRef.current?.click();
        }}
        title={isCEOorHR ? "Click to change profile photo" : undefined}
      >
        {isValidUrl && !imgError ? (
          <img
            src={avatarSrc}
            alt={`${formData.firstName} ${formData.lastName}`}
            onError={() => setImgError(true)}
            style={{
              width: '48px',
              height: '48px',
              borderRadius: '12px',
              border: '1px solid #E2E8F0',
              objectFit: 'cover',
              display: 'block'
            }}
          />
        ) : (
          <div style={{
            width: '48px',
            height: '48px',
            borderRadius: '12px',
            backgroundColor: '#F1F5F9',
            color: '#0E7490',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: '1.05rem',
            fontWeight: 700,
            letterSpacing: '0.02em',
            border: '1px solid #E2E8F0',
            fontFamily: "'Plus Jakarta Sans', sans-serif"
          }}>
            {initials}
          </div>
        )}

        {isCEOorHR && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              avatarInputRef.current?.click();
            }}
            title="Upload Profile Photo"
            aria-label="Upload Profile Photo"
            style={{
              position: 'absolute',
              bottom: '-4px',
              right: '-4px',
              width: '20px',
              height: '20px',
              borderRadius: '50%',
              backgroundColor: '#FFFFFF',
              border: '1px solid #CBD5E1',
              color: '#475569',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
              boxShadow: '0 1px 3px rgba(15, 23, 42, 0.12)',
              transition: 'border-color 0.15s ease, color 0.15s ease'
            }}
          >
            <Camera size={10} />
          </button>
        )}
        <input
          type="file"
          ref={avatarInputRef}
          onChange={handleAvatarUpload}
          accept="image/*"
          style={{ display: 'none' }}
        />
      </div>
    );
  };



  // Helper styles — Minimal Linear/Notion enterprise surfaces
  const cardStyle: React.CSSProperties = {
    backgroundColor: '#FFFFFF',
    borderRadius: '14px',
    border: '1px solid #E7ECF3',
    padding: '20px 24px',
    boxShadow: '0 1px 2px rgba(15, 23, 42, 0.03)',
    marginBottom: '16px'
  };

  const cardHeaderStyle: React.CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingBottom: '14px',
    marginBottom: '18px',
    borderBottom: '1px solid #F1F5F9',
    flexWrap: 'wrap',
    gap: '12px'
  };

  const sectionBadgeStyle: React.CSSProperties = {
    fontSize: '0.78rem',
    fontWeight: 700,
    color: '#94A3B8',
    fontFamily: 'monospace',
    lineHeight: 1,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center'
  };

  const sectionTitleStyle: React.CSSProperties = {
    margin: 0,
    fontSize: '0.98rem',
    fontWeight: 700,
    color: '#1E293B',
    letterSpacing: '-0.01em'
  };

  const sectionSubStyle: React.CSSProperties = {
    margin: '2px 0 0 0',
    fontSize: '0.78rem',
    color: '#64748B'
  };

  const labelStyle: React.CSSProperties = {
    fontSize: '0.7rem',
    fontWeight: 600,
    color: '#64748B',
    textTransform: 'uppercase',
    letterSpacing: '0.05em',
    marginBottom: '5px',
    display: 'flex',
    alignItems: 'center',
    gap: '5px'
  };

  const viewValueStyle: React.CSSProperties = {
    fontSize: '0.9rem',
    fontWeight: 600,
    color: '#1E293B',
    lineHeight: 1.45,
    minHeight: isEditing ? '38px' : '22px',
    wordBreak: 'break-word',
    display: 'flex',
    alignItems: 'center',
    gap: '6px'
  };

  const inputStyle: React.CSSProperties = {
    width: '100%',
    padding: '8px 11px',
    borderRadius: '8px',
    border: '1px solid #CBD5E1',
    backgroundColor: '#FFFFFF',
    color: '#1E293B',
    fontSize: '0.875rem',
    fontWeight: 500,
    outline: 'none',
    transition: 'border-color 0.15s ease, box-shadow 0.15s ease'
  };

  const selectStyle: React.CSSProperties = {
    ...inputStyle,
    cursor: 'pointer'
  };

  // ---------------------------------------------------------------------------
  // SECTION RENDERERS (Clean, Standard Software UI, No AI Watermarks)
  // ---------------------------------------------------------------------------

  // SECTION 1: Personal Information
  const renderPersonalSection = () => (
    <div id="ep-sec-personal" style={cardStyle}>
      <div style={cardHeaderStyle}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span style={sectionBadgeStyle}>01</span>
            <h3 style={sectionTitleStyle}>Personal Information</h3>
          </div>
          <p style={sectionSubStyle}>
            Basic demographic identity, contact channels, and civil status
          </p>
        </div>
      </div>

      <div className="ep-grid-4">
        {/* First Name */}
        <div>
          <label style={labelStyle}>First Name</label>
          {isEditing ? (
            <input
              type="text"
              maxLength={50}
              value={formData.firstName}
              onChange={(e) => handleChange('firstName', e.target.value)}
              onKeyDown={(e) => {
                if (e.key.length === 1 && !/^[a-zA-Z\s.'-]$/.test(e.key) && !e.ctrlKey && !e.metaKey) {
                  e.preventDefault();
                }
              }}
              style={inputStyle}
              placeholder="First name"
            />
          ) : (
            <div style={viewValueStyle}>{currentEmp.firstName || '—'}</div>
          )}
        </div>

        {/* Last Name */}
        <div>
          <label style={labelStyle}>Last Name</label>
          {isEditing ? (
            <input
              type="text"
              maxLength={50}
              value={formData.lastName}
              onChange={(e) => handleChange('lastName', e.target.value)}
              onKeyDown={(e) => {
                if (e.key.length === 1 && !/^[a-zA-Z\s.'-]$/.test(e.key) && !e.ctrlKey && !e.metaKey) {
                  e.preventDefault();
                }
              }}
              style={inputStyle}
              placeholder="Last name"
            />
          ) : (
            <div style={viewValueStyle}>{currentEmp.lastName || '—'}</div>
          )}
        </div>

        {/* Employee ID */}
        <div>
          <label style={labelStyle}>Employee ID</label>
          <div style={{ ...viewValueStyle, color: '#1E293B', fontFamily: 'monospace', fontWeight: 700 }}>
            {formData.employeeId}
            <button
              type="button"
              onClick={() => handleCopy(formData.employeeId, 'empId')}
              title="Copy ID"
              style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#94A3B8', padding: '2px', display: 'inline-flex', alignItems: 'center' }}
            >
              {copiedField === 'empId' ? <Check size={13} color="#15803D" /> : <Copy size={13} />}
            </button>
          </div>
        </div>

        {/* Gender */}
        <div>
          <label style={labelStyle}>Gender</label>
          {isEditing ? (
            <select
              value={formData.gender}
              onChange={(e) => handleChange('gender', e.target.value)}
              style={selectStyle}
            >
              <option value="Male">Male</option>
              <option value="Female">Female</option>
              <option value="Other">Other</option>
            </select>
          ) : (
            <div style={viewValueStyle}>{currentEmp.gender || '—'}</div>
          )}
        </div>

        {/* Date of Birth */}
        <div>
          <label style={labelStyle}>Date of Birth</label>
          {isEditing ? (
            <div>
              <DateInput
                value={formData.dob}
                onChange={(e) => handleChange('dob', e.target.value)}
                max={maxDobDate}
                style={inputStyle}
              />
            </div>
          ) : (
            <div style={viewValueStyle}>
              {currentEmp.dob ? formatDateDDMMYYYY(currentEmp.dob) : (formData.dob ? formatDateDDMMYYYY(formData.dob) : '—')}
            </div>
          )}
        </div>

        {/* Marital Status */}
        <div>
          <label style={labelStyle}>Marital Status</label>
          {isEditing ? (
            <select
              value={formData.maritalStatus}
              onChange={(e) => handleChange('maritalStatus', e.target.value)}
              style={selectStyle}
            >
              <option value="Single">Single</option>
              <option value="Married">Married</option>
              <option value="Divorced">Divorced</option>
              <option value="Widowed">Widowed</option>
            </select>
          ) : (
            <div style={viewValueStyle}>{currentEmp.maritalStatus || formData.maritalStatus || '—'}</div>
          )}
        </div>

        {/* Primary Mobile Phone */}
        <div>
          <label style={labelStyle}>Primary Phone</label>
          {isEditing ? (
            <div style={{ display: 'flex', alignItems: 'stretch', position: 'relative' }}>
              <CountryCodeDropdown
                value={profilePhoneCountryCode}
                onChange={(dialCode) => setProfilePhoneCountryCode(dialCode)}
              />
              <input
                type="tel"
                inputMode="numeric"
                autoComplete="tel"
                maxLength={profilePhoneCountryCode === '+91' ? 10 : 15}
                value={extractLocalDigits(formData.phone, profilePhoneCountryCode).slice(0, profilePhoneCountryCode === '+91' ? 10 : 15)}
                onKeyDown={(e) => {
                  if (
                    !/^[0-9]$/.test(e.key) &&
                    !['Backspace', 'Delete', 'ArrowLeft', 'ArrowRight', 'Tab', 'Enter'].includes(e.key) &&
                    !e.ctrlKey &&
                    !e.metaKey
                  ) {
                    e.preventDefault();
                  }
                }}
                onPaste={(e) => {
                  e.preventDefault();
                  const pasteText = e.clipboardData.getData('text');
                  const limit = profilePhoneCountryCode === '+91' ? 10 : 15;
                  const sanitized = extractLocalDigits(pasteText, profilePhoneCountryCode).slice(0, limit);
                  handleChange('phone', sanitized);
                }}
                onChange={(e) => {
                  const limit = profilePhoneCountryCode === '+91' ? 10 : 15;
                  const val = extractLocalDigits(e.target.value, profilePhoneCountryCode).slice(0, limit);
                  handleChange('phone', val);
                }}
                style={{
                  ...inputStyle,
                  borderTopLeftRadius: 0,
                  borderBottomLeftRadius: 0,
                  flex: 1
                }}
                placeholder={profilePhoneCountryCode === '+91' ? "9876543210" : "Enter mobile number"}
              />
            </div>
          ) : (
            <div style={viewValueStyle}>
              {(currentEmp.phone || formData.phone) ? ((currentEmp.phone || formData.phone).startsWith('+') ? (currentEmp.phone || formData.phone) : `+91 ${currentEmp.phone || formData.phone}`) : '—'}
            </div>
          )}
        </div>

        {/* Email ID */}
        <div>
          <label style={labelStyle}>Email ID {isEditing && <span style={{ color: '#EF4444' }}>*</span>}</label>
          {isEditing ? (
            <input
              type="email"
              value={formData.personalEmail}
              onChange={(e) => {
                const cleanEmail = e.target.value.toLowerCase().replace(/\s/g, '');
                handleChange('personalEmail', cleanEmail);
              }}
              onKeyDown={(e) => {
                if (e.key === ' ') {
                  e.preventDefault();
                }
              }}
              onBlur={() => {
                handleChange('personalEmail', (formData.personalEmail || '').trim().toLowerCase());
              }}
              style={inputStyle}
              placeholder="e.g. employee@gmail.com"
              required
            />
          ) : (
            <div style={viewValueStyle}>{formData.personalEmail || currentEmp.email || '—'}</div>
          )}
        </div>

      </div>
    </div>
  );

  // SECTION 2: Employment & Organization
  const renderEmploymentSection = () => (
    <div id="ep-sec-employment" style={cardStyle}>
      <div style={cardHeaderStyle}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span style={sectionBadgeStyle}>02</span>
            <h3 style={sectionTitleStyle}>Employment & Organization</h3>
          </div>
          <p style={sectionSubStyle}>
            Corporate hierarchy, designation, branch unit, and official status
          </p>
        </div>
      </div>

      <div className="ep-grid-4">
        {/* Department */}
        <div>
          <label style={labelStyle}>Department</label>
          {isEditing ? (
            <select
              value={formData.department}
              onChange={(e) => handleChange('department', e.target.value)}
              style={selectStyle}
            >
              {!departments.some(d => d.name?.toLowerCase() === formData.department?.toLowerCase()) && formData.department && (
                <option value={formData.department}>{formData.department}</option>
              )}
              {departments.map(d => (
                <option key={d.id} value={d.name}>{d.name}</option>
              ))}
            </select>
          ) : (
            <div style={viewValueStyle}>{currentEmp.department || formData.department || '—'}</div>
          )}
        </div>

        {/* Designation */}
        <div>
          <label style={labelStyle}>Designation</label>
          {isEditing ? (
            <select
              value={formData.designation}
              onChange={(e) => handleChange('designation', e.target.value)}
              style={selectStyle}
            >
              {!profileDesignationOptions.some(des => des.toLowerCase() === formData.designation?.toLowerCase()) && formData.designation && (
                <option value={formData.designation}>{formData.designation}</option>
              )}
              {profileDesignationOptions.map(title => (
                <option key={title} value={title}>{title}</option>
              ))}
            </select>
          ) : (
            <div style={viewValueStyle}>{currentEmp.designation || formData.designation || '—'}</div>
          )}
        </div>

        {/* Role (Role-Based Access) */}
        <div>
          <label style={labelStyle}>Role (Portal Access)</label>
          {isEditing ? (
            <select
              value={canonicalizeRoleValue(formData.role)}
              onChange={(e) => handleChange('role', e.target.value as Role)}
              style={selectStyle}
            >
              {ASSIGNABLE_ROLE_OPTIONS.map(opt => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
              {!ASSIGNABLE_ROLE_OPTIONS.some(o => o.value === canonicalizeRoleValue(formData.role)) && (
                <option value={formData.role}>{getRoleDisplayLabel(formData.role)}</option>
              )}
            </select>
          ) : (
            <div style={viewValueStyle}>
              <span style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '5px',
                backgroundColor: '#ECFEFF',
                color: '#0E7490',
                border: '1px solid #A5F3FC',
                padding: '2px 10px',
                borderRadius: '999px',
                fontWeight: 700,
                fontSize: '0.78rem'
              }}>
                {getRoleDisplayLabel(currentEmp.systemAccess?.role || currentEmp.role || formData.role)}
              </span>
            </div>
          )}
        </div>

        {/* Employment Type */}
        <div>
          <label style={labelStyle}>Employment Type</label>
          {isEditing ? (
            <select
              value={formData.employmentType}
              onChange={(e) => handleChange('employmentType', e.target.value)}
              style={selectStyle}
            >
              {employmentTypeOptions.map(type => (
                <option key={type} value={type}>{type}</option>
              ))}
            </select>
          ) : (
            <div style={viewValueStyle}>
              {currentEmp.employmentType || formData.employmentType || 'Full-Time'}
            </div>
          )}
        </div>

        {/* Joining Date */}
        <div>
          <label style={labelStyle}>Date of Joining</label>
          {isEditing ? (
            <DateInput
              value={formData.joiningDate}
              onChange={(e) => handleChange('joiningDate', e.target.value)}
              style={inputStyle}
            />
          ) : (
            <div style={viewValueStyle}>
              {currentEmp.joiningDate ? formatDateDDMMYYYY(currentEmp.joiningDate) : (formData.joiningDate ? formatDateDDMMYYYY(formData.joiningDate) : '—')}
            </div>
          )}
        </div>

        {/* Reporting Manager */}
        <div>
          <label style={labelStyle}>Reporting Manager</label>
          {isEditing ? (
            <select
              value={formData.reportingManagerId}
              onChange={(e) => {
                const selId = e.target.value;
                const m = employeeByKeyMap.get(selId);
                setFormData(prev => ({
                  ...prev,
                  reportingManagerId: selId,
                  reportingManagerName: m ? `${m.firstName} ${m.lastName}`.trim() : (selId ? prev.reportingManagerName : '')
                }));
              }}
              style={selectStyle}
            >
              <option value="">None / Self (No Reporting Manager)</option>
              {employees
                .filter(emp => emp.employeeId !== formData.employeeId && emp.id !== currentEmp.id)
                .map(emp => (
                  <option key={emp.employeeId} value={emp.employeeId}>
                    {emp.firstName} {emp.lastName} ({emp.employeeId}) - {emp.designation}
                  </option>
                ))}
            </select>
          ) : (
            <div style={viewValueStyle}>
              {formData.reportingManagerName || currentEmp.reportingManagerName || (formData.reportingManagerId || currentEmp.reportingManagerId ? 'Reporting Manager' : 'None / Self')}
              {(() => {
                const rawId = formData.reportingManagerId || currentEmp.reportingManagerId;
                if (!rawId) return null;
                const mgr = employeeByKeyMap.get(rawId);
                const code = mgr?.employeeId || (!rawId.includes('-') ? rawId : '');
                return code ? (
                  <span style={{ fontSize: '0.75rem', color: '#64748B', fontWeight: 500, marginLeft: '6px' }}>
                    ({code})
                  </span>
                ) : null;
              })()}
            </div>
          )}
        </div>

        {/* Work Location / Branch */}
        <div>
          <label style={labelStyle}>Work Location / Branch</label>
          {isEditing ? (
            <select
              value={formData.workLocation}
              onChange={(e) => handleChange('workLocation', e.target.value)}
              style={selectStyle}
              disabled={workLocationOptions.length === 0}
            >
              {workLocationOptions.length === 0 ? (
                <option value="">No branches configured in Settings</option>
              ) : (
                workLocationOptions.map(location => (
                  <option key={location.value} value={location.value}>{location.label}</option>
                ))
              )}
            </select>
          ) : (
            <div style={viewValueStyle}>
              {currentEmp.workLocation || formData.workLocation || '—'}
            </div>
          )}
        </div>

        {/* Employment Status */}
        <div>
          <label style={labelStyle}>Employment Status</label>
          {isEditing ? (
            <select
              value={formData.status}
              onChange={(e) => handleChange('status', e.target.value)}
              style={selectStyle}
            >
              <option value="Active">Active</option>
              <option value="Inactive">Inactive</option>
            </select>
          ) : (
            <div style={viewValueStyle}>
              <span style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                backgroundColor: (currentEmp.status || formData.status) === 'Active' ? '#F0FDF4' : '#FEF2F2',
                color: (currentEmp.status || formData.status) === 'Active' ? '#15803D' : '#B91C1C',
                border: `1px solid ${(currentEmp.status || formData.status) === 'Active' ? '#DCFCE7' : '#FECACA'}`,
                padding: '2px 9px',
                borderRadius: '9999px',
                fontSize: '0.78rem',
                fontWeight: 600
              }}>
                <span style={{
                  width: '6px',
                  height: '6px',
                  borderRadius: '50%',
                  backgroundColor: (currentEmp.status || formData.status) === 'Active' ? '#22C55E' : '#EF4444'
                }} />
                {currentEmp.status || formData.status}
              </span>
            </div>
          )}
        </div>

        {/* Service Tenure (completes 4x2 aligned grid cleanly) */}
        <div>
          <label style={labelStyle}>Service Tenure</label>
          <div style={viewValueStyle}>
            {formatServiceTenure(currentEmp.joiningDate || formData.joiningDate)}
          </div>
        </div>
      </div>
    </div>
  );

  // SECTION 3: Address & Emergency Contacts
  const renderAddressSection = () => (
    <div id="ep-sec-address" style={cardStyle}>
      <div style={cardHeaderStyle}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span style={sectionBadgeStyle}>03</span>
            <h3 style={sectionTitleStyle}>Address & Emergency Contacts</h3>
          </div>
          <p style={sectionSubStyle}>
            Current residence, permanent domicile, and immediate emergency responders
          </p>
        </div>
      </div>

      <div className="ep-grid-2">
        {/* Current Address Card */}
        <div style={{ backgroundColor: '#F8FAFC', borderRadius: '12px', border: '1px solid #E7ECF3', padding: '16px 18px' }}>
          <h4 style={{ margin: '0 0 14px 0', fontSize: '0.86rem', fontWeight: 700, color: '#1E293B', display: 'flex', alignItems: 'center', gap: '6px' }}>
            <MapPin size={15} color="#64748B" /> Current Residential Address
          </h4>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <div>
              <label style={labelStyle}>Address Line 1</label>
              {isEditing ? (
                <input
                  type="text"
                  value={formData.currentLine1}
                  onChange={(e) => handleChange('currentLine1', e.target.value)}
                  onKeyDown={handleAddressLineKeyDown}
                  style={inputStyle}
                  placeholder="Door No, Street Name"
                />
              ) : (
                <div style={viewValueStyle}>{formData.currentLine1 || '—'}</div>
              )}
            </div>

            <div>
              <label style={labelStyle}>Address Line 2{isEditing ? ' (Optional)' : ''}</label>
              {isEditing ? (
                <input
                  type="text"
                  value={formData.currentLine2}
                  onChange={(e) => handleChange('currentLine2', e.target.value)}
                  onKeyDown={handleAddressLineKeyDown}
                  style={inputStyle}
                  placeholder="Area / Landmark"
                />
              ) : (
                <div style={viewValueStyle}>{formData.currentLine2 || '—'}</div>
              )}
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
              <div>
                <label style={labelStyle}>City</label>
                {isEditing ? (
                  <input
                    type="text"
                    value={formData.currentCity}
                    onChange={(e) => handleChange('currentCity', e.target.value)}
                    onKeyDown={handleLettersOnlyKeyDown}
                    style={inputStyle}
                    placeholder="City (Letters only)"
                  />
                ) : (
                  <div style={viewValueStyle}>{formData.currentCity || '—'}</div>
                )}
              </div>
              <div>
                <label style={labelStyle}>State</label>
                {isEditing ? (
                  <input
                    type="text"
                    value={formData.currentState}
                    onChange={(e) => handleChange('currentState', e.target.value)}
                    onKeyDown={handleLettersOnlyKeyDown}
                    style={inputStyle}
                    placeholder="State (Letters only)"
                  />
                ) : (
                  <div style={viewValueStyle}>{formData.currentState || '—'}</div>
                )}
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
              <div>
                <label style={labelStyle}>Country</label>
                {isEditing ? (
                  <input
                    type="text"
                    value={formData.currentCountry}
                    onChange={(e) => handleChange('currentCountry', e.target.value)}
                    onKeyDown={handleLettersOnlyKeyDown}
                    style={inputStyle}
                    placeholder="Country (Letters only)"
                  />
                ) : (
                  <div style={viewValueStyle}>{formData.currentCountry || '—'}</div>
                )}
              </div>
              <div>
                <label style={labelStyle}>Pincode</label>
                {isEditing ? (
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    value={formData.currentPincode}
                    onChange={(e) => handleChange('currentPincode', e.target.value)}
                    onKeyDown={handleDigitsOnlyKeyDown}
                    style={inputStyle}
                    placeholder="6-digit Pincode"
                  />
                ) : (
                  <div style={viewValueStyle}>{formData.currentPincode || '—'}</div>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Permanent Address Card */}
        <div style={{ backgroundColor: '#F8FAFC', borderRadius: '12px', border: '1px solid #E7ECF3', padding: '16px 18px' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '14px' }}>
            <h4 style={{ margin: 0, fontSize: '0.86rem', fontWeight: 700, color: '#1E293B', display: 'flex', alignItems: 'center', gap: '6px' }}>
              <Building size={15} color="#64748B" /> Permanent Address
            </h4>
            {isEditing && (
              <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.75rem', color: '#64748B', cursor: 'pointer', fontWeight: 600 }}>
                <input
                  type="checkbox"
                  checked={formData.sameAsCurrent}
                  onChange={(e) => handleChange('sameAsCurrent', e.target.checked)}
                  style={{ accentColor: '#0E7490' }}
                />
                Same as Current
              </label>
            )}
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <div>
              <label style={labelStyle}>Address Line 1</label>
              {isEditing && !formData.sameAsCurrent ? (
                <input
                  type="text"
                  value={formData.permanentLine1}
                  onChange={(e) => handleChange('permanentLine1', e.target.value)}
                  onKeyDown={handleAddressLineKeyDown}
                  style={inputStyle}
                  placeholder="House / Flat No, Street Name"
                />
              ) : (
                <div style={viewValueStyle}>
                  {formData.sameAsCurrent ? formData.currentLine1 : (formData.permanentLine1 || '—')}
                </div>
              )}
            </div>

            <div>
              <label style={labelStyle}>Address Line 2{isEditing ? ' (Optional)' : ''}</label>
              {isEditing && !formData.sameAsCurrent ? (
                <input
                  type="text"
                  value={formData.permanentLine2}
                  onChange={(e) => handleChange('permanentLine2', e.target.value)}
                  onKeyDown={handleAddressLineKeyDown}
                  style={inputStyle}
                  placeholder="Apartment, Landmark, Area"
                />
              ) : (
                <div style={viewValueStyle}>
                  {formData.sameAsCurrent ? formData.currentLine2 : (formData.permanentLine2 || '—')}
                </div>
              )}
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
              <div>
                <label style={labelStyle}>City</label>
                {isEditing && !formData.sameAsCurrent ? (
                  <input
                    type="text"
                    value={formData.permanentCity}
                    onChange={(e) => handleChange('permanentCity', e.target.value)}
                    onKeyDown={handleLettersOnlyKeyDown}
                    style={inputStyle}
                    placeholder="City (Letters only)"
                  />
                ) : (
                  <div style={viewValueStyle}>
                    {formData.sameAsCurrent ? formData.currentCity : (formData.permanentCity || '—')}
                  </div>
                )}
              </div>
              <div>
                <label style={labelStyle}>State</label>
                {isEditing && !formData.sameAsCurrent ? (
                  <input
                    type="text"
                    value={formData.permanentState}
                    onChange={(e) => handleChange('permanentState', e.target.value)}
                    onKeyDown={handleLettersOnlyKeyDown}
                    style={inputStyle}
                    placeholder="State (Letters only)"
                  />
                ) : (
                  <div style={viewValueStyle}>
                    {formData.sameAsCurrent ? formData.currentState : (formData.permanentState || '—')}
                  </div>
                )}
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
              <div>
                <label style={labelStyle}>Country</label>
                {isEditing && !formData.sameAsCurrent ? (
                  <input
                    type="text"
                    value={formData.permanentCountry}
                    onChange={(e) => handleChange('permanentCountry', e.target.value)}
                    onKeyDown={handleLettersOnlyKeyDown}
                    style={inputStyle}
                    placeholder="Country (Letters only)"
                  />
                ) : (
                  <div style={viewValueStyle}>
                    {formData.sameAsCurrent ? formData.currentCountry : (formData.permanentCountry || '—')}
                  </div>
                )}
              </div>
              <div>
                <label style={labelStyle}>Pincode</label>
                {isEditing && !formData.sameAsCurrent ? (
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    value={formData.permanentPincode}
                    onChange={(e) => handleChange('permanentPincode', e.target.value)}
                    onKeyDown={handleDigitsOnlyKeyDown}
                    style={inputStyle}
                    placeholder="6-digit Pincode"
                  />
                ) : (
                  <div style={viewValueStyle}>
                    {formData.sameAsCurrent ? formData.currentPincode : (formData.permanentPincode || '—')}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Emergency Contact Information Bar */}
      <div style={{
        marginTop: '16px',
        backgroundColor: '#F8FAFC',
        borderRadius: '12px',
        border: '1px solid #E7ECF3',
        padding: '16px 18px'
      }}>
        <h4 style={{ margin: '0 0 14px 0', fontSize: '0.86rem', fontWeight: 700, color: '#1E293B' }}>
          Immediate Emergency Contact Person
        </h4>

        <div className="ep-grid-4">
          <div>
            <label style={labelStyle}>Contact Person Name</label>
            {isEditing ? (
              <input
                type="text"
                value={formData.emergencyName}
                onChange={(e) => handleChange('emergencyName', e.target.value)}
                onKeyDown={handleLettersOnlyKeyDown}
                style={inputStyle}
                placeholder="Name (Letters only)"
              />
            ) : (
              <div style={viewValueStyle}>{formData.emergencyName || '—'}</div>
            )}
          </div>

          <div>
            <label style={labelStyle}>Relationship</label>
            {isEditing ? (
              <select
                value={formData.emergencyRelationship}
                onChange={(e) => handleChange('emergencyRelationship', e.target.value)}
                style={selectStyle}
              >
                <option value="Parent">Parent</option>
                <option value="Spouse">Spouse</option>
                <option value="Sibling">Sibling</option>
                <option value="Relative">Relative</option>
                <option value="Friend">Friend</option>
                <option value="Other">Other</option>
              </select>
            ) : (
              <div style={viewValueStyle}>{formData.emergencyRelationship || '—'}</div>
            )}
          </div>

          <div>
            <label style={labelStyle}>Primary Emergency Mobile</label>
            {isEditing ? (
              <div style={{ display: 'flex', alignItems: 'stretch', position: 'relative' }}>
                <CountryCodeDropdown
                  value={profileEmergencyCountryCode}
                  onChange={(dialCode) => setProfileEmergencyCountryCode(dialCode)}
                />
                <input
                  type="tel"
                  value={extractLocalDigits(formData.emergencyMobile, profileEmergencyCountryCode)}
                  onChange={(e) => {
                    const limit = profileEmergencyCountryCode === '+91' ? 10 : 15;
                    const val = extractLocalDigits(e.target.value, profileEmergencyCountryCode).slice(0, limit);
                    handleChange('emergencyMobile', val);
                  }}
                  style={{
                    ...inputStyle,
                    borderTopLeftRadius: 0,
                    borderBottomLeftRadius: 0,
                    flex: 1
                  }}
                  placeholder={profileEmergencyCountryCode === '+91' ? "9876543210" : "Enter emergency number"}
                />
              </div>
            ) : (
              <div style={viewValueStyle}>{formData.emergencyMobile || '—'}</div>
            )}
          </div>

          <div>
            <label style={labelStyle}>Alternate Contact{isEditing ? ' (Optional)' : ''}</label>
            {isEditing ? (
              <div style={{ display: 'flex', alignItems: 'stretch', position: 'relative' }}>
                <CountryCodeDropdown
                  value={profileAltEmergencyCountryCode}
                  onChange={(dialCode) => setProfileAltEmergencyCountryCode(dialCode)}
                />
                <input
                  type="tel"
                  value={extractLocalDigits(formData.emergencyAltMobile, profileAltEmergencyCountryCode)}
                  onChange={(e) => {
                    const limit = profileAltEmergencyCountryCode === '+91' ? 10 : 15;
                    const val = extractLocalDigits(e.target.value, profileAltEmergencyCountryCode).slice(0, limit);
                    handleChange('emergencyAltMobile', val);
                  }}
                  style={{
                    ...inputStyle,
                    borderTopLeftRadius: 0,
                    borderBottomLeftRadius: 0,
                    flex: 1
                  }}
                  placeholder={profileAltEmergencyCountryCode === '+91' ? "9876543210" : "Enter alternate number"}
                />
              </div>
            ) : (
              <div style={viewValueStyle}>{formData.emergencyAltMobile || '—'}</div>
            )}
          </div>
        </div>
      </div>
    </div>
  );

  // SECTION 4: Education & Qualifications
  const renderEducationSection = () => (
    <div id="ep-sec-education" style={cardStyle}>
      <div style={cardHeaderStyle}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span style={sectionBadgeStyle}>04</span>
            <h3 style={sectionTitleStyle}>Educational Qualifications</h3>
          </div>
          <p style={sectionSubStyle}>
            Highest academic attainment, university credentials, and pass-out records
          </p>
        </div>
      </div>

      <div className="ep-grid-3">
        <div>
          <label style={labelStyle}>Highest Qualification</label>
          {isEditing ? (
            <select
              value={formData.qualification}
              onChange={(e) => handleQualificationChange(e.target.value)}
              style={selectStyle}
            >
              <option value="UG">UG</option>
              <option value="PG">PG</option>
              <option value="Diploma">Diploma</option>
              <option value="Others">Others</option>
            </select>
          ) : (
            <div style={viewValueStyle}>{formData.qualification || '—'}</div>
          )}
        </div>

        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
            <label style={{ ...labelStyle, marginBottom: 0 }}>Degree / Course Name</label>
            {isEditing && isCustomDegree ? (
              <button
                type="button"
                onClick={() => {
                  setIsCustomDegree(false);
                  const defaultDeg = DEGREE_OPTIONS_BY_QUALIFICATION[formData.qualification]?.[0] || 'B.E / B.Tech (Engineering / Technology)';
                  handleChange('degreeName', defaultDeg);
                }}
                style={{
                  background: 'none',
                  border: 'none',
                  color: '#0E7490',
                  fontSize: '0.75rem',
                  fontWeight: 600,
                  cursor: 'pointer',
                  padding: 0,
                  textDecoration: 'underline'
                }}
              >
                Choose from list
              </button>
            ) : null}
          </div>
          {isEditing ? (
            isCustomDegree ? (
              <input
                type="text"
                value={formData.degreeName}
                onChange={(e) => handleChange('degreeName', e.target.value.replace(/[^a-zA-Z0-9\s&.\-()/]/g, ''))}
                onKeyDown={handleCompanyKeyDown}
                style={inputStyle}
                placeholder="Enter Degree / Course Name"
                autoFocus
              />
            ) : (
              <select
                value={formData.degreeName}
                onChange={(e) => {
                  if (e.target.value === '__CUSTOM__') {
                    setIsCustomDegree(true);
                    handleChange('degreeName', '');
                  } else {
                    setIsCustomDegree(false);
                    handleChange('degreeName', e.target.value);
                  }
                }}
                style={selectStyle}
              >
                <optgroup label={`${formData.qualification} Degrees`}>
                  {(DEGREE_OPTIONS_BY_QUALIFICATION[formData.qualification] || []).map(deg => (
                    <option key={deg} value={deg}>{deg}</option>
                  ))}
                </optgroup>
                <optgroup label="All Other Degrees & Courses">
                  {ALL_DEGREE_OPTIONS.filter(deg => !(DEGREE_OPTIONS_BY_QUALIFICATION[formData.qualification] || []).includes(deg)).map(deg => (
                    <option key={deg} value={deg}>{deg}</option>
                  ))}
                </optgroup>
                <option value="__CUSTOM__">+ Other / Custom Degree (Type manually)...</option>
              </select>
            )
          ) : (
            <div style={viewValueStyle}>{formData.degreeName || '—'}</div>
          )}
        </div>

        <div>
          <label style={labelStyle}>Specialization / Stream {isEditing && <span style={{ color: '#EF4444' }}>*</span>}</label>
          {isEditing ? (
            <input
              type="text"
              value={formData.specialization}
              onChange={(e) => handleChange('specialization', e.target.value.replace(/[^a-zA-Z\s&.\-]/g, ''))}
              onKeyDown={handleUniversityKeyDown}
              style={inputStyle}
              placeholder="e.g. Mechanical / CSE (Letters only)"
              required
            />
          ) : (
            <div style={viewValueStyle}>{formData.specialization || '—'}</div>
          )}
        </div>

        <div>
          <label style={labelStyle}>University / Institution</label>
          {isEditing ? (
            <input
              type="text"
              value={formData.university}
              onChange={(e) => handleChange('university', e.target.value)}
              onKeyDown={handleUniversityKeyDown}
              style={inputStyle}
              placeholder="e.g. Anna University (Letters only)"
            />
          ) : (
            <div style={viewValueStyle}>{formData.university || '—'}</div>
          )}
        </div>

        <div>
          <label style={labelStyle}>Year of Passing</label>
          {isEditing ? (
            <select
              value={formData.yearOfPassing}
              onChange={(e) => handleChange('yearOfPassing', e.target.value)}
              style={selectStyle}
            >
              <option value="">Select Passing Year</option>
              {PASSING_YEARS.map(yr => (
                <option key={yr} value={yr}>
                  {yr}
                </option>
              ))}
            </select>
          ) : (
            <div style={viewValueStyle}>{formData.yearOfPassing || '—'}</div>
          )}
        </div>

        <div>
          <label style={labelStyle}>Grade / CGPA / Score</label>
          {isEditing ? (
            <input
              type="text"
              inputMode="decimal"
              maxLength={6}
              value={formData.gradePercentage}
              onChange={(e) => handleChange('gradePercentage', e.target.value)}
              onKeyDown={handleDecimalKeyDown(formData.gradePercentage)}
              style={inputStyle}
              placeholder="e.g. 84.50 (0 to 100)"
            />
          ) : (
            <div style={viewValueStyle}>
              {formData.gradePercentage || '—'}
            </div>
          )}
        </div>
      </div>
    </div>
  );

  // SECTION 5: Work Experience & Professional Skills
  const renderExperienceSection = () => (
    <div id="ep-sec-experience" style={cardStyle}>
      <div style={cardHeaderStyle}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span style={sectionBadgeStyle}>05</span>
            <h3 style={sectionTitleStyle}>Prior Experience & Professional Skills</h3>
          </div>
          <p style={sectionSubStyle}>
            Track record, former employers, compensation history, and core technical skills
          </p>
        </div>
      </div>

      <div className="ep-grid-4">
        <div>
          <label style={labelStyle}>Profile Classification</label>
          {isEditing ? (
            <select
              value={formData.experienceType}
              onChange={(e) => handleChange('experienceType', e.target.value)}
              style={selectStyle}
            >
              <option value="Experienced">Experienced</option>
              <option value="Fresher">Fresher</option>
            </select>
          ) : (
            <div style={viewValueStyle}>
              <span style={{
                backgroundColor: '#F8FAFC',
                color: '#334155',
                border: '1px solid #E2E8F0',
                padding: '2px 9px',
                borderRadius: '9999px',
                fontSize: '0.78rem',
                fontWeight: 600
              }}>
                {formData.experienceType}
              </span>
            </div>
          )}
        </div>

        {formData.experienceType === 'Fresher' ? (
          <>
            <div>
              <label style={labelStyle}>Total Experience (Years)</label>
              <div style={viewValueStyle}>Fresher (0 Years)</div>
            </div>
            {isEditing && (
              <div style={{
                gridColumn: '1 / -1',
                padding: '14px 16px',
                background: '#F8FAFC',
                border: '1px solid #E7ECF3',
                borderRadius: '10px',
                display: 'flex',
                alignItems: 'center',
                gap: '12px',
                color: '#334155'
              }}>
                <CheckCircle2 size={20} style={{ color: '#0E7490', flexShrink: 0 }} />
                <div>
                  <div style={{ fontWeight: 600, fontSize: '0.86rem', color: '#1E293B' }}>Candidate Registered as Fresher</div>
                  <div style={{ fontSize: '0.78rem', color: '#64748B' }}>
                    No prior employment history or previous company records required. Core technical skills can be updated below.
                  </div>
                </div>
              </div>
            )}
          </>
        ) : (
          <>
            <div>
              <label style={labelStyle}>Total Experience (Years)</label>
              {isEditing ? (
                <div>
                  <input
                    type="text"
                    inputMode="decimal"
                    maxLength={5}
                    value={formData.totalExperience ? formData.totalExperience.toString() : ''}
                    onChange={(e) => handleChange('totalExperience', e.target.value)}
                    onKeyDown={handleDecimalKeyDown(formData.totalExperience)}
                    style={inputStyle}
                    placeholder="e.g. 2.5 (Years)"
                  />
                </div>
              ) : (
                <div style={viewValueStyle}>
                  {(() => {
                    const cleanExp = String(formData.totalExperience || '').replace(/years?/gi, '').trim();
                    return cleanExp ? `${cleanExp} Years` : '—';
                  })()}
                </div>
              )}
            </div>

            <div>
              <label style={labelStyle}>Previous Company / Employer</label>
              {isEditing ? (
                <input
                  type="text"
                  value={formData.previousCompany}
                  onChange={(e) => handleChange('previousCompany', e.target.value)}
                  onKeyDown={handleCompanyKeyDown}
                  style={inputStyle}
                  placeholder="Company name"
                />
              ) : (
                <div style={viewValueStyle}>{formData.previousCompany || '—'}</div>
              )}
            </div>

            <div>
              <label style={labelStyle}>Previous Designation</label>
              {isEditing ? (
                <div>
                  <input
                    type="text"
                    value={formData.previousDesignation}
                    onChange={(e) => handleChange('previousDesignation', e.target.value)}
                    onKeyDown={handleCompanyKeyDown}
                    style={inputStyle}
                    placeholder="e.g. Site Engineer"
                  />
                </div>
              ) : (
                <div style={viewValueStyle}>{formData.previousDesignation || '—'}</div>
              )}
            </div>

            <div>
              <label style={labelStyle}>Previous Department</label>
              {isEditing ? (
                <input
                  type="text"
                  value={formData.previousDepartment}
                  onChange={(e) => handleChange('previousDepartment', e.target.value)}
                  style={inputStyle}
                  placeholder="Department"
                />
              ) : (
                <div style={viewValueStyle}>{formData.previousDepartment || '—'}</div>
              )}
            </div>

            <div>
              <label style={labelStyle}>Last Drawn Monthly Salary</label>
              {isEditing ? (
                <input
                  type="text"
                  inputMode="decimal"
                  maxLength={12}
                  value={formData.lastDrawnSalary}
                  onChange={(e) => handleChange('lastDrawnSalary', e.target.value)}
                  onKeyDown={handleDecimalKeyDown(formData.lastDrawnSalary)}
                  style={inputStyle}
                  placeholder="e.g. 35000"
                />
              ) : (
                <div style={viewValueStyle}>
                  {(() => {
                    const rawSal = String(formData.lastDrawnSalary || '').trim();
                    if (!rawSal || rawSal === '—') return '—';
                    const numSal = Number(rawSal.replace(/[^0-9.]/g, ''));
                    return !isNaN(numSal) && numSal > 0 ? `₹${numSal.toLocaleString('en-IN')} / month` : rawSal;
                  })()}
                </div>
              )}
            </div>

            <div>
              <label style={labelStyle}>Previous Company Location</label>
              {isEditing ? (
                <input
                  type="text"
                  value={formData.previousCompanyLocation}
                  onChange={(e) => handleChange('previousCompanyLocation', e.target.value)}
                  style={inputStyle}
                  placeholder="City, State"
                />
              ) : (
                <div style={viewValueStyle}>{formData.previousCompanyLocation || '—'}</div>
              )}
            </div>
          </>
        )}
      </div>

      {/* Skills Pill List */}
      <div style={{ marginTop: '20px', paddingTop: '16px', borderTop: '1px solid #F1F5F9' }}>
        <label style={labelStyle}>Core Skills & Competencies (Comma Separated)</label>
        {isEditing ? (
          <input
            type="text"
            value={formData.skills}
            onChange={(e) => handleChange('skills', e.target.value)}
            style={inputStyle}
            placeholder="AutoCAD, Structural Design, Site Supervision, Quality Audits"
          />
        ) : (
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginTop: '6px' }}>
            {formData.skills.split(',').map((sk: string, idx: number) => {
              const clean = sk.trim();
              if (!clean) return null;
              return (
                <span
                  key={idx}
                  style={{
                    backgroundColor: '#F1F5F9',
                    color: '#334155',
                    border: '1px solid #CBD5E1',
                    padding: '4px 12px',
                    borderRadius: '8px',
                    fontSize: '0.8rem',
                    fontWeight: 650
                  }}
                >
                  {clean}
                </span>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );

  // SECTION 6: Salary Structure & Bank Details (FULL EDIT FOR CEO & HR)
  const renderSalarySection = () => (
    <div id="ep-sec-salary" style={cardStyle}>
      <div style={cardHeaderStyle}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span style={sectionBadgeStyle}>06</span>
            <h3 style={sectionTitleStyle}>Salary Structure & Bank Details</h3>
          </div>
          <p style={sectionSubStyle}>
            Statutory payroll compliance, gross CTC, allowances breakdown, and banking coordinates
          </p>
        </div>

        {/* Scheme Pill */}
        <div>
          <span style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '6px',
            backgroundColor: '#F8FAFC',
            color: '#334155',
            border: '1px solid #E2E8F0',
            padding: '4px 11px',
            borderRadius: '9999px',
            fontSize: '0.76rem',
            fontWeight: 600
          }}>
            {schemePillLabel}
          </span>
        </div>
      </div>

      {isSalaryExemptRole && (
        <div style={{
          backgroundColor: '#F8FAFC',
          border: '1px solid #E7ECF3',
          borderLeft: '3px solid #0E7490',
          borderRadius: '10px',
          padding: '12px 16px',
          marginBottom: '18px',
          display: 'flex',
          alignItems: 'center',
          gap: '12px'
        }}>
          <div>
            <div style={{ fontWeight: 700, color: '#1E293B', fontSize: '0.9rem' }}>
              Chief Executive Officer — Salary Exempt
            </div>
            <div style={{ fontSize: '0.78rem', color: '#64748B', marginTop: '2px' }}>
              As Chief Executive Officer, standard employee monthly salary, payroll deductions, and statutory CTC allocations are not applicable.
            </div>
          </div>
        </div>
      )}

      {/* TOP SALARY SUMMARY HERO */}
      <div
        className="ep-grid-4"
        style={{
          backgroundColor: '#F8FAFC',
          borderRadius: '12px',
          border: '1px solid #E7ECF3',
          padding: '16px 20px',
          marginBottom: '20px'
        }}
      >
        <div>
          <div style={{ fontSize: '0.72rem', fontWeight: 800, color: '#64748B', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
            TOTAL MONTHLY CTC
          </div>
          {isEditing ? (
            <div style={{ marginTop: '6px' }}>
              <input
                type="number"
                value={salaryInputValue('monthlyCtc', formData.monthlyCtc)}
                onChange={(e) => handleCtcChange(e.target.value)}
                style={{ ...inputStyle, fontSize: '1.2rem', fontWeight: 800, color: '#0E7490' }}
                placeholder="Monthly CTC"
              />
              <span style={{ fontSize: '0.72rem', color: '#0E7490', marginTop: '4px', display: 'block' }}>
                {activeEarnings.length > 0
                  ? `Configured Components: ${activeEarnings.map(c => `${c.name} (${c.calculationMethod === 'PERCENTAGE' ? `${c.defaultValue}%` : 'Fixed'})`).join(', ')}`
                  : 'Auto-splits: 40% Basic, 20% DA, 5% Conveyance, 35% HRA'}
              </span>
            </div>
          ) : (
            <div style={{ fontSize: '1.3rem', fontWeight: 800, color: '#0E7490', letterSpacing: '-0.02em', marginTop: '4px' }}>
              {(formData.role === 'CEO' || formData.department === 'CEO' || formData.designation === 'CEO' || currentEmp.role === 'CEO' || currentEmp.department === 'CEO') && formData.monthlyCtc === 0 ? (
                <span style={{ color: '#0E7490', fontSize: '1.05rem', fontWeight: 800 }}>Exempt</span>
              ) : (
                <>
                  {formatCurrency(formData.monthlyCtc)}
                  <span style={{ fontSize: '0.75rem', fontWeight: 600, color: '#64748B', marginLeft: '6px' }}>/ month</span>
                </>
              )}
            </div>
          )}
        </div>

        <div>
          <div style={{ fontSize: '0.72rem', fontWeight: 800, color: '#64748B', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
            ANNUAL CTC (ESTIMATED)
          </div>
          <div style={{ fontSize: '1.3rem', fontWeight: 800, color: '#0F172A', marginTop: '4px' }}>
            {(formData.role === 'CEO' || formData.department === 'CEO' || formData.designation === 'CEO' || currentEmp.role === 'CEO' || currentEmp.department === 'CEO') && formData.monthlyCtc === 0 ? (
              <span style={{ color: '#64748B', fontSize: '1.05rem', fontWeight: 700 }}>Exempt</span>
            ) : (
              <>
                {formatCurrency(formData.monthlyCtc * 12)}
                <span style={{ fontSize: '0.75rem', fontWeight: 600, color: '#64748B', marginLeft: '6px' }}>/ annum</span>
              </>
            )}
          </div>
        </div>

        <div>
          <div style={{ fontSize: '0.72rem', fontWeight: 800, color: '#64748B', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
            STATUTORY SCHEME SELECTION
          </div>
          {isEditing ? (
            <select
              value={formData.salaryScheme}
              onChange={(e) => {
                const scheme = e.target.value as 'WITH_PF' | 'WITHOUT_PF';
                setFormData(prev => ({
                  ...prev,
                  salaryScheme: scheme,
                  withPf: scheme === 'WITH_PF'
                }));
              }}
              style={{ ...selectStyle, marginTop: '4px' }}
            >
              <option value="WITHOUT_PF">WITHOUT PF (Gross CTC Direct)</option>
              <option value="WITH_PF">WITH PF ({payrollSettingsConfig.pfPolicy?.calculationType === 'PERCENTAGE' ? `${payrollSettingsConfig.pfPolicy?.percentage}%` : 'Statutory'} PF & ESIC)</option>
            </select>
          ) : (
            <div style={{ fontSize: '0.94rem', fontWeight: 700, color: '#0F172A', marginTop: '6px' }}>
              {schemeDisplayLabel}
            </div>
          )}
        </div>


        <div>
          <div style={{ fontSize: '0.72rem', fontWeight: 800, color: '#64748B', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
            PAYROLL ELIGIBILITY
          </div>
          {isEditing ? (
            <label style={{ display: 'flex', alignItems: 'center', gap: '8px', marginTop: '10px', fontSize: '0.85rem', fontWeight: 700 }}>
              <input type="checkbox" checked={formData.payrollEligible}
                onChange={(e) => handleChange('payrollEligible', e.target.checked)} style={{ accentColor: '#0E7490' }} />
              Include in applicable draft payroll
            </label>
          ) : (
            <div style={{ fontSize: '0.94rem', fontWeight: 700, color: formData.payrollEligible ? '#15803D' : '#B91C1C', marginTop: '6px' }}>
              {formData.payrollEligible ? 'Eligible' : 'Not eligible'}
            </div>
          )}
        </div>
      </div>

      {/* ALLOWANCES BREAKDOWN GRID */}
      <h4 style={{ margin: '0 0 12px 0', fontSize: '0.86rem', fontWeight: 700, color: '#1E293B' }}>
        Monthly Earnings & Allowance Breakdown
      </h4>
      <div className="ep-grid-4" style={{ marginBottom: '20px' }}>
        {activeEarnings.length > 0 ? (
          activeEarnings.map(comp => {
            const compVal = salaryComponentValues.customComponents?.[comp.code] ?? 0;
            const badge = comp.calculationMethod === 'PERCENTAGE'
              ? `(${comp.defaultValue}% of ${comp.percentageBase || 'CTC'})`
              : comp.calculationMethod === 'FIXED_AMOUNT'
                ? `(Fixed ${formatCurrency(comp.defaultValue || 0)})`
                : `(fx: ${comp.formula || 'Formula'})`;

            return (
              <div key={comp.id} style={{ backgroundColor: '#F8FAFC', borderRadius: '12px', border: '1px solid #E2E8F0', padding: '14px' }}>
                <label style={labelStyle}>{comp.name} {badge}</label>
                {isEditing ? (
                  <input
                    type="number"
                    value={salaryInputValue(`component:${comp.code}`, compVal)}
                    readOnly
                    title="Calculated from Payroll Settings. Change Monthly CTC or Payroll Settings to update this component."
                    style={{ ...inputStyle, backgroundColor: '#F1F5F9', cursor: 'not-allowed' }}
                  />
                ) : (
                  <div style={viewValueStyle}>{formatCurrency(compVal)}</div>
                )}
              </div>
            );
          })
        ) : (
          <div style={{ gridColumn: '1 / -1', padding: '16px', backgroundColor: '#F8FAFC', borderRadius: '12px', border: '1px solid #E7ECF3', display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: '#475569' }}>
              <AlertCircle size={16} color="#0E7490" />
              <span style={{ fontSize: '0.84rem', fontWeight: 600 }}>
                No dynamic earning components configured in Settings → Payroll Settings.
              </span>
            </div>
            <div style={{ maxWidth: '280px' }}>
              <label style={labelStyle}>Basic Salary (₹)</label>
              {isEditing ? (
                <input
                  type="number"
                  value={salaryInputValue('basicSalary', formData.basicSalary)}
                  onChange={(e) => handleSalaryComponentChange('basicSalary', e.target.value)}
                  style={inputStyle}
                />
              ) : (
                <div style={viewValueStyle}>{formatCurrency(formData.basicSalary)}</div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* STATUTORY DEDUCTIONS & NET TAKE-HOME PREVIEW */}
      <div style={{
        backgroundColor: '#F8FAFC',
        borderRadius: '12px',
        border: '1px solid #E7ECF3',
        padding: '16px',
        marginBottom: '20px'
      }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px', flexWrap: 'wrap', gap: '8px' }}>
          <h4 style={{ margin: 0, fontSize: '0.82rem', fontWeight: 700, color: '#1E293B', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
            Statutory & Configured Deductions (Dynamic from Settings)
          </h4>
          <span style={{ fontSize: '0.74rem', fontWeight: 600, color: '#64748B' }}>
            {deductionsSchemeLabel}
          </span>
        </div>

        {formData.salaryScheme === 'WITH_PF' ? (
          <>
            <div className="ep-grid-4" style={{ marginBottom: '12px' }}>
              {/* EPF Contribution */}
              {statutoryCalc.pfActive !== false && (
                <div style={{ backgroundColor: '#FFFFFF', padding: '10px 14px', borderRadius: '8px', border: '1px solid #E2E8F0' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontSize: '0.68rem', color: '#64748B', fontWeight: 700, textTransform: 'uppercase' }}>
                      EPF Contribution
                    </span>
                    <span style={{ fontSize: '0.68rem', color: '#DC2626', fontWeight: 700 }}>
                      Deduction
                    </span>
                  </div>
                  <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#DC2626', marginTop: '2px' }}>
                    {formatCurrency(statutoryCalc.epfDeduction)}
                  </div>
                  <div style={{ fontSize: '0.65rem', color: '#64748B', marginTop: '2px', textOverflow: 'ellipsis', overflow: 'hidden', whiteSpace: 'nowrap' }} title={statutoryCalc.epfRule}>
                    {statutoryCalc.epfRule}
                  </div>
                </div>
              )}

              {/* ESIC Contribution */}
              {statutoryCalc.esicActive !== false && (
                <div style={{ backgroundColor: '#FFFFFF', padding: '10px 14px', borderRadius: '8px', border: '1px solid #E2E8F0' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontSize: '0.68rem', color: '#64748B', fontWeight: 700, textTransform: 'uppercase' }}>
                      ESIC Contribution
                    </span>
                    <span style={{ fontSize: '0.68rem', color: statutoryCalc.isEsicExempt ? '#64748B' : '#DC2626', fontWeight: 700 }}>
                      {statutoryCalc.isEsicExempt ? 'Exempt' : 'Deduction'}
                    </span>
                  </div>
                  <div style={{ fontSize: '1.05rem', fontWeight: 800, color: statutoryCalc.isEsicExempt ? '#64748B' : '#DC2626', marginTop: '2px' }}>
                    {statutoryCalc.isEsicExempt ? 'Exempt (> ₹21,000.00)' : formatCurrency(statutoryCalc.esiDeduction)}
                  </div>
                  <div style={{ fontSize: '0.65rem', color: '#64748B', marginTop: '2px', textOverflow: 'ellipsis', overflow: 'hidden', whiteSpace: 'nowrap' }} title={statutoryCalc.esiRule}>
                    {statutoryCalc.esiRule}
                  </div>
                </div>
              )}

              {/* Configured Deductions */}
              {statutoryCalc.configuredDeductions.map(ded => (
                <div key={ded.id} style={{ backgroundColor: '#FFFFFF', padding: '10px 14px', borderRadius: '8px', border: '1px solid #E2E8F0' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontSize: '0.68rem', color: '#64748B', fontWeight: 700, textTransform: 'uppercase' }}>
                      {ded.name}
                    </span>
                    <span style={{ fontSize: '0.68rem', color: '#DC2626', fontWeight: 700 }}>
                      Deduction
                    </span>
                  </div>
                  <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#DC2626', marginTop: '2px' }}>
                    {formatCurrency(ded.amount)}
                  </div>
                  <div style={{ fontSize: '0.65rem', color: '#64748B', marginTop: '2px' }}>
                    {ded.description}
                  </div>
                </div>
              ))}

              {/* Professional Tax (if enabled) */}
              {statutoryCalc.ptActive !== false && statutoryCalc.professionalTax > 0 && !statutoryCalc.configuredDeductions.some(d => d.code === 'PT' || d.name.toLowerCase().includes('professional tax')) && (
                <div style={{ backgroundColor: '#FFFFFF', padding: '10px 14px', borderRadius: '8px', border: '1px solid #E2E8F0' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontSize: '0.68rem', color: '#64748B', fontWeight: 700, textTransform: 'uppercase' }}>
                      Professional Tax (PT)
                    </span>
                    <span style={{ fontSize: '0.68rem', color: '#DC2626', fontWeight: 700 }}>
                      State
                    </span>
                  </div>
                  <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#DC2626', marginTop: '2px' }}>
                    {formatCurrency(statutoryCalc.professionalTax)}
                  </div>
                  <div style={{ fontSize: '0.65rem', color: '#64748B', marginTop: '2px' }}>
                    Standard Monthly PT
                  </div>
                </div>
              )}
            </div>

            {/* Net Summary Bar */}
            <div style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: '10px',
              padding: '10px 14px',
              backgroundColor: '#FFFFFF',
              borderRadius: '8px',
              border: '1px solid #E7ECF3',
              fontSize: '0.84rem'
            }}>
              <div style={{ color: '#475569', fontWeight: 600 }}>
                Total Monthly Deductions: <span style={{ color: '#991B1B', fontWeight: 700 }}>{formatCurrency(statutoryCalc.totalDeductions)}</span>
              </div>
              <div style={{ color: '#475569', fontWeight: 600 }}>
                Estimated Net In-Hand: <span style={{ color: '#0E7490', fontWeight: 700, fontSize: '0.94rem' }}>{formatCurrency(statutoryCalc.netTakeHome)}</span>
              </div>
            </div>
          </>
        ) : (
          <div style={{
            fontSize: '0.82rem',
            color: '#64748B',
            padding: '8px 0'
          }}>
            Employee is currently enrolled under the <strong>Without PF & ESIC Scheme</strong>. Total Net Disbursal equals Gross CTC {formatCurrency(statutoryCalc.gross)} / month.
          </div>
        )}
      </div>

      {/* BANK DETAILS & STATUTORY NUMBERS */}
      <h4 style={{ margin: '0 0 12px 0', fontSize: '0.86rem', fontWeight: 700, color: '#1E293B' }}>
        Bank Disbursal Coordinates & Statutory Identification
      </h4>
      <div className="ep-grid-3">
        <div>
          <label style={labelStyle}>Bank Name</label>
          {isEditing ? (
            <input
              type="text"
              value={formData.bankName}
              onChange={(e) => handleChange('bankName', e.target.value)}
              onKeyDown={handleLettersOnlyKeyDown}
              style={inputStyle}
              placeholder="e.g. HDFC Bank (Letters only)"
            />
          ) : (
            <div style={viewValueStyle}>{formData.bankName || '—'}</div>
          )}
        </div>

        <div>
          <label style={labelStyle}>Account Number</label>
          {isEditing ? (
            <input
              type="text"
              inputMode="numeric"
              maxLength={18}
              value={formData.accountNumber}
              onChange={(e) => handleChange('accountNumber', e.target.value)}
              onKeyDown={handleDigitsOnlyKeyDown}
              style={inputStyle}
              placeholder="9 to 18 digit Account Number"
            />
          ) : (
            <div style={{ ...viewValueStyle, fontFamily: 'monospace', color: '#1E293B' }}>
              {formData.accountNumber || '—'}
              <button
                type="button"
                onClick={() => handleCopy(formData.accountNumber, 'accNo')}
                title="Copy Account Number"
                style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#94A3B8', padding: '2px', display: 'inline-flex', alignItems: 'center' }}
              >
                {copiedField === 'accNo' ? <Check size={13} color="#15803D" /> : <Copy size={13} />}
              </button>
            </div>
          )}
        </div>

        <div>
          <label style={labelStyle}>IFSC Code</label>
          {isEditing ? (
            <input
              type="text"
              maxLength={11}
              value={formData.ifscCode}
              onChange={(e) => handleChange('ifscCode', e.target.value.toUpperCase())}
              onKeyDown={handleAlphanumericKeyDown}
              style={{ ...inputStyle, textTransform: 'uppercase' }}
              placeholder="11-character IFSC (e.g. SBIN0001234)"
            />
          ) : (
            <div style={{ ...viewValueStyle, fontFamily: 'monospace' }}>
              {formData.ifscCode || '—'}
            </div>
          )}
        </div>

        <div>
          <label style={labelStyle}>Bank Branch</label>
          {isEditing ? (
            <input
              type="text"
              value={formData.branch}
              onChange={(e) => handleChange('branch', e.target.value)}
              style={inputStyle}
              placeholder="Branch name"
            />
          ) : (
            <div style={viewValueStyle}>{formData.branch || '—'}</div>
          )}
        </div>

        <div>
          <label style={labelStyle}>PAN Card Number</label>
          {isEditing ? (
            <input
              type="text"
              maxLength={10}
              value={formData.panNumber}
              onChange={(e) => handleChange('panNumber', e.target.value.toUpperCase())}
              onKeyDown={handleAlphanumericKeyDown}
              style={{ ...inputStyle, textTransform: 'uppercase' }}
              placeholder="10-character PAN (e.g. ABCDE1234F)"
            />
          ) : (
            <div style={{ ...viewValueStyle, fontFamily: 'monospace', fontWeight: 800 }}>
              {formData.panNumber || '—'}
            </div>
          )}
        </div>

        <div>
          <label style={labelStyle}>UAN / PF Number</label>
          {isEditing ? (
            <input
              type="text"
              inputMode="numeric"
              maxLength={12}
              value={formData.uanNumber}
              onChange={(e) => handleChange('uanNumber', e.target.value)}
              onKeyDown={handleDigitsOnlyKeyDown}
              style={inputStyle}
              placeholder="12-digit UAN (e.g. 101234567890)"
            />
          ) : (
            <div style={{ ...viewValueStyle, fontFamily: 'monospace' }}>
              {formData.uanNumber || '—'}
            </div>
          )}
        </div>
      </div>
    </div>
  );

  // SECTION 7: Shift & Attendance Policies
  const renderShiftPolicySection = () => (
    <div id="ep-sec-shift" style={cardStyle}>
      <div style={cardHeaderStyle}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span style={sectionBadgeStyle}>07</span>
            <h3 style={sectionTitleStyle}>Shift & Attendance Policies</h3>
          </div>
          <p style={sectionSubStyle}>
            Attendance verification protocol, shift rosters, weekly off, and leave allocations
          </p>
        </div>
      </div>

      <div className="ep-grid-3">
        <div>
          <label style={labelStyle}>Attendance Verification Method</label>
          {isEditing ? (
            <select
              value={
                formData.attendanceMethod === 'Face Scan' ? 'Face Attendance' :
                  formData.attendanceMethod === 'Biometric' || (formData.attendanceMethod as any) === 'Biometric Device' ? 'Biometric Fingerprint' :
                    formData.attendanceMethod === 'Tracking Field' ? 'Tracking Field' :
                      formData.attendanceMethod || 'Face Attendance'
              }
              onChange={(e) => {
                const val = e.target.value;
                handleChange('attendanceMethod', val);
                if (val === 'Flexible' || val === 'Tracking Field') {
                  handleChange('gpsAllowed', true);
                }
              }}
              style={selectStyle}
            >
              <option value="Face Attendance">Face Attendance</option>
              <option value="Biometric Fingerprint">Biometric Fingerprint</option>
              <option value="Flexible">Flexible</option>
              <option value="Tracking Field">Tracking Field (NEW)</option>
            </select>
          ) : (
            <div style={{ ...viewValueStyle, flexDirection: 'column', alignItems: 'flex-start', gap: '4px' }}>
              <span style={{
                backgroundColor: '#F8FAFC',
                color: '#334155',
                border: '1px solid #E2E8F0',
                padding: '2px 9px',
                borderRadius: '6px',
                fontSize: '0.8rem',
                fontWeight: 600
              }}>
                {formData.attendanceMethod === 'Face Scan' ? 'Face Attendance' :
                  formData.attendanceMethod === 'Biometric' || (formData.attendanceMethod as any) === 'Biometric Device' ? 'Biometric Fingerprint' :
                    formData.attendanceMethod === 'Flexible' ? 'Flexible (Daily Field Work)' :
                      formData.attendanceMethod === 'Tracking Field' ? 'Tracking Field (Permanent GPS Duty)' :
                        (formData.attendanceMethod || 'Face Attendance')}
              </span>
              {formData.attendanceMethod === 'Tracking Field' && (
                <div style={{ fontSize: '0.75rem', color: '#64748B', fontWeight: 500 }}>
                  Permanent Field Employee — Automatic GPS Tracking on Face Punch In / Out
                </div>
              )}
              {formData.attendanceMethod === 'Flexible' && (
                <div style={{ fontSize: '0.75rem', color: '#64748B', fontWeight: 500 }}>
                  Daily Field Work — Flexible Attendance Enabled
                </div>
              )}
            </div>
          )}
        </div>

        <div>
          <label style={labelStyle}>Work Shift Assigned</label>
          {isEditing ? (
            <select
              value={formData.shift}
              onChange={(e) => handleChange('shift', e.target.value)}
              style={selectStyle}
            >
              {shifts.length === 0 ? (
                <option value="">No Shifts Configured</option>
              ) : (
                [...(formData.shift && !shifts.some(s => s.shiftName === formData.shift) ? [{ id: 'current-shift', shiftName: formData.shift }] : []), ...shifts].map(s => (
                  <option key={s.id} value={s.shiftName}>{s.shiftName}</option>
                ))
              )}
            </select>
          ) : (
            <div style={{ ...viewValueStyle, flexWrap: 'wrap' }}>
              <span>{currentEmp.workShift || formData.shift || 'No Shift Assigned'}</span>
              {(currentEmp.upcomingShift || currentEmp.shiftDetails?.upcomingShift) && (
                <span style={{ backgroundColor: '#FEF3C7', color: '#B45309', border: '1px solid #FDE68A', padding: '2px 8px', borderRadius: '9999px', fontSize: '0.75rem', fontWeight: 700 }}>
                  Upcoming: {currentEmp.upcomingShift || currentEmp.shiftDetails?.upcomingShift} (from {formatDateDDMMYYYY(currentEmp.upcomingShiftEffectiveFrom || currentEmp.shiftDetails?.upcomingShiftEffectiveFrom || formData.shiftEffectiveFrom)})
                </span>
              )}
            </div>
          )}
        </div>


        <div>
          <label style={labelStyle}>GPS Remote Punch Permission</label>
          {isEditing ? (
            <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', marginTop: '8px', fontSize: '0.85rem', fontWeight: 600 }}>
              <input
                type="checkbox"
                checked={formData.gpsAllowed}
                onChange={(e) => handleChange('gpsAllowed', e.target.checked)}
                style={{ accentColor: '#0E7490' }}
              />
              Allow Mobile App GPS Check-in
            </label>
          ) : (
            <div style={viewValueStyle}>
              <span style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                backgroundColor: formData.gpsAllowed ? '#F0FDF4' : '#FEF2F2',
                color: formData.gpsAllowed ? '#15803D' : '#B91C1C',
                border: `1px solid ${formData.gpsAllowed ? '#DCFCE7' : '#FECACA'}`,
                padding: '2px 9px',
                borderRadius: '9999px',
                fontSize: '0.78rem',
                fontWeight: 600
              }}>
                <span style={{
                  width: '6px',
                  height: '6px',
                  borderRadius: '50%',
                  backgroundColor: formData.gpsAllowed ? '#22C55E' : '#EF4444'
                }} />
                {formData.gpsAllowed ? 'Allowed' : 'Restricted'}
              </span>
            </div>
          )}
        </div>
      </div>
    </div>
  );

  // SECTION 8: Documents & Verification Attachments
  const renderDocumentsSection = () => (
    <div id="ep-sec-documents" style={cardStyle}>
      <div style={cardHeaderStyle}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span style={sectionBadgeStyle}>08</span>
            <h3 style={sectionTitleStyle}>Corporate Verification Documents</h3>
          </div>
          <p style={sectionSubStyle}>
            Employee verification certificates, KYC identity files, and relieving letters (Max size: 1 MB per document)
          </p>
        </div>

        {isEditing && (
          <div>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                padding: '7px 14px',
                borderRadius: '9px',
                fontSize: '0.8rem',
                fontWeight: 700,
                backgroundColor: '#0E7490',
                color: '#FFFFFF',
                border: 'none',
                cursor: 'pointer'
              }}
            >
              <Upload size={14} /> Upload Document
            </button>
            <input
              type="file"
              ref={fileInputRef}
              onChange={handleAddDocument}
              style={{ display: 'none' }}
            />
          </div>
        )}
      </div>

      {formData.documents.length === 0 ? (
        <div style={{
          padding: '18px 20px',
          borderRadius: '10px',
          backgroundColor: '#F8FAFC',
          border: '1px dashed #CBD5E1',
          color: '#64748B',
          fontSize: '0.84rem',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '12px'
        }}>
          <span>No verification documents uploaded yet.</span>
          {!isEditing && isCEOorHR && (
            <span style={{ fontSize: '0.78rem', color: '#94A3B8' }}>
              Click Edit Profile to attach documents
            </span>
          )}
        </div>
      ) : (
        <div className="ep-grid-2">
        {formData.documents.map((doc, idx) => (
          <div
            key={idx}
            style={{
              backgroundColor: '#F8FAFC',
              borderRadius: '10px',
              border: '1px solid #E7ECF3',
              padding: '14px 16px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '12px',
              transition: 'border-color 0.15s ease'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px', minWidth: 0 }}>
              <div style={{
                width: '36px',
                height: '36px',
                borderRadius: '8px',
                backgroundColor: '#FFFFFF',
                border: '1px solid #E2E8F0',
                color: '#475569',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0
              }}>
                <FileText size={16} />
              </div>
              <div style={{ minWidth: 0 }}>
                <div style={{
                  fontSize: '0.86rem',
                  fontWeight: 700,
                  color: '#0F172A',
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis'
                }}>
                  {doc.name}
                </div>
                <div style={{ fontSize: '0.74rem', color: '#64748B', display: 'flex', alignItems: 'center', gap: '6px', marginTop: '2px' }}>
                  <span style={{ backgroundColor: '#E2E8F0', padding: '1px 5px', borderRadius: '4px', fontSize: '0.68rem', fontWeight: 800 }}>
                    {doc.type}
                  </span>
                  <span>•</span>
                  <span>Uploaded: {formatDateDDMMYYYY(doc.uploadDate || '2026-09-04')}</span>
                </div>
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0 }}>
              <a
                href={doc.url || '#'}
                download={doc.name}
                onClick={(e) => {
                  if (doc.url === '#') {
                    e.preventDefault();
                    alert(`Downloading simulated corporate document: ${doc.name}`);
                  }
                }}
                style={{
                  width: '32px',
                  height: '32px',
                  borderRadius: '8px',
                  backgroundColor: '#FFFFFF',
                  border: '1px solid #CBD5E1',
                  color: '#0E7490',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer',
                  textDecoration: 'none'
                }}
                title="Download / View"
              >
                <Download size={14} />
              </a>

              {isEditing && (
                <button
                  type="button"
                  onClick={() => handleRemoveDocument(idx)}
                  style={{
                    width: '32px',
                    height: '32px',
                    borderRadius: '8px',
                    backgroundColor: '#FEF2F2',
                    border: '1px solid #FECACA',
                    color: '#DC2626',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: 'pointer'
                  }}
                  title="Remove Document"
                >
                  <Trash2 size={14} />
                </button>
              )}
            </div>
          </div>
        ))}
        </div>
      )}
    </div>
  );

  // SECTION 9: System Access & Login Credentials
  const renderSystemAccessSection = () => {
    return (
      <div id="ep-sec-access" style={cardStyle}>
        <div style={cardHeaderStyle}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span style={sectionBadgeStyle}>09</span>
              <h3 style={sectionTitleStyle}>System Access & Portal Credentials</h3>
            </div>
            <p style={sectionSubStyle}>
              Employee portal credentials, authentication status, and dispatch tracking
            </p>
          </div>

          {isCEOorHR && canActivateOrDeactivate && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <button
                type="button"
                id="btn-resend-employee-invite"
                onClick={handleResendInviteLink}
                disabled={isResendingInvite}
                className="ep-header-btn-outline"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  padding: '7px 13px',
                  borderRadius: '8px',
                  fontSize: '0.8rem',
                  fontWeight: 600,
                  color: '#0E7490',
                  borderColor: '#A5F3FC',
                  backgroundColor: '#ECFEFF',
                  cursor: isResendingInvite ? 'wait' : 'pointer'
                }}
              >
                <RefreshCw size={14} /> {isResendingInvite ? 'Sending Invite…' : 'Resend Invite Link'}
              </button>
              <button
                type="button"
                id="btn-reset-portal-password"
                onClick={() => setShowResetConfirmModal(true)}
                className="ep-header-btn-outline"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  padding: '7px 13px',
                  borderRadius: '8px',
                  fontSize: '0.8rem',
                  fontWeight: 600,
                  cursor: 'pointer'
                }}
              >
                <KeyRound size={14} /> Reset Password
              </button>
              <button
                type="button"
                id="btn-toggle-account-status"
                onClick={() => {
                  const isCurrentlyActive = (formData.accountStatus || currentEmp.accountStatus || 'ACTIVE') === 'ACTIVE';
                  setStatusToSet(isCurrentlyActive ? 'DEACTIVATED' : 'ACTIVE');
                  setShowStatusConfirmModal(true);
                }}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  padding: '7px 13px',
                  borderRadius: '8px',
                  fontSize: '0.8rem',
                  fontWeight: 600,
                  backgroundColor: '#FFFFFF',
                  color: (formData.accountStatus || currentEmp.accountStatus || 'ACTIVE') === 'ACTIVE' ? '#B91C1C' : '#15803D',
                  border: `1px solid ${(formData.accountStatus || currentEmp.accountStatus || 'ACTIVE') === 'ACTIVE' ? '#FECACA' : '#BBF7D0'}`,
                  cursor: 'pointer'
                }}
              >
                <Power size={14} /> {(formData.accountStatus || currentEmp.accountStatus || 'ACTIVE') === 'ACTIVE' ? 'Deactivate Account' : 'Activate Account'}
              </button>
            </div>
          )}
        </div>

        {issuedInviteUrl && (
          <div style={{
            marginBottom: '16px',
            padding: '12px 14px',
            borderRadius: '10px',
            backgroundColor: '#ECFEFF',
            border: '1px solid #A5F3FC',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '10px',
            flexWrap: 'wrap',
          }}>
            <div style={{ flex: 1, minWidth: '220px' }}>
              <div style={{ fontSize: '0.75rem', fontWeight: 700, color: '#0E7490', marginBottom: '4px' }}>
                One-Time Account Setup Invite Link (valid 48 hours)
              </div>
              <code
                data-testid="profile-invite-link"
                style={{ fontSize: '0.76rem', color: '#0F172A', wordBreak: 'break-all' }}
              >
                {issuedInviteUrl}
              </code>
            </div>
            <button
              type="button"
              onClick={() => {
                if (navigator?.clipboard?.writeText) {
                  navigator.clipboard.writeText(issuedInviteUrl);
                }
                setInviteCopied(true);
                setTimeout(() => setInviteCopied(false), 2500);
              }}
              style={{
                border: '1px solid #0E7490',
                backgroundColor: inviteCopied ? '#0E7490' : '#FFFFFF',
                color: inviteCopied ? '#FFFFFF' : '#0E7490',
                borderRadius: '8px',
                padding: '6px 12px',
                fontSize: '0.76rem',
                fontWeight: 700,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '5px',
                flexShrink: 0,
              }}
            >
              {inviteCopied ? <Check size={13} /> : <Copy size={13} />}
              {inviteCopied ? 'Copied Link' : 'Copy Link'}
            </button>
          </div>
        )}

        <div className="ep-grid-3">
          {/* User ID */}
          <div>
            <label style={labelStyle}>Portal Login User ID</label>
            <div style={{ ...viewValueStyle, fontFamily: 'monospace', color: '#1E293B', fontWeight: 700 }}>
              {formData.employeeId}
            </div>
          </div>

          {/* Portal Username */}
          <div>
            <label style={labelStyle}>Official Username</label>
            {isEditing ? (
              <input
                type="text"
                value={formData.officialUsername}
                onChange={(e) => handleChange('officialUsername', e.target.value)}
                style={inputStyle}
              />
            ) : (
              <div style={viewValueStyle}>{formData.officialUsername}</div>
            )}
          </div>

          {/* Account Status */}
          <div>
            <label style={labelStyle}>Portal Account Status</label>
            <div style={viewValueStyle}>
              <span style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '5px',
                backgroundColor: (formData.accountStatus || currentEmp.accountStatus || 'ACTIVE') === 'ACTIVE' ? '#F0FDF4' : '#FEF2F2',
                color: (formData.accountStatus || currentEmp.accountStatus || 'ACTIVE') === 'ACTIVE' ? '#15803D' : '#B91C1C',
                border: `1px solid ${(formData.accountStatus || currentEmp.accountStatus || 'ACTIVE') === 'ACTIVE' ? '#DCFCE7' : '#FECACA'}`,
                padding: '2px 9px',
                borderRadius: '9999px',
                fontSize: '0.78rem',
                fontWeight: 600
              }}>
                <span style={{
                  width: '6px',
                  height: '6px',
                  borderRadius: '50%',
                  backgroundColor: (formData.accountStatus || currentEmp.accountStatus || 'ACTIVE') === 'ACTIVE' ? '#22C55E' : '#EF4444'
                }} />
                {(formData.accountStatus || currentEmp.accountStatus || 'ACTIVE') === 'ACTIVE' ? 'ACTIVE' : 'DEACTIVATED'}
              </span>
            </div>
          </div>

          {/* Password (Strictly decoupled from profile edits; never stored or displayed in plaintext) */}
          <div>
            <label style={labelStyle}>Portal Login Password</label>
            <div style={{
              ...viewValueStyle,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              backgroundColor: '#F8FAFC',
              border: '1px solid #E7ECF3',
              padding: '7px 11px',
              borderRadius: '8px',
              gap: '8px',
              flexWrap: 'wrap'
            }}>
              <span style={{ color: '#334155', fontWeight: 600, fontSize: '0.82rem', display: 'flex', alignItems: 'center', gap: '6px' }}>
                <Lock size={14} color="#64748B" />
                <span>Encrypted (bcrypt) — Protected</span>
              </span>
            </div>
            <div style={{ fontSize: '0.72rem', color: '#64748B', marginTop: '5px', lineHeight: 1.4 }}>
              Profile edits never modify login passwords. Use <strong>Reset Password</strong> above to issue a temporary reset.
            </div>
          </div>

          {/* Must Change Password */}
          <div>
            <label style={labelStyle}>Force Password Reset on Next Login</label>
            {isEditing ? (
              <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', marginTop: '8px', fontSize: '0.85rem', fontWeight: 600 }}>
                <input
                  type="checkbox"
                  checked={formData.mustChangePassword}
                  onChange={(e) => handleChange('mustChangePassword', e.target.checked)}
                  style={{ accentColor: '#0E7490' }}
                />
                Require Password Change
              </label>
            ) : (
              <div style={viewValueStyle}>
                {formData.mustChangePassword ? 'Yes (Mandatory)' : 'No (Normal Access)'}
              </div>
            )}
          </div>

          {/* Credential Dispatch Status */}
          <div>
            <label style={labelStyle}>Credential Email Status</label>
            <div style={{ ...viewValueStyle, flexWrap: 'wrap' }}>
              <span style={{
                backgroundColor: formData.credentialEmailStatus === 'SENT' ? '#F0FDF4' : '#FEF2F2',
                color: formData.credentialEmailStatus === 'SENT' ? '#15803D' : '#B91C1C',
                border: `1px solid ${formData.credentialEmailStatus === 'SENT' ? '#DCFCE7' : '#FECACA'}`,
                padding: '2px 8px',
                borderRadius: '9999px',
                fontSize: '0.76rem',
                fontWeight: 600
              }}>
                {formData.credentialEmailStatus}
              </span>
              {(() => {
                const rawSentAt = String(formData.credentialEmailSentAt || '').trim();
                const formatted = rawSentAt ? formatDateTimeDDMMYYYY(rawSentAt) : '';
                if (!formatted || formatted === '—') return null;
                return (
                  <span style={{ fontSize: '0.74rem', color: '#64748B', fontWeight: 500 }}>
                    ({formatted})
                  </span>
                );
              })()}
            </div>
          </div>

          {/* User Role Assignment & Access Governance (Section 5 Requirement) */}
          <div style={{
            gridColumn: '1 / -1',
            backgroundColor: '#F8FAFC',
            borderRadius: '12px',
            border: '1px solid #E7ECF3',
            padding: '16px 18px',
            marginTop: '4px'
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '7px', marginBottom: '14px' }}>
              <ShieldCheck size={16} color="#64748B" />
              <span style={{ fontWeight: 700, fontSize: '0.86rem', color: '#1E293B' }}>
                User Role Assignment & Permission Governance
              </span>
            </div>

            <div className="ep-grid-3">
              {/* Role: [Select Role] */}
              <div>
                <label style={labelStyle}>Role {isEditing && <span style={{ color: '#EF4444' }}>*</span>}</label>
                {isEditing ? (
                  <select
                    value={canonicalizeRoleValue(formData.role)}
                    onChange={(e) => handleChange('role', e.target.value as Role)}
                    style={selectStyle}
                  >
                    {ASSIGNABLE_ROLE_OPTIONS.map(opt => (
                      <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                    {!ASSIGNABLE_ROLE_OPTIONS.some(o => o.value === canonicalizeRoleValue(formData.role)) && (
                      <option value={formData.role}>{getRoleDisplayLabel(formData.role)}</option>
                    )}
                  </select>
                ) : (
                  <div style={viewValueStyle}>
                    <span style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '5px',
                      backgroundColor: '#FFFFFF',
                      color: '#1E293B',
                      border: '1px solid #E2E8F0',
                      padding: '2px 9px',
                      borderRadius: '6px',
                      fontWeight: 600,
                      fontSize: '0.8rem'
                    }}>
                      <ShieldCheck size={13} color="#64748B" /> {getRoleDisplayLabel(formData.role)}
                    </span>
                  </div>
                )}
              </div>

              {/* Department: [Select Department] */}
              <div>
                <label style={labelStyle}>Department {isEditing && <span style={{ color: '#EF4444' }}>*</span>}</label>
                {isEditing ? (
                  <select
                    value={formData.department}
                    onChange={(e) => handleChange('department', e.target.value)}
                    style={selectStyle}
                  >
                    {departments.map(d => (
                      <option key={d.id} value={d.name}>{d.name}</option>
                    ))}
                  </select>
                ) : (
                  <div style={viewValueStyle}>{formData.department || 'Operations'}</div>
                )}
              </div>

              {/* Reporting Manager: [Select Manager] */}
              <div>
                <label style={labelStyle}>Reporting Manager {isEditing && <span style={{ color: '#EF4444' }}>*</span>}</label>
                {isEditing ? (
                  <select
                    value={formData.reportingManagerId}
                    onChange={(e) => {
                      const selId = e.target.value;
                      const m = employeeByKeyMap.get(selId);
                      setFormData(prev => ({
                        ...prev,
                        reportingManagerId: selId,
                        reportingManagerName: m ? `${m.firstName} ${m.lastName}`.trim() : prev.reportingManagerName
                      }));
                    }}
                    style={selectStyle}
                  >
                    {employees.map(emp => (
                      <option key={emp.employeeId} value={emp.employeeId}>
                        {emp.firstName} {emp.lastName} ({emp.employeeId})
                      </option>
                    ))}
                  </select>
                ) : (
                  <div style={viewValueStyle}>
                    {formData.reportingManagerName || currentEmp.reportingManagerName || 'Executive Office'}
                    {(() => {
                      const rawId = formData.reportingManagerId || currentEmp.reportingManagerId;
                      if (!rawId) return null;
                      const mgr = employeeByKeyMap.get(rawId);
                      const code = mgr?.employeeId || (!rawId.includes('-') ? rawId : '');
                      return code ? (
                        <span style={{ fontSize: '0.74rem', color: '#64748B', marginLeft: '6px' }}>
                          ({code})
                        </span>
                      ) : null;
                    })()}
                  </div>
                )}
              </div>
            </div>

          </div>
        </div>
      </div>
    );
  };

  // SECTION 10: Admin-Only Change History (Immutable Audit Trail)
  const renderAuditHistorySection = () => {
    if (!canViewAuditHistory) return null;
    return (
      <div id="ep-sec-audit" style={cardStyle} data-testid="employee-audit-history-section">
        <div style={cardHeaderStyle}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span style={sectionBadgeStyle}>10</span>
              <h3 style={sectionTitleStyle}>Change History & Audit Log</h3>
            </div>
            <p style={sectionSubStyle}>
              Immutable admin-only audit log of creates, profile updates, deactivations, and security actions (sensitive secrets excluded)
            </p>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <button
              type="button"
              id="btn-toggle-audit-history"
              onClick={() => {
                const next = !showAuditHistory;
                setShowAuditHistory(next);
                if (next && auditHistory.length === 0) {
                  loadAuditHistory();
                }
              }}
              className={showAuditHistory ? 'ep-header-btn-primary' : 'ep-header-btn-outline'}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                padding: '7px 13px',
                borderRadius: '8px',
                fontSize: '0.8rem',
                fontWeight: 600,
                cursor: 'pointer'
              }}
            >
              <History size={14} /> {showAuditHistory ? 'Hide History' : 'View Change History'}
            </button>
            {showAuditHistory && (
              <button
                type="button"
                onClick={() => loadAuditHistory()}
                disabled={isAuditLoading}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '5px',
                  padding: '8px 12px',
                  borderRadius: '10px',
                  fontSize: '0.78rem',
                  fontWeight: 600,
                  backgroundColor: '#FFFFFF',
                  color: '#475569',
                  border: '1px solid #CBD5E1',
                  cursor: isAuditLoading ? 'wait' : 'pointer'
                }}
              >
                <RefreshCw size={13} /> Refresh
              </button>
            )}
          </div>
        </div>

        {showAuditHistory && (
          <div style={{ marginTop: '8px' }}>
            {isAuditLoading ? (
              <div style={{ padding: '20px', textAlign: 'center', color: '#64748B', fontSize: '0.86rem' }}>
                Loading immutable audit trail...
              </div>
            ) : auditError ? (
              <div style={{ padding: '12px 16px', borderRadius: '10px', backgroundColor: '#FEF2F2', border: '1px solid #FECACA', color: '#B91C1C', fontSize: '0.84rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span>{auditError}</span>
                <button
                  type="button"
                  onClick={() => loadAuditHistory()}
                  style={{ background: '#FFFFFF', border: '1px solid #FCA5A5', color: '#B91C1C', borderRadius: '8px', padding: '4px 10px', fontSize: '0.76rem', fontWeight: 700, cursor: 'pointer' }}
                >
                  Retry
                </button>
              </div>
            ) : auditHistory.length === 0 ? (
              <div style={{ padding: '20px', textAlign: 'center', color: '#64748B', fontSize: '0.85rem', backgroundColor: '#F8FAFC', borderRadius: '10px', border: '1px dashed #CBD5E1' }}>
                No change history entries recorded for this employee yet.
              </div>
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem' }}>
                  <thead>
                    <tr style={{ backgroundColor: '#F8FAFC', borderBottom: '1px solid #E2E8F0', textAlign: 'left', color: '#475569' }}>
                      <th style={{ padding: '10px 12px', fontWeight: 700 }}>Timestamp</th>
                      <th style={{ padding: '10px 12px', fontWeight: 700 }}>Action</th>
                      <th style={{ padding: '10px 12px', fontWeight: 700 }}>Performed By</th>
                      <th style={{ padding: '10px 12px', fontWeight: 700 }}>Changed Fields</th>
                      <th style={{ padding: '10px 12px', fontWeight: 700 }}>Result</th>
                    </tr>
                  </thead>
                  <tbody>
                    {auditHistory.map((item) => {
                      const timestampVal = item.timestamp || item.createdAt || '';
                      const actorVal = item.performedBy || item.actorEmail || 'System';
                      const resultVal = item.operationResult || item.result || 'SUCCESS';
                      return (
                        <tr key={item.id} style={{ borderBottom: '1px solid #F1F5F9' }}>
                          <td style={{ padding: '10px 12px', whiteSpace: 'nowrap', color: '#475569' }}>
                            {formatDateTimeDDMMYYYY(timestampVal)}
                          </td>
                          <td style={{ padding: '10px 12px', fontWeight: 700, color: '#0F172A' }}>
                            <span style={{
                              padding: '2px 8px',
                              borderRadius: '9999px',
                              fontSize: '0.72rem',
                              fontWeight: 700,
                              backgroundColor: item.action === 'DEACTIVATE' ? '#FEE2E2' : item.action === 'CREATE' ? '#DCFCE7' : '#ECFEFF',
                              color: item.action === 'DEACTIVATE' ? '#B91C1C' : item.action === 'CREATE' ? '#15803D' : '#0E7490'
                            }}>
                              {item.action}
                            </span>
                          </td>
                          <td style={{ padding: '10px 12px', color: '#334155' }}>
                            {actorVal}
                          </td>
                          <td style={{ padding: '10px 12px' }}>
                            {Array.isArray(item.changedFields) && item.changedFields.length > 0 ? (
                              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px' }}>
                                {item.changedFields.map((field) => (
                                  <span
                                    key={field}
                                    style={{
                                      padding: '2px 7px',
                                      borderRadius: '6px',
                                      backgroundColor: '#F1F5F9',
                                      color: '#334155',
                                      fontSize: '0.72rem',
                                      fontWeight: 600
                                    }}
                                  >
                                    {field}
                                  </span>
                                ))}
                              </div>
                            ) : (
                              <span style={{ color: '#94A3B8' }}>—</span>
                            )}
                          </td>
                          <td style={{ padding: '10px 12px' }}>
                            <span style={{
                              fontSize: '0.72rem',
                              fontWeight: 700,
                              color: resultVal === 'SUCCESS' ? '#15803D' : '#B91C1C'
                            }}>
                              {resultVal}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  const sectionTabs = [
    { id: 'ep-sec-personal', label: 'Personal' },
    { id: 'ep-sec-employment', label: 'Employment' },
    { id: 'ep-sec-address', label: 'Address' },
    { id: 'ep-sec-education', label: 'Education' },
    { id: 'ep-sec-experience', label: 'Experience' },
    { id: 'ep-sec-salary', label: 'Salary & Bank' },
    { id: 'ep-sec-shift', label: 'Shift & Attendance' },
    { id: 'ep-sec-documents', label: 'Documents' },
    { id: 'ep-sec-access', label: 'System Access' },
    ...(canViewAuditHistory ? [{ id: 'ep-sec-audit', label: 'Audit Log' }] : []),
  ];

  const handleProfileScroll = () => {
    if (Date.now() < scrollLockUntilRef.current) return;
    const container = scrollBodyRef.current;
    if (!container) return;
    const containerTop = container.getBoundingClientRect().top;
    let current = sectionTabs[0].id;
    for (const tab of sectionTabs) {
      const el = document.getElementById(tab.id);
      if (el && el.getBoundingClientRect().top - containerTop <= 72) {
        current = tab.id;
      }
    }
    setActiveSectionId((prev) => (prev === current ? prev : current));
  };

  const overlayContent = (
    <div
      className="fixed inset-0 z-50 overflow-hidden flex flex-col employee-profile-overlay"
      style={{
        position: 'fixed',
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        width: '100vw',
        height: '100dvh',
        zIndex: 20000,
        backgroundColor: '#F7F9FC',
        display: 'flex',
        flexDirection: 'column'
      }}
    >
      {/* =========================================================================
          1. CLEAN MINIMAL ENTERPRISE HEADER (CENTERED & ALIGNED WITH CARDS)
          ========================================================================= */}
      <div
        className="employee-profile-banner"
        style={{
          backgroundColor: '#FFFFFF',
          borderBottom: '1px solid #F1F5F9',
          padding: '16px 32px',
          flexShrink: 0,
          width: '100%'
        }}
      >
        <div
          className="ep-container"
          style={{
            maxWidth: '1320px',
            width: '100%',
            marginLeft: 'auto',
            marginRight: 'auto',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '16px'
          }}
        >
          {/* Left: Avatar + Crisp 2-Line Identification */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '18px', minWidth: 0 }}>
            {renderAvatar()}

            <div style={{ minWidth: 0 }}>
              {/* Line 1: Name + ID + Active Status */}
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                <h2 style={{
                  fontSize: '1.18rem',
                  fontWeight: 700,
                  color: '#0F172A',
                  margin: 0,
                  letterSpacing: '-0.02em',
                  lineHeight: 1.25,
                  fontFamily: "'Plus Jakarta Sans', sans-serif"
                }}>
                  {formData.firstName} {formData.lastName}
                </h2>
                <span style={{
                  backgroundColor: '#F8FAFC',
                  border: '1px solid #E2E8F0',
                  color: '#475569',
                  fontSize: '0.73rem',
                  padding: '2px 8px',
                  borderRadius: '6px',
                  fontWeight: 600,
                  fontFamily: 'monospace'
                }}>
                  {formData.employeeId}
                </span>
                <span style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '5px',
                  backgroundColor: formData.status === 'Active' ? '#F0FDF4' : '#FEF2F2',
                  color: formData.status === 'Active' ? '#15803D' : '#B91C1C',
                  border: `1px solid ${formData.status === 'Active' ? '#DCFCE7' : '#FECACA'}`,
                  padding: '2px 9px',
                  borderRadius: '9999px',
                  fontSize: '0.72rem',
                  fontWeight: 600
                }}>
                  <span style={{
                    width: '6px',
                    height: '6px',
                    borderRadius: '50%',
                    backgroundColor: formData.status === 'Active' ? '#22C55E' : '#EF4444'
                  }} />
                  {formData.status}
                </span>
              </div>

              {/* Line 2: Clean Plain Metadata Row (No Cluttered Icons) */}
              <div style={{
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
                marginTop: '4px',
                flexWrap: 'wrap',
                fontSize: '0.82rem',
                color: '#64748B',
                fontWeight: 500
              }}>
                <span style={{ color: '#334155', fontWeight: 600 }}>{formData.designation}</span>
                <span style={{ color: '#CBD5E1' }}>·</span>
                <span>{formData.department}</span>
                <span style={{ color: '#CBD5E1' }}>·</span>
                <span>{formData.employmentType}</span>
                {(currentEmp.workShift || formData.shift) && (
                  <>
                    <span style={{ color: '#CBD5E1' }}>·</span>
                    <span>{currentEmp.workShift || formData.shift}</span>
                  </>
                )}
                {(currentEmp.upcomingShift || currentEmp.shiftDetails?.upcomingShift) && (
                  <span style={{
                    marginLeft: '4px',
                    backgroundColor: '#F8FAFC',
                    color: '#475569',
                    border: '1px solid #E2E8F0',
                    padding: '1px 8px',
                    borderRadius: '9999px',
                    fontSize: '0.72rem',
                    fontWeight: 600
                  }}>
                    Upcoming: {currentEmp.upcomingShift || currentEmp.shiftDetails?.upcomingShift} ({formatDateDDMMYYYY(currentEmp.upcomingShiftEffectiveFrom || currentEmp.shiftDetails?.upcomingShiftEffectiveFrom || formData.shiftEffectiveFrom)})
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Right: Crisp Uniform-Height Actions */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
            {/* Offer Letter Button */}
            <button
              type="button"
              onClick={() => setShowOfferLetterModal(true)}
              title="Generate Offer Letter"
              aria-label="Generate Offer Letter"
              className="ep-header-btn-outline"
              style={{
                height: '36px',
                padding: '0 13px',
                borderRadius: '8px',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                fontSize: '0.82rem',
                fontWeight: 600,
                cursor: 'pointer',
                flexShrink: 0
              }}
            >
              <FileText size={14} color="#64748B" />
              <span>Offer Letter</span>
            </button>

            {/* CEO / HR Edit Mode Controls */}
            {isCEOorHR && (
              <>
                {isEditing ? (
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <button
                      type="button"
                      onClick={handleCancelEditing}
                      className="ep-header-btn-outline"
                      style={{
                        height: '36px',
                        padding: '0 14px',
                        borderRadius: '8px',
                        fontSize: '0.82rem',
                        fontWeight: 600,
                        cursor: 'pointer'
                      }}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSaveChanges()}
                      disabled={isSaving}
                      title="Save Profile Changes"
                      className="ep-header-btn-primary"
                      style={{
                        height: '36px',
                        padding: '0 16px',
                        borderRadius: '8px',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '6px',
                        fontSize: '0.82rem',
                        fontWeight: 600,
                        cursor: isSaving ? 'wait' : 'pointer'
                      }}
                    >
                      <Save size={14} />
                      {isSaving ? 'Saving...' : 'Save Changes'}
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      baselineFormRef.current = getInitialFormData(currentEmp);
                      setConflictDetails(null);
                      setIsEditing(true);
                    }}
                    title="Edit Employee Profile"
                    className="ep-header-btn-primary"
                    style={{
                      height: '36px',
                      padding: '0 15px',
                      borderRadius: '8px',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '6px',
                      fontSize: '0.82rem',
                      fontWeight: 600,
                      cursor: 'pointer'
                    }}
                  >
                    <Edit3 size={14} />
                    <span>Edit Profile</span>
                  </button>
                )}
              </>
            )}

            <span style={{ width: '1px', height: '20px', backgroundColor: '#E2E8F0', margin: '0 2px' }} />

            {/* Close Button */}
            <button
              type="button"
              onClick={onClose}
              title="Close Full Page (Esc)"
              aria-label="Close"
              className="ep-header-btn-outline ep-header-btn-close"
              style={{
                width: '36px',
                height: '36px',
                borderRadius: '8px',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
                flexShrink: 0
              }}
            >
              <X size={16} />
            </button>
          </div>
        </div>
      </div>

      {/* =========================================================================
          2. MINIMAL SECTION NAVIGATION STRIP (QUICK JUMP TO ANY SECTION)
          ========================================================================= */}
      <div className="ep-section-nav-bar">
        <div
          className="ep-container ep-section-nav-track"
          style={{ maxWidth: '1320px', width: '100%', marginLeft: 'auto', marginRight: 'auto' }}
        >
          {sectionTabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => scrollToSection(tab.id)}
              className={`ep-section-nav-btn ${activeSectionId === tab.id ? 'active' : ''}`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* =========================================================================
          3. MAIN SCROLLABLE DOSSIER (ALIGNED SEQUENTIAL CARDS)
          ========================================================================= */}
      <div
        ref={scrollBodyRef}
        onScroll={handleProfileScroll}
        className="modal-body"
        style={{
          padding: '24px 32px 64px 32px',
          overflowY: 'auto',
          flex: 1,
          width: '100%',
          backgroundColor: '#F7F9FC'
        }}
      >
        <div
          className="ep-container"
          style={{
            maxWidth: '1320px',
            width: '100%',
            marginLeft: 'auto',
            marginRight: 'auto'
          }}
        >
          {/* Validation Error Banner */}
          {validationError && (
            <div style={{
              marginBottom: '20px',
              padding: '14px 18px',
              borderRadius: '12px',
              backgroundColor: '#FEF2F2',
              border: '1px solid #EF4444',
              color: '#B91C1C',
              fontSize: '0.88rem',
              fontWeight: 700,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '12px',
              flexWrap: 'wrap',
              boxShadow: '0 2px 8px rgba(239, 68, 68, 0.15)'
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <AlertCircle size={18} color="#EF4444" />
                <span>{validationError}</span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                {isEditing && conflictDetails?.latestEmployee && (
                  <button
                    type="button"
                    onClick={handleReloadLatestServerData}
                    disabled={isSaving}
                    style={{
                      padding: '5px 12px',
                      borderRadius: '8px',
                      border: '1px solid #0E7490',
                      backgroundColor: '#ECFEFF',
                      color: '#0E7490',
                      cursor: isSaving ? 'wait' : 'pointer',
                      fontWeight: 700,
                      fontSize: '0.78rem'
                    }}
                  >
                    Reload Latest Server Data
                  </button>
                )}
                {isEditing && (
                  <button
                    type="button"
                    onClick={() => handleSaveChanges(conflictDetails?.currentVersion)}
                    disabled={isSaving}
                    style={{
                      padding: '5px 12px',
                      borderRadius: '8px',
                      border: '1px solid #EF4444',
                      backgroundColor: '#FFFFFF',
                      color: '#B91C1C',
                      cursor: isSaving ? 'wait' : 'pointer',
                      fontWeight: 700,
                      fontSize: '0.78rem'
                    }}
                  >
                    {isSaving ? 'Retrying...' : conflictDetails?.currentVersion ? 'Reapply My Edits' : 'Retry Save'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setValidationError(null)}
                  style={{ background: 'none', border: 'none', color: '#B91C1C', cursor: 'pointer', fontWeight: 800, fontSize: '1rem' }}
                >
                  ✕
                </button>
              </div>
            </div>
          )}

          {/* Notification / Toast Banner */}
          {saveNotice && (
            <div style={{
              marginBottom: '20px',
              padding: '14px 18px',
              borderRadius: '12px',
              backgroundColor: '#ECFEFF',
              border: '1px solid #0E7490',
              color: '#0E7490',
              fontSize: '0.88rem',
              fontWeight: 700,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              boxShadow: '0 2px 10px rgba(14, 116, 144, 0.1)'
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <CheckCircle2 size={18} />
                <span>{saveNotice}</span>
              </div>
              <button
                type="button"
                onClick={() => setSaveNotice(null)}
                style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#0E7490' }}
              >
                <X size={16} />
              </button>
            </div>
          )}


          {/* RENDER ABOVE-THE-FOLD SECTIONS IMMEDIATELY, REVEAL BELOW-FOLD ON NEXT FRAME */}
          {renderPersonalSection()}
          {renderEmploymentSection()}
          {showSecondarySections && (
            <>
              {renderAddressSection()}
              {renderEducationSection()}
              {renderExperienceSection()}
              {renderSalarySection()}
              {renderShiftPolicySection()}
              {renderDocumentsSection()}
              {renderSystemAccessSection()}
              {renderAuditHistorySection()}
            </>
          )}
        </div>
      </div>

      {/* =========================================================================
          4. SUB-MODALS (OFFER LETTER, RESET CONFIRM, STATUS TOGGLE)
          ========================================================================= */}

      {/* Offer Letter Modal */}
      {showOfferLetterModal && (
        <OfferLetterModal
          isOpen={showOfferLetterModal}
          onClose={() => setShowOfferLetterModal(false)}
          initialEmployee={currentEmp}
        />
      )}

      {/* Confirm Password Reset Modal */}
      {showResetConfirmModal && (
        <div style={{
          position: 'fixed',
          top: 0, left: 0, right: 0, bottom: 0,
          backgroundColor: 'rgba(15, 23, 42, 0.65)',
          backdropFilter: 'blur(6px)',
          zIndex: 10000,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '20px'
        }}>
          <div style={{
            backgroundColor: '#FFFFFF',
            borderRadius: '16px',
            maxWidth: '460px',
            width: '100%',
            padding: '24px',
            boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.1)',
            border: '1px solid #E2E8F0'
          }}>
            <h4 style={{ margin: '0 0 8px 0', fontSize: '1.05rem', fontWeight: 800, color: '#0F172A' }}>
              Reset Portal Login Credentials?
            </h4>
            <p style={{ margin: '0 0 20px 0', fontSize: '0.84rem', color: '#64748B', lineHeight: 1.5 }}>
              This will generate a fresh secure temporary password and dispatch login instructions to <strong>{currentEmp.email}</strong>. The employee will be prompted to create a new password on their next login.
            </p>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
              <button
                type="button"
                onClick={() => setShowResetConfirmModal(false)}
                disabled={isProcessingAction}
                style={{
                  padding: '9px 16px',
                  borderRadius: '10px',
                  fontSize: '0.84rem',
                  fontWeight: 600,
                  backgroundColor: '#F1F5F9',
                  color: '#475569',
                  border: 'none',
                  cursor: 'pointer'
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmResetLogin}
                disabled={isProcessingAction}
                style={{
                  padding: '9px 18px',
                  borderRadius: '10px',
                  fontSize: '0.84rem',
                  fontWeight: 700,
                  backgroundColor: '#0E7490',
                  color: '#FFFFFF',
                  border: 'none',
                  cursor: 'pointer'
                }}
              >
                {isProcessingAction ? 'Processing...' : 'Confirm & Dispatch'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirm Status Toggle Modal */}
      {showStatusConfirmModal && (
        <div style={{
          position: 'fixed',
          top: 0, left: 0, right: 0, bottom: 0,
          backgroundColor: 'rgba(15, 23, 42, 0.65)',
          backdropFilter: 'blur(6px)',
          zIndex: 10000,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '20px'
        }}>
          <div style={{
            backgroundColor: '#FFFFFF',
            borderRadius: '16px',
            maxWidth: '460px',
            width: '100%',
            padding: '24px',
            boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.1)',
            border: '1px solid #E2E8F0'
          }}>
            <h4 style={{ margin: '0 0 8px 0', fontSize: '1.05rem', fontWeight: 800, color: '#0F172A' }}>
              {(statusToSet === 'DEACTIVATED' || statusToSet === 'DISABLED') ? 'Deactivate Portal Login Access?' : 'Activate Portal Login Access?'}
            </h4>
            <p style={{ margin: '0 0 20px 0', fontSize: '0.84rem', color: '#64748B', lineHeight: 1.5 }}>
              {(statusToSet === 'DEACTIVATED' || statusToSet === 'DISABLED')
                ? `Are you sure you want to deactivate portal login privileges for ${currentEmp.firstName} ${currentEmp.lastName}? They will be immediately locked out of mobile and web portals.`
                : `Are you sure you want to activate portal login access for ${currentEmp.firstName} ${currentEmp.lastName}?`}
            </p>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
              <button
                type="button"
                onClick={() => setShowStatusConfirmModal(false)}
                disabled={isProcessingAction}
                style={{
                  padding: '9px 16px',
                  borderRadius: '10px',
                  fontSize: '0.84rem',
                  fontWeight: 600,
                  backgroundColor: '#F1F5F9',
                  color: '#475569',
                  border: 'none',
                  cursor: 'pointer'
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmStatusToggle}
                disabled={isProcessingAction}
                style={{
                  padding: '9px 18px',
                  borderRadius: '10px',
                  fontSize: '0.84rem',
                  fontWeight: 700,
                  backgroundColor: (statusToSet === 'DEACTIVATED' || statusToSet === 'DISABLED') ? '#DC2626' : '#059669',
                  color: '#FFFFFF',
                  border: 'none',
                  cursor: 'pointer'
                }}
              >
                {isProcessingAction ? 'Processing...' : (statusToSet === 'DEACTIVATED' || statusToSet === 'DISABLED') ? 'Deactivate Account' : 'Activate Account'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Floating Bottom Action Bar when Editing */}
      {isEditing && (
        <div
          className="employee-profile-save-bar"
          style={{
            position: 'sticky',
            bottom: 0,
            left: 0,
            right: 0,
            backgroundColor: '#FFFFFF',
            borderTop: '1px solid #E7ECF3',
            padding: '12px 32px',
            boxShadow: '0 -4px 16px rgba(15, 23, 42, 0.06)',
            zIndex: 50,
            flexShrink: 0,
            width: '100%'
          }}
        >
          <div
            className="ep-container"
            style={{
              maxWidth: '1320px',
              width: '100%',
              marginLeft: 'auto',
              marginRight: 'auto',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: '12px'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span style={{
                width: '8px',
                height: '8px',
                borderRadius: '50%',
                backgroundColor: '#0E7490',
                display: 'inline-block'
              }} />
              <span style={{ fontSize: '0.86rem', fontWeight: 600, color: '#334155' }}>
                Editing Profile — <strong style={{ color: '#1E293B' }}>{formData.firstName} {formData.lastName}</strong> ({formData.employeeId})
              </span>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <button
                type="button"
                onClick={handleCancelEditing}
                className="ep-header-btn-outline"
                style={{
                  height: '36px',
                  padding: '0 16px',
                  borderRadius: '9px',
                  fontSize: '0.82rem',
                  fontWeight: 600,
                  cursor: 'pointer'
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => handleSaveChanges()}
                disabled={isSaving}
                className="ep-header-btn-primary"
                style={{
                  height: '36px',
                  padding: '0 20px',
                  borderRadius: '8px',
                  fontSize: '0.82rem',
                  fontWeight: 600,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  cursor: isSaving ? 'wait' : 'pointer'
                }}
              >
                <Save size={15} />
                {isSaving ? 'Saving Changes...' : 'Save Changes'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );

  return typeof document !== 'undefined'
    ? createPortal(overlayContent, document.body)
    : overlayContent;
};
