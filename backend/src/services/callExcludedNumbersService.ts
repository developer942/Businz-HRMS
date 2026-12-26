import { hasDatabaseTable, query } from '../config/database.js';
import {
  extractPhoneLast10,
  formatUtcToIstDisplay,
  normalizePhoneDigits,
} from '../repositories/callTrackingRepository.js';
import type {
  CallExcludedNumberRecord,
  CallExcludedNumbersResponse,
  CallTrackingAccessScope,
} from '../types/callTracking.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function canManageCompanyExcludedNumbers(scope: CallTrackingAccessScope): boolean {
  if (scope.canManageSettings) return true; // CEO / Admin
  const roleLower = String(scope.role || '').trim().toLowerCase();
  return (
    roleLower === 'hr' ||
    roleLower === 'hr manager' ||
    roleLower === 'hr admin' ||
    roleLower === 'human resources' ||
    roleLower.startsWith('hr ')
  );
}

function mapExcludedRow(r: any): CallExcludedNumberRecord {
  const createdIso = new Date(r.created_at).toISOString();
  return {
    id: String(r.id),
    companyId: String(r.company_id),
    scope: r.scope === 'company' ? 'company' : 'personal',
    employeeId: r.employee_id ? String(r.employee_id) : null,
    phoneNumber: String(r.phone_number),
    phoneLast10: String(r.phone_last10),
    label: r.label ? String(r.label) : null,
    createdByName: r.created_by_name ? String(r.created_by_name) : null,
    createdAt: createdIso,
    createdAtIst: formatUtcToIstDisplay(createdIso),
  };
}

class CallExcludedNumbersService {
  async ensureTableExists(): Promise<boolean> {
    return hasDatabaseTable('call_excluded_numbers').catch(() => false);
  }

  /**
   * Returns the effective excluded phone_last10 set for a specific employee
   * (union of company internal numbers + that employee's OWN personal numbers).
   * Used for strict server-side call & recording upload blocking AND phone sync.
   */
  async getEffectiveExcludedLast10Set(
    companyId: string,
    employeeUuid: string
  ): Promise<Set<string>> {
    const out = new Set<string>();
    if (!(await this.ensureTableExists())) return out;
    const res = await query<{ phone_last10: string }>(
      `SELECT phone_last10
       FROM public.call_excluded_numbers
       WHERE company_id = $1
         AND (
           scope = 'company'
           OR (scope = 'personal' AND employee_id = $2::uuid)
         )`,
      [companyId, employeeUuid]
    );
    for (const r of res.rows) {
      if (r.phone_last10) out.add(String(r.phone_last10));
    }
    return out;
  }

  /**
   * Lists excluded numbers with strict privacy enforcement:
   * - Company internal numbers: visible to all company roles; editable ONLY by CEO & HR.
   * - Personal numbers: ONLY the owning employee sees their own personal numbers.
   * - Managers / CEO / HR see ONLY the COUNT of each staff member's personal numbers,
   *   NEVER the actual personal phone numbers or labels.
   */
  async listExcludedNumbers(
    scope: CallTrackingAccessScope
  ): Promise<CallExcludedNumbersResponse> {
    const canManageCompany = canManageCompanyExcludedNumbers(scope);
    if (!(await this.ensureTableExists())) {
      return {
        canManageCompanyNumbers: canManageCompany,
        companyNumbers: [],
        myPersonalNumbers: [],
        teamPersonalCounts: [],
      };
    }

    const companyRes = await query(
      `SELECT * FROM public.call_excluded_numbers
       WHERE company_id = $1 AND scope = 'company'
       ORDER BY created_at DESC`,
      [scope.companyId]
    );

    const myPersonalRes = scope.employeeUuid
      ? await query(
          `SELECT * FROM public.call_excluded_numbers
           WHERE company_id = $1 AND scope = 'personal' AND employee_id = $2::uuid
           ORDER BY created_at DESC`,
          [scope.companyId, scope.employeeUuid]
        )
      : { rows: [] };

    // Managers (team scope) and CEO/HR (all scope) see COUNTS ONLY of personal numbers
    let teamPersonalCounts: Array<{
      employeeId: string;
      employeeCode: string;
      employeeName: string;
      department: string;
      personalExcludedCount: number;
    }> = [];

    if (scope.level === 'all' || scope.level === 'team') {
      const params: unknown[] = [scope.companyId];
      let teamFilter = '';
      if (scope.level === 'team') {
        const ids = scope.allowedEmployeeUuids || [];
        if (ids.length === 0) {
          teamFilter = ' AND 1 = 0';
        } else {
          params.push(ids);
          teamFilter = ` AND cen.employee_id = ANY($${params.length}::uuid[])`;
        }
      }
      const countsRes = await query(
        `SELECT
           cen.employee_id,
           COALESCE(e.employee_id, '') AS employee_code,
           TRIM(CONCAT(COALESCE(e.first_name, ''), ' ', COALESCE(e.last_name, ''))) AS employee_name,
           COALESCE(d.name, 'General') AS department_name,
           COUNT(*)::int AS personal_count
         FROM public.call_excluded_numbers cen
         LEFT JOIN public.employees e ON e.id = cen.employee_id AND e.company_id = cen.company_id
         LEFT JOIN public.departments d ON d.id = e.department_id
         WHERE cen.company_id = $1
           AND cen.scope = 'personal'
           ${teamFilter}
         GROUP BY cen.employee_id, e.employee_id, e.first_name, e.last_name, d.name
         ORDER BY personal_count DESC, employee_name ASC`,
        params
      );
      teamPersonalCounts = countsRes.rows.map((r: any) => ({
        employeeId: String(r.employee_id),
        employeeCode: String(r.employee_code || ''),
        employeeName: String(r.employee_name || 'Employee').trim(),
        department: String(r.department_name || 'General'),
        personalExcludedCount: Number(r.personal_count || 0),
      }));
    }

    return {
      canManageCompanyNumbers: canManageCompany,
      companyNumbers: companyRes.rows.map(mapExcludedRow),
      myPersonalNumbers: myPersonalRes.rows.map(mapExcludedRow),
      teamPersonalCounts,
    };
  }

  async addExcludedNumber(
    scope: CallTrackingAccessScope,
    userId: string | undefined,
    input: {
      scope: 'company' | 'personal';
      phoneNumber: string;
      label?: string | null;
    }
  ): Promise<CallExcludedNumberRecord> {
    const cleanPhone = String(input.phoneNumber || '').trim();
    const digits = normalizePhoneDigits(cleanPhone);
    const last10 = extractPhoneLast10(cleanPhone);
    if (digits.length < 7 || last10.length < 7) {
      throw Object.assign(
        new Error('Please enter a valid phone number with at least 7 digits.'),
        { statusCode: 400, code: 'INVALID_PHONE_NUMBER' }
      );
    }

    if (input.scope === 'company') {
      if (!canManageCompanyExcludedNumbers(scope)) {
        throw Object.assign(
          new Error('Only CEO or HR can add company internal excluded numbers.'),
          { statusCode: 403, code: 'COMPANY_EXCLUDE_FORBIDDEN' }
        );
      }
    } else if (!scope.employeeUuid) {
      throw Object.assign(
        new Error('No employee profile linked to your login account.'),
        { statusCode: 400, code: 'EMPLOYEE_PROFILE_REQUIRED' }
      );
    }

    const ownerEmpId = input.scope === 'personal' ? scope.employeeUuid : null;
    const safeUserId = userId && UUID_REGEX.test(userId) ? userId : null;
    const cleanLabel = input.label ? String(input.label).trim().slice(0, 120) : null;

    // Idempotent upsert on duplicate phone_last10 in same scope
    const existing =
      input.scope === 'company'
        ? await query(
            `SELECT * FROM public.call_excluded_numbers
             WHERE company_id = $1 AND scope = 'company' AND phone_last10 = $2
             LIMIT 1`,
            [scope.companyId, last10]
          )
        : await query(
            `SELECT * FROM public.call_excluded_numbers
             WHERE company_id = $1 AND scope = 'personal' AND employee_id = $2::uuid AND phone_last10 = $3
             LIMIT 1`,
            [scope.companyId, ownerEmpId, last10]
          );

    if (existing.rows[0]) {
      return mapExcludedRow(existing.rows[0]);
    }

    const ins = await query(
      `INSERT INTO public.call_excluded_numbers (
         company_id, scope, employee_id, phone_number, phone_normalized, phone_last10,
         label, created_by_user_id, created_by_name
       )
       VALUES ($1, $2, $3::uuid, $4, $5, $6, $7, $8::uuid, $9)
       RETURNING *`,
      [
        scope.companyId,
        input.scope,
        ownerEmpId,
        cleanPhone.slice(0, 40),
        digits.slice(0, 40),
        last10,
        cleanLabel,
        safeUserId,
        scope.employeeName || 'User',
      ]
    );
    return mapExcludedRow(ins.rows[0]);
  }

  async deleteExcludedNumber(
    scope: CallTrackingAccessScope,
    id: string
  ): Promise<{ deleted: boolean }> {
    if (!UUID_REGEX.test(id)) {
      throw Object.assign(new Error('Invalid excluded number ID.'), {
        statusCode: 400,
        code: 'INVALID_ID',
      });
    }

    const existingRes = await query(
      `SELECT id, scope, employee_id FROM public.call_excluded_numbers
       WHERE company_id = $1 AND id = $2::uuid
       LIMIT 1`,
      [scope.companyId, id]
    );
    const row = existingRes.rows[0];
    if (!row) {
      throw Object.assign(new Error('Excluded number not found.'), {
        statusCode: 404,
        code: 'EXCLUDED_NUMBER_NOT_FOUND',
      });
    }

    if (row.scope === 'company') {
      if (!canManageCompanyExcludedNumbers(scope)) {
        throw Object.assign(
          new Error('Only CEO or HR can remove company internal excluded numbers.'),
          { statusCode: 403, code: 'COMPANY_EXCLUDE_FORBIDDEN' }
        );
      }
    } else {
      // STRICT PRIVACY: Only the owning employee can remove their own personal excluded number
      if (!scope.employeeUuid || String(row.employee_id) !== scope.employeeUuid) {
        throw Object.assign(
          new Error('You can only manage your own personal excluded numbers.'),
          { statusCode: 403, code: 'PERSONAL_EXCLUDE_FORBIDDEN' }
        );
      }
    }

    const del = await query(
      `DELETE FROM public.call_excluded_numbers WHERE company_id = $1 AND id = $2::uuid`,
      [scope.companyId, id]
    );
    return { deleted: (del.rowCount || 0) > 0 };
  }
}

export const callExcludedNumbersService = new CallExcludedNumbersService();
