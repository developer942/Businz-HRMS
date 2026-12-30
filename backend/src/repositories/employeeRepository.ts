import crypto from 'crypto';
import bcrypt from 'bcrypt';
import { query, withTransaction, getNonSecretDatabaseIdentity, NonSecretDatabaseIdentity } from '../config/database.js';
import { env } from '../config/env.js';
import { employeeLimitService, isActiveEmployeeRecord } from '../services/employeeLimitService.js';
import { SalaryStructureInput } from '../types/payroll.js';
import { memoryCache } from '../services/cacheService.js';
import { authRepository, BCRYPT_ROUNDS, isBcryptPasswordHash, scrubProfilePasswordFields } from './authRepository.js';
import { refreshSessionRepository } from './refreshSessionRepository.js';
import { generateTemporaryPassword } from '../services/passwordService.js';
import { AccountStatus, CredentialEmailStatus } from '../types/auth.js';
import { mapToCanonicalEmploymentType } from '../validators/employeeValidators.js';
import { normalizeStoredAttendanceMethod, resolveAuthoritativeEmployeeAttendanceMethod } from '../services/attendanceMethodService.js';

export interface EmployeeRecord {
  id: string;
  companyId?: string;
  employeeId: string;
  firstName: string;
  lastName: string;
  email: string;
  department: string;
  departmentId?: string;
  designation: string;
  role?: string;
  roleId?: string;
  role_id?: string;
  systemAccess?: any;
  basicSalary: number;
  grossSalary: number;
  da?: number;
  conveyance?: number;
  hra?: number;
  withPf?: boolean;
  bankName?: string;
  accountNumber?: string;
  ifscCode?: string;
  authUserId?: string;
  mustChangePassword?: boolean;
  accountStatus?: AccountStatus;
  credentialEmailStatus?: CredentialEmailStatus;
  credentialEmailSentAt?: string;
  lastLoginAt?: string;
  status?: string;
  isArchived?: boolean;
  deactivatedAt?: string | null;
  deactivatedBy?: string | null;
  phone?: string;
  branch?: string;
  joiningDate?: string;
  attendanceMethod?: string;
  canonicalAttendanceMethod?: string;
  gpsAllowed?: boolean;
  workShift?: string;
  upcomingShift?: string | null;
  upcomingShiftEffectiveFrom?: string | null;
  shiftEffectiveFrom?: string;
  salaryEffectiveFrom?: string;
  shiftId?: string;
  rowVersion?: number;
  dob?: string;
  gender?: string;
  employmentType?: string;
  workLocation?: string;
  reportingManagerId?: string;
  reportingManagerName?: string;
  shiftDetails?: any;
  panNumber?: string;
  uanNumber?: string;
  addressLine1?: string;
  addressLine2?: string;
  city?: string;
  state?: string;
  country?: string;
  pincode?: string;
  highestQualification?: string;
  degreeName?: string;
  specialization?: string;
  university?: string;
  yearOfPassing?: number;
  gradePercentage?: number;
  experienceProfile?: string;
  totalExperience?: number;
  previousCompany?: string;
  previousDesignation?: string;
  previousDepartment?: string;
  employmentStartDate?: string;
  employmentEndDate?: string;
  lastDrawnSalary?: number;
  previousCompanyLocation?: string;
  currentAddress?: any;
  permanentAddress?: any;
  emergencyContact?: any;
  educationalDetails?: any;
  experienceDetails?: any;
  professionalDetails?: any;
  bankDetails?: any;
  salaryDetails?: any;
  allowances?: any;
  payrollEligible?: boolean;
  profile_data?: any;
}

export interface EmployeeSalaryStructureRecord extends SalaryStructureInput {
  id: string;
  employeeId: string;
  effectiveFrom: string;
  effectiveTo?: string | null;
  isActive: boolean;
  withPf?: boolean;
}

export interface EmployeeAuditEntry {
  id: string;
  source: 'PROFILE' | 'AUTH';
  action: string;
  employeeId: string;
  employeeCode: string;
  actorUserId: string;
  performedBy: string;
  changedFields: string[];
  oldValues?: Record<string, any> | null;
  newValues?: Record<string, any> | null;
  effectiveDates?: Record<string, any> | null;
  operationResult: string;
  requestId?: string | null;
  timestamp: string;
}

export interface DirectoryIntegritySummary {
  databaseIdentity: NonSecretDatabaseIdentity;
  counts: {
    totalEmployees: number;
    activeEmployees: number;
    inactiveEmployees: number;
    onLeaveEmployees: number;
    terminatedEmployees: number;
    archivedEmployees: number;
    orphanedDepartmentRefs: number;
    orphanedManagerRefs: number;
    duplicateEmployeeCodes: number;
    duplicateEmails: number;
  };
  checkedAt: string;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID_REGEX.test(v.trim());

const formatDbDateIso = (val: unknown): string | undefined => {
  if (val === null || val === undefined || val === '') return undefined;
  if (val instanceof Date) {
    if (Number.isNaN(val.getTime())) return undefined;
    const y = val.getFullYear();
    const m = String(val.getMonth() + 1).padStart(2, '0');
    const d = String(val.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  const raw = String(val).trim();
  if (!raw) return undefined;
  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return raw.slice(0, 10);
  const dmy = raw.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (dmy) {
    return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
  }
  const parsed = new Date(raw);
  if (!Number.isNaN(parsed.getTime()) && /\d{4}/.test(raw)) {
    const y = parsed.getFullYear();
    const m = String(parsed.getMonth() + 1).padStart(2, '0');
    const d = String(parsed.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return undefined;
};

const isUnmockedTestEnv = (): boolean =>
  process.env.USE_REAL_DB_IN_TEST !== 'true' &&
  !process.env.STAGING_PG_URL &&
  (process.env.NODE_ENV === 'test' || process.env.VITEST === 'true') &&
  !(query as any)?.mock &&
  !(withTransaction as any)?.mock;

const ROLE_KEY_MAP: Record<string, string> = {
  'super admin': 'super_admin',
  'super_admin': 'super_admin',
  'ceo': 'ceo',
  'management': 'ceo',
  'erp administrator': 'super_admin',
  'admin': 'hr_admin',
  'hr': 'hr_admin',
  'hr admin': 'hr_admin',
  'hr manager': 'hr_admin',
  'hr_admin': 'hr_admin',
  'finance manager': 'finance_manager',
  'finance_manager': 'finance_manager',
  'accounts': 'finance_manager',
  'accountant': 'finance_manager',
  'department manager': 'dept_manager',
  'dept manager': 'dept_manager',
  'dept_manager': 'dept_manager',
  'employee': 'employee',
};

const invalidateAllEmployeeCaches = (identity?: { id?: string; employeeId?: string; email?: string; companyId?: string }) => {
  const companySlug = identity?.companyId ? String(identity.companyId).trim().toLowerCase() : '';
  if (companySlug) {
    memoryCache.invalidatePattern(`emp_${companySlug}_`);
    memoryCache.invalidatePattern(`ss_${companySlug}_`);
    memoryCache.invalidate(`employees_all_records_${companySlug}`);
    memoryCache.invalidate(`employees_all_active_${companySlug}`);
    memoryCache.invalidatePattern(`emp_any_`);
    memoryCache.invalidatePattern(`ss_any_`);
  } else {
    memoryCache.invalidatePattern('emp_');
    memoryCache.invalidatePattern('ss_');
    memoryCache.invalidatePattern('employees_');
  }
  memoryCache.invalidate('employees_all_records_all');
  memoryCache.invalidate('employees_all_active_all');
  memoryCache.invalidate('employees_all_active');
  if (identity) {
    authRepository.invalidateUserCache(identity);
  } else {
    authRepository.invalidateUserCache();
  }
};

const stripAllSecretsDeep = (raw: unknown): any => {
  if (!raw || typeof raw !== 'object') return raw;
  if (Array.isArray(raw)) return raw.map(stripAllSecretsDeep);
  const cleaned = scrubProfilePasswordFields(raw as Record<string, any>);
  delete cleaned.portal_password;
  delete cleaned.temporaryPassword;
  delete cleaned.temporary_password;
  delete cleaned.refreshToken;
  delete cleaned.setupToken;
  delete cleaned.accessToken;
  delete cleaned.token;
  return cleaned;
};

export function mapDbRowToEmployee(data: any): EmployeeRecord {
  const profile = stripAllSecretsDeep(
    typeof data.profile_data === 'object' && data.profile_data !== null ? { ...data.profile_data } : {}
  );
  const basic = Number(data.basic_salary ?? profile.basicSalary) || 0;
  const explicitCtc = Number(profile.salaryDetails?.monthlyCtc || profile.monthlyCtc || data.gross_salary || profile.grossSalary || 0);
  const derivedCtc = explicitCtc > 0 ? explicitCtc : (basic > 0 ? Math.round(basic / 0.4) : 0);
  const gross = derivedCtc > 0 ? derivedCtc : (basic > 0 ? Math.round(basic / 0.4) : 0);
  const todayIso = new Date().toISOString().slice(0, 10);
  const rawUpcomingShift = profile.upcomingShift || profile.shiftDetails?.upcomingShift || null;
  const rawUpcomingEffectiveFrom = profile.upcomingShiftEffectiveFrom || profile.shiftDetails?.upcomingShiftEffectiveFrom || null;
  const isUpcomingDue = Boolean(rawUpcomingShift && rawUpcomingEffectiveFrom && String(rawUpcomingEffectiveFrom).slice(0, 10) <= todayIso);
  const resolvedWorkShift = isUpcomingDue
    ? rawUpcomingShift
    : (data.work_shift || profile.workShift || profile.shiftDetails?.assignedShift || undefined);
  const resolvedUpcomingShift = isUpcomingDue ? null : rawUpcomingShift;
  const resolvedUpcomingEffectiveFrom = isUpcomingDue ? null : rawUpcomingEffectiveFrom;

  const resolvedHra = Number(data.allowances_hra ?? profile.allowances?.hra ?? profile.salaryDetails?.hra ?? (derivedCtc > 0 ? Math.round(derivedCtc * 0.35) : 0));
  const resolvedTransport = Number(data.allowances_transport ?? profile.allowances?.transport ?? profile.salaryDetails?.conveyance ?? (derivedCtc > 0 ? Math.round(derivedCtc * 0.05) : 0));
  const resolvedDa = Number(profile.allowances?.da ?? profile.salaryDetails?.da ?? (derivedCtc > 0 ? Math.round(derivedCtc * 0.20) : 0));
  const resolvedMedical = Number(data.allowances_medical ?? profile.allowances?.medical ?? 0);
  const resolvedSpecial = Number(data.allowances_special ?? profile.allowances?.special ?? 0);

  // Avoid doubling heavy base64 avatar/document payloads in both top-level and nested profile_data
  const slimProfileData = { ...profile };
  delete slimProfileData.avatar;
  delete slimProfileData.avatar_url;
  delete slimProfileData.documents;

  const ROLE_UUID_TO_CANONICAL: Record<string, string> = {
    '42a8b0c3-22e5-40a0-bf78-2dd14475c6d6': 'CEO',
    'c4f29eb9-d1ae-4d1e-a7ff-15908b2afd59': 'Super Admin',
    '778f15fb-584e-4452-9768-eb305fd09966': 'HR Manager',
    'd89d1984-d3ff-4d30-9f0e-3cda85b32e0a': 'Finance Manager',
    'eba38dd1-c2c8-4ca9-9cb4-e64292100d09': 'Department Manager',
    '965e3410-4ab8-4930-9740-89aa34216ac3': 'Employee',
  };
  const roleIdStr = String(data.role_id || profile.roleId || '').trim().toLowerCase();
  const explicitRoleFromProfile = String(profile.systemAccess?.role || profile.role || '').trim();
  const resolvedRole =
    (roleIdStr && ROLE_UUID_TO_CANONICAL[roleIdStr] && ROLE_UUID_TO_CANONICAL[roleIdStr] !== 'Employee'
      ? ROLE_UUID_TO_CANONICAL[roleIdStr]
      : undefined) ||
    explicitRoleFromProfile ||
    (roleIdStr && ROLE_UUID_TO_CANONICAL[roleIdStr]) ||
    'Employee';

  const mapped: EmployeeRecord = {
    ...profile,
    id: data.id,
    companyId: data.company_id || profile.companyId || 'company-a',
    employeeId: data.employee_id,
    firstName: data.first_name || profile.firstName || '',
    lastName: data.last_name || profile.lastName || '',
    email: data.email || profile.email || '',
    department: data.department_name || data.department?.name || data.departments?.name || profile.department || (typeof data.department === 'string' ? data.department : '') || 'General',
    departmentId: data.department_id || profile.departmentId || undefined,
    designation: data.designation || profile.designation || 'Staff',
    role: resolvedRole,
    roleId: data.role_id || undefined,
    role_id: data.role_id || undefined,
    reportingManagerId: data.reporting_manager_id || profile.reportingManagerId || undefined,
    reportingManagerName: data.reporting_manager_name || profile.reportingManagerName || undefined,
    employmentType: profile.employmentType || data.employment_type || 'Full-Time',
    dob: formatDbDateIso(data.dob) || formatDbDateIso(profile.dob) || undefined,
    gender: data.gender || profile.gender || undefined,
    basicSalary: basic,
    grossSalary: gross,
    allowances: {
      hra: resolvedHra,
      transport: resolvedTransport,
      medical: resolvedMedical,
      special: resolvedSpecial,
      da: resolvedDa,
      conveyance: resolvedTransport,
    },
    bankName: data.bank_name || profile.bankDetails?.bankName || undefined,
    accountNumber: data.account_number || profile.bankDetails?.accountNumber || undefined,
    ifscCode: data.ifsc_code || profile.bankDetails?.ifscCode || undefined,
    bankDetails: {
      ...(profile.bankDetails || {}),
      bankName: data.bank_name || profile.bankDetails?.bankName || '',
      accountNumber: data.account_number || profile.bankDetails?.accountNumber || '',
      ifscCode: data.ifsc_code || profile.bankDetails?.ifscCode || '',
      branch: data.branch || profile.bankDetails?.branch || '',
    },
    salaryDetails: {
      ...(profile.salaryDetails || {}),
      monthlyCtc: derivedCtc,
      basicSalary: basic,
      hra: resolvedHra,
      da: resolvedDa,
      conveyance: resolvedTransport,
      withPf: profile.salaryDetails?.withPf ?? true,
      salaryScheme: profile.salaryDetails?.salaryScheme || 'WITH_PF',
      panNumber: data.pan_number || profile.salaryDetails?.panNumber || profile.panNumber || '',
      uanNumber: data.uan_number || profile.salaryDetails?.uanNumber || profile.uanNumber || '',
    },
    mustChangePassword: data.must_change_password ?? false,
    accountStatus: data.account_status || (data.status === 'Active' ? 'ACTIVE' : 'DEACTIVATED'),
    credentialEmailStatus: data.credential_email_status,
    credentialEmailSentAt: data.credential_email_sent_at,
    lastLoginAt: data.last_login_at,
    status: data.status || profile.status || 'Active',
    isArchived: Boolean(data.is_archived ?? profile.isArchived ?? false),
    deactivatedAt: data.deactivated_at || null,
    deactivatedBy: data.deactivated_by || null,
    payrollEligible: data.payroll_eligible !== undefined ? Boolean(data.payroll_eligible) : !['Inactive', 'Terminated'].includes(String(data.status || 'Active')),
    phone: data.phone || profile.phone || undefined,
    branch: data.branch || profile.workLocation || undefined,
    workLocation: data.branch || profile.workLocation || undefined,
    joiningDate: formatDbDateIso(data.joining_date) || formatDbDateIso(profile.joiningDate) || undefined,
    attendanceMethod: resolveAuthoritativeEmployeeAttendanceMethod(data).label,
    canonicalAttendanceMethod: resolveAuthoritativeEmployeeAttendanceMethod(data).canonical,
    gpsAllowed: data.gps_allowed ?? profile.gpsAllowed ?? true,
    workShift: resolvedWorkShift,
    upcomingShift: resolvedUpcomingShift,
    upcomingShiftEffectiveFrom: resolvedUpcomingEffectiveFrom,
    shiftEffectiveFrom: profile.shiftEffectiveFrom || profile.shiftDetails?.effectiveFrom || undefined,
    salaryEffectiveFrom: profile.salaryEffectiveFrom || profile.salaryDetails?.effectiveFrom || undefined,
    shiftDetails: {
      ...(profile.shiftDetails || {}),
      assignedShift: resolvedWorkShift || profile.shiftDetails?.assignedShift || 'General Shift',
      shiftType: resolvedWorkShift || profile.shiftDetails?.shiftType || 'General Shift',
      upcomingShift: resolvedUpcomingShift,
      upcomingShiftEffectiveFrom: resolvedUpcomingEffectiveFrom,
    },
    shiftId: data.shift_id || undefined,
    panNumber: data.pan_number || profile.salaryDetails?.panNumber || undefined,
    uanNumber: data.uan_number || profile.salaryDetails?.uanNumber || undefined,
    addressLine1: data.address_line1 || profile.currentAddress?.line1 || undefined,
    addressLine2: data.address_line2 || profile.currentAddress?.line2 || undefined,
    city: data.city || profile.currentAddress?.city || undefined,
    state: data.state || profile.currentAddress?.state || undefined,
    country: data.country || profile.currentAddress?.country || undefined,
    pincode: data.pincode || profile.currentAddress?.pincode || undefined,
    currentAddress: {
      ...(profile.currentAddress || {}),
      line1: data.address_line1 || profile.currentAddress?.line1 || '',
      line2: data.address_line2 || profile.currentAddress?.line2 || '',
      city: data.city || profile.currentAddress?.city || '',
      state: data.state || profile.currentAddress?.state || '',
      country: data.country || profile.currentAddress?.country || 'India',
      pincode: data.pincode || profile.currentAddress?.pincode || '',
    },
    permanentAddress: profile.permanentAddress || {
      sameAsCurrent: true,
      line1: data.address_line1 || profile.currentAddress?.line1 || '',
      line2: data.address_line2 || profile.currentAddress?.line2 || '',
      city: data.city || profile.currentAddress?.city || '',
      state: data.state || profile.currentAddress?.state || '',
      country: data.country || profile.currentAddress?.country || 'India',
      pincode: data.pincode || profile.currentAddress?.pincode || '',
    },
    emergencyContact: profile.emergencyContact || {
      name: (data as any).emergency_contact_name || '',
      relationship: (data as any).emergency_contact_relationship || 'Parent',
      mobile: (data as any).emergency_contact_phone || '',
      alternateMobile: '',
    },
    highestQualification: data.highest_qualification || profile.educationalDetails?.highestQualification || undefined,
    degreeName: data.degree_name || profile.educationalDetails?.degreeName || undefined,
    specialization: data.specialization || profile.educationalDetails?.specialization || undefined,
    university: data.university || profile.educationalDetails?.university || undefined,
    yearOfPassing: data.year_of_passing || profile.educationalDetails?.yearOfPassing || undefined,
    gradePercentage: data.grade_percentage != null ? Number(data.grade_percentage) : (profile.educationalDetails?.gradePercentage || undefined),
    experienceProfile: data.experience_profile || profile.experienceDetails?.experienceType || undefined,
    totalExperience: data.total_experience != null ? Number(data.total_experience) : (profile.experienceDetails?.totalExperience || undefined),
    previousCompany: data.previous_company || profile.experienceDetails?.previousCompany || undefined,
    previousDesignation: data.previous_designation || profile.experienceDetails?.previousDesignation || undefined,
    previousDepartment: data.previous_department || profile.experienceDetails?.previousDepartment || undefined,
    employmentStartDate: formatDbDateIso(data.employment_start_date) || formatDbDateIso(profile.experienceDetails?.startDate) || undefined,
    employmentEndDate: formatDbDateIso(data.employment_end_date) || formatDbDateIso(profile.experienceDetails?.endDate) || undefined,
    lastDrawnSalary: data.last_drawn_salary != null ? Number(data.last_drawn_salary) : (profile.experienceDetails?.lastDrawnSalary || undefined),
    previousCompanyLocation: data.previous_company_location || profile.experienceDetails?.companyLocation || undefined,
    rowVersion: Number(data.row_version ?? profile.rowVersion ?? 1),
    profile_data: slimProfileData,
  };

  // Guarantee zero password/secret exposure on every mapped employee object
  delete (mapped as any).password;
  delete (mapped as any).portalPassword;
  delete (mapped as any).portal_password;
  delete (mapped as any).plainPassword;
  delete (mapped as any).passwordHash;
  delete (mapped as any).password_hash;
  delete (mapped as any).temporaryPassword;

  return mapped;
}

export class EmployeeRepository {
  async getEmployeeById(idOrEmpId: string, companyId?: string): Promise<EmployeeRecord | null> {
    if (!idOrEmpId || typeof idOrEmpId !== 'string') return null;
    const cleanId = idOrEmpId.trim();
    if (!cleanId) return null;

    const cleanCompany = companyId ? companyId.trim() : '';
    const scopeSlug = cleanCompany ? cleanCompany.toLowerCase() : 'any';
    const cacheKey = `emp_${scopeSlug}_${cleanId.toLowerCase()}`;
    const cached = memoryCache.get<EmployeeRecord>(cacheKey);
    if (cached) return cached;

    if (isUnmockedTestEnv()) return null;

    const params: unknown[] = [cleanId];
    let companyClause = '';
    if (cleanCompany) {
      params.push(cleanCompany);
      companyClause = ` AND e.company_id = $2`;
    }

    const result = await query(
      `SELECT e.*, d.name AS department_name
         FROM public.employees e
         LEFT JOIN public.departments d ON d.id = e.department_id
        WHERE (e.id::text = $1 OR LOWER(e.employee_id) = LOWER($1))${companyClause}
        LIMIT 1`,
      params
    );

    const row = result.rows[0];
    if (!row) return null;

    const emp = mapDbRowToEmployee(row);
    const empCompanySlug = String(emp.companyId || 'company-a').trim().toLowerCase();
    memoryCache.set(cacheKey, emp, 30000);
    if (emp.id) memoryCache.set(`emp_${empCompanySlug}_${emp.id.toLowerCase()}`, emp, 30000);
    if (emp.employeeId) memoryCache.set(`emp_${empCompanySlug}_${emp.employeeId.toLowerCase()}`, emp, 30000);
    return emp;
  }

  async findByEmail(email: string, companyId?: string): Promise<EmployeeRecord | null> {
    if (!email) return null;
    const clean = email.toLowerCase().trim();
    if (!clean || isUnmockedTestEnv()) return null;

    const params: unknown[] = [clean];
    const companyClause = companyId ? (params.push(companyId.trim()), ` AND e.company_id = $2`) : '';
    const result = await query(
      `SELECT e.*, d.name AS department_name
         FROM public.employees e
         LEFT JOIN public.departments d ON d.id = e.department_id
        WHERE LOWER(TRIM(e.email::text)) = LOWER($1)${companyClause}
        LIMIT 1`,
      params
    );
    return result.rows[0] ? mapDbRowToEmployee(result.rows[0]) : null;
  }

  async findByEmployeeId(empId: string, companyId?: string): Promise<EmployeeRecord | null> {
    if (!empId) return null;
    const clean = empId.trim();
    if (!clean || isUnmockedTestEnv()) return null;

    const params: unknown[] = [clean];
    const companyClause = companyId ? (params.push(companyId.trim()), ` AND e.company_id = $2`) : '';
    const result = await query(
      `SELECT e.*, d.name AS department_name
         FROM public.employees e
         LEFT JOIN public.departments d ON d.id = e.department_id
        WHERE LOWER(TRIM(e.employee_id)) = LOWER($1)${companyClause}
        LIMIT 1`,
      params
    );
    return result.rows[0] ? mapDbRowToEmployee(result.rows[0]) : null;
  }

  /**
   * Authoritative PostgreSQL directory read.
   * Defaults to returning ALL statuses (Active, Inactive, On Leave, Terminated) so employees
   * never disappear when their status changes or when filters request inactive records.
   */
  async getAllEmployees(options: { includeInactive?: boolean; companyId?: string } = {}): Promise<EmployeeRecord[]> {
    const includeInactive = options.includeInactive ?? true;
    const companyFilter = options.companyId ? options.companyId.trim() : '';
    const cacheKey = includeInactive
      ? `employees_all_records_${companyFilter || 'all'}`
      : `employees_all_active_${companyFilter || 'all'}`;

    const cached = memoryCache.get<EmployeeRecord[]>(cacheKey);
    if (cached) return cached;

    if (isUnmockedTestEnv()) return [];

    const conditions: string[] = [];
    const params: unknown[] = [];

    if (!includeInactive) {
      conditions.push(`e.status = 'Active'`);
    }
    if (companyFilter) {
      params.push(companyFilter);
      conditions.push(`e.company_id = $${params.length}`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const result = await query(
      `SELECT e.*, d.name AS department_name
         FROM public.employees e
         LEFT JOIN public.departments d ON d.id = e.department_id
         ${whereClause}
        ORDER BY e.created_at ASC, e.employee_id ASC`,
      params
    );

    const list = result.rows
      .filter(
        d =>
          d.employee_id !== 'EMP-000' &&
          !['admin@businz.com', 'developer@businz.com'].includes(String(d.email || '').toLowerCase())
      )
      .map(mapDbRowToEmployee);

    memoryCache.set(cacheKey, list, 30000);
    return list;
  }

  private resolveSalaryStructureFromRow(
    emp: EmployeeRecord,
    data: any | null,
    asOfDate: string
  ): EmployeeSalaryStructureRecord | null {
    const profileData = (emp as any).profile_data || {};
    const sd = (emp as any).salaryDetails || profileData.salaryDetails || {};
    const resolveProfileWithPf = (): boolean | undefined => {
      const scheme = String(sd.salaryScheme || profileData.salaryScheme || '').trim().toUpperCase();
      if (scheme === 'WITHOUT_PF') return false;
      if (scheme === 'WITH_PF') return true;
      if (sd.withPf !== undefined) return Boolean(sd.withPf);
      if ((emp as any).withPf !== undefined) return Boolean((emp as any).withPf);
      if (profileData.withPf !== undefined) return Boolean(profileData.withPf);
      return undefined;
    };

    if (data) {
      const cv = data.component_values && typeof data.component_values === 'object' ? data.component_values : {};
      const cvCtc = Number(cv.monthlyCtc || 0);
      const rawMs = Number(data.monthly_salary) || 0;
      // Prevent 1-rupee rounding-sum drift (e.g., Vivek VRM-033: 7196+3598+900+6297=17991 vs approved monthlyCtc=17990)
      const authoritativeSalary = cvCtc > 0 && Math.abs(rawMs - cvCtc) <= 5 ? cvCtc : (rawMs || cvCtc);

      // Respect explicit salary_scheme over SQL column DEFAULT TRUE when salary_scheme is NULL (e.g., Sherlin VRM-047)
      const ssScheme = String(data.salary_scheme || '').trim().toUpperCase();
      const resolvedWithPf =
        ssScheme === 'WITHOUT_PF'
          ? false
          : ssScheme === 'WITH_PF'
            ? true
            : (resolveProfileWithPf() ?? (data.with_pf !== undefined && data.with_pf !== null ? Boolean(data.with_pf) : undefined));

      return {
        id: data.id,
        employeeId: emp.employeeId,
        monthlySalary: authoritativeSalary,
        basicPercentage: Number(data.basic_percentage) || 40,
        daPercentage: Number(data.da_percentage) || 20,
        conveyancePercentage: Number(data.conveyance_percentage) || 5,
        hraPercentage: Number(data.hra_percentage) || 35,
        effectiveFrom: data.effective_from ? String(data.effective_from).slice(0, 10) : asOfDate,
        effectiveTo: data.effective_to ? String(data.effective_to).slice(0, 10) : null,
        isActive: Boolean(data.is_active),
        withPf: resolvedWithPf,
      };
    }

    // Fallback for active salaried employees who do not yet have a salary_structures row (23 live employees)
    const pdCtc = Number(sd.monthlyCtc || 0);
    const flatBasic = Number((emp as any).basicSalary ?? (emp as any).basic_salary ?? 0);
    const fallbackCtc = pdCtc > 0 ? pdCtc : (flatBasic > 0 ? Math.round(flatBasic / 0.4) : 0);
    if (fallbackCtc <= 0) return null;

    return {
      id: `profile-ctc-${emp.id}`,
      employeeId: emp.employeeId,
      monthlySalary: fallbackCtc,
      basicPercentage: 40,
      daPercentage: 20,
      conveyancePercentage: 5,
      hraPercentage: 35,
      effectiveFrom: emp.joiningDate ? String(emp.joiningDate).slice(0, 10) : asOfDate,
      effectiveTo: null,
      isActive: true,
      withPf: resolveProfileWithPf() ?? true,
    };
  }

  /**
   * Bulk-loads active salary structures for all given employees in a single SQL query
   * to avoid N+1 database round-trips during payroll batch processing.
   */
  async getSalaryStructuresForEmployees(
    employees: EmployeeRecord[],
    asOfDate = new Date().toISOString().slice(0, 10),
    companyId?: string
  ): Promise<Map<string, EmployeeSalaryStructureRecord>> {
    const result = new Map<string, EmployeeSalaryStructureRecord>();
    if (!employees || employees.length === 0 || isUnmockedTestEnv()) return result;

    const cleanCompany = companyId ? companyId.trim() : undefined;
    const rowsByEmpUuid = new Map<string, any[]>();

    try {
      const empUuids = employees.map(e => String(e.id || '').trim()).filter(Boolean);
      if (empUuids.length > 0) {
        const res = cleanCompany
          ? await query(
              `SELECT *
                 FROM public.salary_structures
                WHERE company_id = $1
                  AND is_active = TRUE
                ORDER BY effective_from DESC, updated_at DESC NULLS LAST`,
              [cleanCompany]
            )
          : await query(
              `SELECT *
                 FROM public.salary_structures
                WHERE employee_id = ANY($1::uuid[])
                  AND is_active = TRUE
                ORDER BY effective_from DESC, updated_at DESC NULLS LAST`,
              [empUuids]
            );
        for (const row of res.rows || []) {
          const k = String(row.employee_id || '').trim().toLowerCase();
          if (!k) continue;
          const bucket = rowsByEmpUuid.get(k);
          if (bucket) bucket.push(row);
          else rowsByEmpUuid.set(k, [row]);
        }
      }
    } catch {
      // Fall back gracefully to profile-derived structures if query fails
    }

    const scopeSlug = cleanCompany ? cleanCompany.toLowerCase() : 'any';
    for (const emp of employees) {
      const empUuidLow = String(emp.id || '').trim().toLowerCase();
      const rows = rowsByEmpUuid.get(empUuidLow) || [];
      const toIso = (v: any): string | null => {
        if (!v) return null;
        if (v instanceof Date) return v.toISOString().slice(0, 10);
        return String(v).slice(0, 10);
      };
      // Match getSalaryStructure precedence: effective_from <= asOfDate AND (effective_to IS NULL OR effective_to >= asOfDate), ordered DESC
      let chosen = rows.find(r => {
        const from = toIso(r.effective_from);
        const to = toIso(r.effective_to);
        return (!from || from <= asOfDate) && (!to || to >= asOfDate);
      }) || null;
      // Fallback: earliest active effective_from (matching ORDER BY effective_from ASC, updated_at DESC LIMIT 1)
      if (!chosen && rows.length > 0) {
        const sortedAsc = [...rows].sort((a, b) => {
          const fa = toIso(a.effective_from) || '';
          const fb = toIso(b.effective_from) || '';
          if (fa !== fb) return fa.localeCompare(fb);
          const ua = a.updated_at ? new Date(a.updated_at).getTime() : 0;
          const ub = b.updated_at ? new Date(b.updated_at).getTime() : 0;
          return ub - ua;
        });
        chosen = sortedAsc[0] || null;
      }

      const resolved = this.resolveSalaryStructureFromRow(emp, chosen, asOfDate);
      if (resolved) {
        result.set(emp.employeeId, resolved);
        memoryCache.set(`ss_${scopeSlug}_${emp.employeeId.trim()}_${asOfDate}`, resolved, 30000);
      }
    }

    return result;
  }

  async getSalaryStructure(employeeId: string, asOfDate = new Date().toISOString().slice(0, 10), companyId?: string): Promise<EmployeeSalaryStructureRecord | null> {
    if (!employeeId) return null;
    const cleanId = employeeId.trim();
    const scopeSlug = companyId ? companyId.trim().toLowerCase() : 'any';
    const cacheKey = `ss_${scopeSlug}_${cleanId}_${asOfDate}`;
    const cached = memoryCache.get<EmployeeSalaryStructureRecord>(cacheKey);
    if (cached) return cached;

    const emp = await this.getEmployeeById(cleanId, companyId);
    if (!emp || isUnmockedTestEnv()) return null;

    let data: any = null;
    try {
      const res = await query(
        `SELECT *
           FROM public.salary_structures
          WHERE employee_id = $1::uuid
            AND is_active = TRUE
            AND effective_from <= $2::date
            AND (effective_to IS NULL OR effective_to >= $2::date)
          ORDER BY effective_from DESC, updated_at DESC NULLS LAST
          LIMIT 1`,
        [emp.id, asOfDate]
      );
      data = res.rows[0] || null;
      if (!data) {
        // Fallback to active salary_structures row (e.g. effective_from recorded on revision date like 2026-12-01)
        const fallbackRes = await query(
          `SELECT *
             FROM public.salary_structures
            WHERE employee_id = $1::uuid
              AND is_active = TRUE
            ORDER BY effective_from ASC, updated_at DESC NULLS LAST
            LIMIT 1`,
          [emp.id]
        );
        data = fallbackRes.rows[0] || null;
      }
    } catch {
      data = null;
    }

    const resolved = this.resolveSalaryStructureFromRow(emp, data, asOfDate);
    if (resolved) {
      memoryCache.set(cacheKey, resolved, 30000);
    }
    return resolved;
  }

  async saveSalaryStructure(
    employeeId: string,
    structure: SalaryStructureInput & { effectiveFrom?: string; effectiveTo?: string | null },
    companyId?: string
  ): Promise<EmployeeSalaryStructureRecord> {
    const emp = await this.getEmployeeById(employeeId, companyId);
    const key = emp ? emp.employeeId : employeeId;
    const effectiveCompanyId = emp?.companyId || companyId || 'company-a';

    const record: EmployeeSalaryStructureRecord = {
      id: `ss-${key}-${Date.now()}`,
      employeeId: key,
      monthlySalary: structure.monthlySalary,
      basicPercentage: structure.basicPercentage,
      daPercentage: structure.daPercentage,
      conveyancePercentage: structure.conveyancePercentage,
      hraPercentage: structure.hraPercentage,
      withPf: structure.withPf !== undefined ? structure.withPf : (emp?.withPf !== undefined ? emp.withPf : true),
      effectiveFrom: structure.effectiveFrom || new Date().toISOString().split('T')[0],
      effectiveTo: structure.effectiveTo || null,
      isActive: true,
    };

    if (emp && !isUnmockedTestEnv()) {
      const savedId = await withTransaction(async client => {
        await client.query(
          `UPDATE public.salary_structures
              SET effective_to = $2::date - 1, updated_at = NOW()
            WHERE employee_id = $1::uuid
              AND effective_from < $2::date
              AND (effective_to IS NULL OR effective_to >= $2::date)`,
          [emp.id, record.effectiveFrom]
        );
        const inserted = await client.query(
          `INSERT INTO public.salary_structures (
             employee_id, monthly_salary, basic_percentage, da_percentage,
             conveyance_percentage, hra_percentage, effective_from, effective_to, is_active, company_id
           )
           VALUES ($1::uuid, $2, $3, $4, $5, $6, $7::date, $8::date, TRUE, $9)
           RETURNING id`,
          [
            emp.id,
            structure.monthlySalary,
            structure.basicPercentage,
            structure.daPercentage,
            structure.conveyancePercentage,
            structure.hraPercentage,
            record.effectiveFrom,
            record.effectiveTo,
            effectiveCompanyId,
          ]
        );
        return inserted.rows[0]?.id;
      });
      if (savedId) record.id = savedId;
    }

    memoryCache.invalidatePattern(`ss_${effectiveCompanyId.toLowerCase()}_`);
    memoryCache.invalidatePattern('ss_any_');
    return record;
  }

  async getEmployees(filters?: {
    department?: string;
    status?: string;
    search?: string;
    companyId?: string;
    includeInactive?: boolean;
  }): Promise<EmployeeRecord[]> {
    const includeInactive =
      filters?.includeInactive !== undefined
        ? filters.includeInactive
        : !(filters?.status && filters.status.toLowerCase() === 'active');

    let list = await this.getAllEmployees({
      includeInactive,
      companyId: filters?.companyId,
    });

    if (filters?.department && filters.department !== 'All') {
      const expectedDept = filters.department.trim().toLowerCase();
      list = list.filter(e => String(e.department || '').trim().toLowerCase() === expectedDept);
    }

    if (filters?.status && filters.status !== 'All') {
      const expected = filters.status.trim().toLowerCase();
      list = list.filter(e => {
        const s = String(e.status || '').trim().toLowerCase();
        if (expected === 'inactive') {
          return s === 'inactive' || s === 'terminated' || String(e.accountStatus || '').toUpperCase() === 'DEACTIVATED';
        }
        return s === expected;
      });
    }

    if (filters?.search && filters.search.trim()) {
      const q = filters.search.trim().toLowerCase();
      list = list.filter(e => {
        const fullName = `${e.firstName || ''} ${e.lastName || ''}`.trim().toLowerCase();
        return (
          fullName.includes(q) ||
          String(e.firstName || '').toLowerCase().includes(q) ||
          String(e.lastName || '').toLowerCase().includes(q) ||
          String(e.employeeId || '').toLowerCase().includes(q) ||
          String(e.email || '').toLowerCase().includes(q) ||
          String(e.designation || '').toLowerCase().includes(q)
        );
      });
    }

    return list;
  }

  /**
   * Atomically creates a new employee record + bcrypt login credentials + role + department +
   * optional initial shift assignment + optional initial salary structure + immutable CREATE audit log
   * inside a single PostgreSQL transaction.
   * Zero plaintext passwords are stored in profile_data, company_settings, or audit logs.
   */
  async createEmployee(
    data: Partial<EmployeeRecord> & { password?: string; role?: string; companyId?: string },
    context?: { actor?: { id?: string; email?: string; employeeId?: string }; requestId?: string }
  ): Promise<EmployeeRecord> {
    if (isUnmockedTestEnv()) {
      throw new Error('Database connection required to create employees.');
    }

    const cleanEmail = String(data.email || '').trim().toLowerCase();
    if (!cleanEmail) {
      throw Object.assign(new Error('Employee email is required.'), { statusCode: 400, code: 'VALIDATION_ERROR' });
    }

    const rawPasswordInput = typeof data.password === 'string' && data.password.trim()
      ? data.password.trim()
      : generateTemporaryPassword();
    const passwordHash = isBcryptPasswordHash(rawPasswordInput)
      ? rawPasswordInput
      : await bcrypt.hash(rawPasswordInput, BCRYPT_ROUNDS);

    const companyId = String(data.companyId || (data as any).company_id || 'company-a').trim() || 'company-a';
    const performer = context?.actor?.email || context?.actor?.employeeId || 'HR Department';
    const actorUserId = context?.actor?.id || context?.actor?.employeeId || performer;
    const requestId = context?.requestId || crypto.randomUUID();
    const todayIso = new Date().toISOString().slice(0, 10);

    const createdRecord = await withTransaction(async client => {
      // Advisory transaction lock guarantees atomic code generation & uniqueness across concurrent creates
      await client.query(`SELECT pg_advisory_xact_lock(72839104)`);

      // 1. Authoritative duplicate email check scoped to active company
      const dupEmail = await client.query(
        `SELECT id, employee_id FROM public.employees WHERE LOWER(TRIM(email::text)) = LOWER($1) AND company_id = $2 LIMIT 1`,
        [cleanEmail, companyId]
      );
      if (dupEmail.rows[0]) {
        throw Object.assign(new Error('Email ID already exists.'), { statusCode: 409, code: 'DUPLICATE_EMAIL' });
      }

      // 2. Authoritative employee code check or lock-safe generation within active company (Active + Inactive + Terminated)
      let empId = data.employeeId ? String(data.employeeId).trim() : '';
      if (empId) {
        const dupCode = await client.query(
          `SELECT id FROM public.employees WHERE LOWER(TRIM(employee_id)) = LOWER($1) AND company_id = $2 LIMIT 1`,
          [empId, companyId]
        );
        if (dupCode.rows[0]) {
          throw Object.assign(
            new Error(`Employee Code / User ID "${empId}" is already assigned to another employee.`),
            { statusCode: 409, code: 'DUPLICATE_EMPLOYEE_CODE' }
          );
        }
      } else {
        const allCodes = await client.query(`SELECT employee_id FROM public.employees WHERE company_id = $1`, [companyId]);
        let maxNum = 0;
        for (const row of allCodes.rows) {
          const match = String(row.employee_id || '').match(/\d+/);
          const num = match ? parseInt(match[0], 10) : 0;
          if (Number.isFinite(num) && num > maxNum) maxNum = num;
        }
        empId = `EMP-${String(maxNum + 1).padStart(3, '0')}`;
      }

      // 3. Resolve Role ID accurately from requested role
      let roleId: string | undefined = isUuid((data as any).roleId) ? String((data as any).roleId).trim() : undefined;
      if (!roleId) {
        const requestedRoleKey = ROLE_KEY_MAP[String(data.role || (data as any).systemAccess?.role || 'employee').trim().toLowerCase()] || 'employee';
        const roleRes = await client.query(
          `SELECT id FROM public.roles WHERE LOWER(key) = LOWER($1) OR LOWER(key) = 'employee' ORDER BY CASE WHEN LOWER(key) = LOWER($1) THEN 0 ELSE 1 END LIMIT 1`,
          [requestedRoleKey]
        );
        roleId = roleRes.rows[0]?.id || '965e3410-4ab8-4930-9740-89aa34216ac3';
      }

      // 4. Resolve or create Department safely within active company
      let deptId: string | null = isUuid((data as any).departmentId || (data as any).department_id)
        ? String((data as any).departmentId || (data as any).department_id).trim()
        : null;
      let resolvedDeptName = String(data.department || 'General').trim() || 'General';
      if (deptId) {
        const deptVerify = await client.query(
          `SELECT id, name FROM public.departments WHERE company_id = $2 AND id::text = $1 LIMIT 1`,
          [deptId, companyId]
        );
        if (deptVerify.rows[0]) {
          resolvedDeptName = deptVerify.rows[0].name;
        } else {
          deptId = null;
        }
      }
      if (!deptId && data.department && String(data.department).trim()) {
        const deptLookup = await client.query(
          `SELECT id, name FROM public.departments WHERE company_id = $2 AND (LOWER(TRIM(name)) = LOWER(TRIM($1)) OR LOWER(TRIM(code)) = LOWER(TRIM($1))) LIMIT 1`,
          [resolvedDeptName, companyId]
        );
        if (deptLookup.rows[0]) {
          deptId = deptLookup.rows[0].id;
          resolvedDeptName = deptLookup.rows[0].name;
        } else {
          const cleanCode = resolvedDeptName.replace(/[^A-Za-z0-9]/g, '').slice(0, 4).toUpperCase() || 'DEPT';
          const code = `${cleanCode}-${crypto.randomInt(1000, 10000)}`;
          const createdDept = await client.query(
            `INSERT INTO public.departments (name, code, company_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING id, name`,
            [resolvedDeptName, code, companyId]
          );
          if (createdDept.rows[0]) {
            deptId = createdDept.rows[0].id;
            resolvedDeptName = createdDept.rows[0].name;
          } else {
            const fallbackDept = await client.query(
              `SELECT id, name FROM public.departments WHERE company_id = $2 AND LOWER(TRIM(name)) = LOWER(TRIM($1)) LIMIT 1`,
              [resolvedDeptName, companyId]
            );
            if (fallbackDept.rows[0]) {
              deptId = fallbackDept.rows[0].id;
              resolvedDeptName = fallbackDept.rows[0].name;
            }
          }
        }
      }

      // 5. Resolve Reporting Manager UUID & Name safely
      let reportingManagerUuid: string | null = null;
      let reportingManagerNameVal: string | null =
        data.reportingManagerName ||
        (data as any).reporting_manager_name ||
        (data as any).profile_data?.reportingManagerName ||
        null;
      const rawMgrId = String(
        data.reportingManagerId ||
        (data as any).reporting_manager_id ||
        (data as any).profile_data?.reportingManagerId ||
        ''
      ).trim();
      if (rawMgrId) {
        const mgrRes = await client.query(
          `SELECT id, first_name, last_name FROM public.employees WHERE company_id = $2 AND (id::text = $1 OR LOWER(employee_id) = LOWER($1)) LIMIT 1`,
          [rawMgrId, companyId]
        );
        if (mgrRes.rows[0]?.id) {
          reportingManagerUuid = mgrRes.rows[0].id;
          if (!reportingManagerNameVal) {
            reportingManagerNameVal = `${mgrRes.rows[0].first_name || ''} ${mgrRes.rows[0].last_name || ''}`.trim();
          }
        }
      }

      // 6. Normalize fields cleanly
      const rawPhoneStr = String(data.phone || (data as any).mobile || (data as any).profile_data?.phone || '').trim();
      let normalizedPhone: string | null = null;
      if (rawPhoneStr) {
        if (/^\+[1-9][0-9]{0,3}[\s-]?[0-9]{6,14}$/.test(rawPhoneStr)) {
          normalizedPhone = rawPhoneStr;
        } else {
          let digits = rawPhoneStr.replace(/\D/g, '');
          if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
          if (/^[6-9]\d{9}$/.test(digits)) normalizedPhone = digits;
        }
      }

      const pd = stripAllSecretsDeep(
        typeof (data as any).profile_data === 'object' && (data as any).profile_data !== null ? (data as any).profile_data : {}
      );
      const basicVal = Number(data.basicSalary || (data as any).basic_salary || 0);
      const explicitCtcVal = Number(
        data.salaryDetails?.monthlyCtc ||
        (data as any).monthlyCtc ||
        (data as any).monthly_ctc ||
        data.grossSalary ||
        (data as any).gross_salary ||
        0
      );
      const resolvedCtcVal = explicitCtcVal > 0 ? explicitCtcVal : (basicVal > 0 ? Math.round(basicVal / 0.4) : 0);
      const hraVal = Number((data as any).hra ?? data.allowances?.hra ?? data.salaryDetails?.hra ?? (data as any).allowances_hra ?? (resolvedCtcVal > 0 ? Math.round(resolvedCtcVal * 0.35) : 0));
      const transportVal = Number((data as any).conveyance ?? (data as any).transport ?? data.allowances?.transport ?? data.salaryDetails?.conveyance ?? (data as any).allowances_transport ?? (resolvedCtcVal > 0 ? Math.round(resolvedCtcVal * 0.05) : 0));
      const medicalVal = Number((data as any).medical ?? data.allowances?.medical ?? (data as any).allowances_medical ?? 0);
      const specialVal = Number((data as any).special ?? data.allowances?.special ?? (data as any).allowances_special ?? 0);

      const bankName = String(data.bankName || (data as any).bank_name || data.bankDetails?.bankName || pd.bankDetails?.bankName || '').trim() || null;
      const accountNumber = String(data.accountNumber || (data as any).account_number || data.bankDetails?.accountNumber || pd.bankDetails?.accountNumber || '').trim() || null;
      const ifscCode = String(data.ifscCode || (data as any).ifsc_code || data.bankDetails?.ifscCode || pd.bankDetails?.ifscCode || '').toUpperCase().trim() || null;
      const panNumber = String(data.panNumber || (data as any).pan_number || data.salaryDetails?.panNumber || pd.salaryDetails?.panNumber || (data as any).pan || '').toUpperCase().trim() || null;
      const uanNumber = String(data.uanNumber || (data as any).uan_number || data.salaryDetails?.uanNumber || pd.salaryDetails?.uanNumber || (data as any).uan || '').trim() || null;

      const addressLine1 = String(data.addressLine1 || (data as any).address_line1 || (data as any).line1 || (data as any).currentLine1 || data.currentAddress?.line1 || pd.currentAddress?.line1 || '').trim() || null;
      const addressLine2 = String(data.addressLine2 || (data as any).address_line2 || (data as any).line2 || (data as any).currentLine2 || data.currentAddress?.line2 || pd.currentAddress?.line2 || '').trim() || null;
      const city = String(data.city || (data as any).currentCity || data.currentAddress?.city || pd.currentAddress?.city || '').trim() || null;
      const state = String(data.state || (data as any).currentState || data.currentAddress?.state || pd.currentAddress?.state || '').trim() || null;
      const country = String(data.country || (data as any).currentCountry || data.currentAddress?.country || pd.currentAddress?.country || 'India').trim() || 'India';
      const pincode = String(data.pincode || (data as any).currentPincode || data.currentAddress?.pincode || pd.currentAddress?.pincode || '').trim() || null;
      const composedAddress =
        String((data as any).address || '').trim() ||
        (addressLine1 ? `${[addressLine1, city, state].filter(Boolean).join(', ')}${pincode ? ` - ${pincode}` : ''}` : null);

      const highestQualification = String(data.highestQualification || (data as any).highest_qualification || (data as any).qualification || data.educationalDetails?.highestQualification || pd.educationalDetails?.highestQualification || '').trim() || null;
      const degreeName = String(data.degreeName || (data as any).degree_name || (data as any).courseName || data.educationalDetails?.degreeName || pd.educationalDetails?.degreeName || '').trim() || null;
      const specialization = String(data.specialization || data.educationalDetails?.specialization || pd.educationalDetails?.specialization || '').trim() || null;
      const university = String(data.university || (data as any).institution || data.educationalDetails?.university || pd.educationalDetails?.university || '').trim() || null;
      const rawYop = data.yearOfPassing ?? (data as any).year_of_passing ?? data.educationalDetails?.yearOfPassing ?? pd.educationalDetails?.yearOfPassing;
      const yearOfPassing = rawYop !== undefined && rawYop !== null && String(rawYop).trim() !== '' && !isNaN(Number(rawYop)) ? Number(rawYop) : null;
      const rawGrade = data.gradePercentage ?? (data as any).grade_percentage ?? data.educationalDetails?.gradePercentage ?? pd.educationalDetails?.gradePercentage;
      const gradePercentage = rawGrade !== undefined && rawGrade !== null && String(rawGrade).trim() !== '' && !isNaN(Number(rawGrade)) ? Number(rawGrade) : null;

      const experienceProfile = String(data.experienceProfile || (data as any).experience_profile || (data as any).experienceType || data.experienceDetails?.experienceType || pd.experienceDetails?.experienceType || 'Fresher').trim() || 'Fresher';
      const rawTotExp = data.totalExperience ?? (data as any).total_experience ?? data.experienceDetails?.totalExperience ?? pd.experienceDetails?.totalExperience;
      const totalExperience = rawTotExp !== undefined && rawTotExp !== null && String(rawTotExp).trim() !== '' && !isNaN(Number(rawTotExp)) ? Number(rawTotExp) : null;
      const previousCompany = String(data.previousCompany || (data as any).previous_company || (data as any).previousCompanyName || data.experienceDetails?.previousCompany || pd.experienceDetails?.previousCompany || '').trim() || null;
      const previousDesignation = String(data.previousDesignation || (data as any).previous_designation || data.experienceDetails?.previousDesignation || pd.experienceDetails?.previousDesignation || '').trim() || null;
      const previousDepartment = String(data.previousDepartment || (data as any).previous_department || data.experienceDetails?.previousDepartment || pd.experienceDetails?.previousDepartment || '').trim() || null;
      const employmentStartDate = String(data.employmentStartDate || (data as any).employment_start_date || (data as any).startDate || (data as any).expStartDate || data.experienceDetails?.startDate || pd.experienceDetails?.startDate || '').trim() || null;
      const employmentEndDate = String(data.employmentEndDate || (data as any).employment_end_date || (data as any).endDate || (data as any).expEndDate || data.experienceDetails?.endDate || pd.experienceDetails?.endDate || '').trim() || null;
      const rawLastDrawn = data.lastDrawnSalary ?? (data as any).last_drawn_salary ?? data.experienceDetails?.lastDrawnSalary ?? pd.experienceDetails?.lastDrawnSalary;
      const lastDrawnSalary = rawLastDrawn !== undefined && rawLastDrawn !== null && String(rawLastDrawn).trim() !== '' && !isNaN(Number(rawLastDrawn)) ? Number(rawLastDrawn) : null;
      const previousCompanyLocation = String(data.previousCompanyLocation || (data as any).previous_company_location || (data as any).companyLocation || data.experienceDetails?.companyLocation || pd.experienceDetails?.companyLocation || '').trim() || null;

      const rawEmploymentType = String(data.employmentType || (data as any).employment_type || pd.employmentType || 'Full-Time').trim();
      const canonicalEmploymentType = mapToCanonicalEmploymentType(rawEmploymentType);
      const workShiftVal = String(data.workShift || (data as any).work_shift || (data as any).shift || 'General Shift').trim();
      const branchVal = String(data.branch || (data as any).workLocation || pd.workLocation || '').trim() || null;
      const dobVal = data.dob || pd.dob || null;
      const genderVal = data.gender || pd.gender || 'Male';
      const joiningDateVal = data.joiningDate || (data as any).joining_date || pd.joiningDate || todayIso;
      const statusVal = data.status || 'Active';
      const attendanceMethodVal = normalizeStoredAttendanceMethod(data.attendanceMethod ?? (data as any).attendance_method ?? 'Face Attendance');
      const gpsAllowedVal =
        (data as any).gpsAllowed ??
        (data as any).gps_allowed ??
        true;
      const avatarVal = String((data as any).avatar || (data as any).avatar_url || pd.avatar || '').trim() || null;
      const resolvedRoleLabel = String(data.role || (data as any).systemAccess?.role || pd.systemAccess?.role || 'Employee').trim();
      const roleExplicitlySet = Boolean((data as any).systemAccess?.roleExplicitlySet || data.role);

      // Build strictly password-free structured profile_data JSONB
      const structuredProfile = stripAllSecretsDeep({
        ...pd,
        firstName: data.firstName || '',
        lastName: data.lastName || '',
        email: cleanEmail,
        personalEmail: (data as any).personalEmail || (data as any).personal_email || cleanEmail,
        phone: normalizedPhone || rawPhoneStr || null,
        dob: dobVal,
        gender: genderVal,
        maritalStatus: (data as any).maritalStatus || pd.maritalStatus || 'Single',
        department: resolvedDeptName,
        departmentId: deptId,
        designation: data.designation || pd.designation || 'Staff',
        role: resolvedRoleLabel,
        reportingManagerId: reportingManagerUuid || rawMgrId || '',
        reportingManagerName: reportingManagerNameVal || '',
        joiningDate: joiningDateVal,
        employmentType: rawEmploymentType || canonicalEmploymentType,
        status: statusVal,
        workLocation: branchVal,
        workShift: workShiftVal,
        attendanceMethod: attendanceMethodVal,
        gpsAllowed: gpsAllowedVal,
        tokenVersion: 1,
        rowVersion: 1,
        systemAccess: {
          ...(pd.systemAccess || {}),
          ...((data as any).systemAccess || {}),
          role: resolvedRoleLabel,
          roleExplicitlySet,
          status: 'Active',
        },
        currentAddress: {
          ...(pd.currentAddress || {}),
          ...(data.currentAddress || {}),
          line1: addressLine1 || '',
          line2: addressLine2 || '',
          city: city || '',
          state: state || '',
          country: country || 'India',
          pincode: pincode || '',
        },
        permanentAddress: (data as any).permanentAddress || pd.permanentAddress || {
          sameAsCurrent: true,
          line1: addressLine1 || '',
          line2: addressLine2 || '',
          city: city || '',
          state: state || '',
          country: country || 'India',
          pincode: pincode || '',
        },
        emergencyContact: (data as any).emergencyContact || pd.emergencyContact || {
          name: (data as any).emergencyName || (data as any).emergency_contact_name || '',
          relationship: (data as any).emergencyRelationship || (data as any).emergency_contact_relationship || 'Parent',
          mobile: (data as any).emergencyMobile || (data as any).emergency_contact_phone || '',
          alternateMobile: (data as any).emergencyAltMobile || '',
        },
        bankDetails: {
          ...(pd.bankDetails || {}),
          ...(data.bankDetails || {}),
          bankName: bankName || '',
          accountNumber: accountNumber || '',
          ifscCode: ifscCode || '',
          branch: data.bankDetails?.branch || pd.bankDetails?.branch || branchVal || city || '',
        },
        salaryDetails: {
          ...(pd.salaryDetails || {}),
          ...(data.salaryDetails || {}),
          monthlyCtc: resolvedCtcVal,
          basicSalary: basicVal,
          hra: hraVal,
          da: Number(data.salaryDetails?.da || pd.salaryDetails?.da || (resolvedCtcVal > 0 ? Math.round(resolvedCtcVal * 0.20) : 0)),
          conveyance: transportVal,
          salaryScheme: data.salaryDetails?.salaryScheme || pd.salaryDetails?.salaryScheme || ((data as any).withPf ? 'WITH_PF' : 'WITHOUT_PF'),
          withPf: (data as any).withPf ?? data.salaryDetails?.withPf ?? pd.salaryDetails?.withPf ?? true,
          panNumber: panNumber || '',
          uanNumber: uanNumber || '',
        },
        educationalDetails: {
          ...(pd.educationalDetails || {}),
          ...(data.educationalDetails || {}),
          highestQualification: highestQualification || '',
          degreeName: degreeName || '',
          specialization: specialization || '',
          university: university || '',
          yearOfPassing: yearOfPassing ? String(yearOfPassing) : '',
          gradePercentage: gradePercentage ? String(gradePercentage) : '',
        },
        experienceDetails: {
          ...(pd.experienceDetails || {}),
          ...(data.experienceDetails || {}),
          experienceType: experienceProfile || 'Fresher',
          totalExperience: totalExperience ? String(totalExperience) : '0',
          previousCompany: previousCompany || '',
          previousDesignation: previousDesignation || '',
          previousDepartment: previousDepartment || '',
          startDate: employmentStartDate || '',
          endDate: employmentEndDate || '',
          lastDrawnSalary: lastDrawnSalary ? String(lastDrawnSalary) : '',
          companyLocation: previousCompanyLocation || '',
        },
        professionalDetails: (data as any).professionalDetails || pd.professionalDetails || {
          skills: (data as any).skills || [],
          qualification: highestQualification || '',
          specialization: specialization || '',
        },
      });

      // 7. Enforce atomic plan employee limit before inserting active employee
      if (isActiveEmployeeRecord(data.status, (data as any).accountStatus || 'ACTIVE')) {
        await employeeLimitService.assertCanAddActiveEmployees(client, companyId, 1);
      }

      // 8. Insert authoritative employee row (server-generated UUID PK)
      const insertRes = await client.query(
        `INSERT INTO public.employees (
           company_id, employee_id, first_name, last_name, email, phone, dob, gender, address,
           department_id, designation, reporting_manager_id, reporting_manager_name, joining_date,
           employment_type, status, avatar_url, basic_salary,
           allowances_hra, allowances_transport, allowances_medical, allowances_special,
           bank_name, account_number, ifsc_code, branch,
           attendance_method, gps_allowed, work_shift, pan_number, uan_number,
           address_line1, address_line2, city, state, country, pincode,
           highest_qualification, degree_name, specialization, university, year_of_passing, grade_percentage,
           experience_profile, total_experience, previous_company, previous_designation, previous_department,
           employment_start_date, employment_end_date, last_drawn_salary, previous_company_location,
           role_id, password, must_change_password, account_status, credential_email_status,
           payroll_eligible, row_version, profile_data
         )
         VALUES (
           $1,$2,$3,$4,$5,$6,$7,$8,$9,
           $10,$11,$12,$13,$14,
           $15,$16,$17,$18,
           $19,$20,$21,$22,
           $23,$24,$25,$26,
           $27,$28,$29,$30,$31,
           $32,$33,$34,$35,$36,$37,
           $38,$39,$40,$41,$42,$43,
           $44,$45,$46,$47,$48,
           $49,$50,$51,$52,
           $53,$54,$55,$56,$57,
           $58,1,$59::jsonb
         )
         RETURNING *`,
        [
          companyId, empId, data.firstName || '', data.lastName || '', cleanEmail, normalizedPhone, dobVal, genderVal, composedAddress,
          deptId, data.designation || 'Staff', reportingManagerUuid, reportingManagerNameVal, joiningDateVal,
          canonicalEmploymentType, statusVal, avatarVal, basicVal,
          hraVal, transportVal, medicalVal, specialVal,
          bankName, accountNumber, ifscCode, branchVal,
          attendanceMethodVal, gpsAllowedVal, workShiftVal, panNumber, uanNumber,
          addressLine1, addressLine2, city, state, country, pincode,
          highestQualification, degreeName, specialization, university, yearOfPassing, gradePercentage,
          experienceProfile, totalExperience, previousCompany, previousDesignation, previousDepartment,
          employmentStartDate, employmentEndDate, lastDrawnSalary, previousCompanyLocation,
          roleId, passwordHash, data.mustChangePassword ?? true, data.accountStatus || 'ACTIVE', data.credentialEmailStatus || 'PENDING',
          !['Inactive', 'Terminated'].includes(statusVal), JSON.stringify(structuredProfile),
        ]
      );

      const insertedRow = insertRes.rows[0];
      if (!insertedRow) {
        throw new Error('Failed to insert employee record into PostgreSQL.');
      }
      insertedRow.department_name = resolvedDeptName;

      // 8. Provision initial shift assignment atomically when shift exists
      if (workShiftVal && workShiftVal.toLowerCase() !== 'exempt') {
        try {
          await client.query('SAVEPOINT sp_create_shift_assign');
          const cleanShiftName = workShiftVal.replace(/\s*\([^)]*\)\s*$/, '').trim();
          const shiftRes = await client.query(
            `SELECT id FROM public.shifts
              WHERE (company_id = $1 OR company_id IS NULL)
                AND (id::text = $2 OR LOWER(TRIM(shift_name)) = LOWER(TRIM($2)) OR LOWER(TRIM(shift_name)) = LOWER(TRIM($3)))
              ORDER BY CASE WHEN company_id = $1 THEN 0 ELSE 1 END
              LIMIT 1`,
            [companyId, workShiftVal, cleanShiftName]
          );
          if (shiftRes.rows[0]?.id) {
            await client.query(
              `INSERT INTO public.shift_assignments (company_id, employee_id, shift_id, effective_from)
               VALUES ($1, $2::uuid, $3::uuid, $4::date)
               ON CONFLICT (employee_id, effective_from) DO NOTHING`,
              [companyId, insertedRow.id, shiftRes.rows[0].id, joiningDateVal || todayIso]
            );
          }
          await client.query('RELEASE SAVEPOINT sp_create_shift_assign');
        } catch {
          try { await client.query('ROLLBACK TO SAVEPOINT sp_create_shift_assign'); } catch { /* ignore */ }
        }
      }

      // 9. Provision initial salary structure atomically when salary > 0
      if (resolvedCtcVal > 0 || basicVal > 0) {
        try {
          await client.query('SAVEPOINT sp_create_salary_struct');
          const daVal = Number(structuredProfile.salaryDetails?.da || 0);
          const coreGross = Number((basicVal + daVal + transportVal + hraVal).toFixed(2)) || resolvedCtcVal;
          if (coreGross > 0) {
            const pct = (v: number) => Number(((v * 100) / coreGross).toFixed(2));
            const bPct = pct(basicVal > 0 ? basicVal : coreGross * 0.4);
            const dPct = pct(basicVal > 0 ? daVal : coreGross * 0.2);
            const cPct = pct(basicVal > 0 ? transportVal : coreGross * 0.05);
            const hPct = Number(Math.max(0, 100 - bPct - dPct - cPct).toFixed(2));
            await client.query(
              `INSERT INTO public.salary_structures (
                 employee_id, monthly_salary, basic_percentage, da_percentage,
                 conveyance_percentage, hra_percentage, effective_from, is_active, company_id
               )
               VALUES ($1::uuid, $2, $3, $4, $5, $6, $7::date, TRUE, $8)`,
              [insertedRow.id, coreGross, bPct, dPct, cPct, hPct, joiningDateVal || todayIso, companyId]
            );
          }
          await client.query('RELEASE SAVEPOINT sp_create_salary_struct');
        } catch {
          try { await client.query('ROLLBACK TO SAVEPOINT sp_create_salary_struct'); } catch { /* ignore */ }
        }
      }

      // 9b. Synchronize Phase 1 SaaS users + company_memberships identity when tables exist
      let blockedSuperAdminEmail = false;
      try {
        await client.query('SAVEPOINT sp_create_saas_identity');
        const hasUsersTable = await client.query(`SELECT to_regclass('public.users') AS tbl`);
        if (hasUsersTable.rows[0]?.tbl) {
          const fullName = `${insertedRow.first_name || ''} ${insertedRow.last_name || ''}`.trim() || insertedRow.employee_id;
          const existingUserRes = await client.query<{ id: string; is_platform_super_admin: boolean }>(
            `SELECT id, is_platform_super_admin FROM public.users WHERE LOWER(TRIM(email)) = $1 LIMIT 1`,
            [cleanEmail]
          );

          if (existingUserRes.rows[0]?.is_platform_super_admin || cleanEmail === env.SYSTEM_SUPER_ADMIN_EMAIL.trim().toLowerCase()) {
            blockedSuperAdminEmail = true;
            await client.query('ROLLBACK TO SAVEPOINT sp_create_saas_identity');
          } else {
            let saasUserId: string | undefined = existingUserRes.rows[0]?.id;
            let isDefaultMembership = true;

            if (!saasUserId) {
              const userIns = await client.query<{ id: string }>(
                `INSERT INTO public.users (
                   email, phone, full_name, password_hash,
                   is_platform_super_admin, platform_role, account_status, must_change_password
                 )
                 VALUES ($1, $2, $3, $4, FALSE, NULL, $5, $6)
                 RETURNING id`,
                [
                  cleanEmail,
                  normalizedPhone,
                  fullName,
                  passwordHash,
                  data.accountStatus || 'ACTIVE',
                  data.mustChangePassword ?? true,
                ]
              );
              saasUserId = userIns.rows[0]?.id;
            } else {
              const otherMemberships = await client.query(
                `SELECT 1 FROM public.company_memberships WHERE user_id = $1::uuid AND company_id <> $2 AND status = 'ACTIVE' LIMIT 1`,
                [saasUserId, companyId]
              );
              isDefaultMembership = otherMemberships.rows.length === 0;
              // If user has no active membership in another company, refresh credentials cleanly; otherwise preserve multi-company user password
              if (isDefaultMembership) {
                await client.query(
                  `UPDATE public.users
                   SET full_name = COALESCE(NULLIF($2, ''), full_name),
                       phone = COALESCE($3, phone),
                       password_hash = $4,
                       account_status = $5,
                       must_change_password = $6,
                       updated_at = NOW()
                   WHERE id = $1::uuid`,
                  [saasUserId, fullName, normalizedPhone, passwordHash, data.accountStatus || 'ACTIVE', data.mustChangePassword ?? true]
                );
              } else {
                await client.query(
                  `UPDATE public.users
                   SET full_name = COALESCE(NULLIF($2, ''), full_name),
                       phone = COALESCE($3, phone),
                       updated_at = NOW()
                   WHERE id = $1::uuid`,
                  [saasUserId, fullName, normalizedPhone]
                );
              }
            }

            if (saasUserId) {
              const rawRoleStr = String(data.role || structuredProfile.role || 'Employee').trim();
              const mappedRoleKey = ROLE_KEY_MAP[rawRoleStr.toLowerCase()] || 'employee';
              // Tenant employees/CEOs never receive platform super_admin via employee creation
              const safeRoleKey = mappedRoleKey === 'super_admin' ? 'ceo' : mappedRoleKey;
              const canonicalRoleLabel =
                safeRoleKey === 'ceo'
                  ? 'CEO'
                  : safeRoleKey === 'hr_admin'
                  ? 'HR Manager'
                  : safeRoleKey === 'finance_manager'
                  ? 'Finance Manager'
                  : safeRoleKey === 'dept_manager'
                  ? 'Department Manager'
                  : 'Employee';

              await client.query(
                `INSERT INTO public.company_memberships (
                   user_id, company_id, employee_record_id, employee_code,
                   role_key, role_label, department_access, status, is_billing_admin, is_default
                 )
                 VALUES ($1::uuid, $2, $3::uuid, $4, $5, $6, $7, 'ACTIVE', $8, $9)
                 ON CONFLICT (user_id, company_id) DO UPDATE SET
                   employee_record_id = EXCLUDED.employee_record_id,
                   employee_code = EXCLUDED.employee_code,
                   role_key = EXCLUDED.role_key,
                   role_label = EXCLUDED.role_label,
                   department_access = EXCLUDED.department_access,
                   status = 'ACTIVE',
                   is_billing_admin = EXCLUDED.is_billing_admin,
                   revoked_at = NULL,
                   updated_at = NOW()`,
                [
                  saasUserId,
                  companyId,
                  insertedRow.id,
                  insertedRow.employee_id,
                  safeRoleKey,
                  canonicalRoleLabel,
                  resolvedDeptName,
                  safeRoleKey === 'ceo',
                  isDefaultMembership,
                ]
              );
            }
            await client.query('RELEASE SAVEPOINT sp_create_saas_identity');
          }
        } else {
          await client.query('RELEASE SAVEPOINT sp_create_saas_identity');
        }
      } catch {
        try { await client.query('ROLLBACK TO SAVEPOINT sp_create_saas_identity'); } catch { /* ignore */ }
      }
      if (blockedSuperAdminEmail) {
        throw Object.assign(
          new Error('Cannot create a company employee using a Platform Super Admin email address.'),
          { statusCode: 400, code: 'PLATFORM_ADMIN_EMAIL_FORBIDDEN' }
        );
      }

      // 10. Synchronize company_settings.employee_profiles_data atomically with row lock (zero passwords!)
      try {
        await client.query('SAVEPOINT sp_create_cs_sync');
        const csRes = await client.query(
          `SELECT setting_val FROM public.company_settings WHERE company_id = $1 AND setting_key = 'employee_profiles_data' FOR UPDATE`,
          [companyId]
        );
        if (csRes.rows.length > 0) {
          let profilesMap = csRes.rows[0].setting_val || {};
          if (typeof profilesMap === 'string') {
            try { profilesMap = JSON.parse(profilesMap); } catch { profilesMap = {}; }
          }
          if (profilesMap && typeof profilesMap === 'object' && !Array.isArray(profilesMap)) {
            const syncedEntry = stripAllSecretsDeep({
              ...structuredProfile,
              id: insertedRow.id,
              employeeId: insertedRow.employee_id,
              companyId,
              updatedAt: new Date().toISOString(),
            });
            profilesMap[insertedRow.employee_id] = syncedEntry;
            await client.query(
              `UPDATE public.company_settings SET setting_val = $1::jsonb, updated_at = NOW() WHERE company_id = $2 AND setting_key = 'employee_profiles_data'`,
              [JSON.stringify(profilesMap), companyId]
            );
          }
        }
        await client.query('RELEASE SAVEPOINT sp_create_cs_sync');
      } catch {
        try { await client.query('ROLLBACK TO SAVEPOINT sp_create_cs_sync'); } catch { /* ignore */ }
      }

      // 11. Atomic CREATE audit record (zero secrets)
      try {
        await client.query('SAVEPOINT sp_create_audit');
        await client.query(
          `INSERT INTO public.employee_profile_audit_logs (
             company_id, employee_id, performed_by, changed_fields, old_values, new_values, effective_dates,
             employee_code, action, actor_user_id, operation_result, request_id
           )
           VALUES ($1, $2::uuid, $3, $4, NULL, $5::jsonb, $6::jsonb, $7, 'CREATE', $8, 'SUCCESS', $9)`,
          [
            companyId,
            insertedRow.id,
            performer,
            ['created'],
            JSON.stringify(structuredProfile),
            JSON.stringify({ joiningDate: joiningDateVal }),
            insertedRow.employee_id,
            actorUserId,
            requestId,
          ]
        );
        await client.query('RELEASE SAVEPOINT sp_create_audit');
      } catch {
        try { await client.query('ROLLBACK TO SAVEPOINT sp_create_audit'); } catch { /* ignore */ }
      }

      return mapDbRowToEmployee(insertedRow);
    });

    invalidateAllEmployeeCaches({
      id: createdRecord.id,
      employeeId: createdRecord.employeeId,
      email: createdRecord.email,
      companyId,
    });

    console.info('[EmployeeIntegrityMonitor] EMPLOYEE_CREATED', {
      employeeId: createdRecord.employeeId,
      companyId,
      actor: performer,
      requestId,
    });

    return createdRecord;
  }

  /**
   * Safe partial update routed through authoritative PostgreSQL transaction.
   * Strictly decouples password fields (never accepts password/portalPassword here).
   */
  async updateEmployee(
    id: string,
    updates: Partial<EmployeeRecord>,
    context?: { actor?: { id?: string; email?: string; employeeId?: string }; requestId?: string; companyId?: string }
  ): Promise<EmployeeRecord | null> {
    if (!id || isUnmockedTestEnv()) return null;
    const cleanId = id.trim();
    const scopeCompanyId = context?.companyId ? context.companyId.trim() : undefined;
    const performer = context?.actor?.email || context?.actor?.employeeId || 'HR Department';
    const actorUserId = context?.actor?.id || context?.actor?.employeeId || performer;
    const requestId = context?.requestId || crypto.randomUUID();

    // Strictly strip ALL password/secret keys — passwords can ONLY change through dedicated auth endpoints
    const safeUpdates: Record<string, any> = stripAllSecretsDeep({ ...(updates || {}) });
    delete safeUpdates.mustChangePassword;
    delete safeUpdates.must_change_password;

    const updated = await withTransaction(async client => {
      const lookupParams: unknown[] = [cleanId];
      const lookupCompanyClause = scopeCompanyId ? (lookupParams.push(scopeCompanyId), ` AND e.company_id = $2`) : '';
      const existingRes = await client.query(
        `SELECT e.*, d.name AS department_name
           FROM public.employees e
           LEFT JOIN public.departments d ON d.id = e.department_id
          WHERE (e.id::text = $1 OR LOWER(e.employee_id) = LOWER($1))${lookupCompanyClause}
          FOR UPDATE OF e`,
        lookupParams
      );
      const oldRow = existingRes.rows[0];
      if (!oldRow) return null;

      // Case-insensitive email uniqueness check inside same company
      const nextEmail = safeUpdates.email !== undefined ? String(safeUpdates.email || '').trim().toLowerCase() : undefined;
      if (nextEmail && nextEmail !== String(oldRow.email || '').trim().toLowerCase()) {
        const dupEmail = await client.query(
          `SELECT id, employee_id FROM public.employees WHERE LOWER(TRIM(email::text)) = LOWER($1) AND id <> $2::uuid AND company_id = $3 LIMIT 1`,
          [nextEmail, oldRow.id, oldRow.company_id || 'company-a']
        );
        if (dupEmail.rows[0]) {
          throw Object.assign(new Error('Email ID is already assigned to another employee.'), {
            statusCode: 409,
            code: 'DUPLICATE_EMAIL',
          });
        }
      }

      const wasActive = isActiveEmployeeRecord(oldRow.status, oldRow.account_status);
      const nextStatusVal = safeUpdates.status !== undefined ? safeUpdates.status : oldRow.status;
      const nextAcctVal = safeUpdates.accountStatus !== undefined
        ? safeUpdates.accountStatus
        : (safeUpdates.account_status !== undefined ? safeUpdates.account_status : oldRow.account_status);
      const isReactivating = !wasActive && isActiveEmployeeRecord(nextStatusVal, nextAcctVal);
      if (isReactivating) {
        await employeeLimitService.assertCanAddActiveEmployees(client, oldRow.company_id || 'company-a', 1);
      }

      const setClauses: string[] = [];
      const values: unknown[] = [oldRow.id];
      const changedFields: string[] = [];
      const pushCol = (col: string, val: unknown, fieldLabel: string) => {
        values.push(val);
        setClauses.push(`${col} = $${values.length}`);
        if (!changedFields.includes(fieldLabel)) changedFields.push(fieldLabel);
      };

      if (safeUpdates.firstName !== undefined) pushCol('first_name', safeUpdates.firstName, 'firstName');
      if (safeUpdates.lastName !== undefined) pushCol('last_name', safeUpdates.lastName, 'lastName');
      if (nextEmail !== undefined && nextEmail !== '') pushCol('email', nextEmail, 'email');
      if (safeUpdates.basicSalary !== undefined) pushCol('basic_salary', Number(safeUpdates.basicSalary), 'basicSalary');
      if (safeUpdates.designation !== undefined) pushCol('designation', safeUpdates.designation, 'designation');
      if (safeUpdates.status !== undefined) pushCol('status', safeUpdates.status, 'status');
      if (safeUpdates.phone !== undefined) pushCol('phone', safeUpdates.phone || null, 'phone');
      if (safeUpdates.branch !== undefined || safeUpdates.workLocation !== undefined) {
        pushCol('branch', safeUpdates.branch ?? safeUpdates.workLocation ?? null, 'workLocation');
      }
      if (safeUpdates.workShift !== undefined) pushCol('work_shift', safeUpdates.workShift, 'workShift');
      const incomingAttendanceMethod = safeUpdates.attendanceMethod ?? safeUpdates.attendance_method;
      const normalizedAttendanceMethod = incomingAttendanceMethod !== undefined
        ? normalizeStoredAttendanceMethod(incomingAttendanceMethod)
        : undefined;
      if (normalizedAttendanceMethod !== undefined) {
        pushCol('attendance_method', normalizedAttendanceMethod, 'attendanceMethod');
        if (
          (normalizedAttendanceMethod === 'Flexible' || normalizedAttendanceMethod === 'Tracking Field') &&
          safeUpdates.gpsAllowed === undefined
        ) {
          pushCol('gps_allowed', true, 'gpsAllowed');
        }
      }
      if (safeUpdates.gpsAllowed !== undefined) pushCol('gps_allowed', Boolean(safeUpdates.gpsAllowed), 'gpsAllowed');
      if (safeUpdates.accountStatus !== undefined) pushCol('account_status', safeUpdates.accountStatus, 'accountStatus');
      if (isReactivating && safeUpdates.payrollEligible === undefined && safeUpdates.payroll_eligible === undefined) {
        pushCol('payroll_eligible', true, 'payrollEligible');
      }
      if (safeUpdates.employmentType !== undefined || safeUpdates.employment_type !== undefined) {
        pushCol('employment_type', mapToCanonicalEmploymentType(safeUpdates.employmentType || safeUpdates.employment_type), 'employmentType');
      }

      const bankName = safeUpdates.bankName ?? safeUpdates.bankDetails?.bankName;
      if (bankName !== undefined) pushCol('bank_name', bankName || null, 'bankDetails');
      const accountNumber = safeUpdates.accountNumber ?? safeUpdates.bankDetails?.accountNumber;
      if (accountNumber !== undefined) pushCol('account_number', accountNumber ? String(accountNumber) : null, 'bankDetails');
      const ifscCode = safeUpdates.ifscCode ?? safeUpdates.bankDetails?.ifscCode;
      if (ifscCode !== undefined) pushCol('ifsc_code', ifscCode ? String(ifscCode).toUpperCase() : null, 'bankDetails');
      const panNumber = safeUpdates.panNumber ?? safeUpdates.salaryDetails?.panNumber ?? safeUpdates.pan;
      if (panNumber !== undefined) pushCol('pan_number', panNumber ? String(panNumber).toUpperCase() : null, 'panNumber');
      const uanNumber = safeUpdates.uanNumber ?? safeUpdates.salaryDetails?.uanNumber ?? safeUpdates.uan;
      if (uanNumber !== undefined) pushCol('uan_number', uanNumber ? String(uanNumber) : null, 'uanNumber');

      const addressLine1 = safeUpdates.addressLine1 ?? safeUpdates.currentAddress?.line1;
      if (addressLine1 !== undefined) pushCol('address_line1', addressLine1 || null, 'address');
      const addressLine2 = safeUpdates.addressLine2 ?? safeUpdates.currentAddress?.line2;
      if (addressLine2 !== undefined) pushCol('address_line2', addressLine2 || null, 'address');
      const city = safeUpdates.city ?? safeUpdates.currentAddress?.city;
      if (city !== undefined) pushCol('city', city || null, 'address');
      const state = safeUpdates.state ?? safeUpdates.currentAddress?.state;
      if (state !== undefined) pushCol('state', state || null, 'address');
      const country = safeUpdates.country ?? safeUpdates.currentAddress?.country;
      if (country !== undefined) pushCol('country', country || null, 'address');
      const pincode = safeUpdates.pincode ?? safeUpdates.currentAddress?.pincode;
      if (pincode !== undefined) pushCol('pincode', pincode ? String(pincode) : null, 'address');

      let resolvedUpdatedDeptName: string | undefined = oldRow.department_name;
      if (safeUpdates.department !== undefined && String(safeUpdates.department).trim()) {
        const deptRes = await client.query(
          `SELECT id, name FROM public.departments WHERE company_id = $2 AND LOWER(TRIM(name)) = LOWER(TRIM($1)) LIMIT 1`,
          [String(safeUpdates.department).trim(), oldRow.company_id || 'company-a']
        );
        if (deptRes.rows[0]?.id) {
          pushCol('department_id', deptRes.rows[0].id, 'department');
          resolvedUpdatedDeptName = deptRes.rows[0].name;
        }
      }

      // Sync explicit role updates to employees.role_id + company_memberships
      const incomingRoleRaw = String(safeUpdates.role || safeUpdates.systemAccess?.role || '').trim();
      let updatedMembershipRoleKey: string | null = null;
      let updatedMembershipRoleLabel: string | null = null;
      if (incomingRoleRaw || isUuid(safeUpdates.roleId)) {
        const mappedKey = ROLE_KEY_MAP[incomingRoleRaw.toLowerCase()] || 'employee';
        const safeRoleKey = mappedKey === 'super_admin' ? 'ceo' : mappedKey;
        updatedMembershipRoleKey = safeRoleKey;
        updatedMembershipRoleLabel =
          safeRoleKey === 'ceo'
            ? 'CEO'
            : safeRoleKey === 'hr_admin'
            ? 'HR Manager'
            : safeRoleKey === 'finance_manager'
            ? 'Finance Manager'
            : safeRoleKey === 'dept_manager'
            ? 'Department Manager'
            : 'Employee';

        let resolvedRoleId: string | undefined = isUuid(safeUpdates.roleId) ? String(safeUpdates.roleId).trim() : undefined;
        if (!resolvedRoleId) {
          const roleRes = await client.query(
            `SELECT id FROM public.roles WHERE LOWER(key) = LOWER($1) OR LOWER(key) = 'employee' ORDER BY CASE WHEN LOWER(key) = LOWER($1) THEN 0 ELSE 1 END LIMIT 1`,
            [safeRoleKey]
          );
          resolvedRoleId = roleRes.rows[0]?.id;
        }
        if (resolvedRoleId) {
          pushCol('role_id', resolvedRoleId, 'role');
        }
      }

      const existingProfile = stripAllSecretsDeep(
        typeof oldRow.profile_data === 'object' && oldRow.profile_data !== null ? oldRow.profile_data : {}
      );
      const nextProfileData = stripAllSecretsDeep({
        ...existingProfile,
        ...(safeUpdates.profile_data || {}),
        ...(safeUpdates.currentAddress ? { currentAddress: { ...(existingProfile.currentAddress || {}), ...safeUpdates.currentAddress } } : {}),
        ...(safeUpdates.permanentAddress ? { permanentAddress: { ...(existingProfile.permanentAddress || {}), ...safeUpdates.permanentAddress } } : {}),
        ...(safeUpdates.emergencyContact ? { emergencyContact: { ...(existingProfile.emergencyContact || {}), ...safeUpdates.emergencyContact } } : {}),
        ...(safeUpdates.bankDetails ? { bankDetails: { ...(existingProfile.bankDetails || {}), ...safeUpdates.bankDetails } } : {}),
        ...(safeUpdates.salaryDetails ? { salaryDetails: { ...(existingProfile.salaryDetails || {}), ...safeUpdates.salaryDetails } } : {}),
        ...(safeUpdates.educationalDetails ? { educationalDetails: { ...(existingProfile.educationalDetails || {}), ...safeUpdates.educationalDetails } } : {}),
        ...(safeUpdates.experienceDetails ? { experienceDetails: { ...(existingProfile.experienceDetails || {}), ...safeUpdates.experienceDetails } } : {}),
        ...(normalizedAttendanceMethod !== undefined ? { attendanceMethod: normalizedAttendanceMethod } : {}),
        ...(safeUpdates.gpsAllowed !== undefined
          ? { gpsAllowed: Boolean(safeUpdates.gpsAllowed) }
          : (normalizedAttendanceMethod === 'Flexible' || normalizedAttendanceMethod === 'Tracking Field')
            ? { gpsAllowed: true }
            : {}),
        ...(updatedMembershipRoleLabel
          ? {
              role: updatedMembershipRoleLabel,
              systemAccess: {
                ...(existingProfile.systemAccess || {}),
                ...(safeUpdates.systemAccess || {}),
                role: updatedMembershipRoleLabel,
                roleExplicitlySet: true,
              },
            }
          : {}),
        ...(isReactivating ? { isArchived: false, status: 'Active', accountStatus: 'ACTIVE' } : {}),
        rowVersion: Number(oldRow.row_version || 1) + 1,
      });

      values.push(JSON.stringify(nextProfileData));
      setClauses.push(`profile_data = $${values.length}::jsonb`);
      setClauses.push(`row_version = COALESCE(row_version, 1) + 1`);
      setClauses.push(`updated_at = NOW()`);

      const updateRes = await client.query(
        `UPDATE public.employees
            SET ${setClauses.join(', ')}
          WHERE id = $1::uuid
          RETURNING *`,
        values
      );
      if (!updateRes.rowCount || !updateRes.rows[0]) {
        throw new Error(`Failed to update employee ${cleanId}: zero rows updated.`);
      }

      const updatedRow = updateRes.rows[0];
      updatedRow.department_name = resolvedUpdatedDeptName || oldRow.department_name;

      // Clear optional soft-archive columns (migration 041) when reactivating an inactive employee
      if (isReactivating) {
        try {
          await client.query('SAVEPOINT sp_reactivate_clear_archive');
          await client.query(
            `UPDATE public.employees
                SET is_archived = FALSE, deactivated_at = NULL, deactivated_by = NULL
              WHERE id = $1::uuid`,
            [updatedRow.id]
          );
          await client.query('RELEASE SAVEPOINT sp_reactivate_clear_archive');
        } catch {
          try { await client.query('ROLLBACK TO SAVEPOINT sp_reactivate_clear_archive'); } catch { /* ignore */ }
        }
      }

      // Sync role, department, and status changes to company_memberships for this company only
      try {
        await client.query('SAVEPOINT sp_update_saas_membership');
        const membershipStatus = isActiveEmployeeRecord(updatedRow.status, updatedRow.account_status) ? 'ACTIVE' : 'SUSPENDED';
        const isMembershipActive = membershipStatus === 'ACTIVE';
        await client.query(
          `UPDATE public.company_memberships
              SET role_key = COALESCE($3, role_key),
                  role_label = COALESCE($4, role_label),
                  department_access = COALESCE($5, department_access),
                  status = $6,
                  revoked_at = CASE WHEN $8::boolean THEN NULL ELSE COALESCE(revoked_at, NOW()) END,
                  is_billing_admin = CASE WHEN $3 = 'ceo' THEN TRUE WHEN $3 IS NOT NULL THEN FALSE ELSE is_billing_admin END,
                  updated_at = NOW()
            WHERE company_id = $1
              AND (
                employee_record_id = $2::uuid
                OR LOWER(COALESCE(employee_code, '')) = LOWER($7)
                OR ($9 <> '' AND user_id IN (
                  SELECT id FROM public.users WHERE LOWER(TRIM(email)) = LOWER(TRIM($9))
                ))
              )`,
          [
            updatedRow.company_id || 'company-a',
            updatedRow.id,
            updatedMembershipRoleKey,
            updatedMembershipRoleLabel,
            resolvedUpdatedDeptName || null,
            membershipStatus,
            updatedRow.employee_id || '',
            isMembershipActive,
            updatedRow.email || oldRow.email || '',
          ]
        );
        if (membershipStatus === 'ACTIVE' && updatedRow.email) {
          await client.query(
            `UPDATE public.users
                SET account_status = 'ACTIVE',
                    updated_at = NOW()
              WHERE LOWER(TRIM(email)) = LOWER(TRIM($1))`,
            [updatedRow.email]
          );
        }
        await client.query('RELEASE SAVEPOINT sp_update_saas_membership');
      } catch {
        try { await client.query('ROLLBACK TO SAVEPOINT sp_update_saas_membership'); } catch { /* ignore */ }
      }

      // Record atomic UPDATE audit log
      try {
        await client.query('SAVEPOINT sp_update_audit');
        await client.query(
          `INSERT INTO public.employee_profile_audit_logs (
             company_id, employee_id, performed_by, changed_fields, old_values, new_values,
             employee_code, action, actor_user_id, operation_result, request_id
           )
           VALUES ($1, $2::uuid, $3, $4, $5::jsonb, $6::jsonb, $7, 'UPDATE', $8, 'SUCCESS', $9)`,
          [
            updatedRow.company_id || 'company-a',
            updatedRow.id,
            performer,
            changedFields,
            JSON.stringify(existingProfile),
            JSON.stringify(safeUpdates),
            updatedRow.employee_id,
            actorUserId,
            requestId,
          ]
        );
        await client.query('RELEASE SAVEPOINT sp_update_audit');
      } catch {
        try { await client.query('ROLLBACK TO SAVEPOINT sp_update_audit'); } catch { /* ignore */ }
      }

      return mapDbRowToEmployee(updatedRow);
    });

    if (updated) {
      invalidateAllEmployeeCaches({
        id: updated.id,
        employeeId: updated.employeeId,
        email: updated.email,
        companyId: updated.companyId,
      });
    }
    return updated;
  }

  /**
   * Soft-deactivates & archives an employee inside an atomic transaction while preserving
   * ALL historical HRMS records (attendance, leave, payroll, payslips, tasks, claims, assets,
   * reporting hierarchy, audit logs). Never physically deletes employee rows.
   */
  async deactivateEmployee(
    id: string,
    context?: { actor?: { id?: string; email?: string; employeeId?: string }; requestId?: string; reason?: string; companyId?: string }
  ): Promise<EmployeeRecord | null> {
    if (!id || isUnmockedTestEnv()) return null;
    const cleanId = id.trim();
    const scopeCompanyId = context?.companyId ? context.companyId.trim() : undefined;
    const performer = context?.actor?.email || context?.actor?.employeeId || 'HR Department';
    const actorUserId = context?.actor?.id || context?.actor?.employeeId || performer;
    const requestId = context?.requestId || crypto.randomUUID();

    const deactivated = await withTransaction(async client => {
      const lookupParams: unknown[] = [cleanId];
      const lookupCompanyClause = scopeCompanyId ? (lookupParams.push(scopeCompanyId), ` AND e.company_id = $2`) : '';
      const existingRes = await client.query(
        `SELECT e.*, d.name AS department_name
           FROM public.employees e
           LEFT JOIN public.departments d ON d.id = e.department_id
          WHERE (e.id::text = $1 OR LOWER(e.employee_id) = LOWER($1))${lookupCompanyClause}
          FOR UPDATE OF e`,
        lookupParams
      );
      const oldRow = existingRes.rows[0];
      if (!oldRow) return null;
      const targetCompanyId = oldRow.company_id || 'company-a';

      const existingProfile = stripAllSecretsDeep(
        typeof oldRow.profile_data === 'object' && oldRow.profile_data !== null ? oldRow.profile_data : {}
      );
      const nextTokenVersion = (Number(existingProfile.tokenVersion) || 1) + 1;
      const nowIso = new Date().toISOString();
      const nextProfile = stripAllSecretsDeep({
        ...existingProfile,
        status: 'Inactive',
        accountStatus: 'DEACTIVATED',
        isArchived: true,
        deactivatedAt: nowIso,
        deactivatedBy: performer,
        deactivationReason: context?.reason || 'Deactivated via Employee Directory',
        tokenVersion: nextTokenVersion,
        rowVersion: Number(oldRow.row_version || 1) + 1,
      });

      const updRes = await client.query(
        `UPDATE public.employees
            SET status = 'Inactive',
                account_status = 'DEACTIVATED',
                payroll_eligible = FALSE,
                profile_data = $2::jsonb,
                row_version = COALESCE(row_version, 1) + 1,
                updated_at = NOW()
          WHERE id = $1::uuid
          RETURNING *`,
        [oldRow.id, JSON.stringify(nextProfile)]
      );

      // Update optional soft-deactivation columns when migration 041 has been applied
      try {
        await client.query('SAVEPOINT sp_soft_deactivate_cols');
        await client.query(
          `UPDATE public.employees
              SET is_archived = TRUE, deactivated_at = NOW(), deactivated_by = $2
            WHERE id = $1::uuid`,
          [oldRow.id, performer]
        );
        await client.query('RELEASE SAVEPOINT sp_soft_deactivate_cols');
      } catch {
        try { await client.query('ROLLBACK TO SAVEPOINT sp_soft_deactivate_cols'); } catch { /* ignore */ }
      }

      // Suspend corresponding company_memberships row for this company without affecting other companies
      try {
        await client.query('SAVEPOINT sp_deactivate_membership');
        await client.query(
          `UPDATE public.company_memberships
              SET status = 'SUSPENDED', revoked_at = NOW(), updated_at = NOW()
            WHERE company_id = $1
              AND (employee_record_id = $2::uuid OR LOWER(COALESCE(employee_code, '')) = LOWER($3))`,
          [targetCompanyId, oldRow.id, oldRow.employee_id]
        );
        await client.query('RELEASE SAVEPOINT sp_deactivate_membership');
      } catch {
        try { await client.query('ROLLBACK TO SAVEPOINT sp_deactivate_membership'); } catch { /* ignore */ }
      }

      // Synchronize company_settings mirror with lock (preserves record as Inactive, scrubs passwords)
      try {
        await client.query('SAVEPOINT sp_deactivate_cs');
        const csRes = await client.query(
          `SELECT setting_val FROM public.company_settings WHERE company_id = $1 AND setting_key = 'employee_profiles_data' FOR UPDATE`,
          [targetCompanyId]
        );
        if (csRes.rows.length > 0) {
          let profilesMap = csRes.rows[0].setting_val || {};
          if (typeof profilesMap === 'string') {
            try { profilesMap = JSON.parse(profilesMap); } catch { profilesMap = {}; }
          }
          if (profilesMap && typeof profilesMap === 'object' && !Array.isArray(profilesMap)) {
            const empCode = oldRow.employee_id;
            const prevEntry = stripAllSecretsDeep(profilesMap[empCode] || profilesMap[oldRow.id] || {});
            const nextEntry = {
              ...prevEntry,
              status: 'Inactive',
              accountStatus: 'DEACTIVATED',
              isArchived: true,
              deactivatedAt: nowIso,
              updatedAt: nowIso,
            };
            if (empCode) profilesMap[empCode] = nextEntry;
            if (profilesMap[oldRow.id]) profilesMap[oldRow.id] = nextEntry;
            await client.query(
              `UPDATE public.company_settings SET setting_val = $1::jsonb, updated_at = NOW() WHERE company_id = $2 AND setting_key = 'employee_profiles_data'`,
              [JSON.stringify(profilesMap), targetCompanyId]
            );
          }
        }
        await client.query('RELEASE SAVEPOINT sp_deactivate_cs');
      } catch {
        try { await client.query('ROLLBACK TO SAVEPOINT sp_deactivate_cs'); } catch { /* ignore */ }
      }

      // Atomic DEACTIVATE audit log
      try {
        await client.query('SAVEPOINT sp_deactivate_audit');
        await client.query(
          `INSERT INTO public.employee_profile_audit_logs (
             company_id, employee_id, performed_by, changed_fields, old_values, new_values,
             employee_code, action, actor_user_id, operation_result, request_id
           )
           VALUES ($1, $2::uuid, $3, $4, $5::jsonb, $6::jsonb, $7, 'DEACTIVATE', $8, 'SUCCESS', $9)`,
          [
            oldRow.company_id || 'company-a',
            oldRow.id,
            performer,
            ['status', 'accountStatus', 'isArchived', 'payrollEligible'],
            JSON.stringify({ status: oldRow.status, accountStatus: oldRow.account_status, isArchived: Boolean(oldRow.is_archived) }),
            JSON.stringify({ status: 'Inactive', accountStatus: 'DEACTIVATED', isArchived: true, reason: context?.reason || 'Deactivated via Employee Directory' }),
            oldRow.employee_id,
            actorUserId,
            requestId,
          ]
        );
        await client.query('RELEASE SAVEPOINT sp_deactivate_audit');
      } catch {
        try { await client.query('ROLLBACK TO SAVEPOINT sp_deactivate_audit'); } catch { /* ignore */ }
      }

      const row = updRes.rows[0];
      row.department_name = oldRow.department_name;
      return mapDbRowToEmployee(row);
    });

    if (deactivated) {
      invalidateAllEmployeeCaches({
        id: deactivated.id,
        employeeId: deactivated.employeeId,
        email: deactivated.email,
        companyId: deactivated.companyId,
      });
      try {
        await refreshSessionRepository.revokeAllForUser(deactivated.employeeId);
      } catch {
        // Ignore if refresh sessions table unavailable
      }
      console.info('[EmployeeIntegrityMonitor] EMPLOYEE_SOFT_DEACTIVATED', {
        employeeId: deactivated.employeeId,
        actor: performer,
        requestId,
      });
    }

    return deactivated;
  }

  /**
   * Preserved method name for backward compatibility; always executes safe soft-deactivation
   * rather than destructive physical DELETE.
   */
  async deleteEmployee(
    id: string,
    context?: { actor?: { id?: string; email?: string; employeeId?: string }; requestId?: string; reason?: string; companyId?: string }
  ): Promise<boolean> {
    const deactivated = await this.deactivateEmployee(id, context);
    return Boolean(deactivated);
  }

  /**
   * Admin-only Employee Change History: combines immutable employee_profile_audit_logs
   * with non-sensitive auth_audit_logs for forensic investigation.
   */
  async getEmployeeAuditHistory(identifier: string, limit = 50, companyId?: string): Promise<EmployeeAuditEntry[]> {
    if (!identifier || isUnmockedTestEnv()) return [];
    const cleanId = identifier.trim();
    const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 200);

    const emp = await this.getEmployeeById(cleanId, companyId);
    if (companyId && !emp) return [];
    const targetUuid = emp?.id || (isUuid(cleanId) ? cleanId : null);
    const targetCode = emp?.employeeId || cleanId;
    const effectiveCompany = emp?.companyId || companyId;

    const entries: EmployeeAuditEntry[] = [];

    try {
      const logParams: unknown[] = [targetUuid, targetCode, safeLimit];
      const companyFilterSql = effectiveCompany
        ? (logParams.push(effectiveCompany), ` AND company_id = $4`)
        : '';
      const profileLogs = await query(
        `SELECT id::text, company_id, employee_id::text, employee_code, action, actor_user_id,
                performed_by, changed_fields, old_values, new_values, effective_dates,
                operation_result, request_id, created_at::text
           FROM public.employee_profile_audit_logs
          WHERE (($1::text IS NOT NULL AND employee_id::text = $1::text)
             OR LOWER(COALESCE(employee_code, '')) = LOWER($2))${companyFilterSql}
          ORDER BY created_at DESC
          LIMIT $3`,
        logParams
      );
      for (const row of profileLogs.rows) {
        entries.push({
          id: row.id,
          source: 'PROFILE',
          action: row.action || 'UPDATE',
          employeeId: row.employee_id || targetUuid || '',
          employeeCode: row.employee_code || targetCode,
          actorUserId: row.actor_user_id || row.performed_by || 'System',
          performedBy: row.performed_by || 'System',
          changedFields: Array.isArray(row.changed_fields) ? row.changed_fields : [],
          oldValues: row.old_values ? stripAllSecretsDeep(row.old_values) : null,
          newValues: row.new_values ? stripAllSecretsDeep(row.new_values) : null,
          effectiveDates: row.effective_dates || null,
          operationResult: row.operation_result || 'SUCCESS',
          requestId: row.request_id || null,
          timestamp: row.created_at,
        });
      }
    } catch {
      // Fall back cleanly if extended columns aren't migrated yet
      try {
        const legacyLogs = await query(
          `SELECT id::text, employee_id::text, performed_by, changed_fields, old_values, new_values, effective_dates, created_at::text
             FROM public.employee_profile_audit_logs
            WHERE $1::text IS NOT NULL AND employee_id::text = $1::text
            ORDER BY created_at DESC
            LIMIT $2`,
          [targetUuid, safeLimit]
        );
        for (const row of legacyLogs.rows) {
          entries.push({
            id: row.id,
            source: 'PROFILE',
            action: 'UPDATE',
            employeeId: row.employee_id || targetUuid || '',
            employeeCode: targetCode,
            actorUserId: row.performed_by || 'System',
            performedBy: row.performed_by || 'System',
            changedFields: Array.isArray(row.changed_fields) ? row.changed_fields : [],
            oldValues: row.old_values ? stripAllSecretsDeep(row.old_values) : null,
            newValues: row.new_values ? stripAllSecretsDeep(row.new_values) : null,
            effectiveDates: row.effective_dates || null,
            operationResult: 'SUCCESS',
            requestId: null,
            timestamp: row.created_at,
          });
        }
      } catch {
        // Table not yet created
      }
    }

    try {
      const authParams: unknown[] = [targetCode, safeLimit];
      const authCompanySql = effectiveCompany
        ? (authParams.push(effectiveCompany), ` AND (company_id = $3 OR company_id IS NULL)`)
        : '';
      const authLogs = await query(
        `SELECT id::text, action, employee_id, performed_by, performed_at::text, metadata
           FROM public.auth_audit_logs
          WHERE LOWER(employee_id) = LOWER($1)${authCompanySql}
          ORDER BY performed_at DESC
          LIMIT $2`,
        authParams
      );
      for (const row of authLogs.rows) {
        entries.push({
          id: row.id,
          source: 'AUTH',
          action: row.action,
          employeeId: targetUuid || '',
          employeeCode: row.employee_id || targetCode,
          actorUserId: row.performed_by || 'System',
          performedBy: row.performed_by || 'System',
          changedFields: [],
          oldValues: null,
          newValues: row.metadata ? stripAllSecretsDeep(row.metadata) : null,
          effectiveDates: null,
          operationResult: row.action?.includes('FAILED') ? 'FAILED' : 'SUCCESS',
          requestId: null,
          timestamp: row.performed_at,
        });
      }
    } catch {
      // Ignore if auth_audit_logs unavailable
    }

    entries.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
    return entries.slice(0, safeLimit);
  }

  /**
   * Read-only Employee Directory integrity & count monitoring (zero PII/secrets).
   */
  async getDirectoryIntegritySummary(companyId?: string): Promise<DirectoryIntegritySummary> {
    const databaseIdentity = getNonSecretDatabaseIdentity();
    const checkedAt = new Date().toISOString();

    if (isUnmockedTestEnv()) {
      return {
        databaseIdentity,
        counts: {
          totalEmployees: 0,
          activeEmployees: 0,
          inactiveEmployees: 0,
          onLeaveEmployees: 0,
          terminatedEmployees: 0,
          archivedEmployees: 0,
          orphanedDepartmentRefs: 0,
          orphanedManagerRefs: 0,
          duplicateEmployeeCodes: 0,
          duplicateEmails: 0,
        },
        checkedAt,
      };
    }

    const params: unknown[] = [];
    const whereClause = companyId ? (params.push(companyId), `WHERE e.company_id = $1`) : '';
    const subCompanyFilter = companyId ? `AND company_id = $1` : '';
    const subWhereCompany = companyId ? `WHERE company_id = $1` : '';

    const res = await query(
      `SELECT
         COUNT(*)::int AS total_employees,
         COUNT(*) FILTER (WHERE e.status::text = 'Active')::int AS active_employees,
         COUNT(*) FILTER (WHERE e.status::text = 'Inactive' OR COALESCE(e.account_status, 'ACTIVE') IN ('DEACTIVATED', 'DISABLED'))::int AS inactive_employees,
         COUNT(*) FILTER (WHERE e.status::text = 'On Leave')::int AS on_leave_employees,
         COUNT(*) FILTER (WHERE e.status::text = 'Terminated')::int AS terminated_employees,
         COUNT(*) FILTER (WHERE COALESCE((e.profile_data->>'isArchived')::boolean, FALSE) = TRUE)::int AS archived_employees,
         COUNT(*) FILTER (WHERE e.department_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.departments d WHERE d.id = e.department_id))::int AS orphaned_department_refs,
         COUNT(*) FILTER (WHERE e.reporting_manager_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.employees m WHERE m.id = e.reporting_manager_id))::int AS orphaned_manager_refs,
         (SELECT COUNT(*)::int FROM (SELECT LOWER(TRIM(employee_id)) FROM public.employees ${subWhereCompany} GROUP BY 1 HAVING COUNT(*) > 1) dc) AS duplicate_employee_codes,
         (SELECT COUNT(*)::int FROM (SELECT LOWER(TRIM(email::text)) FROM public.employees WHERE email IS NOT NULL AND TRIM(email::text) <> '' ${subCompanyFilter} GROUP BY 1 HAVING COUNT(*) > 1) de) AS duplicate_emails
       FROM public.employees e
       ${whereClause}`,
      params
    );

    const row = res.rows[0] || {};
    return {
      databaseIdentity,
      counts: {
        totalEmployees: Number(row.total_employees || 0),
        activeEmployees: Number(row.active_employees || 0),
        inactiveEmployees: Number(row.inactive_employees || 0),
        onLeaveEmployees: Number(row.on_leave_employees || 0),
        terminatedEmployees: Number(row.terminated_employees || 0),
        archivedEmployees: Number(row.archived_employees || 0),
        orphanedDepartmentRefs: Number(row.orphaned_department_refs || 0),
        orphanedManagerRefs: Number(row.orphaned_manager_refs || 0),
        duplicateEmployeeCodes: Number(row.duplicate_employee_codes || 0),
        duplicateEmails: Number(row.duplicate_emails || 0),
      },
      checkedAt,
    };
  }
}

export const employeeRepository = new EmployeeRepository();
