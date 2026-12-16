import React, { useState, useMemo, useEffect, useDeferredValue, useCallback, useRef } from 'react';
import { useHRMS } from '../../context/HRMSContext';
import { Employee } from '../../types/hrms';
import { isOwnerOrCEO } from '../../data/hrmsInitialData';
import { AddEmployeeModal } from './AddEmployeeModal';
import { EmployeeProfile } from './EmployeeProfile';
import { OfferLetterModal } from './OfferLetterModal';
import { downloadCSV, downloadExcel, downloadPDF } from '../../utils/exportUtils';
import { formatDateDDMMYYYY } from '../../utils/dateUtils';
import { ExportDropdown } from '../common/ExportDropdown';
import { isCeoOrHrRole } from '../../utils/roleAccess';
import { saasService } from '../../services/saasService';
import {
  Users,
  UserCheck,
  UserX,
  Plus,
  Search,
  Download,
  FileSpreadsheet,
  Eye,
  Trash2,
  Building,
  FileText,
  AlertCircle,
  Briefcase,
  MapPin,
  X,
  RotateCcw,
  RefreshCw,
  Filter,
  ChevronRight
} from 'lucide-react';
import { StandardFloatingActionBar } from '../common/StandardFloatingActionBar';
import { StandardTablePagination } from '../common/StandardTablePagination';

interface EmployeeListProps {
  openAddModal?: boolean;
  onCloseQuickAdd?: () => void;
}

export const EmployeeList: React.FC<EmployeeListProps> = ({ openAddModal, onCloseQuickAdd }) => {
  const {
    employees,
    employeesError,
    isEmployeesLoading,
    deleteEmployee,
    deleteMultipleEmployees,
    refreshEmployees,
    canDeleteEmployee,
    searchQuery: initialContextSearchQuery,
    departments,
    designations,
    branches,
    companyBranches,
    orgStructure,
    currentUser
  } = useHRMS();

  // Keep Employee Directory search strictly local + deferred so typing NEVER triggers an app-wide HRMSContext broadcast
  const [searchQuery, setSearchQuery] = useState<string>(() => initialContextSearchQuery || '');
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const [isMobileViewport, setIsMobileViewport] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth <= 768 : false
  );
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 768px)');
    const onChange = () => setIsMobileViewport(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  const deletingRef = useRef<boolean>(false);
  const [selectedDepartment, setSelectedDepartment] = useState<string>('All');
  const [selectedDesignation, setSelectedDesignation] = useState<string>('All');
  const [selectedLocation, setSelectedLocation] = useState<string>('All');
  const [selectedStatus, setSelectedStatus] = useState<string>('All');
  const [isMobileFiltersOpen, setIsMobileFiltersOpen] = useState<boolean>(false);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(10);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [seatUsage, setSeatUsage] = useState<{
    activeCount: number;
    maxEmployees: number | null;
    usagePercent: number | null;
    isNearLimit: boolean;
    atOrAboveLimit: boolean;
    isGrandfathered: boolean;
  } | null>(null);

  useEffect(() => {
    let active = true;
    if (!currentUser?.email || currentUser.isGrandfathered || currentUser.companyId === 'company-a') {
      setSeatUsage(null);
      return;
    }
    void saasService
      .getWorkspaceEntitlements()
      .then((ent) => {
        if (!active || !ent || ent.isGrandfathered) return;
        const max = ent.employeeUsage?.maxEmployees ?? null;
        const activeCnt = ent.employeeUsage?.activeCount ?? 0;
        const pct = max && max > 0 ? Math.round((activeCnt / max) * 100) : null;
        setSeatUsage({
          activeCount: activeCnt,
          maxEmployees: max,
          usagePercent: pct,
          isNearLimit: Boolean(max && activeCnt < max && activeCnt / max >= 0.8),
          atOrAboveLimit: Boolean(max && activeCnt >= max),
          isGrandfathered: Boolean(ent.isGrandfathered),
        });
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [currentUser?.companyId, currentUser?.isGrandfathered, employees.length]);

  const activeFilterCount = (selectedDepartment !== 'All' ? 1 : 0) +
    (selectedDesignation !== 'All' ? 1 : 0) +
    (selectedLocation !== 'All' ? 1 : 0) +
    (selectedStatus !== 'All' ? 1 : 0);

  const locationOptions = useMemo(() => {
    const raw = [
      ...(companyBranches || []).map(b => b.branchName?.trim()),
      ...(branches || []).map(b => b.name?.trim()),
      ...(orgStructure?.workLocations || []).map(loc => loc?.trim()),
    ].filter((v): v is string => Boolean(v));
    return Array.from(new Map(raw.map(v => [v.toLowerCase(), v])).values());
  }, [companyBranches, branches, orgStructure]);

  // Multi-row selection state
  const [selectedEmpIds, setSelectedEmpIds] = useState<string[]>([]);
  const selectedEmpIdSet = useMemo(() => new Set(selectedEmpIds), [selectedEmpIds]);

  const handleToggleEmp = useCallback((id: string) => {
    setSelectedEmpIds(prev =>
      prev.includes(id) ? prev.filter(eId => eId !== id) : [...prev, id]
    );
  }, []);

  const handleToggleSelectAll = () => {
    if (paginatedEmployees.length > 0 && paginatedEmployees.every(e => selectedEmpIdSet.has(e.id))) {
      const pageIdSet = new Set(paginatedEmployees.map(e => e.id));
      setSelectedEmpIds(prev => prev.filter(id => !pageIdSet.has(id)));
    } else {
      const pageIds = paginatedEmployees.map(e => e.id);
      setSelectedEmpIds(prev => Array.from(new Set([...prev, ...pageIds])));
    }
  };

  const [isAddModalOpen, setIsAddModalOpen] = useState<boolean>(openAddModal || false);
  const [activeProfileEmp, setActiveProfileEmp] = useState<Employee | null>(null);
  const handleCloseProfile = useCallback(() => setActiveProfileEmp(null), []);
  const handleUpdateProfile = useCallback((updatedEmp: Employee) => setActiveProfileEmp(updatedEmp), []);
  const [showOfferLetterModal, setShowOfferLetterModal] = useState<boolean>(false);
  const [offerLetterEmp, setOfferLetterEmp] = useState<Employee | null>(null);

  // Deactivate / Archive confirmation modal state (supports single and multiple employees)
  const [deleteTargetEmps, setDeleteTargetEmps] = useState<Employee[]>([]);
  const [isDeleting, setIsDeleting] = useState<boolean>(false);

  const isEmployeeRole = currentUser.role === 'Employee';
  const isManagerRole = currentUser.role === 'Department Manager';
  const isCEO = isCeoOrHrRole(currentUser);

  // Workforce Directory Scoping (memoized so downstream filter/sort memoization stays intact)
  const roleScopedEmployees = useMemo(
    () =>
      employees.filter(e =>
        e.employeeId !== 'EMP-000' &&
        e.email?.toLowerCase() !== 'admin@businz.com' &&
        e.email?.toLowerCase() !== 'developer@businz.com' &&
        e.designation !== 'Super Administrator' &&
        !isOwnerOrCEO(e)
      ),
    [employees]
  );

  const { activeWorkforceCount, inactiveWorkforceCount } = useMemo(() => {
    let active = 0;
    let inactive = 0;
    for (let i = 0; i < roleScopedEmployees.length; i++) {
      const st = roleScopedEmployees[i].status;
      if (st === 'Active') active++;
      else if (st === 'Inactive' || st === 'Terminated') inactive++;
    }
    return { activeWorkforceCount: active, inactiveWorkforceCount: inactive };
  }, [roleScopedEmployees]);

  const deptByLowerNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (let i = 0; i < departments.length; i++) {
      const name = departments[i].name;
      if (name) map.set(name.toLowerCase(), name);
    }
    return map;
  }, [departments]);

  const defaultOwnerManagerName = useMemo(() => {
    const owner = employees.find(e => {
      const ownerDesignation = (e.designation || '').trim().toLowerCase();
      return ownerDesignation === 'ceo' || ownerDesignation.includes('chief executive') || ownerDesignation.includes('owner');
    });
    return owner ? `${owner.firstName} ${owner.lastName}`.trim() : currentUser.name || '-';
  }, [employees, currentUser.name]);

  const getEmployeeDepartmentDisplay = useCallback((emp: Employee): string => {
    const dept = (emp.department || '').trim();
    if (dept && dept.toLowerCase() !== 'general') return dept;

    const designation = (emp.designation || '').trim().toLowerCase();
    const inferred =
      designation === 'ceo' || designation.includes('chief executive') || designation.includes('owner') ? 'CEO' :
        designation.includes('sales') ? 'Sales' :
          designation.includes('hr') || designation.includes('human resource') ? 'HR' :
            designation.includes('account') || designation.includes('finance') ? 'Accounts' :
              '';
    if (inferred) {
      return deptByLowerNameMap.get(inferred.toLowerCase()) || inferred;
    }
    return dept || 'General';
  }, [deptByLowerNameMap]);

  const getReportingManagerDisplay = useCallback((emp: Employee): string => {
    if (emp.reportingManagerName?.trim()) return emp.reportingManagerName;

    const designation = (emp.designation || '').trim().toLowerCase();
    if (designation === 'ceo' || designation.includes('chief executive') || designation.includes('owner')) {
      return 'Self / Board of Directors';
    }

    return defaultOwnerManagerName;
  }, [defaultOwnerManagerName]);

  const getEmployeeProfileCompletion = (emp: Employee): { pct: number; filled: number; total: number } => {
    const raw: any = emp || {};
    const phoneDigits = String(emp.phone || '').replace(/\D/g, '');
    const hasPhone = phoneDigits.length >= 10 && !/^0+$/.test(phoneDigits);
    const hasAddress = Boolean(
      emp.currentAddress?.line1?.trim() ||
      emp.currentAddress?.city?.trim() ||
      emp.address?.trim() ||
      raw.address_line1?.trim() ||
      raw.city?.trim()
    );
    const hasEmergency = Boolean(
      emp.emergencyContact?.name?.trim() ||
      emp.emergencyContact?.mobile?.trim() ||
      raw.emergency_contact_name?.trim() ||
      raw.emergency_contact_phone?.trim()
    );
    const hasEducation = Boolean(
      emp.educationalDetails?.highestQualification?.trim() ||
      emp.educationalDetails?.degreeName?.trim() ||
      emp.educationalDetails?.university?.trim() ||
      emp.professionalDetails?.qualification?.trim() ||
      raw.highest_qualification?.trim() ||
      raw.degree_name?.trim()
    );
    const hasSalary =
      Number(emp.salaryDetails?.monthlyCtc || emp.salaryDetails?.basicSalary || emp.basicSalary || raw.basic_salary || 0) > 0;
    const hasBankAccount = Boolean(emp.bankDetails?.accountNumber?.trim() || raw.account_number?.trim());
    const hasBankIfsc = Boolean(
      emp.bankDetails?.ifscCode?.trim() ||
      emp.bankDetails?.bankName?.trim() ||
      raw.ifsc_code?.trim() ||
      raw.bank_name?.trim()
    );
    const hasPan = Boolean(emp.salaryDetails?.panNumber?.trim() || raw.pan_number?.trim());

    const checks = [
      Boolean(emp.firstName?.trim()),
      Boolean(emp.email?.trim()),
      hasPhone,
      Boolean(emp.dob?.trim()),
      Boolean(emp.gender?.trim()),
      Boolean(emp.employeeId?.trim()),
      Boolean(emp.department?.trim()),
      Boolean(emp.designation?.trim()),
      Boolean(emp.joiningDate?.trim()),
      Boolean(emp.workLocation?.trim()),
      hasAddress,
      hasEmergency,
      hasEducation,
      hasSalary,
      hasBankAccount,
      hasBankIfsc,
      hasPan
    ];

    const filled = checks.filter(Boolean).length;
    const total = checks.length;
    const pct = Math.round((filled / total) * 100);
    return { pct, filled, total };
  };

  // Sync quick add trigger from layout header
  React.useEffect(() => {
    if (openAddModal) {
      setIsAddModalOpen(true);
    }
  }, [openAddModal]);

  // Filter scoped employees by deferred search, dept, designation, location, status, and sort by Employee Code (1, 2, 3, 4...)
  const filteredEmployees = useMemo(() => {
    const cleanQuery = String(deferredSearchQuery || '').trim().toLowerCase();
    const managerDept = String(currentUser.department || '').trim().toLowerCase();
    const selDeptLow = selectedDepartment.toLowerCase();
    const selLocLow = selectedLocation.toLowerCase();
    return roleScopedEmployees.filter(emp => {
      const departmentDisplay = getEmployeeDepartmentDisplay(emp);
      const deptLow = departmentDisplay.toLowerCase();

      const matchesDept = isManagerRole
        ? (!managerDept || deptLow === managerDept)
        : (selectedDepartment === 'All' || deptLow === selDeptLow);
      if (!matchesDept) return false;

      if (selectedDesignation !== 'All' && emp.designation !== selectedDesignation) return false;

      if (selectedLocation !== 'All') {
        const matchesLocation =
          (emp.workLocation && emp.workLocation.toLowerCase().includes(selLocLow)) ||
          (emp.address && emp.address.toLowerCase().includes(selLocLow));
        if (!matchesLocation) return false;
      }

      if (selectedStatus !== 'All') {
        const matchesStatus = selectedStatus === 'Inactive'
          ? (emp.status === 'Inactive' || emp.status === 'Terminated' || emp.accountStatus === 'DEACTIVATED')
          : emp.status === selectedStatus;
        if (!matchesStatus) return false;
      }

      if (!cleanQuery) return true;
      const first = String(emp.firstName || '').trim().toLowerCase();
      const last = String(emp.lastName || '').trim().toLowerCase();
      const fullName = `${first} ${last}`.trim();
      const email = String(emp.email || '').trim().toLowerCase();
      const empCode = String(emp.employeeId || '').trim().toLowerCase();
      const desig = String(emp.designation || '').trim().toLowerCase();

      return (
        fullName.includes(cleanQuery) ||
        first.includes(cleanQuery) ||
        last.includes(cleanQuery) ||
        email.includes(cleanQuery) ||
        empCode.includes(cleanQuery) ||
        desig.includes(cleanQuery) ||
        deptLow.includes(cleanQuery)
      );
    }).sort((a, b) => {
      const codeA = (a.employeeId || '').trim();
      const codeB = (b.employeeId || '').trim();
      if (!codeA && !codeB) return 0;
      if (!codeA) return 1;
      if (!codeB) return -1;
      return codeA.localeCompare(codeB, undefined, { numeric: true, sensitivity: 'base' });
    });
  }, [roleScopedEmployees, deferredSearchQuery, isManagerRole, currentUser.department, selectedDepartment, selectedDesignation, selectedLocation, selectedStatus, getEmployeeDepartmentDisplay]);

  // Reset pagination when filters change
  React.useEffect(() => {
    setCurrentPage(1);
  }, [deferredSearchQuery, selectedDepartment, selectedDesignation, selectedLocation, selectedStatus, pageSize]);

  const totalPages = Math.max(1, Math.ceil(filteredEmployees.length / pageSize));
  const safeCurrentPage = Math.min(currentPage, totalPages);
  const paginatedEmployees = useMemo(() => {
    const start = (safeCurrentPage - 1) * pageSize;
    return filteredEmployees.slice(start, start + pageSize);
  }, [filteredEmployees, safeCurrentPage, pageSize]);

  const exportColumns = [
    { key: 'employeeId', label: 'Employee ID' },
    { key: 'firstName', label: 'First Name' },
    { key: 'lastName', label: 'Last Name' },
    { key: 'email', label: 'Email' },
    { key: 'department', label: 'Department' },
    { key: 'designation', label: 'Designation' },
    { key: 'joiningDate', label: 'Date of Joining' },
    { key: 'workLocation', label: 'Location' },
    { key: 'detailsRate', label: 'Details % Rate' }
  ];

  const getExportData = () => filteredEmployees.map(e => ({
    employeeId: e.employeeId,
    firstName: e.firstName,
    lastName: e.lastName,
    email: e.email,
    department: getEmployeeDepartmentDisplay(e),
    designation: e.designation,
    joiningDate: formatDateDDMMYYYY(e.joiningDate),
    workLocation: e.workLocation || 'Chennai HQ',
    detailsRate: `${getEmployeeProfileCompletion(e).pct}%`
  }));

  const handleExportCSV = () => {
    downloadCSV(getExportData(), `Employee_Directory_${new Date().toISOString().split('T')[0]}`, exportColumns);
  };

  const handleExportExcel = () => {
    downloadExcel(getExportData(), `Employee_Directory_${new Date().toISOString().split('T')[0]}`, exportColumns);
  };

  const handleExportPDF = () => {
    downloadPDF(getExportData(), 'Employee Directory Master Register', `Employee_Directory_${new Date().toISOString().split('T')[0]}`, exportColumns);
  };

  return (
    <div>
      {/* Header */}
      <div className="page-header">
        <div className="page-title-group">
          <h1>Employee Directory{isEmployeeRole ? ' (My Profile)' : isManagerRole ? ` (${currentUser.department} Department)` : ''}</h1>
        </div>
        <div className="header-actions">
          {isCEO && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => {
                setOfferLetterEmp(filteredEmployees[0] || null);
                setShowOfferLetterModal(true);
              }}
              title="Offer Letter Templates"
              aria-label="Offer Letter Templates"
              style={{
                width: '36px',
                height: '36px',
                padding: 0,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                borderRadius: '10px'
              }}
            >
              <FileText size={16} color="#0E7490" />
            </button>
          )}
          <ExportDropdown
            onExportExcel={handleExportExcel}
            onExportPDF={handleExportPDF}
            onExportCSV={handleExportCSV}
            label="Download"
          />
          {isCEO && (
            <button
              type="button"
              id="add-employee-btn"
              className="btn btn-primary btn-sm"
              onClick={() => setIsAddModalOpen(true)}
              title="Add Employee"
              aria-label="Add Employee"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: '36px',
                height: '36px',
                padding: 0,
                borderRadius: '10px',
                fontWeight: 600,
                fontSize: '0.84rem'
              }}
            >
              <Plus size={18} strokeWidth={2.5} />
            </button>
          )}
        </div>
      </div>

      {/* Mobile Employee Summary & Compact Search + Filter Bar */}
      <div className="employee-mobile-summary-bar">
        <span>{filteredEmployees.length} of {roleScopedEmployees.length} Employees</span>
        <span style={{ color: '#0E7490', fontWeight: 700 }}>
          {activeWorkforceCount} Active
        </span>
      </div>

      <div className="employee-mobile-search-row">
        <div className="employee-mobile-search-wrap">
          <Search
            size={15}
            style={{
              position: 'absolute',
              left: '10px',
              top: '50%',
              transform: 'translateY(-50%)',
              color: '#64748B',
              pointerEvents: 'none'
            }}
          />
          <input
            type="text"
            placeholder="Search name, ID, email..."
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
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
                color: '#94A3B8',
                cursor: 'pointer',
                padding: '4px',
                display: 'flex',
                alignItems: 'center'
              }}
            >
              <X size={14} />
            </button>
          )}
        </div>
        <button
          type="button"
          className={`employee-mobile-filter-btn ${activeFilterCount > 0 ? 'active' : ''}`}
          onClick={() => setIsMobileFiltersOpen(prev => !prev)}
          title="Toggle Filters"
        >
          <Filter size={14} />
          Filters {activeFilterCount > 0 ? `(${activeFilterCount})` : ''}
        </button>
      </div>

      {/* Collapsible Mobile Filters Drawer */}
      {isMobileFiltersOpen && (
        <div className="employee-mobile-filters-drawer">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid #F1F5F9', paddingBottom: '8px' }}>
            <span style={{ fontWeight: 800, fontSize: '0.86rem', color: '#0E7490' }}>
              Filter Directory
            </span>
            <button
              type="button"
              onClick={() => setIsMobileFiltersOpen(false)}
              style={{ background: 'none', border: 'none', color: '#64748B', cursor: 'pointer', padding: 0 }}
            >
              <X size={16} />
            </button>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
            <div>
              <label style={{ fontSize: '0.7rem', fontWeight: 700, color: '#64748B', display: 'block', marginBottom: '3px' }}>
                Department
              </label>
              <select
                style={{ width: '100%', height: '34px', fontSize: '0.78rem', borderRadius: '8px', border: '1px solid #CBD5E1', padding: '0 6px' }}
                value={isManagerRole ? currentUser.department : selectedDepartment}
                onChange={e => setSelectedDepartment(e.target.value)}
                disabled={isManagerRole || isEmployeeRole}
              >
                <option value="All">All Depts</option>
                {departments.map(d => (
                  <option key={d.id} value={d.name}>{d.name}</option>
                ))}
              </select>
            </div>

            <div>
              <label style={{ fontSize: '0.7rem', fontWeight: 700, color: '#64748B', display: 'block', marginBottom: '3px' }}>
                Designation
              </label>
              <select
                style={{ width: '100%', height: '34px', fontSize: '0.78rem', borderRadius: '8px', border: '1px solid #CBD5E1', padding: '0 6px' }}
                value={selectedDesignation}
                onChange={e => setSelectedDesignation(e.target.value)}
              >
                <option value="All">All Designations</option>
                {designations.map(des => (
                  <option key={des.id} value={des.title}>{des.title}</option>
                ))}
              </select>
            </div>

            <div>
              <label style={{ fontSize: '0.7rem', fontWeight: 700, color: '#64748B', display: 'block', marginBottom: '3px' }}>
                Location
              </label>
              <select
                style={{ width: '100%', height: '34px', fontSize: '0.78rem', borderRadius: '8px', border: '1px solid #CBD5E1', padding: '0 6px' }}
                value={selectedLocation}
                onChange={e => setSelectedLocation(e.target.value)}
              >
                <option value="All">All Locations</option>
                {locationOptions.map(loc => (
                  <option key={loc} value={loc}>{loc}</option>
                ))}
              </select>
            </div>

            <div>
              <label style={{ fontSize: '0.7rem', fontWeight: 700, color: '#64748B', display: 'block', marginBottom: '3px' }}>
                Status
              </label>
              <select
                style={{ width: '100%', height: '34px', fontSize: '0.78rem', borderRadius: '8px', border: '1px solid #CBD5E1', padding: '0 6px' }}
                value={selectedStatus}
                onChange={e => setSelectedStatus(e.target.value)}
              >
                <option value="All">All Statuses</option>
                <option value="Active">Active</option>
                <option value="On Leave">On Leave</option>
                <option value="Inactive">Inactive</option>
              </select>
            </div>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingTop: '6px', borderTop: '1px solid #F1F5F9' }}>
            <button
              type="button"
              onClick={() => {
                setSelectedDepartment('All');
                setSelectedDesignation('All');
                setSelectedLocation('All');
                setSelectedStatus('All');
              }}
              style={{
                background: 'none',
                border: 'none',
                color: '#EF4444',
                fontSize: '0.74rem',
                fontWeight: 700,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '4px'
              }}
            >
              <RotateCcw size={12} /> Reset
            </button>
            <button
              type="button"
              onClick={() => setIsMobileFiltersOpen(false)}
              style={{
                backgroundColor: '#0E7490',
                color: '#FFFFFF',
                border: 'none',
                borderRadius: '8px',
                padding: '5px 14px',
                fontSize: '0.76rem',
                fontWeight: 700,
                cursor: 'pointer'
              }}
            >
              Done
            </button>
          </div>
        </div>
      )}

      {/* KPI Overview Cards (Desktop >= 768px) */}
      <div className="kpi-grid compact employee-desktop-kpi">
        <div className="kpi-card compact">
          <div className="kpi-card-header">
            <span>{isEmployeeRole ? 'My Profile Status' : isManagerRole ? 'Department Staff' : 'Total Employees'}</span>
            <div className="kpi-icon-wrapper blue"><Users size={16} /></div>
          </div>
          <div className="kpi-card-body">
            <div className="kpi-value">{roleScopedEmployees.length}</div>
          </div>
        </div>

        <div className="kpi-card compact">
          <div className="kpi-card-header">
            <span>Active Workforce</span>
            <div className="kpi-icon-wrapper emerald"><UserCheck size={16} /></div>
          </div>
          <div className="kpi-card-body">
            <div className="kpi-value">{activeWorkforceCount}</div>
          </div>
        </div>

        <div className="kpi-card compact">
          <div className="kpi-card-header">
            <span>Inactive Workforce</span>
            <div className="kpi-icon-wrapper rose"><UserX size={16} /></div>
          </div>
          <div className="kpi-card-body">
            <div className="kpi-value">{inactiveWorkforceCount}</div>
          </div>
        </div>

        <div className="kpi-card compact">
          <div className="kpi-card-header">
            <span>{isManagerRole ? 'Assigned Department' : 'Departments'}</span>
            <div className="kpi-icon-wrapper purple"><Building size={16} /></div>
          </div>
          <div className="kpi-card-body">
            <div className="kpi-value">{isManagerRole ? 1 : departments.length}</div>
          </div>
        </div>
      </div>

      {/* SaaS Plan Active Employee Seat Limit Warning (80%) & Limit Reached (100%) Banners */}
      {seatUsage && !seatUsage.isGrandfathered && seatUsage.atOrAboveLimit && (
        <div
          role="alert"
          data-testid="employee-limit-reached-banner"
          style={{
            marginBottom: '14px',
            padding: '12px 16px',
            borderRadius: '12px',
            backgroundColor: '#FEF2F2',
            border: '1px solid #FECACA',
            color: '#991B1B',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '12px',
            flexWrap: 'wrap',
            fontSize: '0.86rem',
            fontWeight: 600,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <AlertCircle size={18} color="#DC2626" />
            <span>
              Employee limit reached. Please upgrade your plan. ({seatUsage.activeCount} / {seatUsage.maxEmployees} active employees)
            </span>
          </div>
        </div>
      )}

      {seatUsage && !seatUsage.isGrandfathered && seatUsage.isNearLimit && !seatUsage.atOrAboveLimit && (
        <div
          role="status"
          data-testid="employee-limit-warning-banner"
          style={{
            marginBottom: '14px',
            padding: '12px 16px',
            borderRadius: '12px',
            backgroundColor: '#FEF3C7',
            border: '1px solid #FDE68A',
            color: '#92400E',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '12px',
            flexWrap: 'wrap',
            fontSize: '0.86rem',
            fontWeight: 600,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <AlertCircle size={18} color="#D97706" />
            <span>
              You have used {seatUsage.activeCount} of {seatUsage.maxEmployees} active employee seats ({seatUsage.usagePercent}%). Consider upgrading your plan soon.
            </span>
          </div>
        </div>
      )}

      {/* Directory Load Error Banner (never wipes existing records silently) */}
      {employeesError && (
        <div
          role="alert"
          data-testid="employee-directory-error-banner"
          style={{
            marginBottom: '16px',
            padding: '12px 16px',
            borderRadius: '12px',
            backgroundColor: '#FEF2F2',
            border: '1px solid #FECACA',
            color: '#991B1B',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '12px',
            flexWrap: 'wrap',
            fontSize: '0.86rem',
            fontWeight: 600
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <AlertCircle size={18} color="#DC2626" />
            <span>Unable to refresh Employee Directory from database: {employeesError}</span>
          </div>
          <button
            type="button"
            onClick={() => refreshEmployees()}
            disabled={isEmployeesLoading}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              padding: '6px 12px',
              borderRadius: '8px',
              border: '1px solid #FCA5A5',
              backgroundColor: '#FFFFFF',
              color: '#B91C1C',
              fontSize: '0.78rem',
              fontWeight: 700,
              cursor: isEmployeesLoading ? 'wait' : 'pointer'
            }}
          >
            <RefreshCw size={13} /> {isEmployeesLoading ? 'Retrying...' : 'Retry Sync'}
          </button>
        </div>
      )}

      {/* Mobile Status Filter Pills */}
      <div className="employee-mobile-filters-pills">
        {['All', 'Active', 'On Leave', 'Inactive'].map(status => (
          <button
            key={status}
            type="button"
            className={`employee-filter-pill ${selectedStatus === status ? 'active' : ''}`}
            onClick={() => setSelectedStatus(status)}
          >
            {status}
          </button>
        ))}
      </div>

      {/* Unified Single-Line Filter Bar */}
      <div className="card employee-filter-card employee-desktop-filters-card" style={{ padding: '16px 20px', marginBottom: '20px' }}>
        <div className="employee-filters-bar" style={{
          display: 'flex',
          alignItems: 'flex-end',
          gap: '12px',
          flexWrap: 'wrap'
        }}>
          {/* Search by Employee ID / Name / Email */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', flex: '1.4 1 240px', minWidth: '220px' }}>
            <label style={{ fontSize: '0.74rem', fontWeight: 700, color: 'var(--color-text-secondary)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
              Search Employee
            </label>
            <div style={{ position: 'relative' }}>
              <Search
                size={16}
                style={{
                  position: 'absolute',
                  left: '12px',
                  top: '50%',
                  transform: 'translateY(-50%)',
                  color: '#64748B',
                  pointerEvents: 'none'
                }}
              />
              <input
                type="text"
                id="employee-search-input"
                placeholder="Search by Employee ID (e.g. EMP-001), Name, or Email..."
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                className="form-control"
                style={{
                  width: '100%',
                  height: '40px',
                  paddingLeft: '38px',
                  paddingRight: searchQuery ? '36px' : '12px',
                  borderRadius: '10px',
                  border: '1px solid #CBD5E1',
                  fontSize: '0.84rem',
                  backgroundColor: '#FFFFFF',
                  boxShadow: '0 1px 2px rgba(0, 0, 0, 0.02)'
                }}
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
                    color: '#94A3B8',
                    cursor: 'pointer',
                    padding: '4px',
                    display: 'flex',
                    alignItems: 'center',
                    borderRadius: '6px'
                  }}
                  title="Clear search"
                  aria-label="Clear search"
                >
                  <X size={15} />
                </button>
              )}
            </div>
          </div>

          {/* Department */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', flex: '1 1 160px', minWidth: '150px' }}>
            <label style={{ fontSize: '0.74rem', fontWeight: 700, color: 'var(--color-text-secondary)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
              Department
            </label>
            <select
              className="form-control"
              style={{ width: '100%', height: '40px', padding: '6px 12px', fontSize: '0.84rem', borderRadius: '10px', border: '1px solid #CBD5E1', backgroundColor: '#FFFFFF' }}
              value={isManagerRole ? currentUser.department : selectedDepartment}
              onChange={e => setSelectedDepartment(e.target.value)}
              disabled={isManagerRole || isEmployeeRole}
            >
              <option value="All">All Departments</option>
              {departments.map(d => (
                <option key={d.id} value={d.name}>{d.name}</option>
              ))}
            </select>
          </div>

          {/* Designation */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', flex: '1 1 160px', minWidth: '150px' }}>
            <label style={{ fontSize: '0.74rem', fontWeight: 700, color: 'var(--color-text-secondary)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
              Designation
            </label>
            <select
              className="form-control"
              style={{ width: '100%', height: '40px', padding: '6px 12px', fontSize: '0.84rem', borderRadius: '10px', border: '1px solid #CBD5E1', backgroundColor: '#FFFFFF' }}
              value={selectedDesignation}
              onChange={e => setSelectedDesignation(e.target.value)}
            >
              <option value="All">All Designations</option>
              {designations.map(des => (
                <option key={des.id} value={des.title}>{des.title}</option>
              ))}
            </select>
          </div>

          {/* Location */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', flex: '1 1 150px', minWidth: '140px' }}>
            <label style={{ fontSize: '0.74rem', fontWeight: 700, color: 'var(--color-text-secondary)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
              Location
            </label>
            <select
              className="form-control"
              style={{ width: '100%', height: '40px', padding: '6px 12px', fontSize: '0.84rem', borderRadius: '10px', border: '1px solid #CBD5E1', backgroundColor: '#FFFFFF' }}
              value={selectedLocation}
              onChange={e => setSelectedLocation(e.target.value)}
            >
              <option value="All">All Locations</option>
              {locationOptions.map(loc => (
                <option key={loc} value={loc}>{loc}</option>
              ))}
            </select>
          </div>

          {/* Status */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', flex: '1 1 140px', minWidth: '130px' }}>
            <label style={{ fontSize: '0.74rem', fontWeight: 700, color: 'var(--color-text-secondary)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
              Status
            </label>
            <select
              className="form-control"
              style={{ width: '100%', height: '40px', padding: '6px 12px', fontSize: '0.84rem', borderRadius: '10px', border: '1px solid #CBD5E1', backgroundColor: '#FFFFFF' }}
              value={selectedStatus}
              onChange={e => setSelectedStatus(e.target.value)}
            >
              <option value="All">All Statuses</option>
              <option value="Active">Active</option>
              <option value="On Leave">On Leave</option>
              <option value="Inactive">Inactive</option>
            </select>
          </div>

          {/* Reset Filters */}
          {(searchQuery || selectedDepartment !== 'All' || selectedDesignation !== 'All' || selectedLocation !== 'All' || selectedStatus !== 'All') && (
            <div style={{ display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', flex: '0 0 auto' }}>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  setSearchQuery('');
                  setSelectedDepartment('All');
                  setSelectedDesignation('All');
                  setSelectedLocation('All');
                  setSelectedStatus('All');
                }}
                style={{
                  height: '40px',
                  padding: '0 14px',
                  borderRadius: '10px',
                  fontSize: '0.84rem',
                  fontWeight: 600,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  color: '#64748B'
                }}
                title="Reset all filters"
              >
                <RotateCcw size={14} /> Reset
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Main Table (Desktop >= 768px) */}
      <div className="employee-desktop-table-container">
        <div className="table-responsive">
          <table className="hrms-table" style={{ width: '100%', minWidth: '1000px' }}>
            <thead>
              <tr>
                {isCEO && (
                  <th style={{ width: '40px', minWidth: '40px', textAlign: 'center' }}>
                    <input
                      type="checkbox"
                      checked={paginatedEmployees.length > 0 && paginatedEmployees.every(e => selectedEmpIdSet.has(e.id))}
                      onChange={handleToggleSelectAll}
                      style={{ accentColor: '#0E7490', cursor: 'pointer', width: '16px', height: '16px' }}
                      aria-label="Select all employees on page"
                    />
                  </th>
                )}
                <th>Employee</th>
                <th>Department</th>
                <th>Designation</th>
                <th>Reporting Manager</th>
                <th>Type</th>
                <th>Join Date</th>
                <th>Details % Rate</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {isEmployeesLoading && roleScopedEmployees.length === 0 ? (
                <tr>
                  <td colSpan={isCEO ? 9 : 8} style={{ textAlign: 'center', padding: '40px', color: 'var(--text-muted)' }}>
                    Loading employee directory from database...
                  </td>
                </tr>
              ) : employeesError && roleScopedEmployees.length === 0 ? (
                <tr>
                  <td colSpan={isCEO ? 9 : 8} style={{ textAlign: 'center', padding: '40px', color: '#B91C1C' }}>
                    Failed to load employee records. Use Retry Sync above to reconnect.
                  </td>
                </tr>
              ) : paginatedEmployees.length === 0 ? (
                <tr>
                  <td colSpan={isCEO ? 9 : 8} style={{ textAlign: 'center', padding: '40px', color: 'var(--text-muted)' }}>
                    No employees matched your criteria.
                  </td>
                </tr>
              ) : (
                paginatedEmployees.map(emp => {
                  const isSelected = selectedEmpIdSet.has(emp.id);

                  return (
                    <tr
                      key={emp.id}
                      style={{
                        backgroundColor: isSelected ? '#ECFEFF' : undefined,
                        borderLeft: isSelected ? '4px solid #0E7490' : undefined,
                        transition: 'background-color 0.15s ease'
                      }}
                    >
                      {isCEO && (
                        <td style={{ textAlign: 'center', verticalAlign: 'middle', width: '40px' }} onClick={e => e.stopPropagation()}>
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => handleToggleEmp(emp.id)}
                            style={{ accentColor: '#0E7490', cursor: 'pointer', width: '16px', height: '16px' }}
                            aria-label={`Select employee ${emp.firstName}`}
                          />
                        </td>
                      )}
                      <td>
                        <div className="user-cell">
                          {emp.avatar ? (
                            <img src={emp.avatar} alt={emp.firstName} className="user-cell-img" />
                          ) : (
                            <div
                              className="user-cell-img"
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                backgroundColor: 'var(--color-primary-light)',
                                color: 'var(--color-primary-blue)',
                                fontWeight: 700,
                                fontSize: '0.78rem',
                                border: '1px solid #cffafe',
                                borderRadius: '9999px',
                                flexShrink: 0
                              }}
                            >
                              {emp.firstName?.[0] || ''}{emp.lastName?.[0] || ''}
                            </div>
                          )}
                          <div className="user-cell-info">
                            <span className="user-cell-name">{emp.firstName} {emp.lastName}</span>
                            <span className="user-cell-sub">{emp.employeeId} • {emp.email}</span>
                          </div>
                        </div>
                      </td>
                      <td>{getEmployeeDepartmentDisplay(emp)}</td>
                      <td>{emp.designation}</td>
                      <td>{getReportingManagerDisplay(emp)}</td>
                      <td>{emp.employmentType}</td>
                      <td style={{ whiteSpace: 'nowrap' }}>{formatDateDDMMYYYY(emp.joiningDate)}</td>
                      <td>
                        {(() => {
                          const { pct } = getEmployeeProfileCompletion(emp);
                          return (
                            <span
                              onClick={() => setActiveProfileEmp(emp)}
                              title={`Employee Details Completion: ${pct}%`}
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                fontSize: '0.76rem',
                                fontWeight: 700,
                                padding: '3px 10px',
                                borderRadius: '999px',
                                backgroundColor: '#ECFEFF',
                                color: '#0E7490',
                                border: '1px solid #CFFAFE',
                                cursor: 'pointer'
                              }}
                            >
                              {pct}%
                            </span>
                          );
                        })()}
                      </td>
                      <td style={{ whiteSpace: 'nowrap', verticalAlign: 'middle', width: '80px' }}>
                        <div style={{ display: 'inline-flex', gap: '6px', alignItems: 'center' }}>
                          <button
                            type="button"
                            title="View Profile"
                            aria-label="View Profile"
                            onClick={() => setActiveProfileEmp(emp)}
                            style={{
                              width: '28px',
                              height: '28px',
                              borderRadius: '6px',
                              border: '1px solid #E2E8F0',
                              background: '#F8FAFC',
                              color: '#0E7490',
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              cursor: 'pointer',
                              padding: 0,
                              transition: 'all 0.15s ease'
                            }}
                            onMouseEnter={(e) => {
                              e.currentTarget.style.backgroundColor = '#ECFEFF';
                              e.currentTarget.style.borderColor = '#A5F3FC';
                            }}
                            onMouseLeave={(e) => {
                              e.currentTarget.style.backgroundColor = '#F8FAFC';
                              e.currentTarget.style.borderColor = '#E2E8F0';
                            }}
                          >
                            <Eye size={14} />
                          </button>

                          {isCEO && (
                            <button
                              type="button"
                              title="Generate / View Offer Letter"
                              aria-label="Generate / View Offer Letter"
                              onClick={() => {
                                setOfferLetterEmp(emp);
                                setShowOfferLetterModal(true);
                              }}
                              style={{
                                width: '28px',
                                height: '28px',
                                borderRadius: '6px',
                                border: '1px solid #E2E8F0',
                                background: '#F8FAFC',
                                color: '#64748B',
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                cursor: 'pointer',
                                padding: 0,
                                transition: 'all 0.15s ease'
                              }}
                              onMouseEnter={(e) => {
                                e.currentTarget.style.backgroundColor = '#ECFEFF';
                                e.currentTarget.style.borderColor = '#A5F3FC';
                                e.currentTarget.style.color = '#0E7490';
                              }}
                              onMouseLeave={(e) => {
                                e.currentTarget.style.backgroundColor = '#F8FAFC';
                                e.currentTarget.style.borderColor = '#E2E8F0';
                                e.currentTarget.style.color = '#64748B';
                              }}
                            >
                              <FileText size={14} />
                            </button>
                          )}

                          {isCEO && (
                            <button
                              type="button"
                              title="Deactivate & Archive Employee"
                              aria-label="Deactivate Employee"
                              onClick={() => {
                                setDeleteError(null);
                                setDeleteTargetEmps([emp]);
                              }}
                              style={{
                                width: '28px',
                                height: '28px',
                                borderRadius: '6px',
                                border: '1px solid #FEE2E2',
                                background: '#FEF2F2',
                                color: '#EF4444',
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                cursor: 'pointer',
                                padding: 0,
                                transition: 'all 0.15s ease'
                              }}
                              onMouseEnter={(e) => {
                                e.currentTarget.style.backgroundColor = '#FEE2E2';
                                e.currentTarget.style.borderColor = '#FCA5A5';
                                e.currentTarget.style.color = '#DC2626';
                              }}
                              onMouseLeave={(e) => {
                                e.currentTarget.style.backgroundColor = '#FEF2F2';
                                e.currentTarget.style.borderColor = '#FEE2E2';
                                e.currentTarget.style.color = '#EF4444';
                              }}
                            >
                              <Trash2 size={14} />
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
        <StandardTablePagination
          currentPage={safeCurrentPage}
          totalEntries={filteredEmployees.length}
          pageSize={pageSize}
          onPageChange={setCurrentPage}
          onPageSizeChange={setPageSize}
          pageSizeOptions={[5, 10]}
        />
      </div>

      {/* Mobile Count Subheader */}
      <div className="mobile-only-block" style={{ padding: '0 4px 8px 4px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span style={{ fontSize: '0.76rem', fontWeight: 700, color: '#64748B' }}>
            {filteredEmployees.length} Employees
          </span>
        </div>
      </div>

      {/* Mobile Card List View (Mounted only on Mobile < 768px to avoid hidden DOM bloat on Desktop) */}
      {isMobileViewport && (
        <div className="employee-mobile-card-list">
          {isEmployeesLoading && roleScopedEmployees.length === 0 ? (
            <div className="card" style={{ textAlign: 'center', padding: '40px 20px', color: '#64748B', borderRadius: '16px' }}>
              Loading employee directory from database...
            </div>
          ) : employeesError && roleScopedEmployees.length === 0 ? (
            <div className="card" style={{ textAlign: 'center', padding: '40px 20px', color: '#B91C1C', borderRadius: '16px' }}>
              Failed to load employee records. Tap Retry Sync above to reconnect.
            </div>
          ) : filteredEmployees.length === 0 ? (
            <div className="card" style={{ textAlign: 'center', padding: '40px 20px', color: '#64748B', borderRadius: '16px' }}>
              No employees found matching your criteria.
            </div>
          ) : (
            filteredEmployees.map((emp, index) => {
              const avatarColorPalettes = [
                { bg: '#DBEAFE', color: '#1D4ED8' },
                { bg: '#FEF3C7', color: '#D97706' },
                { bg: '#EDE9FE', color: '#7C3AED' },
                { bg: '#CFFAFE', color: '#0E7490' },
                { bg: '#E0F2FE', color: '#0284C7' },
                { bg: '#DCFCE7', color: '#16A34A' }
              ];
              const palette = avatarColorPalettes[index % avatarColorPalettes.length];
              const initials = `${emp.firstName?.[0] || ''}${emp.lastName?.[0] || ''}`.toUpperCase();

              return (
                <div
                  key={emp.id}
                  className="employee-mobile-card"
                  onClick={() => setActiveProfileEmp(emp)}
                >
                  <div
                    className="employee-mobile-avatar"
                    style={{ backgroundColor: palette.bg, color: palette.color }}
                  >
                    {emp.avatar ? (
                      <img src={emp.avatar} alt={emp.firstName} style={{ width: '100%', height: '100%', borderRadius: '9999px', objectFit: 'cover' }} />
                    ) : (
                      <span>{initials}</span>
                    )}
                  </div>

                  <div className="employee-mobile-details">
                    <div className="employee-mobile-name">{emp.firstName} {emp.lastName}</div>
                    <div className="employee-mobile-sub">
                      {emp.employeeId} | {getEmployeeDepartmentDisplay(emp)}
                    </div>
                  </div>

                  <div className="employee-mobile-meta">
                    {(() => {
                      const { pct } = getEmployeeProfileCompletion(emp);
                      return (
                        <span
                          style={{
                            fontSize: '0.73rem',
                            fontWeight: 700,
                            padding: '3px 9px',
                            borderRadius: '999px',
                            backgroundColor: '#ECFEFF',
                            color: '#0E7490',
                            border: '1px solid #CFFAFE'
                          }}
                        >
                          {pct}%
                        </span>
                      );
                    })()}
                    <ChevronRight size={18} color="#94A3B8" />
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* Floating Action Bar per AGENTS.md */}
      {isCEO && (
        <StandardFloatingActionBar
          selectedCount={selectedEmpIds.length}
          onClearSelection={() => setSelectedEmpIds([])}
          onEdit={selectedEmpIds.length === 1 ? () => {
            const emp = filteredEmployees.find(e => e.id === selectedEmpIds[0]);
            if (emp) setActiveProfileEmp(emp);
          } : undefined}
          onDelete={() => {
            if (selectedEmpIds.length > 0) {
              const emps = filteredEmployees.filter(e => selectedEmpIdSet.has(e.id));
              setDeleteTargetEmps(emps);
            }
          }}
          customActions={
            selectedEmpIds.length === 1 ? (
              <button
                type="button"
                className="action-bar-btn"
                onClick={() => {
                  const emp = filteredEmployees.find(e => e.id === selectedEmpIds[0]);
                  if (emp) {
                    setOfferLetterEmp(emp);
                    setShowOfferLetterModal(true);
                  }
                }}
              >
                <FileText size={14} />
                <span>Offer Letter</span>
              </button>
            ) : undefined
          }
        />
      )}

      {/* Add Employee Modal */}
      {isAddModalOpen && (
        <AddEmployeeModal
          isOpen={isAddModalOpen}
          onClose={() => {
            setIsAddModalOpen(false);
            if (onCloseQuickAdd) onCloseQuickAdd();
          }}
          onGenerateOfferLetter={(newEmp) => {
            setIsAddModalOpen(false);
            if (onCloseQuickAdd) onCloseQuickAdd();
            setOfferLetterEmp(newEmp);
            setShowOfferLetterModal(true);
          }}
        />
      )}

      {/* Employee Connected Profile Modal */}
      {activeProfileEmp && (() => {
        const liveEmp = employees.find(e => (e.id && (e.id === activeProfileEmp.id || e.id === activeProfileEmp.employeeId)) || (e.employeeId && (e.employeeId === activeProfileEmp.employeeId || e.employeeId === activeProfileEmp.id))) || activeProfileEmp;
        return (
          <EmployeeProfile
            key={liveEmp.id || liveEmp.employeeId}
            employee={liveEmp}
            onClose={handleCloseProfile}
            onUpdate={handleUpdateProfile}
          />
        );
      })()}

      {/* Offer Letter Generator & Preview Modal */}
      {showOfferLetterModal && (
        <OfferLetterModal
          isOpen={showOfferLetterModal}
          onClose={() => setShowOfferLetterModal(false)}
          initialEmployee={offerLetterEmp}
        />
      )}

      {/* Delete Employee Confirmation & Dependency Check Modal (Single and Multi) */}
      {deleteTargetEmps.length > 0 && (() => {
        const deleteResults = deleteTargetEmps.map(emp => ({
          emp,
          ...canDeleteEmployee(emp.employeeId)
        }));
        const eligibleEmps = deleteResults.filter(r => r.canDelete).map(r => r.emp);
        const blockedEmps = deleteResults.filter(r => !r.canDelete);
        const isSingle = deleteTargetEmps.length === 1;

        const handleConfirmDeletion = async () => {
          if (eligibleEmps.length === 0 || isDeleting || deletingRef.current) return;
          deletingRef.current = true;
          setIsDeleting(true);
          setDeleteError(null);
          try {
            const idsToDelete = eligibleEmps.map(e => e.id || e.employeeId);
            let res: any;
            if (idsToDelete.length === 1) {
              res = await deleteEmployee(idsToDelete[0]);
            } else {
              res = await deleteMultipleEmployees(idsToDelete);
            }
            if (res && res.success === false) {
              setDeleteError(res.error || 'Failed to deactivate employee in database.');
              return;
            }
            setSelectedEmpIds(prev => prev.filter(id => !idsToDelete.includes(id)));
            setDeleteTargetEmps([]);
          } catch (delErr: any) {
            console.error('Deactivation action failed:', delErr);
            setDeleteError(delErr?.message || 'Deactivation failed due to a network error.');
          } finally {
            deletingRef.current = false;
            setIsDeleting(false);
          }
        };

        return (
          <div className="modal-overlay" style={{ zIndex: 20000 }}>
            <div className="modal-content" style={{ maxWidth: '520px', borderRadius: 'var(--radius-dialog)' }}>
              <div className="modal-header" style={{ alignItems: 'flex-start' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                  <div style={{
                    width: '40px',
                    height: '40px',
                    borderRadius: '10px',
                    backgroundColor: eligibleEmps.length > 0 ? '#FEE2E2' : '#FEF3C7',
                    color: eligibleEmps.length > 0 ? '#EF4444' : '#F59E0B',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0
                  }}>
                    {eligibleEmps.length > 0 ? <Trash2 size={20} /> : <AlertCircle size={20} />}
                  </div>
                  <div>
                    <h3 style={{ margin: 0, fontSize: '1.15rem', fontWeight: 700 }}>
                      {isSingle
                        ? (eligibleEmps.length > 0 ? 'Deactivate & Archive Employee' : 'Deactivation Blocked by System')
                        : `Deactivate ${deleteTargetEmps.length} Selected Employees`}
                    </h3>
                    <p style={{ margin: '4px 0 0', fontSize: '0.82rem', color: 'var(--color-text-secondary)' }}>
                      {isSingle
                        ? `User ID: ${deleteTargetEmps[0].employeeId}`
                        : `${eligibleEmps.length} eligible, ${blockedEmps.length} blocked`}
                    </p>
                  </div>
                </div>
                <button
                  className="btn-icon"
                  disabled={isDeleting}
                  onClick={() => {
                    setDeleteError(null);
                    setDeleteTargetEmps([]);
                  }}
                >
                  <X size={18} />
                </button>
              </div>

              <div className="modal-body" style={{ padding: '20px 24px' }}>
                {deleteError && (
                  <div style={{
                    marginBottom: '12px',
                    padding: '10px 12px',
                    borderRadius: '10px',
                    backgroundColor: '#FEF2F2',
                    border: '1px solid #FCA5A5',
                    color: '#B91C1C',
                    fontSize: '0.82rem',
                    fontWeight: 600
                  }}>
                    {deleteError}
                  </div>
                )}

                {eligibleEmps.length > 0 && (
                  <div style={{ marginBottom: blockedEmps.length > 0 ? '16px' : '0' }}>
                    <p style={{ fontSize: '0.92rem', color: 'var(--color-text-primary)', marginBottom: '10px' }}>
                      {isSingle ? (
                        <>Are you sure you want to deactivate and archive <strong>{eligibleEmps[0].firstName} {eligibleEmps[0].lastName}</strong> ({eligibleEmps[0].employeeId})?</>
                      ) : (
                        <>Are you sure you want to deactivate and archive the following <strong>{eligibleEmps.length}</strong> employee(s)?</>
                      )}
                    </p>

                    {!isSingle && (
                      <div style={{
                        maxHeight: '120px',
                        overflowY: 'auto',
                        backgroundColor: '#F8FAFC',
                        border: '1px solid #E2E8F0',
                        borderRadius: '10px',
                        padding: '8px 12px',
                        marginBottom: '12px',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '6px'
                      }}>
                        {eligibleEmps.map(e => (
                          <div key={e.id} style={{ fontSize: '0.84rem', display: 'flex', justifyContent: 'space-between' }}>
                            <span><strong>{e.firstName} {e.lastName}</strong> ({e.department})</span>
                            <span style={{ fontFamily: 'monospace', color: '#64748B' }}>{e.employeeId}</span>
                          </div>
                        ))}
                      </div>
                    )}

                    <div style={{
                      backgroundColor: '#ECFEFF',
                      border: '1px solid #A5F3FC',
                      color: '#0E7490',
                      padding: '12px',
                      borderRadius: 'var(--radius-input)',
                      fontSize: '0.82rem',
                      lineHeight: 1.45
                    }}>
                      <strong>Safe Soft-Deactivation:</strong> Portal login access is immediately revoked and status is set to <strong>Inactive</strong>. All historical attendance, leave, payroll, task, claim, and audit records are permanently preserved in PostgreSQL.
                    </div>
                  </div>
                )}

                {blockedEmps.length > 0 && (
                  <div style={{
                    backgroundColor: '#FFFBEB',
                    border: '1px solid #FEF3C7',
                    color: '#92400E',
                    padding: '14px',
                    borderRadius: 'var(--radius-input)',
                    fontSize: '0.86rem',
                    lineHeight: '1.5'
                  }}>
                    <strong style={{ display: 'block', marginBottom: '6px' }}>
                      {blockedEmps.length} employee(s) cannot be deactivated due to active enterprise dependencies:
                    </strong>
                    <ul style={{ margin: '0 0 0 18px', padding: 0, fontSize: '0.82rem' }}>
                      {blockedEmps.map(b => (
                        <li key={b.emp.id} style={{ marginBottom: '4px' }}>
                          <strong>{b.emp.firstName} {b.emp.lastName}</strong>: {b.reason}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>

              <div className="modal-footer" style={{ padding: '16px 24px', display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={isDeleting}
                  onClick={() => {
                    setDeleteError(null);
                    setDeleteTargetEmps([]);
                  }}
                >
                  Cancel
                </button>
                {eligibleEmps.length > 0 && (
                  <button
                    type="button"
                    className="btn btn-danger"
                    disabled={isDeleting}
                    onClick={handleConfirmDeletion}
                    style={{ display: 'flex', alignItems: 'center', gap: '6px' }}
                  >
                    <Trash2 size={16} />
                    {isDeleting
                      ? 'Deactivating...'
                      : (isSingle ? 'Confirm Deactivation' : `Deactivate ${eligibleEmps.length} Selected`)}
                  </button>
                )}
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
};

