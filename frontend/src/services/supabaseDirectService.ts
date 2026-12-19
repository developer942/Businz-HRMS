// Businz Enterprise HRMS - Authenticated Tenant-Scoped Workspace API Service
// Migrated off legacy unauthenticated PostgREST (/rest/v1/) to authenticated /api/v1/workspace/* endpoints.

import { API_BASE_URL } from '../config/api';
import { authService } from './authService';
import { validateRequestReason } from '../utils/requestValidation';
import { normalizeImageDataUri } from '../utils/imageUtils';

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

const workspaceFetch = async (path: string, init: RequestInit = {}): Promise<Response> => {
  if (Date.now() < restOfflineUntil) {
    return new Response(JSON.stringify({ success: false, data: [] }), {
      status: 503,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  try {
    const url = `${API_BASE_URL}/workspace${path}`;
    const res = await authService.authFetch(url, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...(init.headers || {}),
      },
    });
    const ct = res.headers.get('content-type') || '';
    if (ct.includes('text/html')) {
      restOfflineUntil = Date.now() + 60000;
      return new Response(JSON.stringify({ success: false, data: [] }), {
        status: 503,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return res;
  } catch {
    restOfflineUntil = Date.now() + 30000;
    return new Response(JSON.stringify({ success: false, data: [] }), {
      status: 503,
      headers: { 'Content-Type': 'application/json' },
    });
  }
};

const readJsonData = async <T = any>(res: Response, fallback: T): Promise<T> => {
  try {
    const body = await res.json();
    if (body && typeof body === 'object' && 'data' in body) {
      return (body.data ?? fallback) as T;
    }
    return (body ?? fallback) as T;
  } catch {
    return fallback;
  }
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
    return Date.now() >= restOfflineUntil && Boolean(authService.getToken());
  },

  // --------------------------------------------------------------------------
  // EMPLOYEES
  // --------------------------------------------------------------------------
  async getEmployees(): Promise<any[]> {
    try {
      const res = await workspaceFetch('/employees');
      if (!res.ok) return [];
      const rows = await readJsonData<any[]>(res, []);
      return Array.isArray(rows) ? rows : [];
    } catch (err) {
      console.warn('[WorkspaceAPI] getEmployees notice:', err);
      return [];
    }
  },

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
      const res = await workspaceFetch('/employees', {
        method: 'POST',
        body: JSON.stringify(emp),
      });
      if (!res.ok) {
        return { success: false, error: await res.text().catch(() => 'Failed to create employee') };
      }
      const data = await readJsonData<any>(res, null);
      return { success: true, data };
    } catch (err) {
      return { success: false, error: err };
    }
  },

  async verifyLogin(identifier: string, password: string): Promise<any | null> {
    try {
      const result = await authService.login(identifier, password);
      return result?.user || null;
    } catch (err: any) {
      if (err?.message?.toLowerCase().includes('deactivated')) {
        throw err;
      }
      console.warn('[WorkspaceAPI] verifyLogin notice:', err);
      return null;
    }
  },

  async deleteEmployee(idOrEmpId: string): Promise<{ success: boolean; error?: any }> {
    try {
      if (!idOrEmpId) return { success: false, error: 'No employee ID provided' };
      const res = await workspaceFetch(`/employees/${encodeURIComponent(idOrEmpId.trim())}`, {
        method: 'DELETE',
      });
      if (!res.ok) {
        return { success: false, error: await res.text().catch(() => 'Delete failed') };
      }
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err?.message || err };
    }
  },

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

  async updateEmployee(idOrEmpId: string, updates: Record<string, any>): Promise<{ success: boolean; data?: any; error?: any }> {
    try {
      if (!idOrEmpId) return { success: false, error: 'No employee ID provided' };
      const res = await workspaceFetch(`/employees/${encodeURIComponent(String(idOrEmpId).trim())}`, {
        method: 'PATCH',
        body: JSON.stringify(updates || {}),
      });
      if (!res.ok) {
        return { success: false, error: await res.text().catch(() => 'Update failed') };
      }
      const data = await readJsonData<any>(res, null);
      return { success: true, data };
    } catch (err: any) {
      return { success: false, error: err?.message || err };
    }
  },

  // --------------------------------------------------------------------------
  // COMPANY SETTINGS
  // --------------------------------------------------------------------------
  async getCompanySetting(key: string): Promise<any | null> {
    try {
      const res = await workspaceFetch(`/settings/${encodeURIComponent(key)}`);
      if (!res.ok) return null;
      return await readJsonData<any>(res, null);
    } catch (err) {
      console.warn(`[WorkspaceAPI] getCompanySetting('${key}') error:`, err);
      return null;
    }
  },

  async saveCompanySetting(key: string, val: any): Promise<boolean> {
    try {
      if ((key === 'company_info' || key.startsWith('company_info_')) && (!val || typeof val !== 'object')) {
        console.warn(`[WorkspaceAPI] Prevented saving invalid payload for ${key}`);
        return false;
      }
      const res = await workspaceFetch(`/settings/${encodeURIComponent(key)}`, {
        method: 'PUT',
        body: JSON.stringify({ value: val }),
      });
      return res.ok;
    } catch (err) {
      console.warn(`[WorkspaceAPI] saveCompanySetting('${key}') error:`, err);
      return false;
    }
  },

  async getCompanySettingsMetadata(): Promise<Record<string, string>> {
    try {
      const res = await workspaceFetch('/settings/metadata');
      if (!res.ok) return {};
      const map = await readJsonData<Record<string, string>>(res, {});
      return map && typeof map === 'object' ? map : {};
    } catch {
      return {};
    }
  },

  async getCoreCompanySettings(): Promise<Record<string, any>> {
    try {
      const res = await workspaceFetch('/settings/core');
      if (!res.ok) return {};
      const data = await readJsonData<Record<string, any>>(res, {});
      return data && typeof data === 'object' ? data : {};
    } catch (err) {
      console.warn('[WorkspaceAPI] getCoreCompanySettings error:', err);
      return {};
    }
  },

  async getCompanySettingsByKeys(keys: string[]): Promise<Record<string, any>> {
    const cleanKeys = Array.from(new Set(keys.map(k => k.trim()).filter(Boolean)));
    if (cleanKeys.length === 0) return {};
    try {
      const res = await workspaceFetch('/settings/batch', {
        method: 'POST',
        body: JSON.stringify({ keys: cleanKeys }),
      });
      if (!res.ok) return {};
      const data = await readJsonData<Record<string, any>>(res, {});
      return data && typeof data === 'object' ? data : {};
    } catch (err) {
      console.warn('[WorkspaceAPI] getCompanySettingsByKeys error:', err);
      return {};
    }
  },

  async getAllCompanySettings(): Promise<Record<string, any>> {
    try {
      const res = await workspaceFetch('/settings');
      if (!res.ok) return {};
      const data = await readJsonData<Record<string, any>>(res, {});
      return data && typeof data === 'object' ? data : {};
    } catch (err) {
      console.warn('[WorkspaceAPI] getAllCompanySettings error:', err);
      return {};
    }
  },

  // --------------------------------------------------------------------------
  // DEPARTMENTS
  // --------------------------------------------------------------------------
  async getDepartments(): Promise<any[]> {
    try {
      const res = await workspaceFetch('/departments');
      if (!res.ok) return [];
      const rows = await readJsonData<any[]>(res, []);
      return Array.isArray(rows) ? rows : [];
    } catch (err) {
      console.warn('[WorkspaceAPI] getDepartments error:', err);
      return [];
    }
  },

  async insertDepartment(name: string, code?: string, extra?: { budget?: number; headId?: string | null }): Promise<{ success: boolean; data?: any }> {
    try {
      const cleanName = name.trim();
      if (!cleanName) return { success: false };
      const res = await workspaceFetch('/departments', {
        method: 'POST',
        body: JSON.stringify({ name: cleanName, code, budget: extra?.budget, headId: extra?.headId }),
      });
      if (!res.ok) return { success: false };
      const data = await readJsonData<any>(res, null);
      return { success: true, data };
    } catch (err) {
      console.warn('[WorkspaceAPI] insertDepartment error:', err);
      return { success: false };
    }
  },

  async updateDepartment(
    idOrName: string,
    updates: string | { name?: string; code?: string; budget?: number; headId?: string | null },
    oldName?: string
  ): Promise<boolean> {
    try {
      const clean = (idOrName || '').trim();
      const body = typeof updates === 'string'
        ? { updates: { name: updates.trim() }, oldName }
        : { updates, oldName };
      const res = await workspaceFetch(`/departments/${encodeURIComponent(clean)}`, {
        method: 'PATCH',
        body: JSON.stringify(body),
      });
      return res.ok;
    } catch (err) {
      console.warn('[WorkspaceAPI] updateDepartment error:', err);
      return false;
    }
  },

  async deleteDepartment(nameOrId: string): Promise<boolean> {
    try {
      const clean = nameOrId.trim();
      if (!clean) return false;
      const res = await workspaceFetch(`/departments/${encodeURIComponent(clean)}`, {
        method: 'DELETE',
      });
      return res.ok;
    } catch (err) {
      console.warn('[WorkspaceAPI] deleteDepartment error:', err);
      return false;
    }
  },

  // --------------------------------------------------------------------------
  // ENTERPRISE TASKS
  // --------------------------------------------------------------------------
  async getTasks(): Promise<any[]> {
    try {
      const res = await workspaceFetch('/tasks');
      if (!res.ok) return [];
      const rows = await readJsonData<any[]>(res, []);
      return Array.isArray(rows) ? rows : [];
    } catch (err) {
      console.warn('[WorkspaceAPI] getTasks error:', err);
      return [];
    }
  },

  async saveTask(task: any): Promise<boolean> {
    try {
      if (!task || !task.id) return false;
      const res = await workspaceFetch('/tasks', {
        method: 'PUT',
        body: JSON.stringify(task),
      });
      return res.ok;
    } catch (err) {
      console.warn('[WorkspaceAPI] saveTask error:', err);
      return false;
    }
  },

  async deleteTask(taskId: string): Promise<boolean> {
    try {
      const res = await workspaceFetch(`/tasks/${encodeURIComponent(taskId)}`, {
        method: 'DELETE',
      });
      return res.ok;
    } catch (err) {
      console.warn('[WorkspaceAPI] deleteTask error:', err);
      return false;
    }
  },

  // --------------------------------------------------------------------------
  // SHIFTS
  // --------------------------------------------------------------------------
  async getShifts(_companyId = 'company-a'): Promise<any[]> {
    try {
      const res = await workspaceFetch('/shifts');
      if (!res.ok) return [];
      const rows = await readJsonData<any[]>(res, []);
      return Array.isArray(rows) ? rows : [];
    } catch (err) {
      console.warn('[WorkspaceAPI] getShifts error:', err);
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
      const res = await workspaceFetch('/shifts', {
        method: 'POST',
        body: JSON.stringify(shift),
      });
      if (!res.ok) {
        return { success: false, error: await res.text().catch(() => 'Failed to create shift') };
      }
      const data = await readJsonData<any>(res, null);
      return { success: true, data };
    } catch (err: any) {
      return { success: false, error: err?.message || err };
    }
  },

  async updateShift(id: string, updates: Record<string, any>): Promise<boolean> {
    try {
      const res = await workspaceFetch(`/shifts/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(updates || {}),
      });
      return res.ok;
    } catch (err) {
      console.warn('[WorkspaceAPI] updateShift error:', err);
      return false;
    }
  },

  async saveEmployeeShiftAssignment(employeeIdOrCode: string, shiftId: string, effectiveFrom: string): Promise<boolean> {
    try {
      if (!shiftId || !/^[0-9a-f-]{36}$/i.test(shiftId)) return false;
      const res = await workspaceFetch('/shifts/assign', {
        method: 'POST',
        body: JSON.stringify({
          employeeIdOrCode,
          shiftId,
          effectiveFrom: effectiveFrom.slice(0, 10),
        }),
      });
      if (res.ok && typeof window !== 'undefined') {
        window.dispatchEvent(new Event('hrms:shift-assignments-changed'));
      }
      return res.ok;
    } catch (error) {
      console.warn('[WorkspaceAPI] saveEmployeeShiftAssignment error:', error);
      return false;
    }
  },

  async deleteShift(id: string): Promise<boolean> {
    try {
      const res = await workspaceFetch(`/shifts/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      return res.ok;
    } catch (err) {
      console.warn('[WorkspaceAPI] deleteShift error:', err);
      return false;
    }
  },

  // --------------------------------------------------------------------------
  // LEAVE REQUESTS
  // --------------------------------------------------------------------------
  async getLeaveRequests(): Promise<any[]> {
    try {
      const res = await workspaceFetch('/leaves');
      if (!res.ok) return [];
      const rows = await readJsonData<any[]>(res, []);
      return Array.isArray(rows) ? rows : [];
    } catch (err) {
      console.warn('[WorkspaceAPI] getLeaveRequests error:', err);
      return [];
    }
  },

  async insertLeaveRequest(req: {
    employee_id: string;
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

      const res = await workspaceFetch('/leaves', {
        method: 'POST',
        body: JSON.stringify({ ...req, reason: reasonValidation.value }),
      });
      if (!res.ok) {
        return { success: false, error: await res.text().catch(() => 'Leave request failed') };
      }
      const data = await readJsonData<any>(res, null);
      return { success: true, data };
    } catch (err: any) {
      return { success: false, error: err?.message || err };
    }
  },

  async updateLeaveRequestStatus(id: string, status: string, approvedBy?: string, comment?: string): Promise<boolean> {
    try {
      const res = await workspaceFetch(`/leaves/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ status, approved_by: approvedBy, comment }),
      });
      return res.ok;
    } catch (err) {
      console.warn('[WorkspaceAPI] updateLeaveRequestStatus error:', err);
      return false;
    }
  },

  async updateLeaveRequestDaysCount(id: string, daysCount: number): Promise<boolean> {
    try {
      const res = await workspaceFetch(`/leaves/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ days_count: Math.max(1, Math.round(daysCount)) }),
      });
      return res.ok;
    } catch (err) {
      console.warn('[WorkspaceAPI] updateLeaveRequestDaysCount error:', err);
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
      const res = await workspaceFetch(`/leaves/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(updates || {}),
      });
      return res.ok;
    } catch (err) {
      console.warn('[WorkspaceAPI] updateLeaveRequest error:', err);
      return false;
    }
  },

  async deleteLeaveRequest(id: string): Promise<boolean> {
    try {
      const res = await workspaceFetch(`/leaves/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      return res.ok;
    } catch (err) {
      console.warn('[WorkspaceAPI] deleteLeaveRequest error:', err);
      return false;
    }
  },

  // --------------------------------------------------------------------------
  // ATTENDANCE RECORDS
  // --------------------------------------------------------------------------
  async getAttendanceRecordsWithStatus(options?: { sinceDate?: string }): Promise<{ ok: boolean; rows: any[] }> {
    try {
      const qs = options?.sinceDate ? `?sinceDate=${encodeURIComponent(options.sinceDate)}` : '';
      const res = await workspaceFetch(`/attendance${qs}`);
      if (!res.ok) return { ok: false, rows: [] };
      const rows = await readJsonData<any[]>(res, []);
      return { ok: true, rows: Array.isArray(rows) ? rows : [] };
    } catch (err) {
      console.warn('[WorkspaceAPI] getAttendanceRecords error:', err);
      return { ok: false, rows: [] };
    }
  },

  async getAttendanceRecords(options?: { sinceDate?: string }): Promise<any[]> {
    const result = await this.getAttendanceRecordsWithStatus(options);
    return result.rows;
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
          attendancePhotoCache.delete(id);
          attendancePhotoCache.set(id, cached);
          resultById.set(id, cached);
        } else {
          missingIds.push(id);
        }
      }

      if (missingIds.length > 0) {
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
          const batchPromise = workspaceFetch('/attendance/photos/by-ids', {
            method: 'POST',
            body: JSON.stringify({ ids: fetchIds }),
          })
            .then(async (res) => {
              if (!res.ok) return new Map<string, AttendancePhotoRow>();
              const rows = await readJsonData<any[]>(res, []);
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
      const res = await workspaceFetch(`/attendance/photos?startDate=${startDate}&endDate=${endDate}`);
      if (!res.ok) return [];
      const rows = await readJsonData<any[]>(res, []);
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
    employee_id: string;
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
      const res = await workspaceFetch('/attendance', {
        method: 'POST',
        body: JSON.stringify({
          ...record,
          check_in_photo: normalizeImageDataUri(record.check_in_photo) || null,
          check_out_photo: normalizeImageDataUri(record.check_out_photo) || null,
        }),
      });
      if (!res.ok) {
        return { success: false, error: await res.text().catch(() => 'Insert failed') };
      }
      const data = await readJsonData<any>(res, null);
      return { success: true, data };
    } catch (err: any) {
      return { success: false, error: err?.message || err };
    }
  },

  async updateAttendanceRecord(id: string, updates: Record<string, any>): Promise<boolean> {
    try {
      const res = await workspaceFetch(`/attendance/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(updates || {}),
      });
      return res.ok;
    } catch (err) {
      console.warn('[WorkspaceAPI] updateAttendanceRecord error:', err);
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
      const payload = { ...record };
      if (record.check_in_photo !== undefined) payload.check_in_photo = normalizeImageDataUri(record.check_in_photo) || null;
      if (record.check_out_photo !== undefined) payload.check_out_photo = normalizeImageDataUri(record.check_out_photo) || null;
      const res = await workspaceFetch('/attendance', {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        return { success: false, error: await res.text().catch(() => 'Upsert failed') };
      }
      const data = await readJsonData<any>(res, null);
      return { success: true, data };
    } catch (err: any) {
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
      const res = await workspaceFetch('/face-logs', {
        method: 'POST',
        body: JSON.stringify(log),
      });
      return res.ok;
    } catch (e) {
      console.warn('[WorkspaceAPI] insertFaceLog error:', e);
      return false;
    }
  },

  // --------------------------------------------------------------------------
  // ASSETS
  // --------------------------------------------------------------------------
  async getAssets(): Promise<any[]> {
    try {
      const res = await workspaceFetch('/assets');
      if (!res.ok) return [];
      const rows = await readJsonData<any[]>(res, []);
      return Array.isArray(rows) ? rows : [];
    } catch (err) {
      console.warn('[WorkspaceAPI] getAssets error:', err);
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
      const res = await workspaceFetch('/assets', {
        method: 'POST',
        body: JSON.stringify(asset),
      });
      if (!res.ok) return { success: false, error: await res.text().catch(() => 'Insert asset failed') };
      const data = await readJsonData<any>(res, null);
      return { success: true, data };
    } catch (err: any) {
      return { success: false, error: err?.message || err };
    }
  },

  async updateAsset(id: string, updates: Record<string, any>): Promise<boolean> {
    return (await this.updateAssetReturning(id, updates)) !== null;
  },

  async updateAssetReturning(id: string, updates: Record<string, any>): Promise<any | null> {
    try {
      const payload = buildAssetPatchPayload(updates);
      const res = await workspaceFetch(`/assets/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      if (!res.ok) return null;
      const row = await readJsonData<any>(res, null);
      return row && row.id ? row : null;
    } catch (err) {
      console.warn('[WorkspaceAPI] updateAsset error:', err);
      return null;
    }
  },

  async deleteAsset(id: string): Promise<boolean> {
    try {
      const res = await workspaceFetch(`/assets/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      return res.ok;
    } catch (err) {
      console.warn('[WorkspaceAPI] deleteAsset error:', err);
      return false;
    }
  },

  // --------------------------------------------------------------------------
  // EXPENSES
  // --------------------------------------------------------------------------
  async getExpenses(options?: { includeReceipts?: boolean }): Promise<any[]> {
    try {
      const qs = options?.includeReceipts ? '?includeReceipts=true' : '';
      const res = await workspaceFetch(`/expenses${qs}`);
      if (!res.ok) return [];
      const rows = await readJsonData<any[]>(res, []);
      return Array.isArray(rows) ? rows : [];
    } catch (err) {
      console.warn('[WorkspaceAPI] getExpenses error:', err);
      return [];
    }
  },

  async insertExpense(expense: {
    employee_id: string;
    category: string;
    amount: number;
    date: string;
    description?: string;
    receipt_url?: string;
    status?: string;
  }): Promise<{ success: boolean; data?: any; error?: any }> {
    try {
      const res = await workspaceFetch('/expenses', {
        method: 'POST',
        body: JSON.stringify(expense),
      });
      if (!res.ok) return { success: false, error: await res.text().catch(() => 'Insert expense failed') };
      const data = await readJsonData<any>(res, null);
      return { success: true, data };
    } catch (err: any) {
      return { success: false, error: err?.message || err };
    }
  },

  async updateExpenseStatus(id: string, status: string, approvedBy?: string): Promise<boolean> {
    try {
      const res = await workspaceFetch(`/expenses/${encodeURIComponent(id)}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status, approvedBy }),
      });
      return res.ok;
    } catch (err) {
      console.warn('[WorkspaceAPI] updateExpenseStatus error:', err);
      return false;
    }
  },

  async deleteExpense(id: string): Promise<boolean> {
    try {
      const res = await workspaceFetch(`/expenses/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      return res.ok;
    } catch (err) {
      console.warn('[WorkspaceAPI] deleteExpense error:', err);
      return false;
    }
  },

  // --------------------------------------------------------------------------
  // RECRUITMENT & DESIGNATIONS
  // --------------------------------------------------------------------------
  async getJobOpenings(): Promise<any[]> {
    try {
      const res = await workspaceFetch('/recruitment/jobs');
      if (!res.ok) return [];
      const rows = await readJsonData<any[]>(res, []);
      return Array.isArray(rows) ? rows : [];
    } catch (err) {
      console.warn('[WorkspaceAPI] getJobOpenings error:', err);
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
      const res = await workspaceFetch('/recruitment/jobs', {
        method: 'POST',
        body: JSON.stringify(job),
      });
      if (!res.ok) return { success: false, error: await res.text().catch(() => 'Failed to create job') };
      return { success: true, data: await readJsonData<any>(res, null) };
    } catch (err: any) {
      return { success: false, error: err?.message || err };
    }
  },

  async updateJobOpening(id: string, updates: Record<string, any>): Promise<boolean> {
    try {
      const res = await workspaceFetch(`/recruitment/jobs/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(updates || {}),
      });
      return res.ok;
    } catch (err) {
      console.warn('[WorkspaceAPI] updateJobOpening error:', err);
      return false;
    }
  },

  async deleteJobOpening(id: string): Promise<boolean> {
    try {
      const res = await workspaceFetch(`/recruitment/jobs/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      return res.ok;
    } catch (err) {
      console.warn('[WorkspaceAPI] deleteJobOpening error:', err);
      return false;
    }
  },

  async getCandidates(): Promise<any[]> {
    try {
      const res = await workspaceFetch('/recruitment/candidates');
      if (!res.ok) return [];
      const rows = await readJsonData<any[]>(res, []);
      return Array.isArray(rows) ? rows : [];
    } catch (err) {
      console.warn('[WorkspaceAPI] getCandidates error:', err);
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
      const res = await workspaceFetch('/recruitment/candidates', {
        method: 'POST',
        body: JSON.stringify(cand),
      });
      if (!res.ok) return { success: false, error: await res.text().catch(() => 'Failed to insert candidate') };
      return { success: true, data: await readJsonData<any>(res, null) };
    } catch (err: any) {
      return { success: false, error: err?.message || err };
    }
  },

  async updateCandidateStage(id: string, stage: string): Promise<boolean> {
    try {
      const res = await workspaceFetch(`/recruitment/candidates/${encodeURIComponent(id)}/stage`, {
        method: 'PATCH',
        body: JSON.stringify({ stage }),
      });
      return res.ok;
    } catch (err) {
      console.warn('[WorkspaceAPI] updateCandidateStage error:', err);
      return false;
    }
  },

  async deleteCandidate(id: string): Promise<boolean> {
    try {
      const res = await workspaceFetch(`/recruitment/candidates/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      return res.ok;
    } catch (err) {
      console.warn('[WorkspaceAPI] deleteCandidate error:', err);
      return false;
    }
  },

  async getDesignations(): Promise<any[]> {
    try {
      const res = await workspaceFetch('/designations');
      if (!res.ok) return [];
      const rows = await readJsonData<any[]>(res, []);
      return Array.isArray(rows) ? rows : [];
    } catch (err) {
      console.warn('[WorkspaceAPI] getDesignations error:', err);
      return [];
    }
  },

  async insertDesignation(title: string, departmentId?: string, level?: string): Promise<{ success: boolean; data?: any }> {
    try {
      const res = await workspaceFetch('/designations', {
        method: 'POST',
        body: JSON.stringify({ title: title.trim(), departmentId, level }),
      });
      if (!res.ok) return { success: false };
      return { success: true, data: await readJsonData<any>(res, null) };
    } catch (err) {
      console.warn('[WorkspaceAPI] insertDesignation error:', err);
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
      const res = await workspaceFetch(`/designations/${encodeURIComponent(clean)}`, {
        method: 'PATCH',
        body: JSON.stringify({ updates, oldTitle }),
      });
      return res.ok;
    } catch (err) {
      console.warn('[WorkspaceAPI] updateDesignation error:', err);
      return false;
    }
  },

  async deleteDesignation(id: string): Promise<boolean> {
    try {
      const res = await workspaceFetch(`/designations/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      return res.ok;
    } catch (err) {
      console.warn('[WorkspaceAPI] deleteDesignation error:', err);
      return false;
    }
  },

  // --------------------------------------------------------------------------
  // PAYROLL RECORDS
  // --------------------------------------------------------------------------
  async getPayrollRecords(): Promise<any[]> {
    try {
      const res = await workspaceFetch('/payroll-records');
      if (!res.ok) return [];
      const rows = await readJsonData<any[]>(res, []);
      return Array.isArray(rows) ? rows : [];
    } catch (err) {
      console.warn('[WorkspaceAPI] getPayrollRecords error:', err);
      return [];
    }
  },

  async insertPayrollRecord(record: {
    employee_id: string;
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
    late_count?: number;
    late_attendance_deduction?: number;
    late_policy_details?: string | null;
    overtime_hours?: number;
    overtime_rate?: number;
    ot_variable_amount?: number;
    net_salary: number;
    status?: string;
  }): Promise<{ success: boolean; data?: any; error?: any }> {
    try {
      const res = await workspaceFetch('/payroll-records', {
        method: 'PUT',
        body: JSON.stringify(record),
      });
      if (!res.ok) return { success: false, error: await res.text().catch(() => 'Upsert payroll failed') };
      return { success: true, data: await readJsonData<any>(res, null) };
    } catch (err: any) {
      return { success: false, error: err?.message || err };
    }
  },
};
