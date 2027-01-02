import React, { useState, useMemo } from 'react';
import { useHRMS } from '../../context/HRMSContext';
import { MasterLeavePolicy, LeaveTypeConfig } from '../../types/settings';
import { SandwichCondition } from '../../types/sandwichLeave';
import { isCeoRole, isHrRole, isCeoOrHrRole } from '../../utils/roleAccess';
import { getTodayKolkata } from '../../utils/requestValidation';
import {
  CalendarDays,
  Plus,
  Edit3,
  Archive,
  CheckCircle2,
  RotateCcw,
  Trash2,
  Sliders,
  Check,
  X,
  Users,
  RefreshCw,
  Coins,
  Building2,
  UserCheck,
  Briefcase,
  Lock
} from 'lucide-react';

export const LeaveManagementSettings: React.FC = () => {
  const {
    masterLeavePolicies,
    addMasterLeavePolicy,
    updateMasterLeavePolicy,
    archiveMasterLeavePolicy,
    toggleMasterLeavePolicyStatus,
    deleteMasterLeavePolicy,
    resetMasterLeavePoliciesToDefault,
    sandwichPolicies,
    updateSandwichPolicy,
    createSandwichPolicy,
    employees,
    departments,
    currentUser,
    orgStructure,
    employmentTypes
  } = useHRMS();

  const isCEO = isCeoRole(currentUser);
  const isHR = isHrRole(currentUser);
  const isPrivileged = isCeoOrHrRole(currentUser);

  const [activeSubTab, setActiveSubTab] = useState<'policies' | 'sandwich'>('policies');
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingPolicy, setEditingPolicy] = useState<MasterLeavePolicy | null>(null);
  const [staffSearch, setStaffSearch] = useState('');

  // Organization Departments derived from departments and employees
  const allDepartmentNames = useMemo(() => {
    const set = new Set<string>();
    (departments || []).forEach(d => {
      const name = typeof d === 'string' ? d : (d as any).name;
      if (name) set.add(name);
    });
    (employees || []).forEach(e => {
      if (e.department) set.add(e.department);
    });
    if (set.size === 0) {
      ['Engineering', 'Human Resources', 'Sales', 'Marketing', 'Finance', 'Operations', 'General'].forEach(d => set.add(d));
    }
    return Array.from(set).sort();
  }, [departments, employees]);

  // Dynamic Employment Types derived from Organization Structure and DB
  const availableEmploymentTypes = useMemo(() => {
    const orgTypes = Array.isArray(orgStructure?.employmentTypes) ? orgStructure.employmentTypes : [];
    const dbTypes = Array.isArray(employmentTypes) ? employmentTypes.filter(t => t.status !== 'Inactive').map(t => t.name) : [];
    const empTypes = Array.isArray(employees) ? employees.map(e => (e as any).employmentType).filter(Boolean) : [];

    const combined = [...orgTypes, ...dbTypes, ...empTypes]
      .map(t => (typeof t === 'string' ? t.trim() : ''))
      .filter(Boolean);

    const uniqueMap = new Map<string, string>();
    combined.forEach(t => {
      const lower = t.toLowerCase();
      if (!uniqueMap.has(lower)) {
        uniqueMap.set(lower, t);
      }
    });

    const result = Array.from(uniqueMap.values());
    if (result.length === 0) {
      return ['Full Time', 'Intern', 'Contract', 'Probation'];
    }
    return result;
  }, [orgStructure?.employmentTypes, employmentTypes, employees]);

  const defaultEffectiveDate = `${getTodayKolkata().slice(0, 4)}-01-01`;

  const [form, setForm] = useState<{
    policyName: string;
    effectiveDate: string;
    frequency: 'MONTH' | 'YEAR';
    quotaDays: number;
    leaveType: string;
    customLeaveType: string;
    isPaid: boolean;
    applicableScope: 'ALL' | 'DEPARTMENT' | 'EMPLOYMENT_TYPE' | 'GENDER' | 'CUSTOM_EMPLOYEES';
    selectedDepartments: string[];
    employmentType: string;
    gender: 'ALL' | 'Male' | 'Female';
    selectedEmployeeIds: string[];
    allowCarryForward: boolean;
    maxCarryForwardDays: number;
    carryForwardExpiryMonths: number;
    allowEncashment: boolean;
    maxEncashableDays: number;
    minBalanceForEncashment: number;
    encashmentCalculationBase: 'BASIC' | 'GROSS';
  }>({
    policyName: '',
    effectiveDate: defaultEffectiveDate,
    frequency: 'MONTH',
    quotaDays: 1,
    leaveType: 'Casual Leave (CL)',
    customLeaveType: '',
    isPaid: true,
    applicableScope: 'ALL',
    selectedDepartments: [],
    employmentType: 'ALL',
    gender: 'ALL',
    selectedEmployeeIds: [],
    allowCarryForward: false,
    maxCarryForwardDays: 5,
    carryForwardExpiryMonths: 12,
    allowEncashment: false,
    maxEncashableDays: 10,
    minBalanceForEncashment: 5,
    encashmentCalculationBase: 'BASIC'
  });

  const openAddModal = () => {
    setEditingPolicy(null);
    setStaffSearch('');
    setForm({
      policyName: 'Casual Leave Policy',
      effectiveDate: `${getTodayKolkata().slice(0, 4)}-01-01`,
      frequency: 'MONTH',
      quotaDays: 1,
      leaveType: 'Casual Leave (CL)',
      customLeaveType: '',
      isPaid: true,
      applicableScope: 'ALL',
      selectedDepartments: [],
      employmentType: 'ALL',
      gender: 'ALL',
      selectedEmployeeIds: [],
      allowCarryForward: false,
      maxCarryForwardDays: 5,
      carryForwardExpiryMonths: 12,
      allowEncashment: false,
      maxEncashableDays: 10,
      minBalanceForEncashment: 5,
      encashmentCalculationBase: 'BASIC'
    });
    setIsModalOpen(true);
  };

  const openEditModal = (p: MasterLeavePolicy) => {
    setEditingPolicy(p);
    setStaffSearch('');
    const firstType = p.leaveTypes?.[0];
    const leaveTypeName = firstType?.name || 'Casual Leave (CL)';
    const isPaid = firstType !== undefined ? firstType.isPaid : true;

    const standardTypes = [
      'Casual Leave (CL)',
      'Sick Leave (SL)',
      'Earned Leave (EL)',
      'Privilege Leave (PL)',
      'Compensatory Off (Comp-Off)',
      'Maternity Leave',
      'Paternity Leave',
      'Bereavement Leave',
      'Loss of Pay (LOP)'
    ];

    const matchedStandard = standardTypes.find(
      t =>
        t.toLowerCase() === leaveTypeName.toLowerCase() ||
        t.toLowerCase().startsWith(leaveTypeName.toLowerCase()) ||
        leaveTypeName.toLowerCase().startsWith(t.split(' ')[0].toLowerCase())
    );

    let frequency: 'MONTH' | 'YEAR' = 'YEAR';
    let quotaDays = firstType?.quotaPerYear ?? 1;

    const rawMonthly = Number(p.monthlyFreeUnpaidLeaves || 0);
    const rawYearly = Number(firstType?.quotaPerYear || 0);
    if (rawMonthly > 0 && rawYearly >= rawMonthly * 12) {
      frequency = 'MONTH';
      quotaDays = rawMonthly;
    } else if (rawYearly > 0 && rawYearly % 12 === 0 && rawYearly <= 24) {
      frequency = 'MONTH';
      quotaDays = rawYearly / 12;
    } else {
      frequency = 'YEAR';
      quotaDays = rawYearly || rawMonthly || 1;
    }

    const isEmpScope = Array.isArray(p.applicableEmployees) && p.applicableEmployees.length > 0;
    const isDeptScope = Array.isArray(p.applicableDepartments) && p.applicableDepartments.length > 0;
    const isGenderScope = Boolean(p.applicableGender && p.applicableGender !== 'ALL');
    const isEmploymentScope = Boolean(p.applicableEmploymentType && p.applicableEmploymentType !== 'ALL');

    const applicableScope = isEmpScope
      ? 'CUSTOM_EMPLOYEES'
      : isDeptScope
      ? 'DEPARTMENT'
      : isGenderScope
      ? 'GENDER'
      : isEmploymentScope
      ? 'EMPLOYMENT_TYPE'
      : 'ALL';

    setForm({
      policyName: p.policyName,
      effectiveDate: p.effectiveDate || `${getTodayKolkata().slice(0, 4)}-01-01`,
      frequency,
      quotaDays,
      leaveType: matchedStandard || (leaveTypeName ? 'CUSTOM' : 'Casual Leave (CL)'),
      customLeaveType: matchedStandard ? '' : leaveTypeName,
      isPaid,
      applicableScope,
      selectedDepartments: Array.isArray(p.applicableDepartments) ? p.applicableDepartments : [],
      employmentType: (p.applicableEmploymentType as any) || 'ALL',
      gender: p.applicableGender || 'ALL',
      selectedEmployeeIds: Array.isArray(p.applicableEmployees) ? p.applicableEmployees : [],
      allowCarryForward: Boolean(p.allowCarryForward),
      maxCarryForwardDays: p.maxCarryForwardDays ?? 5,
      carryForwardExpiryMonths: p.carryForwardExpiryMonths ?? 12,
      allowEncashment: Boolean(p.allowEncashment),
      maxEncashableDays: p.maxEncashableDays ?? 10,
      minBalanceForEncashment: p.minBalanceForEncashment ?? 5,
      encashmentCalculationBase: p.encashmentCalculationBase || 'BASIC'
    });
    setIsModalOpen(true);
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.policyName.trim()) return;

    const finalLeaveTypeName = (form.leaveType === 'CUSTOM' ? form.customLeaveType : form.leaveType).trim() || 'Casual Leave';
    const numericQuota = Math.max(0, Number(form.quotaDays) || 0);
    const quotaPerYear = form.frequency === 'MONTH' ? numericQuota * 12 : numericQuota;
    // Only record monthlyFreeUnpaidLeaves when the policy is explicitly configured Per Month
    const monthlyDays = form.frequency === 'MONTH' ? numericQuota : 0;

    const leaveTypes: LeaveTypeConfig[] = [
      {
        id: editingPolicy?.leaveTypes?.[0]?.id || `lt-${Date.now()}`,
        name: finalLeaveTypeName,
        isPaid: form.isPaid,
        quotaPerYear,
        description: `${finalLeaveTypeName} (${form.isPaid ? 'Paid' : 'Unpaid'}) — ${numericQuota} day(s) per ${form.frequency === 'MONTH' ? 'month' : 'year'}`,
        color: form.isPaid ? '#0E7490' : '#EF4444'
      }
    ];

    if (form.isPaid) {
      leaveTypes.push({
        id: editingPolicy?.leaveTypes?.[1]?.id || `lt-ul-${Date.now()}`,
        name: 'Unpaid Leave (LWP)',
        isPaid: false,
        quotaPerYear: 12,
        description: 'Loss of pay leave beyond paid quota',
        color: '#EF4444'
      });
    }

    let applicableEmployees: 'ALL' | string[] = 'ALL';
    let applicableDepartments: 'ALL' | string[] = 'ALL';
    let applicableEmploymentType: 'ALL' | string = 'ALL';
    let applicableGender: 'ALL' | 'Male' | 'Female' = 'ALL';

    if (form.applicableScope === 'DEPARTMENT' && form.selectedDepartments.length > 0) {
      applicableDepartments = form.selectedDepartments;
    } else if (form.applicableScope === 'CUSTOM_EMPLOYEES' && form.selectedEmployeeIds.length > 0) {
      applicableEmployees = form.selectedEmployeeIds;
    } else if (form.applicableScope === 'EMPLOYMENT_TYPE') {
      applicableEmploymentType = form.employmentType;
    } else if (form.applicableScope === 'GENDER') {
      applicableGender = form.gender;
    }

    let description = `${finalLeaveTypeName}: ${numericQuota} day${numericQuota === 1 ? '' : 's'} per ${form.frequency === 'MONTH' ? 'month' : 'year'} (${form.isPaid ? 'Paid' : 'Unpaid'}).`;
    if (form.allowCarryForward) {
      description += ` Carry forward up to ${form.maxCarryForwardDays}d.`;
    }
    if (form.allowEncashment) {
      description += ` Encashable up to ${form.maxEncashableDays}d.`;
    }

    const payload = {
      policyName: form.policyName.trim(),
      description,
      applicableEmployees,
      applicableDepartments,
      applicableBranches: 'ALL' as const,
      applicableEmploymentType,
      applicableGender,
      effectiveDate: form.effectiveDate || editingPolicy?.effectiveDate || `${getTodayKolkata().slice(0, 4)}-01-01`,
      status: editingPolicy?.status === 'Archived' ? ('Inactive' as const) : (editingPolicy?.status || ('Active' as const)),
      leaveTypes,
      allowCarryForward: form.allowCarryForward,
      maxCarryForwardDays: form.allowCarryForward ? Number(form.maxCarryForwardDays) : 0,
      carryForwardExpiryMonths: form.allowCarryForward ? Number(form.carryForwardExpiryMonths) : 12,
      allowEncashment: form.allowEncashment,
      maxEncashableDays: form.allowEncashment ? Number(form.maxEncashableDays) : 0,
      minBalanceForEncashment: form.allowEncashment ? Number(form.minBalanceForEncashment) : 0,
      encashmentCalculationBase: form.encashmentCalculationBase,
      monthlyFreeUnpaidLeaves: form.isPaid ? monthlyDays : 0,
      deductionRuleType: editingPolicy?.deductionRuleType || ('DAILY_SALARY' as const),
      fixedDeductionAmount: editingPolicy?.fixedDeductionAmount || 1000,
      dailySalaryMultiplier: editingPolicy?.dailySalaryMultiplier || 1,
      percentageOfDailySalary: editingPolicy?.percentageOfDailySalary || 100,
      customFormula: editingPolicy?.customFormula || '(DAILY_SALARY * UNPAID_DAYS)',
      approvalFlow: editingPolicy?.approvalFlow || ('EMPLOYEE_HR' as const),
      deductionVisibility: editingPolicy?.deductionVisibility || ('GENERIC' as const),
      genericCategoryLabel: editingPolicy?.genericCategoryLabel || 'OTHERS'
    };

    if (editingPolicy) {
      updateMasterLeavePolicy(editingPolicy.id, payload);
    } else {
      addMasterLeavePolicy(payload);
    }
    setIsModalOpen(false);
  };

  // Sandwich Rule State & Handlers
  const [sandwichFeedback, setSandwichFeedback] = useState<string | null>(null);

  const showSandwichFeedback = (msg: string) => {
    setSandwichFeedback(msg);
    setTimeout(() => setSandwichFeedback(null), 3000);
  };

  const isSandwichEnabled =
    sandwichPolicies.length > 0
      ? sandwichPolicies.some(p => p.sandwichRuleEnabled && p.status === 'Active')
      : false;

  const countWeeklyOff =
    sandwichPolicies.length > 0 ? sandwichPolicies.some(p => p.countWeeklyOffAsLeave) : true;

  const countPublicHoliday =
    sandwichPolicies.length > 0 ? sandwichPolicies.some(p => p.countPublicHolidayAsLeave) : true;

  const currentCondition = sandwichPolicies[0]?.sandwichCondition || 'BOTH_SIDES_MANDATORY';

  const ALL_STANDARD_SANDWICH_LEAVE_TYPES = [
    'Casual Leave',
    'Casual Leave (CL)',
    'Sick Leave',
    'Sick Leave (SL)',
    'Earned Leave',
    'Earned Leave (EL)',
    'Privilege Leave',
    'Compensatory Off',
    'Loss of Pay (LOP)',
    'Unpaid Leave'
  ];

  const handleToggleGlobalSandwich = (nextState?: boolean) => {
    const newState = typeof nextState === 'boolean' ? nextState : !isSandwichEnabled;
    if (sandwichPolicies.length === 0) {
      createSandwichPolicy({
        policyName: 'Corporate Sandwich Leave Policy',
        description: 'Enforces sandwich rule on leaves bounded by weekly offs or holidays.',
        applicableLeaveTypes: ALL_STANDARD_SANDWICH_LEAVE_TYPES,
        applicableEmployees: 'ALL',
        applicableDepartments: 'ALL',
        applicableDesignations: 'ALL',
        applicableBranches: 'ALL',
        effectiveFrom: '2026-01-01',
        status: newState ? 'Active' : 'Inactive',
        sandwichRuleEnabled: newState,
        countWeeklyOffAsLeave: true,
        countPublicHolidayAsLeave: true,
        sandwichCondition: 'BOTH_SIDES_MANDATORY',
        payType: 'SAME_AS_APPLIED_LEAVE'
      });
    } else {
      sandwichPolicies.forEach(p => {
        updateSandwichPolicy(
          p.id,
          {
            sandwichRuleEnabled: newState,
            status: newState ? 'Active' : 'Inactive'
          },
          newState ? 'Enabled sandwich leave rule via Settings' : 'Disabled sandwich leave rule via Settings'
        );
      });
    }
    showSandwichFeedback(newState ? 'Sandwich Leave Rule enabled.' : 'Sandwich Leave Rule turned off.');
  };

  const handleToggleWeeklyOff = (nextVal?: boolean) => {
    const val = typeof nextVal === 'boolean' ? nextVal : !countWeeklyOff;
    if (sandwichPolicies.length === 0) {
      createSandwichPolicy({
        policyName: 'Corporate Sandwich Leave Policy',
        description: 'Enforces sandwich rule on leaves bounded by weekly offs or holidays.',
        applicableLeaveTypes: ALL_STANDARD_SANDWICH_LEAVE_TYPES,
        applicableEmployees: 'ALL',
        applicableDepartments: 'ALL',
        applicableDesignations: 'ALL',
        applicableBranches: 'ALL',
        effectiveFrom: '2026-01-01',
        status: 'Active',
        sandwichRuleEnabled: true,
        countWeeklyOffAsLeave: val,
        countPublicHolidayAsLeave: true,
        sandwichCondition: 'BOTH_SIDES_MANDATORY',
        payType: 'SAME_AS_APPLIED_LEAVE'
      });
    } else {
      sandwichPolicies.forEach(p => {
        updateSandwichPolicy(p.id, { countWeeklyOffAsLeave: val });
      });
    }
    showSandwichFeedback(val ? 'Intervening weekly offs enabled.' : 'Intervening weekly offs excluded.');
  };

  const handleTogglePublicHoliday = (nextVal?: boolean) => {
    const val = typeof nextVal === 'boolean' ? nextVal : !countPublicHoliday;
    if (sandwichPolicies.length === 0) {
      createSandwichPolicy({
        policyName: 'Corporate Sandwich Leave Policy',
        description: 'Enforces sandwich rule on leaves bounded by weekly offs or holidays.',
        applicableLeaveTypes: ALL_STANDARD_SANDWICH_LEAVE_TYPES,
        applicableEmployees: 'ALL',
        applicableDepartments: 'ALL',
        applicableDesignations: 'ALL',
        applicableBranches: 'ALL',
        effectiveFrom: '2026-01-01',
        status: 'Active',
        sandwichRuleEnabled: true,
        countWeeklyOffAsLeave: true,
        countPublicHolidayAsLeave: val,
        sandwichCondition: 'BOTH_SIDES_MANDATORY',
        payType: 'SAME_AS_APPLIED_LEAVE'
      });
    } else {
      sandwichPolicies.forEach(p => {
        updateSandwichPolicy(p.id, { countPublicHolidayAsLeave: val });
      });
    }
    showSandwichFeedback(val ? 'Intervening public holidays enabled.' : 'Intervening public holidays excluded.');
  };

  const handleConditionChange = (condition: SandwichCondition) => {
    if (sandwichPolicies.length === 0) {
      createSandwichPolicy({
        policyName: 'Corporate Sandwich Leave Policy',
        description: 'Enforces sandwich rule on leaves bounded by weekly offs or holidays.',
        applicableLeaveTypes: ALL_STANDARD_SANDWICH_LEAVE_TYPES,
        applicableEmployees: 'ALL',
        applicableDepartments: 'ALL',
        applicableDesignations: 'ALL',
        applicableBranches: 'ALL',
        effectiveFrom: '2026-01-01',
        status: 'Active',
        sandwichRuleEnabled: true,
        countWeeklyOffAsLeave: true,
        countPublicHolidayAsLeave: true,
        sandwichCondition: condition,
        payType: 'SAME_AS_APPLIED_LEAVE'
      });
    } else {
      sandwichPolicies.forEach(p => {
        updateSandwichPolicy(p.id, { sandwichCondition: condition });
      });
    }
    showSandwichFeedback('Trigger condition updated.');
  };

  const filteredModalEmployees = useMemo(() => {
    const q = staffSearch.trim().toLowerCase();
    if (!q) return employees;
    return employees.filter(
      e =>
        `${e.firstName} ${e.lastName}`.toLowerCase().includes(q) ||
        String(e.employeeId || '').toLowerCase().includes(q) ||
        String(e.department || '').toLowerCase().includes(q)
    );
  }, [employees, staffSearch]);

  const activeLeaveTypePreview = (form.leaveType === 'CUSTOM' ? form.customLeaveType : form.leaveType).trim() || 'Leave';
  const liveEntitlementSummary =
    form.frequency === 'MONTH'
      ? `${form.quotaDays}d/month (${form.quotaDays * 12}d/yr)`
      : `${form.quotaDays}d/year`;

  return (
    <div className="lm-root">
      {/* Clean Single-Row Toolbar */}
      <div className="lm-toolbar">
        <div className="lm-segmented" role="tablist" aria-label="Leave Management Sections">
          <button
            type="button"
            role="tab"
            aria-selected={activeSubTab === 'policies'}
            onClick={() => setActiveSubTab('policies')}
            className={`lm-seg-btn ${activeSubTab === 'policies' ? 'is-active' : ''}`}
          >
            <CalendarDays size={15} />
            <span>Leave Policies</span>
            <span className="lm-seg-count">{masterLeavePolicies.length}</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeSubTab === 'sandwich'}
            onClick={() => setActiveSubTab('sandwich')}
            className={`lm-seg-btn ${activeSubTab === 'sandwich' ? 'is-active' : ''}`}
          >
            <Sliders size={15} />
            <span>Sandwich Rule</span>
            <span className={`lm-seg-pill ${isSandwichEnabled ? 'is-on' : ''}`}>
              {isSandwichEnabled ? 'ON' : 'OFF'}
            </span>
          </button>
        </div>

        {activeSubTab === 'policies' && isPrivileged && (
          <div className="lm-toolbar-actions">
            <button
              type="button"
              onClick={() => {
                if (
                  window.confirm(
                    'Reset leave policies to standard Company defaults (Confirmed 1 Day/Month Paid & Provisional 1 Paid/3 Months)?'
                  )
                ) {
                  resetMasterLeavePoliciesToDefault();
                }
              }}
              className="lm-btn-ghost"
              title="Reset to Company Defaults"
            >
              <RotateCcw size={14} />
              <span>Reset Defaults</span>
            </button>

            <button type="button" onClick={openAddModal} className="lm-btn-primary">
              <Plus size={15} strokeWidth={2.3} />
              <span>Add Policy</span>
            </button>
          </div>
        )}
      </div>

      {/* TAB 1: SANDWICH LEAVE RULE */}
      {activeSubTab === 'sandwich' ? (
        <div className="lm-sandwich-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
            <div>
              <h3 style={{ margin: 0, fontSize: '1rem', fontWeight: 700, color: '#1E293B' }}>
                Sandwich Leave Rule
              </h3>
              <p style={{ margin: '3px 0 0', fontSize: '0.8rem', color: '#64748B' }}>
                Control whether weekends and holidays between two leave days count as leave.
              </p>
            </div>

            {sandwichFeedback && (
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  padding: '5px 12px',
                  borderRadius: '9999px',
                  backgroundColor: '#ECFEFF',
                  border: '1px solid #A5F3FC',
                  color: '#0E7490',
                  fontSize: '0.76rem',
                  fontWeight: 600
                }}
              >
                <CheckCircle2 size={14} />
                <span>{sandwichFeedback}</span>
              </span>
            )}
          </div>

          {/* Master ON/OFF Card */}
          <div className={`lm-sandwich-master ${isSandwichEnabled ? 'is-on' : ''}`}>
            <div>
              <div style={{ fontSize: '0.9rem', fontWeight: 700, color: '#0F172A' }}>
                Enforce Sandwich Leave Rule
              </div>
              <div style={{ fontSize: '0.78rem', color: '#64748B', marginTop: '2px' }}>
                Automatically count intervening weekly offs and holidays when bounded by leave days.
              </div>
            </div>
            <label className="lm-switch-wrap" aria-label="Toggle Sandwich Leave Rule">
              <input
                type="checkbox"
                checked={isSandwichEnabled}
                onChange={e => handleToggleGlobalSandwich(e.target.checked)}
                style={{ position: 'absolute', opacity: 0, width: 0, height: 0 }}
              />
              <span className={`lm-switch-track ${isSandwichEnabled ? 'is-on' : ''}`}>
                <span className="lm-switch-thumb" />
              </span>
              <span className="lm-switch-label" style={{ minWidth: '28px', color: isSandwichEnabled ? '#0E7490' : '#64748B' }}>
                {isSandwichEnabled ? 'ON' : 'OFF'}
              </span>
            </label>
          </div>

          {/* Preference Rows */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <div className={`lm-pref-row ${!isSandwichEnabled ? 'is-disabled' : ''}`}>
              <div>
                <div style={{ fontSize: '0.86rem', fontWeight: 600, color: '#1E293B' }}>
                  Count Intervening Weekly Offs
                </div>
                <div style={{ fontSize: '0.76rem', color: '#64748B', marginTop: '2px' }}>
                  Include Saturday / Sunday rest days falling between leave dates.
                </div>
              </div>
              <label className={`lm-switch-wrap ${!isSandwichEnabled ? 'is-disabled' : ''}`} aria-label="Count Intervening Weekly Offs">
                <input
                  type="checkbox"
                  checked={countWeeklyOff}
                  disabled={!isSandwichEnabled}
                  onChange={e => handleToggleWeeklyOff(e.target.checked)}
                  style={{ position: 'absolute', opacity: 0, width: 0, height: 0 }}
                />
                <span className={`lm-switch-track ${countWeeklyOff ? 'is-on' : ''}`}>
                  <span className="lm-switch-thumb" />
                </span>
              </label>
            </div>

            <div className={`lm-pref-row ${!isSandwichEnabled ? 'is-disabled' : ''}`}>
              <div>
                <div style={{ fontSize: '0.86rem', fontWeight: 600, color: '#1E293B' }}>
                  Count Intervening Public Holidays
                </div>
                <div style={{ fontSize: '0.76rem', color: '#64748B', marginTop: '2px' }}>
                  Include company or public holidays falling between leave dates.
                </div>
              </div>
              <label className={`lm-switch-wrap ${!isSandwichEnabled ? 'is-disabled' : ''}`} aria-label="Count Intervening Public Holidays">
                <input
                  type="checkbox"
                  checked={countPublicHoliday}
                  disabled={!isSandwichEnabled}
                  onChange={e => handleTogglePublicHoliday(e.target.checked)}
                  style={{ position: 'absolute', opacity: 0, width: 0, height: 0 }}
                />
                <span className={`lm-switch-track ${countPublicHoliday ? 'is-on' : ''}`}>
                  <span className="lm-switch-thumb" />
                </span>
              </label>
            </div>

            <div className={`lm-pref-row ${!isSandwichEnabled ? 'is-disabled' : ''}`} style={{ flexWrap: 'wrap' }}>
              <div>
                <div style={{ fontSize: '0.86rem', fontWeight: 600, color: '#1E293B' }}>
                  Trigger Condition
                </div>
                <div style={{ fontSize: '0.76rem', color: '#64748B', marginTop: '2px' }}>
                  Standard mode requires leave on both sides (e.g. Friday and Monday).
                </div>
              </div>
              <div className="lm-segmented">
                <button
                  type="button"
                  disabled={!isSandwichEnabled}
                  onClick={() => handleConditionChange('BOTH_SIDES_MANDATORY')}
                  className={`lm-seg-btn ${currentCondition === 'BOTH_SIDES_MANDATORY' ? 'is-active' : ''}`}
                  style={{ height: '30px', padding: '0 11px', fontSize: '0.76rem' }}
                >
                  Both Sides
                </button>
                <button
                  type="button"
                  disabled={!isSandwichEnabled}
                  onClick={() => handleConditionChange('LEAVE_ONLY_BEFORE')}
                  className={`lm-seg-btn ${currentCondition !== 'BOTH_SIDES_MANDATORY' ? 'is-active' : ''}`}
                  style={{ height: '30px', padding: '0 11px', fontSize: '0.76rem' }}
                >
                  Either Side
                </button>
              </div>
            </div>
          </div>

          {/* Visual Example Strip */}
          <div className="lm-example-strip">
            <div className="lm-example-days">
              <span style={{ fontSize: '0.75rem', fontWeight: 600, color: '#64748B', marginRight: '4px' }}>Example:</span>
              <span className="lm-day-chip is-leave">Fri • Leave</span>
              <span className={`lm-day-chip ${isSandwichEnabled && countWeeklyOff ? 'is-sandwiched' : ''}`}>
                Sat • {isSandwichEnabled && countWeeklyOff ? 'Counted' : 'Off'}
              </span>
              <span className={`lm-day-chip ${isSandwichEnabled && countWeeklyOff ? 'is-sandwiched' : ''}`}>
                Sun • {isSandwichEnabled && countWeeklyOff ? 'Counted' : 'Off'}
              </span>
              <span className="lm-day-chip is-leave">Mon • Leave</span>
            </div>
            <span style={{ fontSize: '0.78rem', fontWeight: 700, color: isSandwichEnabled && countWeeklyOff ? '#B45309' : '#0E7490' }}>
              Total: {isSandwichEnabled && countWeeklyOff ? '4 Leave Days' : '2 Leave Days'}
            </span>
          </div>
        </div>
      ) : (
        /* TAB 2: LEAVE POLICIES GRID */
        <div className="lm-grid">
          {masterLeavePolicies.length === 0 ? (
            <div
              style={{
                gridColumn: '1 / -1',
                backgroundColor: '#FFFFFF',
                borderRadius: '16px',
                border: '1.5px dashed #CBD5E1',
                padding: '44px 24px',
                textAlign: 'center',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: '10px'
              }}
            >
              <div className="lm-icon-box" style={{ width: '48px', height: '48px', borderRadius: '14px' }}>
                <CalendarDays size={22} />
              </div>
              <div style={{ fontWeight: 700, fontSize: '1rem', color: '#1E293B' }}>No Leave Policies Configured</div>
              <div style={{ color: '#64748B', fontSize: '0.84rem', maxWidth: '400px', lineHeight: 1.5 }}>
                Click <strong>+ Add Policy</strong> above to set up leave quotas, eligibility, and carry-forward rules.
              </div>
            </div>
          ) : (
            masterLeavePolicies.map(policy => {
              const isActive = policy.status === 'Active';
              const isArchived = policy.status === 'Archived';
              const mainType = (policy.leaveTypes || [])[0];
              const isPaid = mainType !== undefined ? mainType.isPaid : true;

              // Accurate quota display (prevents yearly policies from erroneously showing as monthly)
              const rawMonthly = Number(policy.monthlyFreeUnpaidLeaves || 0);
              const rawYearly = Number(mainType?.quotaPerYear || 0);
              const isTrulyMonthly = rawMonthly > 0 && (rawYearly === 0 || rawYearly >= rawMonthly * 12);
              const effectiveYearly = rawYearly || rawMonthly * 12 || 1;
              const quotaPrimary = isTrulyMonthly
                ? `${rawMonthly} Day${rawMonthly === 1 ? '' : 's'} / Month`
                : `${effectiveYearly} Day${effectiveYearly === 1 ? '' : 's'} / Year`;
              const quotaSecondary = isTrulyMonthly ? `(${rawMonthly * 12}d/yr)` : '';

              const isProvisional =
                policy.applicableEmploymentType === 'Provisional' ||
                policy.policyName.toLowerCase().includes('provisional') ||
                policy.policyName.toLowerCase().includes('probation');

              const eligibilityLabel =
                Array.isArray(policy.applicableEmployees) && policy.applicableEmployees.length > 0
                  ? `${policy.applicableEmployees.length} Specific Staff`
                  : Array.isArray(policy.applicableDepartments) && policy.applicableDepartments.length > 0
                  ? `Dept: ${policy.applicableDepartments.join(', ')}`
                  : policy.applicableGender && policy.applicableGender !== 'ALL'
                  ? `${policy.applicableGender} Only`
                  : policy.applicableEmploymentType && policy.applicableEmploymentType !== 'ALL'
                  ? isProvisional
                    ? 'Provisional Staff'
                    : `${policy.applicableEmploymentType} Staff`
                  : 'All Employees';

              return (
                <div key={policy.id} className={`lm-card ${isArchived ? 'is-archived' : ''}`}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                    {/* Card Header */}
                    <div className="lm-card-header">
                      <div className="lm-card-identity">
                        <div className={`lm-icon-box ${!isPaid ? 'is-unpaid' : ''}`}>
                          <CalendarDays size={19} />
                        </div>
                        <div style={{ minWidth: 0 }}>
                          <div className="lm-card-title-row">
                            <h4 className="lm-card-title">{policy.policyName}</h4>
                            <span className="lm-version-pill">v{policy.version}</span>
                          </div>
                          <p className="lm-card-desc">
                            {mainType?.name || 'Leave'} • {quotaPrimary} {quotaSecondary}
                          </p>
                        </div>
                      </div>

                      <span className={`lm-status-pill ${isActive ? 'is-active' : !isArchived ? 'is-inactive' : ''}`}>
                        <span className="lm-status-dot" />
                        <span>{policy.status}</span>
                      </span>
                    </div>

                    {/* Clean 3-Metric Strip */}
                    <div className="lm-metrics-strip">
                      <div>
                        <span className="lm-metric-label">Entitlement</span>
                        <div className="lm-metric-value is-accent">
                          {quotaPrimary}
                          {quotaSecondary && <span className="lm-metric-sub">{quotaSecondary}</span>}
                        </div>
                      </div>

                      <div>
                        <span className="lm-metric-label">Leave Type</span>
                        <div className="lm-metric-value">{mainType?.name || 'Casual Leave (CL)'}</div>
                      </div>

                      <div>
                        <span className="lm-metric-label">Pay Type</span>
                        <div style={{ marginTop: '4px' }}>
                          <span className={`lm-pay-badge ${!isPaid ? 'is-unpaid' : ''}`}>
                            {isPaid ? 'Paid' : 'Unpaid'}
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* Single-Row Clean Rules Tags */}
                    <div className="lm-rules-row">
                      <span className="lm-rule-chip is-scope">
                        <Users size={12} />
                        <span>{eligibilityLabel}</span>
                      </span>

                      <span className={`lm-rule-chip ${policy.allowCarryForward ? 'is-positive' : ''}`}>
                        <RefreshCw size={12} />
                        <span>
                          {policy.allowCarryForward
                            ? `Carry Forward: ${policy.maxCarryForwardDays ?? 5}d`
                            : 'No Rollover'}
                        </span>
                      </span>

                      <span className={`lm-rule-chip ${policy.allowEncashment ? 'is-amber' : ''}`}>
                        <Coins size={12} />
                        <span>
                          {policy.allowEncashment
                            ? `Encashable: ${policy.maxEncashableDays ?? 10}d`
                            : 'No Encashment'}
                        </span>
                      </span>
                    </div>
                  </div>

                  {/* Clean Action Footer */}
                  <div className="lm-card-footer">
                    {isPrivileged ? (
                      <>
                        <div className="lm-footer-left">
                          <button
                            type="button"
                            className="lm-btn-edit"
                            onClick={() => openEditModal(policy)}
                            title="Edit Leave Policy"
                          >
                            <Edit3 size={13} />
                            <span>Edit</span>
                          </button>

                          {!isArchived && (
                            <label
                              className="lm-switch-wrap"
                              title={isActive ? 'Pause this policy' : 'Activate this policy'}
                            >
                              <input
                                type="checkbox"
                                checked={isActive}
                                onChange={() => toggleMasterLeavePolicyStatus(policy.id)}
                                style={{ position: 'absolute', opacity: 0, width: 0, height: 0 }}
                              />
                              <span className={`lm-switch-track ${isActive ? 'is-on' : ''}`}>
                                <span className="lm-switch-thumb" />
                              </span>
                              <span className="lm-switch-label">{isActive ? 'Active' : 'Paused'}</span>
                            </label>
                          )}
                        </div>

                        <div className="lm-footer-right">
                          {!isArchived && (
                            <button
                              type="button"
                              className="lm-btn-subtle-action"
                              onClick={() => {
                                if (
                                  window.confirm(
                                    `Archive "${policy.policyName}"? Historical payroll runs will continue using past versions.`
                                  )
                                ) {
                                  archiveMasterLeavePolicy(policy.id);
                                }
                              }}
                              title="Archive Policy"
                            >
                              <Archive size={13} />
                              <span>Archive</span>
                            </button>
                          )}

                          <button
                            type="button"
                            className="lm-btn-subtle-action is-danger"
                            onClick={e => {
                              e.stopPropagation();
                              e.preventDefault();
                              if (window.confirm(`Permanently delete "${policy.policyName}"?`)) {
                                deleteMasterLeavePolicy(policy.id);
                              }
                            }}
                            title="Delete Policy"
                            aria-label={`Delete ${policy.policyName}`}
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      </>
                    ) : (
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '0.76rem', color: '#64748B', fontWeight: 600 }}>
                        <Lock size={13} />
                        <span>Managed by CEO & HR</span>
                      </span>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* CREATE / EDIT LEAVE POLICY MODAL — COMPACT 2-COLUMN USER-FRIENDLY LAYOUT */}
      {isModalOpen && (
        <div
          className="modal-overlay"
          onClick={() => setIsModalOpen(false)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 1100,
            background: 'rgba(15, 23, 42, 0.45)',
            backdropFilter: 'blur(6px)',
            WebkitBackdropFilter: 'blur(6px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '16px'
          }}
        >
          <div className="lm-modal" onClick={e => e.stopPropagation()} role="dialog" aria-modal="true">
            <div className="lm-modal-header">
              <div>
                <h3 style={{ margin: 0, fontSize: '1.08rem', fontWeight: 700, color: '#0F172A' }}>
                  {editingPolicy ? 'Edit Leave Policy' : 'Create Leave Policy'}
                </h3>
                <p style={{ margin: '2px 0 0', fontSize: '0.78rem', color: '#64748B' }}>
                  Set leave quota, pay type, employee eligibility, and rollover options.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                aria-label="Close modal"
                style={{
                  width: '32px',
                  height: '32px',
                  borderRadius: '8px',
                  border: '1px solid #E2E8F0',
                  backgroundColor: '#FFFFFF',
                  color: '#64748B',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer'
                }}
              >
                <X size={16} />
              </button>
            </div>

            <form onSubmit={handleSave} style={{ display: 'flex', flexDirection: 'column', overflow: 'hidden', flex: 1 }}>
              <div className="lm-modal-body">
                {/* Row 1: Policy Name + Leave Type */}
                <div className="lm-form-grid-2">
                  <div>
                    <label className="lm-field-label" htmlFor="lm-policy-name">
                      <span>
                        Policy Name <span style={{ color: '#EF4444' }}>*</span>
                      </span>
                    </label>
                    <input
                      id="lm-policy-name"
                      type="text"
                      className="lm-input"
                      value={form.policyName}
                      onChange={e => setForm(prev => ({ ...prev, policyName: e.target.value }))}
                      placeholder="e.g. Casual Leave Policy"
                      required
                    />
                  </div>

                  <div>
                    <label className="lm-field-label" htmlFor="lm-leave-type">
                      <span>
                        Leave Type <span style={{ color: '#EF4444' }}>*</span>
                      </span>
                    </label>
                    <select
                      id="lm-leave-type"
                      className="lm-select"
                      value={form.leaveType}
                      onChange={e => {
                        const val = e.target.value;
                        setForm(prev => {
                          const nextPolicyName =
                            (!prev.policyName || prev.policyName === `${prev.leaveType} Policy`) && val !== 'CUSTOM'
                              ? `${val} Policy`
                              : prev.policyName;
                          return {
                            ...prev,
                            leaveType: val,
                            policyName: nextPolicyName || prev.policyName
                          };
                        });
                      }}
                    >
                      <option value="Casual Leave (CL)">Casual Leave (CL)</option>
                      <option value="Sick Leave (SL)">Sick Leave (SL)</option>
                      <option value="Earned Leave (EL)">Earned Leave (EL)</option>
                      <option value="Privilege Leave (PL)">Privilege Leave (PL)</option>
                      <option value="Compensatory Off (Comp-Off)">Compensatory Off (Comp-Off)</option>
                      <option value="Maternity Leave">Maternity Leave</option>
                      <option value="Paternity Leave">Paternity Leave</option>
                      <option value="Bereavement Leave">Bereavement Leave</option>
                      <option value="Loss of Pay (LOP)">Loss of Pay (LOP)</option>
                      <option value="CUSTOM">Custom Leave Type...</option>
                    </select>
                  </div>
                </div>

                {form.leaveType === 'CUSTOM' && (
                  <div>
                    <label className="lm-field-label" htmlFor="lm-custom-type">
                      <span>
                        Custom Leave Name <span style={{ color: '#EF4444' }}>*</span>
                      </span>
                    </label>
                    <input
                      id="lm-custom-type"
                      type="text"
                      className="lm-input"
                      value={form.customLeaveType}
                      onChange={e => setForm(prev => ({ ...prev, customLeaveType: e.target.value }))}
                      placeholder="e.g. Marriage Leave"
                      required
                    />
                  </div>
                )}

                {/* Effective From Date (annual / mid-year policy cycle start) */}
                <div>
                  <label className="lm-field-label" htmlFor="lm-effective-date">
                    <span>Effective From</span>
                    <span className="lm-field-hint-badge">Annual reset every Jan 1; prior-year leaves never deduct</span>
                  </label>
                  <input
                    id="lm-effective-date"
                    type="date"
                    className="lm-input"
                    value={form.effectiveDate}
                    onChange={e => setForm(prev => ({ ...prev, effectiveDate: e.target.value }))}
                  />
                </div>

                {/* Row 2: Leave Quota + Pay Treatment */}
                <div className="lm-form-grid-2">
                  <div>
                    <label className="lm-field-label" htmlFor="lm-quota-days">
                      <span>
                        Leave Quota <span style={{ color: '#EF4444' }}>*</span>
                      </span>
                      <span className="lm-field-hint-badge">{liveEntitlementSummary}</span>
                    </label>
                    <div className="lm-quota-combo">
                      <div className="lm-quota-input-wrap">
                        <input
                          id="lm-quota-days"
                          type="number"
                          className="lm-input"
                          min={0}
                          step={0.5}
                          value={form.quotaDays}
                          onChange={e => setForm(prev => ({ ...prev, quotaDays: parseFloat(e.target.value) || 0 }))}
                          required
                          style={{ paddingRight: '42px' }}
                        />
                        <span className="lm-quota-unit">Days</span>
                      </div>

                      <div className="lm-freq-toggle" role="group" aria-label="Quota Frequency">
                        <button
                          type="button"
                          onClick={() => setForm(prev => ({ ...prev, frequency: 'MONTH' }))}
                          className={`lm-freq-btn ${form.frequency === 'MONTH' ? 'is-active' : ''}`}
                        >
                          Per Month
                        </button>
                        <button
                          type="button"
                          onClick={() => setForm(prev => ({ ...prev, frequency: 'YEAR' }))}
                          className={`lm-freq-btn ${form.frequency === 'YEAR' ? 'is-active' : ''}`}
                        >
                          Per Year
                        </button>
                      </div>
                    </div>
                  </div>

                  <div>
                    <label className="lm-field-label">
                      <span>
                        Pay Treatment <span style={{ color: '#EF4444' }}>*</span>
                      </span>
                      <span style={{ fontSize: '0.72rem', color: '#64748B', fontWeight: 500 }}>
                        {form.isPaid ? 'No salary cut' : 'Deducted as LOP'}
                      </span>
                    </label>
                    <div className="lm-pay-grid">
                      <button
                        type="button"
                        onClick={() => setForm(prev => ({ ...prev, isPaid: true }))}
                        className={`lm-pay-option ${form.isPaid ? 'is-paid-active' : ''}`}
                      >
                        {form.isPaid && <Check size={14} />}
                        <span>Paid</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setForm(prev => ({ ...prev, isPaid: false }))}
                        className={`lm-pay-option ${!form.isPaid ? 'is-unpaid-active' : ''}`}
                      >
                        {!form.isPaid && <Check size={14} />}
                        <span>Unpaid (LOP)</span>
                      </button>
                    </div>
                  </div>
                </div>

                {/* Row 3: Eligible Employees (1-click scope chips) */}
                <div>
                  <label className="lm-field-label">
                    <span>
                      Eligible Employees <span style={{ color: '#EF4444' }}>*</span>
                    </span>
                  </label>
                  <div className="lm-scope-chips">
                    {(
                      [
                        { id: 'ALL', label: 'All Employees', icon: Users },
                        { id: 'DEPARTMENT', label: 'Department', icon: Building2 },
                        { id: 'EMPLOYMENT_TYPE', label: 'Employment Type', icon: Briefcase },
                        { id: 'GENDER', label: 'Gender', icon: UserCheck },
                        { id: 'CUSTOM_EMPLOYEES', label: 'Specific Staff', icon: Users }
                      ] as const
                    ).map(opt => {
                      const Icon = opt.icon;
                      const active = form.applicableScope === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setForm(prev => ({ ...prev, applicableScope: opt.id }))}
                          className={`lm-scope-chip ${active ? 'is-active' : ''}`}
                        >
                          <Icon size={13} />
                          <span>{opt.label}</span>
                        </button>
                      );
                    })}
                  </div>

                  {form.applicableScope === 'DEPARTMENT' && (
                    <div className="lm-subpanel">
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                        <span style={{ fontSize: '0.74rem', fontWeight: 700, color: '#475569' }}>
                          Select Departments ({form.selectedDepartments.length} selected)
                        </span>
                        <div style={{ display: 'flex', gap: '8px' }}>
                          <button
                            type="button"
                            onClick={() => setForm(prev => ({ ...prev, selectedDepartments: [...allDepartmentNames] }))}
                            style={{ background: 'none', border: 'none', color: '#0E7490', fontSize: '0.74rem', fontWeight: 600, cursor: 'pointer', padding: 0 }}
                          >
                            Select All
                          </button>
                          <button
                            type="button"
                            onClick={() => setForm(prev => ({ ...prev, selectedDepartments: [] }))}
                            style={{ background: 'none', border: 'none', color: '#64748B', fontSize: '0.74rem', fontWeight: 600, cursor: 'pointer', padding: 0 }}
                          >
                            Clear
                          </button>
                        </div>
                      </div>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                        {allDepartmentNames.map(dept => {
                          const selected = form.selectedDepartments.includes(dept);
                          return (
                            <button
                              key={dept}
                              type="button"
                              onClick={() =>
                                setForm(prev => ({
                                  ...prev,
                                  selectedDepartments: selected
                                    ? prev.selectedDepartments.filter(d => d !== dept)
                                    : [...prev.selectedDepartments, dept]
                                }))
                              }
                              className={`lm-scope-chip ${selected ? 'is-active' : ''}`}
                              style={{ height: '28px', fontSize: '0.74rem' }}
                            >
                              {selected && <Check size={12} />}
                              <span>{dept}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {form.applicableScope === 'EMPLOYMENT_TYPE' && (
                    <div className="lm-subpanel">
                      <label className="lm-field-label" htmlFor="lm-emp-type">
                        <span>Target Employment Type</span>
                      </label>
                      <select
                        id="lm-emp-type"
                        className="lm-select"
                        value={form.employmentType}
                        onChange={e => setForm(prev => ({ ...prev, employmentType: e.target.value }))}
                      >
                        <option value="ALL">All Employment Types</option>
                        {availableEmploymentTypes.map(t => (
                          <option key={t} value={t}>
                            {t}
                          </option>
                        ))}
                        {form.employmentType &&
                          form.employmentType !== 'ALL' &&
                          !availableEmploymentTypes.some(t => t.toLowerCase() === form.employmentType.toLowerCase()) && (
                            <option value={form.employmentType}>{form.employmentType}</option>
                          )}
                      </select>
                    </div>
                  )}

                  {form.applicableScope === 'GENDER' && (
                    <div className="lm-subpanel">
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '8px' }}>
                        {(['Female', 'Male', 'ALL'] as const).map(g => {
                          const selected = form.gender === g;
                          const label = g === 'Female' ? 'Female Only' : g === 'Male' ? 'Male Only' : 'All Genders';
                          return (
                            <button
                              key={g}
                              type="button"
                              onClick={() => setForm(prev => ({ ...prev, gender: g }))}
                              className={`lm-pay-option ${selected ? 'is-paid-active' : ''}`}
                              style={{ height: '34px', fontSize: '0.78rem' }}
                            >
                              {selected && <Check size={13} />}
                              <span>{label}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {form.applicableScope === 'CUSTOM_EMPLOYEES' && (
                    <div className="lm-subpanel">
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px', gap: '8px' }}>
                        <input
                          type="text"
                          className="lm-input"
                          value={staffSearch}
                          onChange={e => setStaffSearch(e.target.value)}
                          placeholder="Search staff by name, ID, or department..."
                          style={{ height: '32px', fontSize: '0.78rem', flex: 1 }}
                        />
                        <span style={{ fontSize: '0.74rem', fontWeight: 700, color: '#0E7490', whiteSpace: 'nowrap' }}>
                          {form.selectedEmployeeIds.length} selected
                        </span>
                      </div>
                      <div style={{ maxHeight: '128px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                        {filteredModalEmployees.map(emp => {
                          const isChecked = form.selectedEmployeeIds.includes(emp.employeeId);
                          return (
                            <label
                              key={emp.employeeId}
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: '8px',
                                padding: '6px 8px',
                                borderRadius: '8px',
                                backgroundColor: isChecked ? '#ECFEFF' : '#FFFFFF',
                                border: '1px solid #E2E8F0',
                                fontSize: '0.78rem',
                                cursor: 'pointer'
                              }}
                            >
                              <input
                                type="checkbox"
                                checked={isChecked}
                                onChange={() =>
                                  setForm(prev => ({
                                    ...prev,
                                    selectedEmployeeIds: isChecked
                                      ? prev.selectedEmployeeIds.filter(id => id !== emp.employeeId)
                                      : [...prev.selectedEmployeeIds, emp.employeeId]
                                  }))
                                }
                                style={{ accentColor: '#0E7490' }}
                              />
                              <span style={{ fontWeight: 600, color: '#1E293B' }}>
                                {emp.firstName} {emp.lastName}
                              </span>
                              <span style={{ color: '#64748B', fontSize: '0.72rem' }}>
                                {emp.employeeId} • {emp.department}
                              </span>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>

                {/* Row 4: Carry Forward & Leave Encashment Side-by-Side (No scrolling needed!) */}
                <div>
                  <label className="lm-field-label">
                    <span>Optional Rollover & Encashment</span>
                  </label>
                  <div className="lm-form-grid-2">
                    <div className={`lm-rule-toggle-card ${form.allowCarryForward ? 'is-on' : ''}`}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '9px', minWidth: 0 }}>
                        <RefreshCw size={16} color={form.allowCarryForward ? '#0E7490' : '#64748B'} style={{ flexShrink: 0 }} />
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontSize: '0.82rem', fontWeight: 700, color: '#1E293B' }}>Carry Forward</div>
                          <div style={{ fontSize: '0.71rem', color: '#64748B' }}>Roll over unused days</div>
                        </div>
                      </div>
                      <label className="lm-switch-wrap" aria-label="Allow Carry Forward">
                        <input
                          type="checkbox"
                          checked={form.allowCarryForward}
                          onChange={e => setForm(prev => ({ ...prev, allowCarryForward: e.target.checked }))}
                          style={{ position: 'absolute', opacity: 0, width: 0, height: 0 }}
                        />
                        <span className={`lm-switch-track ${form.allowCarryForward ? 'is-on' : ''}`}>
                          <span className="lm-switch-thumb" />
                        </span>
                      </label>
                    </div>

                    <div className={`lm-rule-toggle-card ${form.allowEncashment ? 'is-amber-on' : ''}`}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '9px', minWidth: 0 }}>
                        <Coins size={16} color={form.allowEncashment ? '#B45309' : '#64748B'} style={{ flexShrink: 0 }} />
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontSize: '0.82rem', fontWeight: 700, color: '#1E293B' }}>Leave Encashment</div>
                          <div style={{ fontSize: '0.71rem', color: '#64748B' }}>Convert unused to cash</div>
                        </div>
                      </div>
                      <label className="lm-switch-wrap" aria-label="Allow Leave Encashment">
                        <input
                          type="checkbox"
                          checked={form.allowEncashment}
                          onChange={e => setForm(prev => ({ ...prev, allowEncashment: e.target.checked }))}
                          style={{ position: 'absolute', opacity: 0, width: 0, height: 0 }}
                        />
                        <span className={`lm-switch-track is-amber ${form.allowEncashment ? 'is-on' : ''}`}>
                          <span className="lm-switch-thumb" />
                        </span>
                      </label>
                    </div>
                  </div>

                  {form.allowCarryForward && (
                    <div className="lm-subpanel">
                      <div className="lm-form-grid-2">
                        <div>
                          <label className="lm-field-label" htmlFor="lm-cf-days">
                            <span>Max Carry Forward Days</span>
                          </label>
                          <input
                            id="lm-cf-days"
                            type="number"
                            min={1}
                            max={60}
                            className="lm-input"
                            style={{ height: '36px' }}
                            value={form.maxCarryForwardDays}
                            onChange={e => setForm(prev => ({ ...prev, maxCarryForwardDays: parseInt(e.target.value, 10) || 0 }))}
                          />
                        </div>
                        <div>
                          <label className="lm-field-label" htmlFor="lm-cf-expiry">
                            <span>Rollover Expiry</span>
                          </label>
                          <select
                            id="lm-cf-expiry"
                            className="lm-select"
                            style={{ height: '36px' }}
                            value={form.carryForwardExpiryMonths}
                            onChange={e => setForm(prev => ({ ...prev, carryForwardExpiryMonths: parseInt(e.target.value, 10) }))}
                          >
                            <option value={12}>12 Months (Year End)</option>
                            <option value={3}>3 Months (Quarterly)</option>
                            <option value={6}>6 Months (Half-Yearly)</option>
                            <option value={0}>Never Expires</option>
                          </select>
                        </div>
                      </div>
                    </div>
                  )}

                  {form.allowEncashment && (
                    <div className="lm-subpanel" style={{ backgroundColor: '#FFFBEB', borderColor: '#FDE68A' }}>
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '10px' }}>
                        <div>
                          <label className="lm-field-label" htmlFor="lm-enc-max">
                            <span>Max Days</span>
                          </label>
                          <input
                            id="lm-enc-max"
                            type="number"
                            min={1}
                            max={60}
                            className="lm-input"
                            style={{ height: '36px' }}
                            value={form.maxEncashableDays}
                            onChange={e => setForm(prev => ({ ...prev, maxEncashableDays: parseInt(e.target.value, 10) || 0 }))}
                          />
                        </div>
                        <div>
                          <label className="lm-field-label" htmlFor="lm-enc-min">
                            <span>Min Retained</span>
                          </label>
                          <input
                            id="lm-enc-min"
                            type="number"
                            min={0}
                            max={30}
                            className="lm-input"
                            style={{ height: '36px' }}
                            value={form.minBalanceForEncashment}
                            onChange={e => setForm(prev => ({ ...prev, minBalanceForEncashment: parseInt(e.target.value, 10) || 0 }))}
                          />
                        </div>
                        <div>
                          <label className="lm-field-label" htmlFor="lm-enc-base">
                            <span>Rate Base</span>
                          </label>
                          <select
                            id="lm-enc-base"
                            className="lm-select"
                            style={{ height: '36px' }}
                            value={form.encashmentCalculationBase}
                            onChange={e => setForm(prev => ({ ...prev, encashmentCalculationBase: e.target.value as any }))}
                          >
                            <option value="BASIC">Basic / 26</option>
                            <option value="GROSS">Gross / 30</option>
                          </select>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              <div className="lm-modal-footer">
                <span className="lm-modal-summary">
                  {activeLeaveTypePreview} • {liveEntitlementSummary} • {form.isPaid ? 'Paid' : 'Unpaid'}
                </span>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
                  <button type="button" className="lm-btn-ghost" onClick={() => setIsModalOpen(false)}>
                    Cancel
                  </button>
                  <button type="submit" className="lm-btn-primary">
                    {editingPolicy ? 'Save Changes' : 'Create Policy'}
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
