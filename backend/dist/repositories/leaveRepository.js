import { isRealSupabaseConfigured } from '../config/supabase.js';
import { query } from '../config/database.js';
import { employeeRepository } from './employeeRepository.js';
import { getTodayKolkata, REQUEST_REASON_ERROR_MESSAGE, validateRequestReason } from '../utils/requestValidation.js';
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (val) => UUID_REGEX.test(String(val || '').trim());
const toDatabaseLeaveType = (leaveType) => {
    const rawType = (leaveType || '').toLowerCase();
    if (rawType.includes('sick'))
        return 'Sick Leave';
    if (rawType.includes('emergency'))
        return 'Emergency Leave';
    if (rawType.includes('unpaid') || rawType.includes('loss') || rawType.includes('lop') || rawType.includes('lwp'))
        return 'Unpaid Leave';
    if (rawType.includes('wfh') || rawType.includes('home'))
        return 'Work From Home';
    if (rawType.includes('paid') || rawType.includes('earn') || rawType.includes('annual'))
        return 'Paid Leave';
    return 'Casual Leave';
};
const isWfhLeaveType = (leaveType) => {
    const lt = String(leaveType || '').toLowerCase().trim();
    return (lt.includes('work from home') ||
        lt === 'wfh' ||
        lt.includes('wfh') ||
        lt.includes('wfo') ||
        lt.includes('field visit') ||
        lt.includes('on duty'));
};
const isExplicitUnpaidType = (leaveType) => {
    const lt = String(leaveType || '').toLowerCase().trim();
    return lt.includes('unpaid') || lt.includes('lwp') || lt.includes('loss of pay') || lt.includes('without pay') || lt === 'lop';
};
const isMatchingPolicyLeaveType = (reqType, policyType) => {
    if (!reqType || !policyType)
        return false;
    const r = reqType.toLowerCase().trim();
    const p = policyType.toLowerCase().trim();
    if (r === p)
        return true;
    if (isWfhLeaveType(r) || isWfhLeaveType(p))
        return isWfhLeaveType(r) && isWfhLeaveType(p);
    if (isExplicitUnpaidType(r) || isExplicitUnpaidType(p))
        return isExplicitUnpaidType(r) && isExplicitUnpaidType(p);
    const rClean = r.replace(/[^a-z0-9]/g, '');
    const pClean = p.replace(/[^a-z0-9]/g, '');
    if (rClean === pClean)
        return true;
    const groups = [
        ['sick', 'sl', 'medical'],
        ['earned', 'el', 'annual', 'privilege', 'pl', 'paid leave', 'paid'],
        ['casual', 'cl'],
        ['maternity'],
        ['paternity'],
    ];
    return groups.some((tokens) => tokens.some((t) => r === t || r.includes(t)) && tokens.some((t) => p === t || p.includes(t)));
};
const normalizeDateStr = (val) => {
    if (!val)
        return '';
    const s = String(val).trim();
    if (/^\d{4}-\d{2}-\d{2}/.test(s))
        return s.slice(0, 10);
    const m = s.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
    if (m)
        return `${m[3]}-${m[2]}-${m[1]}`;
    return '';
};
const isPolicyApplicableToEmp = (policy, emp, employeeId) => {
    if (!policy || String(policy.status || '').toLowerCase() !== 'active')
        return false;
    const normId = String(emp?.employeeId || employeeId || '').trim().toLowerCase();
    const empDept = String(emp?.department || '').trim().toLowerCase();
    const empDesig = String(emp?.designation || '').trim().toLowerCase();
    const empType = String(emp?.employmentType || emp?.employment_type || '').trim().toLowerCase();
    const empGender = String(emp?.gender || '').trim().toLowerCase();
    if (policy.applicableEmployees && policy.applicableEmployees !== 'ALL' && Array.isArray(policy.applicableEmployees) && policy.applicableEmployees.length > 0) {
        if (!policy.applicableEmployees.some((id) => String(id).trim().toLowerCase() === normId))
            return false;
    }
    if (policy.applicableDepartments && policy.applicableDepartments !== 'ALL' && Array.isArray(policy.applicableDepartments) && policy.applicableDepartments.length > 0 && empDept) {
        if (!policy.applicableDepartments.some((d) => String(d).trim().toLowerCase() === empDept))
            return false;
    }
    if (policy.applicableDesignations && policy.applicableDesignations !== 'ALL' && Array.isArray(policy.applicableDesignations) && policy.applicableDesignations.length > 0 && empDesig) {
        if (!policy.applicableDesignations.some((d) => String(d).trim().toLowerCase() === empDesig))
            return false;
    }
    if (policy.applicableEmploymentType && policy.applicableEmploymentType !== 'ALL') {
        const target = String(policy.applicableEmploymentType).trim().toLowerCase();
        const isProv = empType.includes('provisional') || empType.includes('probation');
        if (target === 'provisional' || target === 'probation') {
            if (!isProv)
                return false;
        }
        else if (target === 'confirmed' || target === 'permanent') {
            if (isProv)
                return false;
        }
        else if (empType) {
            const cleanTarget = target.replace(/[^a-z0-9]/g, '');
            const cleanEmp = empType.replace(/[^a-z0-9]/g, '');
            if (!(empType === target || cleanEmp === cleanTarget || empType.includes(target) || target.includes(empType)))
                return false;
        }
    }
    if (policy.applicableGender && policy.applicableGender !== 'ALL' && empGender) {
        if (empGender !== String(policy.applicableGender).trim().toLowerCase())
            return false;
    }
    return true;
};
const buildLeaveMatchKey = (employeeId, startDate, endDate) => {
    const emp = String(employeeId || '').trim().toLowerCase();
    const s = normalizeDateStr(startDate);
    const e = normalizeDateStr(endDate) || s;
    if (!emp || !s)
        return '';
    return `${emp}|${s}|${e}`;
};
const toIsoOrUndefined = (val) => {
    if (!val)
        return undefined;
    if (val instanceof Date)
        return Number.isNaN(val.getTime()) ? undefined : val.toISOString();
    const str = String(val).trim();
    return str || undefined;
};
const resolveEffectiveDaysCount = (sqlDays, metaDays) => {
    const nSql = Number(sqlDays);
    const nMeta = Number(metaDays);
    // public.leave_requests.days_count is INTEGER (e.g. 1 for a 0.5 half-day request),
    // while company_settings.leave_requests_data preserves fractional half-day counts (0.5, 1.5).
    if (Number.isFinite(nMeta) && nMeta > 0 && Number.isFinite(nSql) && nSql > 0 && Math.abs(nMeta - nSql) <= 0.5) {
        return nMeta;
    }
    if (Number.isFinite(nSql) && nSql > 0)
        return nSql;
    if (Number.isFinite(nMeta) && nMeta > 0)
        return nMeta;
    return 1;
};
export class LeaveRepository {
    async readLeaveSettingsBlob(companyId = 'company-a') {
        try {
            const res = await query(`SELECT setting_val
           FROM public.company_settings
          WHERE company_id = $1
            AND setting_key = 'leave_requests_data'
          LIMIT 1`, [companyId]);
            const val = res.rows?.[0]?.setting_val;
            return Array.isArray(val) ? [...val] : [];
        }
        catch (err) {
            console.warn('[LeaveRepository] Could not read company_settings.leave_requests_data:', err);
            return [];
        }
    }
    async saveLeaveSettingsBlob(list, companyId = 'company-a') {
        await query(`INSERT INTO public.company_settings (company_id, setting_key, setting_val, updated_at)
       VALUES ($2, 'leave_requests_data', $1::jsonb, NOW())
       ON CONFLICT (company_id, setting_key)
       DO UPDATE SET setting_val = EXCLUDED.setting_val, updated_at = NOW()`, [JSON.stringify(list), companyId]);
    }
    async syncApprovedWfhAttendance(employeeUuid, startDate, endDate, companyId = 'company-a') {
        const start = normalizeDateStr(startDate);
        const end = normalizeDateStr(endDate) || start;
        if (!employeeUuid || !start)
            return;
        const cur = new Date(`${start}T12:00:00Z`);
        const endObj = new Date(`${end}T12:00:00Z`);
        if (Number.isNaN(cur.getTime()) || Number.isNaN(endObj.getTime()))
            return;
        let guard = 0;
        while (cur <= endObj && guard < 62) {
            const iso = cur.toISOString().slice(0, 10);
            try {
                const existing = await query(`SELECT id::text AS id
             FROM public.attendance_records
            WHERE company_id = $1 AND employee_id = $2::uuid AND date = $3::date
            LIMIT 1`, [companyId, employeeUuid, iso]);
                if (existing.rows?.[0]?.id) {
                    await query(`UPDATE public.attendance_records
                SET status = 'Work From Home'::hr_attendance_status,
                    late_status = 'N/A',
                    late_duration_minutes = 0,
                    updated_at = NOW()
              WHERE id = $1::uuid AND company_id = $2`, [existing.rows[0].id, companyId]);
                }
                else {
                    await query(`INSERT INTO public.attendance_records
               (company_id, employee_id, date, shift_date, status, late_status, method)
             VALUES ($1, $2::uuid, $3::date, $3::date, 'Work From Home'::hr_attendance_status, 'N/A', 'Manual Punch')`, [companyId, employeeUuid, iso]);
                }
            }
            catch (err) {
                console.warn(`[LeaveRepository] Could not sync WFH attendance for ${iso}:`, err);
            }
            cur.setUTCDate(cur.getUTCDate() + 1);
            guard++;
        }
    }
    async getLeaves(filters) {
        try {
            const companyId = filters?.companyId ? String(filters.companyId).trim() : 'company-a';
            const [sqlRes, csList] = await Promise.all([
                query(`SELECT
             l.id::text AS id,
             l.employee_id::text AS employee_uuid,
             COALESCE(e.employee_id, l.employee_id::text) AS employee_code,
             TRIM(CONCAT_WS(' ', e.first_name, e.last_name)) AS employee_name,
             COALESCE(d.name, 'General') AS department,
             l.leave_type::text AS leave_type,
             TO_CHAR(l.start_date, 'YYYY-MM-DD') AS start_date,
             TO_CHAR(l.end_date, 'YYYY-MM-DD') AS end_date,
             COALESCE(l.days_count, 1) AS days_count,
             COALESCE(l.reason, '') AS reason,
             l.status::text AS status,
             TO_CHAR(COALESCE(l.applied_date, l.created_at::date), 'YYYY-MM-DD') AS applied_date,
             l.approved_by,
             l.approved_at,
             l.comment,
             l.created_at,
             l.updated_at
           FROM public.leave_requests l
           LEFT JOIN public.employees e ON e.id = l.employee_id
           LEFT JOIN public.departments d ON d.id = e.department_id
          WHERE l.company_id = $1
          ORDER BY l.created_at DESC`, [companyId]),
                this.readLeaveSettingsBlob(companyId),
            ]);
            const sqlRows = sqlRes.rows || [];
            const csById = new Map();
            const csBySpanKey = new Map();
            for (const item of csList) {
                if (!item || typeof item !== 'object')
                    continue;
                const itemId = String(item.id || '').trim();
                if (itemId && !csById.has(itemId))
                    csById.set(itemId, item);
                const spanKey = buildLeaveMatchKey(item.employeeId || item.employee_id, item.startDate || item.start_date, item.endDate || item.end_date);
                if (spanKey && !csBySpanKey.has(spanKey))
                    csBySpanKey.set(spanKey, item);
            }
            const seenIds = new Set();
            const seenSpanKeys = new Set();
            let leaves = [];
            if (sqlRows.length > 0) {
                // Authoritative SQL table `public.leave_requests` always governs status/approval,
                // enriched with Web policy metadata (full leaveType label, split paid/unpaid days, hrOverride).
                leaves = sqlRows.map((row) => {
                    const spanCodeKey = buildLeaveMatchKey(row.employee_code, row.start_date, row.end_date);
                    const spanUuidKey = buildLeaveMatchKey(row.employee_uuid, row.start_date, row.end_date);
                    const meta = csById.get(row.id) ||
                        (spanCodeKey ? csBySpanKey.get(spanCodeKey) : undefined) ||
                        (spanUuidKey ? csBySpanKey.get(spanUuidKey) : undefined);
                    seenIds.add(String(row.id));
                    if (meta?.id)
                        seenIds.add(String(meta.id));
                    if (spanCodeKey)
                        seenSpanKeys.add(spanCodeKey);
                    if (spanUuidKey)
                        seenSpanKeys.add(spanUuidKey);
                    const status = (row.status || 'Pending');
                    const isDecided = String(status).toLowerCase() !== 'pending';
                    return {
                        id: row.id,
                        employeeId: row.employee_code || row.employee_uuid,
                        employeeName: row.employee_name || meta?.employeeName || meta?.employee_name || 'Staff',
                        department: row.department || meta?.department || 'General',
                        leaveType: (meta?.leaveType && String(meta.leaveType).trim()) || row.leave_type || 'Casual Leave',
                        startDate: row.start_date,
                        endDate: row.end_date,
                        daysCount: resolveEffectiveDaysCount(row.days_count, meta?.daysCount ?? meta?.days_count),
                        reason: row.reason || meta?.reason || '',
                        status,
                        appliedDate: row.applied_date || meta?.appliedDate || meta?.applied_date || getTodayKolkata(),
                        approvedBy: row.approved_by || (isDecided ? meta?.approvedBy || meta?.approved_by : undefined),
                        approvedAt: toIsoOrUndefined(row.approved_at) ||
                            (isDecided ? toIsoOrUndefined(meta?.approvedAt || meta?.approved_at || row.updated_at) : undefined),
                        comment: row.comment ?? meta?.comment,
                        paidDaysCount: meta?.paidDaysCount,
                        unpaidDaysCount: meta?.unpaidDaysCount,
                        sandwichDays: meta?.sandwichDays,
                        isSandwichApplied: meta?.isSandwichApplied,
                        hrOverride: meta?.hrOverride,
                    };
                });
                // Append any non-duplicate legacy company_settings entries not yet present in public.leave_requests
                for (const d of csList) {
                    if (!d || typeof d !== 'object' || !d.id)
                        continue;
                    const idStr = String(d.id).trim();
                    const spanKey = buildLeaveMatchKey(d.employeeId || d.employee_id, d.startDate || d.start_date, d.endDate || d.end_date);
                    if (seenIds.has(idStr) || (spanKey && seenSpanKeys.has(spanKey)))
                        continue;
                    seenIds.add(idStr);
                    if (spanKey)
                        seenSpanKeys.add(spanKey);
                    leaves.push({
                        id: idStr,
                        employeeId: d.employeeId || d.employee_id,
                        employeeName: d.employeeName || d.employee_name || 'Staff',
                        department: d.department || 'General',
                        leaveType: d.leaveType || d.leave_type || 'Casual Leave',
                        startDate: normalizeDateStr(d.startDate || d.start_date) || d.startDate || d.start_date,
                        endDate: normalizeDateStr(d.endDate || d.end_date) || d.endDate || d.end_date,
                        daysCount: Number(d.daysCount || d.days_count) || 1,
                        reason: d.reason || '',
                        status: d.status || 'Pending',
                        appliedDate: d.appliedDate || d.applied_date || getTodayKolkata(),
                        approvedBy: d.approvedBy || d.approved_by,
                        approvedAt: d.approvedAt || d.approved_at,
                        comment: d.comment,
                        paidDaysCount: d.paidDaysCount,
                        unpaidDaysCount: d.unpaidDaysCount,
                        sandwichDays: d.sandwichDays,
                        isSandwichApplied: d.isSandwichApplied,
                        hrOverride: d.hrOverride,
                    });
                }
            }
            else if (csList.length > 0) {
                leaves = csList.map((d) => ({
                    id: d.id,
                    employeeId: d.employeeId || d.employee_id,
                    employeeName: d.employeeName || d.employee_name || 'Staff',
                    department: d.department || 'General',
                    leaveType: d.leaveType || d.leave_type || 'Casual Leave',
                    startDate: normalizeDateStr(d.startDate || d.start_date) || d.startDate || d.start_date,
                    endDate: normalizeDateStr(d.endDate || d.end_date) || d.endDate || d.end_date,
                    daysCount: Number(d.daysCount || d.days_count) || 1,
                    reason: d.reason || '',
                    status: d.status || 'Pending',
                    appliedDate: d.appliedDate || d.applied_date || getTodayKolkata(),
                    approvedBy: d.approvedBy || d.approved_by,
                    approvedAt: d.approvedAt || d.approved_at,
                    comment: d.comment,
                    paidDaysCount: d.paidDaysCount,
                    unpaidDaysCount: d.unpaidDaysCount,
                    sandwichDays: d.sandwichDays,
                    isSandwichApplied: d.isSandwichApplied,
                    hrOverride: d.hrOverride,
                }));
            }
            if (filters?.employeeId) {
                const emp = await employeeRepository.getEmployeeById(filters.employeeId, companyId).catch(() => null);
                const targetIds = new Set([
                    filters.employeeId,
                    emp?.employeeId,
                    emp?.id,
                ]
                    .filter(Boolean)
                    .map((v) => String(v).toLowerCase().trim()));
                const targetName = emp ? `${emp.firstName || ''} ${emp.lastName || ''}`.trim().toLowerCase() : '';
                leaves = leaves.filter((r) => {
                    const rEmp = String(r.employeeId || '').toLowerCase().trim();
                    const rName = String(r.employeeName || '').toLowerCase().trim();
                    return targetIds.has(rEmp) || (targetName && rName === targetName);
                });
            }
            if (filters?.status) {
                leaves = leaves.filter((r) => r.status?.toLowerCase() === filters.status?.toLowerCase());
            }
            return leaves;
        }
        catch (err) {
            console.warn('Database error in getLeaves:', err);
            return [];
        }
    }
    async createLeave(data) {
        if (!data.employeeId) {
            throw new Error('employeeId is required to apply for leave');
        }
        const reasonValidation = validateRequestReason(data.reason);
        if (!reasonValidation.valid) {
            throw new Error(reasonValidation.error || REQUEST_REASON_ERROR_MESSAGE);
        }
        const companyId = data.companyId ? String(data.companyId).trim() : 'company-a';
        const emp = await employeeRepository.getEmployeeById(data.employeeId, companyId).catch(() => null);
        if (isRealSupabaseConfigured() && !emp) {
            throw Object.assign(new Error('Employee not found in the active company.'), { statusCode: 404, code: 'EMPLOYEE_NOT_FOUND' });
        }
        const effectiveCompanyId = emp?.companyId || companyId;
        const empName = emp ? `${emp.firstName} ${emp.lastName}`.trim() : data.employeeId;
        const canonicalEmpCode = emp?.employeeId || data.employeeId;
        const todayStr = getTodayKolkata();
        const startDate = normalizeDateStr(data.startDate) || todayStr;
        const endDate = normalizeDateStr(data.endDate) || startDate;
        const s = new Date(`${startDate}T12:00:00Z`);
        const e = new Date(`${endDate}T12:00:00Z`);
        const diffTime = Math.abs(e.getTime() - s.getTime());
        const computedDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24)) + 1;
        const newRecord = {
            id: `LV-${Date.now()}`,
            employeeId: canonicalEmpCode,
            employeeName: empName,
            department: emp?.department || 'General',
            leaveType: data.leaveType || 'Casual Leave',
            startDate,
            endDate,
            daysCount: data.daysCount || computedDays || 1,
            reason: reasonValidation.value,
            status: 'Pending',
            appliedDate: todayStr,
        };
        if (isRealSupabaseConfigured()) {
            // 1. Insert into authoritative public.leave_requests FIRST so Web & Mobile share the exact PostgreSQL UUID.
            if (emp?.id) {
                const sqlDaysCount = Math.max(1, Math.round(Number(newRecord.daysCount) || 1));
                const insertRes = await query(`INSERT INTO public.leave_requests
             (company_id, employee_id, leave_type, start_date, end_date, days_count, reason, status, applied_date)
           VALUES
             ($1, $2::uuid, $3::hr_leave_type, $4::date, $5::date, $6::integer, $7, 'Pending'::hr_request_status, $8::date)
           RETURNING
             id::text AS id,
             TO_CHAR(applied_date, 'YYYY-MM-DD') AS applied_date`, [
                    effectiveCompanyId,
                    emp.id,
                    toDatabaseLeaveType(newRecord.leaveType),
                    newRecord.startDate,
                    newRecord.endDate,
                    sqlDaysCount,
                    newRecord.reason,
                    newRecord.appliedDate,
                ]);
                if (insertRes.rows?.[0]?.id) {
                    newRecord.id = insertRes.rows[0].id;
                    if (insertRes.rows[0].applied_date) {
                        newRecord.appliedDate = insertRes.rows[0].applied_date;
                    }
                }
            }
            // 2. Mirror the exact UUID record into company_settings.leave_requests_data for Web rich metadata sync.
            try {
                const currentList = await this.readLeaveSettingsBlob(effectiveCompanyId);
                const filtered = currentList.filter((item) => String(item?.id || '').trim() !== newRecord.id);
                filtered.unshift(newRecord);
                await this.saveLeaveSettingsBlob(filtered, effectiveCompanyId);
            }
            catch (err) {
                console.warn('[LeaveRepository] Could not mirror new leave to company_settings:', err);
            }
        }
        return newRecord;
    }
    async updateLeaveStatus(id, status, approverName, comment, companyId = 'company-a') {
        const cleanId = String(id || '').trim();
        if (!cleanId || !isRealSupabaseConfigured()) {
            return null;
        }
        const approvedAt = new Date().toISOString();
        const cleanComment = typeof comment === 'string' && comment.trim().length > 0 ? comment.trim() : null;
        // 1. Read company_settings.leave_requests_data to capture rich metadata & legacy LV-... IDs.
        const csList = await this.readLeaveSettingsBlob(companyId);
        const csTarget = csList.find((l) => String(l?.id || '').trim() === cleanId);
        // 2. ALWAYS update authoritative public.leave_requests table (never early-return before SQL update).
        let sqlRow = null;
        const runLeaveSqlUpdate = async (sqlText, params) => {
            try {
                return await query(sqlText, params);
            }
            catch (err) {
                // Handle schema.sql environments where leave_requests.approved_by is UUID instead of TEXT
                if (err?.code === '22P02' && String(err?.message || '').toLowerCase().includes('uuid')) {
                    const fallbackParams = [...params];
                    fallbackParams[1] = isUuid(String(params[1] || '')) ? params[1] : null;
                    return await query(sqlText, fallbackParams);
                }
                throw err;
            }
        };
        if (isUuid(cleanId)) {
            const sqlRes = await runLeaveSqlUpdate(`UPDATE public.leave_requests
            SET status = $1::hr_request_status,
                approved_by = $2,
                approved_at = $3::timestamptz,
                comment = COALESCE($4, comment),
                updated_at = NOW()
          WHERE id = $5::uuid
            AND company_id = $6
        RETURNING
          id::text AS id,
          employee_id::text AS employee_uuid,
          leave_type::text AS leave_type,
          TO_CHAR(start_date, 'YYYY-MM-DD') AS start_date,
          TO_CHAR(end_date, 'YYYY-MM-DD') AS end_date,
          COALESCE(days_count, 1) AS days_count,
          COALESCE(reason, '') AS reason,
          status::text AS status,
          TO_CHAR(COALESCE(applied_date, created_at::date), 'YYYY-MM-DD') AS applied_date,
          approved_by,
          approved_at,
          comment`, [status, approverName, approvedAt, cleanComment, cleanId, companyId]);
            sqlRow = sqlRes.rows?.[0] || null;
        }
        else if (csTarget) {
            // Legacy non-UUID ID in company_settings: resolve matching row in public.leave_requests by employee + date span.
            const targetEmpRef = String(csTarget.employeeId || csTarget.employee_id || '').trim();
            const targetStart = normalizeDateStr(csTarget.startDate || csTarget.start_date);
            const targetEnd = normalizeDateStr(csTarget.endDate || csTarget.end_date) || targetStart;
            if (targetEmpRef && targetStart) {
                const emp = await employeeRepository.getEmployeeById(targetEmpRef, companyId).catch(() => null);
                if (emp?.id) {
                    const sqlRes = await runLeaveSqlUpdate(`UPDATE public.leave_requests
                SET status = $1::hr_request_status,
                    approved_by = $2,
                    approved_at = $3::timestamptz,
                    comment = COALESCE($4, comment),
                    updated_at = NOW()
              WHERE employee_id = $5::uuid
                AND start_date = $6::date
                AND end_date = $7::date
                AND company_id = $8
            RETURNING
              id::text AS id,
              employee_id::text AS employee_uuid,
              leave_type::text AS leave_type,
              TO_CHAR(start_date, 'YYYY-MM-DD') AS start_date,
              TO_CHAR(end_date, 'YYYY-MM-DD') AS end_date,
              COALESCE(days_count, 1) AS days_count,
              COALESCE(reason, '') AS reason,
              status::text AS status,
              TO_CHAR(COALESCE(applied_date, created_at::date), 'YYYY-MM-DD') AS applied_date,
              approved_by,
              approved_at,
              comment`, [status, approverName, approvedAt, cleanComment, emp.id, targetStart, targetEnd, companyId]);
                    sqlRow = sqlRes.rows?.[0] || null;
                }
            }
        }
        if (!sqlRow && !csTarget) {
            return null;
        }
        // 3. Resolve employee code/name/department for the response & company_settings sync.
        let empMeta = null;
        if (sqlRow?.employee_uuid) {
            try {
                const empRes = await query(`SELECT e.employee_id,
                  TRIM(CONCAT_WS(' ', e.first_name, e.last_name)) AS employee_name,
                  COALESCE(d.name, 'General') AS department
             FROM public.employees e
             LEFT JOIN public.departments d ON d.id = e.department_id
            WHERE e.id = $1::uuid AND e.company_id = $2
            LIMIT 1`, [sqlRow.employee_uuid, companyId]);
                empMeta = empRes.rows?.[0] || null;
            }
            catch (err) {
                console.warn('[LeaveRepository] Could not resolve employee metadata for leave decision:', err);
            }
        }
        const updatedRecord = {
            ...(csTarget && typeof csTarget === 'object' ? csTarget : {}),
            id: sqlRow?.id || csTarget?.id || cleanId,
            employeeId: empMeta?.employee_id || csTarget?.employeeId || csTarget?.employee_id || sqlRow?.employee_uuid || '',
            employeeName: empMeta?.employee_name || csTarget?.employeeName || csTarget?.employee_name || 'Staff',
            department: empMeta?.department || csTarget?.department || 'General',
            leaveType: (csTarget?.leaveType && String(csTarget.leaveType).trim()) || sqlRow?.leave_type || 'Casual Leave',
            startDate: sqlRow?.start_date || normalizeDateStr(csTarget?.startDate || csTarget?.start_date) || '',
            endDate: sqlRow?.end_date || normalizeDateStr(csTarget?.endDate || csTarget?.end_date) || '',
            daysCount: resolveEffectiveDaysCount(sqlRow?.days_count, csTarget?.daysCount ?? csTarget?.days_count),
            reason: sqlRow?.reason ?? csTarget?.reason ?? '',
            status,
            appliedDate: sqlRow?.applied_date || csTarget?.appliedDate || csTarget?.applied_date || getTodayKolkata(),
            approvedBy: approverName,
            approvedAt,
            comment: cleanComment ?? sqlRow?.comment ?? csTarget?.comment,
        };
        // 4. Synchronize company_settings.leave_requests_data so Web & Mobile stay 100% consistent.
        try {
            const targetSpanKey = buildLeaveMatchKey(updatedRecord.employeeId, updatedRecord.startDate, updatedRecord.endDate);
            let matchedAny = false;
            const nextList = csList.map((item) => {
                if (!item || typeof item !== 'object')
                    return item;
                const itemId = String(item.id || '').trim();
                const itemSpanKey = buildLeaveMatchKey(item.employeeId || item.employee_id, item.startDate || item.start_date, item.endDate || item.end_date);
                const isMatch = itemId === cleanId ||
                    itemId === updatedRecord.id ||
                    (targetSpanKey !== '' && itemSpanKey === targetSpanKey);
                if (!isMatch)
                    return item;
                matchedAny = true;
                return {
                    ...item,
                    id: updatedRecord.id,
                    employeeId: updatedRecord.employeeId,
                    employeeName: updatedRecord.employeeName,
                    department: updatedRecord.department,
                    status,
                    approvedBy: approverName,
                    approvedAt,
                    ...(cleanComment ? { comment: cleanComment } : {}),
                };
            });
            if (!matchedAny) {
                nextList.unshift(updatedRecord);
            }
            await this.saveLeaveSettingsBlob(nextList, companyId);
        }
        catch (err) {
            console.warn('[LeaveRepository] Could not mirror leave status to company_settings:', err);
        }
        // 5. If approving a Work From Home leave, mirror Web's automatic WFH attendance upsert.
        if (status === 'Approved' && isWfhLeaveType(updatedRecord.leaveType) && sqlRow?.employee_uuid) {
            await this.syncApprovedWfhAttendance(sqlRow.employee_uuid, updatedRecord.startDate, updatedRecord.endDate, companyId);
        }
        return updatedRecord;
    }
    async getLeaveBalances(employeeId, companyId = 'company-a') {
        const emp = await employeeRepository.getEmployeeById(employeeId, companyId).catch(() => null);
        const canonicalEmpCode = emp?.employeeId || employeeId;
        const empLeavesAll = await this.getLeaves({ employeeId: canonicalEmpCode, companyId });
        let masterPolicies = [];
        let legacyPolicies = [];
        let holidays = [];
        let attendanceRows = [];
        if (isRealSupabaseConfigured()) {
            try {
                const settingsRes = await query(`SELECT setting_key, setting_val
             FROM public.company_settings
            WHERE company_id = $1
              AND setting_key IN ('master_leave_policies_data', 'leave_policies_data', 'holiday_policies_data', 'holidays_data', 'holidays')`, [companyId]);
                for (const row of settingsRes.rows || []) {
                    if (row.setting_key === 'master_leave_policies_data' && Array.isArray(row.setting_val)) {
                        masterPolicies = row.setting_val;
                    }
                    else if (row.setting_key === 'leave_policies_data' && Array.isArray(row.setting_val)) {
                        legacyPolicies = row.setting_val;
                    }
                    else if ((row.setting_key === 'holiday_policies_data' || row.setting_key === 'holidays_data' || row.setting_key === 'holidays') &&
                        Array.isArray(row.setting_val) &&
                        holidays.length === 0) {
                        holidays = row.setting_val;
                    }
                }
            }
            catch (err) {
                console.warn('[LeaveRepository] Could not load leave policies from company_settings:', err);
            }
            try {
                if (emp?.id) {
                    const attRes = await query(`SELECT date, shift_date, status, check_in, check_out
               FROM public.attendance_records
              WHERE company_id = $1 AND employee_id = $2::uuid
              ORDER BY date DESC
              LIMIT 400`, [companyId, emp.id]);
                    attendanceRows = attRes.rows || [];
                }
            }
            catch (err) {
                console.warn('[LeaveRepository] Could not load employee attendance for LOP computation:', err);
            }
        }
        // Build category quota map identically to Web HRMS `leaveQuotaService.ts`
        const balanceMap = new Map();
        const activeMaster = masterPolicies.filter((p) => isPolicyApplicableToEmp(p, emp, canonicalEmpCode));
        if (activeMaster.length > 0) {
            for (const p of activeMaster) {
                for (const t of Array.isArray(p.leaveTypes) ? p.leaveTypes : []) {
                    const key = String(t.name || '').toLowerCase().trim();
                    if (!key || balanceMap.has(key))
                        continue;
                    const isPaid = t.isPaid !== false;
                    const baseQuota = Number(t.quotaPerYear) || (isPaid ? 1 : 0);
                    const carry = p.allowCarryForward ? Math.min(Number(p.maxCarryForwardDays) || 5, 5) : 0;
                    const annualQuota = isPaid ? baseQuota + carry : Number(t.quotaPerYear) || 12;
                    const code = t.name.includes('(')
                        ? (t.name.split('(')[1]?.replace(')', '').trim() || 'LV')
                        : String(t.name).slice(0, 3).toUpperCase();
                    balanceMap.set(key, {
                        id: `${p.id}-${t.id || key}`,
                        name: t.name,
                        code,
                        isPaid,
                        annualQuota,
                        usedDays: 0,
                        pendingDays: 0,
                        remainingDays: isPaid ? annualQuota : 999,
                        policyName: p.policyName || t.name,
                    });
                }
            }
        }
        else if (legacyPolicies.length > 0) {
            for (const p of legacyPolicies.filter((item) => String(item?.status || 'Active').toLowerCase() === 'active')) {
                const key = String(p.name || '').toLowerCase().trim();
                if (!key || balanceMap.has(key))
                    continue;
                const quota = Number(p.quotaDays) || 7;
                balanceMap.set(key, {
                    id: String(p.id || key),
                    name: p.name,
                    code: p.name.includes('(') ? (p.name.split('(')[1]?.replace(')', '').trim() || 'LV') : 'LV',
                    isPaid: true,
                    annualQuota: quota,
                    usedDays: 0,
                    pendingDays: 0,
                    remainingDays: quota,
                    policyName: p.name,
                });
            }
        }
        if (balanceMap.size === 0) {
            for (const dt of [
                { name: 'Earned Leave (EL)', code: 'EL', quota: 1, isPaid: true },
                { name: 'Sick Leave (SL)', code: 'SL', quota: 1, isPaid: true },
                { name: 'Unpaid Leave (LWP)', code: 'LWP', quota: 12, isPaid: false },
            ]) {
                balanceMap.set(dt.name.toLowerCase(), {
                    id: `default-${dt.code.toLowerCase()}`,
                    name: dt.name,
                    code: dt.code,
                    isPaid: dt.isPaid,
                    annualQuota: dt.quota,
                    usedDays: 0,
                    pendingDays: 0,
                    remainingDays: dt.isPaid ? dt.quota : 999,
                    policyName: 'Company Leave Policy',
                });
            }
        }
        if (!Array.from(balanceMap.values()).some((b) => !b.isPaid)) {
            balanceMap.set('unpaid leave (lwp)', {
                id: 'default-lwp',
                name: 'Unpaid Leave (LWP)',
                code: 'LWP',
                isPaid: false,
                annualQuota: 12,
                usedDays: 0,
                pendingDays: 0,
                remainingDays: 999,
                policyName: 'Unpaid Leave Policy',
            });
        }
        const categories = Array.from(balanceMap.values());
        const paidCategories = categories.filter((c) => c.isPaid);
        const unpaidCategory = categories.find((c) => !c.isPaid);
        const primaryPaidFallback = paidCategories.find((c) => !c.name.toLowerCase().includes('sick')) || paidCategories[0];
        // Allocate Approved & Pending non-WFH leaves chronologically
        const nonWfhLeaves = empLeavesAll.filter((l) => !isWfhLeaveType(l.leaveType));
        const approvedLeaves = nonWfhLeaves
            .filter((l) => String(l.status || '').toLowerCase() === 'approved')
            .sort((a, b) => normalizeDateStr(a.startDate).localeCompare(normalizeDateStr(b.startDate)));
        const pendingLeaves = nonWfhLeaves.filter((l) => String(l.status || '').toLowerCase() === 'pending');
        for (const l of approvedLeaves) {
            const totalDays = Math.max(0.5, Number(l.daysCount) || 1);
            const isOverriddenUnpaid = l.hrOverride?.isOverridden && l.hrOverride?.adjustedPayType === 'UNPAID_LEAVE';
            if (isExplicitUnpaidType(l.leaveType) || isOverriddenUnpaid) {
                unpaidCategory.usedDays += totalDays;
                continue;
            }
            const matchedPaid = paidCategories.find((c) => isMatchingPolicyLeaveType(l.leaveType, c.name)) || primaryPaidFallback;
            if (!matchedPaid) {
                unpaidCategory.usedDays += totalDays;
                continue;
            }
            const explicitUnpaid = Math.max(0, Number(l.unpaidDaysCount) || 0);
            const requestedPaid = l.paidDaysCount !== undefined ? Math.max(0, Number(l.paidDaysCount)) : Math.max(0, totalDays - explicitUnpaid);
            const availableQuota = Math.max(0, matchedPaid.annualQuota - matchedPaid.usedDays);
            const actualPaid = Math.min(requestedPaid, availableQuota);
            const overflowUnpaid = Math.max(0, totalDays - actualPaid);
            matchedPaid.usedDays += actualPaid;
            matchedPaid.remainingDays = Math.max(0, matchedPaid.annualQuota - matchedPaid.usedDays);
            if (overflowUnpaid > 0) {
                unpaidCategory.usedDays += overflowUnpaid;
            }
        }
        for (const l of pendingLeaves) {
            const totalDays = Math.max(0.5, Number(l.daysCount) || 1);
            if (isExplicitUnpaidType(l.leaveType)) {
                unpaidCategory.pendingDays += totalDays;
                continue;
            }
            const matchedPaid = paidCategories.find((c) => isMatchingPolicyLeaveType(l.leaveType, c.name)) || primaryPaidFallback;
            if (matchedPaid) {
                matchedPaid.pendingDays += totalDays;
            }
        }
        for (const c of paidCategories) {
            c.remainingDays = Math.max(0, c.annualQuota - c.usedDays);
        }
        const totalAnnualQuota = paidCategories.reduce((s, c) => s + c.annualQuota, 0);
        const totalPaidUsed = paidCategories.reduce((s, c) => s + c.usedDays, 0);
        const totalPaidPending = paidCategories.reduce((s, c) => s + c.pendingDays, 0);
        const totalPaidRemaining = Math.max(0, totalAnnualQuota - totalPaidUsed);
        const approvedUnpaidDays = unpaidCategory.usedDays;
        // Compute Absent / Rejected Leave LOP for current month (matching Web leaveQuotaService.ts)
        let rejectedLeaveAbsentDays = 0;
        let uninformedAbsentDays = 0;
        const todayStr = getTodayKolkata();
        const currentYear = Number(todayStr.slice(0, 4)) || new Date().getFullYear();
        if (attendanceRows.length > 0) {
            const currentYM = todayStr.slice(0, 7);
            const monthStart = `${currentYM}-01`;
            let earliestAtt = '2099-12-31';
            const attByDate = new Map();
            for (const r of attendanceRows) {
                const d = normalizeDateStr(r.date || r.shift_date);
                if (d) {
                    if (d < earliestAtt)
                        earliestAtt = d;
                    if (!attByDate.has(d))
                        attByDate.set(d, r);
                }
            }
            const empJoin = normalizeDateStr(emp?.joiningDate || emp?.joining_date) || '1970-01-01';
            const holidaySet = new Set();
            for (const h of holidays) {
                if (Array.isArray(h?.holidays)) {
                    for (const sub of h.holidays) {
                        const hd = normalizeDateStr(sub?.date);
                        if (hd)
                            holidaySet.add(hd);
                    }
                }
                else {
                    const hd = normalizeDateStr(h?.date);
                    if (hd)
                        holidaySet.add(hd);
                }
            }
            const isPresent = (dStr) => {
                const rec = attByDate.get(dStr);
                if (!rec)
                    return false;
                const st = String(rec.status || '').toLowerCase();
                if (st === 'absent')
                    return false;
                return Boolean(st === 'present' ||
                    st === 'late' ||
                    st === 'half day' ||
                    st.includes('home') ||
                    st.includes('wfh') ||
                    rec.check_in);
            };
            const hasApproved = (dStr) => empLeavesAll.some((l) => {
                if (String(l.status || '').toLowerCase() !== 'approved')
                    return false;
                const s = normalizeDateStr(l.startDate);
                const e = normalizeDateStr(l.endDate) || s;
                return Boolean(s && dStr >= s && dStr <= e);
            });
            const hasRejected = (dStr) => empLeavesAll.some((l) => {
                if (String(l.status || '').toLowerCase() !== 'rejected')
                    return false;
                const s = normalizeDateStr(l.startDate);
                const e = normalizeDateStr(l.endDate) || s;
                return Boolean(s && dStr >= s && dStr <= e);
            });
            const candidateDates = new Set();
            const [yNum, mNum] = currentYM.split('-').map(Number);
            const todayDay = Number(todayStr.slice(8, 10));
            for (let day = 1; day < todayDay; day++) {
                const dStr = `${yNum}-${String(mNum).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
                if (dStr >= earliestAtt && dStr >= empJoin && dStr >= monthStart)
                    candidateDates.add(dStr);
            }
            for (const l of empLeavesAll.filter((x) => String(x.status || '').toLowerCase() === 'rejected')) {
                const s = normalizeDateStr(l.startDate);
                const e = normalizeDateStr(l.endDate) || s;
                if (!s)
                    continue;
                const cur = new Date(`${s}T12:00:00`);
                const endObj = new Date(`${e}T12:00:00`);
                let guard = 0;
                while (cur <= endObj && guard < 60) {
                    const dStr = `${cur.getFullYear()}-${String(cur.getMonth() + 1).padStart(2, '0')}-${String(cur.getDate()).padStart(2, '0')}`;
                    if (dStr < todayStr && dStr >= earliestAtt && dStr >= empJoin)
                        candidateDates.add(dStr);
                    cur.setDate(cur.getDate() + 1);
                    guard++;
                }
            }
            for (const dStr of candidateDates) {
                const dObj = new Date(`${dStr}T12:00:00`);
                if (dObj.getDay() === 0)
                    continue; // Sunday Weekly Off
                if (holidaySet.has(dStr))
                    continue;
                if (isPresent(dStr) || hasApproved(dStr))
                    continue;
                if (hasRejected(dStr))
                    rejectedLeaveAbsentDays += 1;
                else
                    uninformedAbsentDays += 1;
            }
        }
        const totalUnpaidUsed = approvedUnpaidDays + rejectedLeaveAbsentDays + uninformedAbsentDays;
        unpaidCategory.usedDays = totalUnpaidUsed;
        const findBucket = (tokens) => {
            const cat = paidCategories.find((c) => tokens.some((t) => c.name.toLowerCase().includes(t)));
            return cat
                ? { total: cat.annualQuota, used: cat.usedDays, remaining: cat.remainingDays }
                : { total: 0, used: 0, remaining: 0 };
        };
        return {
            employeeId: canonicalEmpCode,
            year: currentYear,
            totalAnnualQuota,
            totalPaidUsed,
            totalPaidPending,
            totalPaidRemaining,
            totalUnpaidUsed,
            approvedUnpaidDays,
            rejectedLeaveAbsentDays,
            uninformedAbsentDays,
            categories,
            // Backward-compatible keys reflecting real policy buckets (never hardcoded 12/10/15)
            casual: findBucket(['casual', '(cl)']),
            sick: findBucket(['sick', '(sl)']),
            earned: findBucket(['earned', '(el)', 'paid']),
        };
    }
}
export const leaveRepository = new LeaveRepository();
//# sourceMappingURL=leaveRepository.js.map