import { describe, it, expect, vi, beforeEach } from 'vitest';
vi.mock('../config/database.js', () => ({
    query: vi.fn(),
}));
import { query } from '../config/database.js';
import { resolveEffectiveGatewayRoles, mergeLoanRecordsSetting, proxyDataGatewayRequest, } from './dataGatewayController.js';
import { rbacRepository } from '../repositories/rbacRepository.js';
describe('dataGatewayController — Asset permissions & Advance Salary persistence', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });
    describe('resolveEffectiveGatewayRoles', () => {
        it('recognizes department-based HR staff even when JWT role is Employee', () => {
            const roles = resolveEffectiveGatewayRoles({
                userRole: 'Employee',
                callerEmpCode: 'vrm-010',
                callerDepartment: 'HR',
                callerDesignation: 'HR Executive',
            });
            expect(roles.isHrAdmin).toBe(true);
            expect(roles.isPrivileged).toBe(true);
            expect(roles.isCeoUser).toBe(false);
        });
        it('recognizes Accounts/Finance staff by department or designation', () => {
            const roles = resolveEffectiveGatewayRoles({
                userRole: 'Employee',
                callerEmpCode: 'vrm-032',
                callerDepartment: 'Accounts',
                callerDesignation: 'Senior Accountant',
            });
            expect(roles.isFinanceAdmin).toBe(true);
            expect(roles.isHrAdmin).toBe(false);
        });
        it('keeps standard non-HR, non-Finance employees unprivileged', () => {
            const roles = resolveEffectiveGatewayRoles({
                userRole: 'Employee',
                callerEmpCode: 'vrm-026',
                callerDepartment: 'DEVELOPER',
                callerDesignation: 'SENIOR',
            });
            expect(roles.isCeoUser).toBe(false);
            expect(roles.isHrAdmin).toBe(false);
            expect(roles.isFinanceAdmin).toBe(false);
            expect(roles.isPrivileged).toBe(false);
        });
        it('strictly honors explicit Employee role even when department is Accounts or HR', () => {
            const accDeptEmp = resolveEffectiveGatewayRoles({
                userRole: 'Employee',
                callerEmpCode: 'vrm-091',
                callerDepartment: 'Accounts',
                callerDesignation: 'Senior Accountant',
                roleExplicitlySet: true,
            });
            expect(accDeptEmp.isCeoUser).toBe(false);
            expect(accDeptEmp.isHrAdmin).toBe(false);
            expect(accDeptEmp.isFinanceAdmin).toBe(false);
            expect(accDeptEmp.isPrivileged).toBe(false);
            const hrDeptEmp = resolveEffectiveGatewayRoles({
                userRole: 'Employee',
                callerEmpCode: 'vrm-092',
                callerDepartment: 'HR',
                callerDesignation: 'HR Executive',
                roleExplicitlySet: true,
            });
            expect(hrDeptEmp.isCeoUser).toBe(false);
            expect(hrDeptEmp.isHrAdmin).toBe(false);
            expect(hrDeptEmp.isFinanceAdmin).toBe(false);
            expect(hrDeptEmp.isPrivileged).toBe(false);
        });
        it('grants exact portal role privileges for explicit CEO, HR, and Accounts assignments regardless of department', () => {
            const hrRole = resolveEffectiveGatewayRoles({
                userRole: 'HR Manager',
                callerEmpCode: 'vrm-093',
                callerDepartment: 'Operations',
                callerDesignation: 'Executive',
                roleExplicitlySet: true,
            });
            expect(hrRole.isHrAdmin).toBe(true);
            expect(hrRole.isCeoUser).toBe(false);
            expect(hrRole.isFinanceAdmin).toBe(true);
            expect(hrRole.isPrivileged).toBe(true);
            const accountsRole = resolveEffectiveGatewayRoles({
                userRole: 'Finance Manager',
                callerEmpCode: 'vrm-094',
                callerDepartment: 'Operations',
                callerDesignation: 'Executive',
                roleExplicitlySet: true,
            });
            expect(accountsRole.isFinanceAdmin).toBe(true);
            expect(accountsRole.isHrAdmin).toBe(false);
            expect(accountsRole.isCeoUser).toBe(false);
            expect(accountsRole.isPrivileged).toBe(true);
            const ceoRole = resolveEffectiveGatewayRoles({
                userRole: 'CEO',
                callerEmpCode: 'vrm-095',
                callerDepartment: 'Operations',
                callerDesignation: 'Founder',
                roleExplicitlySet: true,
            });
            expect(ceoRole.isCeoUser).toBe(true);
            expect(ceoRole.isPrivileged).toBe(true);
        });
    });
    describe('mergeLoanRecordsSetting', () => {
        const existing = [
            {
                id: 'ADV-2026-001',
                employeeId: 'VRM-026',
                employeeName: 'Annamalaiyar AR',
                requestedAmount: 10000,
                status: 'Pending',
            },
            {
                id: 'ADV-2026-002',
                employeeId: 'VRM-027',
                employeeName: 'Ahilesh K',
                requestedAmount: 5000,
                status: 'Approved',
            },
        ];
        it('prevents a stale empty write from wiping existing advance salary requests', () => {
            const merged = mergeLoanRecordsSetting({
                existing,
                incoming: [],
                canManageLoans: false,
                callerEmpCode: 'vrm-026',
                callerUuid: 'uuid-026',
                callerName: 'annamalaiyar ar',
            });
            expect(merged).toHaveLength(2);
            expect(merged.map((r) => r.id)).toEqual(['ADV-2026-001', 'ADV-2026-002']);
        });
        it('allows a standard employee to append only their own Pending request without altering colleagues', () => {
            const merged = mergeLoanRecordsSetting({
                existing,
                incoming: [
                    {
                        id: 'ADV-2026-003',
                        employeeId: 'VRM-026',
                        employeeName: 'Annamalaiyar AR',
                        requestedAmount: 7500,
                        status: 'Approved', // Attempted self-approval must be coerced to Pending
                    },
                    {
                        id: 'ADV-2026-004',
                        employeeId: 'VRM-099',
                        employeeName: 'Someone Else',
                        requestedAmount: 99999,
                        status: 'Pending',
                    },
                ],
                canManageLoans: false,
                callerEmpCode: 'vrm-026',
                callerUuid: 'uuid-026',
                callerName: 'annamalaiyar ar',
            });
            expect(merged).toHaveLength(3);
            expect(merged[0].id).toBe('ADV-2026-003');
            expect(merged[0].status).toBe('Pending');
            expect(merged.find((r) => r.id === 'ADV-2026-004')).toBeUndefined();
        });
        it('preserves concurrent new requests when HR/CEO approves an older snapshot', () => {
            const merged = mergeLoanRecordsSetting({
                existing,
                incoming: [
                    {
                        id: 'ADV-2026-001',
                        employeeId: 'VRM-026',
                        employeeName: 'Annamalaiyar AR',
                        requestedAmount: 10000,
                        status: 'Approved',
                    },
                ],
                canManageLoans: true,
                callerEmpCode: 'vrm-001',
                callerUuid: 'uuid-ceo',
                callerName: 'velmurugan m',
            });
            expect(merged).toHaveLength(2);
            expect(merged.find((r) => r.id === 'ADV-2026-001')?.status).toBe('Approved');
            expect(merged.find((r) => r.id === 'ADV-2026-002')?.status).toBe('Approved');
        });
    });
    describe('proxyDataGatewayRequest GET /assets', () => {
        it('never returns 403 for an authenticated employee on GET /assets even if RBAC assets is empty', async () => {
            vi.mocked(query).mockResolvedValueOnce({
                rows: [
                    {
                        id: 'uuid-emp-26',
                        employee_id: 'VRM-026',
                        first_name: 'Annamalaiyar',
                        last_name: 'AR',
                        designation: 'SENIOR',
                        department_name: 'DEVELOPER',
                    },
                ],
            });
            vi.spyOn(rbacRepository, 'getRolePermissions').mockReturnValueOnce({
                roleId: 'role-employee',
                roleName: 'Employee',
                dataAccess: 'own',
                modulePermissions: { assets: [] },
                specialPermissions: [],
                updatedAt: new Date().toISOString(),
                updatedBy: 'Test',
            });
            const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
                ok: true,
                status: 200,
                text: async () => JSON.stringify([
                    { id: 'ast-1', name: 'Laptop A', assigned_employee_id: 'uuid-emp-26' },
                    { id: 'ast-2', name: 'Phone B', assigned_employee_id: 'uuid-other' },
                ]),
            });
            const req = {
                user: {
                    id: 'uuid-emp-26',
                    employeeId: 'VRM-026',
                    email: 'annamalaiyar@businz.com',
                    name: 'Annamalaiyar AR',
                    role: 'Employee',
                },
                body: { path: '/assets?select=*', method: 'GET' },
            };
            const jsonMock = vi.fn();
            const statusMock = vi.fn(() => ({ json: jsonMock }));
            const res = { status: statusMock };
            const next = vi.fn();
            await proxyDataGatewayRequest(req, res, next);
            expect(statusMock).toHaveBeenCalledWith(200);
            expect(jsonMock).toHaveBeenCalledWith({
                success: true,
                data: [{ id: 'ast-1', name: 'Laptop A', assigned_employee_id: 'uuid-emp-26' }],
            });
            fetchMock.mockRestore();
        });
        it('returns all company assets for department-based HR staff (no 403)', async () => {
            vi.mocked(query).mockResolvedValueOnce({
                rows: [
                    {
                        id: 'uuid-hr-10',
                        employee_id: 'VRM-010',
                        first_name: 'Pavithra',
                        last_name: 'Ravi',
                        designation: 'HR Executive',
                        department_name: 'HR',
                    },
                ],
            });
            const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
                ok: true,
                status: 200,
                text: async () => JSON.stringify([
                    { id: 'ast-1', name: 'Laptop A', assigned_employee_id: 'uuid-emp-26' },
                    { id: 'ast-2', name: 'Phone B', assigned_employee_id: 'uuid-hr-10' },
                ]),
            });
            const req = {
                user: {
                    id: 'uuid-hr-10',
                    employeeId: 'VRM-010',
                    email: 'pavithra@businz.com',
                    name: 'Pavithra Ravi',
                    role: 'Employee',
                },
                body: { path: '/assets?select=*', method: 'GET' },
            };
            const jsonMock = vi.fn();
            const statusMock = vi.fn(() => ({ json: jsonMock }));
            const res = { status: statusMock };
            const next = vi.fn();
            await proxyDataGatewayRequest(req, res, next);
            expect(statusMock).toHaveBeenCalledWith(200);
            expect(jsonMock).toHaveBeenCalledWith({
                success: true,
                data: [
                    { id: 'ast-1', name: 'Laptop A', assigned_employee_id: 'uuid-emp-26' },
                    { id: 'ast-2', name: 'Phone B', assigned_employee_id: 'uuid-hr-10' },
                ],
            });
            fetchMock.mockRestore();
        });
    });
    describe('Phase 3 Data Gateway — Full 34 ALLOWED_TABLES Tenant Enforcement', () => {
        const ALL_ALLOWED_TABLES = [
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
        ];
        it('rejects non-allowlisted / platform tables with 403 FORBIDDEN_TABLE', async () => {
            for (const forbiddenTable of ['users', 'company_memberships', 'companies', 'super_admin_audit_logs']) {
                const req = {
                    user: { id: 'ceo-a', employeeId: 'VRM-001', email: 'ceo@vrm.in', name: 'CEO', role: 'CEO', company_id: 'company-a' },
                    tenant: { companyId: 'company-a' },
                    body: { path: `/${forbiddenTable}?select=*`, method: 'GET' },
                };
                const jsonMock = vi.fn();
                const statusMock = vi.fn(() => ({ json: jsonMock }));
                await proxyDataGatewayRequest(req, { status: statusMock }, vi.fn());
                expect(statusMock).toHaveBeenCalledWith(403);
                expect(jsonMock).toHaveBeenCalledWith(expect.objectContaining({
                    success: false,
                    error: expect.objectContaining({ code: 'FORBIDDEN_TABLE' }),
                }));
            }
        });
        it('enforces tenant filter injection and blocks cross-tenant query spoofing across every ALLOWED_TABLE', async () => {
            vi.mocked(query).mockResolvedValue({ rows: [] });
            const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => ({
                ok: true,
                status: 200,
                text: async () => JSON.stringify([]),
            }));
            try {
                for (const table of ALL_ALLOWED_TABLES) {
                    // 1. Authorized company-a GET must inject company_id=eq.company-a for all tenant-owned tables (roles is shared lookup)
                    const reqOk = {
                        user: { id: 'ceo-a', employeeId: 'VRM-001', email: 'ceo@vrm.in', name: 'CEO', role: 'CEO', company_id: 'company-a' },
                        tenant: { companyId: 'company-a' },
                        body: { path: `/${table}?select=*`, method: 'GET' },
                    };
                    const jsonOk = vi.fn();
                    const statusOk = vi.fn(() => ({ json: jsonOk }));
                    await proxyDataGatewayRequest(reqOk, { status: statusOk }, vi.fn());
                    expect(statusOk).toHaveBeenCalledWith(200);
                    const calledUrl = String(fetchMock.mock.calls[fetchMock.mock.calls.length - 1][0]);
                    if (table !== 'roles') {
                        expect(calledUrl).toContain('company_id=eq.company-a');
                    }
                    // 2. Spoofing company_id=eq.company-b on GET must be rejected with 403 TENANT_CONTEXT_MISMATCH
                    if (table !== 'roles') {
                        const reqSpoof = {
                            user: { id: 'ceo-a', employeeId: 'VRM-001', email: 'ceo@vrm.in', name: 'CEO', role: 'CEO', company_id: 'company-a' },
                            tenant: { companyId: 'company-a' },
                            body: { path: `/${table}?company_id=eq.company-b`, method: 'GET' },
                        };
                        const jsonSpoof = vi.fn();
                        const statusSpoof = vi.fn(() => ({ json: jsonSpoof }));
                        await proxyDataGatewayRequest(reqSpoof, { status: statusSpoof }, vi.fn());
                        expect(statusSpoof).toHaveBeenCalledWith(403);
                        expect(jsonSpoof).toHaveBeenCalledWith(expect.objectContaining({
                            success: false,
                            error: expect.objectContaining({ code: 'TENANT_CONTEXT_MISMATCH' }),
                        }));
                    }
                }
            }
            finally {
                fetchMock.mockRestore();
            }
        });
        it('filters company_assets and field_location_points rows to caller ownership for standard employees', async () => {
            vi.mocked(query).mockResolvedValue({
                rows: [{ id: 'uuid-emp-1', employee_id: 'VRM-101', first_name: 'Arjun', last_name: 'K', designation: 'Engineer', department_name: 'Ops' }],
            });
            vi.spyOn(rbacRepository, 'getRolePermissions').mockReturnValue({
                roleId: 'role-employee',
                roleName: 'Employee',
                dataAccess: 'own',
                modulePermissions: { assets: [], gps_tracking: ['view'] },
                specialPermissions: [],
                updatedAt: new Date().toISOString(),
                updatedBy: 'Test',
            });
            const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
                ok: true,
                status: 200,
                text: async () => JSON.stringify([
                    { id: 'ca-1', employee_id: 'uuid-emp-1', asset_name: 'Own Device' },
                    { id: 'ca-2', employee_id: 'uuid-other', asset_name: 'Other Device' },
                ]),
            }).mockResolvedValueOnce({
                ok: true,
                status: 200,
                text: async () => JSON.stringify([
                    { id: 'pt-1', employee_id: 'uuid-emp-1', latitude: 13.0 },
                    { id: 'pt-2', employee_id: 'uuid-other', latitude: 13.1 },
                ]),
            });
            try {
                const resAssetsJson = vi.fn();
                await proxyDataGatewayRequest({
                    user: { id: 'uuid-emp-1', employeeId: 'VRM-101', email: 'arjun@vrm.in', name: 'Arjun K', role: 'Employee', company_id: 'company-a' },
                    tenant: { companyId: 'company-a' },
                    body: { path: '/company_assets?select=*', method: 'GET' },
                }, { status: vi.fn(() => ({ json: resAssetsJson })) }, vi.fn());
                expect(resAssetsJson).toHaveBeenCalledWith({
                    success: true,
                    data: [{ id: 'ca-1', employee_id: 'uuid-emp-1', asset_name: 'Own Device' }],
                });
                const resPtsJson = vi.fn();
                await proxyDataGatewayRequest({
                    user: { id: 'uuid-emp-1', employeeId: 'VRM-101', email: 'arjun@vrm.in', name: 'Arjun K', role: 'Employee', company_id: 'company-a' },
                    tenant: { companyId: 'company-a' },
                    body: { path: '/field_location_points?select=*', method: 'GET' },
                }, { status: vi.fn(() => ({ json: resPtsJson })) }, vi.fn());
                expect(resPtsJson).toHaveBeenCalledWith({
                    success: true,
                    data: [{ id: 'pt-1', employee_id: 'uuid-emp-1', latitude: 13.0 }],
                });
            }
            finally {
                fetchMock.mockRestore();
            }
        });
    });
});
//# sourceMappingURL=dataGatewayController.test.js.map