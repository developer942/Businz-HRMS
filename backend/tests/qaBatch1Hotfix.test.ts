import { describe, it, expect, vi, beforeEach } from 'vitest';

const { queryMock, withTransactionMock, hasDatabaseColumnMock } = vi.hoisted(() => ({
  queryMock: vi.fn(),
  withTransactionMock: vi.fn(),
  hasDatabaseColumnMock: vi.fn(),
}));

vi.mock('../src/config/database.js', async () => {
  const actual = await vi.importActual<typeof import('../src/config/database.js')>('../src/config/database.js');
  return {
    ...actual,
    query: queryMock,
    withTransaction: withTransactionMock,
    hasDatabaseColumn: hasDatabaseColumnMock,
  };
});

import { workspaceRepository } from '../src/repositories/workspaceRepository.js';
import { workspaceController } from '../src/controllers/workspaceController.js';
import { overtimeController } from '../src/controllers/overtimeController.js';
import { overtimeService } from '../src/services/overtimeService.js';
import { employeeRepository } from '../src/repositories/employeeRepository.js';
import { overtimeRepository } from '../src/repositories/overtimeRepository.js';
import { expenseRepository } from '../src/repositories/expenseRepository.js';
import { proxyDataGatewayRequest } from '../src/controllers/dataGatewayController.js';

function makeRes() {
  const res: any = {
    statusCode: 200,
    body: undefined as any,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: any) {
      this.body = payload;
      return this;
    },
  };
  return res;
}

const EMP_CALLER = {
  id: '11111111-1111-4111-8111-111111111111',
  employeeId: 'EMP-001',
  email: 'emp1@testa.local',
  name: 'Alpha Employee',
  role: 'Employee',
  companyId: 'test-a',
  isPrivileged: false,
};

const CEO_CALLER = {
  id: '22222222-2222-4222-8222-222222222222',
  employeeId: 'CEO-001',
  email: 'ceo@testa.local',
  name: 'Alpha CEO',
  role: 'CEO',
  companyId: 'test-a',
  isPrivileged: true,
};

describe('QA Batch 1 Security & Integrity Hotfix Suite', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    queryMock.mockReset();
    withTransactionMock.mockReset();
    hasDatabaseColumnMock.mockReset();
    hasDatabaseColumnMock.mockResolvedValue(true);
  });

  // ── FIX #1: Employee colleague PII / salary redaction & self-patch guard ──
  describe('Fix #1 — Colleague PII & salary redaction + self-PATCH guard', () => {
    it('redacts colleague salary, bank, KYC, phone and personal profile_data for standard Employee while preserving own full row', async () => {
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            id: EMP_CALLER.id,
            employee_id: 'EMP-001',
            first_name: 'Alpha',
            last_name: 'Employee',
            email: 'emp1@testa.local',
            basic_salary: 25000,
            phone: '9876543210',
            bank_name: 'HDFC',
            account_number: '1234567890',
            pan_number: 'ABCDE1234F',
            profile_data: { salaryDetails: { monthlySalary: 25000 }, aadhaar: '111122223333' },
          },
          {
            id: CEO_CALLER.id,
            employee_id: 'CEO-001',
            first_name: 'Alpha',
            last_name: 'CEO',
            email: 'ceo@testa.local',
            designation: 'CEO',
            basic_salary: 250000,
            phone: '9999999999',
            bank_name: 'ICICI',
            account_number: '9999888877',
            ifsc_code: 'ICIC0001',
            pan_number: 'ZZZZZ9999Z',
            uan_number: '100999888777',
            dob: '1985-01-01',
            address: '123 Secret St',
            profile_data: {
              salaryDetails: { monthlySalary: 250000 },
              bankDetails: { accountNumber: '9999888877' },
              aadhaarNumber: '999988887777',
              systemAccess: { role: 'CEO' },
            },
          },
        ],
      });

      const rows = await workspaceRepository.getEmployees('test-a', EMP_CALLER);
      expect(rows).toHaveLength(2);

      const selfRow = rows.find((r) => r.employee_id === 'EMP-001');
      const ceoRow = rows.find((r) => r.employee_id === 'CEO-001');

      expect(selfRow.basic_salary).toBe(25000);
      expect(selfRow.bank_name).toBe('HDFC');
      expect(selfRow.profile_data.salaryDetails.monthlySalary).toBe(25000);

      expect(ceoRow.first_name).toBe('Alpha');
      expect(ceoRow.designation).toBe('CEO');
      expect(ceoRow.basic_salary).toBeUndefined();
      expect(ceoRow.phone).toBeUndefined();
      expect(ceoRow.bank_name).toBeUndefined();
      expect(ceoRow.account_number).toBeUndefined();
      expect(ceoRow.ifsc_code).toBeUndefined();
      expect(ceoRow.pan_number).toBeUndefined();
      expect(ceoRow.uan_number).toBeUndefined();
      expect(ceoRow.dob).toBeUndefined();
      expect(ceoRow.address).toBeUndefined();
      expect(ceoRow.profile_data?.salaryDetails).toBeUndefined();
      expect(ceoRow.profile_data?.bankDetails).toBeUndefined();
      expect(ceoRow.profile_data?.aadhaarNumber).toBeUndefined();
      expect(ceoRow.profile_data?.systemAccess).toBeUndefined();
    });

    it('returns full unredacted rows for CEO / HR', async () => {
      queryMock.mockResolvedValueOnce({
        rows: [{ id: EMP_CALLER.id, employee_id: 'EMP-001', basic_salary: 25000, pan_number: 'ABCDE1234F' }],
      });

      const rows = await workspaceRepository.getEmployees('test-a', CEO_CALLER);
      expect(rows[0].basic_salary).toBe(25000);
      expect(rows[0].pan_number).toBe('ABCDE1234F');
    });

    it('strips must_change_password and sensitive profile_data keys on Employee self-PATCH', async () => {
      // resolveEmployeeUuid + existing profile_data + UPDATE
      queryMock
        .mockResolvedValueOnce({ rows: [{ id: EMP_CALLER.id, employee_id: 'EMP-001' }] })
        .mockResolvedValueOnce({
          rows: [{ profile_data: { salaryDetails: { monthlySalary: 25000 }, systemAccess: { role: 'Employee' } } }],
        })
        .mockResolvedValueOnce({ rowCount: 1, rows: [] });

      const updated = await workspaceRepository.updateEmployee(
        'test-a',
        EMP_CALLER.id,
        {
          city: 'Chennai',
          must_change_password: false,
          basic_salary: 999999,
          profile_data: {
            salaryDetails: { monthlySalary: 999999 },
            systemAccess: { role: 'CEO' },
            nickname: 'Al',
          },
        },
        false
      );

      expect(updated).toBeDefined();
      const updateCall = queryMock.mock.calls[2];
      expect(updateCall[0]).not.toContain('must_change_password');
      expect(updateCall[0]).not.toContain('basic_salary');
      expect(updateCall[0]).toContain('city');
      const savedProfile = JSON.parse(updateCall[1].find((v: any) => typeof v === 'string' && v.startsWith('{')));
      expect(savedProfile.salaryDetails.monthlySalary).toBe(25000);
      expect(savedProfile.systemAccess.role).toBe('Employee');
      expect(savedProfile.nickname).toBe('Al');
    });
  });

  // ── FIX #2: Block Employee attendance / face-log forging ──
  describe('Fix #2 — Block Employee workspace attendance & face-log writes', () => {
    it('returns 403 Forbidden when Employee calls insertAttendance, upsertAttendance, or insertFaceLog', async () => {
      const makeEmpReq = (body: any): any => ({
        user: { ...EMP_CALLER, company_id: 'test-a' },
        tenant: { companyId: 'test-a' },
        body,
      });

      const res1 = makeRes();
      await workspaceController.insertAttendance(makeEmpReq({ employee_id: 'EMP-001', date: '2026-12-20' }), res1, vi.fn());
      expect(res1.statusCode).toBe(403);

      const res2 = makeRes();
      await workspaceController.upsertAttendance(makeEmpReq({ employee_id: 'EMP-001', date: '2026-12-20' }), res2, vi.fn());
      expect(res2.statusCode).toBe(403);

      const res3 = makeRes();
      await workspaceController.insertFaceLog(makeEmpReq({ employee_id: 'EMP-001', type: 'IN' }), res3, vi.fn());
      expect(res3.statusCode).toBe(403);

      expect(queryMock).not.toHaveBeenCalled();
    });
  });

  // ── FIX #3: Colleague leave, tasks, and company settings protection ──
  describe('Fix #3 — Colleague leave, tasks, and company settings protection', () => {
    it('returns 403 when Employee attempts to edit another employee leave request', async () => {
      // resolveEmployeeUuid -> EMP_CALLER.id, UPDATE returns 0 rows because employee_id != EMP_CALLER.id
      queryMock
        .mockResolvedValueOnce({ rows: [{ id: EMP_CALLER.id, employee_id: 'EMP-001' }] })
        .mockResolvedValueOnce({ rowCount: 0, rows: [] });

      const req: any = {
        user: { ...EMP_CALLER, company_id: 'test-a' },
        tenant: { companyId: 'test-a' },
        params: { id: '33333333-3333-4333-8333-333333333333' },
        body: { reason: 'Tampered reason' },
      };
      const res = makeRes();
      await workspaceController.updateLeave(req, res, vi.fn());
      expect(res.statusCode).toBe(403);
      const updateSql = queryMock.mock.calls[1][0];
      expect(updateSql).toContain(`status = 'Pending'`);
      expect(updateSql).toContain('employee_id =');
    });

    it('returns 403 when Employee attempts to overwrite an unassigned task', async () => {
      queryMock.mockResolvedValueOnce({
        rows: [
          {
            id: 'task-ceo-1',
            task_number: 'TSK-001',
            title: 'CEO Confidential Strategy',
            assigned_by: 'Alpha CEO (CEO)',
            responsible_person_id: 'CEO-001',
            responsible_person_name: 'Alpha CEO',
            department: 'Executive',
            priority: 'High',
            due_date: '2026-12-31',
            overall_status: 'OPEN',
            overall_progress: 10,
            task_data: { assignees: [{ employeeId: 'CEO-001', employeeName: 'Alpha CEO' }] },
          },
        ],
      });

      const req: any = {
        user: { ...EMP_CALLER, company_id: 'test-a' },
        tenant: { companyId: 'test-a' },
        body: { id: 'task-ceo-1', title: 'Hacked Task' },
      };
      const res = makeRes();
      await workspaceController.saveTask(req, res, vi.fn());
      expect(res.statusCode).toBe(403);
      expect(queryMock).toHaveBeenCalledTimes(1); // SELECT only, no UPSERT
    });

    it('allows assigned Employee to update task progress/comments and rejects title rename with 403', async () => {
      const existingTaskRow = {
        id: 'task-emp-1',
        company_id: 'test-a',
        task_number: 'TSK-002',
        title: 'Original Task Title',
        assigned_by: 'Alpha CEO (CEO)',
        responsible_person_id: 'EMP-001',
        responsible_person_name: 'Alpha Employee',
        department: 'Sales',
        priority: 'Medium',
        due_date: '2026-12-30',
        overall_status: 'OPEN',
        overall_progress: 0,
        task_data: {
          title: 'Original Task Title',
          assignedBy: 'Alpha CEO (CEO)',
          dueDate: '2026-12-30',
          assignees: [{ employeeId: 'EMP-001', employeeName: 'Alpha Employee', progressPercentage: 0 }],
        },
      };

      // Attempting to rename title as assignee -> 403 Forbidden
      queryMock.mockResolvedValueOnce({ rows: [existingTaskRow] });
      const renameAttempt = await workspaceRepository.saveTask(
        'test-a',
        {
          id: 'task-emp-1',
          title: 'Tried To Rename',
          overallStatus: 'IN_PROGRESS',
          overallProgress: 60,
        },
        EMP_CALLER
      );
      expect(renameAttempt.ok).toBe(false);
      expect(renameAttempt.statusCode).toBe(403);

      // Updating own progress/status/comments without touching title/dueDate -> 200 OK
      queryMock
        .mockResolvedValueOnce({ rows: [existingTaskRow] })
        .mockResolvedValueOnce({ rowCount: 1, rows: [] });
      const result = await workspaceRepository.saveTask(
        'test-a',
        {
          id: 'task-emp-1',
          title: 'Original Task Title',
          dueDate: '2026-12-30',
          overallStatus: 'IN_PROGRESS',
          overallProgress: 60,
          comments: [{ id: 'c1', text: 'Done 60%' }],
        },
        EMP_CALLER
      );

      expect(result.ok).toBe(true);
      const upsertParams = queryMock.mock.calls[2][1];
      expect(upsertParams[3]).toBe('Original Task Title');
      expect(upsertParams[4]).toBe('Alpha CEO (CEO)');
      expect(upsertParams[10]).toBe('IN_PROGRESS');
      expect(upsertParams[11]).toBe(60);
    });

    it('blocks Employee from writing non-allowlisted company settings with 403 and preserves colleague rows on allowlisted settings', async () => {
      const req: any = {
        user: { ...EMP_CALLER, company_id: 'test-a' },
        tenant: { companyId: 'test-a' },
        params: { key: 'overtime_records_data' },
        body: { value: [{ fake: true }] },
      };
      const res = makeRes();
      await workspaceController.saveSettingByKey(req, res, vi.fn());
      expect(res.statusCode).toBe(403);

      // Safe merge test on leave_requests_data: colleague row must never be deleted
      queryMock
        .mockResolvedValueOnce({
          rows: [
            {
              setting_val: [
                { id: 'colleague-leave', employeeId: 'EMP-002', status: 'Approved', reason: 'Keep me' },
              ],
            },
          ],
        })
        .mockResolvedValueOnce({ rowCount: 1, rows: [] });

      const saved = await workspaceRepository.saveCompanySetting(
        'test-a',
        'leave_requests_data',
        [
          { id: 'self-leave', employeeId: 'EMP-001', status: 'Approved', reason: 'Self request' },
        ],
        EMP_CALLER
      );
      expect(saved).toBe(true);
      const persisted = JSON.parse(queryMock.mock.calls[1][1][2]);
      expect(persisted).toHaveLength(2);
      expect(persisted.find((x: any) => x.id === 'colleague-leave')?.status).toBe('Approved');
      expect(persisted.find((x: any) => x.id === 'self-leave')?.status).toBe('Pending');
    });
  });

  // ── FIX #4: Paid payroll records immutability ──
  describe('Fix #4 — Paid/locked payroll immutability', () => {
    it('blocks overwriting a Paid payroll record with 409 PAYROLL_ALREADY_PAID via workspaceRepository', async () => {
      queryMock
        .mockResolvedValueOnce({ rows: [{ id: EMP_CALLER.id, employee_id: 'EMP-001' }] })
        .mockResolvedValueOnce({
          rows: [{ id: '44444444-4444-4444-8444-444444444444', status: 'Paid', is_locked: false }],
        });

      const res = await workspaceRepository.insertPayrollRecord('test-a', {
        employee_id: 'EMP-001',
        payroll_month: '2026-12-01',
        status: 'Pending',
        net_salary: 1,
      });

      expect(res.success).toBe(false);
      expect(res.statusCode).toBe(409);
      expect(res.code).toBe('PAYROLL_ALREADY_PAID');
      expect(queryMock).toHaveBeenCalledTimes(2); // No UPSERT executed
    });

    it('blocks overwriting a Paid payroll record with 409 PAYROLL_ALREADY_PAID via data-gateway proxy', async () => {
      // 1) resolveCallerDepartment lookup in proxyDataGatewayRequest
      // 2) locked payroll_records check
      queryMock
        .mockResolvedValueOnce({ rows: [{ id: CEO_CALLER.id, employee_id: 'CEO-001', designation: 'CEO', department_name: 'Executive' }] })
        .mockResolvedValueOnce({ rows: [{ id: '44444444-4444-4444-8444-444444444444' }] });

      const req: any = {
        user: { ...CEO_CALLER, company_id: 'test-a' },
        tenant: { companyId: 'test-a', isGrandfathered: true, isPlatformSuperAdmin: false },
        body: {
          path: '/payroll_records?id=eq.44444444-4444-4444-8444-444444444444',
          method: 'PATCH',
          body: { status: 'Pending', net_salary: 1 },
        },
      };
      const res = makeRes();
      await proxyDataGatewayRequest(req, res, vi.fn());
      expect(res.statusCode).toBe(409);
      expect(res.body?.error?.code).toBe('PAYROLL_ALREADY_PAID');
    });
  });

  // ── FIX #5: Employee cannot set own overtime hourly rate ──
  describe('Fix #5 — Authoritative server-side overtime hourly rate', () => {
    it('ignores client-supplied hourly_rate for standard Employee and computes rate from salary', async () => {
      vi.spyOn(employeeRepository, 'getEmployeeById').mockResolvedValueOnce({
        id: EMP_CALLER.id,
        employeeId: 'EMP-001',
        firstName: 'Alpha',
        lastName: 'Employee',
        basicSalary: 25000,
        department: 'Production',
      } as any);

      // 1) company_settings OT policy query -> empty (uses defaults: actual month days = 31 for Dec 2026, 8 hrs, 1x)
      // 2) salary_structures query -> empty (falls back to basicSalary 25000)
      queryMock
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [] });

      const createSpy = vi.spyOn(overtimeRepository, 'createOvertime').mockImplementationOnce(async (input) => ({
        id: 'ot-1',
        employeeId: input.employeeId,
        date: input.date,
        hours: input.hours,
        hourlyRate: input.hourlyRate,
        totalAmount: Number((input.hours * input.hourlyRate).toFixed(2)),
        status: 'Pending',
      } as any));

      const req: any = {
        user: { ...EMP_CALLER, company_id: 'test-a' },
        tenant: { companyId: 'test-a' },
        body: {
          employee_id: 'EMP-001',
          date: '2026-12-15',
          hours: 2,
          hourly_rate: 50000,
          reason: 'Urgent delivery',
        },
      };
      const res = makeRes();
      await overtimeController.createOvertime(req, res, vi.fn());

      expect(res.statusCode).toBe(201);
      // 25000 / 31 / 8 = 100.806... -> 100.81
      expect(createSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          employeeId: 'EMP-001',
          hourlyRate: 100.81,
        }),
        'test-a'
      );
    });

    it('still honors explicit hourly_rate when submitted by HR / CEO', async () => {
      vi.spyOn(employeeRepository, 'getEmployeeById').mockResolvedValueOnce({
        id: EMP_CALLER.id,
        employeeId: 'EMP-001',
        basicSalary: 25000,
      } as any);
      const createSpy = vi.spyOn(overtimeRepository, 'createOvertime').mockResolvedValueOnce({
        id: 'ot-2',
        hourlyRate: 250,
      } as any);

      await overtimeService.createOvertime(
        { employee_id: 'EMP-001', date: '2026-12-15', hours: 2, hourly_rate: 250 },
        'test-a',
        { allowCustomHourlyRate: true }
      );

      expect(createSpy).toHaveBeenCalledWith(expect.objectContaining({ hourlyRate: 250 }), 'test-a');
    });
  });

  // ── FIX #6: Expense approve / reject / disburse ──
  describe('Fix #6 — Expense approve / reject / disburse SQL & FK fix', () => {
    it('uses FOR UPDATE OF e, resolves approver employee UUID, and stores rejectionReason cleanly', async () => {
      const clientQuery = vi.fn()
        // SELECT ... FOR UPDATE OF e
        .mockResolvedValueOnce({
          rowCount: 1,
          rows: [{ id: 'exp-1', employee_id: EMP_CALLER.id, status: 'Pending Manager', company_id: 'test-a' }],
        })
        // resolveApproverEmployeeUuid by UUID -> miss (SaaS user.id)
        .mockResolvedValueOnce({ rows: [] })
        // resolveApproverEmployeeUuid by employeeCode -> found CEO employee row
        .mockResolvedValueOnce({ rows: [{ id: CEO_CALLER.id }] })
        // UPDATE expenses
        .mockResolvedValueOnce({
          rows: [
            {
              id: 'exp-1',
              status: 'Rejected',
              approved_by: CEO_CALLER.id,
              approved_by_name: 'Alpha CEO (CEO)',
              disbursement_remarks: 'Missing GST receipt',
            },
          ],
        });

      withTransactionMock.mockImplementationOnce(async (fn: any) => fn({ query: clientQuery }));

      const updated = await expenseRepository.reject(
        'exp-1',
        'Missing GST receipt',
        '99999999-9999-4999-8999-999999999999', // SaaS users.id (not in employees table)
        'Alpha CEO (CEO)',
        'CEO',
        'test-a',
        { employeeCode: 'CEO-001', email: 'ceo@testa.local' }
      );

      expect(clientQuery.mock.calls[0][0]).toContain('FOR UPDATE OF e');
      expect(updated.status).toBe('Rejected');
      expect(updated.approved_by).toBe(CEO_CALLER.id);
      expect(updated.disbursement_remarks).toBe('Missing GST receipt');
    });

    it('approves gracefully even when SaaS approver has no employees row (omits FK column instead of crashing 23503)', async () => {
      const clientQuery = vi.fn()
        .mockResolvedValueOnce({
          rowCount: 1,
          rows: [{ id: 'exp-2', employee_id: EMP_CALLER.id, status: 'Pending Manager', company_id: 'test-a' }],
        })
        // UUID miss, code miss, email miss
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({
          rows: [
            {
              id: 'exp-2',
              status: 'Approved',
              approved_by: null,
              approved_by_name: 'SaaS Owner (CEO)',
              approved_by_role: 'CEO',
            },
          ],
        });

      withTransactionMock.mockImplementationOnce(async (fn: any) => fn({ query: clientQuery }));

      const updated = await expenseRepository.approve(
        'exp-2',
        '99999999-9999-4999-8999-999999999999',
        'SaaS Owner (CEO)',
        'CEO',
        'test-a',
        { email: 'owner@saas.local' }
      );

      expect(clientQuery.mock.calls[0][0]).toContain('FOR UPDATE OF e');
      const updateSql = clientQuery.mock.calls[3][0];
      expect(updateSql).not.toContain('approved_by =');
      expect(updated.status).toBe('Approved');
      expect(updated.approved_by_name).toBe('SaaS Owner (CEO)');
    });
  });
});
