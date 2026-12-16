// Businz Enterprise HRMS - authenticated database gateway REST client
// Routes all table operations through Express POST /api/v1/data-gateway/proxy
// with mandatory JWT authentication, single-flight refresh, and server-side RBAC.

import { API_BASE_URL } from '../config/api';
import { authService } from './authService';
import { validateRequestReason } from '../utils/requestValidation';
import { normalizeImageDataUri } from '../utils/imageUtils';

const DATABASE_REST_URL = '';
const nativeFetch = globalThis.fetch.bind(globalThis);
let restOfflineUntil = 0;

type AttendancePhotoRow = {
  id: string;
  check_in_photo: string | null;
  check_out_photo: string | null;
};

const MAX_ATTENDANCE_PHOTO_CACHE = 250;
const attendancePhotoCache = new Map<string, AttendancePhotoRow>();
const inFlightPhotoRequests = new Map<string, Promise<AttendancePhotoRow>>();

const setAttendancePhotoCache = (id: string, entry: AttendancePhotoRow) => {
  if (attendancePhotoCache.has(id)) {
    attendancePhotoCache.delete(id);
  }
  attendancePhotoCache.set(id, entry);
  while (attendancePhotoCache.size > MAX_ATTENDANCE_PHOTO_CACHE) {
    const oldestKey = attendancePhotoCache.keys().next().value;
    if (oldestKey === undefined) break;
    attendancePhotoCache.delete(oldestKey);
  }
};

const extractHeader = (headers: HeadersInit | undefined, name: string): string | undefined => {
  if (!headers) return undefined;
  const target = name.toLowerCase();
  if (headers instanceof Headers) {
    return headers.get(name) || undefined;
  }
  if (Array.isArray(headers)) {
    const match = headers.find(([k]) => k.toLowerCase() === target);
    return match ? match[1] : undefined;
  }
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target && typeof v === 'string') return v;
  }
  return undefined;
};

const fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  if (Date.now() < restOfflineUntil) {
    return new Response('[]', { status: 503, headers: { 'Content-Type': 'application/json' } });
  }

  const rawUrl = typeof input === 'string'
    ? input
    : input instanceof URL
      ? input.toString()
      : input.url;

  const restMarker = '/rest/v1/';
  const restIdx = rawUrl.indexOf(restMarker);

  // Route every /rest/v1/* call through the authenticated Express Data Gateway
  if (restIdx !== -1) {
    const gatewayPath = '/' + rawUrl.slice(restIdx + restMarker.length);
    const method = (init?.method || 'GET').toUpperCase();
    const prefer = extractHeader(init?.headers, 'Prefer');

    if (!authService.getToken() && !authService.getRefreshToken()) {
      return new Response(
        JSON.stringify({ error: 'Authentication required' }),
        { status: 401, headers: { 'Content-Type': 'application/json' } }
      );
    }

    let parsedBody: unknown = undefined;
    if (init?.body !== undefined && init?.body !== null && method !== 'GET' && method !== 'HEAD') {
      if (typeof init.body === 'string') {
        try {
          parsedBody = JSON.parse(init.body);
        } catch {
          parsedBody = init.body;
        }
      } else {
        parsedBody = init.body;
      }
    }

    try {
      const gatewayPayload: Record<string, unknown> = {
        path: gatewayPath,
        method,
      };
      if (prefer) gatewayPayload.prefer = prefer;
      if (parsedBody !== undefined) gatewayPayload.body = parsedBody;

      const res = await authService.authFetch(`${API_BASE_URL}/data-gateway/proxy`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(gatewayPayload),
      });

      const ct = res.headers.get('content-type') || '';
      if (ct.includes('text/html') || res.status === 502 || res.status === 503 || res.status === 504) {
        restOfflineUntil = Date.now() + 15000;
        return new Response('[]', { status: 503, headers: { 'Content-Type': 'application/json' } });
      }

      if (res.status === 401 || res.status === 403) {
        const errText = await res.text().catch(() => '{"error":"Access denied"}');
        return new Response(errText, {
          status: res.status,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (!res.ok) {
        const rawErr = await res.text().catch(() => '');
        let errMessage = rawErr;
        try {
          const parsedErr = JSON.parse(rawErr);
          if (parsedErr?.error?.message) errMessage = String(parsedErr.error.message);
        } catch {
          // keep raw error text
        }
        return new Response(errMessage, {
          status: res.status,
          headers: { 'Content-Type': 'text/plain' },
        });
      }

      const envelope = await res.json().catch(() => null);
      const unwrapped =
        envelope && typeof envelope === 'object' && 'data' in envelope
          ? (envelope as { data: unknown }).data
          : envelope;
      return new Response(JSON.stringify(unwrapped ?? null), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    } catch {
      restOfflineUntil = Date.now() + 15000;
      return new Response('[]', { status: 503, headers: { 'Content-Type': 'application/json' } });
    }
  }

  try {
    const res = await nativeFetch(input, init);
    const ct = res.headers.get('content-type') || '';
    if (ct.includes('text/html')) {
      restOfflineUntil = Date.now() + 30000;
      return new Response('[]', { status: 503, headers: { 'Content-Type': 'application/json' } });
    }
    return res;
  } catch {
    restOfflineUntil = Date.now() + 15000;
    return new Response('[]', { status: 503, headers: { 'Content-Type': 'application/json' } });
  }
};

const getHeaders = () => ({
  'Content-Type': 'application/json',
});

const resolveDepartmentId = async (departmentName?: string, departmentId?: string): Promise<string | undefined> => {
  try {
    // 1. Fetch current live departments from DB to verify IDs and names
    const res = await fetch(`${DATABASE_REST_URL}/rest/v1/departments?select=id,name,code`, {
      headers: getHeaders(),
    });
    if (res.ok) {
      const dbDepts: Array<{ id: string; name: string; code?: string }> = await res.json();
      if (Array.isArray(dbDepts) && dbDepts.length > 0) {
        // A. If departmentId is provided and valid UUID, verify it exists in DB
        if (departmentId && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(departmentId)) {
          const matchById = dbDepts.find(d => d.id === departmentId);
          if (matchById) return matchById.id;
        }

        // B. If departmentId was not in DB, match by departmentName (case-insensitive)
        const cleanName = departmentName?.trim().toLowerCase();
        if (cleanName) {
          const matchByName = dbDepts.find(d =>
            (d.name && d.name.trim().toLowerCase() === cleanName) ||
            (d.code && d.code.trim().toLowerCase() === cleanName)
          );
          if (matchByName) return matchByName.id;
        }
      }
    }
  } catch (err) {
    console.warn('[DatabaseRest] resolveDepartmentId check notice:', err);
  }

  // C. Fallback: query by name directly if departmentName exists
  const cleanName = departmentName?.trim();
  if (cleanName) {
    try {
      const res = await fetch(`${DATABASE_REST_URL}/rest/v1/departments?select=id,name&name=ilike.${encodeURIComponent(cleanName)}&limit=1`, {
        headers: getHeaders(),
      });
      if (res.ok) {
        const rows = await res.json();
        if (Array.isArray(rows) && rows[0]?.id) return rows[0].id;
      }

      // If department does not exist in DB at all, insert it cleanly
      const cleanCode = cleanName.substring(0, 4).toUpperCase().replace(/[^A-Z0-9]/g, '') || 'DEPT';
      const createRes = await fetch(`${DATABASE_REST_URL}/rest/v1/departments`, {
        method: 'POST',
        headers: {
          ...getHeaders(),
          'Prefer': 'return=representation',
        },
        body: JSON.stringify({
          name: cleanName,
          code: cleanCode,
        }),
      });
      if (createRes.ok) {
        const created = await createRes.json();
        const row = Array.isArray(created) ? created[0] : created;
        if (row?.id) return row.id;
      }
    } catch (err) {
      console.warn('[DatabaseRest] resolveDepartmentId fallback create notice:', err);
    }
  }

  return undefined;
};

const resolveEmployeeUuid = async (employeeIdOrCode?: string): Promise<string | undefined> => {
  const clean = (employeeIdOrCode || '').trim();
  if (!clean) return undefined;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(clean)) {
    return clean;
  }

  try {
    const byEmployeeCode = await fetch(`${DATABASE_REST_URL}/rest/v1/employees?employee_id=eq.${encodeURIComponent(clean)}&select=id&limit=1`, {
      headers: getHeaders(),
    });
    if (byEmployeeCode.ok) {
      const rows = await byEmployeeCode.json();
      if (Array.isArray(rows) && rows[0]?.id) return rows[0].id;
    }

    if (clean.includes('@')) {
      const byEmail = await fetch(`${DATABASE_REST_URL}/rest/v1/employees?email=eq.${encodeURIComponent(clean.toLowerCase())}&select=id&limit=1`, {
        headers: getHeaders(),
      });
      if (byEmail.ok) {
        const rows = await byEmail.json();
        if (Array.isArray(rows) && rows[0]?.id) return rows[0].id;
      }
    }
  } catch (err) {
    console.warn('[DatabaseRest] resolveEmployeeUuid notice:', err);
  }

  return undefined;
};

const ASSET_NULLABLE_COLUMNS = [
  'warranty_expiry',
  'purchase_date',
  'assigned_date',
  'assigned_employee_id',
  'assigned_department_id',
  'serial_number',
  'notes',
] as const;

/**
 * Builds a partial PATCH body for public.assets. Keys that are absent or `undefined` are OMITTED
 * (left untouched in PostgreSQL); an explicit empty string for a nullable column becomes NULL.
 */
export function buildAssetPatchPayload(updates: Record<string, any>): Record<string, any> {
  const payload: Record<string, any> = {};
  for (const [key, value] of Object.entries(updates || {})) {
    if (value === undefined) continue;
    payload[key] = value;
  }
  for (const k of ASSET_NULLABLE_COLUMNS) {
    if (k in payload && payload[k] === '') payload[k] = null;
  }
  return payload;
}

export const supabaseDirect = {
  isRestAvailable(): boolean {
    return Date.now() >= restOfflineUntil;
  },
  /**
   * Fetches all active employees directly from the VPS database REST API
   */
  async getEmployees(): Promise<any[]> {
    try {
      let res = await fetch(`${DATABASE_REST_URL}/rest/v1/employees?select=*,departments!employees_department_id_fkey(id,name,code)&order=created_at.desc`, {
        headers: getHeaders(),
      });
      if (!res.ok) {
        // Fallback to basic employee fetch without nested relation if relation error occurs
        res = await fetch(`${DATABASE_REST_URL}/rest/v1/employees?select=*&order=created_at.desc`, {
          headers: getHeaders(),
        });
      }
      if (!res.ok) return [];
      return await res.json();
    } catch (err) {
      console.warn('[DatabaseRest] getEmployees notice:', err);
      return [];
    }
  },

  /**
   * Inserts an employee directly into the VPS database REST API
   */
  async insertEmployee(emp: {
    employee_id: string;
    first_name: string;
    last_name?: string | null;
    email: string;
    password?: string | null;
    designation?: string | null;
    department?: string | null;
    department_id?: string | null;
    reporting_manager_id?: string | null;
    reporting_manager_name?: string | null;
    basic_salary?: number | null;
    phone?: string | null;
    status?: string | null;
    role_id?: string | null;
    must_change_password?: boolean | null;
    account_status?: string | null;
    attendance_method?: string | null;
    [key: string]: any;
  }): Promise<{ success: boolean; data?: any; error?: any }> {
    try {
      const departmentId = await resolveDepartmentId(emp.department || undefined, emp.department_id || undefined);

      const allowedDbColumns = new Set([
        'employee_id', 'first_name', 'last_name', 'email', 'password',
        'department_id', 'designation', 'reporting_manager_id', 'reporting_manager_name',
        'basic_salary', 'phone', 'status', 'role_id', 'must_change_password',
        'account_status', 'attendance_method', 'dob', 'gender', 'joining_date',
        'employment_type', 'branch', 'address', 'address_line1', 'address_line2',
        'city', 'state', 'country', 'pincode', 'bank_name', 'account_number',
        'ifsc_code', 'pan_number', 'uan_number', 'work_shift', 'gps_allowed',
        'highest_qualification', 'degree_name', 'specialization', 'university',
        'year_of_passing', 'grade_percentage', 'experience_profile', 'total_experience',
        'previous_company', 'previous_designation', 'previous_department',
        'employment_start_date', 'employment_end_date', 'last_drawn_salary',
        'previous_company_location', 'avatar_url', 'allowances_hra',
        'allowances_transport', 'allowances_medical', 'allowances_special',
        'profile_data'
      ]);

      const isUuid = (val: any) =>
        typeof val === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val.trim());
      const resolvedManagerUuid = isUuid(emp.reporting_manager_id)
        ? emp.reporting_manager_id!.trim()
        : (await resolveEmployeeUuid(emp.reporting_manager_id || undefined)) || null;

      let normalizedPhone: string | null = null;
      if (emp.phone) {
        let digits = String(emp.phone).replace(/\D/g, '');
        if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
        if (/^[6-9]\d{9}$/.test(digits)) normalizedPhone = digits;
      }

      const payload: Record<string, any> = {
        employee_id: emp.employee_id,
        first_name: emp.first_name,
        last_name: emp.last_name || '',
        email: (emp.email || '').toLowerCase().trim(),
        password: emp.password || 'Password@123',
        department_id: departmentId || (isUuid(emp.department_id) ? emp.department_id : null),
        designation: emp.designation || 'Staff',
        reporting_manager_id: resolvedManagerUuid,
        reporting_manager_name: emp.reporting_manager_name || null,
        basic_salary: Number(emp.basic_salary) || 15000,
        phone: normalizedPhone,
        status: emp.status || 'Active',
        role_id: emp.role_id || (emp.designation === 'CEO' || (emp.designation && emp.designation.toLowerCase().includes('ceo'))
          ? '42a8b0c3-22e5-40a0-bf78-2dd14475c6d6'
          : '965e3410-4ab8-4930-9740-89aa34216ac3'),
        must_change_password: emp.must_change_password ?? false,
        account_status: emp.account_status || 'ACTIVE',
        attendance_method: emp.attendance_method || (emp.designation === 'CEO' || (emp.designation && emp.designation.toLowerCase().includes('ceo')) ? 'Exempt' : 'Face Scan'),
      };

      for (const [key, val] of Object.entries(emp)) {
        if (allowedDbColumns.has(key) && val !== undefined) {
          if (key === 'reporting_manager_id') {
            payload[key] = resolvedManagerUuid;
          } else if (key === 'department_id') {
            payload[key] = departmentId || (isUuid(val) ? val : null);
          } else if (key === 'phone') {
            payload[key] = normalizedPhone;
          } else {
            payload[key] = val;
          }
        }
      }

      const res = await fetch(`${DATABASE_REST_URL}/rest/v1/employees`, {
        method: 'POST',
        headers: {
          ...getHeaders(),
          'Prefer': 'return=representation',
        },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const errorText = await res.text();
        return { success: false, error: errorText };
      }

      const data = await res.json();
      return { success: true, data: Array.isArray(data) ? data[0] : data };
    } catch (err) {
      return { success: false, error: err };
    }
  },

  /**
   * Direct credential verification against Supabase employees table
   */
  async verifyLogin(identifier: string, password: string): Promise<any | null> {
    try {
      const clean = identifier.trim().toLowerCase();
      const cleanPass = password.trim();

      // Look up by email, employee_id, or phone
      const filter = `or=(email.ilike.${encodeURIComponent(clean)},employee_id.ilike.${encodeURIComponent(clean)},phone.ilike.${encodeURIComponent(clean)})`;

      const res = await fetch(`${DATABASE_REST_URL}/rest/v1/employees?${filter}&select=*&limit=1`, {
        headers: getHeaders(),
      });

      if (!res.ok) return null;
      const rows = await res.json();
      if (!Array.isArray(rows) || rows.length === 0) return null;

      const user = rows[0];
      if (!user.password) return null;
      const dbPass = user.password.trim();

      const isPasswordValid = cleanPass === dbPass;

      if (!isPasswordValid) return null;

      // Deactivation check: Deactivated accounts are prohibited from logging in
      const accStatus = (user.account_status || '').toUpperCase();
      const empStatus = (user.status || '').toLowerCase();
      if (accStatus === 'DEACTIVATED' || accStatus === 'DISABLED' || empStatus === 'inactive' || empStatus === 'terminated') {
        throw new Error('Your account has been deactivated. Please contact HR or CEO for reactivation.');
      }

      if (
        user.role_id === '42a8b0c3-22e5-40a0-bf78-2dd14475c6d6' ||
        user.designation === 'CEO' ||
        (user.designation && user.designation.toLowerCase().includes('ceo'))
      ) {
        user.role = 'CEO';
        user.attendance_method = 'Exempt';
      }

      return user;
    } catch (err: any) {
      if (err?.message?.includes('deactivated')) {
        throw err;
      }
      console.warn('[DatabaseRest] verifyLogin notice:', err);
      return null;
    }
  },

  /**
   * Directly deletes an employee from the VPS database REST API
   */
  async deleteEmployee(idOrEmpId: string): Promise<{ success: boolean; error?: any }> {
    try {
      if (!idOrEmpId) return { success: false, error: 'No employee ID provided' };
      const cleanId = idOrEmpId.trim();
      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cleanId);

      // 1. Locate the employee record first to get UUID, employee_id, and email
      let uuid = isUuid ? cleanId : '';
      let empCode = !isUuid ? cleanId : '';
      let empEmail = '';

      try {
        const queryFilter = isUuid
          ? `id=eq.${encodeURIComponent(cleanId)}`
          : `employee_id=eq.${encodeURIComponent(cleanId)}`;

        const empRows = await fetch(`${DATABASE_REST_URL}/rest/v1/employees?${queryFilter}&select=id,employee_id,email&limit=1`, {
          headers: getHeaders(),
        });
        if (empRows.ok) {
          const matching = await empRows.json();
          if (Array.isArray(matching) && matching.length > 0) {
            uuid = matching[0].id || uuid;
            empCode = matching[0].employee_id || empCode;
            empEmail = matching[0].email || '';
          }
        }
      } catch (findErr) {
        console.warn('[DatabaseRest] Employee lookup warning:', findErr);
      }

      // 2. Cascade delete dependent child records and unassign references
      try {
        if (uuid) {
          const tablesToClean = [
            { table: 'attendance_records', col: 'employee_id' },
            { table: 'leave_requests', col: 'employee_id' },
            { table: 'task_assignees', col: 'employee_id' },
            { table: 'task_updates', col: 'employee_id' },
            { table: 'payroll_records', col: 'employee_id' },
            { table: 'salary_structures', col: 'employee_id' },
            { table: 'performance_scores', col: 'employee_id' },
            { table: 'expenses', col: 'employee_id' },
            { table: 'shift_assignments', col: 'employee_id' },
            { table: 'shift_requests', col: 'employee_id' },
            { table: 'employee_documents', col: 'employee_id' },
            { table: 'face_logs', col: 'employee_id' },
            { table: 'field_duty_assignments', col: 'employee_id' },
            { table: 'field_trip_sessions', col: 'employee_id' },
            { table: 'field_location_points', col: 'employee_id' },
            { table: 'field_tracking_alerts', col: 'employee_id' },
            { table: 'notification_recipients', col: 'employee_id' },
          ];

          await Promise.allSettled(
            tablesToClean.map(t =>
              fetch(`${DATABASE_REST_URL}/rest/v1/${t.table}?${t.col}=eq.${encodeURIComponent(uuid)}`, {
                method: 'DELETE',
                headers: getHeaders(),
              })
            )
          );

          if (empCode) {
            // password_resets is keyed by the employee code (text), not by email
            await fetch(`${DATABASE_REST_URL}/rest/v1/password_resets?employee_id=ilike.${encodeURIComponent(empCode)}`, {
              method: 'DELETE',
              headers: getHeaders(),
            }).catch(() => {});
          }

          // Unassign foreign key references without deleting parent containers
          await Promise.allSettled([
            fetch(`${DATABASE_REST_URL}/rest/v1/departments?head_id=eq.${encodeURIComponent(uuid)}`, {
              method: 'PATCH',
              headers: getHeaders(),
              body: JSON.stringify({ head_id: null }),
            }),
            fetch(`${DATABASE_REST_URL}/rest/v1/assets?assigned_employee_id=eq.${encodeURIComponent(uuid)}`, {
              method: 'PATCH',
              headers: getHeaders(),
              body: JSON.stringify({ assigned_employee_id: null, status: 'Available' }),
            }),
            fetch(`${DATABASE_REST_URL}/rest/v1/tasks?responsible_person_id=eq.${encodeURIComponent(uuid)}`, {
              method: 'PATCH',
              headers: getHeaders(),
              body: JSON.stringify({ responsible_person_id: null }),
            }),
          ]);
        }

        // Clean enterprise_tasks by empCode
        if (empCode) {
          await fetch(`${DATABASE_REST_URL}/rest/v1/enterprise_tasks?responsible_person_id=eq.${encodeURIComponent(empCode)}`, {
            method: 'PATCH',
            headers: getHeaders(),
            body: JSON.stringify({ responsible_person_id: null, responsible_person_name: null }),
          }).catch(() => {});
        }
      } catch (cascadeErr) {
        console.warn('[DatabaseRest] Pre-delete cascade notice:', cascadeErr);
      }

      // 3. Delete from employees table
      const deleteFilter = uuid
        ? `id=eq.${encodeURIComponent(uuid)}`
        : `employee_id=eq.${encodeURIComponent(cleanId)}`;

      const res = await fetch(`${DATABASE_REST_URL}/rest/v1/employees?${deleteFilter}`, {
        method: 'DELETE',
        headers: getHeaders(),
      });

      if (!res.ok) {
        const errText = await res.text();
        console.error('[DatabaseRest] deleteEmployee error:', res.status, errText);
        return { success: false, error: errText };
      }

      return { success: true };
    } catch (err: any) {
      console.error('[DatabaseRest] deleteEmployee exception:', err);
      return { success: false, error: err?.message || err };
    }
  },

  /**
   * Deletes multiple employees in batch
   */
  async deleteEmployees(idsOrEmpIds: string[]): Promise<{ success: boolean; deletedCount: number; errors: any[] }> {
    const errors: any[] = [];
    let deletedCount = 0;

    for (const id of idsOrEmpIds) {
      const result = await this.deleteEmployee(id);
      if (result.success) {
        deletedCount++;
      } else {
        errors.push({ id, error: result.error });
      }
    }

    return {
      success: errors.length === 0,
      deletedCount,
      errors,
    };
  },

  /**
   * Updates an employee record directly in the VPS database REST API
   */
  async updateEmployee(idOrEmpId: string, updates: Record<string, any>): Promise<{ success: boolean; data?: any; error?: any }> {
    try {
      if (!idOrEmpId) return { success: false, error: 'No employee ID provided' };
      const cleanId = String(idOrEmpId).trim();
      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cleanId);
      const filter = isUuid
        ? `id=eq.${encodeURIComponent(cleanId)}`
        : `or=(employee_id.ilike.${encodeURIComponent(cleanId)},email.ilike.${encodeURIComponent(cleanId)})`;

      const safeUpdates = { ...updates };

      // Pre-validate department_id against database to guarantee no 23503 FK error
      if (safeUpdates.department_id !== undefined && safeUpdates.department_id !== null) {
        const verifiedDeptId = await resolveDepartmentId(safeUpdates.department, safeUpdates.department_id);
        safeUpdates.department_id = verifiedDeptId || null;
      } else if (safeUpdates.department && !safeUpdates.department_id) {
        const verifiedDeptId = await resolveDepartmentId(safeUpdates.department);
        if (verifiedDeptId) safeUpdates.department_id = verifiedDeptId;
      }
      if (safeUpdates.department_id === undefined) {
        delete safeUpdates.department_id;
      }
      delete safeUpdates.department;

      let res = await fetch(`${DATABASE_REST_URL}/rest/v1/employees?${filter}`, {
        method: 'PATCH',
        headers: {
          ...getHeaders(),
          'Prefer': 'return=representation',
        },
        body: JSON.stringify(safeUpdates),
      });

      // Self-healing retry: if foreign key error 23503 on department_id occurs, nullify department_id and retry
      if (!res.ok) {
        const errText = await res.text();
        if (errText.includes('23503') && (errText.includes('department_id') || errText.includes('employees_department_id_fkey'))) {
          console.warn('[DatabaseRest] Foreign key constraint hit on department_id, retrying with department_id=null...');
          const retryUpdates = { ...safeUpdates, department_id: null };
          res = await fetch(`${DATABASE_REST_URL}/rest/v1/employees?${filter}`, {
            method: 'PATCH',
            headers: {
              ...getHeaders(),
              'Prefer': 'return=representation',
            },
            body: JSON.stringify(retryUpdates),
          });
        }
        if (!res.ok) {
          return { success: false, error: errText };
        }
      }

      const data = await res.json();
      if (Array.isArray(data) && data.length === 0 && isUuid) {
        // Fallback: try by employee_id or email
        const fallbackFilter = `or=(employee_id.ilike.${encodeURIComponent(cleanId)},email.ilike.${encodeURIComponent(cleanId)})`;
        const fallbackRes = await fetch(`${DATABASE_REST_URL}/rest/v1/employees?${fallbackFilter}`, {
          method: 'PATCH',
          headers: {
            ...getHeaders(),
            'Prefer': 'return=representation',
          },
          body: JSON.stringify(safeUpdates),
        });
        if (fallbackRes.ok) {
          const fallbackData = await fallbackRes.json();
          if (Array.isArray(fallbackData) && fallbackData.length > 0) {
            return { success: true, data: fallbackData[0] };
          }
        }
      }
      return { success: true, data: Array.isArray(data) ? data[0] : data };
    } catch (err: any) {
      return { success: false, error: err?.message || err };
    }
  },

  /**
   * Fetches a company setting JSON directly from VPS database
   */
  async getCompanySetting(key: string): Promise<any | null> {
    try {
      const res = await fetch(`${DATABASE_REST_URL}/rest/v1/company_settings?setting_key=eq.${encodeURIComponent(key)}&select=*&limit=1`, {
        headers: getHeaders(),
      });
      if (!res.ok) return null;
      const data = await res.json();
      if (Array.isArray(data) && data.length > 0) {
        return data[0].setting_val;
      }
      return null;
    } catch (err) {
      console.warn(`[DatabaseRest] getCompanySetting('${key}') error:`, err);
      return null;
    }
  },

  /**
   * Saves or merges a company setting JSON directly into VPS database
   */
  async saveCompanySetting(key: string, val: any): Promise<boolean> {
    try {
      if ((key === 'company_info' || key === 'company_info_company-b') && (!val || typeof val !== 'object')) {
        console.warn(`[DatabaseRest] Prevented saving invalid payload for ${key}`);
        return false;
      }
      const res = await fetch(`${DATABASE_REST_URL}/rest/v1/company_settings?on_conflict=setting_key`, {
        method: 'POST',
        headers: {
          ...getHeaders(),
          'Prefer': 'resolution=merge-duplicates,return=representation',
        },
        body: JSON.stringify({
          setting_key: key,
          setting_val: val,
          updated_at: new Date().toISOString(),
        }),
      });
      if (!res.ok) {
        const errorText = await res.text().catch(() => '');
        console.error(`[DatabaseRest] saveCompanySetting('${key}') failed:`, res.status, errorText);
      }
      return res.ok;
    } catch (err) {
      console.warn(`[DatabaseRest] saveCompanySetting('${key}') error:`, err);
      return false;
    }
  },

  /**
   * Lightweight settings metadata fetch (~1.5 KB) so background syncs can skip
   * re-downloading unchanged heavy keys (company_info, employee_profiles_data, payroll_records_data).
   */
  async getCompanySettingsMetadata(): Promise<Record<string, string>> {
    try {
      const res = await fetch(`${DATABASE_REST_URL}/rest/v1/company_settings?select=setting_key,updated_at`, {
        headers: getHeaders(),
      });
      if (!res.ok) return {};
      const rows = await res.json();
      if (!Array.isArray(rows)) return {};
      const map: Record<string, string> = {};
      for (const row of rows) {
        if (row.setting_key) {
          map[row.setting_key] = String(row.updated_at || '');
        }
      }
      return map;
    } catch {
      return {};
    }
  },

  /**
   * Fetches core lightweight company settings (~45 KB instead of 6.2 MB!)
   * Excludes heavy/redundant blobs (face_logs_data, expenses_data, employee_profiles_data,
   * company_info logos, payroll_records_data, candidates_data, trip_sessions_data) which are
   * either authoritative in dedicated SQL tables or loaded lazily on demand.
   */
  async getCoreCompanySettings(): Promise<Record<string, any>> {
    try {
      const excluded = [
        'face_logs_data',
        'expenses_data',
        'employee_profiles_data',
        'company_info',
        'company_info_company-b',
        'payroll_records_data',
        'candidates_data',
        'trip_sessions_data',
        'field_assignments_data',
      ].join(',');
      const res = await fetch(
        `${DATABASE_REST_URL}/rest/v1/company_settings?select=setting_key,setting_val&setting_key=not.in.(${excluded})`,
        { headers: getHeaders() }
      );
      if (!res.ok) {
        return this.getAllCompanySettings();
      }
      const rows = await res.json();
      if (!Array.isArray(rows)) return {};
      const result: Record<string, any> = {};
      for (const row of rows) {
        if (row.setting_key) {
          result[row.setting_key] = row.setting_val;
        }
      }
      return result;
    } catch (err) {
      console.warn('[DatabaseRest] getCoreCompanySettings error:', err);
      return {};
    }
  },

  /**
   * Fetches a specific subset of company settings by key (e.g. deferred heavy keys when changed).
   */
  async getCompanySettingsByKeys(keys: string[]): Promise<Record<string, any>> {
    const cleanKeys = Array.from(new Set(keys.map(k => k.trim()).filter(Boolean)));
    if (cleanKeys.length === 0) return {};
    try {
      const inList = cleanKeys.map(k => encodeURIComponent(k)).join(',');
      const res = await fetch(
        `${DATABASE_REST_URL}/rest/v1/company_settings?select=setting_key,setting_val&setting_key=in.(${inList})`,
        { headers: getHeaders() }
      );
      if (!res.ok) return {};
      const rows = await res.json();
      if (!Array.isArray(rows)) return {};
      const result: Record<string, any> = {};
      for (const row of rows) {
        if (row.setting_key) {
          result[row.setting_key] = row.setting_val;
        }
      }
      return result;
    } catch (err) {
      console.warn('[DatabaseRest] getCompanySettingsByKeys error:', err);
      return {};
    }
  },

  /**
   * Fetches company settings from VPS database (always excluding face_logs_data & redundant 5MB expenses_data).
   */
  async getAllCompanySettings(): Promise<Record<string, any>> {
    try {
      const res = await fetch(
        `${DATABASE_REST_URL}/rest/v1/company_settings?select=setting_key,setting_val&setting_key=not.in.(face_logs_data,expenses_data)`,
        { headers: getHeaders() }
      );
      if (!res.ok) {
        const errorText = await res.text().catch(() => '');
        console.error('[DatabaseRest] getAllCompanySettings failed:', res.status, errorText);
        return {};
      }
      const rows = await res.json();
      if (!Array.isArray(rows)) return {};
      const result: Record<string, any> = {};
      for (const row of rows) {
        if (row.setting_key) {
          result[row.setting_key] = row.setting_val;
        }
      }
      return result;
    } catch (err) {
      console.warn('[DatabaseRest] getAllCompanySettings error:', err);
      return {};
    }
  },

  /**
   * Fetches all departments directly from Supabase table
   */
  async getDepartments(): Promise<any[]> {
    try {
      const res = await fetch(`${DATABASE_REST_URL}/rest/v1/departments?select=*&order=name.asc`, {
        headers: getHeaders(),
      });
      if (!res.ok) return [];
      return await res.json();
    } catch (err) {
      console.warn('[DatabaseRest] getDepartments error:', err);
      return [];
    }
  },

  /**
   * Inserts a new department into Supabase table (checks for existing first to prevent duplicates)
   */
  async insertDepartment(name: string, code?: string, extra?: { budget?: number; headId?: string | null }): Promise<{ success: boolean; data?: any }> {
    try {
      const cleanName = name.trim();
      if (!cleanName) return { success: false };

      // 1. Prevent duplicate insertion - check if department already exists (case-insensitive)
      const existingRes = await fetch(`${DATABASE_REST_URL}/rest/v1/departments?select=*&name=ilike.${encodeURIComponent(cleanName)}&limit=1`, {
        headers: getHeaders(),
      });
      if (existingRes.ok) {
        const existingRows = await existingRes.json();
        if (Array.isArray(existingRows) && existingRows.length > 0) {
          return { success: true, data: existingRows[0] };
        }
      }

      const cleanCode = (code || cleanName.substring(0, 4)).toUpperCase().replace(/[^A-Z0-9]/g, '');
      const payload: Record<string, any> = {
        name: cleanName,
        code: cleanCode || 'DEPT',
        budget: extra?.budget !== undefined ? Number(extra.budget) : 0,
        head_id: extra?.headId || null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };

      const res = await fetch(`${DATABASE_REST_URL}/rest/v1/departments`, {
        method: 'POST',
        headers: {
          ...getHeaders(),
          'Prefer': 'return=representation',
        },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        // If conflict on code, generate a timestamped code
        const fallbackCode = `${cleanCode.substring(0, 2)}${Math.floor(10 + Math.random() * 90)}`;
        payload.code = fallbackCode;
        const retryRes = await fetch(`${DATABASE_REST_URL}/rest/v1/departments`, {
          method: 'POST',
          headers: {
            ...getHeaders(),
            'Prefer': 'return=representation',
          },
          body: JSON.stringify(payload),
        });
        if (!retryRes.ok) return { success: false };
        const retryData = await retryRes.json();
        return { success: true, data: Array.isArray(retryData) ? retryData[0] : retryData };
      }
      const data = await res.json();
      return { success: true, data: Array.isArray(data) ? data[0] : data };
    } catch (err) {
      console.warn('[DatabaseRest] insertDepartment error:', err);
      return { success: false };
    }
  },

  /**
   * Updates a department in Supabase table (by UUID or name)
   */
  async updateDepartment(
    idOrName: string,
    updates: string | { name?: string; code?: string; budget?: number; headId?: string | null },
    oldName?: string
  ): Promise<boolean> {
    try {
      const clean = (idOrName || '').trim();
      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(clean);
      const filter = isUuid
        ? `id=eq.${clean}`
        : `name=ilike.${encodeURIComponent((oldName || clean).trim())}`;

      const patchBody: Record<string, any> = {
        updated_at: new Date().toISOString(),
      };
      if (typeof updates === 'string') {
        patchBody.name = updates.trim();
      } else {
        if (updates.name !== undefined) patchBody.name = updates.name.trim();
        if (updates.code !== undefined) patchBody.code = updates.code.trim().toUpperCase();
        if (updates.budget !== undefined) patchBody.budget = Number(updates.budget) || 0;
        if (updates.headId !== undefined) patchBody.head_id = updates.headId || null;
      }

      const res = await fetch(`${DATABASE_REST_URL}/rest/v1/departments?${filter}`, {
        method: 'PATCH',
        headers: {
          ...getHeaders(),
          'Prefer': 'return=representation',
        },
        body: JSON.stringify(patchBody),
      });
      return res.ok;
    } catch (err) {
      console.warn('[DatabaseRest] updateDepartment error:', err);
      return false;
    }
  },

  /**
   * Removes a department from Supabase table
   */
  async deleteDepartment(nameOrId: string): Promise<boolean> {
    try {
      const clean = nameOrId.trim();
      if (!clean) return false;
      const filter = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(clean)
        ? `id=eq.${clean}`
        : `name=ilike.${encodeURIComponent(clean)}`;
      const res = await fetch(`${DATABASE_REST_URL}/rest/v1/departments?${filter}`, {
        method: 'DELETE',
        headers: getHeaders(),
      });
      return res.ok;
    } catch (err) {
      console.warn('[DatabaseRest] deleteDepartment error:', err);
      return false;
    }
  },

  /**
   * Fetches all enterprise tasks directly from VPS database
   */
  async getTasks(): Promise<any[]> {
    try {
      const res = await fetch(`${DATABASE_REST_URL}/rest/v1/enterprise_tasks?select=*&order=created_at.desc`, {
        headers: getHeaders(),
      });
      if (!res.ok) return [];
      const rows = await res.json();
      if (!Array.isArray(rows)) return [];
      return rows.map((r: any) => {
        const td = r.task_data && typeof r.task_data === 'object' ? r.task_data : {};
        const rawAssignedBy = td.assignedBy || r.assigned_by || td.createdBy || '';
        const cleanAssignedByName =
          td.assignedByName ||
          String(rawAssignedBy).replace(/\s*\([^)]*\)/g, '').trim();
        return {
          ...td,
          id: r.id || td.id,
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
    } catch (err) {
      console.warn('[DatabaseRest] getTasks error:', err);
      return [];
    }
  },

  /**
   * Upserts an enterprise task directly into VPS database
   */
  async saveTask(task: any): Promise<boolean> {
    try {
      if (!task || !task.id) return false;
      const cleanTask = {
        ...task,
        attachments: (task.attachments || []).map((a: any) => ({
          ...a,
          // Keep full file data up to ~5.5 MB base64 (~4 MB binary) and always keep http(s)/upload URLs
          fileUrl:
            a.fileUrl &&
            typeof a.fileUrl === 'string' &&
            a.fileUrl.startsWith('data:') &&
            a.fileUrl.length > 7500000
              ? '#'
              : a.fileUrl
        }))
      };

      const payload = {
        id: task.id,
        task_number: task.taskNumber || `TSK-${Date.now().toString().slice(-4)}`,
        title: task.title || 'Untitled Task',
        assigned_by: task.assignedBy || 'Admin',
        responsible_person_id: task.responsiblePersonId || null,
        responsible_person_name: task.responsiblePersonName || null,
        department: task.department || 'General',
        priority: task.priority || 'Medium',
        due_date: task.dueDate || null,
        overall_status: task.overallStatus || 'OPEN',
        overall_progress: Number(task.overallProgress) || 0,
        task_data: cleanTask,
        updated_at: new Date().toISOString()
      };

      const res = await fetch(`${DATABASE_REST_URL}/rest/v1/enterprise_tasks?on_conflict=id`, {
        method: 'POST',
        headers: {
          ...getHeaders(),
          'Prefer': 'resolution=merge-duplicates,return=representation',
        },
        body: JSON.stringify(payload),
      });
      return res.ok;
    } catch (err) {
      console.warn('[DatabaseRest] saveTask error:', err);
      return false;
    }
  },

  /**
   * Deletes an enterprise task from VPS database
   */
  async deleteTask(taskId: string): Promise<boolean> {
    try {
      const res = await fetch(`${DATABASE_REST_URL}/rest/v1/enterprise_tasks?id=eq.${encodeURIComponent(taskId)}`, {
        method: 'DELETE',
        headers: getHeaders(),
      });
      return res.ok;
    } catch (err) {
      console.warn('[DatabaseRest] deleteTask error:', err);
      return false;
    }
  },

  // --------------------------------------------------------------------------
  // SHIFTS
  // --------------------------------------------------------------------------
  async getShifts(companyId = 'company-a'): Promise<any[]> {
    try {
      const res = await fetch(`${DATABASE_REST_URL}/rest/v1/shifts?company_id=eq.${encodeURIComponent(companyId)}&select=*,assignments:shift_assignments(id,shift_id,employee_id,effective_from,effective_to,employee:employees(employee_id))&order=created_at.desc`, {
        headers: getHeaders(),
      });
      if (!res.ok) return [];
      return await res.json();
    } catch (err) {
      console.warn('[DatabaseRest] getShifts error:', err);
      return [];
    }
  },

  async insertShift(shift: {
    company_id?: string;
    shift_name: string;
    start_time: string;
    end_time: string;
    break_duration_mins?: number;
    working_hours?: number;
    grace_period_mins?: number;
    color?: string;
  }): Promise<{ success: boolean; data?: any; error?: any }> {
    try {
      const payload = {
        company_id: shift.company_id || 'company-a',
        shift_name: shift.shift_name,
        start_time: shift.start_time,
        end_time: shift.end_time,
        break_duration_mins: shift.break_duration_mins ?? 60,
        working_hours: shift.working_hours ?? 8.0,
        grace_period_mins: shift.grace_period_mins ?? 15,
        color: shift.color || '#0E7490',
      };
      const res = await fetch(`${DATABASE_REST_URL}/rest/v1/shifts`, {
        method: 'POST',
        headers: {
          ...getHeaders(),
          'Prefer': 'return=representation',
        },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const err = await res.text();
        return { success: false, error: err };
      }
      const data = await res.json();
      return { success: true, data: Array.isArray(data) ? data[0] : data };
    } catch (err: any) {
      return { success: false, error: err?.message || err };
    }
  },

  async updateShift(id: string, updates: Record<string, any>): Promise<boolean> {
    try {
      const dbPayload: Record<string, any> = {
        updated_at: new Date().toISOString()
      };
      if (updates.shiftName !== undefined || updates.name !== undefined || updates.shift_name !== undefined) {
        dbPayload.shift_name = updates.shiftName || updates.name || updates.shift_name;
      }
      if (updates.startTime !== undefined || updates.start_time !== undefined) {
        dbPayload.start_time = updates.startTime || updates.start_time;
      }
      if (updates.endTime !== undefined || updates.end_time !== undefined) {
        dbPayload.end_time = updates.endTime || updates.end_time;
      }
      if (updates.breakDurationMins !== undefined || updates.break_duration_mins !== undefined) {
        dbPayload.break_duration_mins = Number(updates.breakDurationMins ?? updates.break_duration_mins);
      }
      if (updates.workingHours !== undefined || updates.working_hours !== undefined) {
        dbPayload.working_hours = Number(updates.workingHours ?? updates.working_hours);
      }
      if (updates.gracePeriodMins !== undefined || updates.grace_period_mins !== undefined) {
        dbPayload.grace_period_mins = Number(updates.gracePeriodMins ?? updates.grace_period_mins);
      }
      if (updates.color !== undefined) {
        dbPayload.color = updates.color;
      }

      const res = await fetch(`${DATABASE_REST_URL}/rest/v1/shifts?id=eq.${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { ...getHeaders(), 'Prefer': 'return=representation' },
        body: JSON.stringify(dbPayload),
      });
      return res.ok;
    } catch (err) {
      console.warn('[DatabaseRest] updateShift error:', err);
      return false;
    }
  },

  async saveEmployeeShiftAssignment(employeeIdOrCode: string, shiftId: string, effectiveFrom: string): Promise<boolean> {
    try {
      if (!shiftId || !/^[0-9a-f-]{36}$/i.test(shiftId)) return false;
      const employeeUuid = await resolveEmployeeUuid(employeeIdOrCode);
      if (!employeeUuid) return false;
      const currentUserRaw = localStorage.getItem('vrm_hrms_current_user');
      let companyId = 'company-a';
      try {
        const currentUser = currentUserRaw ? JSON.parse(currentUserRaw) : null;
        companyId = currentUser?.company_id || currentUser?.companyId || companyId;
      } catch {}

      const effective = effectiveFrom.slice(0, 10);
      const previousDay = new Date(`${effective}T12:00:00`);
      previousDay.setDate(previousDay.getDate() - 1);
      const previousIso = `${previousDay.getFullYear()}-${String(previousDay.getMonth() + 1).padStart(2, '0')}-${String(previousDay.getDate()).padStart(2, '0')}`;

      const closeResponse = await fetch(
        `${DATABASE_REST_URL}/rest/v1/shift_assignments?employee_id=eq.${encodeURIComponent(employeeUuid)}&effective_from=lt.${encodeURIComponent(effective)}&or=(effective_to.is.null,effective_to.gte.${encodeURIComponent(effective)})`,
        {
          method: 'PATCH',
          headers: getHeaders(),
          body: JSON.stringify({ effective_to: previousIso, updated_at: new Date().toISOString() }),
        },
      );
      if (!closeResponse.ok) return false;

      const saveResponse = await fetch(`${DATABASE_REST_URL}/rest/v1/shift_assignments?on_conflict=employee_id,effective_from`, {
        method: 'POST',
        headers: { ...getHeaders(), Prefer: 'resolution=merge-duplicates,return=representation' },
        body: JSON.stringify({
          employee_id: employeeUuid,
          shift_id: shiftId,
          company_id: companyId,
          effective_from: effective,
          effective_to: null,
          updated_at: new Date().toISOString(),
        }),
      });
      if (saveResponse.ok && typeof window !== 'undefined') window.dispatchEvent(new Event('hrms:shift-assignments-changed'));
      return saveResponse.ok;
    } catch (error) {
      console.warn('[DatabaseRest] saveEmployeeShiftAssignment error:', error);
      return false;
    }
  },

  async deleteShift(id: string): Promise<boolean> {
    try {
      const res = await fetch(`${DATABASE_REST_URL}/rest/v1/shifts?id=eq.${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: getHeaders(),
      });
      return res.ok;
    } catch (err) {
      console.warn('[DatabaseRest] deleteShift error:', err);
      return false;
    }
  },

  // --------------------------------------------------------------------------
  // LEAVE REQUESTS
  // --------------------------------------------------------------------------
  async getLeaveRequests(): Promise<any[]> {
    try {
      // Using explicit foreign key constraint to avoid PostgREST HTTP 300 (PGRST201)
      let res = await fetch(`${DATABASE_REST_URL}/rest/v1/leave_requests?select=*,employee:employees!leave_requests_employee_id_fkey(employee_id,first_name,last_name,department_id)&order=created_at.desc`, {
        headers: getHeaders(),
      });
      if (!res.ok) {
        // Fallback without embed to guarantee records are retrieved
        res = await fetch(`${DATABASE_REST_URL}/rest/v1/leave_requests?select=*&order=created_at.desc`, {
          headers: getHeaders(),
        });
      }
      if (!res.ok) return [];
      return await res.json();
    } catch (err) {
      console.warn('[DatabaseRest] getLeaveRequests error:', err);
      return [];
    }
  },

  async insertLeaveRequest(req: {
    employee_id: string; // UUID from employees.id, or employee code resolved before insert
    leave_type: string;
    start_date: string;
    end_date: string;
    days_count: number;
    reason: string;
    status?: string;
    approved_by?: string;
    approved_at?: string;
    comment?: string;
  }): Promise<{ success: boolean; data?: any; error?: any }> {
    try {
      const reasonValidation = validateRequestReason(req.reason);
      if (!reasonValidation.valid) {
        return { success: false, error: reasonValidation.error };
      }

      const employeeUuid = await resolveEmployeeUuid(req.employee_id);
      if (!employeeUuid) {
        return { success: false, error: `Employee '${req.employee_id}' was not found in Supabase employees table.` };
      }

      // Map to PostgreSQL enum hr_leave_type.
      const rawType = (req.leave_type || '').toLowerCase();
      let normType = 'Casual Leave';
      if (rawType.includes('sick')) normType = 'Sick Leave';
      else if (rawType.includes('emergency')) normType = 'Emergency Leave';
      else if (rawType.includes('unpaid') || rawType.includes('loss') || rawType.includes('lop')) normType = 'Unpaid Leave';
      else if (rawType.includes('paid') || rawType.includes('earn') || rawType.includes('annual')) normType = 'Paid Leave';
      else if (rawType.includes('wfh') || rawType.includes('home')) normType = 'Work From Home';

      const validStatuses = ['Pending', 'Approved', 'Rejected'];
      const normStatus = validStatuses.includes(req.status || '') ? req.status : 'Pending';

      const payload: Record<string, any> = {
        employee_id: employeeUuid,
        leave_type: normType,
        start_date: req.start_date,
        end_date: req.end_date,
        days_count: Math.max(1, Math.round(req.days_count)),
        reason: reasonValidation.value,
        status: normStatus,
        applied_date: new Date().toISOString().split('T')[0],
      };
      if (normStatus === 'Approved') {
        if (req.approved_by) payload.approved_by = req.approved_by;
        payload.approved_at = req.approved_at || new Date().toISOString();
      }
      if (req.comment !== undefined) {
        payload.comment = req.comment;
      }

      const res = await fetch(`${DATABASE_REST_URL}/rest/v1/leave_requests`, {
        method: 'POST',
        headers: {
          ...getHeaders(),
          'Prefer': 'return=representation',
        },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const err = await res.text();
        return { success: false, error: err };
      }
      const data = await res.json();
      return { success: true, data: Array.isArray(data) ? data[0] : data };
    } catch (err: any) {
      return { success: false, error: err?.message || err };
    }
  },

  async updateLeaveRequestStatus(id: string, status: string, approvedBy?: string, comment?: string): Promise<boolean> {
    try {
      // Map to PostgreSQL enum hr_request_status: ['Pending', 'Approved', 'Rejected']
      let normStatus = 'Pending';
      if (status === 'Approved') normStatus = 'Approved';
      else if (status === 'Rejected' || status === 'Cancelled') normStatus = 'Rejected';

      const body: any = {
        status: normStatus,
        approved_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      if (approvedBy) body.approved_by = approvedBy;
      if (comment !== undefined) body.comment = comment;

      const res = await fetch(`${DATABASE_REST_URL}/rest/v1/leave_requests?id=eq.${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { ...getHeaders(), 'Prefer': 'return=representation' },
        body: JSON.stringify(body),
      });
      return res.ok;
    } catch (err) {
      console.warn('[DatabaseRest] updateLeaveRequestStatus error:', err);
      return false;
    }
  },

  async updateLeaveRequestDaysCount(id: string, daysCount: number): Promise<boolean> {
    try {
      const body: any = {
        days_count: Math.max(1, Math.round(daysCount)),
        updated_at: new Date().toISOString(),
      };
      const res = await fetch(`${DATABASE_REST_URL}/rest/v1/leave_requests?id=eq.${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { ...getHeaders(), 'Prefer': 'return=representation' },
        body: JSON.stringify(body),
      });
      return res.ok;
    } catch (err) {
      console.warn('[DatabaseRest] updateLeaveRequestDaysCount error:', err);
      return false;
    }
  },

  async updateLeaveRequest(
    id: string,
    updates: {
      leave_type?: string;
      start_date?: string;
      end_date?: string;
      days_count?: number;
      reason?: string;
      status?: string;
      approved_by?: string;
      approved_at?: string;
      comment?: string;
    }
  ): Promise<boolean> {
    try {
      const body: Record<string, any> = {
        updated_at: new Date().toISOString(),
      };
      if (updates.leave_type !== undefined) {
        const rawType = updates.leave_type.toLowerCase();
        let normType = 'Casual Leave';
        if (rawType.includes('sick')) normType = 'Sick Leave';
        else if (rawType.includes('emergency')) normType = 'Emergency Leave';
        else if (rawType.includes('unpaid') || rawType.includes('loss') || rawType.includes('lop')) normType = 'Unpaid Leave';
        else if (rawType.includes('paid') || rawType.includes('earn') || rawType.includes('annual')) normType = 'Paid Leave';
        else if (rawType.includes('wfh') || rawType.includes('home')) normType = 'Work From Home';
        body.leave_type = normType;
      }
      if (updates.start_date !== undefined) body.start_date = updates.start_date;
      if (updates.end_date !== undefined) body.end_date = updates.end_date;
      if (updates.days_count !== undefined) body.days_count = Math.max(1, Math.round(updates.days_count));
      if (updates.reason !== undefined) body.reason = updates.reason;
      if (updates.status !== undefined) body.status = updates.status;
      if (updates.approved_by !== undefined) body.approved_by = updates.approved_by;
      if (updates.approved_at !== undefined) body.approved_at = updates.approved_at;
      if (updates.comment !== undefined) body.comment = updates.comment;

      const res = await fetch(`${DATABASE_REST_URL}/rest/v1/leave_requests?id=eq.${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { ...getHeaders(), 'Prefer': 'return=representation' },
        body: JSON.stringify(body),
      });
      return res.ok;
    } catch (err) {
      console.warn('[DatabaseRest] updateLeaveRequest error:', err);
      return false;
    }
  },

  async deleteLeaveRequest(id: string): Promise<boolean> {
    try {
      const res = await fetch(`${DATABASE_REST_URL}/rest/v1/leave_requests?id=eq.${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: getHeaders(),
      });
      return res.ok;
    } catch (err) {
      console.warn('[DatabaseRest] deleteLeaveRequest error:', err);
      return false;
    }
  },



  // --------------------------------------------------------------------------
  // ATTENDANCE RECORDS
  // --------------------------------------------------------------------------
  async getAttendanceRecords(options?: { sinceDate?: string }): Promise<any[]> {
    try {
      const baseCols = 'id,employee_id,date,shift_id,shift_date,check_in,check_out,working_hours,status,late_status,method,in_geofence,face_verified,location_lat,location_lng,location_address,notes,created_at,updated_at';
      const v2Cols = `${baseCols},attendance_method_used,check_in_lat,check_in_lng,check_in_address,check_out_lat,check_out_lng,check_out_address,tracking_session_id`;
      const dateFilter = options?.sinceDate ? `&date=gte.${encodeURIComponent(options.sinceDate)}` : '';
      let res = await fetch(`${DATABASE_REST_URL}/rest/v1/attendance_records?select=${v2Cols},employees(employee_id,first_name,last_name)${dateFilter}&order=date.desc,check_in.desc.nullslast,updated_at.desc.nullslast`, {
        headers: getHeaders(),
      });
      if (!res.ok) {
        res = await fetch(`${DATABASE_REST_URL}/rest/v1/attendance_records?select=${baseCols},employees(employee_id,first_name,last_name)${dateFilter}&order=date.desc,check_in.desc.nullslast,updated_at.desc.nullslast`, {
          headers: getHeaders(),
        });
      }
      if (!res.ok) {
        res = await fetch(`${DATABASE_REST_URL}/rest/v1/attendance_records?select=${baseCols}${dateFilter}&order=date.desc,check_in.desc.nullslast,updated_at.desc.nullslast`, {
          headers: getHeaders(),
        });
      }
      if (!res.ok) {
        res = await fetch(`${DATABASE_REST_URL}/rest/v1/attendance_records?select=*${dateFilter}&order=date.desc`, {
          headers: getHeaders(),
        });
      }
      if (!res.ok) return [];
      return await res.json();
    } catch (err) {
      console.warn('[DatabaseRest] getAttendanceRecords error:', err);
      return [];
    }
  },

  async getAttendancePhotosByIds(ids: string[]): Promise<Array<{ id: string; check_in_photo?: string | null; check_out_photo?: string | null }>> {
    try {
      const cleanIds = Array.from(new Set((ids || []).map((v) => String(v || '').trim()).filter(Boolean)));
      if (cleanIds.length === 0) return [];

      const resultById = new Map<string, AttendancePhotoRow>();
      const missingIds: string[] = [];

      for (const id of cleanIds) {
        const cached = attendancePhotoCache.get(id);
        if (cached) {
          // Refresh LRU recency
          attendancePhotoCache.delete(id);
          attendancePhotoCache.set(id, cached);
          resultById.set(id, cached);
        } else {
          missingIds.push(id);
        }
      }

      if (missingIds.length > 0) {
        // Deduplicate against any in-flight fetches for overlapping IDs
        const inFlightSet = new Map<string, Promise<AttendancePhotoRow>>();
        const fetchIds: string[] = [];
        for (const id of missingIds) {
          const pending = inFlightPhotoRequests.get(id);
          if (pending) {
            inFlightSet.set(id, pending);
          } else {
            fetchIds.push(id);
          }
        }

        if (fetchIds.length > 0) {
          const inList = fetchIds.map((id) => `"${id.replace(/"/g, '')}"`).join(',');
          const batchPromise = fetch(
            `${DATABASE_REST_URL}/rest/v1/attendance_records?select=id,check_in_photo,check_out_photo&id=in.(${encodeURIComponent(inList)})`,
            { headers: getHeaders() }
          )
            .then(async (res) => {
              if (!res.ok) return new Map<string, AttendancePhotoRow>();
              const rows = await res.json();
              const byId = new Map<string, AttendancePhotoRow>();
              if (Array.isArray(rows)) {
                for (const row of rows) {
                  if (!row?.id) continue;
                  const normalized: AttendancePhotoRow = {
                    ...row,
                    id: String(row.id),
                    check_in_photo: normalizeImageDataUri(row?.check_in_photo) || null,
                    check_out_photo: normalizeImageDataUri(row?.check_out_photo) || null,
                  };
                  byId.set(normalized.id, normalized);
                }
              }
              return byId;
            })
            .catch(() => new Map<string, AttendancePhotoRow>());

          for (const id of fetchIds) {
            const perIdPromise = batchPromise
              .then((byId) => {
                const entry = byId.get(id) || { id, check_in_photo: null, check_out_photo: null };
                setAttendancePhotoCache(id, entry);
                return entry;
              })
              .finally(() => {
                if (inFlightPhotoRequests.get(id) === perIdPromise) {
                  inFlightPhotoRequests.delete(id);
                }
              });
            inFlightPhotoRequests.set(id, perIdPromise);
            inFlightSet.set(id, perIdPromise);
          }
        }

        const resolvedRows = await Promise.all(inFlightSet.values());
        for (const entry of resolvedRows) {
          resultById.set(entry.id, entry);
        }
      }

      return cleanIds
        .map((id) => resultById.get(id))
        .filter((r): r is AttendancePhotoRow => Boolean(r));
    } catch {
      return [];
    }
  },

  async getAttendancePhotosByMonth(monthPrefix: string): Promise<Array<{ id: string; check_in_photo?: string | null; check_out_photo?: string | null }>> {
    try {
      const [yStr, mStr] = String(monthPrefix || '').split('-');
      const y = Number(yStr) || new Date().getFullYear();
      const m = Number(mStr) || (new Date().getMonth() + 1);
      const lastDay = new Date(y, m, 0).getDate();
      const startDate = `${y}-${String(m).padStart(2, '0')}-01`;
      const endDate = `${y}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
      const res = await fetch(
        `${DATABASE_REST_URL}/rest/v1/attendance_records?select=id,check_in_photo,check_out_photo&date=gte.${startDate}&date=lte.${endDate}`,
        { headers: getHeaders() }
      );
      if (!res.ok) return [];
      const rows = await res.json();
      if (!Array.isArray(rows)) return [];
      return rows.map((row: any) => ({
        ...row,
        check_in_photo: normalizeImageDataUri(row?.check_in_photo) || null,
        check_out_photo: normalizeImageDataUri(row?.check_out_photo) || null,
      }));
    } catch {
      return [];
    }
  },

  async insertAttendanceRecord(record: {
    employee_id: string; // UUID of employee
    date: string;
    check_in?: string | null;
    check_out?: string | null;
    working_hours?: number;
    ot_hours?: number;
    status?: string;
    late_status?: string;
    method?: string;
    in_geofence?: boolean;
    location_lat?: number;
    location_lng?: number;
    location_address?: string;
    shift_id?: string;
    shift_date?: string;
    check_in_photo?: string | null;
    check_out_photo?: string | null;
  }): Promise<{ success: boolean; data?: any; error?: any }> {
    try {
      const employeeUuid = await resolveEmployeeUuid(record.employee_id);
      if (!employeeUuid) {
        return { success: false, error: `Employee '${record.employee_id}' was not found in employees table.` };
      }

      // Map to PostgreSQL enum hr_attendance_status:
      // ['Present', 'Absent', 'Late', 'Half Day', 'Work From Home', 'On Leave', 'Holiday', 'Week Off', 'Missing Punch']
      let status = 'Present';
      const rawStatus = (record.status || '').toLowerCase().trim();
      if (rawStatus === 'mu' || rawStatus.includes('missing punch') || rawStatus.includes('missed punch')) status = 'Missing Punch';
      else if (rawStatus.includes('absent') || rawStatus.includes('unpaid')) status = 'Absent';
      else if (rawStatus === 'late') status = 'Late';
      else if (rawStatus.includes('half')) status = 'Half Day';
      else if (rawStatus.includes('home') || rawStatus.includes('wfh')) status = 'Work From Home';
      else if (rawStatus === 'holiday') status = 'Holiday';
      else if (rawStatus.includes('week off') || rawStatus === 'weekoff') status = 'Week Off';
      else if (rawStatus.includes('leave')) status = 'On Leave';

      const payload = {
        employee_id: employeeUuid,
        date: record.date,
        check_in: record.check_in || null,
        check_out: record.check_out || null,
        working_hours: record.working_hours ?? 0,
        status,
        late_status: record.late_status || 'On Time',
        method: record.method || 'Face Scan',
        in_geofence: record.in_geofence ?? true,
        face_verified: record.method === 'Face Scan',
        location_lat: record.location_lat || 13.0827,
        location_lng: record.location_lng || 80.2707,
        location_address: record.location_address || 'Plant HQ',
        shift_id: (record.shift_id && record.shift_id.length === 36) ? record.shift_id : null,
        shift_date: record.shift_date || record.date,
        check_in_photo: normalizeImageDataUri(record.check_in_photo) || null,
        check_out_photo: normalizeImageDataUri(record.check_out_photo) || null,
      };

      const res = await fetch(`${DATABASE_REST_URL}/rest/v1/attendance_records`, {
        method: 'POST',
        headers: {
          ...getHeaders(),
          'Prefer': 'return=representation',
        },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const err = await res.text();
        return { success: false, error: err };
      }
      const data = await res.json();
      return { success: true, data: Array.isArray(data) ? data[0] : data };
    } catch (err: any) {
      return { success: false, error: err?.message || err };
    }
  },

  async updateAttendanceRecord(id: string, updates: Record<string, any>): Promise<boolean> {
    try {
      const res = await fetch(`${DATABASE_REST_URL}/rest/v1/attendance_records?id=eq.${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { ...getHeaders(), 'Prefer': 'return=representation' },
        body: JSON.stringify({ ...updates, updated_at: new Date().toISOString() }),
      });
      return res.ok;
    } catch (err) {
      console.warn('[DatabaseRest] updateAttendanceRecord error:', err);
      return false;
    }
  },

  async upsertAttendanceRecord(record: {
    employee_id: string;
    date: string;
    check_in?: string | null;
    check_out?: string | null;
    working_hours?: number;
    ot_hours?: number;
    status?: string;
    late_status?: string;
    method?: string;
    shift_date?: string;
    check_in_photo?: string | null;
    check_out_photo?: string | null;
  }): Promise<{ success: boolean; data?: any; error?: string }> {
    try {
      const employeeUuid = await resolveEmployeeUuid(record.employee_id);
      if (!employeeUuid) {
        return { success: false, error: `Employee '${record.employee_id}' was not found in employees table.` };
      }

      let status = 'Present';
      const rawStatus = (record.status || '').toLowerCase().trim();
      if (rawStatus === 'mu' || rawStatus.includes('missing punch') || rawStatus.includes('missed punch')) status = 'Missing Punch';
      else if (rawStatus.includes('absent') || rawStatus.includes('unpaid')) status = 'Absent';
      else if (rawStatus === 'late') status = 'Late';
      else if (rawStatus.includes('half')) status = 'Half Day';
      else if (rawStatus.includes('home') || rawStatus.includes('wfh')) status = 'Work From Home';
      else if (rawStatus === 'holiday') status = 'Holiday';
      else if (rawStatus.includes('week off') || rawStatus === 'weekoff') status = 'Week Off';
      else if (rawStatus.includes('leave')) status = 'On Leave';

      const payload: Record<string, any> = {
        employee_id: employeeUuid,
        date: record.date,
        status,
        late_status: record.late_status || 'On Time',
        method: record.method || 'Manual Punch',
        shift_date: record.shift_date || record.date,
        updated_at: new Date().toISOString()
      };

      if (record.check_in !== undefined) payload.check_in = record.check_in;
      if (record.check_out !== undefined) payload.check_out = record.check_out;
      if (record.working_hours !== undefined) payload.working_hours = record.working_hours;
      if (record.ot_hours !== undefined) payload.ot_hours = record.ot_hours;
      if (record.check_in_photo !== undefined) payload.check_in_photo = normalizeImageDataUri(record.check_in_photo) || null;
      if (record.check_out_photo !== undefined) payload.check_out_photo = normalizeImageDataUri(record.check_out_photo) || null;

      // 1. Try to PATCH existing record by employee_id + (date OR shift_date)
      const patchRes = await fetch(
        `${DATABASE_REST_URL}/rest/v1/attendance_records?employee_id=eq.${encodeURIComponent(employeeUuid)}&or=(date.eq.${encodeURIComponent(record.date)},shift_date.eq.${encodeURIComponent(record.date)})`,
        {
          method: 'PATCH',
          headers: { ...getHeaders(), 'Prefer': 'return=representation' },
          body: JSON.stringify(payload),
        }
      );

      if (patchRes.ok) {
        const patchData = await patchRes.json().catch(() => []);
        if (Array.isArray(patchData) && patchData.length > 0) {
          return { success: true, data: patchData[0] };
        }
      }

      // 2. If no record was patched, INSERT new record
      const insertRes = await fetch(`${DATABASE_REST_URL}/rest/v1/attendance_records`, {
        method: 'POST',
        headers: { ...getHeaders(), 'Prefer': 'return=representation' },
        body: JSON.stringify(payload),
      });

      if (!insertRes.ok) {
        const err = await insertRes.text();
        return { success: false, error: err };
      }
      const insertData = await insertRes.json().catch(() => null);
      return { success: true, data: Array.isArray(insertData) ? insertData[0] : insertData };
    } catch (err: any) {
      console.warn('[DatabaseRest] upsertAttendanceRecord error:', err);
      return { success: false, error: err?.message || err };
    }
  },

  async insertFaceLog(log: {
    employee_id: string;
    timestamp: string;
    type: string;
    status: string;
    photo_url?: string;
    confidence_score?: number;
  }): Promise<boolean> {
    try {
      const employeeUuid = await resolveEmployeeUuid(log.employee_id);
      if (!employeeUuid) return false;
      const res = await fetch(`${DATABASE_REST_URL}/rest/v1/face_logs`, {
        method: 'POST',
        headers: { ...getHeaders(), 'Prefer': 'return=minimal' },
        body: JSON.stringify({
          employee_id: employeeUuid,
          timestamp: log.timestamp,
          type: log.type,
          status: log.status,
          photo_url: log.photo_url || null,
          confidence_score: log.confidence_score ?? 98.5
        })
      });
      return res.ok;
    } catch (e) {
      console.warn('[DatabaseRest] insertFaceLog error:', e);
      return false;
    }
  },

  // --------------------------------------------------------------------------
  // ASSETS
  // --------------------------------------------------------------------------
  async getAssets(): Promise<any[]> {
    try {
      const res = await fetch(`${DATABASE_REST_URL}/rest/v1/assets?select=*&order=created_at.desc`, {
        headers: getHeaders(),
      });
      if (!res.ok) return [];
      return await res.json();
    } catch (err) {
      console.warn('[DatabaseRest] getAssets error:', err);
      return [];
    }
  },

  async insertAsset(asset: {
    asset_tag: string;
    name: string;
    category: string;
    serial_number?: string;
    purchase_date?: string;
    purchase_cost?: number;
    warranty_expiry?: string;
    status?: string;
    condition?: string;
    ownership?: string;
    assigned_employee_id?: string;
    notes?: string;
  }): Promise<{ success: boolean; data?: any; error?: any }> {
    try {
      // Map to PostgreSQL enum hr_asset_status: ['Assigned', 'Available', 'Under Maintenance', 'Retired']
      let normStatus = 'Available';
      const rawStatus = (asset.status || '').toLowerCase();
      if (rawStatus.includes('assign') || rawStatus.includes('use') || rawStatus.includes('in use')) normStatus = 'Assigned';
      else if (rawStatus.includes('maint')) normStatus = 'Under Maintenance';
      else if (rawStatus.includes('retir')) normStatus = 'Retired';

      // Map to PostgreSQL enum hr_asset_condition: ['New', 'Good', 'Fair', 'Needs Repair']
      let normCondition = 'Good';
      const rawCondition = (asset.condition || '').toLowerCase();
      if (rawCondition.includes('new')) normCondition = 'New';
      else if (rawCondition.includes('fair')) normCondition = 'Fair';
      else if (rawCondition.includes('repair') || rawCondition.includes('poor') || rawCondition.includes('damag')) normCondition = 'Needs Repair';

      let assignedUuid: string | null = null;
      if (asset.assigned_employee_id) {
        assignedUuid = (await resolveEmployeeUuid(asset.assigned_employee_id)) || null;
      }

      const payload = {
        asset_tag: asset.asset_tag,
        name: asset.name,
        category: asset.category || 'IT Equipment',
        serial_number: asset.serial_number ? asset.serial_number.trim() : null,
        purchase_date: asset.purchase_date && asset.purchase_date.trim() ? asset.purchase_date.trim() : null,
        purchase_cost: Number(asset.purchase_cost) || 0,
        warranty_expiry: asset.warranty_expiry && asset.warranty_expiry.trim() ? asset.warranty_expiry.trim() : null,
        status: normStatus,
        condition: normCondition,
        ownership: (asset.ownership && String(asset.ownership).toLowerCase().includes("rent")) ? "Rental" : "Owned",
        assigned_employee_id: assignedUuid,
        notes: asset.notes ? asset.notes.trim() : null,
      };

      const res = await fetch(`${DATABASE_REST_URL}/rest/v1/assets`, {
        method: 'POST',
        headers: { ...getHeaders(), 'Prefer': 'return=representation' },
        body: JSON.stringify(payload),
      });

      if (!res.ok) return { success: false, error: await res.text() };
      const data = await res.json();
      return { success: true, data: Array.isArray(data) ? data[0] : data };
    } catch (err: any) {
      return { success: false, error: err?.message || err };
    }
  },

  async updateAsset(id: string, updates: Record<string, any>): Promise<boolean> {
    return (await this.updateAssetReturning(id, updates)) !== null;
  },

  /**
   * PATCHes ONLY the columns present in `updates` and returns the authoritative row PostgreSQL
   * stored (or null on failure).
   *
   * ROOT CAUSE FIX (asset serial number disappearing after assignment): the previous version
   * converted every nullable column that was *missing* from the payload (`undefined`) into `null`.
   * An assignment sends only { assigned_employee_id, status, assigned_date }, so every assignment
   * PATCH also wrote serial_number = NULL, purchase_date = NULL, warranty_expiry = NULL,
   * notes = NULL and assigned_department_id = NULL. Now only keys the caller explicitly
   * provides are written; an explicit '' still becomes NULL.
   */
  async updateAssetReturning(id: string, updates: Record<string, any>): Promise<any | null> {
    try {
      const payload: Record<string, any> = { ...buildAssetPatchPayload(updates), updated_at: new Date().toISOString() };

      if (payload.assigned_employee_id) {
        payload.assigned_employee_id = (await resolveEmployeeUuid(payload.assigned_employee_id)) || null;
      }

      // Normalize status to PostgreSQL hr_asset_status enum: ['Assigned', 'Available', 'Under Maintenance', 'Retired']
      if (payload.status) {
        const s = String(payload.status).toLowerCase();
        if (s.includes('assign') || s.includes('in use') || s.includes('use')) payload.status = 'Assigned';
        else if (s.includes('maint')) payload.status = 'Under Maintenance';
        else if (s.includes('retir')) payload.status = 'Retired';
        else payload.status = 'Available';
      }

      // Normalize condition to PostgreSQL hr_asset_condition enum: ['New', 'Good', 'Fair', 'Needs Repair']
      if (payload.ownership) {
        payload.ownership = String(payload.ownership).toLowerCase().includes("rent") ? "Rental" : "Owned";
      }

      if (payload.condition) {
        const c = String(payload.condition).toLowerCase();
        if (c.includes('new')) payload.condition = 'New';
        else if (c.includes('fair')) payload.condition = 'Fair';
        else if (c.includes('repair') || c.includes('poor') || c.includes('damag')) payload.condition = 'Needs Repair';
        else payload.condition = 'Good';
      }

      const res = await fetch(`${DATABASE_REST_URL}/rest/v1/assets?id=eq.${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { ...getHeaders(), 'Prefer': 'return=representation' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        console.warn('[DatabaseRest] updateAsset failed:', res.status, await res.text().catch(() => ''));
        return null;
      }
      const data = await res.json().catch(() => null);
      const row = Array.isArray(data) ? data[0] : data;
      return row && row.id ? row : null; // zero rows matched => not persisted
    } catch (err) {
      console.warn('[DatabaseRest] updateAsset error:', err);
      return null;
    }
  },

  async deleteAsset(id: string): Promise<boolean> {
    try {
      const res = await fetch(`${DATABASE_REST_URL}/rest/v1/assets?id=eq.${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: getHeaders(),
      });
      return res.ok;
    } catch (err) {
      console.warn('[DatabaseRest] deleteAsset error:', err);
      return false;
    }
  },

  // --------------------------------------------------------------------------
  // EXPENSES
  // --------------------------------------------------------------------------
  async getExpenses(options?: { includeReceipts?: boolean }): Promise<any[]> {
    try {
      // Omit multi-MB inline receipt_url / payment_proof_path blobs on list queries by default
      const cols = options?.includeReceipts
        ? '*'
        : 'id,employee_id,category,amount,date,description,status,approved_by,approved_by_name,approved_by_role,approved_at,disbursed_amount,payment_mode,transaction_ref,disbursement_remarks,disbursed_by_name,disbursed_at,created_at,updated_at';
      const res = await fetch(`${DATABASE_REST_URL}/rest/v1/expenses?select=${cols},employee:employees(employee_id,first_name,last_name)&order=date.desc`, {
        headers: getHeaders(),
      });
      if (!res.ok) return [];
      return await res.json();
    } catch (err) {
      console.warn('[DatabaseRest] getExpenses error:', err);
      return [];
    }
  },

  async insertExpense(expense: {
    employee_id: string; // UUID from employees.id, or employee code resolved before insert
    category: string;
    amount: number;
    date: string;
    description?: string;
    receipt_url?: string;
    status?: string;
  }): Promise<{ success: boolean; data?: any; error?: any }> {
    try {
      const employeeUuid = await resolveEmployeeUuid(expense.employee_id);
      if (!employeeUuid) {
        return { success: false, error: `Employee '${expense.employee_id}' was not found in Supabase employees table.` };
      }

      // Map to PostgreSQL enum hr_expense_status: ['Pending Manager', 'Pending Finance', 'Approved', 'Rejected', 'Reimbursed']
      let normStatus = 'Pending Manager';
      const rawStatus = (expense.status || '').toLowerCase();
      if (rawStatus.includes('approv')) normStatus = 'Approved';
      else if (rawStatus.includes('reject')) normStatus = 'Rejected';
      else if (rawStatus.includes('reimburs')) normStatus = 'Reimbursed';
      else if (rawStatus.includes('finance')) normStatus = 'Pending Finance';

      const payload = {
        employee_id: employeeUuid,
        category: expense.category || 'Travel',
        amount: Number(expense.amount) || 0,
        date: expense.date,
        description: expense.description || '',
        receipt_url: expense.receipt_url || null,
        status: normStatus,
      };

      const res = await fetch(`${DATABASE_REST_URL}/rest/v1/expenses`, {
        method: 'POST',
        headers: { ...getHeaders(), 'Prefer': 'return=representation' },
        body: JSON.stringify(payload),
      });

      if (!res.ok) return { success: false, error: await res.text() };
      const data = await res.json();
      return { success: true, data: Array.isArray(data) ? data[0] : data };
    } catch (err: any) {
      return { success: false, error: err?.message || err };
    }
  },

  async updateExpenseStatus(id: string, status: string, approvedBy?: string): Promise<boolean> {
    try {
      let normStatus = 'Pending Manager';
      const rawStatus = (status || '').toLowerCase();
      if (rawStatus.includes('approv')) normStatus = 'Approved';
      else if (rawStatus.includes('reject')) normStatus = 'Rejected';
      else if (rawStatus.includes('reimburs')) normStatus = 'Reimbursed';
      else if (rawStatus.includes('finance')) normStatus = 'Pending Finance';

      const body: any = {
        status: normStatus,
        updated_at: new Date().toISOString(),
      };
      if (approvedBy && approvedBy.length === 36) body.approved_by = approvedBy;

      const res = await fetch(`${DATABASE_REST_URL}/rest/v1/expenses?id=eq.${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { ...getHeaders(), 'Prefer': 'return=representation' },
        body: JSON.stringify(body),
      });
      return res.ok;
    } catch (err) {
      console.warn('[DatabaseRest] updateExpenseStatus error:', err);
      return false;
    }
  },

  async deleteExpense(id: string): Promise<boolean> {
    try {
      const res = await fetch(`${DATABASE_REST_URL}/rest/v1/expenses?id=eq.${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: getHeaders(),
      });
      return res.ok;
    } catch (err) {
      console.warn('[DatabaseRest] deleteExpense error:', err);
      return false;
    }
  },

  // --------------------------------------------------------------------------
  // RECRUITMENT: JOB OPENINGS & CANDIDATES
  // --------------------------------------------------------------------------
  async getJobOpenings(): Promise<any[]> {
    try {
      const res = await fetch(`${DATABASE_REST_URL}/rest/v1/job_openings?select=*&order=posted_date.desc`, {
        headers: getHeaders(),
      });
      if (!res.ok) return [];
      return await res.json();
    } catch (err) {
      console.warn('[DatabaseRest] getJobOpenings error:', err);
      return [];
    }
  },

  async insertJobOpening(job: {
    title: string;
    department_id?: string;
    location?: string;
    type?: string;
    positions?: number;
    status?: string;
    posted_date?: string;
    salary_range?: string;
    description?: string;
  }): Promise<{ success: boolean; data?: any; error?: any }> {
    try {
      // Pick first department if department_id is missing or invalid
      let deptId = job.department_id;
      if (!deptId || deptId.length !== 36) {
        const depts = await this.getDepartments();
        deptId = depts[0]?.id;
      }
      if (!deptId) return { success: false, error: 'No valid department found' };

      const payload = {
        title: job.title,
        department_id: deptId,
        location: job.location || 'Headquarters',
        type: job.type || 'Full-Time',
        positions: Number(job.positions) || 1,
        status: job.status || 'Active',
        posted_date: job.posted_date || new Date().toISOString().split('T')[0],
        salary_range: job.salary_range || null,
        description: job.description || '',
      };

      const res = await fetch(`${DATABASE_REST_URL}/rest/v1/job_openings`, {
        method: 'POST',
        headers: { ...getHeaders(), 'Prefer': 'return=representation' },
        body: JSON.stringify(payload),
      });

      if (!res.ok) return { success: false, error: await res.text() };
      const data = await res.json();
      return { success: true, data: Array.isArray(data) ? data[0] : data };
    } catch (err: any) {
      return { success: false, error: err?.message || err };
    }
  },

  async updateJobOpening(id: string, updates: Record<string, any>): Promise<boolean> {
    try {
      const res = await fetch(`${DATABASE_REST_URL}/rest/v1/job_openings?id=eq.${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { ...getHeaders(), 'Prefer': 'return=representation' },
        body: JSON.stringify({ ...updates, updated_at: new Date().toISOString() }),
      });
      return res.ok;
    } catch (err) {
      console.warn('[DatabaseRest] updateJobOpening error:', err);
      return false;
    }
  },

  async deleteJobOpening(id: string): Promise<boolean> {
    try {
      const res = await fetch(`${DATABASE_REST_URL}/rest/v1/job_openings?id=eq.${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: getHeaders(),
      });
      return res.ok;
    } catch (err) {
      console.warn('[DatabaseRest] deleteJobOpening error:', err);
      return false;
    }
  },

  async getCandidates(): Promise<any[]> {
    try {
      const res = await fetch(`${DATABASE_REST_URL}/rest/v1/candidates?select=*&order=applied_date.desc`, {
        headers: getHeaders(),
      });
      if (!res.ok) return [];
      return await res.json();
    } catch (err) {
      console.warn('[DatabaseRest] getCandidates error:', err);
      return [];
    }
  },

  async insertCandidate(cand: {
    job_id?: string;
    name: string;
    email: string;
    phone?: string;
    stage?: string;
    applied_date?: string;
    referrer_name?: string;
    resume_url?: string;
    rating?: number;
    notes?: string;
  }): Promise<{ success: boolean; data?: any; error?: any }> {
    try {
      let jobId = cand.job_id;
      if (!jobId || jobId.length !== 36) {
        const jobs = await this.getJobOpenings();
        jobId = jobs[0]?.id;
      }
      if (!jobId) return { success: false, error: 'No job opening found' };

      const payload = {
        job_id: jobId,
        name: cand.name,
        email: cand.email,
        phone: cand.phone || null,
        stage: cand.stage || 'Applied',
        applied_date: cand.applied_date || new Date().toISOString().split('T')[0],
        referrer_name: cand.referrer_name || null,
        resume_url: cand.resume_url || null,
        rating: Number(cand.rating) || 4.0,
        notes: cand.notes || null,
      };

      const res = await fetch(`${DATABASE_REST_URL}/rest/v1/candidates`, {
        method: 'POST',
        headers: { ...getHeaders(), 'Prefer': 'return=representation' },
        body: JSON.stringify(payload),
      });

      if (!res.ok) return { success: false, error: await res.text() };
      const data = await res.json();
      return { success: true, data: Array.isArray(data) ? data[0] : data };
    } catch (err: any) {
      return { success: false, error: err?.message || err };
    }
  },

  async updateCandidateStage(id: string, stage: string): Promise<boolean> {
    try {
      const res = await fetch(`${DATABASE_REST_URL}/rest/v1/candidates?id=eq.${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { ...getHeaders(), 'Prefer': 'return=representation' },
        body: JSON.stringify({ stage, updated_at: new Date().toISOString() }),
      });
      return res.ok;
    } catch (err) {
      console.warn('[DatabaseRest] updateCandidateStage error:', err);
      return false;
    }
  },

  async deleteCandidate(id: string): Promise<boolean> {
    try {
      const res = await fetch(`${DATABASE_REST_URL}/rest/v1/candidates?id=eq.${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: getHeaders(),
      });
      return res.ok;
    } catch (err) {
      console.warn('[DatabaseRest] deleteCandidate error:', err);
      return false;
    }
  },

  // --------------------------------------------------------------------------
  // DESIGNATIONS
  // --------------------------------------------------------------------------
  async getDesignations(): Promise<any[]> {
    try {
      const res = await fetch(`${DATABASE_REST_URL}/rest/v1/designations?select=*&order=title.asc`, {
        headers: getHeaders(),
      });
      if (!res.ok) return [];
      return await res.json();
    } catch (err) {
      console.warn('[DatabaseRest] getDesignations error:', err);
      return [];
    }
  },

  async insertDesignation(title: string, departmentId?: string, level?: string): Promise<{ success: boolean; data?: any }> {
    try {
      let deptId = departmentId;
      if (!deptId || deptId.length !== 36) {
        const depts = await this.getDepartments();
        deptId = depts[0]?.id;
      }
      if (!deptId) return { success: false };

      const res = await fetch(`${DATABASE_REST_URL}/rest/v1/designations`, {
        method: 'POST',
        headers: { ...getHeaders(), 'Prefer': 'return=representation' },
        body: JSON.stringify({
          title: title.trim(),
          department_id: deptId,
          level: level || 'Mid-Level',
        }),
      });
      if (!res.ok) return { success: false };
      const data = await res.json();
      return { success: true, data: Array.isArray(data) ? data[0] : data };
    } catch (err) {
      console.warn('[DatabaseRest] insertDesignation error:', err);
      return { success: false };
    }
  },

  async updateDesignation(
    idOrTitle: string,
    updates: { title?: string; level?: string; departmentId?: string },
    oldTitle?: string
  ): Promise<boolean> {
    try {
      const clean = (idOrTitle || '').trim();
      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(clean);
      const filter = isUuid
        ? `id=eq.${clean}`
        : `title=ilike.${encodeURIComponent((oldTitle || clean).trim())}`;

      const patchBody: Record<string, any> = {
        updated_at: new Date().toISOString(),
      };
      if (updates.title) patchBody.title = updates.title.trim();
      if (updates.level) patchBody.level = updates.level;
      if (updates.departmentId) patchBody.department_id = updates.departmentId;

      const res = await fetch(`${DATABASE_REST_URL}/rest/v1/designations?${filter}`, {
        method: 'PATCH',
        headers: { ...getHeaders(), 'Prefer': 'return=representation' },
        body: JSON.stringify(patchBody),
      });
      return res.ok;
    } catch (err) {
      console.warn('[DatabaseRest] updateDesignation error:', err);
      return false;
    }
  },

  async deleteDesignation(id: string): Promise<boolean> {
    try {
      const res = await fetch(`${DATABASE_REST_URL}/rest/v1/designations?id=eq.${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: getHeaders(),
      });
      return res.ok;
    } catch (err) {
      console.warn('[DatabaseRest] deleteDesignation error:', err);
      return false;
    }
  },

  // --------------------------------------------------------------------------
  // PAYROLL RECORDS
  // --------------------------------------------------------------------------
  async getPayrollRecords(): Promise<any[]> {
    try {
      const res = await fetch(`${DATABASE_REST_URL}/rest/v1/payroll_records?select=*,employee:employees(employee_id,first_name,last_name,department_id,designation)&order=payroll_month.desc`, {
        headers: getHeaders(),
      });
      if (!res.ok) return [];
      return await res.json();
    } catch (err) {
      console.warn('[DatabaseRest] getPayrollRecords error:', err);
      return [];
    }
  },

  async insertPayrollRecord(record: {
    employee_id: string; // UUID from employees.id
    payroll_month: string;
    basic_salary: number;
    allowances?: number;
    bonus?: number;
    tax_deduction?: number;
    leave_deduction?: number;
    working_days?: number;
    present_days?: number;
    paid_leaves?: number;
    unpaid_leaves?: number;
    net_salary: number;
    status?: string;
  }): Promise<{ success: boolean; data?: any; error?: any }> {
    try {
      const employeeUuid = await resolveEmployeeUuid(record.employee_id);
      if (!employeeUuid) {
        return { success: false, error: `Employee '${record.employee_id}' was not found in employees table.` };
      }

      // Map to PostgreSQL enum hr_payroll_status: ['Pending', 'Verified', 'Processed', 'Paid']
      let normStatus = 'Processed';
      const rawStatus = (record.status || '').toLowerCase();
      if (rawStatus.includes('paid')) normStatus = 'Paid';
      else if (rawStatus.includes('verif')) normStatus = 'Verified';
      else if (rawStatus.includes('draft') || rawStatus.includes('pend') || rawStatus.includes('hold')) normStatus = 'Pending';

      const toFiniteNumber = (val: unknown, fallback: number): number => {
        if (val === undefined || val === null || val === '') return fallback;
        const n = Number(val);
        return Number.isFinite(n) ? n : fallback;
      };

      const payload = {
        employee_id: employeeUuid,
        payroll_month: record.payroll_month,
        basic_salary: toFiniteNumber(record.basic_salary, 0),
        allowances: toFiniteNumber(record.allowances, 0),
        bonus: toFiniteNumber(record.bonus, 0),
        tax_deduction: toFiniteNumber(record.tax_deduction, 0),
        leave_deduction: toFiniteNumber(record.leave_deduction, 0),
        working_days: toFiniteNumber(record.working_days, 0),
        present_days: toFiniteNumber(record.present_days, 0),
        paid_leaves: toFiniteNumber(record.paid_leaves, 0),
        unpaid_leaves: toFiniteNumber(record.unpaid_leaves, 0),
        net_salary: toFiniteNumber(record.net_salary, 0),
        status: normStatus,
      };

      let res = await fetch(`${DATABASE_REST_URL}/rest/v1/payroll_records?on_conflict=employee_id,payroll_month`, {
        method: 'POST',
        headers: { ...getHeaders(), 'Prefer': 'resolution=merge-duplicates,return=representation' },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const errText = await res.text();
        // Graceful fallback if an unmigrated database still defines day columns as INTEGER
        if (/invalid input syntax for type integer/i.test(errText)) {
          console.warn('[DatabaseRest] Retrying payroll_records upsert with integer-rounded days:', errText);
          res = await fetch(`${DATABASE_REST_URL}/rest/v1/payroll_records?on_conflict=employee_id,payroll_month`, {
            method: 'POST',
            headers: { ...getHeaders(), 'Prefer': 'resolution=merge-duplicates,return=representation' },
            body: JSON.stringify({
              ...payload,
              working_days: Math.round(payload.working_days),
              present_days: Math.round(payload.present_days),
              paid_leaves: Math.round(payload.paid_leaves),
              unpaid_leaves: Math.round(payload.unpaid_leaves),
            }),
          });
          if (!res.ok) return { success: false, error: await res.text() };
        } else {
          return { success: false, error: errText };
        }
      }
      const data = await res.json();
      return { success: true, data: Array.isArray(data) ? data[0] : data };
    } catch (err: any) {
      return { success: false, error: err?.message || err };
    }
  },
};


