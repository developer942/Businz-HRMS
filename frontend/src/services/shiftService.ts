import { API_BASE_URL } from '../config/api';
import { getTodayKolkata } from '../utils/requestValidation';
import { authService } from './authService';

export interface ShiftAssignmentEmployee {
  id: string;
  employeeId: string;
  name: string;
  department?: string;
}

export interface ShiftAssignmentSummary {
  shiftId: string;
  shiftName: string;
  count: number;
  employees: ShiftAssignmentEmployee[];
}

const getToken = () => authService.getToken() || localStorage.getItem('token');

export const getShiftAssignmentSummary = async (): Promise<ShiftAssignmentSummary[]> => {
  const response = await authService.authFetch(`${API_BASE_URL}/shifts/assignment-summary?date=${encodeURIComponent(getTodayKolkata())}`);
  const body = await response.json().catch(() => null);
  if (!response.ok || !body?.success || !Array.isArray(body.data)) {
    throw new Error(body?.error?.message || 'Unable to load assigned staff counts.');
  }
  return body.data;
};

export const bulkAssignEmployeesToShift = async (
  shiftId: string,
  employeeIds: string[],
  effectiveFrom: string = getTodayKolkata(),
  _shiftName?: string
): Promise<{ success: boolean; updatedCount: number }> => {
  const token = getToken();
  const cleanIds = Array.from(new Set(employeeIds.map(id => String(id).trim()).filter(Boolean)));
  if (cleanIds.length === 0) {
    return { success: false, updatedCount: 0 };
  }

  // Strictly route through authenticated transactional backend API (zero direct PostgREST employee writes)
  const response = await fetch(`${API_BASE_URL}/shifts/${encodeURIComponent(shiftId)}/assignments`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ employeeIds: cleanIds, effectiveFrom }),
  });

  if (!response.ok) {
    return { success: false, updatedCount: 0 };
  }

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event('hrms:shift-assignments-changed'));
  }

  return { success: true, updatedCount: cleanIds.length };
};
