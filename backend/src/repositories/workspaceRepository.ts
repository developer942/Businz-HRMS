import crypto from 'crypto';
import bcrypt from 'bcrypt';
import { query, withTransaction, hasDatabaseColumn } from '../config/database.js';
import { employeeLimitService, isActiveEmployeeRecord } from '../services/employeeLimitService.js';
import { compressFaceAttendancePhoto } from '../services/attendancePhotoService.js';
import { reconcileAttendanceAfterShiftReassignment } from '../services/latePolicyService.js';

const IS_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const SECRET_SETTING_KEYS = new Set([
  'smtp_config',
  'whatsapp_integration',
  'whatsapp_config',
  'gemini_ai_config',
  'ai_gemini_config',
]);

const PRIVILEGED_ONLY_SETTING_KEYS = new Set([
  'employee_profiles_data',
  'rbac_roles_data',
  'candidates_data',
  'data_deletion_requests_data',
]);

const SECRET_SETTING_PREFIXES = [
  'smtp_config:',
  'smtp_config_',
  'sms_otp_config:',
  'sms_otp_config_',
  'whatsapp_integration_',
  'whatsapp_integration:',
  'gemini_ai_config:',
  'ai_gemini_config:',
  'meta_ads_config:',
  'meta_ads_config_',
  'accounting_config:',
  'accounting_config_',
  'biometrics_config:',
  'biometrics_config_',
];

export const STANDARD_EMPLOYEE_WRITABLE_SETTINGS = new Set([
  'shared_notifications_data',
  'shift_requests_vps_data',
  'shift_requests_data',
  'loan_records_data',
  'leave_requests_data',
  'face_logs_data',
]);

const SENSITIVE_COLLEAGUE_KEY_RE =
  /aadha+r|bank|account_?num|ifsc|salary|ctc|allowance|pan_?num|^pan$|uan|pf_?num|esi_?num|with_?pf|payroll_?elig|password|secret|token|document|kyc|identity|_versionHistory|last_?drawn|emergency_?contact|address|pincode|dob|personal_?email/i;

function scrubSensitiveEmployeeFieldsDeep(value: unknown, depth = 0): any {
  if (depth > 8 || value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => scrubSensitiveEmployeeFieldsDeep(item, depth + 1));
  }
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(value as Record<string, any>)) {
    if (SENSITIVE_COLLEAGUE_KEY_RE.test(k)) continue;
    out[k] = scrubSensitiveEmployeeFieldsDeep(v, depth + 1);
  }
  return out;
}

function isEmployeeRowSelf(row: Record<string, any>, caller?: WorkspaceCaller): boolean {
  if (!caller || !row || typeof row !== 'object') return false;
  const callerId = String(caller.id || '').trim().toLowerCase();
  const callerCode = String(caller.employeeId || '').trim().toLowerCase();
  const callerEmail = String(caller.email || '').trim().toLowerCase();
  const rowId = String(row.id || '').trim().toLowerCase();
  const rowCode = String(row.employee_id || row.employeeId || '').trim().toLowerCase();
  const rowEmail = String(row.email || '').trim().toLowerCase();
  return Boolean(
    (callerId && rowId && callerId === rowId) ||
    (callerCode && rowCode && callerCode === rowCode) ||
    (callerEmail && rowEmail && callerEmail === rowEmail)
  );
}

function redactColleagueEmployeeRow(row: Record<string, any>, caller?: WorkspaceCaller): Record<string, any> {
  if (!caller || caller.isPrivileged || isEmployeeRowSelf(row, caller)) {
    return row;
  }
  const safeCopy = scrubSensitiveEmployeeFieldsDeep(row) as Record<string, any>;
  delete safeCopy.phone;
  delete safeCopy.mobile;
  delete safeCopy.marital_status;
  delete safeCopy.highest_qualification;
  delete safeCopy.degree_name;
  delete safeCopy.specialization;
  delete safeCopy.university;
  delete safeCopy.year_of_passing;
  delete safeCopy.grade_percentage;
  delete safeCopy.experience_profile;
  delete safeCopy.total_experience;
  delete safeCopy.previous_company;
  delete safeCopy.previous_designation;
  delete safeCopy.previous_department;
  delete safeCopy.employment_start_date;
  delete safeCopy.employment_end_date;
  delete safeCopy.previous_company_location;
  if (safeCopy.profile_data && typeof safeCopy.profile_data === 'object') {
    delete safeCopy.profile_data.phone;
    delete safeCopy.profile_data.mobile;
    delete safeCopy.profile_data.experienceDetails;
    delete safeCopy.profile_data.systemAccess;
  }
  return safeCopy;
}

const CORE_EXCLUDED_SETTINGS = [
  'face_logs_data',
  'expenses_data',
  'employee_profiles_data',
  'company_info',
  'payroll_records_data',
  'candidates_data',
  'trip_sessions_data',
  'field_assignments_data',
];

const ASSET_NULLABLE_COLUMNS = new Set([
  'warranty_expiry',
  'purchase_date',
  'assigned_date',
  'assigned_employee_id',
  'assigned_department_id',
  'serial_number',
  'notes',
]);

const EMPLOYEE_WRITABLE_COLUMNS = new Set([
  'employee_id', 'first_name', 'last_name', 'email', 'department_id', 'designation',
  'reporting_manager_id', 'reporting_manager_name', 'basic_salary', 'phone', 'status',
  'role_id', 'must_change_password', 'account_status', 'attendance_method', 'dob',
  'gender', 'joining_date', 'employment_type', 'branch', 'address', 'address_line1',
  'address_line2', 'city', 'state', 'country', 'pincode', 'bank_name', 'account_number',
  'ifsc_code', 'pan_number', 'uan_number', 'work_shift', 'gps_allowed',
  'highest_qualification', 'degree_name', 'specialization', 'university',
  'year_of_passing', 'grade_percentage', 'experience_profile', 'total_experience',
  'previous_company', 'previous_designation', 'previous_department',
  'employment_start_date', 'employment_end_date', 'last_drawn_salary',
  'previous_company_location', 'avatar_url', 'allowances_hra',
  'allowances_transport', 'allowances_medical', 'allowances_special', 'profile_data',
]);

const EMPLOYEE_SELF_UPDATE_COLUMNS = new Set([
  'phone', 'address', 'address_line1', 'address_line2',
  'city', 'state', 'country', 'pincode', 'avatar_url', 'profile_data',
]);

const DEFAULT_ROLE_EMPLOYEE_ID = '965e3410-4ab8-4930-9740-89aa34216ac3';
const DEFAULT_ROLE_CEO_ID = '42a8b0c3-22e5-40a0-bf78-2dd14475c6d6';

export interface WorkspaceCaller {
  id: string;
  employeeId?: string;
  email: string;
  name?: string;
  role: string;
  companyId: string;
  isPrivileged: boolean;
}

export function isSecretSettingKey(key: string): boolean {
  const clean = String(key || '').trim().toLowerCase();
  if (!clean) return false;
  if (SECRET_SETTING_KEYS.has(clean)) return true;
  return SECRET_SETTING_PREFIXES.some(p => clean.startsWith(p));
}

function matchesCallerName(raw: unknown, callerName?: string): boolean {
  const cleanCaller = String(callerName || '').trim().toLowerCase();
  if (!cleanCaller) return false;
  const normalized = String(raw || '').trim().toLowerCase();
  if (!normalized) return false;
  if (normalized === cleanCaller) return true;
  if (normalized.startsWith(`${cleanCaller} (`)) return true;
  const stripped = normalized.replace(/\s*\([^)]*\)\s*$/, '').trim();
  return stripped === cleanCaller;
}

const EMPLOYEE_SCOPED_ARRAY_SETTINGS = new Set([
  'payroll_records_data',
  'leave_requests_data',
  'loan_records_data',
  'overtime_records_data',
  'employee_rewards_data',
  'field_assignments_data',
  'trip_sessions_data',
  'tracking_alerts_data',
  'attendance_records_data',
  'face_logs_data',
]);

function filterSettingValueForCaller(key: string, val: any, caller?: WorkspaceCaller | boolean): any {
  if (typeof caller === 'boolean' || !caller || caller.isPrivileged) {
    return val;
  }
  if (!EMPLOYEE_SCOPED_ARRAY_SETTINGS.has(key) || !Array.isArray(val)) {
    return val;
  }
  const callerIds = new Set(
    [caller.employeeId, caller.id]
      .filter(Boolean)
      .map(v => String(v).trim().toLowerCase())
  );
  const callerName = String(caller.name || '').trim().toLowerCase();
  return val.filter((entry: any) => {
    if (!entry || typeof entry !== 'object') return false;
    const empId = String(entry.employeeId || entry.employee_id || '').trim().toLowerCase();
    if (empId && callerIds.has(empId)) return true;
    const empName = String(entry.employeeName || entry.employee_name || '').trim().toLowerCase();
    if (!empId && callerName && empName && empName === callerName) return true;
    return false;
  });
}

function isWorkspaceTaskVisibleToCaller(task: Record<string, any>, caller: WorkspaceCaller): boolean {
  const identifiers = new Set(
    [caller.employeeId, caller.id]
      .filter(Boolean)
      .map(v => String(v).trim().toLowerCase())
  );
  const cleanName = String(caller.name || '').trim().toLowerCase();
  if (identifiers.size === 0 && !cleanName) return false;

  const directValues = [
    task.responsiblePersonId,
    task.responsiblePersonName,
    task.employeeId,
    task.assignedTo,
    task.assigneeId,
    task.assignedBy,
    task.assignedById,
    task.assignedByName,
    task.createdBy,
    task.createdById,
  ];
  if (
    directValues.some((v) => {
      const norm = String(v || '').trim().toLowerCase();
      return (norm && identifiers.has(norm)) || matchesCallerName(v, cleanName);
    })
  ) {
    return true;
  }

  const assignees = [
    ...(Array.isArray(task.assignees) ? task.assignees : []),
    ...(Array.isArray(task.assignedEmployees) ? task.assignedEmployees : []),
  ];
  return assignees.some((assignee: any) => {
    if (typeof assignee === 'string') {
      const norm = assignee.trim().toLowerCase();
      return identifiers.has(norm) || matchesCallerName(assignee, cleanName);
    }
    if (!assignee || typeof assignee !== 'object') return false;
    const idVals = [assignee.id, assignee.employeeId, assignee.employee_id]
      .map(v => String(v || '').trim().toLowerCase());
    if (idVals.some(v => v && identifiers.has(v))) return true;
    return matchesCallerName(assignee.employeeName || assignee.name, cleanName);
  });
}

function isWorkspaceAssetVisibleToCaller(
  asset: Record<string, any>,
  caller: WorkspaceCaller,
  resolvedEmpUuid?: string
): boolean {
  const identifiers = new Set(
    [caller.employeeId, caller.id, resolvedEmpUuid]
      .filter(Boolean)
      .map(v => String(v).trim().toLowerCase())
  );
  const cleanName = String(caller.name || '').trim().toLowerCase();
  const idVals = [
    asset.assigned_employee_id,
    asset.assignedEmployeeId,
    asset.employee_id,
    asset.employeeId,
  ]
    .map(v => String(v || '').trim().toLowerCase());
  if (idVals.some(v => v && identifiers.has(v))) return true;
  return matchesCallerName(asset.assigned_employee_name || asset.assignedEmployeeName, cleanName);
}

function stripPasswordColumn<T extends Record<string, any>>(row: T): T {
  if (!row || typeof row !== 'object') return row;
  const copy: Record<string, any> = { ...row };
  delete copy.password;
  delete copy.password_hash;
  return copy as T;
}

function normalizeLeaveType(raw?: string): string {
  const rawType = String(raw || '').toLowerCase();
  if (rawType.includes('sick')) return 'Sick Leave';
  if (rawType.includes('emergency')) return 'Emergency Leave';
  if (rawType.includes('unpaid') || rawType.includes('loss') || rawType.includes('lop')) return 'Unpaid Leave';
  if (rawType.includes('paid') || rawType.includes('earn') || rawType.includes('annual')) return 'Paid Leave';
  if (rawType.includes('wfh') || rawType.includes('home')) return 'Work From Home';
  return 'Casual Leave';
}

function normalizeAttendanceStatus(raw?: string): string {
  const rawStatus = String(raw || '').toLowerCase().trim();
  if (rawStatus === 'mu' || rawStatus.includes('missing punch') || rawStatus.includes('missed punch')) return 'Missing Punch';
  if (rawStatus.includes('absent') || rawStatus.includes('unpaid')) return 'Absent';
  if (rawStatus === 'late') return 'Late';
  if (rawStatus.includes('half')) return 'Half Day';
  if (rawStatus.includes('home') || rawStatus.includes('wfh')) return 'Work From Home';
  if (rawStatus === 'holiday') return 'Holiday';
  if (rawStatus.includes('week off') || rawStatus === 'weekoff') return 'Week Off';
  if (rawStatus.includes('leave')) return 'On Leave';
  return 'Present';
}

export class WorkspaceRepository {
  async resolveDepartmentId(companyId: string, departmentName?: string, departmentId?: string, allowCreate = false): Promise<string | undefined> {
    if (departmentId && IS_UUID_RE.test(departmentId.trim())) {
      const byId = await query<{ id: string }>(
        `SELECT id FROM public.departments WHERE id = $1::uuid AND company_id = $2 LIMIT 1`,
        [departmentId.trim(), companyId]
      );
      if (byId.rows[0]?.id) return byId.rows[0].id;
    }

    const cleanName = String(departmentName || '').trim();
    if (cleanName) {
      const byName = await query<{ id: string }>(
        `SELECT id FROM public.departments
          WHERE company_id = $1 AND (LOWER(TRIM(name)) = LOWER($2) OR LOWER(TRIM(COALESCE(code, ''))) = LOWER($2))
          LIMIT 1`,
        [companyId, cleanName]
      );
      if (byName.rows[0]?.id) return byName.rows[0].id;

      if (allowCreate) {
        const cleanCode = cleanName.substring(0, 4).toUpperCase().replace(/[^A-Z0-9]/g, '') || 'DEPT';
        try {
          const created = await query<{ id: string }>(
            `INSERT INTO public.departments (company_id, name, code)
             VALUES ($1, $2, $3)
             RETURNING id`,
            [companyId, cleanName, cleanCode]
          );
          if (created.rows[0]?.id) return created.rows[0].id;
        } catch {
          const fallbackCode = `${cleanCode.substring(0, 2)}${Math.floor(10 + Math.random() * 90)}`;
          const retry = await query<{ id: string }>(
            `INSERT INTO public.departments (company_id, name, code)
             VALUES ($1, $2, $3)
             RETURNING id`,
            [companyId, cleanName, fallbackCode]
          );
          if (retry.rows[0]?.id) return retry.rows[0].id;
        }
      }
    }

    return undefined;
  }

  async resolveEmployeeUuid(companyId: string, employeeIdOrCode?: string | null): Promise<{ id: string; employee_id: string } | null> {
    const clean = String(employeeIdOrCode || '').trim();
    if (!clean) return null;

    if (IS_UUID_RE.test(clean)) {
      const res = await query<{ id: string; employee_id: string }>(
        `SELECT id, employee_id FROM public.employees WHERE id = $1::uuid AND company_id = $2 LIMIT 1`,
        [clean, companyId]
      );
      if (res.rows[0]) return res.rows[0];
    }

    const res = await query<{ id: string; employee_id: string }>(
      `SELECT id, employee_id
         FROM public.employees
        WHERE company_id = $1
          AND (LOWER(TRIM(employee_id)) = LOWER($2) OR LOWER(TRIM(COALESCE(email::text, ''))) = LOWER($2))
        LIMIT 1`,
      [companyId, clean]
    );
    return res.rows[0] || null;
  }

  // --------------------------------------------------------------------------
  // EMPLOYEES
  // --------------------------------------------------------------------------
  async getEmployees(companyId: string, caller?: WorkspaceCaller): Promise<any[]> {
    const res = await query<any>(
      `SELECT e.*,
              d.id AS dept_rel_id,
              d.name AS dept_rel_name,
              d.code AS dept_rel_code
         FROM public.employees e
         LEFT JOIN public.departments d ON d.id = e.department_id AND d.company_id = e.company_id
        WHERE e.company_id = $1
        ORDER BY e.created_at DESC`,
      [companyId]
    );
    return res.rows.map((row) => {
      const clean = stripPasswordColumn(row);
      const dept = clean.dept_rel_id
        ? { id: clean.dept_rel_id, name: clean.dept_rel_name, code: clean.dept_rel_code }
        : null;
      delete clean.dept_rel_id;
      delete clean.dept_rel_name;
      delete clean.dept_rel_code;
      return redactColleagueEmployeeRow({ ...clean, departments: dept }, caller);
    });
  }

  async insertEmployee(companyId: string, emp: Record<string, any>): Promise<any> {
    const deptId = await this.resolveDepartmentId(companyId, emp.department, emp.department_id, true);
    const manager = emp.reporting_manager_id
      ? await this.resolveEmployeeUuid(companyId, String(emp.reporting_manager_id))
      : null;

    let normalizedPhone: string | null = null;
    if (emp.phone) {
      let digits = String(emp.phone).replace(/\D/g, '');
      if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
      if (/^[6-9]\d{9}$/.test(digits)) normalizedPhone = digits;
    }

    const isCeo =
      emp.designation === 'CEO' ||
      (typeof emp.designation === 'string' && emp.designation.toLowerCase().includes('ceo'));
    const rawPassword = String(emp.password || 'Password@123').trim();
    const hashedPassword = rawPassword.startsWith('$2') ? rawPassword : await bcrypt.hash(rawPassword, 10);

    const payload: Record<string, any> = {
      company_id: companyId,
      employee_id: String(emp.employee_id).trim(),
      first_name: String(emp.first_name).trim(),
      last_name: String(emp.last_name || '').trim(),
      email: String(emp.email || '').toLowerCase().trim(),
      password: hashedPassword,
      department_id: deptId || null,
      designation: emp.designation || 'Staff',
      reporting_manager_id: manager?.id || null,
      reporting_manager_name: emp.reporting_manager_name || null,
      basic_salary: Number(emp.basic_salary) || 15000,
      phone: normalizedPhone,
      status: emp.status || 'Active',
      role_id: emp.role_id || (isCeo ? DEFAULT_ROLE_CEO_ID : DEFAULT_ROLE_EMPLOYEE_ID),
      must_change_password: emp.must_change_password ?? false,
      account_status: emp.account_status || 'ACTIVE',
      attendance_method: emp.attendance_method || (isCeo ? 'Exempt' : 'Face Scan'),
    };

    for (const [k, v] of Object.entries(emp)) {
      if (!EMPLOYEE_WRITABLE_COLUMNS.has(k) || v === undefined) continue;
      if (k === 'department_id') payload[k] = deptId || null;
      else if (k === 'reporting_manager_id') payload[k] = manager?.id || null;
      else if (k === 'phone') payload[k] = normalizedPhone;
      else payload[k] = v;
    }

    const cols = Object.keys(payload);
    const vals = cols.map((c) => (c === 'profile_data' && payload[c] && typeof payload[c] === 'object' ? JSON.stringify(payload[c]) : payload[c]));
    const placeholders = cols.map((_, idx) => `$${idx + 1}`).join(', ');
    const inserted = await withTransaction(async (client) => {
      if (isActiveEmployeeRecord(payload.status, payload.account_status)) {
        await employeeLimitService.assertCanAddActiveEmployees(client, companyId, 1);
      }
      return client.query<any>(
        `INSERT INTO public.employees (${cols.join(', ')})
         VALUES (${placeholders})
         RETURNING *`,
        vals
      );
    });
    const created = stripPasswordColumn(inserted.rows[0]);

    // Sync unified identity & company membership if Phase 1 SaaS tables are present
    try {
      const emailLow = String(created.email || '').toLowerCase().trim();
      if (emailLow) {
        const existingU = await query<{ id: string; is_platform_super_admin: boolean }>(
          `SELECT id, is_platform_super_admin FROM public.users WHERE LOWER(TRIM(email)) = $1 LIMIT 1`,
          [emailLow]
        );
        if (!existingU.rows[0]?.is_platform_super_admin) {
          let platformUserId = existingU.rows[0]?.id;
          if (!platformUserId) {
            const userRes = await query<{ id: string }>(
              `INSERT INTO public.users (email, password_hash, full_name, phone, is_platform_super_admin, account_status)
               VALUES ($1, $2, $3, $4, FALSE, 'ACTIVE')
               RETURNING id`,
              [emailLow, hashedPassword, `${created.first_name} ${created.last_name}`.trim(), normalizedPhone]
            );
            platformUserId = userRes.rows[0]?.id;
          }
          if (platformUserId) {
            const rawRole = String(emp.role || emp.profile_data?.systemAccess?.role || emp.designation || '').toLowerCase();
            const roleKey = isCeo || rawRole === 'ceo'
              ? 'ceo'
              : (rawRole.includes('hr') || emp.role_id === '778f15fb-584e-4452-9768-eb305fd09966')
              ? 'hr_admin'
              : (rawRole.includes('account') || rawRole.includes('finance') || emp.role_id === 'd89d1984-d3ff-4d30-9f0e-3cda85b32e0a')
              ? 'finance_manager'
              : (rawRole.includes('department') || rawRole.includes('dept'))
              ? 'dept_manager'
              : 'employee';
            const roleLabel =
              roleKey === 'ceo' ? 'CEO'
              : roleKey === 'hr_admin' ? 'HR Manager'
              : roleKey === 'finance_manager' ? 'Finance Manager'
              : roleKey === 'dept_manager' ? 'Department Manager'
              : 'Employee';
            await query(
              `INSERT INTO public.company_memberships (user_id, company_id, employee_record_id, employee_code, role_key, role_label, status, is_billing_admin)
               VALUES ($1::uuid, $2, $3::uuid, $4, $5, $6, 'ACTIVE', $7)
               ON CONFLICT (user_id, company_id) DO UPDATE SET
                 employee_record_id = EXCLUDED.employee_record_id,
                 employee_code = EXCLUDED.employee_code,
                 role_key = EXCLUDED.role_key,
                 role_label = EXCLUDED.role_label,
                 status = 'ACTIVE',
                 updated_at = NOW()`,
              [platformUserId, companyId, created.id, created.employee_id, roleKey, roleLabel, roleKey === 'ceo']
            );
          }
        }
      }
    } catch {
      // Non-fatal in minimal test schemas
    }

    return created;
  }

  async updateEmployee(companyId: string, idOrEmpId: string, updates: Record<string, any>, isPrivileged: boolean): Promise<any | null> {
    const existing = await this.resolveEmployeeUuid(companyId, idOrEmpId);
    if (!existing) return null;

    const patch: Record<string, any> = {};
    for (const [k, v] of Object.entries(updates || {})) {
      if (v === undefined) continue;
      if (k === 'company_id' || k === 'id' || k === 'password' || k === 'password_hash') continue;
      if (!isPrivileged && !EMPLOYEE_SELF_UPDATE_COLUMNS.has(k)) continue;
      if (!EMPLOYEE_WRITABLE_COLUMNS.has(k) && k !== 'department') continue;
      patch[k] = v;
    }

    if (!isPrivileged && patch.profile_data && typeof patch.profile_data === 'object') {
      const sanitizedProfile = scrubSensitiveEmployeeFieldsDeep(patch.profile_data) as Record<string, any>;
      delete sanitizedProfile.systemAccess;
      delete sanitizedProfile.role;
      delete sanitizedProfile.status;
      delete sanitizedProfile.accountStatus;
      delete sanitizedProfile.employeeId;
      delete sanitizedProfile.email;

      // Preserve existing server-side profile_data (including HR-managed salary/bank/KYC/systemAccess)
      // while merging only safe non-sensitive self-service edits on top.
      const prevRes = await query<{ profile_data: any }>(
        `SELECT profile_data FROM public.employees WHERE id = $1::uuid AND company_id = $2 LIMIT 1`,
        [existing.id, companyId]
      );
      const prevProfile =
        prevRes.rows[0]?.profile_data && typeof prevRes.rows[0].profile_data === 'object'
          ? prevRes.rows[0].profile_data
          : {};
      patch.profile_data = {
        ...prevProfile,
        ...sanitizedProfile,
      };
    }

    if (isPrivileged && (patch.department_id !== undefined || patch.department !== undefined)) {
      patch.department_id = (await this.resolveDepartmentId(companyId, patch.department, patch.department_id, false)) || null;
    }
    delete patch.department;

    if (Object.keys(patch).length === 0) {
      const current = await query<any>(`SELECT * FROM public.employees WHERE id = $1::uuid AND company_id = $2 LIMIT 1`, [existing.id, companyId]);
      return current.rows[0] ? stripPasswordColumn(current.rows[0]) : null;
    }

    const keys = Object.keys(patch);
    const vals: any[] = [existing.id, companyId];
    const sets: string[] = [];
    for (const k of keys) {
      const val = k === 'profile_data' && patch[k] && typeof patch[k] === 'object' ? JSON.stringify(patch[k]) : patch[k];
      vals.push(val);
      sets.push(`${k} = $${vals.length}`);
    }
    sets.push(`updated_at = NOW()`);

    const updated = await query<any>(
      `UPDATE public.employees SET ${sets.join(', ')}
        WHERE id = $1::uuid AND company_id = $2
        RETURNING *`,
      vals
    );
    return updated.rows[0] ? stripPasswordColumn(updated.rows[0]) : null;
  }

  async deleteEmployee(companyId: string, idOrEmpId: string): Promise<boolean> {
    const emp = await this.resolveEmployeeUuid(companyId, idOrEmpId);
    if (!emp) return false;

    const childTables = [
      'attendance_records', 'leave_requests', 'task_assignees', 'task_updates',
      'payroll_records', 'salary_structures', 'performance_scores', 'expenses',
      'shift_assignments', 'shift_requests', 'employee_documents', 'face_logs',
      'field_duty_assignments', 'field_trip_sessions', 'field_location_points',
      'field_tracking_alerts', 'notification_recipients',
    ];

    return withTransaction(async (client) => {
      for (const tbl of childTables) {
        await client.query(`DELETE FROM public.${tbl} WHERE employee_id = $1::uuid`, [emp.id]).catch(() => {});
      }
      await client.query(
        `DELETE FROM public.password_resets WHERE LOWER(employee_id) = LOWER($1)`,
        [emp.employee_id]
      ).catch(() => {});
      await client.query(
        `UPDATE public.departments SET head_id = NULL WHERE head_id = $1::uuid AND company_id = $2`,
        [emp.id, companyId]
      ).catch(() => {});
      await client.query(
        `UPDATE public.assets SET assigned_employee_id = NULL, status = 'Available' WHERE assigned_employee_id = $1::uuid AND company_id = $2`,
        [emp.id, companyId]
      ).catch(() => {});
      await client.query(
        `UPDATE public.tasks SET responsible_person_id = NULL WHERE responsible_person_id = $1::uuid AND company_id = $2`,
        [emp.id, companyId]
      ).catch(() => {});
      await client.query(
        `UPDATE public.enterprise_tasks SET responsible_person_id = NULL, responsible_person_name = NULL WHERE responsible_person_id = $1 AND company_id = $2`,
        [emp.employee_id, companyId]
      ).catch(() => {});
      await client.query(
        `UPDATE public.company_memberships SET status = 'REVOKED', revoked_at = NOW() WHERE employee_record_id = $1::uuid AND company_id = $2`,
        [emp.id, companyId]
      ).catch(() => {});

      const del = await client.query(
        `DELETE FROM public.employees WHERE id = $1::uuid AND company_id = $2`,
        [emp.id, companyId]
      );
      return (del.rowCount ?? 0) > 0;
    });
  }

  // --------------------------------------------------------------------------
  // COMPANY SETTINGS
  // --------------------------------------------------------------------------
  async getCompanySetting(companyId: string, key: string, caller?: WorkspaceCaller): Promise<any | null> {
    if (isSecretSettingKey(key)) return null;
    if (caller && !caller.isPrivileged && PRIVILEGED_ONLY_SETTING_KEYS.has(key)) {
      return null;
    }
    const res = await query<{ setting_val: any }>(
      `SELECT setting_val FROM public.company_settings
        WHERE company_id = $1 AND setting_key = $2
        LIMIT 1`,
      [companyId, key]
    );
    const val = res.rows[0]?.setting_val ?? null;
    return filterSettingValueForCaller(key, val, caller);
  }

  async saveCompanySetting(companyId: string, key: string, val: any, caller?: WorkspaceCaller): Promise<boolean> {
    if (isSecretSettingKey(key)) return false;
    if ((key === 'company_info' || key.startsWith('company_info_')) && (!val || typeof val !== 'object')) {
      return false;
    }

    let finalVal = val;

    // Non-privileged callers may only write safely merged own records on allowlisted settings;
    // never let a regular employee overwrite, alter, or wipe colleagues' records.
    if (caller && !caller.isPrivileged) {
      if (!STANDARD_EMPLOYEE_WRITABLE_SETTINGS.has(key)) {
        return false;
      }
      if (!Array.isArray(val)) {
        return false;
      }

      const existingRes = await query<{ setting_val: any }>(
        `SELECT setting_val FROM public.company_settings
          WHERE company_id = $1 AND setting_key = $2
          LIMIT 1`,
        [companyId, key]
      );
      const existingArr: any[] = Array.isArray(existingRes.rows[0]?.setting_val)
        ? existingRes.rows[0].setting_val
        : [];
      const existingById = new Map<string, any>();
      for (const item of existingArr) {
        if (item && typeof item === 'object' && item.id) {
          existingById.set(String(item.id), item);
        }
      }

      const callerIds = new Set(
        [caller.employeeId, caller.id]
          .filter(Boolean)
          .map((v) => String(v).trim().toLowerCase())
      );
      const callerName = String(caller.name || '').trim().toLowerCase();
      const belongsToCaller = (entry: any): boolean => {
        if (!entry || typeof entry !== 'object') return false;
        const empId = String(entry.employeeId || entry.employee_id || '').trim().toLowerCase();
        if (empId && callerIds.has(empId)) return true;
        const empName = String(entry.employeeName || entry.employee_name || '').trim().toLowerCase();
        return Boolean(!empId && callerName && empName && empName === callerName);
      };

      if (key === 'shared_notifications_data') {
        const mergedList = [...existingArr];
        for (const inc of val) {
          if (!inc || typeof inc !== 'object' || !inc.id) continue;
          const id = String(inc.id);
          const prev = existingById.get(id);
          if (!prev) {
            mergedList.unshift(inc);
            existingById.set(id, inc);
          } else if (Array.isArray(inc.readBy)) {
            const idx = mergedList.findIndex((x) => String(x?.id) === id);
            if (idx >= 0) {
              const combinedReadBy = Array.from(
                new Set([...(Array.isArray(prev.readBy) ? prev.readBy : []), ...inc.readBy])
              );
              mergedList[idx] = { ...prev, readBy: combinedReadBy };
            }
          }
        }
        finalVal = mergedList.slice(0, 500);
      } else if (key === 'face_logs_data') {
        const newlyAdded: any[] = [];
        for (const inc of val) {
          if (!inc || typeof inc !== 'object' || !inc.id) continue;
          if (existingById.has(String(inc.id))) continue;
          if (!belongsToCaller(inc)) continue;
          newlyAdded.push(inc);
        }
        finalVal = [...newlyAdded, ...existingArr].slice(0, 500);
      } else {
        // leave_requests_data, shift_requests_data, shift_requests_vps_data, loan_records_data:
        // preserve ALL existing records untouched; only allow prepending genuinely new Pending items for self.
        const newlySubmittedByCaller: any[] = [];
        for (const inc of val) {
          if (!inc || typeof inc !== 'object' || !inc.id) continue;
          if (existingById.has(String(inc.id))) continue;
          if (!belongsToCaller(inc)) continue;
          newlySubmittedByCaller.push({
            ...inc,
            status: 'Pending',
          });
        }
        finalVal = [...newlySubmittedByCaller, ...existingArr];
      }
    }

    await query(
      `INSERT INTO public.company_settings (company_id, setting_key, setting_val, updated_at)
       VALUES ($1, $2, $3::jsonb, NOW())
       ON CONFLICT (company_id, setting_key)
       DO UPDATE SET setting_val = EXCLUDED.setting_val, updated_at = NOW()`,
      [companyId, key, JSON.stringify(finalVal ?? null)]
    );
    return true;
  }

  async getCompanySettingsMetadata(companyId: string): Promise<Record<string, string>> {
    const res = await query<{ setting_key: string; updated_at: any }>(
      `SELECT setting_key, updated_at FROM public.company_settings WHERE company_id = $1`,
      [companyId]
    );
    const out: Record<string, string> = {};
    for (const row of res.rows) {
      if (row.setting_key && !isSecretSettingKey(row.setting_key)) {
        out[row.setting_key] = row.updated_at ? new Date(row.updated_at).toISOString() : '';
      }
    }
    return out;
  }

  async getCoreCompanySettings(
    companyId: string,
    callerOrPrivileged: WorkspaceCaller | boolean
  ): Promise<Record<string, any>> {
    const isPrivileged = typeof callerOrPrivileged === 'boolean' ? callerOrPrivileged : callerOrPrivileged.isPrivileged;
    const excluded = isPrivileged
      ? CORE_EXCLUDED_SETTINGS
      : [...CORE_EXCLUDED_SETTINGS, ...PRIVILEGED_ONLY_SETTING_KEYS, 'payroll_settings_data', 'smtp_config'];
    const res = await query<{ setting_key: string; setting_val: any }>(
      `SELECT setting_key, setting_val FROM public.company_settings
        WHERE company_id = $1
          AND NOT (setting_key = ANY($2::text[]))`,
      [companyId, excluded]
    );
    const out: Record<string, any> = {};
    for (const row of res.rows) {
      if (row.setting_key && !isSecretSettingKey(row.setting_key)) {
        out[row.setting_key] = filterSettingValueForCaller(row.setting_key, row.setting_val, callerOrPrivileged);
      }
    }
    return out;
  }

  async getCompanySettingsByKeys(
    companyId: string,
    keys: string[],
    callerOrPrivileged: WorkspaceCaller | boolean
  ): Promise<Record<string, any>> {
    const isPrivileged = typeof callerOrPrivileged === 'boolean' ? callerOrPrivileged : callerOrPrivileged.isPrivileged;
    const hasCallerIdentity = typeof callerOrPrivileged === 'object' && callerOrPrivileged !== null;
    const allowedKeys = Array.from(new Set(keys.map(k => String(k || '').trim()).filter(Boolean)))
      .filter(k => !isSecretSettingKey(k))
      .filter(k => {
        if (isPrivileged) return true;
        if (PRIVILEGED_ONLY_SETTING_KEYS.has(k)) return false;
        // Allow non-privileged callers to fetch their own filtered rows from payroll_records_data
        // (mirrors Mobile dataGatewayController.ts so Employee Web Payslip retains full breakdown)
        if (k === 'payroll_records_data') return hasCallerIdentity;
        return true;
      });
    if (allowedKeys.length === 0) return {};

    const res = await query<{ setting_key: string; setting_val: any }>(
      `SELECT setting_key, setting_val FROM public.company_settings
        WHERE company_id = $1 AND setting_key = ANY($2::text[])`,
      [companyId, allowedKeys]
    );
    const out: Record<string, any> = {};
    for (const row of res.rows) {
      if (row.setting_key) {
        out[row.setting_key] = filterSettingValueForCaller(row.setting_key, row.setting_val, callerOrPrivileged);
      }
    }
    return out;
  }

  async getAllCompanySettings(
    companyId: string,
    callerOrPrivileged: WorkspaceCaller | boolean
  ): Promise<Record<string, any>> {
    const isPrivileged = typeof callerOrPrivileged === 'boolean' ? callerOrPrivileged : callerOrPrivileged.isPrivileged;
    const hasCallerIdentity = typeof callerOrPrivileged === 'object' && callerOrPrivileged !== null;
    const excluded = isPrivileged
      ? ['face_logs_data', 'expenses_data']
      : hasCallerIdentity
        ? ['face_logs_data', 'expenses_data', ...PRIVILEGED_ONLY_SETTING_KEYS]
        : ['face_logs_data', 'expenses_data', ...PRIVILEGED_ONLY_SETTING_KEYS, 'payroll_records_data'];
    const res = await query<{ setting_key: string; setting_val: any }>(
      `SELECT setting_key, setting_val FROM public.company_settings
        WHERE company_id = $1 AND NOT (setting_key = ANY($2::text[]))`,
      [companyId, excluded]
    );
    const out: Record<string, any> = {};
    for (const row of res.rows) {
      if (row.setting_key && !isSecretSettingKey(row.setting_key)) {
        out[row.setting_key] = filterSettingValueForCaller(row.setting_key, row.setting_val, callerOrPrivileged);
      }
    }
    return out;
  }

  // --------------------------------------------------------------------------
  // DEPARTMENTS
  // --------------------------------------------------------------------------
  async getDepartments(companyId: string): Promise<any[]> {
    const res = await query<any>(
      `SELECT * FROM public.departments WHERE company_id = $1 ORDER BY name ASC`,
      [companyId]
    );
    return res.rows;
  }

  async insertDepartment(companyId: string, name: string, code?: string, extra?: { budget?: number; headId?: string | null }): Promise<any> {
    const cleanName = name.trim();
    const existing = await query<any>(
      `SELECT * FROM public.departments WHERE company_id = $1 AND LOWER(TRIM(name)) = LOWER($2) LIMIT 1`,
      [companyId, cleanName]
    );
    if (existing.rows[0]) return existing.rows[0];

    const headEmp = extra?.headId ? await this.resolveEmployeeUuid(companyId, extra.headId) : null;
    const cleanCode = (code || cleanName.substring(0, 4)).toUpperCase().replace(/[^A-Z0-9]/g, '') || 'DEPT';
    try {
      const res = await query<any>(
        `INSERT INTO public.departments (company_id, name, code, budget, head_id, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5::uuid, NOW(), NOW()) RETURNING *`,
        [companyId, cleanName, cleanCode, Number(extra?.budget) || 0, headEmp?.id || null]
      );
      return res.rows[0];
    } catch {
      const fallbackCode = `${cleanCode.substring(0, 2)}${Math.floor(10 + Math.random() * 90)}`;
      const res = await query<any>(
        `INSERT INTO public.departments (company_id, name, code, budget, head_id, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5::uuid, NOW(), NOW()) RETURNING *`,
        [companyId, cleanName, fallbackCode, Number(extra?.budget) || 0, headEmp?.id || null]
      );
      return res.rows[0];
    }
  }

  async updateDepartment(companyId: string, idOrName: string, updates: { name?: string; code?: string; budget?: number; headId?: string | null }, oldName?: string): Promise<boolean> {
    const clean = idOrName.trim();
    const matchName = (oldName || clean).trim();
    const headEmp = updates.headId ? await this.resolveEmployeeUuid(companyId, updates.headId) : null;
    const sets: string[] = ['updated_at = NOW()'];
    const vals: any[] = [companyId];

    if (updates.name !== undefined) {
      vals.push(updates.name.trim());
      sets.push(`name = $${vals.length}`);
    }
    if (updates.code !== undefined) {
      vals.push(updates.code.trim().toUpperCase());
      sets.push(`code = $${vals.length}`);
    }
    if (updates.budget !== undefined) {
      vals.push(Number(updates.budget) || 0);
      sets.push(`budget = $${vals.length}`);
    }
    if (updates.headId !== undefined) {
      vals.push(headEmp?.id || null);
      sets.push(`head_id = $${vals.length}::uuid`);
    }

    if (IS_UUID_RE.test(clean)) {
      vals.push(clean);
      const res = await query(
        `UPDATE public.departments SET ${sets.join(', ')} WHERE company_id = $1 AND id = $${vals.length}::uuid`,
        vals
      );
      return (res.rowCount ?? 0) > 0;
    }

    vals.push(matchName);
    const res = await query(
      `UPDATE public.departments SET ${sets.join(', ')} WHERE company_id = $1 AND LOWER(TRIM(name)) = LOWER($${vals.length})`,
      vals
    );
    return (res.rowCount ?? 0) > 0;
  }

  async deleteDepartment(companyId: string, nameOrId: string): Promise<boolean> {
    const clean = nameOrId.trim();
    if (!clean) return false;
    const res = IS_UUID_RE.test(clean)
      ? await query(`DELETE FROM public.departments WHERE company_id = $1 AND id = $2::uuid`, [companyId, clean])
      : await query(`DELETE FROM public.departments WHERE company_id = $1 AND LOWER(TRIM(name)) = LOWER($2)`, [companyId, clean]);
    return (res.rowCount ?? 0) > 0;
  }

  // --------------------------------------------------------------------------
  // ENTERPRISE TASKS
  // --------------------------------------------------------------------------
  async getTasks(companyId: string, caller?: WorkspaceCaller): Promise<any[]> {
    const res = await query<any>(
      `SELECT * FROM public.enterprise_tasks WHERE company_id = $1 ORDER BY created_at DESC`,
      [companyId]
    );
    const mapped = res.rows.map((r) => {
      const td = r.task_data && typeof r.task_data === 'object' ? r.task_data : {};
      const rawAssignedBy = td.assignedBy || r.assigned_by || td.createdBy || '';
      const cleanAssignedByName = td.assignedByName || String(rawAssignedBy).replace(/\s*\([^)]*\)/g, '').trim();
      return {
        ...td,
        id: r.id || td.id,
        companyId: r.company_id || companyId,
        taskNumber: r.task_number || td.taskNumber || '',
        title: r.title || td.title || 'Untitled Task',
        department: r.department || td.department || 'General',
        priority: r.priority || td.priority || 'Medium',
        dueDate: r.due_date || td.dueDate || '',
        responsiblePersonId: r.responsible_person_id || td.responsiblePersonId || '',
        responsiblePersonName: r.responsible_person_name || td.responsiblePersonName || '',
        assignedBy: rawAssignedBy,
        assignedByName: cleanAssignedByName,
        overallStatus: r.overall_status || td.overallStatus || 'OPEN',
        overallProgress: r.overall_progress ?? td.overallProgress ?? 0,
        assignees: Array.isArray(td.assignees) ? td.assignees : [],
        updates: Array.isArray(td.updates) ? td.updates : [],
        dailyReports: Array.isArray(td.dailyReports) ? td.dailyReports : [],
        comments: Array.isArray(td.comments) ? td.comments : [],
        attachments: Array.isArray(td.attachments) ? td.attachments : [],
        links: Array.isArray(td.links) ? td.links : [],
        timeline: Array.isArray(td.timeline) ? td.timeline : [],
        auditLogs: Array.isArray(td.auditLogs) ? td.auditLogs : [],
      };
    });
    if (caller && !caller.isPrivileged) {
      return mapped.filter((t) => isWorkspaceTaskVisibleToCaller(t, caller));
    }
    return mapped;
  }

  async saveTask(
    companyId: string,
    task: Record<string, any>,
    caller?: WorkspaceCaller
  ): Promise<{ ok: boolean; statusCode: number; error?: string }> {
    if (!task || !task.id) {
      return { ok: false, statusCode: 400, error: 'Invalid task payload: id is required.' };
    }

    const sanitizeAttachments = (list: any) =>
      (Array.isArray(list) ? list : []).map((a: any) => ({
        ...a,
        fileUrl:
          a?.fileUrl && typeof a.fileUrl === 'string' && a.fileUrl.startsWith('data:') && a.fileUrl.length > 7500000
            ? '#'
            : a?.fileUrl,
      }));

    const existingRes = await query<any>(
      `SELECT * FROM public.enterprise_tasks WHERE id = $1 LIMIT 1`,
      [String(task.id)]
    );
    const existingRow = existingRes.rows[0];
    if (existingRow && existingRow.company_id !== companyId) {
      return { ok: false, statusCode: 403, error: 'Cross-company task access denied.' };
    }

    let taskNumber = task.taskNumber || `TSK-${Date.now().toString().slice(-4)}`;
    let title = task.title || 'Untitled Task';
    let assignedBy = task.assignedBy || 'Admin';
    let responsiblePersonId = task.responsiblePersonId || null;
    let responsiblePersonName = task.responsiblePersonName || null;
    let department = task.department || 'General';
    let priority = task.priority || 'Medium';
    let dueDate = task.dueDate || null;
    let overallStatus = task.overallStatus || 'OPEN';
    let overallProgress = Number(task.overallProgress) || 0;
    let cleanTask: Record<string, any> = {
      ...task,
      companyId,
      attachments: sanitizeAttachments(task.attachments),
    };

    if (caller && !caller.isPrivileged) {
      const callerIdentifiers = new Set(
        [caller.id, caller.employeeId, caller.email]
          .filter(Boolean)
          .map((v) => String(v).trim().toLowerCase())
      );
      const callerNameLower = String(caller.name || '').trim().toLowerCase();

      if (existingRow) {
        const existingData =
          existingRow.task_data && typeof existingRow.task_data === 'object'
            ? existingRow.task_data
            : {};
        const existingTaskView: Record<string, any> = {
          ...existingData,
          id: existingRow.id,
          taskNumber: existingRow.task_number || existingData.taskNumber,
          title: existingRow.title || existingData.title,
          assignedBy: existingRow.assigned_by || existingData.assignedBy,
          responsiblePersonId: existingRow.responsible_person_id || existingData.responsiblePersonId,
          responsiblePersonName: existingRow.responsible_person_name || existingData.responsiblePersonName,
          department: existingRow.department || existingData.department,
          priority: existingRow.priority || existingData.priority,
          dueDate: existingRow.due_date || existingData.dueDate,
          overallStatus: existingRow.overall_status || existingData.overallStatus,
          overallProgress: existingRow.overall_progress ?? existingData.overallProgress,
        };

        const creatorCandidates = [
          existingRow.assigned_by,
          existingData.assignedBy,
          existingData.createdBy,
          existingData.assignedById,
          existingData.createdById,
        ];
        const isCreator = creatorCandidates.some((val) => {
          const norm = String(val || '').trim().toLowerCase();
          return (norm && callerIdentifiers.has(norm)) || matchesCallerName(val, callerNameLower);
        });

        if (!isCreator) {
          if (!isWorkspaceTaskVisibleToCaller(existingTaskView, caller)) {
            return { ok: false, statusCode: 403, error: 'You can only update tasks assigned to you.' };
          }

          // Assigned non-privileged user may update progress, status, comments, updates,
          // daily reports, and attachments, but CANNOT rewrite task title, ownership,
          // due date, priority, department, or assignee identities.
          taskNumber = existingRow.task_number || existingData.taskNumber || taskNumber;
          title = existingRow.title || existingData.title || title;
          assignedBy = existingRow.assigned_by || existingData.assignedBy || assignedBy;
          responsiblePersonId = existingRow.responsible_person_id ?? existingData.responsiblePersonId ?? null;
          responsiblePersonName = existingRow.responsible_person_name ?? existingData.responsiblePersonName ?? null;
          department = existingRow.department || existingData.department || department;
          priority = existingRow.priority || existingData.priority || priority;
          dueDate = existingRow.due_date ?? existingData.dueDate ?? null;
          overallStatus = task.overallStatus || existingRow.overall_status || existingData.overallStatus || 'OPEN';
          overallProgress =
            task.overallProgress !== undefined
              ? Number(task.overallProgress) || 0
              : Number(existingRow.overall_progress ?? existingData.overallProgress ?? 0);

          const existingAssignees: any[] = Array.isArray(existingData.assignees) ? existingData.assignees : [];
          const incomingAssignees: any[] = Array.isArray(task.assignees) ? task.assignees : [];
          const mergedAssignees = existingAssignees.map((existingItem: any) => {
            if (!existingItem || typeof existingItem !== 'object') return existingItem;
            const existingCode = String(existingItem.employeeId || existingItem.employee_id || existingItem.id || '')
              .trim()
              .toLowerCase();
            if (!existingCode) return existingItem;
            const incomingMatch = incomingAssignees.find((inc: any) => {
              if (!inc || typeof inc !== 'object') return false;
              const incCode = String(inc.employeeId || inc.employee_id || inc.id || '').trim().toLowerCase();
              return incCode === existingCode;
            });
            if (!incomingMatch) return existingItem;
            return {
              ...existingItem,
              ...(incomingMatch.individualStatus !== undefined ? { individualStatus: incomingMatch.individualStatus } : {}),
              ...(incomingMatch.progressPercentage !== undefined ? { progressPercentage: incomingMatch.progressPercentage } : {}),
              ...(incomingMatch.lastUpdatedAt !== undefined ? { lastUpdatedAt: incomingMatch.lastUpdatedAt } : {}),
            };
          });

          cleanTask = {
            ...existingData,
            id: existingRow.id,
            companyId,
            taskNumber,
            title,
            assignedBy,
            responsiblePersonId,
            responsiblePersonName,
            department,
            priority,
            dueDate,
            overallStatus,
            overallProgress,
            ...(existingAssignees.length > 0 ? { assignees: mergedAssignees } : {}),
            updates: Array.isArray(task.updates) ? task.updates : (existingData.updates || []),
            dailyReports: Array.isArray(task.dailyReports) ? task.dailyReports : (existingData.dailyReports || []),
            comments: Array.isArray(task.comments) ? task.comments : (existingData.comments || []),
            attachments: Array.isArray(task.attachments)
              ? sanitizeAttachments(task.attachments)
              : (existingData.attachments || []),
            links: Array.isArray(task.links) ? task.links : (existingData.links || []),
            timeline: Array.isArray(task.timeline) ? task.timeline : (existingData.timeline || []),
            auditLogs: Array.isArray(task.auditLogs) ? task.auditLogs : (existingData.auditLogs || []),
            updatedAt: new Date().toISOString(),
          };
        }
      } else {
        // Creating a new task as non-privileged user: bind assigner identity strictly to the caller
        const callerDisplay = caller.name && caller.name.trim()
          ? `${caller.name.trim()} (${caller.role || 'Employee'})`
          : caller.email || caller.employeeId || caller.id;
        assignedBy = callerDisplay;
        cleanTask = {
          ...cleanTask,
          assignedBy: callerDisplay,
          assignedById: caller.employeeId || caller.id,
          createdBy: caller.name || callerDisplay,
          createdById: caller.employeeId || caller.id,
        };
      }
    }

    await query(
      `INSERT INTO public.enterprise_tasks (
         id, company_id, task_number, title, assigned_by, responsible_person_id,
         responsible_person_name, department, priority, due_date, overall_status,
         overall_progress, task_data, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb, NOW())
       ON CONFLICT (id) DO UPDATE SET
         task_number = EXCLUDED.task_number,
         title = EXCLUDED.title,
         assigned_by = EXCLUDED.assigned_by,
         responsible_person_id = EXCLUDED.responsible_person_id,
         responsible_person_name = EXCLUDED.responsible_person_name,
         department = EXCLUDED.department,
         priority = EXCLUDED.priority,
         due_date = EXCLUDED.due_date,
         overall_status = EXCLUDED.overall_status,
         overall_progress = EXCLUDED.overall_progress,
         task_data = EXCLUDED.task_data,
         updated_at = NOW()
       WHERE public.enterprise_tasks.company_id = $2`,
      [
        String(task.id),
        companyId,
        taskNumber,
        title,
        assignedBy,
        responsiblePersonId,
        responsiblePersonName,
        department,
        priority,
        dueDate,
        overallStatus,
        overallProgress,
        JSON.stringify(cleanTask),
      ]
    );
    return { ok: true, statusCode: 200 };
  }

  async deleteTask(companyId: string, taskId: string, caller: WorkspaceCaller): Promise<{ ok: boolean; statusCode: number; error?: string }> {
    const res = await query<{ id: string; company_id: string; assigned_by: string | null; task_data: any }>(
      `SELECT id, company_id, assigned_by, task_data FROM public.enterprise_tasks WHERE id = $1 AND company_id = $2 LIMIT 1`,
      [taskId, companyId]
    );
    const row = res.rows[0];
    if (!row) {
      return { ok: false, statusCode: 404, error: 'Task not found' };
    }

    const td = row.task_data && typeof row.task_data === 'object' ? row.task_data : {};
    const assignerCandidates = [
      row.assigned_by,
      td.assignedBy,
      td.createdBy,
      td.assignedById,
      td.createdById,
    ]
      .map(v => String(v || '').trim().toLowerCase())
      .filter(Boolean);

    const callerTokens = [caller.id, caller.employeeId, caller.email, caller.name]
      .map(v => String(v || '').trim().toLowerCase())
      .filter(Boolean);

    const isAssigner = assignerCandidates.some(cand =>
      callerTokens.some(tok => cand === tok || (cand.includes(tok) && tok.length >= 4))
    );
    const isTopAdmin = ['Super Admin', 'CEO'].includes(caller.role);

    if (!isAssigner && !isTopAdmin) {
      return { ok: false, statusCode: 403, error: 'Only the person who assigned this task can delete it.' };
    }

    await query(`DELETE FROM public.enterprise_tasks WHERE id = $1 AND company_id = $2`, [taskId, companyId]);
    return { ok: true, statusCode: 200 };
  }

  // --------------------------------------------------------------------------
  // SHIFTS
  // --------------------------------------------------------------------------
  async getShifts(companyId: string): Promise<any[]> {
    const shiftsRes = await query<any>(
      `SELECT * FROM public.shifts WHERE company_id = $1 ORDER BY created_at DESC`,
      [companyId]
    );
    const assignmentsRes = await query<any>(
      `SELECT sa.id, sa.shift_id, sa.employee_id, sa.effective_from, sa.effective_to, e.employee_id AS emp_code
         FROM public.shift_assignments sa
         JOIN public.employees e ON e.id = sa.employee_id
        WHERE sa.company_id = $1 AND e.company_id = $1`,
      [companyId]
    ).catch(() => ({ rows: [] as any[] }));

    const byShift = new Map<string, any[]>();
    for (const a of assignmentsRes.rows) {
      const list = byShift.get(a.shift_id) || [];
      list.push({
        id: a.id,
        shift_id: a.shift_id,
        employee_id: a.employee_id,
        effective_from: a.effective_from,
        effective_to: a.effective_to,
        employee: a.emp_code ? { employee_id: a.emp_code } : null,
      });
      byShift.set(a.shift_id, list);
    }

    return shiftsRes.rows.map((s) => ({
      ...s,
      assignments: byShift.get(s.id) || [],
    }));
  }

  async insertShift(companyId: string, shift: Record<string, any>): Promise<any> {
    const res = await query<any>(
      `INSERT INTO public.shifts (
         company_id, shift_name, start_time, end_time, break_duration_mins,
         working_hours, grace_period_mins, color
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING *`,
      [
        companyId,
        shift.shift_name || shift.shiftName || 'Standard Shift',
        shift.start_time || shift.startTime || '09:00',
        shift.end_time || shift.endTime || '18:00',
        shift.break_duration_mins ?? shift.breakDurationMins ?? 60,
        shift.working_hours ?? shift.workingHours ?? 8.0,
        shift.grace_period_mins ?? shift.gracePeriodMins ?? 15,
        shift.color || '#0E7490',
      ]
    );
    return res.rows[0];
  }

  async updateShift(companyId: string, id: string, updates: Record<string, any>): Promise<boolean> {
    const sets: string[] = ['updated_at = NOW()'];
    const vals: any[] = [id, companyId];
    const push = (col: string, val: any) => {
      vals.push(val);
      sets.push(`${col} = $${vals.length}`);
    };
    if (updates.shiftName !== undefined || updates.name !== undefined || updates.shift_name !== undefined) {
      push('shift_name', updates.shiftName || updates.name || updates.shift_name);
    }
    if (updates.startTime !== undefined || updates.start_time !== undefined) push('start_time', updates.startTime || updates.start_time);
    if (updates.endTime !== undefined || updates.end_time !== undefined) push('end_time', updates.endTime || updates.end_time);
    if (updates.breakDurationMins !== undefined || updates.break_duration_mins !== undefined) {
      push('break_duration_mins', Number(updates.breakDurationMins ?? updates.break_duration_mins));
    }
    if (updates.workingHours !== undefined || updates.working_hours !== undefined) {
      push('working_hours', Number(updates.workingHours ?? updates.working_hours));
    }
    if (updates.gracePeriodMins !== undefined || updates.grace_period_mins !== undefined) {
      push('grace_period_mins', Number(updates.gracePeriodMins ?? updates.grace_period_mins));
    }
    if (updates.color !== undefined) push('color', updates.color);

    const res = await query(
      `UPDATE public.shifts SET ${sets.join(', ')} WHERE id = $1::uuid AND company_id = $2`,
      vals
    );
    return (res.rowCount ?? 0) > 0;
  }

  async saveEmployeeShiftAssignment(companyId: string, employeeIdOrCode: string, shiftId: string, effectiveFrom: string): Promise<boolean> {
    if (!shiftId || !IS_UUID_RE.test(shiftId)) return false;
    const emp = await this.resolveEmployeeUuid(companyId, employeeIdOrCode);
    if (!emp) return false;
    const shiftCheck = await query<{ id: string; shift_name: string; start_time: string; end_time: string; grace_period_mins: number | null }>(
      `SELECT id, shift_name, start_time::text, end_time::text, grace_period_mins
         FROM public.shifts
        WHERE id = $1::uuid AND company_id = $2
        LIMIT 1`,
      [shiftId, companyId]
    );
    const shiftRow = shiftCheck.rows[0];
    if (!shiftRow?.id) return false;

    const effective = effectiveFrom.slice(0, 10);
    const previousDay = new Date(`${effective}T12:00:00`);
    previousDay.setDate(previousDay.getDate() - 1);
    const previousIso = `${previousDay.getFullYear()}-${String(previousDay.getMonth() + 1).padStart(2, '0')}-${String(previousDay.getDate()).padStart(2, '0')}`;

    await query(
      `UPDATE public.shift_assignments
          SET effective_to = $3::date, updated_at = NOW()
        WHERE employee_id = $1::uuid
          AND company_id = $2
          AND effective_from < $4::date
          AND (effective_to IS NULL OR effective_to >= $4::date)`,
      [emp.id, companyId, previousIso, effective]
    );

    await query(
      `INSERT INTO public.shift_assignments (employee_id, shift_id, company_id, effective_from, effective_to, updated_at)
       VALUES ($1::uuid, $2::uuid, $3, $4::date, NULL, NOW())
       ON CONFLICT (employee_id, effective_from) DO UPDATE SET
         shift_id = EXCLUDED.shift_id,
         effective_to = NULL,
         updated_at = NOW()`,
      [emp.id, shiftId, companyId, effective]
    );

    await reconcileAttendanceAfterShiftReassignment({
      companyId,
      employeeUuid: emp.id,
      shift: {
        id: shiftRow.id,
        shiftName: shiftRow.shift_name,
        startTime: String(shiftRow.start_time || '').slice(0, 5),
        endTime: String(shiftRow.end_time || '').slice(0, 5),
        gracePeriodMins: shiftRow.grace_period_mins ?? 40,
      },
      effectiveFrom: effective,
    });
    return true;
  }

  async deleteShift(companyId: string, id: string): Promise<boolean> {
    const res = await query(`DELETE FROM public.shifts WHERE id = $1::uuid AND company_id = $2`, [id, companyId]);
    return (res.rowCount ?? 0) > 0;
  }

  // --------------------------------------------------------------------------
  // LEAVE REQUESTS
  // --------------------------------------------------------------------------
  async getLeaveRequests(companyId: string, ownEmployeeCode?: string): Promise<any[]> {
    const params: any[] = [companyId];
    let ownFilter = '';
    if (ownEmployeeCode) {
      params.push(ownEmployeeCode.toLowerCase());
      ownFilter = `AND (LOWER(e.employee_id) = $2 OR LOWER(lr.employee_id::text) = $2)`;
    }
    const res = await query<any>(
      `SELECT lr.*, e.employee_id AS emp_code, e.first_name, e.last_name, e.department_id
         FROM public.leave_requests lr
         JOIN public.employees e ON e.id = lr.employee_id
        WHERE lr.company_id = $1 AND e.company_id = $1 ${ownFilter}
        ORDER BY lr.created_at DESC`,
      params
    );
    return res.rows.map((row) => ({
      ...row,
      employee: {
        employee_id: row.emp_code,
        first_name: row.first_name,
        last_name: row.last_name,
        department_id: row.department_id,
      },
    }));
  }

  async insertLeaveRequest(companyId: string, req: Record<string, any>, caller: WorkspaceCaller): Promise<{ success: boolean; data?: any; error?: any }> {
    const targetEmp = caller.isPrivileged ? req.employee_id : (caller.employeeId || caller.id);
    const emp = await this.resolveEmployeeUuid(companyId, String(targetEmp || ''));
    if (!emp) {
      return { success: false, error: `Employee '${targetEmp}' was not found in company ${companyId}.` };
    }

    const validStatuses = ['Pending', 'Approved', 'Rejected'];
    const requestedStatus = validStatuses.includes(req.status || '') ? req.status : 'Pending';
    const normStatus = caller.isPrivileged ? requestedStatus : 'Pending';
    const approvedByUuid =
      normStatus === 'Approved' && req.approved_by && IS_UUID_RE.test(String(req.approved_by))
        ? String(req.approved_by)
        : null;

    const inserted = await query<any>(
      `INSERT INTO public.leave_requests (
         company_id, employee_id, leave_type, start_date, end_date,
         days_count, reason, status, applied_date, approved_by, approved_at, comment
       ) VALUES ($1, $2::uuid, $3, $4::date, $5::date, $6, $7, $8, CURRENT_DATE, $9::uuid, $10::timestamptz, $11)
       RETURNING *`,
      [
        companyId,
        emp.id,
        normalizeLeaveType(req.leave_type),
        req.start_date,
        req.end_date,
        Math.max(1, Math.round(Number(req.days_count) || 1)),
        String(req.reason || '').trim(),
        normStatus,
        approvedByUuid,
        normStatus === 'Approved' ? (req.approved_at || new Date().toISOString()) : null,
        req.comment ?? null,
      ]
    );
    return { success: true, data: inserted.rows[0] };
  }

  async updateLeaveRequest(
    companyId: string,
    id: string,
    updates: Record<string, any>,
    callerOrPrivileged: WorkspaceCaller | boolean
  ): Promise<boolean> {
    const caller = typeof callerOrPrivileged === 'object' && callerOrPrivileged !== null
      ? callerOrPrivileged
      : null;
    const isPrivileged = caller ? caller.isPrivileged : Boolean(callerOrPrivileged);

    const sets: string[] = ['updated_at = NOW()'];
    const vals: any[] = [id, companyId];
    const push = (col: string, val: any, cast = '') => {
      vals.push(val);
      sets.push(`${col} = $${vals.length}${cast}`);
    };
    if (updates.leave_type !== undefined) push('leave_type', normalizeLeaveType(updates.leave_type));
    if (updates.start_date !== undefined) push('start_date', updates.start_date, '::date');
    if (updates.end_date !== undefined) push('end_date', updates.end_date, '::date');
    if (updates.days_count !== undefined) push('days_count', Math.max(1, Math.round(Number(updates.days_count) || 1)));
    if (updates.reason !== undefined) push('reason', String(updates.reason).trim());

    let approvedByParamIndex: number | null = null;
    if (isPrivileged && updates.status !== undefined) {
      let normStatus = 'Pending';
      if (updates.status === 'Approved') normStatus = 'Approved';
      else if (updates.status === 'Rejected' || updates.status === 'Cancelled') normStatus = 'Rejected';
      push('status', normStatus);
      push('approved_at', updates.approved_at || new Date().toISOString(), '::timestamptz');

      if (normStatus === 'Approved' || normStatus === 'Rejected') {
        const reviewerLabel = caller
          ? (caller.name && caller.name.trim()
            ? `${caller.name.trim()} (${caller.role || 'Reviewer'})`
            : caller.email || caller.employeeId || null)
          : (typeof updates.approved_by === 'string' && updates.approved_by.trim()
            ? updates.approved_by.trim()
            : null);

        if (reviewerLabel) {
          push('approved_by', reviewerLabel);
          approvedByParamIndex = vals.length - 1;
        }
      }
    }
    if (isPrivileged && updates.comment !== undefined) push('comment', updates.comment);

    let whereClause = `WHERE id = $1::uuid AND company_id = $2`;
    if (!isPrivileged) {
      if (!caller) return false;
      const emp = await this.resolveEmployeeUuid(companyId, caller.employeeId || caller.id);
      if (!emp) return false;
      vals.push(emp.id);
      whereClause = `WHERE id = $1::uuid AND company_id = $2 AND employee_id = $${vals.length}::uuid AND status = 'Pending'`;
    }

    const sqlText = `UPDATE public.leave_requests SET ${sets.join(', ')} ${whereClause}`;
    try {
      const res = await query(sqlText, vals);
      return (res.rowCount ?? 0) > 0;
    } catch (err: any) {
      // Handle legacy schema.sql environments where leave_requests.approved_by is UUID instead of TEXT
      if (
        approvedByParamIndex !== null &&
        err?.code === '22P02' &&
        String(err?.message || '').toLowerCase().includes('uuid')
      ) {
        const fallbackVals = [...vals];
        const fallbackUuid = caller?.id && IS_UUID_RE.test(caller.id) ? caller.id : null;
        fallbackVals[approvedByParamIndex] = fallbackUuid;
        const res = await query(sqlText, fallbackVals);
        return (res.rowCount ?? 0) > 0;
      }
      throw err;
    }
  }

  async deleteLeaveRequest(companyId: string, id: string, caller: WorkspaceCaller): Promise<boolean> {
    if (caller.isPrivileged) {
      const res = await query(`DELETE FROM public.leave_requests WHERE id = $1::uuid AND company_id = $2`, [id, companyId]);
      return (res.rowCount ?? 0) > 0;
    }
    const emp = await this.resolveEmployeeUuid(companyId, caller.employeeId || caller.id);
    if (!emp) return false;
    const res = await query(
      `DELETE FROM public.leave_requests WHERE id = $1::uuid AND company_id = $2 AND employee_id = $3::uuid AND status = 'Pending'`,
      [id, companyId, emp.id]
    );
    return (res.rowCount ?? 0) > 0;
  }

  // --------------------------------------------------------------------------
  // ATTENDANCE & FACE LOGS
  // --------------------------------------------------------------------------
  async getAttendanceRecords(companyId: string, sinceDate?: string, ownEmployeeCode?: string): Promise<any[]> {
    const params: any[] = [companyId];
    const clauses = [`ar.company_id = $1`, `e.company_id = $1`];
    if (sinceDate) {
      params.push(sinceDate);
      clauses.push(`ar.date >= $${params.length}::date`);
    }
    if (ownEmployeeCode) {
      params.push(ownEmployeeCode.toLowerCase());
      clauses.push(`(LOWER(e.employee_id) = $${params.length} OR LOWER(e.id::text) = $${params.length})`);
    }
    const [hasLateMinsCol, hasCalcOtCol, hasIsCorrectedCol] = await Promise.all([
      hasDatabaseColumn('attendance_records', 'late_duration_minutes').catch(() => false),
      hasDatabaseColumn('attendance_records', 'calculated_ot_hours').catch(() => false),
      hasDatabaseColumn('attendance_records', 'is_corrected').catch(() => false),
    ]);
    const extraCols = [
      hasLateMinsCol ? 'ar.late_duration_minutes' : 'NULL::integer AS late_duration_minutes',
      hasCalcOtCol ? 'ar.calculated_ot_hours' : 'NULL::numeric AS calculated_ot_hours',
      hasIsCorrectedCol ? 'ar.is_corrected' : 'FALSE AS is_corrected',
    ].join(', ');
    const res = await query<any>(
      `SELECT ar.id, ar.company_id, ar.employee_id, ar.date, ar.shift_id, ar.shift_date,
              ar.check_in, ar.check_out, ar.working_hours, ar.status, ar.late_status, ar.method,
              ar.in_geofence, ar.face_verified, ar.location_lat, ar.location_lng, ar.location_address,
              ar.notes, ar.created_at, ar.updated_at, ${extraCols},
              e.employee_id AS emp_code, e.first_name, e.last_name
         FROM public.attendance_records ar
         JOIN public.employees e ON e.id = ar.employee_id
        WHERE ${clauses.join(' AND ')}
        ORDER BY ar.date DESC, ar.check_in DESC NULLS LAST, ar.updated_at DESC NULLS LAST`,
      params
    );
    return res.rows.map((r) => ({
      ...r,
      employees: { employee_id: r.emp_code, first_name: r.first_name, last_name: r.last_name },
    }));
  }

  async getAttendancePhotosByIds(companyId: string, ids: string[], ownEmployeeCode?: string): Promise<any[]> {
    const cleanIds = Array.from(new Set(ids.map(v => String(v || '').trim()).filter(v => IS_UUID_RE.test(v))));
    if (cleanIds.length === 0) return [];
    const params: any[] = [companyId, cleanIds];
    let ownFilter = '';
    if (ownEmployeeCode) {
      params.push(ownEmployeeCode.toLowerCase());
      ownFilter = `AND (LOWER(e.employee_id) = $3 OR LOWER(e.id::text) = $3)`;
    }
    const res = await query<any>(
      `SELECT ar.id, ar.check_in_photo, ar.check_out_photo
         FROM public.attendance_records ar
         JOIN public.employees e ON e.id = ar.employee_id
        WHERE ar.company_id = $1 AND e.company_id = $1 AND ar.id = ANY($2::uuid[]) ${ownFilter}`,
      params
    );
    return res.rows;
  }

  async getAttendancePhotosByMonth(companyId: string, startDate: string, endDate: string, ownEmployeeCode?: string): Promise<any[]> {
    const params: any[] = [companyId, startDate, endDate];
    let ownFilter = '';
    if (ownEmployeeCode) {
      params.push(ownEmployeeCode.toLowerCase());
      ownFilter = `AND (LOWER(e.employee_id) = $4 OR LOWER(e.id::text) = $4)`;
    }
    const res = await query<any>(
      `SELECT ar.id, ar.check_in_photo, ar.check_out_photo
         FROM public.attendance_records ar
         JOIN public.employees e ON e.id = ar.employee_id
        WHERE ar.company_id = $1 AND e.company_id = $1
          AND ar.date >= $2::date AND ar.date <= $3::date ${ownFilter}`,
      params
    );
    return res.rows;
  }

  async insertAttendanceRecord(companyId: string, record: Record<string, any>, caller: WorkspaceCaller): Promise<{ success: boolean; data?: any; error?: string }> {
    const target = caller.isPrivileged ? record.employee_id : (caller.employeeId || caller.id);
    const emp = await this.resolveEmployeeUuid(companyId, String(target || ''));
    if (!emp) return { success: false, error: `Employee '${target}' was not found.` };

    const shiftId = record.shift_id && IS_UUID_RE.test(String(record.shift_id)) ? String(record.shift_id) : null;
    const status = normalizeAttendanceStatus(record.status);
    const compressedInPhoto = record.check_in_photo
      ? (await compressFaceAttendancePhoto(record.check_in_photo)) ?? null
      : null;
    const compressedOutPhoto = record.check_out_photo
      ? (await compressFaceAttendancePhoto(record.check_out_photo)) ?? null
      : null;
    const res = await query<any>(
      `INSERT INTO public.attendance_records (
         company_id, employee_id, date, check_in, check_out, working_hours,
         status, late_status, method, in_geofence, face_verified, location_lat,
         location_lng, location_address, shift_id, shift_date, check_in_photo, check_out_photo
       ) VALUES ($1,$2::uuid,$3::date,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::uuid,$16::date,$17,$18)
       RETURNING *`,
      [
        companyId,
        emp.id,
        record.date,
        record.check_in || null,
        record.check_out || null,
        Number(record.working_hours) || 0,
        status,
        record.late_status || 'On Time',
        record.method || 'Face Scan',
        record.in_geofence ?? true,
        record.method === 'Face Scan',
        record.location_lat ?? 13.0827,
        record.location_lng ?? 80.2707,
        record.location_address || 'Plant HQ',
        shiftId,
        record.shift_date || record.date,
        compressedInPhoto,
        compressedOutPhoto,
      ]
    );
    return { success: true, data: res.rows[0] };
  }

  async updateAttendanceRecord(companyId: string, id: string, updates: Record<string, any>): Promise<boolean> {
    const allowed = new Set([
      'check_in', 'check_out', 'working_hours', 'status', 'late_status', 'late_duration_minutes', 'method',
      'in_geofence', 'location_lat', 'location_lng', 'location_address', 'notes',
      'check_in_photo', 'check_out_photo', 'shift_id', 'shift_date',
    ]);
    const effectiveUpdates: Record<string, any> = { ...(updates || {}) };
    if (effectiveUpdates.status !== undefined) {
      const normalizedStatus = normalizeAttendanceStatus(String(effectiveUpdates.status));
      effectiveUpdates.status = normalizedStatus;
      // When explicitly updating status to Present without specifying a late_status,
      // clear any stale 'Late (Warning ...)' value so the record is never displayed as Late.
      if (normalizedStatus === 'Present' && effectiveUpdates.late_status === undefined) {
        if (await hasDatabaseColumn('attendance_records', 'late_status').catch(() => false)) {
          effectiveUpdates.late_status = 'On Time';
        }
        if (
          effectiveUpdates.late_duration_minutes === undefined &&
          (await hasDatabaseColumn('attendance_records', 'late_duration_minutes').catch(() => false))
        ) {
          effectiveUpdates.late_duration_minutes = 0;
        }
      }
    }
    const sets: string[] = ['updated_at = NOW()'];
    const vals: any[] = [id, companyId];
    for (const [k, v] of Object.entries(effectiveUpdates)) {
      if (!allowed.has(k) || v === undefined) continue;
      if ((k === 'check_in_photo' || k === 'check_out_photo') && typeof v === 'string' && v.trim()) {
        vals.push((await compressFaceAttendancePhoto(v)) ?? null);
      } else {
        vals.push(k === 'status' ? normalizeAttendanceStatus(String(v)) : v);
      }
      sets.push(`${k} = $${vals.length}`);
    }
    const res = await query(
      `UPDATE public.attendance_records SET ${sets.join(', ')} WHERE id = $1::uuid AND company_id = $2`,
      vals
    );
    return (res.rowCount ?? 0) > 0;
  }

  async upsertAttendanceRecord(companyId: string, record: Record<string, any>, caller: WorkspaceCaller): Promise<{ success: boolean; data?: any; error?: string }> {
    const target = caller.isPrivileged ? record.employee_id : (caller.employeeId || caller.id);
    const emp = await this.resolveEmployeeUuid(companyId, String(target || ''));
    if (!emp) return { success: false, error: `Employee '${target}' was not found.` };

    const status = normalizeAttendanceStatus(record.status);
    const existing = await query<{ id: string }>(
      `SELECT id FROM public.attendance_records
        WHERE company_id = $1 AND employee_id = $2::uuid
          AND (date = $3::date OR shift_date = $3::date)
        LIMIT 1`,
      [companyId, emp.id, record.date]
    );
    if (existing.rows[0]?.id) {
      await this.updateAttendanceRecord(companyId, existing.rows[0].id, {
        ...record,
        status,
      });
      const updated = await query<any>(`SELECT * FROM public.attendance_records WHERE id = $1::uuid AND company_id = $2`, [existing.rows[0].id, companyId]);
      return { success: true, data: updated.rows[0] };
    }
    return this.insertAttendanceRecord(companyId, { ...record, employee_id: emp.id, status }, caller);
  }

  async insertFaceLog(companyId: string, log: Record<string, any>, caller: WorkspaceCaller): Promise<boolean> {
    const target = caller.isPrivileged ? log.employee_id : (caller.employeeId || caller.id);
    const emp = await this.resolveEmployeeUuid(companyId, String(target || ''));
    if (!emp) return false;
    const compressedPhoto = log.photo_url
      ? (await compressFaceAttendancePhoto(log.photo_url)) ?? null
      : null;
    await query(
      `INSERT INTO public.face_logs (company_id, employee_id, timestamp, type, status, photo_url, confidence_score)
       VALUES ($1, $2::uuid, $3, $4, $5, $6, $7)`,
      [
        companyId,
        emp.id,
        log.timestamp || new Date().toISOString(),
        log.type || 'Check In',
        log.status || 'Verified',
        compressedPhoto,
        log.confidence_score ?? 98.5,
      ]
    );
    return true;
  }

  // --------------------------------------------------------------------------
  // ASSETS
  // --------------------------------------------------------------------------
  async getAssets(companyId: string, caller?: WorkspaceCaller): Promise<any[]> {
    const res = await query<any>(
      `SELECT * FROM public.assets WHERE company_id = $1 ORDER BY created_at DESC`,
      [companyId]
    );
    if (caller && !caller.isPrivileged) {
      const resolvedEmp = await this.resolveEmployeeUuid(companyId, caller.employeeId || caller.id);
      return res.rows.filter((row) => isWorkspaceAssetVisibleToCaller(row, caller, resolvedEmp?.id));
    }
    return res.rows;
  }

  async insertAsset(companyId: string, asset: Record<string, any>): Promise<any> {
    const rawStatus = String(asset.status || '').toLowerCase();
    let normStatus = 'Available';
    if (rawStatus.includes('assign') || rawStatus.includes('use')) normStatus = 'Assigned';
    else if (rawStatus.includes('maint')) normStatus = 'Under Maintenance';
    else if (rawStatus.includes('retir')) normStatus = 'Retired';

    const rawCond = String(asset.condition || '').toLowerCase();
    let normCondition = 'Good';
    if (rawCond.includes('new')) normCondition = 'New';
    else if (rawCond.includes('fair')) normCondition = 'Fair';
    else if (rawCond.includes('repair') || rawCond.includes('poor') || rawCond.includes('damag')) normCondition = 'Needs Repair';

    const assignedEmp = asset.assigned_employee_id
      ? await this.resolveEmployeeUuid(companyId, String(asset.assigned_employee_id))
      : null;

    const res = await query<any>(
      `INSERT INTO public.assets (
         company_id, asset_tag, name, category, serial_number, purchase_date,
         purchase_cost, warranty_expiry, status, condition, ownership,
         assigned_employee_id, notes
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::uuid,$13)
       RETURNING *`,
      [
        companyId,
        asset.asset_tag,
        asset.name,
        asset.category || 'IT Equipment',
        asset.serial_number ? String(asset.serial_number).trim() : null,
        asset.purchase_date && String(asset.purchase_date).trim() ? String(asset.purchase_date).trim() : null,
        Number(asset.purchase_cost) || 0,
        asset.warranty_expiry && String(asset.warranty_expiry).trim() ? String(asset.warranty_expiry).trim() : null,
        normStatus,
        normCondition,
        asset.ownership && String(asset.ownership).toLowerCase().includes('rent') ? 'Rental' : 'Owned',
        assignedEmp?.id || null,
        asset.notes ? String(asset.notes).trim() : null,
      ]
    );
    return res.rows[0];
  }

  async updateAsset(companyId: string, id: string, updates: Record<string, any>): Promise<any | null> {
    const allowed = new Set([
      'asset_tag', 'name', 'category', 'serial_number', 'purchase_date', 'purchase_cost',
      'warranty_expiry', 'status', 'condition', 'ownership', 'assigned_employee_id',
      'assigned_department_id', 'assigned_date', 'notes',
    ]);
    const sets: string[] = ['updated_at = NOW()'];
    const vals: any[] = [id, companyId];
    for (const [k, rawVal] of Object.entries(updates || {})) {
      if (!allowed.has(k) || rawVal === undefined) continue;
      let val: any = rawVal;
      if (ASSET_NULLABLE_COLUMNS.has(k) && val === '') val = null;
      if (k === 'assigned_employee_id' && val) {
        val = (await this.resolveEmployeeUuid(companyId, String(val)))?.id || null;
      }
      if (k === 'status' && val) {
        const s = String(val).toLowerCase();
        if (s.includes('assign') || s.includes('use')) val = 'Assigned';
        else if (s.includes('maint')) val = 'Under Maintenance';
        else if (s.includes('retir')) val = 'Retired';
        else val = 'Available';
      }
      if (k === 'condition' && val) {
        const c = String(val).toLowerCase();
        if (c.includes('new')) val = 'New';
        else if (c.includes('fair')) val = 'Fair';
        else if (c.includes('repair') || c.includes('poor') || c.includes('damag')) val = 'Needs Repair';
        else val = 'Good';
      }
      if (k === 'ownership' && val) {
        val = String(val).toLowerCase().includes('rent') ? 'Rental' : 'Owned';
      }
      vals.push(val);
      sets.push(`${k} = $${vals.length}`);
    }
    const res = await query<any>(
      `UPDATE public.assets SET ${sets.join(', ')} WHERE id = $1::uuid AND company_id = $2 RETURNING *`,
      vals
    );
    return res.rows[0] || null;
  }

  async deleteAsset(companyId: string, id: string): Promise<boolean> {
    const res = await query(`DELETE FROM public.assets WHERE id = $1::uuid AND company_id = $2`, [id, companyId]);
    return (res.rowCount ?? 0) > 0;
  }

  // --------------------------------------------------------------------------
  // EXPENSES
  // --------------------------------------------------------------------------
  async getExpenses(companyId: string, includeReceipts: boolean, ownEmployeeCode?: string): Promise<any[]> {
    const params: any[] = [companyId];
    let ownFilter = '';
    if (ownEmployeeCode) {
      params.push(ownEmployeeCode.toLowerCase());
      ownFilter = `AND (LOWER(e.employee_id) = $2 OR LOWER(e.id::text) = $2)`;
    }
    const selectExpr = includeReceipts
      ? `to_jsonb(exp) AS exp_json`
      : `(to_jsonb(exp) - 'receipt_url' - 'payment_proof_path') AS exp_json`;
    const res = await query<any>(
      `SELECT ${selectExpr}, e.employee_id AS emp_code, e.first_name, e.last_name
         FROM public.expenses exp
         JOIN public.employees e ON e.id = exp.employee_id
        WHERE exp.company_id = $1 AND e.company_id = $1 ${ownFilter}
        ORDER BY exp.date DESC`,
      params
    );
    return res.rows.map((r) => ({
      ...(r.exp_json || {}),
      employee: { employee_id: r.emp_code, first_name: r.first_name, last_name: r.last_name },
    }));
  }

  async insertExpense(companyId: string, expense: Record<string, any>, caller: WorkspaceCaller): Promise<{ success: boolean; data?: any; error?: string }> {
    const target = caller.isPrivileged ? expense.employee_id : (caller.employeeId || caller.id);
    const emp = await this.resolveEmployeeUuid(companyId, String(target || ''));
    if (!emp) return { success: false, error: `Employee '${target}' was not found.` };

    let normStatus = 'Pending Manager';
    if (caller.isPrivileged) {
      const rawStatus = String(expense.status || '').toLowerCase();
      if (rawStatus.includes('approv')) normStatus = 'Approved';
      else if (rawStatus.includes('reject')) normStatus = 'Rejected';
      else if (rawStatus.includes('reimburs')) normStatus = 'Reimbursed';
      else if (rawStatus.includes('finance')) normStatus = 'Pending Finance';
    }

    const res = await query<any>(
      `INSERT INTO public.expenses (company_id, employee_id, category, amount, date, description, receipt_url, status)
       VALUES ($1, $2::uuid, $3, $4, $5::date, $6, $7, $8)
       RETURNING *`,
      [
        companyId,
        emp.id,
        expense.category || 'Travel',
        Number(expense.amount) || 0,
        expense.date,
        expense.description || '',
        expense.receipt_url || null,
        normStatus,
      ]
    );
    return { success: true, data: res.rows[0] };
  }

  async updateExpenseStatus(companyId: string, id: string, status: string, approvedBy?: string): Promise<boolean> {
    const rawStatus = String(status || '').toLowerCase();
    let normStatus = 'Pending Manager';
    if (rawStatus.includes('approv')) normStatus = 'Approved';
    else if (rawStatus.includes('reject')) normStatus = 'Rejected';
    else if (rawStatus.includes('reimburs')) normStatus = 'Reimbursed';
    else if (rawStatus.includes('finance')) normStatus = 'Pending Finance';

    const approverUuid = approvedBy && IS_UUID_RE.test(approvedBy) ? approvedBy : null;
    const res = await query(
      `UPDATE public.expenses
          SET status = $3,
              approved_by = COALESCE($4::uuid, approved_by),
              updated_at = NOW()
        WHERE id = $1::uuid AND company_id = $2`,
      [id, companyId, normStatus, approverUuid]
    );
    return (res.rowCount ?? 0) > 0;
  }

  async deleteExpense(companyId: string, id: string, caller: WorkspaceCaller): Promise<boolean> {
    if (caller.isPrivileged) {
      const res = await query(`DELETE FROM public.expenses WHERE id = $1::uuid AND company_id = $2`, [id, companyId]);
      return (res.rowCount ?? 0) > 0;
    }
    const emp = await this.resolveEmployeeUuid(companyId, caller.employeeId || caller.id);
    if (!emp) return false;
    const res = await query(
      `DELETE FROM public.expenses WHERE id = $1::uuid AND company_id = $2 AND employee_id = $3::uuid AND status = 'Pending Manager'`,
      [id, companyId, emp.id]
    );
    return (res.rowCount ?? 0) > 0;
  }

  // --------------------------------------------------------------------------
  // RECRUITMENT & DESIGNATIONS
  // --------------------------------------------------------------------------
  async getJobOpenings(companyId: string): Promise<any[]> {
    const res = await query<any>(
      `SELECT * FROM public.job_openings WHERE company_id = $1 ORDER BY posted_date DESC`,
      [companyId]
    );
    return res.rows;
  }

  async insertJobOpening(companyId: string, job: Record<string, any>): Promise<any> {
    let deptId = await this.resolveDepartmentId(companyId, undefined, job.department_id, false);
    if (!deptId) {
      const firstDept = await query<{ id: string }>(
        `SELECT id FROM public.departments WHERE company_id = $1 ORDER BY created_at ASC LIMIT 1`,
        [companyId]
      );
      deptId = firstDept.rows[0]?.id;
    }
    if (!deptId) throw new Error('No valid department found for this company');

    const res = await query<any>(
      `INSERT INTO public.job_openings (company_id, title, department_id, location, type, positions, status, posted_date, salary_range, description)
       VALUES ($1, $2, $3::uuid, $4, $5, $6, $7, $8::date, $9, $10) RETURNING *`,
      [
        companyId,
        job.title,
        deptId,
        job.location || 'Headquarters',
        job.type || 'Full-Time',
        Number(job.positions) || 1,
        job.status || 'Active',
        job.posted_date || new Date().toISOString().split('T')[0],
        job.salary_range || null,
        job.description || '',
      ]
    );
    return res.rows[0];
  }

  async updateJobOpening(companyId: string, id: string, updates: Record<string, any>): Promise<boolean> {
    const allowed = new Set(['title', 'location', 'type', 'positions', 'status', 'salary_range', 'description']);
    const sets: string[] = ['updated_at = NOW()'];
    const vals: any[] = [id, companyId];
    for (const [k, v] of Object.entries(updates || {})) {
      if (!allowed.has(k) || v === undefined) continue;
      vals.push(v);
      sets.push(`${k} = $${vals.length}`);
    }
    const res = await query(
      `UPDATE public.job_openings SET ${sets.join(', ')} WHERE id = $1::uuid AND company_id = $2`,
      vals
    );
    return (res.rowCount ?? 0) > 0;
  }

  async deleteJobOpening(companyId: string, id: string): Promise<boolean> {
    const res = await query(`DELETE FROM public.job_openings WHERE id = $1::uuid AND company_id = $2`, [id, companyId]);
    return (res.rowCount ?? 0) > 0;
  }

  async getCandidates(companyId: string): Promise<any[]> {
    const res = await query<any>(
      `SELECT * FROM public.candidates WHERE company_id = $1 ORDER BY applied_date DESC`,
      [companyId]
    );
    return res.rows;
  }

  async insertCandidate(companyId: string, cand: Record<string, any>): Promise<any> {
    let jobId = cand.job_id && IS_UUID_RE.test(String(cand.job_id)) ? String(cand.job_id) : undefined;
    if (jobId) {
      const ok = await query<{ id: string }>(
        `SELECT id FROM public.job_openings WHERE id = $1::uuid AND company_id = $2 LIMIT 1`,
        [jobId, companyId]
      );
      if (!ok.rows[0]?.id) jobId = undefined;
    }
    if (!jobId) {
      const firstJob = await query<{ id: string }>(
        `SELECT id FROM public.job_openings WHERE company_id = $1 ORDER BY posted_date DESC LIMIT 1`,
        [companyId]
      );
      jobId = firstJob.rows[0]?.id;
    }
    if (!jobId) throw new Error('No job opening found for this company');

    const res = await query<any>(
      `INSERT INTO public.candidates (company_id, job_id, name, email, phone, stage, applied_date, referrer_name, resume_url, rating, notes)
       VALUES ($1, $2::uuid, $3, $4, $5, $6, $7::date, $8, $9, $10, $11) RETURNING *`,
      [
        companyId,
        jobId,
        cand.name,
        cand.email,
        cand.phone || null,
        cand.stage || 'Applied',
        cand.applied_date || new Date().toISOString().split('T')[0],
        cand.referrer_name || null,
        cand.resume_url || null,
        Number(cand.rating) || 4.0,
        cand.notes || null,
      ]
    );
    return res.rows[0];
  }

  async updateCandidateStage(companyId: string, id: string, stage: string): Promise<boolean> {
    const res = await query(
      `UPDATE public.candidates SET stage = $3, updated_at = NOW() WHERE id = $1::uuid AND company_id = $2`,
      [id, companyId, stage]
    );
    return (res.rowCount ?? 0) > 0;
  }

  async deleteCandidate(companyId: string, id: string): Promise<boolean> {
    const res = await query(`DELETE FROM public.candidates WHERE id = $1::uuid AND company_id = $2`, [id, companyId]);
    return (res.rowCount ?? 0) > 0;
  }

  async getDesignations(companyId: string): Promise<any[]> {
    const res = await query<any>(
      `SELECT * FROM public.designations WHERE company_id = $1 ORDER BY title ASC`,
      [companyId]
    );
    return res.rows;
  }

  async insertDesignation(companyId: string, title: string, departmentId?: string, level?: string): Promise<any> {
    let deptId = await this.resolveDepartmentId(companyId, undefined, departmentId, false);
    if (!deptId) {
      const firstDept = await query<{ id: string }>(
        `SELECT id FROM public.departments WHERE company_id = $1 ORDER BY created_at ASC LIMIT 1`,
        [companyId]
      );
      deptId = firstDept.rows[0]?.id;
    }
    if (!deptId) throw new Error('No valid department found for designation');

    const res = await query<any>(
      `INSERT INTO public.designations (company_id, title, department_id, level)
       VALUES ($1, $2, $3::uuid, $4) RETURNING *`,
      [companyId, title.trim(), deptId, level || 'Mid-Level']
    );
    return res.rows[0];
  }

  async updateDesignation(companyId: string, idOrTitle: string, updates: { title?: string; level?: string; departmentId?: string }, oldTitle?: string): Promise<boolean> {
    const clean = idOrTitle.trim();
    const sets: string[] = ['updated_at = NOW()'];
    const vals: any[] = [companyId];
    if (updates.title) {
      vals.push(updates.title.trim());
      sets.push(`title = $${vals.length}`);
    }
    if (updates.level) {
      vals.push(updates.level);
      sets.push(`level = $${vals.length}`);
    }
    if (updates.departmentId) {
      const deptId = await this.resolveDepartmentId(companyId, undefined, updates.departmentId, false);
      if (deptId) {
        vals.push(deptId);
        sets.push(`department_id = $${vals.length}::uuid`);
      }
    }
    if (IS_UUID_RE.test(clean)) {
      vals.push(clean);
      const res = await query(
        `UPDATE public.designations SET ${sets.join(', ')} WHERE company_id = $1 AND id = $${vals.length}::uuid`,
        vals
      );
      return (res.rowCount ?? 0) > 0;
    }
    vals.push((oldTitle || clean).trim());
    const res = await query(
      `UPDATE public.designations SET ${sets.join(', ')} WHERE company_id = $1 AND LOWER(TRIM(title)) = LOWER($${vals.length})`,
      vals
    );
    return (res.rowCount ?? 0) > 0;
  }

  async deleteDesignation(companyId: string, id: string): Promise<boolean> {
    const res = await query(`DELETE FROM public.designations WHERE id = $1::uuid AND company_id = $2`, [id, companyId]);
    return (res.rowCount ?? 0) > 0;
  }

  // --------------------------------------------------------------------------
  // PAYROLL RECORDS
  // --------------------------------------------------------------------------
  async getPayrollRecords(companyId: string, ownEmployeeCode?: string): Promise<any[]> {
    const params: any[] = [companyId];
    let ownFilter = '';
    if (ownEmployeeCode) {
      params.push(ownEmployeeCode.toLowerCase());
      ownFilter = `AND (LOWER(e.employee_id) = $2 OR LOWER(e.id::text) = $2)`;
    }
    const res = await query<any>(
      `SELECT pr.*, e.employee_id AS emp_code, e.first_name, e.last_name, e.department_id, e.designation
         FROM public.payroll_records pr
         JOIN public.employees e ON e.id = pr.employee_id
        WHERE pr.company_id = $1 AND e.company_id = $1 ${ownFilter}
        ORDER BY pr.payroll_month DESC`,
      params
    );
    return res.rows.map((r) => ({
      ...r,
      employee: {
        employee_id: r.emp_code,
        first_name: r.first_name,
        last_name: r.last_name,
        department_id: r.department_id,
        designation: r.designation,
      },
    }));
  }

  async insertPayrollRecord(
    companyId: string,
    record: Record<string, any>
  ): Promise<{ success: boolean; statusCode?: number; code?: string; data?: any; error?: string }> {
    const emp = await this.resolveEmployeeUuid(companyId, String(record.employee_id || ''));
    if (!emp) return { success: false, statusCode: 400, error: `Employee '${record.employee_id}' was not found.` };

    // Immutability guard: never allow overwriting or downgrading an already Paid or locked payroll record
    const hasIsLockedCol = await hasDatabaseColumn('payroll_records', 'is_locked').catch(() => false);
    const existingId = record.id && IS_UUID_RE.test(String(record.id)) ? String(record.id) : null;
    const payrollMonthText = String(record.payroll_month || '').trim();
    const existingRes = await query<{ id: string; status: string; is_locked?: boolean }>(
      `SELECT id, status::text AS status, ${hasIsLockedCol ? 'COALESCE(is_locked, FALSE)' : 'FALSE'} AS is_locked
         FROM public.payroll_records
        WHERE company_id = $1
          AND (
            (employee_id = $2::uuid AND (payroll_month::text = $3 OR LEFT(payroll_month::text, 7) = LEFT($3, 7)))
            OR ($4::uuid IS NOT NULL AND id = $4::uuid)
          )
        LIMIT 1`,
      [companyId, emp.id, payrollMonthText, existingId]
    );
    const existingPayroll = existingRes.rows[0];
    if (
      existingPayroll &&
      (String(existingPayroll.status || '').trim().toLowerCase() === 'paid' || existingPayroll.is_locked === true)
    ) {
      return {
        success: false,
        statusCode: 409,
        code: 'PAYROLL_ALREADY_PAID',
        error: 'Paid or locked payroll records are immutable and cannot be overwritten. Use payroll adjustments instead.',
      };
    }

    const rawStatus = String(record.status || '').toLowerCase();
    let normStatus = 'Processed';
    if (rawStatus.includes('paid')) normStatus = 'Paid';
    else if (rawStatus.includes('verif')) normStatus = 'Verified';
    else if (rawStatus.includes('draft') || rawStatus.includes('pend') || rawStatus.includes('hold')) normStatus = 'Pending';

    const num = (v: unknown) => {
      if (v === undefined || v === null || v === '') return 0;
      const n = Number(v);
      return Number.isFinite(n) ? n : 0;
    };

    const [hasLateCountCol, hasLateDedCol, hasLateDetailsCol, hasOtHoursCol, hasOtRateCol, hasOtVarCol] = await Promise.all([
      hasDatabaseColumn('payroll_records', 'late_count').catch(() => false),
      hasDatabaseColumn('payroll_records', 'late_attendance_deduction').catch(() => false),
      hasDatabaseColumn('payroll_records', 'late_policy_details').catch(() => false),
      hasDatabaseColumn('payroll_records', 'overtime_hours').catch(() => false),
      hasDatabaseColumn('payroll_records', 'overtime_rate').catch(() => false),
      hasDatabaseColumn('payroll_records', 'ot_variable_amount').catch(() => false),
    ]);

    const cols = [
      'company_id', 'employee_id', 'payroll_month', 'basic_salary', 'allowances', 'bonus',
      'tax_deduction', 'leave_deduction', 'working_days', 'present_days', 'paid_leaves',
      'unpaid_leaves', 'net_salary', 'status',
    ];
    const vals: any[] = [
      companyId,
      emp.id,
      record.payroll_month,
      num(record.basic_salary),
      num(record.allowances),
      num(record.bonus),
      num(record.tax_deduction),
      num(record.leave_deduction),
      num(record.working_days),
      num(record.present_days),
      num(record.paid_leaves),
      num(record.unpaid_leaves),
      num(record.net_salary),
      normStatus,
    ];
    const updates = [
      'company_id = EXCLUDED.company_id',
      'basic_salary = EXCLUDED.basic_salary',
      'allowances = EXCLUDED.allowances',
      'bonus = EXCLUDED.bonus',
      'tax_deduction = EXCLUDED.tax_deduction',
      'leave_deduction = EXCLUDED.leave_deduction',
      'working_days = EXCLUDED.working_days',
      'present_days = EXCLUDED.present_days',
      'paid_leaves = EXCLUDED.paid_leaves',
      'unpaid_leaves = EXCLUDED.unpaid_leaves',
      'net_salary = EXCLUDED.net_salary',
      'status = EXCLUDED.status',
      'updated_at = NOW()',
    ];

    if (hasLateCountCol && record.late_count !== undefined) {
      cols.push('late_count');
      vals.push(Math.max(0, Math.round(num(record.late_count))));
      updates.push('late_count = EXCLUDED.late_count');
    }
    if (hasLateDedCol && record.late_attendance_deduction !== undefined) {
      cols.push('late_attendance_deduction');
      vals.push(num(record.late_attendance_deduction));
      updates.push('late_attendance_deduction = EXCLUDED.late_attendance_deduction');
    }
    if (hasLateDetailsCol && record.late_policy_details !== undefined) {
      cols.push('late_policy_details');
      vals.push(record.late_policy_details ? String(record.late_policy_details) : null);
      updates.push('late_policy_details = EXCLUDED.late_policy_details');
    }
    if (hasOtHoursCol && record.overtime_hours !== undefined) {
      cols.push('overtime_hours');
      vals.push(num(record.overtime_hours));
      updates.push('overtime_hours = EXCLUDED.overtime_hours');
    }
    if (hasOtRateCol && record.overtime_rate !== undefined) {
      cols.push('overtime_rate');
      vals.push(num(record.overtime_rate));
      updates.push('overtime_rate = EXCLUDED.overtime_rate');
    }
    if (hasOtVarCol && record.ot_variable_amount !== undefined) {
      cols.push('ot_variable_amount');
      vals.push(num(record.ot_variable_amount));
      updates.push('ot_variable_amount = EXCLUDED.ot_variable_amount');
    }

    const placeholders = vals.map((_, i) => (i === 1 ? `$${i + 1}::uuid` : `$${i + 1}`)).join(',');
    const res = await query<any>(
      `INSERT INTO public.payroll_records (${cols.join(', ')})
       VALUES (${placeholders})
       ON CONFLICT (employee_id, payroll_month) DO UPDATE SET
         ${updates.join(', ')}
       RETURNING *`,
      vals
    );
    return { success: true, data: res.rows[0] };
  }
}

export const workspaceRepository = new WorkspaceRepository();
