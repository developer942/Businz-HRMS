import { query } from '../config/database.js';
import { executeTenantScopedDataGatewayQuery } from '../services/dataGatewaySqlExecutor.js';
import { compressAttendancePhotosInPayload } from '../services/attendancePhotoService.js';
import { authRepository, scrubProfilePasswordFields } from '../repositories/authRepository.js';
import { resolveOvernightAttendanceSession } from '../services/shiftAttendanceEngine.js';
import { rbacRepository } from '../repositories/rbacRepository.js';
import { memoryCache } from '../services/cacheService.js';
import { advanceSalaryRepository } from '../repositories/advanceSalaryRepository.js';
import { evaluateModuleEntitlementForRequest, MODULE_NOT_ENABLED_MESSAGE, } from '../middleware/tenantContext.js';
/**
 * Canonical module entitlement mapping for every table exposed through the
 * Data Gateway. Core tables (`employees`, `departments`, `designations`,
 * `roles`, `announcements`, `notification_recipients`, `employee_documents`)
 * map to core catalog modules; every optional module table fails closed with
 * HTTP 403 `MODULE_NOT_ENABLED` ("This module is not in your plan") when turned
 * off for the company.
 */
export const GATEWAY_TABLE_MODULES = {
    employees: ['employees'],
    departments: ['employees'],
    designations: ['employees'],
    employee_documents: ['employees'],
    roles: ['settings'],
    announcements: ['notifications'],
    notification_recipients: ['notifications'],
    company_settings: ['settings'],
    leave_requests: ['leave'],
    face_logs: ['face_attendance'],
    attendance_records: ['attendance_log', 'attendance', 'face_attendance'],
    shifts: ['shift'],
    shift_assignments: ['shift'],
    shift_requests: ['shift'],
    expenses: ['finance_claims'],
    payroll_records: ['payroll'],
    salary_structures: ['payroll'],
    payroll_runs: ['payroll'],
    payroll_settings: ['payroll'],
    enterprise_tasks: ['tasks'],
    tasks: ['tasks'],
    task_assignees: ['tasks'],
    task_updates: ['tasks'],
    customers: ['customer_data'],
    customer_visits: ['customer_data'],
    assets: ['assets'],
    company_assets: ['assets'],
    candidates: ['recruitment'],
    job_openings: ['recruitment'],
    performance_scores: ['performance'],
    field_duty_assignments: ['tracking'],
    field_trip_sessions: ['tracking'],
    field_location_points: ['tracking'],
    field_tracking_alerts: ['tracking'],
};
/**
 * Module ownership map for module-specific blobs stored in `company_settings`.
 * Core settings (`company_info`, `rbac_roles_data`, `employee_profiles_data`,
 * `attendance_settings`, `holidays_data`, etc.) are not restricted here.
 */
export const COMPANY_SETTING_KEY_MODULES = {
    loan_records_data: ['advance_salary'],
    advance_salary_data: ['advance_salary'],
    advance_salary_records: ['advance_salary'],
    overtime_records_data: ['overtime'],
    overtime_policy_data: ['overtime'],
    overtime_policy: ['overtime'],
    department_ot_policies: ['overtime'],
    employee_ot_policies: ['overtime'],
    payroll_records_data: ['payroll'],
    payroll_settings_data: ['payroll'],
    payroll_settings_config: ['payroll'],
    payroll_config: ['payroll'],
    salary_components_data: ['payroll'],
    leave_requests_data: ['leave'],
    leave_policies_data: ['leave'],
    leave_settings_data: ['leave'],
    leave_balances_data: ['leave'],
    shift_requests_vps_data: ['shift'],
    shift_requests_data: ['shift'],
    shifts_data: ['shift'],
    expenses_data: ['finance_claims'],
    field_allowance_data: ['finance_claims'],
    finance_claims_data: ['finance_claims'],
    petty_cash_data: ['petty_cash'],
    face_logs_data: ['face_attendance'],
    field_assignments_data: ['tracking'],
    trip_sessions_data: ['tracking'],
    tracking_alerts_data: ['tracking'],
    tracking_settings_data: ['tracking'],
    performance_data: ['performance'],
    performance_history_data: ['performance'],
    recruitment_data: ['recruitment'],
    candidates_data: ['recruitment'],
    jobs_data: ['recruitment'],
    assets_data: ['assets'],
    whatsapp_config: ['whatsapp_crm'],
    whatsapp_crm_data: ['whatsapp_crm'],
    ai_config: ['ai_chatbot'],
    gemini_config: ['ai_chatbot'],
};
export function getRequiredModulesForSettingKey(settingKey) {
    const clean = String(settingKey || '').trim().toLowerCase();
    if (!clean)
        return [];
    return COMPANY_SETTING_KEY_MODULES[clean] || [];
}
function extractRequestedSettingKeys(rawQueryString, payload) {
    const keys = new Set();
    if (payload && typeof payload === 'object') {
        if (Array.isArray(payload)) {
            for (const item of payload) {
                if (item && typeof item === 'object' && typeof item.setting_key === 'string' && item.setting_key.trim()) {
                    keys.add(item.setting_key.trim().toLowerCase());
                }
            }
        }
        else if (typeof payload.setting_key === 'string' && payload.setting_key.trim()) {
            keys.add(payload.setting_key.trim().toLowerCase());
        }
    }
    const params = new URLSearchParams(rawQueryString);
    for (const val of params.getAll('setting_key')) {
        const clean = val.trim();
        if (clean.startsWith('eq.')) {
            keys.add(clean.slice(3).trim().toLowerCase());
        }
        else if (clean.startsWith('in.(') && clean.endsWith(')')) {
            for (const part of clean.slice(4, -1).split(',')) {
                const k = part.replace(/^["']|["']$/g, '').trim().toLowerCase();
                if (k)
                    keys.add(k);
            }
        }
    }
    return Array.from(keys);
}
const ALLOWED_TABLES = new Set([
    'employees',
    'departments',
    'roles',
    'leave_requests',
    'attendance_records',
    'expenses',
    'payroll_records',
    'enterprise_tasks',
    'employee_documents',
    'shifts',
    'shift_assignments',
    'company_settings',
    'customers',
    'customer_visits',
    'company_assets',
    'announcements',
    'assets',
    'candidates',
    'designations',
    'face_logs',
    'field_duty_assignments',
    'field_trip_sessions',
    'field_location_points',
    'field_tracking_alerts',
    'job_openings',
    'notification_recipients',
    'performance_scores',
    'shift_requests',
    'tasks',
    'task_assignees',
    'task_updates',
    'salary_structures',
    'payroll_runs',
    'payroll_settings',
]);
const PRIVILEGED_ROLES = new Set([
    'Super Admin',
    'CEO',
    'HR',
    'HR Manager',
    'HR Admin',
    'Finance Manager',
    'Management',
    'ERP Administrator',
    'Admin',
]);
export const isCompanyWideGatewayRole = (role) => PRIVILEGED_ROLES.has(role);
const HR_ADMIN_ROLES = new Set([
    'Super Admin',
    'CEO',
    'HR',
    'HR Manager',
    'HR Admin',
    'Management',
    'ERP Administrator',
    'Admin',
]);
const FINANCE_ADMIN_ROLES = new Set([
    'Super Admin',
    'CEO',
    'HR',
    'HR Manager',
    'HR Admin',
    'Finance Manager',
    'Accounts',
    'Accountant',
    'Management',
    'ERP Administrator',
]);
const SENSITIVE_COLLEAGUE_KEY_RE = /aadha+r|bank|account_?num|ifsc|salary|ctc|allowance|pan_?num|^pan$|uan|pf_?num|esi_?num|with_?pf|payroll_?elig|password|secret|token|document|kyc|identity|_versionHistory|last_?drawn|emergency_?contact|address|pincode|dob|personal_?email/i;
function scrubSensitiveEmployeeFieldsDeep(value, depth = 0) {
    if (depth > 8 || value === null || value === undefined || typeof value !== 'object') {
        return value;
    }
    if (Array.isArray(value)) {
        return value.map((item) => scrubSensitiveEmployeeFieldsDeep(item, depth + 1));
    }
    const out = {};
    for (const [k, v] of Object.entries(value)) {
        if (SENSITIVE_COLLEAGUE_KEY_RE.test(k))
            continue;
        out[k] = scrubSensitiveEmployeeFieldsDeep(v, depth + 1);
    }
    return out;
}
function sanitizeEmployeeRowForDirectory(row, isSelfOrPrivileged) {
    const copy = { ...row };
    delete copy.password;
    delete copy.password_hash;
    delete copy.passwordHash;
    delete copy.plainPassword;
    if (copy.profile_data && typeof copy.profile_data === 'object') {
        copy.profile_data = scrubProfilePasswordFields(copy.profile_data);
    }
    if (isSelfOrPrivileged) {
        return copy;
    }
    // Standard employee / non-HR viewing colleague directory entry:
    // Recursively redact ALL salary, bank, Aadhaar, PAN, UAN, KYC, document, PII, and version history fields.
    const safeCopy = scrubSensitiveEmployeeFieldsDeep(copy);
    delete safeCopy.phone;
    delete safeCopy.mobile;
    delete safeCopy.mobile_number;
    delete safeCopy.experience_profile;
    delete safeCopy.previous_company;
    delete safeCopy.previous_designation;
    delete safeCopy.previous_department;
    delete safeCopy.previous_company_location;
    if (safeCopy.profile_data && typeof safeCopy.profile_data === 'object') {
        delete safeCopy.profile_data.phone;
        delete safeCopy.profile_data.mobile;
        delete safeCopy.profile_data.experienceDetails;
    }
    return safeCopy;
}
function sanitizeCompanySettingsRow(row, isPrivileged, isFinanceAdmin, callerEmpCode, callerUuid, teamIdentifiers) {
    if (!row || typeof row !== 'object')
        return row;
    const copy = { ...row };
    const matchesCallerOrTeam = (entry, allowTeam) => {
        if (!entry || typeof entry !== 'object')
            return false;
        const empId = String(entry.employeeId || entry.employee_id || '').trim().toLowerCase();
        if (!empId)
            return false;
        if ((callerEmpCode && empId === callerEmpCode) || (callerUuid && empId === callerUuid)) {
            return true;
        }
        if (allowTeam && teamIdentifiers && teamIdentifiers.has(empId)) {
            return true;
        }
        return false;
    };
    if (copy.setting_key === 'employee_profiles_data' && copy.setting_val && typeof copy.setting_val === 'object') {
        const cleanedMap = {};
        for (const [key, val] of Object.entries(copy.setting_val)) {
            const cleanedEntry = scrubProfilePasswordFields(val);
            const keyLower = key.toLowerCase();
            const entryEmpId = String(cleanedEntry.employeeId || '').toLowerCase();
            const entryUuid = String(cleanedEntry.id || '').toLowerCase();
            const isSelf = (callerEmpCode && (keyLower === callerEmpCode || entryEmpId === callerEmpCode)) ||
                (callerUuid && (keyLower === callerUuid || entryUuid === callerUuid));
            if (isPrivileged || isSelf) {
                cleanedMap[key] = cleanedEntry;
            }
            else {
                // Recursively redact salary, bank, Aadhaar, PAN, UAN, documents, PII & _versionHistory for colleagues
                const dirEntry = scrubSensitiveEmployeeFieldsDeep(cleanedEntry);
                delete dirEntry.phone;
                delete dirEntry.mobile;
                delete dirEntry.experienceDetails;
                cleanedMap[key] = dirEntry;
            }
        }
        copy.setting_val = cleanedMap;
    }
    else if (copy.setting_key === 'payroll_records_data' && Array.isArray(copy.setting_val)) {
        if (!isPrivileged && !isFinanceAdmin) {
            copy.setting_val = copy.setting_val.filter((entry) => matchesCallerOrTeam(entry, false));
        }
    }
    else if ((copy.setting_key === 'loan_records_data' ||
        copy.setting_key === 'expenses_data') &&
        Array.isArray(copy.setting_val)) {
        if (!isPrivileged && !isFinanceAdmin) {
            copy.setting_val = copy.setting_val.filter((entry) => matchesCallerOrTeam(entry, false));
        }
    }
    else if ((copy.setting_key === 'leave_requests_data' ||
        copy.setting_key === 'attendance_records_data') &&
        Array.isArray(copy.setting_val)) {
        if (!isPrivileged) {
            copy.setting_val = copy.setting_val.filter((entry) => matchesCallerOrTeam(entry, true));
        }
    }
    else if ((copy.setting_key === 'overtime_records_data' ||
        copy.setting_key === 'face_logs_data' ||
        copy.setting_key === 'employee_rewards_data' ||
        copy.setting_key === 'field_assignments_data' ||
        copy.setting_key === 'trip_sessions_data' ||
        copy.setting_key === 'tracking_alerts_data') &&
        Array.isArray(copy.setting_val)) {
        if (!isPrivileged) {
            copy.setting_val = copy.setting_val.filter((entry) => matchesCallerOrTeam(entry, false));
        }
    }
    return copy;
}
const SECRET_COMPANY_SETTING_PATTERNS = [
    /^smtp_config/i,
    /^sms_otp_config/i,
    /^whatsapp_integration/i,
    /^gemini_ai_config/i,
    /^meta_ads_config/i,
    /^accounting_config/i,
    /^biometrics_config/i,
    /^data_deletion_requests_data$/i,
    /^candidates_data$/i,
];
const STANDARD_EMPLOYEE_WRITABLE_SETTINGS = new Set([
    'shared_notifications_data',
    'shift_requests_vps_data',
    'shift_requests_data',
    'loan_records_data',
    'leave_requests_data',
    'face_logs_data',
    'employee_profiles_data',
]);
async function resolveManagerTeamIdentifiers(callerEmpCode, callerUuid) {
    const result = new Set();
    if (!callerEmpCode && !callerUuid)
        return result;
    const cacheKey = `dg_team_${callerUuid}_${callerEmpCode}`;
    const cached = memoryCache.get(cacheKey);
    if (cached) {
        cached.forEach((v) => result.add(v));
        return result;
    }
    try {
        const res = await query(`SELECT id, employee_id FROM public.employees
       WHERE (LOWER(COALESCE(reporting_manager_id::text, '')) = $1 AND $1 <> '')
          OR (LOWER(COALESCE(reporting_manager_id::text, '')) = $2 AND $2 <> '')
          OR (LOWER(COALESCE(profile_data->>'reportingManagerId', '')) = $1 AND $1 <> '')
          OR (LOWER(COALESCE(profile_data->>'reportingManagerId', '')) = $2 AND $2 <> '')`, [callerEmpCode, callerUuid]);
        const list = [];
        for (const row of res.rows || []) {
            if (row.id) {
                const v = String(row.id).trim().toLowerCase();
                result.add(v);
                list.push(v);
            }
            if (row.employee_id) {
                const v = String(row.employee_id).trim().toLowerCase();
                result.add(v);
                list.push(v);
            }
        }
        memoryCache.set(cacheKey, list, 60);
    }
    catch {
        // Fail closed with empty team set on query error
    }
    return result;
}
function mergeOwnPendingArraySetting(params) {
    const existingList = Array.isArray(params.existing)
        ? params.existing.filter((r) => r && typeof r === 'object' && r.id)
        : [];
    const incomingList = Array.isArray(params.incoming)
        ? params.incoming.filter((r) => r && typeof r === 'object' && r.id)
        : [];
    if (params.canManageAll) {
        return incomingList;
    }
    const existingById = new Map();
    for (const rec of existingList) {
        existingById.set(String(rec.id), rec);
    }
    const selfIds = new Set([params.callerEmpCode, params.callerUuid].map((v) => String(v || '').trim().toLowerCase()).filter(Boolean));
    const cleanCallerName = String(params.callerName || '').trim().toLowerCase();
    const getEmpId = (rec) => String(rec.employeeId || rec.employee_id || '').trim().toLowerCase();
    const isSelfRec = (rec) => {
        const eid = getEmpId(rec);
        if (eid && selfIds.has(eid))
            return true;
        const ename = String(rec.employeeName || rec.employee_name || '').trim().toLowerCase();
        return Boolean(cleanCallerName && ename && ename === cleanCallerName);
    };
    const isTeamRec = (rec) => {
        if (!params.canApproveTeam || !params.teamIdentifiers || params.teamIdentifiers.size === 0)
            return false;
        const eid = getEmpId(rec);
        return Boolean(eid && !selfIds.has(eid) && params.teamIdentifiers.has(eid));
    };
    const updatedExisting = existingList.map((existingRec) => {
        if (!isTeamRec(existingRec))
            return existingRec;
        const inc = incomingList.find((r) => String(r.id) === String(existingRec.id));
        if (!inc)
            return existingRec;
        return {
            ...existingRec,
            status: inc.status ?? existingRec.status,
            approvedBy: inc.approvedBy ?? existingRec.approvedBy,
            approvedAt: inc.approvedAt ?? existingRec.approvedAt,
            rejectionReason: inc.rejectionReason ?? existingRec.rejectionReason,
            comments: inc.comments ?? existingRec.comments,
        };
    });
    const newlySubmittedByCaller = [];
    for (const rec of incomingList) {
        const id = String(rec.id);
        if (existingById.has(id))
            continue;
        if (!isSelfRec(rec))
            continue;
        newlySubmittedByCaller.push({
            ...rec,
            status: 'Pending',
        });
    }
    return [...newlySubmittedByCaller, ...updatedExisting];
}
function isSecretCompanySettingKey(key) {
    const normalized = String(key || '').trim();
    if (!normalized)
        return false;
    return SECRET_COMPANY_SETTING_PATTERNS.some((re) => re.test(normalized));
}
async function resolveCallerIdentifiers(req) {
    const callerCompanyId = String(req.tenant?.companyId || req.user?.company_id || req.user?.companyId || 'company-a').trim() || 'company-a';
    let callerEmpCode = String(req.user?.employeeId || '').trim().toLowerCase();
    let callerUuid = String(req.user?.id || '').trim().toLowerCase();
    const callerEmail = String(req.user?.email || '').trim().toLowerCase();
    let callerName = String(req.user?.name || '').trim().toLowerCase();
    let callerDepartment = String(req.user?.department || '').trim().toLowerCase();
    let callerDesignation = String(req.user?.designation || '').trim().toLowerCase();
    let roleExplicitlySet = false;
    const cacheKey = `dg_caller_${callerCompanyId}_${callerUuid}_${callerEmpCode}_${callerEmail}`;
    const cached = memoryCache.get(cacheKey);
    if (cached)
        return cached;
    try {
        const res = await query(`SELECT e.id, e.employee_id, e.first_name, e.last_name, e.designation, d.name AS department_name,
              COALESCE((e.profile_data->'systemAccess'->>'roleExplicitlySet')::boolean, FALSE) AS role_explicitly_set
       FROM public.employees e
       LEFT JOIN public.departments d ON d.id = e.department_id
       WHERE e.company_id = $4
         AND ((LOWER(e.employee_id) = $1 AND $1 <> '') OR (LOWER(e.email) = $2 AND $2 <> '') OR e.id::text = $3)
       LIMIT 1`, [callerEmpCode, callerEmail, callerUuid, callerCompanyId]);
        if (res.rows[0]?.id) {
            callerUuid = String(res.rows[0].id).toLowerCase();
        }
        if (!callerEmpCode && res.rows[0]?.employee_id) {
            callerEmpCode = String(res.rows[0].employee_id).toLowerCase();
        }
        if (res.rows[0]) {
            const dbFullName = `${res.rows[0].first_name || ''} ${res.rows[0].last_name || ''}`.trim().toLowerCase();
            if (dbFullName)
                callerName = dbFullName;
            if (res.rows[0].department_name) {
                callerDepartment = String(res.rows[0].department_name).trim().toLowerCase();
            }
            if (res.rows[0].designation) {
                callerDesignation = String(res.rows[0].designation).trim().toLowerCase();
            }
            if (res.rows[0].role_explicitly_set === true) {
                roleExplicitlySet = true;
            }
        }
    }
    catch {
        // Ignore lookup fallback errors in mock/test environments
    }
    const resolved = { callerCompanyId, callerEmpCode, callerUuid, callerName, callerDepartment, callerDesignation, roleExplicitlySet };
    memoryCache.set(cacheKey, resolved, 120);
    return resolved;
}
export function resolveEffectiveGatewayRoles(params) {
    const roleTrim = String(params.userRole || '').trim();
    const roleLower = roleTrim.toLowerCase();
    const empUpper = String(params.callerEmpCode || '').trim().toUpperCase();
    const deptLower = String(params.callerDepartment || '').trim().toLowerCase();
    const desigLower = String(params.callerDesignation || '').trim().toLowerCase();
    if (params.roleExplicitlySet) {
        const isCeoUser = roleLower === 'ceo' ||
            roleLower === 'super admin' ||
            roleLower === 'management' ||
            roleLower === 'erp administrator' ||
            empUpper === 'EMP-000';
        const isHrAdmin = isCeoUser || HR_ADMIN_ROLES.has(roleTrim) || roleLower === 'hr';
        const isFinanceAdmin = isHrAdmin || FINANCE_ADMIN_ROLES.has(roleTrim) || roleLower === 'accounts';
        const isPrivileged = isCompanyWideGatewayRole(roleTrim) || isCeoUser || isHrAdmin;
        return { isCeoUser, isHrAdmin, isFinanceAdmin, isPrivileged };
    }
    const isCeoUser = roleLower === 'ceo' ||
        roleLower === 'super admin' ||
        roleLower === 'management' ||
        roleLower === 'erp administrator' ||
        desigLower === 'ceo' ||
        desigLower.includes('chief executive') ||
        desigLower.includes('managing director') ||
        empUpper === 'EMP-000' ||
        empUpper === 'VRM-001';
    const isHrAdmin = isCeoUser ||
        HR_ADMIN_ROLES.has(roleTrim) ||
        deptLower === 'hr' ||
        deptLower.includes('human resource') ||
        desigLower.includes('hr manager') ||
        desigLower.includes('hr admin') ||
        /\bhr\b/.test(desigLower);
    const isFinanceAdmin = isHrAdmin ||
        FINANCE_ADMIN_ROLES.has(roleTrim) ||
        deptLower.includes('account') ||
        deptLower.includes('finance') ||
        desigLower.includes('account') ||
        desigLower.includes('finance');
    const isPrivileged = isCompanyWideGatewayRole(roleTrim) || isCeoUser || isHrAdmin;
    return { isCeoUser, isHrAdmin, isFinanceAdmin, isPrivileged };
}
/**
 * Safely merges incoming `loan_records_data` writes with authoritative existing DB records so:
 * 1. Stale browser/mobile snapshots or empty-sync glitches can NEVER wipe existing advance requests.
 * 2. Standard employees can only append their own new `Pending` requests and cannot alter/delete
 *    other employees' requests or self-approve their own loans.
 * 3. HR/CEO/Accounts can update statuses/approvals/disbursements while preserving concurrent new
 *    submissions from other employees.
 */
export function mergeLoanRecordsSetting(params) {
    const existingList = Array.isArray(params.existing)
        ? params.existing.filter((r) => r && typeof r === 'object' && r.id)
        : [];
    const incomingList = Array.isArray(params.incoming)
        ? params.incoming.filter((r) => r && typeof r === 'object' && r.id)
        : [];
    const existingById = new Map();
    for (const rec of existingList) {
        existingById.set(String(rec.id), rec);
    }
    const identifiers = new Set([params.callerEmpCode, params.callerUuid]
        .map((v) => String(v || '').trim().toLowerCase())
        .filter(Boolean));
    const cleanCallerName = String(params.callerName || '').trim().toLowerCase();
    const belongsToCaller = (rec) => {
        const empId = String(rec.employeeId || rec.employee_id || '').trim().toLowerCase();
        const empName = String(rec.employeeName || rec.employee_name || '').trim().toLowerCase();
        if (empId && identifiers.has(empId))
            return true;
        if (cleanCallerName && empName && empName === cleanCallerName)
            return true;
        return false;
    };
    if (params.canManageLoans) {
        // Merge by ID: apply incoming updates & new items, while preserving any existing record
        // that was submitted concurrently and is missing from a stale incoming client snapshot.
        const mergedById = new Map(existingById);
        const orderedIds = [];
        for (const rec of incomingList) {
            const id = String(rec.id);
            mergedById.set(id, rec);
            if (!orderedIds.includes(id))
                orderedIds.push(id);
        }
        for (const rec of existingList) {
            const id = String(rec.id);
            if (!orderedIds.includes(id))
                orderedIds.push(id);
        }
        return orderedIds.map((id) => mergedById.get(id)).filter(Boolean);
    }
    // Standard employee: preserve ALL existing DB records untouched and only prepend genuinely new
    // `Pending` advance requests belonging to this caller.
    const newlySubmittedByCaller = [];
    for (const rec of incomingList) {
        const id = String(rec.id);
        if (existingById.has(id))
            continue;
        if (!belongsToCaller(rec))
            continue;
        newlySubmittedByCaller.push({
            ...rec,
            status: 'Pending',
        });
    }
    return [...newlySubmittedByCaller, ...existingList];
}
function matchesCallerName(raw, callerName) {
    const cleanCaller = String(callerName || '').trim().toLowerCase();
    if (!cleanCaller)
        return false;
    const normalized = String(raw || '').trim().toLowerCase();
    if (!normalized)
        return false;
    if (normalized === cleanCaller)
        return true;
    // Web TaskManagement stores assigned_by as "First Last (Role)"
    if (normalized.startsWith(`${cleanCaller} (`))
        return true;
    const stripped = normalized.replace(/\s*\([^)]*\)\s*$/, '').trim();
    return stripped === cleanCaller;
}
function isRowOwnedByCaller(row, callerEmpCode, callerUuid) {
    if (!row || typeof row !== 'object')
        return false;
    const rowEmpId = String(row.employee_id || row.employeeId || '').trim().toLowerCase();
    const rowEmpCode = String(row.employee_code || '').trim().toLowerCase();
    const rowId = String(row.id || '').trim().toLowerCase();
    const nestedEmpCode = String(row.employee?.employee_id || row.employees?.employee_id || '').trim().toLowerCase();
    return Boolean((callerUuid && (rowEmpId === callerUuid || rowId === callerUuid)) ||
        (callerEmpCode && (rowEmpId === callerEmpCode || rowEmpCode === callerEmpCode || nestedEmpCode === callerEmpCode)));
}
export function isTaskCreatorCaller(row, callerEmpCode, callerUuid, callerName = '') {
    if (!row || typeof row !== 'object')
        return false;
    const identifiers = new Set([callerEmpCode, callerUuid].map((value) => String(value || '').trim().toLowerCase()).filter(Boolean));
    const taskData = row.task_data && typeof row.task_data === 'object' ? row.task_data : {};
    const creatorValues = [
        row.created_by,
        row.assigned_by,
        taskData.assignedBy,
        taskData.assignedById,
        taskData.assignedByName,
        taskData.assigned_by_name,
        taskData.createdBy,
        taskData.createdById,
    ];
    return creatorValues.some((value) => {
        const normalized = String(value || '').trim().toLowerCase();
        return (normalized && identifiers.has(normalized)) || matchesCallerName(value, callerName);
    });
}
export function isTaskVisibleToCaller(row, callerEmpCode, callerUuid, callerName = '') {
    if (!row || typeof row !== 'object')
        return false;
    const identifiers = new Set([callerEmpCode, callerUuid].map((value) => String(value || '').trim().toLowerCase()).filter(Boolean));
    const cleanName = String(callerName || '').trim().toLowerCase();
    if (identifiers.size === 0 && !cleanName)
        return false;
    const directValues = [
        row.responsible_person_id,
        row.responsible_person_name,
        row.employee_id,
        row.assigned_to,
        row.assignee_id,
        row.created_by,
        row.assigned_by,
    ];
    if (directValues.some((value) => {
        const normalized = String(value || '').trim().toLowerCase();
        return (normalized && identifiers.has(normalized)) || matchesCallerName(value, cleanName);
    })) {
        return true;
    }
    const taskData = row.task_data && typeof row.task_data === 'object' ? row.task_data : {};
    const nestedValues = [
        taskData.responsiblePersonId,
        taskData.responsiblePersonName,
        taskData.employeeId,
        taskData.assignedTo,
        taskData.assigneeId,
        taskData.assignedBy,
        taskData.assignedById,
        taskData.assignedByName,
        taskData.createdById,
    ];
    if (nestedValues.some((value) => {
        const normalized = String(value || '').trim().toLowerCase();
        return (normalized && identifiers.has(normalized)) || matchesCallerName(value, cleanName);
    })) {
        return true;
    }
    const assignees = [
        ...(Array.isArray(taskData.assignees) ? taskData.assignees : []),
        ...(Array.isArray(taskData.assignedEmployees) ? taskData.assignedEmployees : []),
    ];
    return assignees.some((assignee) => {
        if (typeof assignee === 'string') {
            const normalized = assignee.trim().toLowerCase();
            return identifiers.has(normalized) || matchesCallerName(assignee, cleanName);
        }
        if (!assignee || typeof assignee !== 'object')
            return false;
        const idValues = [assignee.id, assignee.employeeId, assignee.employee_id]
            .map((value) => String(value || '').trim().toLowerCase());
        if (idValues.some((value) => identifiers.has(value)))
            return true;
        return matchesCallerName(assignee.employeeName || assignee.name, cleanName);
    });
}
export function mergeStandardTaskUpdate(currentTask, incomingTaskData, overallStatus, overallProgress, updatedAt) {
    const existingData = currentTask.task_data && typeof currentTask.task_data === 'object'
        ? currentTask.task_data
        : {};
    // Preserve authoritative assignee identities while allowing progress/status
    // updates on existing assignees (prevents identity tampering).
    const existingAssignees = Array.isArray(existingData.assignees) ? existingData.assignees : [];
    const incomingAssignees = Array.isArray(incomingTaskData.assignees) ? incomingTaskData.assignees : [];
    const mergedAssignees = existingAssignees.map((existingItem) => {
        if (!existingItem || typeof existingItem !== 'object')
            return existingItem;
        const existingCode = String(existingItem.employeeId || existingItem.employee_id || existingItem.id || '')
            .trim()
            .toLowerCase();
        if (!existingCode)
            return existingItem;
        const incomingMatch = incomingAssignees.find((inc) => {
            if (!inc || typeof inc !== 'object')
                return false;
            const incCode = String(inc.employeeId || inc.employee_id || inc.id || '').trim().toLowerCase();
            return incCode === existingCode;
        });
        if (!incomingMatch)
            return existingItem;
        return {
            ...existingItem,
            ...(incomingMatch.individualStatus !== undefined ? { individualStatus: incomingMatch.individualStatus } : {}),
            ...(incomingMatch.progressPercentage !== undefined ? { progressPercentage: incomingMatch.progressPercentage } : {}),
            ...(incomingMatch.lastUpdatedAt !== undefined ? { lastUpdatedAt: incomingMatch.lastUpdatedAt } : {}),
        };
    });
    return {
        ...existingData,
        ...(existingAssignees.length > 0 ? { assignees: mergedAssignees } : {}),
        dailyReports: Array.isArray(incomingTaskData.dailyReports)
            ? incomingTaskData.dailyReports
            : (existingData.dailyReports || []),
        comments: Array.isArray(incomingTaskData.comments)
            ? incomingTaskData.comments
            : (existingData.comments || []),
        attachments: Array.isArray(incomingTaskData.attachments)
            ? incomingTaskData.attachments
            : (existingData.attachments || []),
        overallStatus: overallStatus || existingData.overallStatus,
        overallProgress: overallProgress ?? existingData.overallProgress,
        updatedAt: updatedAt || new Date().toISOString(),
    };
}
export function isAssetVisibleToCaller(row, callerEmpCode, callerUuid, callerName = '') {
    if (!row || typeof row !== 'object')
        return false;
    const identifiers = new Set([callerEmpCode, callerUuid]
        .map((value) => String(value || '').trim().toLowerCase())
        .filter(Boolean));
    const cleanName = String(callerName || '').trim().toLowerCase();
    if (identifiers.size === 0 && !cleanName)
        return false;
    const embeddedEmp = (row.assigned_employee && typeof row.assigned_employee === 'object' ? row.assigned_employee : null) ||
        (row.employee && typeof row.employee === 'object' ? row.employee : null);
    const embeddedFullName = embeddedEmp
        ? `${embeddedEmp.first_name || ''} ${embeddedEmp.last_name || ''}`.trim()
        : '';
    const idMatches = [
        row.assigned_employee_id,
        row.assignedEmployeeId,
        row.employee_id,
        row.employeeId,
        embeddedEmp?.id,
        embeddedEmp?.employee_id,
    ]
        .map((value) => String(value || '').trim().toLowerCase())
        .some((value) => value && identifiers.has(value));
    if (idMatches)
        return true;
    return (matchesCallerName(row.assigned_employee_name || row.assignedEmployeeName, cleanName) ||
        matchesCallerName(embeddedFullName, cleanName));
}
/**
 * Authenticated, RBAC-enforced Backend Data Gateway (`CRIT-01`, `CRIT-02`, `CRIT-03`).
 * Replaces direct browser access to PostgREST `/rest/v1/*`.
 */
export const proxyDataGatewayRequest = async (req, res, next) => {
    try {
        if (!req.user) {
            res.status(401).json({
                success: false,
                error: { code: 'UNAUTHORIZED', message: 'Authentication required' },
            });
            return;
        }
        const rawPath = String(req.body?.path || '').trim();
        const method = String(req.body?.method || 'GET').toUpperCase();
        const prefer = req.body?.prefer ? String(req.body.prefer) : undefined;
        let payload = req.body?.body;
        let mergedLoanRecordsForRelationalSync = null;
        if (!rawPath.startsWith('/')) {
            res.status(400).json({
                success: false,
                error: { code: 'INVALID_PATH', message: 'Gateway path must start with /' },
            });
            return;
        }
        const [pathname, rawQueryString = ''] = rawPath.split('?');
        const table = pathname.replace(/^\/+/, '').split('/')[0].trim();
        if (!table || !ALLOWED_TABLES.has(table) || pathname.includes('..')) {
            res.status(403).json({
                success: false,
                error: {
                    code: 'FORBIDDEN_TABLE',
                    message: `Access to resource '${table || pathname}' is not permitted through the data gateway.`,
                },
            });
            return;
        }
        // Dynamic company module entitlement enforcement on EVERY Data Gateway table & setting_key
        const tableRequiredModules = GATEWAY_TABLE_MODULES[table] || [];
        const tableModuleDecision = await evaluateModuleEntitlementForRequest(req, tableRequiredModules);
        if (!tableModuleDecision.allowed) {
            res.status(tableModuleDecision.statusCode).json({
                success: false,
                error: {
                    code: tableModuleDecision.code,
                    message: tableModuleDecision.message,
                    details: tableModuleDecision.requiredKeys,
                },
            });
            return;
        }
        const enabledModuleSet = new Set(tableModuleDecision.enabledModules || []);
        const isGrandfatheredCompany = tableModuleDecision.isGrandfathered;
        if (table === 'company_settings' && !isGrandfatheredCompany) {
            const requestedKeys = extractRequestedSettingKeys(rawQueryString, payload);
            if (method !== 'GET' || requestedKeys.length === 1) {
                for (const reqKey of requestedKeys) {
                    const reqMods = getRequiredModulesForSettingKey(reqKey);
                    if (reqMods.length > 0 && !reqMods.some((m) => enabledModuleSet.has(m))) {
                        res.status(403).json({
                            success: false,
                            error: {
                                code: 'MODULE_NOT_ENABLED',
                                message: MODULE_NOT_ENABLED_MESSAGE,
                                details: reqMods,
                            },
                        });
                        return;
                    }
                }
            }
            else if (requestedKeys.length > 1) {
                // Multi-key GET (e.g. setting_key=in.(a,b)): block ONLY if ALL requested keys are disabled module keys;
                // otherwise allow and filter out disabled keys from the response array below.
                const allRequestedAreDisabledModules = requestedKeys.every((reqKey) => {
                    const reqMods = getRequiredModulesForSettingKey(reqKey);
                    return reqMods.length > 0 && !reqMods.some((m) => enabledModuleSet.has(m));
                });
                if (allRequestedAreDisabledModules) {
                    const firstMods = getRequiredModulesForSettingKey(requestedKeys[0]);
                    res.status(403).json({
                        success: false,
                        error: {
                            code: 'MODULE_NOT_ENABLED',
                            message: MODULE_NOT_ENABLED_MESSAGE,
                            details: firstMods,
                        },
                    });
                    return;
                }
            }
        }
        const userRole = req.user.role;
        const { callerCompanyId, callerEmpCode, callerUuid, callerName, callerDepartment, callerDesignation, roleExplicitlySet, } = await resolveCallerIdentifiers(req);
        const { isCeoUser, isHrAdmin, isFinanceAdmin, isPrivileged } = resolveEffectiveGatewayRoles({
            userRole,
            callerEmpCode,
            callerDepartment,
            callerDesignation,
            roleExplicitlySet,
        });
        const rolePermissions = rbacRepository.getRolePermissions(userRole, callerCompanyId);
        // Tenant isolation enforcement across ALL tenant-owned tables in ALLOWED_TABLES
        const TENANT_GLOBAL_LOOKUP_TABLES = new Set(['roles']);
        const searchParams = new URLSearchParams(rawQueryString);
        if (!TENANT_GLOBAL_LOOKUP_TABLES.has(table)) {
            const requestedCompanyFilters = searchParams.getAll('company_id');
            for (const f of requestedCompanyFilters) {
                const expected = `eq.${callerCompanyId}`;
                if (f.trim() !== expected) {
                    res.status(403).json({
                        success: false,
                        error: {
                            code: 'TENANT_CONTEXT_MISMATCH',
                            message: 'Cross-tenant query filters are prohibited on the data gateway.',
                        },
                    });
                    return;
                }
            }
            searchParams.delete('company_id');
            searchParams.set('company_id', `eq.${callerCompanyId}`);
        }
        const queryString = searchParams.toString();
        if (method !== 'GET' && !TENANT_GLOBAL_LOOKUP_TABLES.has(table)) {
            if (Array.isArray(payload)) {
                payload = payload.map((item) => item && typeof item === 'object' ? { ...item, company_id: callerCompanyId } : item);
            }
            else if (payload && typeof payload === 'object') {
                payload = { ...payload, company_id: callerCompanyId };
            }
        }
        if (method === 'GET' && (table === 'payroll_runs' || table === 'payroll_settings')) {
            if (!isFinanceAdmin && !isHrAdmin && !isCeoUser) {
                res.status(403).json({
                    success: false,
                    error: { code: 'FORBIDDEN', message: 'Insufficient permission to access payroll configuration or batch runs.' },
                });
                return;
            }
        }
        // Every authenticated user is permitted to GET /assets (company-wide for CEO/HR,
        // row-scoped to assigned assets for standard staff below). Only write operations
        // require HR/CEO authority or explicit RBAC write permissions.
        if ((table === 'assets' || table === 'company_assets') && method !== 'GET' && !isHrAdmin && !isCeoUser) {
            const assetActions = rolePermissions?.modulePermissions.assets || [];
            const requiredAction = method === 'POST'
                ? 'create'
                : method === 'DELETE'
                    ? 'delete'
                    : 'edit';
            if (!assetActions.includes(requiredAction)) {
                res.status(403).json({
                    success: false,
                    error: {
                        code: 'FORBIDDEN',
                        message: `Your role cannot ${requiredAction} asset records.`,
                    },
                });
                return;
            }
        }
        // Enforce table-level write permissions
        if (method !== 'GET') {
            if (table === 'employees') {
                // Block unsafe bulk/array writes, PUT upserts, and physical DELETEs on employees via raw data gateway
                if (method === 'PUT' || method === 'DELETE') {
                    res.status(403).json({
                        success: false,
                        error: {
                            code: 'FORBIDDEN_DIRECT_EMPLOYEE_MUTATION',
                            message: 'Direct PUT/DELETE on employees through the data gateway is disabled. Use the authenticated /api/v1/employees endpoints.',
                        },
                    });
                    return;
                }
                if (Array.isArray(payload)) {
                    res.status(400).json({
                        success: false,
                        error: {
                            code: 'BULK_EMPLOYEE_GATEWAY_BLOCKED',
                            message: 'Bulk array employee mutations are not allowed through the data gateway.',
                        },
                    });
                    return;
                }
                if (method === 'POST' && !isHrAdmin) {
                    res.status(403).json({
                        success: false,
                        error: { code: 'FORBIDDEN', message: 'Only HR Manager, CEO, or Super Admin can create employees.' },
                    });
                    return;
                }
                if (method === 'PATCH') {
                    // Require an exact single-row equality filter (id=eq.<uuid> or employee_id=eq.<code>) to prevent multi-row overwrites
                    const params = new URLSearchParams(queryString);
                    const idParam = params.get('id') || '';
                    const empIdParam = params.get('employee_id') || '';
                    const hasDisallowedFilter = params.has('or') || params.has('and') ||
                        (idParam && !idParam.startsWith('eq.')) ||
                        (empIdParam && !empIdParam.startsWith('eq.'));
                    const targetId = idParam.startsWith('eq.') ? idParam.slice(3).trim().toLowerCase() : '';
                    const targetCode = empIdParam.startsWith('eq.') ? empIdParam.slice(3).trim().toLowerCase() : '';
                    if (hasDisallowedFilter || (!targetId && !targetCode)) {
                        res.status(400).json({
                            success: false,
                            error: {
                                code: 'SINGLE_EMPLOYEE_FILTER_REQUIRED',
                                message: 'Employee updates must target a single employee via an exact id=eq.<id> or employee_id=eq.<code> filter.',
                            },
                        });
                        return;
                    }
                    if (!isHrAdmin) {
                        const ownsTarget = (targetId && callerUuid && targetId === callerUuid) ||
                            (targetCode && callerEmpCode && targetCode === callerEmpCode);
                        if (!ownsTarget) {
                            res.status(403).json({
                                success: false,
                                error: { code: 'FORBIDDEN', message: 'You can only update your own employee profile.' },
                            });
                            return;
                        }
                        if (payload && typeof payload === 'object') {
                            // Strictly prevent self-privilege escalation & salary/bank/Aadhaar/KYC tampering
                            const protectedTopKeys = [
                                'role_id', 'designation', 'department_id', 'email', 'employee_id', 'company_id',
                                'basic_salary', 'gross_salary', 'allowances_hra', 'allowances_transport',
                                'allowances_medical', 'allowances_special', 'bank_name', 'account_number',
                                'ifsc_code', 'branch', 'pan_number', 'uan_number', 'aadhaar_number', 'aadhaar',
                                'aadhar_number', 'aadhar', 'account_status', 'status', 'payroll_eligible',
                                'is_archived', 'deactivated_at', 'deactivated_by',
                            ];
                            for (const k of protectedTopKeys)
                                delete payload[k];
                            if (payload.profile_data && typeof payload.profile_data === 'object') {
                                payload.profile_data = scrubSensitiveEmployeeFieldsDeep(payload.profile_data);
                                delete payload.profile_data.systemAccess;
                                delete payload.profile_data.role;
                            }
                        }
                    }
                }
                // Strictly decouple passwords from gateway employee writes (must use dedicated auth endpoints)
                if (payload && typeof payload === 'object') {
                    delete payload.password;
                    delete payload.portalPassword;
                    delete payload.portal_password;
                    delete payload.plainPassword;
                    delete payload.passwordHash;
                    delete payload.password_hash;
                    delete payload.must_change_password;
                    if (payload.profile_data && typeof payload.profile_data === 'object') {
                        payload.profile_data = scrubProfilePasswordFields(payload.profile_data);
                    }
                }
            }
            else if (table === 'payroll_records' || table === 'salary_structures' || table === 'payroll_runs' || table === 'payroll_settings') {
                if (!isFinanceAdmin) {
                    res.status(403).json({
                        success: false,
                        error: { code: 'FORBIDDEN', message: 'Only authorized Finance/HR administrators can modify payroll records.' },
                    });
                    return;
                }
            }
            else if (table === 'roles') {
                res.status(403).json({
                    success: false,
                    error: { code: 'FORBIDDEN', message: 'Direct modifications to roles through the data gateway are disabled. Use /api/v1/rbac.' },
                });
                return;
            }
            else if (table === 'shifts' || table === 'departments' || table === 'designations' || table === 'job_openings' || table === 'announcements' || table === 'field_duty_assignments' || table === 'employee_documents') {
                if (!isHrAdmin && !isCeoUser) {
                    res.status(403).json({
                        success: false,
                        error: { code: 'FORBIDDEN', message: `Only HR/CEO administrators can modify ${table}.` },
                    });
                    return;
                }
            }
            else if (table === 'shift_assignments') {
                const shiftActions = rolePermissions?.modulePermissions.shift || [];
                if (!isHrAdmin && !isCeoUser && !shiftActions.includes('assign') && !shiftActions.includes('edit')) {
                    res.status(403).json({
                        success: false,
                        error: { code: 'FORBIDDEN', message: 'Only authorized HR/Manager roles can modify shift assignments.' },
                    });
                    return;
                }
            }
            else if (table === 'candidates') {
                if (!isHrAdmin && !isCeoUser) {
                    res.status(403).json({
                        success: false,
                        error: { code: 'FORBIDDEN', message: 'Only HR/CEO administrators can modify recruitment candidates.' },
                    });
                    return;
                }
            }
            else if (table === 'performance_scores') {
                if (!isHrAdmin && !isCeoUser && !(rolePermissions?.modulePermissions.performance || []).includes('edit')) {
                    res.status(403).json({
                        success: false,
                        error: { code: 'FORBIDDEN', message: 'Insufficient permission to modify performance scorecards.' },
                    });
                    return;
                }
            }
            else if (table === 'tasks' || table === 'task_assignees' || table === 'task_updates') {
                if (!isPrivileged) {
                    const taskActions = rolePermissions?.modulePermissions.tasks || [];
                    const canMutateTask = (method === 'POST' && (taskActions.includes('create') || taskActions.includes('edit'))) ||
                        (method === 'PATCH' && taskActions.includes('edit'));
                    if (!canMutateTask) {
                        res.status(403).json({
                            success: false,
                            error: { code: 'FORBIDDEN', message: `Insufficient permission to ${method} ${table}.` },
                        });
                        return;
                    }
                }
            }
            else if (table === 'face_logs') {
                if (!isHrAdmin && !isCeoUser) {
                    if (method !== 'POST' || !payload || typeof payload !== 'object' || Array.isArray(payload)) {
                        res.status(403).json({
                            success: false,
                            error: { code: 'FORBIDDEN', message: 'Only HR/CEO administrators can edit or delete face logs.' },
                        });
                        return;
                    }
                    if (callerUuid) {
                        payload.employee_id = callerUuid;
                    }
                }
            }
            else if (table === 'shift_requests' || table === 'field_trip_sessions' || table === 'field_location_points' || table === 'field_tracking_alerts') {
                if (!isHrAdmin && !isCeoUser) {
                    if (method === 'DELETE' || method === 'PUT') {
                        res.status(403).json({
                            success: false,
                            error: { code: 'FORBIDDEN', message: `Only HR/CEO administrators can perform ${method} on ${table}.` },
                        });
                        return;
                    }
                    if (payload && typeof payload === 'object' && !Array.isArray(payload) && callerUuid) {
                        payload.employee_id = callerUuid;
                    }
                }
            }
            else if (table === 'notification_recipients') {
                if (!isHrAdmin && !isCeoUser && method !== 'PATCH') {
                    res.status(403).json({
                        success: false,
                        error: { code: 'FORBIDDEN', message: 'You can only mark your own notification read status.' },
                    });
                    return;
                }
            }
            else if (table === 'customers' || table === 'customer_visits') {
                if (!isHrAdmin && !isCeoUser) {
                    const custActions = rolePermissions?.modulePermissions.customer_data || [];
                    const reqAction = method === 'DELETE' ? 'delete' : method === 'POST' ? 'create' : 'edit';
                    if (!custActions.includes(reqAction)) {
                        res.status(403).json({
                            success: false,
                            error: { code: 'FORBIDDEN', message: `Role lacks '${reqAction}' permission on ${table}.` },
                        });
                        return;
                    }
                }
            }
            else if (table === 'leave_requests' && !isHrAdmin) {
                const leaveActions = rolePermissions?.modulePermissions.leave || [];
                const canApproveTeamLeave = leaveActions.includes('approve') || leaveActions.includes('reject');
                if (method === 'POST' && payload && typeof payload === 'object' && !Array.isArray(payload) && callerUuid) {
                    // Allow standard employee/manager to submit their OWN Pending leave request via Web
                    payload.employee_id = callerUuid;
                    payload.status = 'Pending';
                    delete payload.approved_by;
                    delete payload.approved_at;
                }
                else if (method === 'PATCH' && canApproveTeamLeave && payload && typeof payload === 'object' && !Array.isArray(payload)) {
                    const leaveIdFilter = new URLSearchParams(queryString).get('id') || '';
                    const leaveId = leaveIdFilter.startsWith('eq.') ? leaveIdFilter.slice(3).trim() : '';
                    const teamIds = await resolveManagerTeamIdentifiers(callerEmpCode, callerUuid);
                    const leaveRowRes = leaveId
                        ? await query(`SELECT id, employee_id FROM public.leave_requests WHERE id::text = $1 LIMIT 1`, [leaveId])
                        : { rows: [] };
                    const targetLeave = leaveRowRes.rows[0];
                    const targetEmpId = String(targetLeave?.employee_id || '').trim().toLowerCase();
                    const isOwnLeave = Boolean(targetEmpId && (targetEmpId === callerUuid || targetEmpId === callerEmpCode));
                    if (!targetLeave || isOwnLeave || !teamIds.has(targetEmpId)) {
                        res.status(403).json({
                            success: false,
                            error: { code: 'FORBIDDEN', message: 'You can only review leave requests for your direct team.' },
                        });
                        return;
                    }
                    const allowedPatch = new Set(['status', 'approved_by', 'approved_at', 'rejection_reason', 'comments', 'updated_at']);
                    for (const k of Object.keys(payload)) {
                        if (!allowedPatch.has(k))
                            delete payload[k];
                    }
                }
                else {
                    res.status(403).json({
                        success: false,
                        error: { code: 'FORBIDDEN', message: 'Direct mutations on leave_requests through the data gateway require HR/CEO authority. Use /api/v1/leaves.' },
                    });
                    return;
                }
            }
            else if (table === 'expenses' && !isHrAdmin && !isFinanceAdmin) {
                if (method === 'POST' && payload && typeof payload === 'object' && !Array.isArray(payload) && callerUuid) {
                    payload.employee_id = callerUuid;
                    payload.status = 'Pending';
                    delete payload.approved_by;
                }
                else {
                    res.status(403).json({
                        success: false,
                        error: { code: 'FORBIDDEN', message: 'Direct mutations on expenses through the data gateway require HR/Finance authority. Use /api/v1/expenses.' },
                    });
                    return;
                }
            }
            else if (table === 'attendance_records' && !isHrAdmin) {
                res.status(403).json({
                    success: false,
                    error: { code: 'FORBIDDEN', message: 'Direct mutations on attendance_records through the data gateway require HR/CEO authority. Use /api/v1/attendance/punch.' },
                });
                return;
            }
            else if (table === 'attendance_records' && (method === 'POST' || method === 'PATCH') && payload && typeof payload === 'object' && !Array.isArray(payload)) {
                // Normalize overnight check-in/check-out timestamps and prevent negative working_hours from ever entering PostgreSQL
                if (payload.check_in && payload.check_out) {
                    const baseDate = String(payload.shift_date || payload.date || payload.check_in).slice(0, 10);
                    const session = resolveOvernightAttendanceSession({
                        attendanceDate: baseDate,
                        checkIn: payload.check_in,
                        checkOut: payload.check_out,
                        allowAutoRollSameDateIsoCheckOut: true,
                    });
                    if (session.isValid) {
                        payload.check_in = session.checkInIso;
                        payload.check_out = session.checkOutIso;
                        if (payload.working_hours === undefined || Number(payload.working_hours) <= 0) {
                            payload.working_hours = session.workingHours;
                        }
                        if (payload.calculated_ot_hours === undefined && session.otHours > 0) {
                            payload.calculated_ot_hours = session.otHours;
                        }
                    }
                    else if (payload.working_hours !== undefined && Number(payload.working_hours) < 0) {
                        payload.working_hours = 0;
                    }
                }
                else if (payload.working_hours !== undefined && Number(payload.working_hours) < 0) {
                    payload.working_hours = 0;
                }
            }
            else if (table === 'enterprise_tasks' && method === 'DELETE') {
                // Strictly ONLY the person who assigned/created the task may delete it (regardless of role).
                const taskIdFilter = new URLSearchParams(queryString).get('id') || '';
                const taskId = taskIdFilter.startsWith('eq.') ? taskIdFilter.slice(3) : '';
                if (!taskId) {
                    res.status(400).json({
                        success: false,
                        error: { code: 'TASK_ID_REQUIRED', message: 'A single task ID is required for task deletion.' },
                    });
                    return;
                }
                const currentTaskResult = await query(`SELECT * FROM public.enterprise_tasks WHERE id::text = $1 AND company_id = $2 LIMIT 1`, [taskId, callerCompanyId]);
                const currentTask = currentTaskResult.rows[0];
                if (!currentTask || !isTaskCreatorCaller(currentTask, callerEmpCode, callerUuid, callerName)) {
                    res.status(403).json({
                        success: false,
                        error: { code: 'FORBIDDEN', message: 'Only the person who assigned this task can delete it.' },
                    });
                    return;
                }
            }
            else if (table === 'enterprise_tasks' && !isPrivileged) {
                const rolePerms = rbacRepository.getRolePermissions(userRole, callerCompanyId);
                const moduleActions = rolePerms?.modulePermissions.tasks || [];
                const specialPermissions = rolePerms?.specialPermissions || [];
                const canCreateTask = moduleActions.includes('create') ||
                    specialPermissions.includes('create_tasks') ||
                    specialPermissions.includes('assign_tasks');
                if (method === 'POST' && canCreateTask) {
                    // Authorized task creators may insert through the compatibility gateway.
                }
                else if (method !== 'PATCH') {
                    res.status(403).json({
                        success: false,
                        error: { code: 'FORBIDDEN', message: 'Your role cannot create or modify enterprise tasks.' },
                    });
                    return;
                }
                else {
                    const taskIdFilter = new URLSearchParams(queryString).get('id') || '';
                    const taskId = taskIdFilter.startsWith('eq.') ? taskIdFilter.slice(3) : '';
                    if (!taskId) {
                        res.status(400).json({
                            success: false,
                            error: { code: 'TASK_ID_REQUIRED', message: 'A single task ID is required for task updates.' },
                        });
                        return;
                    }
                    const currentTaskResult = await query(`SELECT * FROM public.enterprise_tasks WHERE id::text = $1 AND company_id = $2 LIMIT 1`, [taskId, callerCompanyId]);
                    const currentTask = currentTaskResult.rows[0];
                    const isCreator = currentTask ? isTaskCreatorCaller(currentTask, callerEmpCode, callerUuid, callerName) : false;
                    if (!currentTask || (!isCreator && !isTaskVisibleToCaller(currentTask, callerEmpCode, callerUuid, callerName))) {
                        res.status(403).json({
                            success: false,
                            error: { code: 'FORBIDDEN', message: 'You can only update a task assigned or visible to you.' },
                        });
                        return;
                    }
                    if (!isCreator && payload && typeof payload === 'object' && !Array.isArray(payload)) {
                        const allowed = new Set(['overall_status', 'overall_progress', 'task_data', 'updated_at']);
                        for (const key of Object.keys(payload)) {
                            if (!allowed.has(key))
                                delete payload[key];
                        }
                        // Standard users may append work evidence and update their process
                        // state, but cannot rewrite task ownership, title, due dates, or
                        // assignee identities through the compatibility gateway.
                        if (payload.task_data && typeof payload.task_data === 'object' && !Array.isArray(payload.task_data)) {
                            payload.task_data = mergeStandardTaskUpdate(currentTask, payload.task_data, payload.overall_status, payload.overall_progress, payload.updated_at);
                        }
                    }
                }
            }
            else if (table === 'company_settings') {
                const decodedQuery = (() => { try {
                    return decodeURIComponent(queryString);
                }
                catch {
                    return queryString;
                } })();
                const targetSettingKey = String((payload && typeof payload === 'object' && !Array.isArray(payload) && payload.setting_key) ||
                    new URLSearchParams(decodedQuery).get('setting_key')?.replace(/^eq\./, '') ||
                    '').trim();
                if (isSecretCompanySettingKey(targetSettingKey) && !isHrAdmin) {
                    res.status(403).json({
                        success: false,
                        error: { code: 'FORBIDDEN', message: 'Only HR/CEO administrators can modify integration or security settings.' },
                    });
                    return;
                }
                if (!isHrAdmin &&
                    !(targetSettingKey === 'payroll_records_data' && isFinanceAdmin) &&
                    !STANDARD_EMPLOYEE_WRITABLE_SETTINGS.has(targetSettingKey)) {
                    res.status(403).json({
                        success: false,
                        error: { code: 'FORBIDDEN', message: `Only authorized administrators can modify '${targetSettingKey || 'company_settings'}'.` },
                    });
                    return;
                }
                if (method === 'DELETE' && !isHrAdmin) {
                    res.status(403).json({
                        success: false,
                        error: { code: 'FORBIDDEN', message: 'Only HR/CEO administrators can delete company settings.' },
                    });
                    return;
                }
                // Protect employee_profiles_data from redacted/partial overwrites and scrub plaintext passwords (CRIT-02)
                const isProfilesSetting = (payload && typeof payload === 'object' && !Array.isArray(payload) && payload.setting_key === 'employee_profiles_data') ||
                    queryString.includes('employee_profiles_data');
                if (isProfilesSetting && method === 'DELETE') {
                    res.status(403).json({
                        success: false,
                        error: { code: 'FORBIDDEN', message: 'Deleting employee_profiles_data is prohibited.' },
                    });
                    return;
                }
                if (isProfilesSetting && payload && typeof payload === 'object' && !Array.isArray(payload)) {
                    const incomingVal = payload.setting_val;
                    if (incomingVal && typeof incomingVal === 'object' && !Array.isArray(incomingVal)) {
                        let existingMap = {};
                        try {
                            const existingRes = await query(`SELECT setting_val FROM public.company_settings WHERE setting_key = 'employee_profiles_data' AND company_id = $1 LIMIT 1`, [callerCompanyId]);
                            const rawExisting = existingRes.rows[0]?.setting_val;
                            if (rawExisting && typeof rawExisting === 'object' && !Array.isArray(rawExisting)) {
                                existingMap = { ...rawExisting };
                            }
                        }
                        catch {
                            // Fail closed rather than wiping existing employee_profiles_data with {}
                            res.status(503).json({
                                success: false,
                                error: {
                                    code: 'SETTINGS_MERGE_UNAVAILABLE',
                                    message: 'Unable to verify existing employee profile settings before write. Write aborted to prevent data loss.',
                                },
                            });
                            return;
                        }
                        const deepMergeNonBlank = (baseObj, nextObj) => {
                            if (!nextObj || typeof nextObj !== 'object' || Array.isArray(nextObj))
                                return nextObj;
                            const base = baseObj && typeof baseObj === 'object' && !Array.isArray(baseObj) ? baseObj : {};
                            const merged = { ...base };
                            for (const [k, v] of Object.entries(nextObj)) {
                                if (v === undefined || v === null)
                                    continue;
                                if (typeof v === 'string' && v.trim() === '') {
                                    if (merged[k] === undefined)
                                        merged[k] = '';
                                    continue;
                                }
                                if (typeof v === 'object' && !Array.isArray(v)) {
                                    merged[k] = deepMergeNonBlank(base[k], v);
                                }
                                else {
                                    merged[k] = v;
                                }
                            }
                            return merged;
                        };
                        const safeMergedMap = { ...existingMap };
                        let selfEntryFound = false;
                        for (const [k, v] of Object.entries(incomingVal)) {
                            if (!v || typeof v !== 'object')
                                continue;
                            const scrubbedEntry = scrubProfilePasswordFields(v);
                            const keyLower = k.toLowerCase();
                            const entryEmpId = String(scrubbedEntry.employeeId || '').toLowerCase();
                            const entryUuid = String(scrubbedEntry.id || '').toLowerCase();
                            const isSelfEntry = (callerEmpCode && (keyLower === callerEmpCode || entryEmpId === callerEmpCode)) ||
                                (callerUuid && (keyLower === callerUuid || entryUuid === callerUuid));
                            // Non-HR callers can only merge non-sensitive fields on their own entry, never colleagues' salary/bank/Aadhaar
                            if (!isHrAdmin && !isSelfEntry) {
                                continue;
                            }
                            if (isSelfEntry)
                                selfEntryFound = true;
                            const sanitizedForRole = isHrAdmin
                                ? scrubbedEntry
                                : (() => {
                                    const s = scrubSensitiveEmployeeFieldsDeep(scrubbedEntry);
                                    delete s.systemAccess;
                                    delete s.role;
                                    delete s.status;
                                    delete s.accountStatus;
                                    delete s.employeeId;
                                    delete s.email;
                                    return s;
                                })();
                            safeMergedMap[k] = deepMergeNonBlank(existingMap[k], sanitizedForRole);
                        }
                        if (!isHrAdmin && !selfEntryFound) {
                            res.status(403).json({
                                success: false,
                                error: { code: 'FORBIDDEN', message: 'You cannot modify other employees\' profiles, salary, bank, or Aadhaar details.' },
                            });
                            return;
                        }
                        payload.setting_val = safeMergedMap;
                    }
                }
                // Safely merge leave_requests_data & shift_requests_vps_data for non-HR callers so standard employees
                // can submit their own Pending requests without ever modifying or overwriting others' records.
                if (!isHrAdmin &&
                    (targetSettingKey === 'leave_requests_data' ||
                        targetSettingKey === 'shift_requests_vps_data' ||
                        targetSettingKey === 'shift_requests_data') &&
                    payload &&
                    typeof payload === 'object' &&
                    Array.isArray(payload.setting_val)) {
                    let existingArr = [];
                    try {
                        const existingRes = await query(`SELECT setting_val FROM public.company_settings WHERE setting_key = $1 LIMIT 1`, [targetSettingKey]);
                        if (Array.isArray(existingRes.rows[0]?.setting_val)) {
                            existingArr = existingRes.rows[0].setting_val;
                        }
                    }
                    catch {
                        // keep empty fallback
                    }
                    const leaveActions = rolePermissions?.modulePermissions.leave || [];
                    const shiftActions = rolePermissions?.modulePermissions.shift || [];
                    const canApproveTeam = targetSettingKey === 'leave_requests_data'
                        ? (leaveActions.includes('approve') || leaveActions.includes('reject'))
                        : (shiftActions.includes('edit') || shiftActions.includes('assign'));
                    const teamIds = canApproveTeam ? await resolveManagerTeamIdentifiers(callerEmpCode, callerUuid) : undefined;
                    payload.setting_val = mergeOwnPendingArraySetting({
                        existing: existingArr,
                        incoming: payload.setting_val,
                        canManageAll: false,
                        callerEmpCode,
                        callerUuid,
                        callerName,
                        teamIdentifiers: teamIds,
                        canApproveTeam,
                    });
                    if (!payload.updated_at)
                        payload.updated_at = new Date().toISOString();
                }
                // Safely merge shared_notifications_data & face_logs_data for non-HR callers (append/readBy merge, never wipe)
                if (!isHrAdmin &&
                    (targetSettingKey === 'shared_notifications_data' || targetSettingKey === 'face_logs_data') &&
                    payload &&
                    typeof payload === 'object' &&
                    Array.isArray(payload.setting_val)) {
                    let existingArr = [];
                    try {
                        const existingRes = await query(`SELECT setting_val FROM public.company_settings WHERE setting_key = $1 LIMIT 1`, [targetSettingKey]);
                        if (Array.isArray(existingRes.rows[0]?.setting_val)) {
                            existingArr = existingRes.rows[0].setting_val;
                        }
                    }
                    catch {
                        // keep empty fallback
                    }
                    const byId = new Map();
                    for (const item of existingArr) {
                        if (item && typeof item === 'object' && item.id)
                            byId.set(String(item.id), item);
                    }
                    const mergedList = [...existingArr];
                    for (const inc of payload.setting_val) {
                        if (!inc || typeof inc !== 'object' || !inc.id)
                            continue;
                        const id = String(inc.id);
                        const prev = byId.get(id);
                        if (!prev) {
                            mergedList.unshift(inc);
                            byId.set(id, inc);
                        }
                        else if (targetSettingKey === 'shared_notifications_data' && Array.isArray(inc.readBy)) {
                            const idx = mergedList.findIndex((x) => String(x?.id) === id);
                            if (idx >= 0) {
                                const combinedReadBy = Array.from(new Set([...(Array.isArray(prev.readBy) ? prev.readBy : []), ...inc.readBy]));
                                mergedList[idx] = { ...prev, readBy: combinedReadBy };
                            }
                        }
                    }
                    payload.setting_val = mergedList.slice(0, 500);
                    if (!payload.updated_at)
                        payload.updated_at = new Date().toISOString();
                }
                // Protect loan_records_data (Advance Salary) from stale snapshot overwrites or
                // accidental deletion during concurrent Web/Mobile writes.
                const isLoanRecordsSetting = (payload && typeof payload === 'object' && payload.setting_key === 'loan_records_data') ||
                    queryString.includes('loan_records_data');
                if (isLoanRecordsSetting && payload && typeof payload === 'object' && Array.isArray(payload.setting_val)) {
                    let existingLoans = [];
                    try {
                        const existingRes = await query(`SELECT setting_val FROM public.company_settings WHERE setting_key = 'loan_records_data' AND company_id = $1 LIMIT 1`, [callerCompanyId]);
                        const rawExisting = existingRes.rows[0]?.setting_val;
                        if (Array.isArray(rawExisting)) {
                            existingLoans = rawExisting;
                        }
                    }
                    catch {
                        // Fallback if DB query unavailable in mock environment
                    }
                    payload.setting_val = mergeLoanRecordsSetting({
                        existing: existingLoans,
                        incoming: payload.setting_val,
                        canManageLoans: isHrAdmin || isFinanceAdmin || isCeoUser,
                        callerEmpCode,
                        callerUuid,
                        callerName,
                    });
                    if (!payload.updated_at) {
                        payload.updated_at = new Date().toISOString();
                    }
                    mergedLoanRecordsForRelationalSync = payload.setting_val;
                }
            }
        }
        // Compress any face attendance photos to compact KB JPEGs before database storage
        if ((table === 'attendance_records' || table === 'face_logs') &&
            (method === 'POST' || method === 'PATCH' || method === 'PUT') &&
            payload) {
            payload = await compressAttendancePhotosInPayload(table, payload);
        }
        // Execute validated request directly against PostgreSQL inside a tenant-scoped
        // transaction (`SET LOCAL app.current_company_id = callerCompanyId`) so PostgreSQL
        // FORCE ROW LEVEL SECURITY returns only this company's authorized rows (never
        // routing through unauthenticated PostgREST `web_anon`).
        const sqlResult = await executeTenantScopedDataGatewayQuery({
            table,
            method,
            queryString,
            payload,
            prefer,
            companyId: callerCompanyId,
            isGlobalLookup: TENANT_GLOBAL_LOOKUP_TABLES.has(table),
        });
        if (!sqlResult.ok) {
            res.status(sqlResult.status).json({
                success: false,
                error: {
                    code: 'DATA_GATEWAY_UPSTREAM_ERROR',
                    message: sqlResult.errorText || `Database status ${sqlResult.status}`,
                },
            });
            return;
        }
        let data = sqlResult.data;
        // Immediately write-through any legacy company_settings.loan_records_data writes into
        // public.advance_salary_requests so Web/CEO/HR and newer Mobile clients see them instantly.
        if (table === 'company_settings' &&
            (method === 'POST' || method === 'PATCH' || method === 'PUT') &&
            Array.isArray(mergedLoanRecordsForRelationalSync)) {
            try {
                const syncResult = await advanceSalaryRepository.syncLegacySettingsIntoRelational(mergedLoanRecordsForRelationalSync, {
                    allowPrivilegedUpdates: isHrAdmin || isFinanceAdmin || isCeoUser,
                    emitNotifications: true,
                    companyId: callerCompanyId,
                });
                if (syncResult.imported.length > 0 || syncResult.updated > 0) {
                    await advanceSalaryRepository.mirrorAllToLegacySettings(callerCompanyId);
                }
            }
            catch (syncErr) {
                console.warn('[DataGateway] Advance salary relational sync warning:', syncErr?.message || syncErr);
            }
        }
        // Post-query sanitization and row-level ownership filtering
        const teamIdentifiers = !isPrivileged && rolePermissions?.dataAccess === 'team' &&
            (table === 'company_settings' || table === 'leave_requests' || table === 'attendance_records')
            ? await resolveManagerTeamIdentifiers(callerEmpCode, callerUuid)
            : undefined;
        const isRowVisibleToTeamOrSelf = (row) => {
            if (isRowOwnedByCaller(row, callerEmpCode, callerUuid))
                return true;
            if (!teamIdentifiers || teamIdentifiers.size === 0 || !row || typeof row !== 'object')
                return false;
            const empId = String(row.employee_id || row.employeeId || '').trim().toLowerCase();
            const empCode = String(row.employee_code || row.employee?.employee_id || row.employees?.employee_id || '').trim().toLowerCase();
            return Boolean((empId && teamIdentifiers.has(empId)) || (empCode && teamIdentifiers.has(empCode)));
        };
        if (table === 'employees') {
            if (Array.isArray(data)) {
                data = data.map((row) => {
                    const isSelf = isRowOwnedByCaller(row, callerEmpCode, callerUuid);
                    return sanitizeEmployeeRowForDirectory(row, isPrivileged || isSelf);
                });
            }
            else if (data && typeof data === 'object') {
                const isSelf = isRowOwnedByCaller(data, callerEmpCode, callerUuid);
                data = sanitizeEmployeeRowForDirectory(data, isPrivileged || isSelf);
            }
        }
        else if (table === 'company_settings') {
            const isSettingAllowedForTenant = (settingKey) => {
                if (isGrandfatheredCompany)
                    return true;
                const reqMods = getRequiredModulesForSettingKey(settingKey);
                if (reqMods.length === 0)
                    return true;
                return reqMods.some((m) => enabledModuleSet.has(m));
            };
            if (Array.isArray(data)) {
                data = data
                    .filter((row) => (isHrAdmin || !isSecretCompanySettingKey(row?.setting_key)) && isSettingAllowedForTenant(row?.setting_key))
                    .map((row) => sanitizeCompanySettingsRow(row, isPrivileged, isFinanceAdmin, callerEmpCode, callerUuid, teamIdentifiers));
            }
            else if (data && typeof data === 'object') {
                data = (!isHrAdmin && isSecretCompanySettingKey(data.setting_key)) || !isSettingAllowedForTenant(data.setting_key)
                    ? null
                    : sanitizeCompanySettingsRow(data, isPrivileged, isFinanceAdmin, callerEmpCode, callerUuid, teamIdentifiers);
            }
        }
        else if (!(isPrivileged || isFinanceAdmin) && (table === 'payroll_records' || table === 'salary_structures' || table === 'expenses')) {
            if (Array.isArray(data)) {
                data = data.filter((row) => isRowOwnedByCaller(row, callerEmpCode, callerUuid));
            }
            else if (data && !isRowOwnedByCaller(data, callerEmpCode, callerUuid)) {
                data = null;
            }
        }
        else if (!isHrAdmin && table === 'employee_documents') {
            if (Array.isArray(data)) {
                data = data.filter((row) => isRowOwnedByCaller(row, callerEmpCode, callerUuid));
            }
            else if (data && !isRowOwnedByCaller(data, callerEmpCode, callerUuid)) {
                data = null;
            }
        }
        else if (!isHrAdmin && table === 'candidates') {
            data = Array.isArray(data) ? [] : null;
        }
        else if (!isPrivileged && (table === 'leave_requests' || table === 'attendance_records')) {
            if (Array.isArray(data)) {
                data = data.filter((row) => isRowVisibleToTeamOrSelf(row));
            }
            else if (data && !isRowVisibleToTeamOrSelf(data)) {
                data = null;
            }
        }
        else if (!isPrivileged &&
            (table === 'face_logs' ||
                table === 'field_trip_sessions' ||
                table === 'field_location_points' ||
                table === 'field_tracking_alerts')) {
            if (Array.isArray(data)) {
                data = data.filter((row) => isRowOwnedByCaller(row, callerEmpCode, callerUuid));
            }
            else if (data && !isRowOwnedByCaller(data, callerEmpCode, callerUuid)) {
                data = null;
            }
        }
        else if (!isPrivileged && table === 'enterprise_tasks') {
            if (Array.isArray(data)) {
                data = data.filter((row) => isTaskVisibleToCaller(row, callerEmpCode, callerUuid, callerName));
            }
            else if (data && !isTaskVisibleToCaller(data, callerEmpCode, callerUuid, callerName)) {
                data = null;
            }
        }
        else if ((table === 'assets' || table === 'company_assets') && !isHrAdmin && rolePermissions?.dataAccess !== 'all') {
            if (Array.isArray(data)) {
                data = data.filter((row) => isAssetVisibleToCaller(row, callerEmpCode, callerUuid, callerName));
            }
            else if (data && !isAssetVisibleToCaller(data, callerEmpCode, callerUuid, callerName)) {
                data = null;
            }
        }
        else if (!isHrAdmin && table === 'shift_requests') {
            if (Array.isArray(data)) {
                data = data.filter((row) => isRowOwnedByCaller(row, callerEmpCode, callerUuid));
            }
            else if (data && !isRowOwnedByCaller(data, callerEmpCode, callerUuid)) {
                data = null;
            }
        }
        else if (!isPrivileged && (table === 'task_assignees' || table === 'task_updates' || table === 'notification_recipients')) {
            if (Array.isArray(data)) {
                data = data.filter((row) => isRowOwnedByCaller(row, callerEmpCode, callerUuid));
            }
            else if (data && !isRowOwnedByCaller(data, callerEmpCode, callerUuid)) {
                data = null;
            }
        }
        if (method !== 'GET' && (table === 'employees' || table === 'company_settings' || table === 'departments' || table === 'shift_assignments')) {
            authRepository.invalidateUserCache();
            memoryCache.invalidatePattern('emp_');
            memoryCache.invalidatePattern('employees_');
            memoryCache.invalidatePattern('ss_');
        }
        res.status(200).json({
            success: true,
            data,
        });
    }
    catch (err) {
        next(err);
    }
};
//# sourceMappingURL=dataGatewayController.js.map