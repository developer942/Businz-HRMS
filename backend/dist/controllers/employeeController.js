import crypto from 'crypto';
import bcrypt from 'bcrypt';
import { passwordResetRepository } from '../repositories/passwordResetRepository.js';
import { z } from 'zod';
import { employeeRepository } from '../repositories/employeeRepository.js';
import { authRepository } from '../repositories/authRepository.js';
import { auditRepository } from '../repositories/auditRepository.js';
import { generateTemporaryPassword } from '../services/passwordService.js';
import { sendCredentialEmail, sendOfferLetterEmail } from '../services/emailService.js';
import { createEmployeeSchema, updateEmployeeSchema } from '../validators/employeeValidators.js';
import { employeeProfileSyncService } from '../services/employeeProfileSyncService.js';
import { updateAccountStatusSchema } from '../validators/authValidators.js';
import { env } from '../config/env.js';
import { withTransaction } from '../config/database.js';
import { employeeLimitService, isActiveEmployeeRecord } from '../services/employeeLimitService.js';
import { superAdminSecurityService } from '../services/superAdminSecurityService.js';
const resolveAppOrigin = (req) => {
    const originHeader = String(req.headers.origin || '').trim();
    if (originHeader && /^https?:\/\//i.test(originHeader)) {
        return originHeader.replace(/\/+$/, '');
    }
    const envOrigin = String(process.env.FRONTEND_URL || '').trim();
    if (envOrigin && /^https?:\/\//i.test(envOrigin)) {
        return envOrigin.replace(/\/+$/, '');
    }
    return 'https://hrms.businz.com';
};
const sendOfferLetterSchema = z.object({
    to: z.string().email(),
    candidateName: z.string().trim().min(1),
    employeeCode: z.string().trim().optional(),
    subject: z.string().trim().min(1),
    letterBody: z.string().trim().min(1),
    companyName: z.string().trim().optional(),
    companyId: z.string().trim().optional(),
    logoUrl: z.string().trim().optional(),
    signatureImageUrl: z.string().trim().optional(),
    stampImageUrl: z.string().trim().optional(),
    signatoryName: z.string().trim().optional(),
    signatoryDesignation: z.string().trim().optional(),
    pdfAttachment: z.object({
        filename: z.string().trim().min(1),
        base64: z.string().min(1),
    }).optional(),
});
const resolveScopedCompanyId = (req) => {
    const tenantCompany = req.tenant?.companyId || req.user?.company_id || 'company-a';
    if (req.user?.isPlatformSuperAdmin) {
        const requested = (typeof req.query?.companyId === 'string' && req.query.companyId.trim()) ||
            (typeof req.body?.companyId === 'string' && req.body.companyId.trim()) ||
            (typeof req.body?.company_id === 'string' && req.body.company_id.trim());
        if (requested)
            return requested;
    }
    return tenantCompany;
};
const SENSITIVE_EMPLOYEE_VIEW_ROLES = new Set([
    'Super Admin',
    'CEO',
    'Admin',
    'ERP Administrator',
    'HR Manager',
    'HR Admin',
    'HR',
    'Finance Manager',
    'Finance',
    'Accountant',
    'Accounts',
]);
const SENSITIVE_EMPLOYEE_EDIT_ROLES = new Set([
    'Super Admin',
    'CEO',
    'Admin',
    'ERP Administrator',
    'HR Manager',
    'HR Admin',
    'HR',
    'Finance Manager',
    'Finance',
    'Accountant',
    'Accounts',
]);
const SENSITIVE_EMP_FIELD_RE = /aadha+r|bank|account_?num|ifsc|salary|ctc|allowance|pan_?num|^pan$|uan|pf_?num|esi_?num|with_?pf|payroll_?elig|password|secret|token|document|kyc|identity|_versionHistory|last_?drawn|emergency_?contact|address|pincode|dob|personal_?email/i;
function redactColleagueSensitiveFields(emp) {
    if (!emp || typeof emp !== 'object')
        return emp;
    const scrubDeep = (val, depth = 0) => {
        if (depth > 8 || val === null || val === undefined || typeof val !== 'object')
            return val;
        if (Array.isArray(val))
            return val.map((item) => scrubDeep(item, depth + 1));
        const out = {};
        for (const [k, v] of Object.entries(val)) {
            if (SENSITIVE_EMP_FIELD_RE.test(k))
                continue;
            out[k] = scrubDeep(v, depth + 1);
        }
        return out;
    };
    return scrubDeep(emp);
}
function hasSensitiveProfileMutation(payload) {
    if (!payload || typeof payload !== 'object')
        return false;
    const sensitiveKeys = [
        'salaryDetails', 'basicSalary', 'grossSalary', 'monthlyCtc', 'allowances', 'withPf',
        'bankDetails', 'bankName', 'accountNumber', 'ifscCode',
        'panNumber', 'uanNumber', 'aadhaarNumber', 'aadhaar', 'aadharNumber', 'aadhar', 'documents',
        'basic_salary', 'gross_salary', 'bank_name', 'account_number', 'ifsc_code',
        'pan_number', 'uan_number', 'aadhaar_number', 'aadhar_number',
    ];
    return sensitiveKeys.some((k) => payload[k] !== undefined);
}
export const getEmployees = async (req, res, next) => {
    try {
        const companyId = resolveScopedCompanyId(req);
        const { department, status, search, includeInactive } = req.query;
        const shouldIncludeInactive = includeInactive !== undefined
            ? String(includeInactive).toLowerCase() !== 'false'
            : true;
        let list = await employeeRepository.getEmployees({
            department: department,
            status: status,
            search: search,
            companyId,
            includeInactive: shouldIncludeInactive,
        });
        // Enforce data access scoping based on user's role configuration
        if (req.dataAccessScope && req.dataAccessScope.level !== 'all') {
            const { level, employeeId, department: userDept } = req.dataAccessScope;
            const callerUuid = String(req.user?.id || '').trim().toLowerCase();
            const callerCode = String(employeeId || req.user?.employeeId || '').trim().toLowerCase();
            if (level === 'own') {
                list = list.filter(emp => (callerUuid && emp.id.toLowerCase() === callerUuid) ||
                    (callerCode && (emp.id.toLowerCase() === callerCode || emp.employeeId.toLowerCase() === callerCode)));
            }
            else if (level === 'department' && userDept) {
                list = list.filter(emp => String(emp.department || '').trim().toLowerCase() === userDept.trim().toLowerCase());
            }
            else if (level === 'team' && (callerCode || callerUuid)) {
                list = list.filter(emp => {
                    const mgrId = String(emp.reportingManagerId || emp.reporting_manager_id || '').trim().toLowerCase();
                    return ((callerUuid && (emp.id.toLowerCase() === callerUuid || mgrId === callerUuid)) ||
                        (callerCode && (emp.id.toLowerCase() === callerCode || emp.employeeId.toLowerCase() === callerCode || mgrId === callerCode)));
                });
            }
        }
        const canViewColleagueSensitive = Boolean(req.user && SENSITIVE_EMPLOYEE_VIEW_ROLES.has(req.user.role));
        if (!canViewColleagueSensitive) {
            const callerUuid = String(req.user?.id || '').trim().toLowerCase();
            const callerCode = String(req.user?.employeeId || '').trim().toLowerCase();
            list = list.map((emp) => {
                const isSelf = (callerUuid && emp.id.toLowerCase() === callerUuid) ||
                    (callerCode && (emp.id.toLowerCase() === callerCode || emp.employeeId.toLowerCase() === callerCode));
                return isSelf ? emp : redactColleagueSensitiveFields(emp);
            });
        }
        res.status(200).json({
            success: true,
            data: list,
        });
    }
    catch (err) {
        console.error('[EmployeeIntegrityMonitor] GET_EMPLOYEES_FAILED', {
            message: err instanceof Error ? err.message : 'Unknown error',
        });
        next(err);
    }
};
/**
 * Lightweight, PII-free active employee directory strictly for task assignment & collaboration pickers.
 * Accessible to any authenticated user with tasks or employees view permission without exposing
 * sensitive HR/payroll fields (salary, bank, PAN/UAN, phone, address, DOB, credentials).
 */
export const getAssignableEmployeeDirectory = async (req, res, next) => {
    try {
        const { department, search } = req.query;
        const callerCompanyId = resolveScopedCompanyId(req);
        const list = await employeeRepository.getEmployees({
            department: typeof department === 'string' && department.trim() && department.trim().toUpperCase() !== 'ALL'
                ? department.trim()
                : undefined,
            search: typeof search === 'string' && search.trim() ? search.trim() : undefined,
            companyId: callerCompanyId,
            includeInactive: false,
        });
        const normalizedCallerCompany = callerCompanyId.trim().toLowerCase();
        const directory = list
            .filter((emp) => {
            const statusLower = String(emp.status || 'Active').trim().toLowerCase();
            const acctUpper = String(emp.accountStatus || 'ACTIVE').trim().toUpperCase();
            if (statusLower === 'inactive' || statusLower === 'terminated' || emp.isArchived)
                return false;
            if (acctUpper === 'DEACTIVATED' || acctUpper === 'DISABLED')
                return false;
            if (normalizedCallerCompany && emp.companyId && String(emp.companyId).trim().toLowerCase() !== normalizedCallerCompany) {
                return false;
            }
            return true;
        })
            .map((emp) => ({
            id: emp.id,
            employeeId: emp.employeeId,
            firstName: emp.firstName,
            lastName: emp.lastName,
            department: emp.department || 'General',
            departmentId: emp.departmentId || '',
            designation: emp.designation || 'Staff',
            role: emp.role || emp.profile_data?.role || 'Employee',
            status: emp.status || 'Active',
            accountStatus: emp.accountStatus || 'ACTIVE',
            email: emp.email || '',
            avatar: emp.profile_data?.avatar || emp.avatar || '',
        }));
        res.status(200).json({
            success: true,
            data: directory,
        });
    }
    catch (err) {
        next(err);
    }
};
export const getEmployeeById = async (req, res, next) => {
    try {
        const id = String(req.params.id);
        const companyId = resolveScopedCompanyId(req);
        const emp = await employeeRepository.getEmployeeById(id, companyId);
        if (!emp) {
            res.status(404).json({
                success: false,
                error: {
                    code: 'NOT_FOUND',
                    message: `Employee with ID ${id} not found`,
                    details: [],
                },
            });
            return;
        }
        // Enforce data access scoping on single employee fetch
        if (req.dataAccessScope && req.dataAccessScope.level !== 'all') {
            const { level, employeeId, department: userDept } = req.dataAccessScope;
            const callerUuid = String(req.user?.id || '').trim().toLowerCase();
            const callerCode = String(employeeId || req.user?.employeeId || '').trim().toLowerCase();
            const isSelf = (callerUuid && emp.id.toLowerCase() === callerUuid) ||
                (callerCode && (emp.id.toLowerCase() === callerCode || emp.employeeId.toLowerCase() === callerCode));
            if (level === 'own' && !isSelf) {
                res.status(403).json({
                    success: false,
                    error: {
                        code: 'FORBIDDEN',
                        message: 'You only have permission to view your own employee profile.',
                        details: [],
                    },
                });
                return;
            }
            if (level === 'department' && userDept && !isSelf && String(emp.department || '').trim().toLowerCase() !== userDept.trim().toLowerCase()) {
                res.status(403).json({
                    success: false,
                    error: {
                        code: 'FORBIDDEN',
                        message: 'You only have permission to view employees in your department.',
                        details: [],
                    },
                });
                return;
            }
            if (level === 'team' && !isSelf) {
                const mgrId = String(emp.reportingManagerId || emp.reporting_manager_id || '').trim().toLowerCase();
                const isReport = Boolean((callerUuid && mgrId === callerUuid) || (callerCode && mgrId === callerCode));
                if (!isReport) {
                    res.status(403).json({
                        success: false,
                        error: {
                            code: 'FORBIDDEN',
                            message: 'You only have permission to view employees in your reporting team.',
                            details: [],
                        },
                    });
                    return;
                }
            }
        }
        const canViewColleagueSensitive = Boolean(req.user && SENSITIVE_EMPLOYEE_VIEW_ROLES.has(req.user.role));
        const callerUuid = String(req.user?.id || '').trim().toLowerCase();
        const callerCode = String(req.user?.employeeId || '').trim().toLowerCase();
        const isSelfEmp = (callerUuid && emp.id.toLowerCase() === callerUuid) ||
            (callerCode && (emp.id.toLowerCase() === callerCode || emp.employeeId.toLowerCase() === callerCode));
        res.status(200).json({
            success: true,
            data: (canViewColleagueSensitive || isSelfEmp) ? emp : redactColleagueSensitiveFields(emp),
        });
    }
    catch (err) {
        next(err);
    }
};
/**
 * Atomically creates employee record + bcrypt login credentials inside a single PostgreSQL
 * transaction, commits first, and only then dispatches credential notification email.
 * Never exposes plaintext passwords or hashes in API responses.
 */
export const createEmployee = async (req, res, next) => {
    const requestId = String(req.headers['x-request-id'] || crypto.randomUUID());
    try {
        const rawEmpType = req.body.employmentType ?? req.body.employment_type;
        if (rawEmpType !== undefined && rawEmpType !== null && typeof rawEmpType === 'string' && !rawEmpType.trim()) {
            res.status(400).json({
                success: false,
                error: {
                    code: 'INVALID_EMPLOYMENT_TYPE',
                    message: 'Employment Type is mandatory. Please select a valid Employment Type.',
                    details: [{ field: 'employmentType', message: 'Employment Type is mandatory.' }],
                },
            });
            return;
        }
        const validated = createEmployeeSchema.parse(req.body);
        const cleanEmail = validated.email.toLowerCase().trim();
        const performer = req.user?.email || 'HR Department';
        const companyId = resolveScopedCompanyId(req);
        // Use secure one-time invite link onboarding by default (or when no explicit password is provided).
        // Backward-compatible: legacy API callers/tests that explicitly pass a password without useInviteLink=true continue working.
        const rawProvidedPassword = typeof (req.body.password ?? validated.password) === 'string'
            ? String(req.body.password ?? validated.password).trim()
            : '';
        const useInviteLink = req.body.useInviteLink === true || !rawProvidedPassword;
        const temporaryPassword = useInviteLink
            ? crypto.randomBytes(24).toString('base64url')
            : rawProvidedPassword;
        // Determine role strictly from explicit role selection when provided (CEO, HR, Accounts, Employee)
        const rawExplicitRole = String(req.body.role || req.body.systemAccess?.role || '').trim();
        const hasExplicitRole = rawExplicitRole.length > 0;
        const normalizeExplicitRole = (raw) => {
            const lower = raw.trim().toLowerCase();
            if (lower === 'ceo')
                return 'CEO';
            if (lower === 'super admin' || lower === 'super_admin')
                return 'Super Admin';
            if (lower === 'hr' || lower === 'hr manager' || lower === 'hr admin' || lower === 'hr_admin' || lower === 'admin') {
                return 'HR Manager';
            }
            if (lower === 'accounts' || lower === 'accountant' || lower === 'finance' || lower === 'finance manager' || lower === 'finance_manager') {
                return 'Finance Manager';
            }
            if (lower === 'department manager' || lower === 'dept manager' || lower === 'dept_manager' || lower === 'department head') {
                return 'Department Manager';
            }
            if (lower === 'employee')
                return 'Employee';
            return raw.trim();
        };
        const userRole = hasExplicitRole
            ? normalizeExplicitRole(rawExplicitRole)
            : ((validated.designation || '').toLowerCase().includes('ceo') || (validated.department || '').toLowerCase() === 'management'
                ? 'CEO'
                : (validated.designation || '').toLowerCase().includes('hr') || (validated.department || '').toLowerCase() === 'hr'
                    ? 'HR Manager'
                    : (validated.designation || '').toLowerCase().includes('account') || (validated.designation || '').toLowerCase().includes('finance') || (validated.department || '').toLowerCase() === 'accounts' || (validated.department || '').toLowerCase() === 'finance'
                        ? 'Finance Manager'
                        : 'Employee');
        // Prevent privilege escalation: only Company CEO / Super Admin may assign CEO or Super Admin roles
        const callerRoleLower = String(req.user?.role || '').trim().toLowerCase();
        const isCallerExecutive = Boolean(req.user?.isPlatformSuperAdmin) ||
            callerRoleLower === 'ceo' ||
            callerRoleLower === 'super admin' ||
            callerRoleLower === 'super_admin' ||
            callerRoleLower === 'management';
        if (!isCallerExecutive && (userRole === 'CEO' || userRole === 'Super Admin')) {
            res.status(403).json({
                success: false,
                error: {
                    code: 'ROLE_ESCALATION_FORBIDDEN',
                    message: 'Only the Company CEO can assign the CEO role. HR can onboard HR, Accounts, Manager, and Employee accounts within this company.',
                    details: [],
                },
            });
            return;
        }
        if (cleanEmail === env.SYSTEM_SUPER_ADMIN_EMAIL.trim().toLowerCase()) {
            res.status(400).json({
                success: false,
                error: {
                    code: 'PLATFORM_ADMIN_EMAIL_FORBIDDEN',
                    message: 'Cannot assign a Platform Super Admin email to a company employee account.',
                    details: [],
                },
            });
            return;
        }
        const incomingSystemAccess = req.body.systemAccess && typeof req.body.systemAccess === 'object' ? { ...req.body.systemAccess } : {};
        delete incomingSystemAccess.password;
        delete incomingSystemAccess.portalPassword;
        delete incomingSystemAccess.plainPassword;
        // ATOMIC CREATE: employee master row + bcrypt login + role + shift + salary structure + CREATE audit log
        const newEmp = await employeeRepository.createEmployee({
            ...validated,
            employeeId: validated.employeeId?.trim() || undefined,
            email: cleanEmail,
            companyId,
            role: userRole,
            systemAccess: {
                ...incomingSystemAccess,
                role: userRole,
                roleExplicitlySet: hasExplicitRole || Boolean(incomingSystemAccess.roleExplicitlySet),
            },
            mustChangePassword: true,
            accountStatus: 'ACTIVE',
            status: 'Active',
            password: temporaryPassword,
        }, {
            actor: {
                id: req.user?.id,
                email: performer,
                employeeId: req.user?.employeeId,
            },
            requestId,
        });
        const employeeCode = newEmp.employeeId;
        newEmp.authUserId = newEmp.id;
        // Audit log: employee login created
        await auditRepository.recordLog('EMPLOYEE_LOGIN_CREATED', employeeCode, performer, {
            email: cleanEmail,
            authUserId: newEmp.id,
            requestId,
        });
        // Issue one-time 48h invite link (SHA-256 hashed in DB) when onboarding via invite link
        let generatedInvite = null;
        if (useInviteLink) {
            try {
                generatedInvite = await superAdminSecurityService.issueEmployeeOnboardingInvite({
                    companyId,
                    employeeRecordId: newEmp.id,
                    email: cleanEmail,
                    fullName: `${validated.firstName} ${validated.lastName || ''}`.trim(),
                    employeeCode,
                    roleLabel: userRole,
                    actorEmail: performer,
                    expiresHours: 48,
                });
            }
            catch (inviteErr) {
                console.warn('[EmployeeInvite] Could not generate one-time invite link:', inviteErr?.message || inviteErr);
            }
        }
        const setupUrl = generatedInvite ? `${resolveAppOrigin(req)}${generatedInvite.invitePath}` : undefined;
        // Dispatch onboarding invite / credential email ONLY AFTER database transaction has committed
        const emailResult = await sendCredentialEmail({
            to: cleanEmail,
            employeeName: `${validated.firstName} ${validated.lastName || ''}`.trim(),
            employeeCode,
            ...(setupUrl ? { setupUrl } : { temporaryPassword }),
            companyId,
        });
        newEmp.credentialEmailStatus = emailResult.status;
        newEmp.credentialEmailSentAt = emailResult.sentAt;
        try {
            await authRepository.updateEmailStatus(cleanEmail, emailResult.status, emailResult.sentAt);
        }
        catch {
            // Non-fatal: employee record is already durably committed
        }
        await auditRepository.recordLog(emailResult.status === 'SENT' ? 'CREDENTIAL_EMAIL_SENT' : 'CREDENTIAL_EMAIL_FAILED', employeeCode, performer, {
            email: cleanEmail,
            deliveryStatus: emailResult.status,
            inviteIssued: Boolean(generatedInvite),
            error: emailResult.error,
            requestId,
        });
        const isEmailOk = emailResult.status === 'SENT';
        // Strictly guarantee zero password/secret fields in API response
        const safeResponse = {
            ...newEmp,
            authUserId: newEmp.id,
            accountStatus: 'ACTIVE',
            mustChangePassword: true,
            credentialEmailStatus: emailResult.status,
            credentialEmailSentAt: emailResult.sentAt,
            ...(generatedInvite ? { invite: generatedInvite } : {}),
        };
        delete safeResponse.password;
        delete safeResponse.portalPassword;
        delete safeResponse.temporaryPassword;
        delete safeResponse.plainPassword;
        delete safeResponse.passwordHash;
        res.status(201).json({
            success: true,
            status: isEmailOk ? 'CREATED' : 'EMAIL_FAILED',
            message: generatedInvite
                ? isEmailOk
                    ? 'Employee onboarded and one-time account setup invite link sent.'
                    : 'Employee created and one-time invite link generated (email delivery unavailable — copy and share the link).'
                : isEmailOk
                    ? 'Employee onboarded and login account credentials sent successfully.'
                    : 'Employee created successfully, but login credential email could not be delivered.',
            data: safeResponse,
        });
    }
    catch (err) {
        console.error('[EmployeeIntegrityMonitor] CREATE_EMPLOYEE_FAILED', {
            requestId,
            code: err?.code,
            message: err instanceof Error ? err.message : 'Unknown error',
        });
        next(err);
    }
};
export const updateEmployee = async (req, res, next) => {
    try {
        const id = String(req.params.id);
        const requestId = String(req.headers['x-request-id'] || crypto.randomUUID());
        const safeBody = { ...(req.body || {}) };
        // Strictly decouple ALL password fields from employee profile updates
        delete safeBody.password;
        delete safeBody.portalPassword;
        delete safeBody.portal_password;
        delete safeBody.passwordHash;
        delete safeBody.password_hash;
        delete safeBody.plainPassword;
        delete safeBody.temporaryPassword;
        delete safeBody.mustChangePassword;
        if (safeBody.systemAccess && typeof safeBody.systemAccess === 'object') {
            safeBody.systemAccess = { ...safeBody.systemAccess };
            delete safeBody.systemAccess.password;
            delete safeBody.systemAccess.portalPassword;
        }
        if (hasSensitiveProfileMutation(safeBody) && (!req.user || !SENSITIVE_EMPLOYEE_EDIT_ROLES.has(req.user.role))) {
            res.status(403).json({
                success: false,
                error: {
                    code: 'SENSITIVE_PROFILE_FORBIDDEN',
                    message: 'Salary, bank, and Aadhaar/KYC changes require an authorized HR, payroll, finance, or administrator role.',
                    details: [],
                },
            });
            return;
        }
        const validated = updateEmployeeSchema.parse(safeBody);
        const requestedUpdateRole = String(safeBody.role || safeBody.systemAccess?.role || '').trim().toLowerCase();
        if (requestedUpdateRole === 'ceo' || requestedUpdateRole === 'super admin' || requestedUpdateRole === 'super_admin') {
            const callerRoleLower = String(req.user?.role || '').trim().toLowerCase();
            const isCallerExecutive = Boolean(req.user?.isPlatformSuperAdmin) ||
                callerRoleLower === 'ceo' ||
                callerRoleLower === 'super admin' ||
                callerRoleLower === 'super_admin' ||
                callerRoleLower === 'management';
            if (!isCallerExecutive) {
                res.status(403).json({
                    success: false,
                    error: {
                        code: 'ROLE_ESCALATION_FORBIDDEN',
                        message: 'Only the Company CEO can assign or promote the CEO role.',
                        details: [],
                    },
                });
                return;
            }
        }
        const companyId = resolveScopedCompanyId(req);
        const updated = await employeeRepository.updateEmployee(id, validated, {
            actor: {
                id: req.user?.id,
                email: req.user?.email || 'HR Department',
                employeeId: req.user?.employeeId,
            },
            requestId,
            companyId,
        });
        if (!updated) {
            res.status(404).json({
                success: false,
                error: {
                    code: 'NOT_FOUND',
                    message: `Employee with ID ${id} not found`,
                    details: [],
                },
            });
            return;
        }
        res.status(200).json({
            success: true,
            data: updated,
        });
    }
    catch (err) {
        next(err);
    }
};
export const syncEmployeeProfile = async (req, res, next) => {
    const requestId = String(req.headers['x-request-id'] || crypto.randomUUID());
    try {
        const id = String(req.params.id || '').trim();
        const hasWrappedEmployee = req.body?.employee && typeof req.body.employee === 'object' && !Array.isArray(req.body.employee);
        const hasDirectPayload = !hasWrappedEmployee && req.body && typeof req.body === 'object' && !Array.isArray(req.body) && Object.keys(req.body).some(k => k !== 'options' && k !== 'employee');
        const rawPayload = hasWrappedEmployee ? req.body.employee : (hasDirectPayload ? req.body : null);
        const options = { ...(req.body?.options || {}), requestId };
        if (!id || !rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
            res.status(422).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Employee profile payload is required.', details: [] } });
            return;
        }
        // Password lifecycle is strictly isolated from profile synchronization.
        // Dedicated auth/reset-password endpoints are the ONLY password writers.
        const safePayload = { ...rawPayload };
        delete safePayload.password;
        delete safePayload.portalPassword;
        delete safePayload.portal_password;
        delete safePayload.passwordHash;
        delete safePayload.password_hash;
        delete safePayload.plainPassword;
        delete safePayload.temporaryPassword;
        delete safePayload.mustChangePassword;
        if (safePayload.systemAccess && typeof safePayload.systemAccess === 'object') {
            safePayload.systemAccess = { ...safePayload.systemAccess };
            delete safePayload.systemAccess.password;
            delete safePayload.systemAccess.portalPassword;
            delete safePayload.systemAccess.plainPassword;
        }
        const validated = updateEmployeeSchema.parse(safePayload);
        const companyId = resolveScopedCompanyId(req);
        if (validated.email) {
            const cleanEmail = validated.email.toLowerCase().trim();
            const existing = await employeeRepository.findByEmail(cleanEmail, companyId);
            if (existing && existing.id.toLowerCase() !== id.toLowerCase() && existing.employeeId.toLowerCase() !== id.toLowerCase()) {
                res.status(409).json({
                    success: false,
                    error: {
                        code: 'DUPLICATE_EMAIL',
                        message: 'Email ID already exists.',
                        details: [],
                    },
                });
                return;
            }
        }
        const mergedPayload = {
            ...safePayload,
            ...(validated.email !== undefined ? { email: validated.email } : {}),
            ...(validated.firstName !== undefined ? { firstName: validated.firstName } : {}),
            ...(validated.lastName !== undefined ? { lastName: validated.lastName } : {}),
            ...(validated.phone !== undefined ? { phone: validated.phone } : {}),
        };
        const sensitiveChange = hasSensitiveProfileMutation(mergedPayload);
        if (sensitiveChange && (!req.user || !SENSITIVE_EMPLOYEE_EDIT_ROLES.has(req.user.role))) {
            res.status(403).json({ success: false, error: { code: 'SENSITIVE_PROFILE_FORBIDDEN', message: 'Salary, bank, and Aadhaar/KYC changes require an authorized HR, payroll, finance, or administrator role.', details: [] } });
            return;
        }
        const actorContext = {
            ...(req.user || {}),
            company_id: companyId,
        };
        const result = await employeeProfileSyncService.save(id, mergedPayload, options, actorContext);
        res.status(200).json({ success: true, data: result.employee, dependencies: result.dependencies });
    }
    catch (err) {
        console.error('[EmployeeIntegrityMonitor] PROFILE_SYNC_FAILED', {
            requestId,
            code: err?.code,
            message: err instanceof Error ? err.message : 'Unknown error',
        });
        next(err);
    }
};
/**
 * Safe Soft-Deactivation (replaces physical deletion to protect all historical HRMS data).
 */
export const deleteEmployee = async (req, res, next) => {
    const requestId = String(req.headers['x-request-id'] || crypto.randomUUID());
    try {
        const id = String(req.params.id);
        const companyId = resolveScopedCompanyId(req);
        const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : undefined;
        const deactivated = await employeeRepository.deactivateEmployee(id, {
            actor: {
                id: req.user?.id,
                email: req.user?.email || 'HR Department',
                employeeId: req.user?.employeeId,
            },
            requestId,
            reason,
            companyId,
        });
        if (!deactivated) {
            res.status(404).json({
                success: false,
                error: {
                    code: 'NOT_FOUND',
                    message: `Employee with ID ${id} not found`,
                    details: [],
                },
            });
            return;
        }
        res.status(200).json({
            success: true,
            deactivated: true,
            preservedHistory: true,
            message: `Employee ${deactivated.employeeId} has been deactivated and archived while preserving all historical HRMS records.`,
            data: deactivated,
        });
    }
    catch (err) {
        next(err);
    }
};
/**
 * Admin-only Employee Change History endpoint (immutable profile audit logs + non-sensitive auth timeline).
 */
export const getEmployeeAuditHistory = async (req, res, next) => {
    try {
        const id = String(req.params.id || '').trim();
        const limit = req.query.limit ? Number(req.query.limit) : 50;
        const companyId = resolveScopedCompanyId(req);
        const history = await employeeRepository.getEmployeeAuditHistory(id, limit, companyId);
        res.status(200).json({
            success: true,
            data: history,
        });
    }
    catch (err) {
        next(err);
    }
};
/**
 * Admin-only read-only Employee Directory integrity & database identity summary (zero PII/secrets).
 */
export const getEmployeeIntegritySummary = async (req, res, next) => {
    try {
        const companyId = resolveScopedCompanyId(req);
        const summary = await employeeRepository.getDirectoryIntegritySummary(companyId || undefined);
        res.status(200).json({
            success: true,
            data: summary,
        });
    }
    catch (err) {
        next(err);
    }
};
export const sendEmployeeOfferLetter = async (req, res, next) => {
    try {
        const validated = sendOfferLetterSchema.parse(req.body);
        const performer = req.user?.email || 'HR Department';
        const companyId = resolveScopedCompanyId(req);
        const result = await sendOfferLetterEmail({
            ...validated,
            companyId,
        });
        await auditRepository.recordLog('CREDENTIAL_EMAIL_SENT', validated.employeeCode || validated.to, performer, {
            email: validated.to,
            emailType: 'OFFER_LETTER',
            deliveryStatus: result.status,
            error: result.error,
        });
        if (result.status === 'FAILED') {
            res.status(502).json({
                success: false,
                status: result.status,
                error: {
                    code: 'OFFER_EMAIL_FAILED',
                    message: result.error || 'Offer letter email could not be delivered.',
                },
            });
            return;
        }
        res.status(200).json({
            success: true,
            status: result.status,
            message: 'Offer letter email sent successfully.',
            data: {
                sentAt: result.sentAt,
            },
        });
    }
    catch (err) {
        next(err);
    }
};
/**
 * HR Action: Reset / Resend Login Credentials
 */
export const resetEmployeeLogin = async (req, res, next) => {
    try {
        const id = String(req.params.id);
        const companyId = resolveScopedCompanyId(req);
        const emp = await employeeRepository.getEmployeeById(id, companyId);
        if (!emp) {
            res.status(404).json({
                success: false,
                error: {
                    code: 'NOT_FOUND',
                    message: `Employee with ID ${id} not found`,
                    details: [],
                },
            });
            return;
        }
        const performer = req.user?.email || 'HR Department';
        const result = await authRepository.resetLoginCredentials(emp.employeeId, performer, companyId);
        if (!result.success) {
            res.status(400).json({
                success: false,
                error: {
                    code: 'RESET_FAILED',
                    message: result.message || 'Failed to reset employee login credentials',
                    details: [],
                },
            });
            return;
        }
        res.status(200).json({
            success: true,
            message: 'New login credentials generated and dispatched to registered email.',
            data: {
                employeeId: emp.employeeId,
                email: emp.email,
                temporaryPassword: result.temporaryPassword,
                emailStatus: result.emailStatus,
                mustChangePassword: true,
            },
        });
    }
    catch (err) {
        next(err);
    }
};
/**
 * HR Action: Enable or Disable Employee Login Access
 */
export const updateEmployeeLoginStatus = async (req, res, next) => {
    try {
        const id = String(req.params.id);
        const companyId = resolveScopedCompanyId(req);
        const validated = updateAccountStatusSchema.parse(req.body);
        const emp = await employeeRepository.getEmployeeById(id, companyId);
        if (!emp) {
            res.status(404).json({
                success: false,
                error: {
                    code: 'NOT_FOUND',
                    message: `Employee with ID ${id} not found`,
                    details: [],
                },
            });
            return;
        }
        // If reactivating an ARCHIVED login whose employment status is active, enforce plan employee limit
        if (validated.status === 'ACTIVE' &&
            !isActiveEmployeeRecord(emp.status, emp.accountStatus) &&
            isActiveEmployeeRecord(emp.status, 'ACTIVE')) {
            await withTransaction(async (client) => {
                await employeeLimitService.assertCanAddActiveEmployees(client, companyId, 1);
            });
        }
        const performer = req.user?.email || 'HR Department';
        const result = await authRepository.updateAccountStatus(emp.employeeId, validated.status, performer, companyId);
        if (!result.success) {
            res.status(400).json({
                success: false,
                error: {
                    code: 'STATUS_UPDATE_FAILED',
                    message: result.message || 'Failed to update login status',
                    details: [],
                },
            });
            return;
        }
        res.status(200).json({
            success: true,
            message: `Employee login access has been ${validated.status === 'ACTIVE' ? 'activated' : 'deactivated'}.`,
            data: {
                employeeId: emp.employeeId,
                accountStatus: validated.status,
            },
        });
    }
    catch (err) {
        next(err);
    }
};
/**
 * HR View: Get detailed employee login account status and audit history
 */
export const getEmployeeLoginAccount = async (req, res, next) => {
    try {
        const id = String(req.params.id);
        const companyId = resolveScopedCompanyId(req);
        const emp = await employeeRepository.getEmployeeById(id, companyId);
        if (!emp) {
            res.status(404).json({
                success: false,
                error: {
                    code: 'NOT_FOUND',
                    message: `Employee with ID ${id} not found`,
                    details: [],
                },
            });
            return;
        }
        const authUser = await authRepository.findByIdentifier(emp.employeeId, companyId);
        const auditLogs = await auditRepository.getLogs({ employeeId: emp.employeeId, limit: 15 });
        const passwordStatus = authUser?.mustChangePassword
            ? 'Temporary Password Active'
            : 'Password Changed';
        res.status(200).json({
            success: true,
            data: {
                userId: emp.employeeId,
                email: emp.email,
                accountStatus: authUser?.accountStatus || emp.accountStatus || 'ACTIVE',
                authAccount: authUser ? 'Created' : 'Not Created',
                credentialEmailStatus: authUser?.credentialEmailStatus || emp.credentialEmailStatus || 'NOT_SENT',
                credentialEmailSentAt: authUser?.credentialEmailSentAt || emp.credentialEmailSentAt || null,
                lastLoginAt: authUser?.lastLoginAt || emp.lastLoginAt || 'Never',
                mustChangePassword: authUser?.mustChangePassword ?? emp.mustChangePassword ?? false,
                passwordStatus,
                auditLogs,
            },
        });
    }
    catch (err) {
        next(err);
    }
};
export const sendEmployeeCredentials = async (req, res, next) => {
    try {
        const { employeeCode, loginUrl } = req.body;
        if (!employeeCode) {
            res.status(400).json({
                success: false,
                error: {
                    code: 'BAD_REQUEST',
                    message: 'employeeCode is required to dispatch account setup credentials',
                    details: [],
                },
            });
            return;
        }
        const companyId = resolveScopedCompanyId(req);
        const cleanEmpCode = String(employeeCode).trim();
        const emp = await employeeRepository.findByEmployeeId(cleanEmpCode, companyId);
        if (!emp) {
            res.status(404).json({
                success: false,
                error: {
                    code: 'NOT_FOUND',
                    message: `Employee with code "${cleanEmpCode}" does not exist in the workforce directory.`,
                    details: [],
                },
            });
            return;
        }
        if (!emp.email || !emp.email.includes('@')) {
            res.status(400).json({
                success: false,
                error: {
                    code: 'NO_VALID_EMAIL',
                    message: `Employee ${cleanEmpCode} does not have a valid registered email address.`,
                    details: [],
                },
            });
            return;
        }
        // Anti-Abuse: Prevent arbitrary recipient injection. Must match registered email.
        const requestedTo = req.body.to ? String(req.body.to).trim().toLowerCase() : null;
        if (requestedTo && requestedTo !== emp.email.toLowerCase()) {
            res.status(400).json({
                success: false,
                error: {
                    code: 'RECIPIENT_MISMATCH',
                    message: `Recipient email mismatch. Account setup credentials can only be dispatched to the employee's verified registered email (${emp.email}). Arbitrary recipients are strictly blocked.`,
                    details: [],
                },
            });
            return;
        }
        const performer = req.user?.email || 'HR Department';
        // Generate secure one-time account setup link (NO plaintext passwords)
        const setupToken = passwordResetRepository.generateResetToken(emp.employeeId, emp.email.toLowerCase());
        await passwordResetRepository.createResetRecord({
            employeeId: emp.employeeId,
            otpHash: await bcrypt.hash(setupToken.slice(-32), 10),
            expiresAt: new Date(Date.now() + 15 * 60 * 1000),
        });
        const baseLoginUrl = loginUrl || 'https://hrms.businz.com/login';
        const baseUrl = baseLoginUrl.replace(/\/login\/?$/, '');
        const setupUrl = `${baseUrl}/reset-password?setupToken=${setupToken}&employeeCode=${encodeURIComponent(emp.employeeId)}`;
        const emailResult = await sendCredentialEmail({
            to: emp.email.toLowerCase(),
            employeeName: `${emp.firstName} ${emp.lastName || ''}`.trim() || 'Employee',
            employeeCode: emp.employeeId,
            setupUrl,
            loginUrl: baseLoginUrl,
            companyId,
        });
        // Record comprehensive audit log
        await auditRepository.recordLog('CREDENTIAL_SETUP_LINK_SENT', emp.employeeId, performer, {
            email: emp.email,
            deliveryStatus: emailResult.status,
            dispatchedBy: performer,
            setupLinkGenerated: true,
        });
        res.status(200).json({
            success: true,
            status: emailResult.status,
            sentAt: emailResult.sentAt,
            error: emailResult.error,
            message: 'Secure one-time account setup link dispatched to employee registered email.',
        });
    }
    catch (err) {
        next(err);
    }
};
/**
 * Reissues a fresh 48-hour single-use onboarding invite link for an existing employee/HR/manager
 * inside the caller's company, invalidating any previous unused invite link.
 */
export const resendEmployeeInvite = async (req, res, next) => {
    try {
        const id = String(req.params.id || '').trim();
        const companyId = resolveScopedCompanyId(req);
        const emp = await employeeRepository.getEmployeeById(id, companyId);
        if (!emp) {
            res.status(404).json({
                success: false,
                error: {
                    code: 'NOT_FOUND',
                    message: `Employee with ID ${id} not found`,
                    details: [],
                },
            });
            return;
        }
        const cleanEmail = String(emp.email || '').trim().toLowerCase();
        if (!cleanEmail || !cleanEmail.includes('@')) {
            res.status(400).json({
                success: false,
                error: {
                    code: 'NO_VALID_EMAIL',
                    message: `Employee ${emp.employeeId} does not have a valid registered email address.`,
                    details: [],
                },
            });
            return;
        }
        const performer = req.user?.email || 'HR Department';
        const roleLabel = String(emp.role || emp.profile_data?.role || 'Employee').trim();
        const invite = await superAdminSecurityService.issueEmployeeOnboardingInvite({
            companyId,
            employeeRecordId: emp.id,
            email: cleanEmail,
            fullName: `${emp.firstName || ''} ${emp.lastName || ''}`.trim() || emp.employeeId,
            employeeCode: emp.employeeId,
            roleLabel,
            actorEmail: performer,
            expiresHours: 48,
        });
        const setupUrl = `${resolveAppOrigin(req)}${invite.invitePath}`;
        const emailResult = await sendCredentialEmail({
            to: cleanEmail,
            employeeName: `${emp.firstName || ''} ${emp.lastName || ''}`.trim() || 'Employee',
            employeeCode: emp.employeeId,
            setupUrl,
            companyId,
        });
        try {
            await authRepository.updateEmailStatus(cleanEmail, emailResult.status, emailResult.sentAt);
        }
        catch {
            // Non-fatal
        }
        await auditRepository.recordLog('EMPLOYEE_INVITE_RESENT', emp.employeeId, performer, {
            email: cleanEmail,
            roleLabel,
            deliveryStatus: emailResult.status,
            expiresAt: invite.expiresAt,
        });
        res.status(200).json({
            success: true,
            message: emailResult.status === 'SENT'
                ? `Fresh one-time invite link sent to ${cleanEmail}.`
                : `Fresh one-time invite link generated for ${cleanEmail}. Copy and share it securely.`,
            data: {
                email: invite.email,
                invitePath: invite.invitePath,
                expiresAt: invite.expiresAt,
                roleLabel: invite.roleLabel,
                emailStatus: emailResult.status,
                emailSentAt: emailResult.sentAt,
            },
        });
    }
    catch (err) {
        next(err);
    }
};
/**
 * Transactional bulk employee import with strict server-side plan limit enforcement.
 * Validates the total active seat count needed BEFORE creating any employee record.
 */
export const bulkImportEmployees = async (req, res, next) => {
    const requestId = String(req.headers['x-request-id'] || crypto.randomUUID());
    try {
        const companyId = resolveScopedCompanyId(req);
        const rows = Array.isArray(req.body?.employees) ? req.body.employees : null;
        if (!rows || rows.length === 0) {
            res.status(400).json({
                success: false,
                error: {
                    code: 'INVALID_BULK_IMPORT',
                    message: 'Please provide at least one employee record in the employees array.',
                    details: [],
                },
            });
            return;
        }
        const parsedRows = rows.map((row) => createEmployeeSchema.parse(row));
        const activeIncomingCount = parsedRows.filter((r) => isActiveEmployeeRecord(r.status || 'Active', r.accountStatus || 'ACTIVE')).length;
        // Atomic pre-flight seat limit reservation check under advisory lock
        if (activeIncomingCount > 0) {
            await withTransaction(async (client) => {
                await employeeLimitService.assertCanAddActiveEmployees(client, companyId, activeIncomingCount);
            });
        }
        const performer = req.user?.email || 'HR Department';
        const created = [];
        for (const validated of parsedRows) {
            const cleanEmail = validated.email.toLowerCase().trim();
            if (cleanEmail === env.SYSTEM_SUPER_ADMIN_EMAIL.trim().toLowerCase()) {
                throw Object.assign(new Error('Cannot assign a Platform Super Admin email to a company employee account.'), { statusCode: 400, code: 'PLATFORM_ADMIN_EMAIL_FORBIDDEN' });
            }
            const temporaryPassword = generateTemporaryPassword();
            const emp = await employeeRepository.createEmployee({
                ...validated,
                employeeId: validated.employeeId?.trim() || undefined,
                email: cleanEmail,
                companyId,
                role: 'Employee',
                mustChangePassword: true,
                accountStatus: 'ACTIVE',
                status: validated.status || 'Active',
                password: temporaryPassword,
            }, {
                actor: {
                    id: req.user?.id,
                    email: performer,
                    employeeId: req.user?.employeeId,
                },
                requestId,
            });
            created.push({ id: emp.id, employeeId: emp.employeeId, email: emp.email });
        }
        res.status(201).json({
            success: true,
            message: `Successfully imported ${created.length} employees.`,
            data: {
                importedCount: created.length,
                employees: created,
            },
        });
    }
    catch (err) {
        next(err);
    }
};
//# sourceMappingURL=employeeController.js.map