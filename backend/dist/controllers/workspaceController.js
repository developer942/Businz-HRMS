import { workspaceRepository, isSecretSettingKey } from '../repositories/workspaceRepository.js';
import { getRequiredModulesForSettingKey } from './dataGatewayController.js';
import { evaluateModuleEntitlementForRequest } from '../middleware/tenantContext.js';
const PRIVILEGED_ROLES = new Set([
    'Super Admin',
    'CEO',
    'HR Manager',
    'HR Admin',
    'HR',
    'Finance Manager',
    'Finance',
    'Accountant',
    'Accounts',
    'Admin',
    'ERP Administrator',
]);
const HR_ADMIN_ROLES = new Set([
    'Super Admin',
    'CEO',
    'HR Manager',
    'HR Admin',
    'HR',
    'Admin',
    'ERP Administrator',
]);
function getCaller(req) {
    const user = req.user;
    const companyId = req.tenant?.companyId || user.company_id || user.companyId || 'company-a';
    const role = String(user.role || 'Employee');
    return {
        id: String(user.id || ''),
        employeeId: user.employeeId,
        email: String(user.email || ''),
        name: user.name,
        role,
        companyId,
        isPrivileged: PRIVILEGED_ROLES.has(role) || req.tenant?.isPlatformSuperAdmin === true,
    };
}
function rejectForbidden(res, message) {
    res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message, details: [] },
    });
}
export class WorkspaceController {
    // --------------------------------------------------------------------------
    // EMPLOYEES
    // --------------------------------------------------------------------------
    async getEmployees(req, res, next) {
        try {
            const caller = getCaller(req);
            const rows = await workspaceRepository.getEmployees(caller.companyId);
            res.json({ success: true, data: rows });
        }
        catch (err) {
            next(err);
        }
    }
    async insertEmployee(req, res, next) {
        try {
            const caller = getCaller(req);
            if (!HR_ADMIN_ROLES.has(caller.role) && !req.tenant?.isPlatformSuperAdmin) {
                rejectForbidden(res, 'Only HR or executive administrators can create employees.');
                return;
            }
            const created = await workspaceRepository.insertEmployee(caller.companyId, req.body || {});
            res.status(201).json({ success: true, data: created });
        }
        catch (err) {
            next(err);
        }
    }
    async updateEmployee(req, res, next) {
        try {
            const caller = getCaller(req);
            const targetId = String(req.params.id || '').trim();
            const canPrivilegedEdit = HR_ADMIN_ROLES.has(caller.role) || req.tenant?.isPlatformSuperAdmin === true;
            const isSelf = (caller.id && caller.id.toLowerCase() === targetId.toLowerCase()) ||
                (caller.employeeId && caller.employeeId.toLowerCase() === targetId.toLowerCase()) ||
                (caller.email && caller.email.toLowerCase() === targetId.toLowerCase());
            if (!canPrivilegedEdit && !isSelf) {
                rejectForbidden(res, 'You can only update your own profile fields.');
                return;
            }
            const updated = await workspaceRepository.updateEmployee(caller.companyId, targetId, req.body || {}, canPrivilegedEdit);
            if (!updated) {
                res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Employee not found' } });
                return;
            }
            res.json({ success: true, data: updated });
        }
        catch (err) {
            next(err);
        }
    }
    async deleteEmployee(req, res, next) {
        try {
            const caller = getCaller(req);
            if (!HR_ADMIN_ROLES.has(caller.role) && !req.tenant?.isPlatformSuperAdmin) {
                rejectForbidden(res, 'Only HR or executive administrators can delete employees.');
                return;
            }
            const deleted = await workspaceRepository.deleteEmployee(caller.companyId, String(req.params.id || ''));
            if (!deleted) {
                res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Employee not found' } });
                return;
            }
            res.json({ success: true });
        }
        catch (err) {
            next(err);
        }
    }
    // --------------------------------------------------------------------------
    // SETTINGS
    // --------------------------------------------------------------------------
    async getSettingsMetadata(req, res, next) {
        try {
            const caller = getCaller(req);
            const metadata = await workspaceRepository.getCompanySettingsMetadata(caller.companyId);
            res.json({ success: true, data: metadata });
        }
        catch (err) {
            next(err);
        }
    }
    async getCoreSettings(req, res, next) {
        try {
            const caller = getCaller(req);
            const settings = await workspaceRepository.getCoreCompanySettings(caller.companyId, caller.isPrivileged);
            res.json({ success: true, data: settings });
        }
        catch (err) {
            next(err);
        }
    }
    async getAllSettings(req, res, next) {
        try {
            const caller = getCaller(req);
            const settings = await workspaceRepository.getAllCompanySettings(caller.companyId, caller.isPrivileged);
            const decision = await evaluateModuleEntitlementForRequest(req, []);
            if (!decision.isGrandfathered && settings && typeof settings === 'object') {
                const enabledSet = new Set(decision.enabledModules);
                const filtered = {};
                for (const [k, v] of Object.entries(settings)) {
                    const reqMods = getRequiredModulesForSettingKey(k);
                    if (reqMods.length === 0 || reqMods.some((m) => enabledSet.has(m))) {
                        filtered[k] = v;
                    }
                }
                res.json({ success: true, data: filtered });
                return;
            }
            res.json({ success: true, data: settings });
        }
        catch (err) {
            next(err);
        }
    }
    async getSettingsBatch(req, res, next) {
        try {
            const caller = getCaller(req);
            const keys = Array.isArray(req.body?.keys) ? req.body.keys : [];
            const decision = await evaluateModuleEntitlementForRequest(req, []);
            let allowedKeys = keys;
            if (!decision.isGrandfathered) {
                const enabledSet = new Set(decision.enabledModules);
                allowedKeys = keys.filter((k) => {
                    const reqMods = getRequiredModulesForSettingKey(String(k || ''));
                    return reqMods.length === 0 || reqMods.some((m) => enabledSet.has(m));
                });
            }
            const data = await workspaceRepository.getCompanySettingsByKeys(caller.companyId, allowedKeys, caller.isPrivileged);
            res.json({ success: true, data });
        }
        catch (err) {
            next(err);
        }
    }
    async getSettingByKey(req, res, next) {
        try {
            const caller = getCaller(req);
            const key = String(req.params.key || '').trim();
            if (isSecretSettingKey(key)) {
                rejectForbidden(res, 'Credential settings cannot be read through workspace settings API.');
                return;
            }
            const reqMods = getRequiredModulesForSettingKey(key);
            if (reqMods.length > 0) {
                const decision = await evaluateModuleEntitlementForRequest(req, reqMods);
                if (!decision.allowed) {
                    res.status(decision.statusCode).json({
                        success: false,
                        error: { code: decision.code, message: decision.message, details: decision.requiredKeys },
                    });
                    return;
                }
            }
            const val = await workspaceRepository.getCompanySetting(caller.companyId, key);
            res.json({ success: true, data: val });
        }
        catch (err) {
            next(err);
        }
    }
    async saveSettingByKey(req, res, next) {
        try {
            const caller = getCaller(req);
            const key = String(req.params.key || '').trim();
            if (isSecretSettingKey(key)) {
                rejectForbidden(res, 'Credential settings must be saved through their dedicated authenticated endpoints.');
                return;
            }
            const reqMods = getRequiredModulesForSettingKey(key);
            if (reqMods.length > 0) {
                const decision = await evaluateModuleEntitlementForRequest(req, reqMods);
                if (!decision.allowed) {
                    res.status(decision.statusCode).json({
                        success: false,
                        error: { code: decision.code, message: decision.message, details: decision.requiredKeys },
                    });
                    return;
                }
            }
            const restrictedNonAdminKeys = new Set([
                'company_info',
                'rbac_roles_data',
                'payroll_settings_data',
                'payroll_settings_config',
                'payroll_records_data',
                'geofence_config',
                'geofence_config_vrm',
            ]);
            if (!caller.isPrivileged && (restrictedNonAdminKeys.has(key) || key.startsWith('company_info_'))) {
                rejectForbidden(res, 'Administrator permissions required to update this company setting.');
                return;
            }
            const ok = await workspaceRepository.saveCompanySetting(caller.companyId, key, req.body?.value);
            res.status(ok ? 200 : 400).json({ success: ok });
        }
        catch (err) {
            next(err);
        }
    }
    // --------------------------------------------------------------------------
    // DEPARTMENTS
    // --------------------------------------------------------------------------
    async getDepartments(req, res, next) {
        try {
            const caller = getCaller(req);
            res.json({ success: true, data: await workspaceRepository.getDepartments(caller.companyId) });
        }
        catch (err) {
            next(err);
        }
    }
    async insertDepartment(req, res, next) {
        try {
            const caller = getCaller(req);
            if (!HR_ADMIN_ROLES.has(caller.role) && !req.tenant?.isPlatformSuperAdmin) {
                rejectForbidden(res, 'Administrator permissions required to create departments.');
                return;
            }
            const { name, code, budget, headId } = req.body || {};
            const row = await workspaceRepository.insertDepartment(caller.companyId, String(name || ''), code, { budget, headId });
            res.status(201).json({ success: true, data: row });
        }
        catch (err) {
            next(err);
        }
    }
    async updateDepartment(req, res, next) {
        try {
            const caller = getCaller(req);
            if (!HR_ADMIN_ROLES.has(caller.role) && !req.tenant?.isPlatformSuperAdmin) {
                rejectForbidden(res, 'Administrator permissions required to update departments.');
                return;
            }
            const { updates, oldName } = req.body || {};
            const ok = await workspaceRepository.updateDepartment(caller.companyId, String(req.params.idOrName || ''), updates || req.body || {}, oldName);
            res.json({ success: ok });
        }
        catch (err) {
            next(err);
        }
    }
    async deleteDepartment(req, res, next) {
        try {
            const caller = getCaller(req);
            if (!HR_ADMIN_ROLES.has(caller.role) && !req.tenant?.isPlatformSuperAdmin) {
                rejectForbidden(res, 'Administrator permissions required to delete departments.');
                return;
            }
            const ok = await workspaceRepository.deleteDepartment(caller.companyId, String(req.params.idOrName || ''));
            res.json({ success: ok });
        }
        catch (err) {
            next(err);
        }
    }
    // --------------------------------------------------------------------------
    // ENTERPRISE TASKS
    // --------------------------------------------------------------------------
    async getTasks(req, res, next) {
        try {
            const caller = getCaller(req);
            res.json({ success: true, data: await workspaceRepository.getTasks(caller.companyId) });
        }
        catch (err) {
            next(err);
        }
    }
    async saveTask(req, res, next) {
        try {
            const caller = getCaller(req);
            const ok = await workspaceRepository.saveTask(caller.companyId, req.body || {});
            if (!ok) {
                res.status(400).json({ success: false, error: { code: 'TASK_SAVE_FAILED', message: 'Invalid or unauthorized task payload.' } });
                return;
            }
            res.json({ success: true });
        }
        catch (err) {
            next(err);
        }
    }
    async deleteTask(req, res, next) {
        try {
            const caller = getCaller(req);
            const result = await workspaceRepository.deleteTask(caller.companyId, String(req.params.id || ''), caller);
            if (!result.ok) {
                res.status(result.statusCode).json({ success: false, error: { code: 'TASK_DELETE_DENIED', message: result.error } });
                return;
            }
            res.json({ success: true });
        }
        catch (err) {
            next(err);
        }
    }
    // --------------------------------------------------------------------------
    // SHIFTS
    // --------------------------------------------------------------------------
    async getShifts(req, res, next) {
        try {
            const caller = getCaller(req);
            res.json({ success: true, data: await workspaceRepository.getShifts(caller.companyId) });
        }
        catch (err) {
            next(err);
        }
    }
    async insertShift(req, res, next) {
        try {
            const caller = getCaller(req);
            if (!HR_ADMIN_ROLES.has(caller.role) && !req.tenant?.isPlatformSuperAdmin) {
                rejectForbidden(res, 'Administrator permissions required to create shifts.');
                return;
            }
            const created = await workspaceRepository.insertShift(caller.companyId, req.body || {});
            res.status(201).json({ success: true, data: created });
        }
        catch (err) {
            next(err);
        }
    }
    async updateShift(req, res, next) {
        try {
            const caller = getCaller(req);
            if (!HR_ADMIN_ROLES.has(caller.role) && !req.tenant?.isPlatformSuperAdmin) {
                rejectForbidden(res, 'Administrator permissions required to update shifts.');
                return;
            }
            const ok = await workspaceRepository.updateShift(caller.companyId, String(req.params.id || ''), req.body || {});
            res.json({ success: ok });
        }
        catch (err) {
            next(err);
        }
    }
    async assignShift(req, res, next) {
        try {
            const caller = getCaller(req);
            if (!HR_ADMIN_ROLES.has(caller.role) && !req.tenant?.isPlatformSuperAdmin) {
                rejectForbidden(res, 'Administrator permissions required to assign shifts.');
                return;
            }
            const { employeeIdOrCode, shiftId, effectiveFrom } = req.body || {};
            const ok = await workspaceRepository.saveEmployeeShiftAssignment(caller.companyId, String(employeeIdOrCode || ''), String(shiftId || ''), String(effectiveFrom || new Date().toISOString().slice(0, 10)));
            res.json({ success: ok });
        }
        catch (err) {
            next(err);
        }
    }
    async deleteShift(req, res, next) {
        try {
            const caller = getCaller(req);
            if (!HR_ADMIN_ROLES.has(caller.role) && !req.tenant?.isPlatformSuperAdmin) {
                rejectForbidden(res, 'Administrator permissions required to delete shifts.');
                return;
            }
            const ok = await workspaceRepository.deleteShift(caller.companyId, String(req.params.id || ''));
            res.json({ success: ok });
        }
        catch (err) {
            next(err);
        }
    }
    // --------------------------------------------------------------------------
    // LEAVE REQUESTS
    // --------------------------------------------------------------------------
    async getLeaves(req, res, next) {
        try {
            const caller = getCaller(req);
            const ownOnly = caller.isPrivileged ? undefined : (caller.employeeId || caller.id);
            res.json({ success: true, data: await workspaceRepository.getLeaveRequests(caller.companyId, ownOnly) });
        }
        catch (err) {
            next(err);
        }
    }
    async insertLeave(req, res, next) {
        try {
            const caller = getCaller(req);
            const result = await workspaceRepository.insertLeaveRequest(caller.companyId, req.body || {}, caller);
            res.status(result.success ? 201 : 400).json(result);
        }
        catch (err) {
            next(err);
        }
    }
    async updateLeave(req, res, next) {
        try {
            const caller = getCaller(req);
            const body = req.body || {};
            if (body.status && !caller.isPrivileged) {
                rejectForbidden(res, 'Only managers or HR can approve or reject leave requests.');
                return;
            }
            const ok = await workspaceRepository.updateLeaveRequest(caller.companyId, String(req.params.id || ''), body, caller.isPrivileged);
            if (!ok) {
                res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Leave request not found in your company workspace.' } });
                return;
            }
            res.json({ success: true });
        }
        catch (err) {
            next(err);
        }
    }
    async deleteLeave(req, res, next) {
        try {
            const caller = getCaller(req);
            const ok = await workspaceRepository.deleteLeaveRequest(caller.companyId, String(req.params.id || ''), caller);
            if (!ok) {
                res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Leave request not found in your company workspace.' } });
                return;
            }
            res.json({ success: true });
        }
        catch (err) {
            next(err);
        }
    }
    // --------------------------------------------------------------------------
    // ATTENDANCE & FACE LOGS
    // --------------------------------------------------------------------------
    async getAttendance(req, res, next) {
        try {
            const caller = getCaller(req);
            const sinceDate = req.query.sinceDate ? String(req.query.sinceDate) : undefined;
            const ownOnly = caller.isPrivileged ? undefined : (caller.employeeId || caller.id);
            res.json({ success: true, data: await workspaceRepository.getAttendanceRecords(caller.companyId, sinceDate, ownOnly) });
        }
        catch (err) {
            next(err);
        }
    }
    async getAttendancePhotosByIds(req, res, next) {
        try {
            const caller = getCaller(req);
            const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
            const ownOnly = caller.isPrivileged ? undefined : (caller.employeeId || caller.id);
            res.json({ success: true, data: await workspaceRepository.getAttendancePhotosByIds(caller.companyId, ids, ownOnly) });
        }
        catch (err) {
            next(err);
        }
    }
    async getAttendancePhotosByMonth(req, res, next) {
        try {
            const caller = getCaller(req);
            const startDate = String(req.query.startDate || '');
            const endDate = String(req.query.endDate || '');
            const ownOnly = caller.isPrivileged ? undefined : (caller.employeeId || caller.id);
            res.json({ success: true, data: await workspaceRepository.getAttendancePhotosByMonth(caller.companyId, startDate, endDate, ownOnly) });
        }
        catch (err) {
            next(err);
        }
    }
    async insertAttendance(req, res, next) {
        try {
            const caller = getCaller(req);
            const result = await workspaceRepository.insertAttendanceRecord(caller.companyId, req.body || {}, caller);
            res.status(result.success ? 201 : 400).json(result);
        }
        catch (err) {
            next(err);
        }
    }
    async updateAttendance(req, res, next) {
        try {
            const caller = getCaller(req);
            if (!caller.isPrivileged) {
                rejectForbidden(res, 'Only HR or managers can directly edit attendance records.');
                return;
            }
            const ok = await workspaceRepository.updateAttendanceRecord(caller.companyId, String(req.params.id || ''), req.body || {});
            if (!ok) {
                res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Attendance record not found in your company workspace.' } });
                return;
            }
            res.json({ success: true });
        }
        catch (err) {
            next(err);
        }
    }
    async upsertAttendance(req, res, next) {
        try {
            const caller = getCaller(req);
            const result = await workspaceRepository.upsertAttendanceRecord(caller.companyId, req.body || {}, caller);
            res.status(result.success ? 200 : 400).json(result);
        }
        catch (err) {
            next(err);
        }
    }
    async insertFaceLog(req, res, next) {
        try {
            const caller = getCaller(req);
            const ok = await workspaceRepository.insertFaceLog(caller.companyId, req.body || {}, caller);
            res.status(ok ? 201 : 400).json({ success: ok });
        }
        catch (err) {
            next(err);
        }
    }
    // --------------------------------------------------------------------------
    // ASSETS
    // --------------------------------------------------------------------------
    async getAssets(req, res, next) {
        try {
            const caller = getCaller(req);
            res.json({ success: true, data: await workspaceRepository.getAssets(caller.companyId) });
        }
        catch (err) {
            next(err);
        }
    }
    async insertAsset(req, res, next) {
        try {
            const caller = getCaller(req);
            if (!caller.isPrivileged) {
                rejectForbidden(res, 'Only authorized staff can register assets.');
                return;
            }
            const created = await workspaceRepository.insertAsset(caller.companyId, req.body || {});
            res.status(201).json({ success: true, data: created });
        }
        catch (err) {
            next(err);
        }
    }
    async updateAsset(req, res, next) {
        try {
            const caller = getCaller(req);
            if (!caller.isPrivileged) {
                rejectForbidden(res, 'Only authorized staff can update assets.');
                return;
            }
            const row = await workspaceRepository.updateAsset(caller.companyId, String(req.params.id || ''), req.body || {});
            if (!row) {
                res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Asset not found' } });
                return;
            }
            res.json({ success: true, data: row });
        }
        catch (err) {
            next(err);
        }
    }
    async deleteAsset(req, res, next) {
        try {
            const caller = getCaller(req);
            if (!caller.isPrivileged) {
                rejectForbidden(res, 'Only authorized staff can delete assets.');
                return;
            }
            const ok = await workspaceRepository.deleteAsset(caller.companyId, String(req.params.id || ''));
            res.json({ success: ok });
        }
        catch (err) {
            next(err);
        }
    }
    // --------------------------------------------------------------------------
    // EXPENSES
    // --------------------------------------------------------------------------
    async getExpenses(req, res, next) {
        try {
            const caller = getCaller(req);
            const includeReceipts = req.query.includeReceipts === 'true';
            const ownOnly = caller.isPrivileged ? undefined : (caller.employeeId || caller.id);
            res.json({ success: true, data: await workspaceRepository.getExpenses(caller.companyId, includeReceipts, ownOnly) });
        }
        catch (err) {
            next(err);
        }
    }
    async insertExpense(req, res, next) {
        try {
            const caller = getCaller(req);
            const result = await workspaceRepository.insertExpense(caller.companyId, req.body || {}, caller);
            res.status(result.success ? 201 : 400).json(result);
        }
        catch (err) {
            next(err);
        }
    }
    async updateExpenseStatus(req, res, next) {
        try {
            const caller = getCaller(req);
            if (!caller.isPrivileged) {
                rejectForbidden(res, 'Only HR, CEO, or Finance/Accounts can approve or update expense claim status.');
                return;
            }
            const ok = await workspaceRepository.updateExpenseStatus(caller.companyId, String(req.params.id || ''), String(req.body?.status || ''), req.body?.approvedBy || caller.id);
            res.json({ success: ok });
        }
        catch (err) {
            next(err);
        }
    }
    async deleteExpense(req, res, next) {
        try {
            const caller = getCaller(req);
            const ok = await workspaceRepository.deleteExpense(caller.companyId, String(req.params.id || ''), caller);
            res.json({ success: ok });
        }
        catch (err) {
            next(err);
        }
    }
    // --------------------------------------------------------------------------
    // RECRUITMENT & DESIGNATIONS
    // --------------------------------------------------------------------------
    async getJobs(req, res, next) {
        try {
            const caller = getCaller(req);
            res.json({ success: true, data: await workspaceRepository.getJobOpenings(caller.companyId) });
        }
        catch (err) {
            next(err);
        }
    }
    async insertJob(req, res, next) {
        try {
            const caller = getCaller(req);
            if (!HR_ADMIN_ROLES.has(caller.role) && !req.tenant?.isPlatformSuperAdmin) {
                rejectForbidden(res, 'HR permissions required.');
                return;
            }
            res.status(201).json({ success: true, data: await workspaceRepository.insertJobOpening(caller.companyId, req.body || {}) });
        }
        catch (err) {
            next(err);
        }
    }
    async updateJob(req, res, next) {
        try {
            const caller = getCaller(req);
            if (!HR_ADMIN_ROLES.has(caller.role) && !req.tenant?.isPlatformSuperAdmin) {
                rejectForbidden(res, 'HR permissions required.');
                return;
            }
            res.json({ success: await workspaceRepository.updateJobOpening(caller.companyId, String(req.params.id || ''), req.body || {}) });
        }
        catch (err) {
            next(err);
        }
    }
    async deleteJob(req, res, next) {
        try {
            const caller = getCaller(req);
            if (!HR_ADMIN_ROLES.has(caller.role) && !req.tenant?.isPlatformSuperAdmin) {
                rejectForbidden(res, 'HR permissions required.');
                return;
            }
            res.json({ success: await workspaceRepository.deleteJobOpening(caller.companyId, String(req.params.id || '')) });
        }
        catch (err) {
            next(err);
        }
    }
    async getCandidates(req, res, next) {
        try {
            const caller = getCaller(req);
            res.json({ success: true, data: await workspaceRepository.getCandidates(caller.companyId) });
        }
        catch (err) {
            next(err);
        }
    }
    async insertCandidate(req, res, next) {
        try {
            const caller = getCaller(req);
            if (!HR_ADMIN_ROLES.has(caller.role) && !req.tenant?.isPlatformSuperAdmin) {
                rejectForbidden(res, 'HR permissions required.');
                return;
            }
            res.status(201).json({ success: true, data: await workspaceRepository.insertCandidate(caller.companyId, req.body || {}) });
        }
        catch (err) {
            next(err);
        }
    }
    async updateCandidateStage(req, res, next) {
        try {
            const caller = getCaller(req);
            if (!HR_ADMIN_ROLES.has(caller.role) && !req.tenant?.isPlatformSuperAdmin) {
                rejectForbidden(res, 'HR permissions required.');
                return;
            }
            res.json({ success: await workspaceRepository.updateCandidateStage(caller.companyId, String(req.params.id || ''), String(req.body?.stage || '')) });
        }
        catch (err) {
            next(err);
        }
    }
    async deleteCandidate(req, res, next) {
        try {
            const caller = getCaller(req);
            if (!HR_ADMIN_ROLES.has(caller.role) && !req.tenant?.isPlatformSuperAdmin) {
                rejectForbidden(res, 'HR permissions required.');
                return;
            }
            res.json({ success: await workspaceRepository.deleteCandidate(caller.companyId, String(req.params.id || '')) });
        }
        catch (err) {
            next(err);
        }
    }
    async getDesignations(req, res, next) {
        try {
            const caller = getCaller(req);
            res.json({ success: true, data: await workspaceRepository.getDesignations(caller.companyId) });
        }
        catch (err) {
            next(err);
        }
    }
    async insertDesignation(req, res, next) {
        try {
            const caller = getCaller(req);
            if (!HR_ADMIN_ROLES.has(caller.role) && !req.tenant?.isPlatformSuperAdmin) {
                rejectForbidden(res, 'HR permissions required.');
                return;
            }
            const { title, departmentId, level } = req.body || {};
            const data = await workspaceRepository.insertDesignation(caller.companyId, String(title || ''), departmentId, level);
            res.status(201).json({ success: true, data });
        }
        catch (err) {
            next(err);
        }
    }
    async updateDesignation(req, res, next) {
        try {
            const caller = getCaller(req);
            if (!HR_ADMIN_ROLES.has(caller.role) && !req.tenant?.isPlatformSuperAdmin) {
                rejectForbidden(res, 'HR permissions required.');
                return;
            }
            const { updates, oldTitle } = req.body || {};
            const ok = await workspaceRepository.updateDesignation(caller.companyId, String(req.params.idOrTitle || ''), updates || req.body || {}, oldTitle);
            res.json({ success: ok });
        }
        catch (err) {
            next(err);
        }
    }
    async deleteDesignation(req, res, next) {
        try {
            const caller = getCaller(req);
            if (!HR_ADMIN_ROLES.has(caller.role) && !req.tenant?.isPlatformSuperAdmin) {
                rejectForbidden(res, 'HR permissions required.');
                return;
            }
            res.json({ success: await workspaceRepository.deleteDesignation(caller.companyId, String(req.params.id || '')) });
        }
        catch (err) {
            next(err);
        }
    }
    // --------------------------------------------------------------------------
    // PAYROLL RECORDS
    // --------------------------------------------------------------------------
    async getPayrollRecords(req, res, next) {
        try {
            const caller = getCaller(req);
            const ownOnly = caller.isPrivileged ? undefined : (caller.employeeId || caller.id);
            res.json({ success: true, data: await workspaceRepository.getPayrollRecords(caller.companyId, ownOnly) });
        }
        catch (err) {
            next(err);
        }
    }
    async upsertPayrollRecord(req, res, next) {
        try {
            const caller = getCaller(req);
            if (!caller.isPrivileged) {
                rejectForbidden(res, 'Only HR, CEO, or Finance/Accounts can write payroll records.');
                return;
            }
            const result = await workspaceRepository.insertPayrollRecord(caller.companyId, req.body || {});
            res.status(result.success ? 200 : 400).json(result);
        }
        catch (err) {
            next(err);
        }
    }
}
export const workspaceController = new WorkspaceController();
//# sourceMappingURL=workspaceController.js.map