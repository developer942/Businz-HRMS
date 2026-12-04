import { authService } from './authService';

const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || '/api/v1').replace(/\/$/, '');

export interface AssignableEmployee {
  id: string;
  employeeId: string;
  firstName: string;
  lastName: string;
  department: string;
  departmentId?: string;
  designation: string;
  role?: string;
  status?: string;
  accountStatus?: string;
  email?: string;
  avatar?: string;
}

let cachedDirectory: { tokenKey: string; fetchedAt: number; data: AssignableEmployee[] } | null = null;
const CACHE_TTL_MS = 60_000;

export function clearAssignableDirectoryCache(): void {
  cachedDirectory = null;
}

export async function fetchAssignableEmployees(options?: { force?: boolean }): Promise<AssignableEmployee[]> {
  const token = authService.getToken();
  if (!token) return [];

  const tokenKey = token.slice(-24);
  if (
    !options?.force &&
    cachedDirectory &&
    cachedDirectory.tokenKey === tokenKey &&
    Date.now() - cachedDirectory.fetchedAt < CACHE_TTL_MS
  ) {
    return cachedDirectory.data;
  }

  try {
    const res = await fetch(`${API_BASE_URL}/employees/assignable-directory`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
    });
    if (!res.ok) return [];
    const body = await res.json().catch(() => null);
    if (!body || body.success !== true || !Array.isArray(body.data)) return [];
    const rows: AssignableEmployee[] = body.data
      .filter((e: any) => e && (e.employeeId || e.employee_id || e.id))
      .map((e: any) => ({
        id: String(e.id || e.employeeId || e.employee_id),
        employeeId: String(e.employeeId || e.employee_id || e.id),
        firstName: String(e.firstName || e.first_name || '').trim(),
        lastName: String(e.lastName || e.last_name || '').trim(),
        department: String(e.department || 'General').trim(),
        departmentId: e.departmentId || e.department_id || '',
        designation: String(e.designation || 'Staff').trim(),
        role: String(e.role || 'Employee').trim(),
        status: String(e.status || 'Active').trim(),
        accountStatus: String(e.accountStatus || e.account_status || 'ACTIVE').trim(),
        email: String(e.email || '').trim(),
        avatar: String(e.avatar || '').trim(),
      }));

    cachedDirectory = {
      tokenKey,
      fetchedAt: Date.now(),
      data: rows,
    };
    return rows;
  } catch {
    return [];
  }
}
