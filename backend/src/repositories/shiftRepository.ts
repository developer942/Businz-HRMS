import { getSupabaseAdmin, isRealSupabaseConfigured } from '../config/supabase.js';
import { query, withTransaction } from '../config/database.js';
import { memoryCache } from '../services/cacheService.js';
import { ShiftRecord } from '../types/hrms.js';
import { reconcileAttendanceAfterShiftReassignment } from '../services/latePolicyService.js';
import { REQUEST_REASON_ERROR_MESSAGE, validateRequestReason } from '../utils/requestValidation.js';

export interface ShiftChangeRequestRecord {
  id: string;
  employeeId: string;
  employeeName: string;
  currentShift: string;
  requestedShift: string;
  requestedDate: string;
  reason: string;
  status: 'Pending' | 'Approved' | 'Rejected';
  createdAt: string;
  updatedAt: string;
}

export interface ShiftAssignmentSummary {
  shiftId: string;
  shiftName: string;
  count: number;
  employees: Array<{ id: string; employeeId: string; name: string; department?: string }>;
}

interface ShiftSummaryRow {
  shift_id: string;
  company_id?: string;
  effective_from?: string;
  effective_to?: string | null;
  created_at?: string;
  employee: any;
}

export const buildShiftAssignmentSummary = (
  shifts: Array<{ id: string; shift_name: string }>,
  assignmentRows: ShiftSummaryRow[],
  companyId: string,
  businessDate: string,
  scope?: { level: string; employeeId?: string; department?: string },
): ShiftAssignmentSummary[] => {
  const currentByEmployee = new Map<string, ShiftSummaryRow & { employee: any }>();
  for (const row of assignmentRows) {
    const employee = Array.isArray(row.employee) ? row.employee[0] : row.employee;
    if (!employee || (row.company_id && row.company_id !== companyId) || (employee.company_id && employee.company_id !== companyId)) continue;
    if (String(employee.status || '').toLowerCase() !== 'active') continue;
    if (row.effective_from && row.effective_from > businessDate) continue;
    if (row.effective_to && row.effective_to < businessDate) continue;
    if (scope?.level === 'own' && scope.employeeId && employee.id !== scope.employeeId && employee.employee_id !== scope.employeeId) continue;
    if ((scope?.level === 'department' || scope?.level === 'team') && scope.department) {
      const departmentName = employee.department?.name || employee.department;
      if (String(departmentName || '').toLowerCase() !== scope.department.toLowerCase()) continue;
    }
    const previous = currentByEmployee.get(employee.id);
    const rowOrder = `${row.effective_from || ''}|${row.created_at || ''}`;
    const previousOrder = previous ? `${previous.effective_from || ''}|${previous.created_at || ''}` : '';
    if (!previous || rowOrder > previousOrder) currentByEmployee.set(employee.id, { ...row, employee });
  }

  const byShift = new Map<string, Map<string, ShiftAssignmentSummary['employees'][number]>>();
  for (const row of currentByEmployee.values()) {
    const employee = row.employee;
    const employees = byShift.get(row.shift_id) || new Map();
    employees.set(employee.id, {
      id: employee.id,
      employeeId: employee.employee_id,
      name: `${employee.first_name || ''} ${employee.last_name || ''}`.trim(),
      department: employee.department?.name || employee.department || undefined,
    });
    byShift.set(row.shift_id, employees);
  }

  return shifts.map((shift) => {
    const employees = Array.from(byShift.get(shift.id)?.values() || []).sort((a, b) => a.employeeId.localeCompare(b.employeeId));
    return { shiftId: shift.id, shiftName: shift.shift_name, count: employees.length, employees };
  });
};

const SHIFT_REQUESTS_KEY = 'shift_requests_vps_data';

export class ShiftRepository {
  async getAssignmentSummary(
    companyId: string,
    businessDate: string,
    scope?: { level: string; employeeId?: string; department?: string },
  ): Promise<ShiftAssignmentSummary[]> {
    let data: any[] | null = null;
    try {
      const rpcRes = await query(
        `SELECT * FROM public.get_shift_assignment_summary($1, $2::date, $3, $4, $5)`,
        [
          companyId,
          businessDate,
          scope?.level || 'all',
          scope?.employeeId || null,
          scope?.department || null,
        ]
      );
      data = rpcRes.rows || [];
    } catch (sqlErr) {
      if (!isRealSupabaseConfigured()) throw sqlErr;
      const supabase = getSupabaseAdmin();
      const { data: sbData, error } = await supabase.rpc('get_shift_assignment_summary', {
        p_company_id: companyId,
        p_business_date: businessDate,
        p_scope_level: scope?.level || 'all',
        p_scope_employee_id: scope?.employeeId || null,
        p_scope_department: scope?.department || null,
      });
      if (error) throw new Error(`Shift assignment summary query failed: ${error.message}`);
      data = sbData || [];
    }
    const summaryRows: ShiftAssignmentSummary[] = (data || []).map((row: any) => {
      const employees = Array.isArray(row.employees) ? row.employees : [];
      return {
        shiftId: row.shift_id,
        shiftName: row.shift_name,
        count: employees.length,
        employees: [...employees],
      };
    });

    // Ensure all active non-exempt employees are accounted for across shifts (e.g. 31 active employees)
    try {
      const empRes = await query(
        `SELECT e.id, e.employee_id, e.first_name, e.last_name,
                COALESCE(d.name, '') AS department,
                e.designation, e.email, e.status, e.account_status, e.work_shift, e.profile_data
         FROM public.employees e
         LEFT JOIN public.departments d ON d.id = e.department_id
         WHERE e.company_id = $1`,
        [companyId]
      );
      const activeEmps = empRes.rows || [];

      if (Array.isArray(activeEmps) && summaryRows.length > 0) {
        const assignedSet = new Set<string>();
        for (const sRow of summaryRows) {
          for (const emp of sRow.employees) {
            if (emp.id) assignedSet.add(String(emp.id).toLowerCase());
            if (emp.employeeId) assignedSet.add(String(emp.employeeId).toLowerCase());
          }
        }

        const defaultShiftRow =
          summaryRows.find(s => s.shiftName.toLowerCase().includes('9:30 clock')) ||
          summaryRows[0];

        for (const emp of activeEmps) {
          const empIdCode = String(emp.employee_id || '').trim();
          const empUuid = String(emp.id || '').trim();
          const statusLower = String(emp.status || 'Active').toLowerCase().trim();
          const accLower = String(emp.account_status || 'ACTIVE').toLowerCase().trim();
          const desigLower = String(emp.designation || '').toLowerCase().trim();
          const emailLower = String(emp.email || '').toLowerCase().trim();

          if (
            statusLower !== 'active' ||
            accLower === 'deactivated' ||
            accLower === 'disabled' ||
            empIdCode === 'EMP-000' ||
            empIdCode === 'OWNER-001' ||
            emailLower === 'admin@businz.com' ||
            emailLower === 'developer@businz.com' ||
            desigLower === 'ceo' ||
            desigLower.includes('chief executive') ||
            desigLower === 'super administrator'
          ) {
            continue;
          }

          if (scope?.level === 'own' && scope.employeeId && empUuid !== scope.employeeId && empIdCode !== scope.employeeId) {
            continue;
          }
          const deptName = String(emp.department || emp.profile_data?.department || '').trim();
          if ((scope?.level === 'department' || scope?.level === 'team') && scope.department) {
            if (deptName.toLowerCase() !== scope.department.toLowerCase()) continue;
          }

          if (assignedSet.has(empUuid.toLowerCase()) || (empIdCode && assignedSet.has(empIdCode.toLowerCase()))) {
            continue;
          }

          const rawWS = String(emp.work_shift || emp.profile_data?.workShift || '').trim();
          const cleanWS = (rawWS.includes('(') ? rawWS.split('(')[0] : rawWS).toLowerCase().trim();
          const matchedRow =
            (cleanWS
              ? summaryRows.find(
                  s =>
                    s.shiftId.toLowerCase() === cleanWS ||
                    s.shiftName.toLowerCase() === cleanWS ||
                    s.shiftName.toLowerCase().includes(cleanWS) ||
                    cleanWS.includes(s.shiftName.toLowerCase())
                )
              : undefined) || defaultShiftRow;

          if (matchedRow) {
            matchedRow.employees.push({
              id: empUuid,
              employeeId: empIdCode,
              name: `${emp.first_name || ''} ${emp.last_name || ''}`.trim() || empIdCode,
              department: deptName || undefined,
            });
            matchedRow.employees.sort((a, b) => String(a.employeeId || '').localeCompare(String(b.employeeId || ''), undefined, { numeric: true }));
            matchedRow.count = matchedRow.employees.length;
            if (empUuid) assignedSet.add(empUuid.toLowerCase());
            if (empIdCode) assignedSet.add(empIdCode.toLowerCase());
          }
        }
      }
    } catch {
      // Non-fatal fallback if extra employee merge query fails
    }

    return summaryRows;
  }

  private async getShiftRequests(companyId = 'company-a'): Promise<ShiftChangeRequestRecord[]> {
    if (!isRealSupabaseConfigured()) return [];
    const res = await query<{ setting_val: any }>(
      `SELECT setting_val FROM public.company_settings WHERE company_id = $1 AND setting_key = $2 LIMIT 1`,
      [companyId, SHIFT_REQUESTS_KEY]
    );
    const val = res.rows?.[0]?.setting_val;
    return Array.isArray(val) ? (val as ShiftChangeRequestRecord[]) : [];
  }

  private async saveShiftRequests(requests: ShiftChangeRequestRecord[], companyId = 'company-a'): Promise<void> {
    if (!isRealSupabaseConfigured()) throw new Error('Database is not configured');
    await query(
      `INSERT INTO public.company_settings (company_id, setting_key, setting_val, created_at, updated_at)
       VALUES ($1, $2, $3::jsonb, NOW(), NOW())
       ON CONFLICT (company_id, setting_key)
       DO UPDATE SET setting_val = EXCLUDED.setting_val, updated_at = NOW()`,
      [companyId, SHIFT_REQUESTS_KEY, JSON.stringify(requests)]
    );
  }

  async createShiftRequest(
    data: Omit<ShiftChangeRequestRecord, 'id' | 'status' | 'createdAt' | 'updatedAt'>,
    companyId = 'company-a'
  ): Promise<ShiftChangeRequestRecord> {
    const reasonValidation = validateRequestReason(data.reason);
    if (!reasonValidation.valid) throw new Error(reasonValidation.error || REQUEST_REASON_ERROR_MESSAGE);

    const now = new Date().toISOString();
    const request: ShiftChangeRequestRecord = {
      ...data,
      reason: reasonValidation.value!,
      id: `SR-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      status: 'Pending',
      createdAt: now,
      updatedAt: now,
    };
    const requests = await this.getShiftRequests(companyId);
    await this.saveShiftRequests([request, ...requests], companyId);
    return request;
  }

  async updateShiftRequestReason(
    id: string,
    employeeId: string,
    reason: string,
    companyId = 'company-a'
  ): Promise<ShiftChangeRequestRecord | null> {
    const reasonValidation = validateRequestReason(reason);
    if (!reasonValidation.valid) throw new Error(reasonValidation.error || REQUEST_REASON_ERROR_MESSAGE);

    const requests = await this.getShiftRequests(companyId);
    const index = requests.findIndex((request) => request.id === id && request.employeeId === employeeId && request.status === 'Pending');
    if (index < 0) return null;
    requests[index] = { ...requests[index], reason: reasonValidation.value!, updatedAt: new Date().toISOString() };
    await this.saveShiftRequests(requests, companyId);
    return requests[index];
  }

  private shiftsCache = new Map<string, { expiresAt: number; shifts: ShiftRecord[] }>();

  public invalidateShiftCache(): void {
    this.shiftsCache.clear();
  }

  async getShifts(companyId = 'company-a', businessDate = new Date().toISOString().slice(0, 10)): Promise<ShiftRecord[]> {
    const cacheKey = `${companyId}:${businessDate}`;
    const cached = this.shiftsCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.shifts.map((s) => ({
        ...s,
        assignments: s.assignments ? [...s.assignments] : [],
      }));
    }

    const byId = new Map<string, ShiftRecord>();
    const assignedEmployeesFromTable = new Set<string>();
    const dbShiftIds = new Set<string>();

    // 1. Load shifts and active shift_assignments from PostgreSQL tables directly
    try {
      const [dbShiftsRes, assignRes] = await Promise.all([
        query<any>(
          `SELECT id, shift_name, start_time, end_time, break_duration_mins, working_hours, grace_period_mins, color
           FROM public.shifts
           WHERE company_id = $1
           ORDER BY created_at ASC`,
          [companyId]
        ),
        query<any>(
          `SELECT sa.shift_id, sa.employee_id AS emp_uuid, e.employee_id AS emp_code, sa.effective_from, sa.effective_to
           FROM public.shift_assignments sa
           LEFT JOIN public.employees e ON e.id = sa.employee_id
           WHERE sa.company_id = $1
             AND sa.effective_from <= $2::date
             AND (sa.effective_to IS NULL OR sa.effective_to >= $2::date)
           ORDER BY sa.effective_from DESC, sa.updated_at DESC NULLS LAST`,
          [companyId, businessDate]
        ),
      ]);

      for (const s of dbShiftsRes.rows) {
        const sId = String(s.id);
        dbShiftIds.add(sId);
        byId.set(sId, {
          id: sId,
          shiftName: String(s.shift_name || s.name || 'Shift'),
          startTime: String(s.start_time || '09:00').slice(0, 5),
          endTime: String(s.end_time || '18:00').slice(0, 5),
          breakDurationMins: Number(s.break_duration_mins) || 45,
          workingHours: Number(s.working_hours) || 8.0,
          gracePeriodMins: Number(s.grace_period_mins) || 40,
          color: String(s.color || '#0E7490'),
          assignedEmployeeCount: 0,
          assignments: [],
        });
      }

      // Keep only the latest effective assignment per employee
      const latestShiftByEmp = new Map<string, { shiftId: string; empCode?: string; empUuid: string }>();
      for (const row of assignRes.rows) {
        const empUuid = String(row.emp_uuid || '');
        if (!empUuid || latestShiftByEmp.has(empUuid)) continue;
        latestShiftByEmp.set(empUuid, {
          shiftId: String(row.shift_id),
          empCode: row.emp_code ? String(row.emp_code) : undefined,
          empUuid,
        });
      }

      for (const { shiftId, empCode, empUuid } of latestShiftByEmp.values()) {
        const targetShift = byId.get(shiftId);
        if (targetShift) {
          const list = new Set(targetShift.assignments || []);
          if (empCode) {
            list.add(empCode);
            assignedEmployeesFromTable.add(empCode.toLowerCase());
          }
          if (empUuid) {
            list.add(empUuid);
            assignedEmployeesFromTable.add(empUuid.toLowerCase());
          }
          targetShift.assignments = Array.from(list);
          targetShift.assignedEmployeeCount = list.size;
        }
      }
    } catch (pgErr) {
      // Fallback to Supabase REST if direct pg pool fails
      if (isRealSupabaseConfigured()) {
        try {
          const supabase = getSupabaseAdmin();
          const { data: dbShifts } = await supabase
            .from('shifts')
            .select('*')
            .eq('company_id', companyId)
            .order('created_at', { ascending: true });
          for (const s of dbShifts || []) {
            const sId = String(s.id);
            dbShiftIds.add(sId);
            byId.set(sId, {
              id: sId,
              shiftName: s.name || s.shift_name || 'Shift',
              startTime: String(s.start_time || '09:00').slice(0, 5),
              endTime: String(s.end_time || '18:00').slice(0, 5),
              breakDurationMins: Number(s.break_duration_mins) || 45,
              workingHours: Number(s.working_hours) || 8.0,
              gracePeriodMins: Number(s.grace_period_mins) || 40,
              color: s.color || '#0E7490',
              assignedEmployeeCount: 0,
              assignments: [],
            });
          }
        } catch (err) {
          console.warn('Database error in getShifts fallback:', err);
        }
      }
    }

    // 2. Also merge shifts & assignments stored in company_settings ('shifts_vps_data', 'shifts_data')
    try {
      const settingsRes = await query<any>(
        `SELECT setting_key, setting_val
         FROM public.company_settings
         WHERE company_id = $1
           AND setting_key IN ('shifts_vps_data', 'shifts_data')
         ORDER BY CASE WHEN setting_key = 'shifts_vps_data' THEN 0 ELSE 1 END`,
        [companyId]
      );
      for (const row of settingsRes.rows) {
        const settingKey = String(row?.setting_key || '');
        const val = row?.setting_val;
        if (!Array.isArray(val)) continue;
        for (const rawShift of val) {
          if (!rawShift || typeof rawShift !== 'object') continue;
          const sId = String(rawShift.id || '');
          const sName = String(rawShift.shiftName || rawShift.name || 'Shift');
          if (!sId && !sName) continue;

          // Extract assigned employee IDs from rawShift.assignments
          const extractedEmpIds: string[] = [];
          if (Array.isArray(rawShift.assignments)) {
            for (const a of rawShift.assignments) {
              const rawId = typeof a === 'string' ? a.trim() : a && typeof a === 'object' && a.employeeId ? String(a.employeeId).trim() : '';
              if (!rawId) continue;
              if (a && typeof a === 'object' && a.upcomingShift && a.upcomingShift.effectiveDate && a.upcomingShift.effectiveDate <= businessDate) {
                continue; // Transferred to upcomingShift.shiftId
              }
              if (a && typeof a === 'object' && a.status && a.status !== 'ACTIVE') {
                continue;
              }
              // Do not let legacy shifts_data / shifts_vps_data override an employee's authoritative public.shift_assignments row
              if (!assignedEmployeesFromTable.has(rawId.toLowerCase())) {
                extractedEmpIds.push(rawId);
              }
            }
          }

          // Match by ID or by shiftName
          let existing = byId.get(sId);
          if (!existing) {
            existing = Array.from(byId.values()).find(
              (item) => item.shiftName.trim().toLowerCase() === sName.trim().toLowerCase()
            );
          }

          if (existing) {
            // Only merge fallback assignments from shifts_vps_data (or if public.shifts had none)
            if (settingKey === 'shifts_vps_data' || dbShiftIds.size === 0) {
              const mergedAssign = new Set([...(existing.assignments || []), ...extractedEmpIds]);
              existing.assignments = Array.from(mergedAssign);
              existing.assignedEmployeeCount = existing.assignments.length;
            }
            // Never allow legacy shifts_data to overwrite authoritative public.shifts start_time / end_time!
            if (!dbShiftIds.has(existing.id)) {
              if (rawShift.startTime) existing.startTime = String(rawShift.startTime).slice(0, 5);
              if (rawShift.endTime) existing.endTime = String(rawShift.endTime).slice(0, 5);
              if (rawShift.gracePeriodMins !== undefined) existing.gracePeriodMins = Number(rawShift.gracePeriodMins);
            }
          } else if (sId && (settingKey === 'shifts_vps_data' || dbShiftIds.size === 0)) {
            byId.set(sId, {
              id: sId,
              shiftName: sName,
              startTime: String(rawShift.startTime || '09:00').slice(0, 5),
              endTime: String(rawShift.endTime || '18:00').slice(0, 5),
              breakDurationMins: Number(rawShift.breakDurationMins) || 45,
              workingHours: Number(rawShift.workingHours) || 8.0,
              gracePeriodMins: Number(rawShift.gracePeriodMins) || 40,
              color: String(rawShift.color || '#0E7490'),
              assignedEmployeeCount: extractedEmpIds.length,
              assignments: extractedEmpIds,
            });
          }
        }
      }
    } catch {
      // Ignore if company_settings query fails
    }

    const result = Array.from(byId.values());
    this.shiftsCache.set(cacheKey, {
      expiresAt: Date.now() + 10_000,
      shifts: result,
    });
    return result;
  }

  resolveEmployeeShiftFromList(
    employee: { id?: string; employeeId: string; workShift?: string },
    shifts: ShiftRecord[]
  ): ShiftRecord {
    const empCode = String(employee.employeeId || '').trim();
    const empUuid = String(employee.id || '').trim();
    const empWorkShift = String(employee.workShift || '').trim();

    // 1. Check explicit shift_assignments / assignments list on shifts
    const byAssignment = shifts.find(
      (s) =>
        Array.isArray(s.assignments) &&
        s.assignments.some(
          (id) =>
            id.toLowerCase() === empCode.toLowerCase() ||
            (empUuid && id.toLowerCase() === empUuid.toLowerCase())
        )
    );
    if (byAssignment) return byAssignment;

    // 2. Check employee.workShift by exact ID or Shift Name
    if (empWorkShift) {
      const cleanWS = empWorkShift.toLowerCase();
      const byExactWorkShift = shifts.find(
        (s) =>
          s.id.toLowerCase() === cleanWS ||
          s.shiftName.trim().toLowerCase() === cleanWS
      );
      if (byExactWorkShift) return byExactWorkShift;

      const byPartialWorkShift = shifts.find(
        (s) =>
          s.shiftName.toLowerCase().includes(cleanWS) ||
          cleanWS.includes(s.shiftName.toLowerCase())
      );
      if (byPartialWorkShift) return byPartialWorkShift;
    }

    // 3. Fallback to first configured shift or default Day Shift (09:00 AM - 06:00 PM)
    return (
      shifts[0] || {
        id: 'SH-DEFAULT',
        shiftName: 'General Shift (09:00 AM - 06:00 PM)',
        startTime: '09:00',
        endTime: '18:00',
        breakDurationMins: 60,
        workingHours: 8,
        gracePeriodMins: 40,
        color: '#0E7490',
      }
    );
  }

  async resolveEmployeeShift(
    employee: { id?: string; employeeId: string; workShift?: string },
    businessDate = new Date().toISOString().slice(0, 10),
    companyId = 'company-a'
  ): Promise<ShiftRecord> {
    // Self-heal if a caller accidentally passes (employee, companyId, businessDate)
    const isoDateRe = /^\d{4}-\d{2}-\d{2}$/;
    let resolvedDate = businessDate;
    let resolvedCompany = companyId;
    if (!isoDateRe.test(String(resolvedDate || '')) && isoDateRe.test(String(resolvedCompany || ''))) {
      resolvedDate = companyId;
      resolvedCompany = businessDate || 'company-a';
    }
    const shifts = await this.getShifts(resolvedCompany, resolvedDate);
    return this.resolveEmployeeShiftFromList(employee, shifts);
  }

  async getShiftById(id: string, companyId = 'company-a'): Promise<ShiftRecord | null> {
    if (!id) return null;
    const all = await this.getShifts(companyId);
    return all.find((s) => s.id === id) || null;
  }

  async createShift(data: Partial<ShiftRecord>, companyId = 'company-a'): Promise<ShiftRecord> {
    let row: any = null;
    try {
      const insRes = await query(
        `INSERT INTO public.shifts (
           company_id, shift_name, start_time, end_time,
           break_duration_mins, working_hours, grace_period_mins, color
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         RETURNING *`,
        [
          companyId,
          data.shiftName || 'Shift',
          data.startTime || '09:00',
          data.endTime || '18:00',
          data.breakDurationMins || 45,
          data.workingHours || 8,
          data.gracePeriodMins || 40,
          data.color || '#0E7490',
        ]
      );
      row = insRes.rows[0] || null;
    } catch (sqlErr) {
      if (!isRealSupabaseConfigured()) throw sqlErr;
      const supabase = getSupabaseAdmin();
      const { data: sbRow, error } = await supabase
        .from('shifts')
        .insert({
          company_id: companyId,
          shift_name: data.shiftName || 'Shift',
          start_time: data.startTime || '09:00',
          end_time: data.endTime || '18:00',
          break_duration_mins: data.breakDurationMins || 45,
          working_hours: data.workingHours || 8,
          grace_period_mins: data.gracePeriodMins || 40,
          color: data.color || '#0E7490',
        })
        .select('*')
        .single();
      if (error || !sbRow) throw new Error(`Shift could not be saved: ${error?.message || 'No row returned'}`);
      row = sbRow;
    }
    if (!row) throw new Error('Shift could not be saved: No row returned');
    this.invalidateShiftCache();
    return {
      id: row.id,
      shiftName: data.shiftName || 'Shift',
      startTime: data.startTime || '09:00',
      endTime: data.endTime || '18:00',
      breakDurationMins: data.breakDurationMins || 45,
      workingHours: data.workingHours || 8.0,
      gracePeriodMins: data.gracePeriodMins || 40,
      color: data.color || '#0E7490',
      assignedEmployeeCount: 0,
      assignments: [],
    };
  }

  async assignEmployees(
    shiftId: string,
    employeeIds: string[],
    companyId = 'company-a',
    effectiveFrom = new Date().toISOString().slice(0, 10)
  ): Promise<ShiftRecord | null> {
    const shifts = await this.getShifts(companyId);
    const shift = shifts.find((s) => s.id === shiftId);
    if (!shift) return null;

    shift.assignments = Array.from(new Set(employeeIds));
    shift.assignedEmployeeCount = shift.assignments.length;

    const targetKeys = Array.from(new Set(employeeIds.map(id => String(id).trim().toLowerCase()).filter(Boolean)));
    if (targetKeys.length === 0) {
      return shift;
    }

    const previousDate = new Date(`${effectiveFrom}T12:00:00`);
    previousDate.setDate(previousDate.getDate() - 1);
    const effectiveTo = previousDate.toISOString().slice(0, 10);

    await withTransaction(async client => {
      const empRowsRes = await client.query<{ id: string; employee_id: string }>(
        `SELECT id::text, employee_id
           FROM public.employees
          WHERE company_id = $1
            AND (LOWER(id::text) = ANY($2::text[]) OR LOWER(employee_id) = ANY($2::text[]))`,
        [companyId, targetKeys]
      );
      const employeeDbIds = empRowsRes.rows.map(r => r.id);

      for (const employeeId of employeeDbIds) {
        await client.query(
          `UPDATE public.shift_assignments
              SET effective_to = $1::date, updated_at = NOW()
            WHERE company_id = $2
              AND employee_id = $3::uuid
              AND effective_from < $4::date
              AND (effective_to IS NULL OR effective_to >= $4::date)`,
          [effectiveTo, companyId, employeeId, effectiveFrom]
        );

        await client.query(
          `INSERT INTO public.shift_assignments (company_id, employee_id, shift_id, effective_from, effective_to, updated_at)
           VALUES ($1, $2::uuid, $3::uuid, $4::date, NULL, NOW())
           ON CONFLICT (employee_id, effective_from)
           DO UPDATE SET shift_id = EXCLUDED.shift_id, effective_to = NULL, updated_at = NOW()`,
          [companyId, employeeId, shiftId, effectiveFrom]
        );

        await client.query(
          `UPDATE public.employees
              SET work_shift = $2::text,
                  profile_data = COALESCE(profile_data, '{}'::jsonb) || jsonb_build_object('workShift', $2::text),
                  row_version = COALESCE(row_version, 1) + 1,
                  updated_at = NOW()
            WHERE id = $1::uuid`,
          [employeeId, shift.shiftName]
        );

        await reconcileAttendanceAfterShiftReassignment({
          companyId,
          employeeUuid: employeeId,
          shift: {
            id: shiftId,
            shiftName: shift.shiftName,
            startTime: shift.startTime,
            endTime: shift.endTime,
            gracePeriodMins: shift.gracePeriodMins,
          },
          effectiveFrom,
          client,
        });
      }
    });

    this.invalidateShiftCache();
    memoryCache.invalidatePattern('emp_');
    memoryCache.invalidatePattern('employees_');
    return shift;
  }
}

export const shiftRepository = new ShiftRepository();
