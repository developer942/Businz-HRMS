import { describe, it, expect, vi, beforeEach } from 'vitest';

const { queryMock, execGatewayMock } = vi.hoisted(() => ({
  queryMock: vi.fn(),
  execGatewayMock: vi.fn(),
}));

vi.mock('../src/config/database.js', async () => {
  const actual = await vi.importActual<typeof import('../src/config/database.js')>('../src/config/database.js');
  return {
    ...actual,
    query: queryMock,
  };
});

vi.mock('../src/services/dataGatewaySqlExecutor.js', () => ({
  executeTenantScopedDataGatewayQuery: execGatewayMock,
}));

import { evaluateTaskUpdatePermission } from '../src/services/taskPermissionPolicy.js';
import { workspaceRepository } from '../src/repositories/workspaceRepository.js';
import { proxyDataGatewayRequest } from '../src/controllers/dataGatewayController.js';
import { memoryCache } from '../src/services/cacheService.js';

const CEO_ACTOR = {
  id: '22222222-2222-4222-8222-222222222222',
  employeeId: 'TA-001',
  email: 'ceo@testa.local',
  name: 'Alpha CEO',
  role: 'CEO',
  companyId: 'qa-test-a',
  isPrivileged: true,
};

const HR_ACTOR = {
  id: '33333333-3333-4333-8333-333333333333',
  employeeId: 'TA-002',
  email: 'hr@testa.local',
  name: 'Alpha HR',
  role: 'HR Manager',
  companyId: 'qa-test-a',
  isPrivileged: true,
};

const EMP_ACTOR = {
  id: '55555555-5555-4555-8555-555555555555',
  employeeId: 'TA-005',
  email: 'emp@testa.local',
  name: 'Alpha Worker',
  role: 'Employee',
  companyId: 'qa-test-a',
  isPrivileged: false,
};

const EMP2_ACTOR = {
  id: '66666666-6666-4666-8666-666666666666',
  employeeId: 'TA-006',
  email: 'emp2@testa.local',
  name: 'Beta Worker',
  role: 'Employee',
  companyId: 'qa-test-a',
  isPrivileged: false,
};

function makeTaskAssignedByCeoToEmp() {
  return {
    id: 'task-ceo-to-emp',
    company_id: 'qa-test-a',
    task_number: 'TSK-101',
    title: 'Prepare Client Quotation',
    assigned_by: 'Alpha CEO (CEO)',
    responsible_person_id: 'TA-005',
    responsible_person_name: 'Alpha Worker',
    department: 'QA Engineering',
    priority: 'Medium',
    due_date: '2026-12-31',
    overall_status: 'IN_PROGRESS',
    overall_progress: 40,
    task_data: {
      id: 'task-ceo-to-emp',
      taskNumber: 'TSK-101',
      title: 'Prepare Client Quotation',
      description: 'Send revised quote',
      assignedBy: 'Alpha CEO (CEO)',
      assignedById: 'TA-001',
      assignedByName: 'Alpha CEO',
      responsiblePersonId: 'TA-005',
      responsiblePersonName: 'Alpha Worker',
      department: 'QA Engineering',
      priority: 'Medium',
      dueDate: '2026-12-31',
      overallStatus: 'IN_PROGRESS',
      overallProgress: 40,
      assignees: [
        {
          id: 'asg-1',
          employeeId: 'TA-005',
          employeeName: 'Alpha Worker',
          individualStatus: 'In Process',
          progressPercentage: 40,
        },
      ],
    },
  };
}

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

describe('Universal Task Permission Rules (All Roles including CEO & HR)', () => {
  beforeEach(() => {
    queryMock.mockReset();
    execGatewayMock.mockReset();
    memoryCache.clear();
  });

  describe('Rule 1 — Only the assigned person can change status and progress', () => {
    it('allows assigned Employee to update own status and progress (workspace & data-gateway)', () => {
      const existing = makeTaskAssignedByCeoToEmp();
      const res = evaluateTaskUpdatePermission({
        existingRow: existing,
        incomingPayload: {
          ...existing.task_data,
          overallStatus: 'COMPLETED',
          overallProgress: 100,
          assignees: [
            {
              id: 'asg-1',
              employeeId: 'TA-005',
              employeeName: 'Alpha Worker',
              individualStatus: 'Completed',
              progressPercentage: 100,
            },
          ],
        },
        actor: EMP_ACTOR,
        companyId: 'qa-test-a',
      });
      expect(res.allowed).toBe(true);
      expect(res.sanitizedColumns?.overall_status).toBe('COMPLETED');
      expect(res.sanitizedColumns?.overall_progress).toBe(100);
      expect(res.sanitizedColumns?.title).toBe('Prepare Client Quotation');
    });

    it('blocks assigned Employee from changing task title or due date (403)', () => {
      const existing = makeTaskAssignedByCeoToEmp();
      const resTitle = evaluateTaskUpdatePermission({
        existingRow: existing,
        incomingPayload: { ...existing.task_data, title: 'Renamed By Assignee' },
        actor: EMP_ACTOR,
        companyId: 'qa-test-a',
      });
      expect(resTitle.allowed).toBe(false);
      expect(resTitle.statusCode).toBe(403);
      expect(resTitle.code).toBe('TASK_DETAILS_ASSIGNER_ONLY');

      const resDue = evaluateTaskUpdatePermission({
        existingRow: existing,
        incomingPayload: { ...existing.task_data, dueDate: '2027-06-01' },
        actor: EMP_ACTOR,
        companyId: 'qa-test-a',
      });
      expect(resDue.allowed).toBe(false);
      expect(resDue.statusCode).toBe(403);
    });
  });

  describe('Rule 2 — Assigner (including CEO/HR) can edit title/due date, CANNOT change status or progress', () => {
    it('allows CEO (assigner) to edit title and due date while status and progress stay unchanged', () => {
      const existing = makeTaskAssignedByCeoToEmp();
      const res = evaluateTaskUpdatePermission({
        existingRow: existing,
        incomingPayload: {
          ...existing.task_data,
          title: 'Prepare Final Client Quotation',
          dueDate: '2027-01-10',
        },
        actor: CEO_ACTOR,
        companyId: 'qa-test-a',
      });
      expect(res.allowed).toBe(true);
      expect(res.sanitizedColumns?.title).toBe('Prepare Final Client Quotation');
      expect(res.sanitizedColumns?.due_date).toBe('2027-01-10');
      expect(res.sanitizedColumns?.overall_status).toBe('IN_PROGRESS');
      expect(res.sanitizedColumns?.overall_progress).toBe(40);
    });

    it('blocks CEO (assigner) from changing overallStatus, overallProgress, or assignee status (403)', () => {
      const existing = makeTaskAssignedByCeoToEmp();

      const statusAttempt = evaluateTaskUpdatePermission({
        existingRow: existing,
        incomingPayload: { ...existing.task_data, overallStatus: 'COMPLETED' },
        actor: CEO_ACTOR,
        companyId: 'qa-test-a',
      });
      expect(statusAttempt.allowed).toBe(false);
      expect(statusAttempt.statusCode).toBe(403);
      expect(statusAttempt.code).toBe('TASK_STATUS_ASSIGNEE_ONLY');

      const progressAttempt = evaluateTaskUpdatePermission({
        existingRow: existing,
        incomingPayload: { ...existing.task_data, overallProgress: 90 },
        actor: CEO_ACTOR,
        companyId: 'qa-test-a',
      });
      expect(progressAttempt.allowed).toBe(false);
      expect(progressAttempt.statusCode).toBe(403);

      const reopenAttempt = evaluateTaskUpdatePermission({
        existingRow: existing,
        incomingPayload: {
          ...existing.task_data,
          assignees: [
            {
              id: 'asg-1',
              employeeId: 'TA-005',
              employeeName: 'Alpha Worker',
              individualStatus: 'Pending',
              progressPercentage: 0,
            },
          ],
        },
        actor: CEO_ACTOR,
        companyId: 'qa-test-a',
      });
      expect(reopenAttempt.allowed).toBe(false);
      expect(reopenAttempt.statusCode).toBe(403);
    });
  });

  describe('Rule 3 — Others (including CEO, HR, or another Employee) cannot update the task at all', () => {
    it('blocks HR (neither assigner nor assignee) from updating title, due date, or status via workspaceRepository.saveTask', async () => {
      queryMock.mockResolvedValueOnce({ rows: [makeTaskAssignedByCeoToEmp()] });

      const result = await workspaceRepository.saveTask(
        'qa-test-a',
        {
          ...makeTaskAssignedByCeoToEmp().task_data,
          title: 'HR Trying To Edit',
        },
        HR_ACTOR
      );

      expect(result.ok).toBe(false);
      expect(result.statusCode).toBe(403);
      expect(queryMock).toHaveBeenCalledTimes(1); // SELECT only, no UPSERT
    });

    it('blocks CEO when task was assigned by HR to Employee (CEO is an "other") via data-gateway PATCH', async () => {
      const hrTask = {
        ...makeTaskAssignedByCeoToEmp(),
        id: 'task-hr-to-emp',
        assigned_by: 'Alpha HR (HR Manager)',
        task_data: {
          ...makeTaskAssignedByCeoToEmp().task_data,
          id: 'task-hr-to-emp',
          assignedBy: 'Alpha HR (HR Manager)',
          assignedById: 'TA-002',
          assignedByName: 'Alpha HR',
        },
      };

      // 1) resolveCallerDepartment lookup in proxyDataGatewayRequest
      // 2) SELECT current task
      queryMock
        .mockResolvedValueOnce({ rows: [{ id: CEO_ACTOR.id, employee_id: 'TA-001', designation: 'CEO', department_name: 'Executive' }] })
        .mockResolvedValueOnce({ rows: [hrTask] });

      const req: any = {
        user: { ...CEO_ACTOR, company_id: 'qa-test-a' },
        tenant: { companyId: 'qa-test-a', isGrandfathered: true, isPlatformSuperAdmin: false },
        body: {
          path: '/enterprise_tasks?id=eq.task-hr-to-emp',
          method: 'PATCH',
          body: { overall_status: 'COMPLETED', overall_progress: 100 },
        },
      };
      const res = makeRes();
      await proxyDataGatewayRequest(req, res, vi.fn());

      expect(res.statusCode).toBe(403);
      expect(execGatewayMock).not.toHaveBeenCalled();
    });

    it('blocks CEO (assigner) from changing status via mobile data-gateway PATCH (403)', async () => {
      queryMock
        .mockResolvedValueOnce({ rows: [{ id: CEO_ACTOR.id, employee_id: 'TA-001', designation: 'CEO', department_name: 'Executive' }] })
        .mockResolvedValueOnce({ rows: [makeTaskAssignedByCeoToEmp()] });

      const req: any = {
        user: { ...CEO_ACTOR, company_id: 'qa-test-a' },
        tenant: { companyId: 'qa-test-a', isGrandfathered: true, isPlatformSuperAdmin: false },
        body: {
          path: '/enterprise_tasks?id=eq.task-ceo-to-emp',
          method: 'PATCH',
          body: {
            overall_status: 'COMPLETED',
            overall_progress: 100,
            task_data: {
              ...makeTaskAssignedByCeoToEmp().task_data,
              overallStatus: 'COMPLETED',
              overallProgress: 100,
            },
          },
        },
      };
      const res = makeRes();
      await proxyDataGatewayRequest(req, res, vi.fn());

      expect(res.statusCode).toBe(403);
      expect(res.body?.error?.code).toBe('TASK_STATUS_ASSIGNEE_ONLY');
      expect(execGatewayMock).not.toHaveBeenCalled();
    });

    it('blocks another Employee (neither assigner nor assignee) from updating the task (403)', () => {
      const res = evaluateTaskUpdatePermission({
        existingRow: makeTaskAssignedByCeoToEmp(),
        incomingPayload: { overallStatus: 'COMPLETED', overallProgress: 100 },
        actor: EMP2_ACTOR,
        companyId: 'qa-test-a',
      });
      expect(res.allowed).toBe(false);
      expect(res.statusCode).toBe(403);
    });
  });

  describe('Self-assigned task (actor is BOTH assigner and assignee)', () => {
    it('allows updating both title/due date and own status/progress', () => {
      const selfTask = {
        ...makeTaskAssignedByCeoToEmp(),
        responsible_person_id: 'TA-001',
        responsible_person_name: 'Alpha CEO',
        task_data: {
          ...makeTaskAssignedByCeoToEmp().task_data,
          responsiblePersonId: 'TA-001',
          responsiblePersonName: 'Alpha CEO',
          assignees: [
            {
              id: 'asg-ceo',
              employeeId: 'TA-001',
              employeeName: 'Alpha CEO',
              individualStatus: 'In Process',
              progressPercentage: 40,
            },
          ],
        },
      };
      const res = evaluateTaskUpdatePermission({
        existingRow: selfTask,
        incomingPayload: {
          ...selfTask.task_data,
          title: 'Self Task Renamed',
          dueDate: '2027-01-15',
          overallStatus: 'COMPLETED',
          overallProgress: 100,
        },
        actor: CEO_ACTOR,
        companyId: 'qa-test-a',
      });
      expect(res.allowed).toBe(true);
      expect(res.sanitizedColumns?.title).toBe('Self Task Renamed');
      expect(res.sanitizedColumns?.overall_status).toBe('COMPLETED');
      expect(res.sanitizedColumns?.overall_progress).toBe(100);
    });
  });

  describe('Lossless Daily Report & Comment Merge (Mobile <-> Web Sync Safety)', () => {
    const mobileReport = {
      id: 'dlr-mobile-1',
      taskId: 'task-ceo-to-emp',
      reportDate: '2026-12-29',
      employeeId: 'TA-005',
      employeeName: 'Alpha Worker',
      employeeDepartment: 'QA Engineering',
      workDoneToday: 'Completed field audit from mobile app',
      processStatus: 'In Progress',
      progressPercentage: 40,
      submittedAt: '2026-12-29T10:00:00.000Z',
    };

    function makeTaskWithMobileReport() {
      const base = makeTaskAssignedByCeoToEmp();
      return {
        ...base,
        task_data: {
          ...base.task_data,
          dailyReports: [mobileReport],
          comments: [
            { id: 'cmt-1', userId: 'TA-005', userName: 'Alpha Worker', content: 'Initial note', createdAt: '2026-12-29T10:00:00.000Z' },
          ],
        },
      };
    }

    it('preserves existing mobile dailyReports and comments when Assigner sends stale empty arrays (e.g. Web markTaskViewed or metadata edit)', () => {
      const existing = makeTaskWithMobileReport();
      const res = evaluateTaskUpdatePermission({
        existingRow: existing,
        incomingPayload: {
          ...existing.task_data,
          title: 'Updated Quotation Title',
          dailyReports: [],
          comments: [],
          viewedBy: ['ta-001'],
        },
        actor: CEO_ACTOR,
        companyId: 'qa-test-a',
      });
      expect(res.allowed).toBe(true);
      expect(res.sanitizedColumns?.title).toBe('Updated Quotation Title');
      expect(res.sanitizedColumns?.task_data?.dailyReports).toHaveLength(1);
      expect(res.sanitizedColumns?.task_data?.dailyReports[0].id).toBe('dlr-mobile-1');
      expect(res.sanitizedColumns?.task_data?.comments).toHaveLength(1);
      expect(res.sanitizedColumns?.task_data?.viewedBy).toContain('ta-001');
    });

    it('preserves existing mobile dailyReports and status when Assignee sends partial viewedBy update', () => {
      const existing = makeTaskWithMobileReport();
      const res = evaluateTaskUpdatePermission({
        existingRow: existing,
        incomingPayload: {
          id: existing.id,
          viewedBy: ['ta-005'],
          viewedAt: { 'ta-005': '2026-12-29T10:15:00.000Z' },
        },
        actor: EMP_ACTOR,
        companyId: 'qa-test-a',
      });
      expect(res.allowed).toBe(true);
      expect(res.sanitizedColumns?.overall_status).toBe('IN_PROGRESS');
      expect(res.sanitizedColumns?.overall_progress).toBe(40);
      expect(res.sanitizedColumns?.task_data?.dailyReports).toHaveLength(1);
      expect(res.sanitizedColumns?.task_data?.dailyReports[0].workDoneToday).toBe('Completed field audit from mobile app');
      expect(res.sanitizedColumns?.task_data?.viewedBy).toContain('ta-005');
    });

    it('merges a second dailyReport from a co-assignee without erasing the first mobile dailyReport', () => {
      const base = makeTaskWithMobileReport();
      const teamTask = {
        ...base,
        task_data: {
          ...base.task_data,
          assignmentType: 'Team',
          assignees: [
            ...base.task_data.assignees,
            {
              id: 'asg-2',
              employeeId: 'TA-006',
              employeeName: 'Beta Worker',
              individualStatus: 'In Process',
              progressPercentage: 40,
            },
          ],
        },
      };
      const secondReport = {
        id: 'dlr-web-2',
        taskId: 'task-ceo-to-emp',
        reportDate: '2026-12-29',
        employeeId: 'TA-006',
        employeeName: 'Beta Worker',
        employeeDepartment: 'QA Engineering',
        workDoneToday: 'Reviewed quotation pricing on web',
        processStatus: 'In Process',
        progressPercentage: 60,
        submittedAt: '2026-12-29T11:00:00.000Z',
      };
      const res = evaluateTaskUpdatePermission({
        existingRow: teamTask,
        incomingPayload: {
          ...teamTask.task_data,
          overallProgress: 50,
          dailyReports: [secondReport], // stale snapshot missing mobileReport
          assignees: [
            teamTask.task_data.assignees[0],
            {
              ...teamTask.task_data.assignees[1],
              progressPercentage: 60,
            },
          ],
        },
        actor: EMP2_ACTOR,
        companyId: 'qa-test-a',
      });
      expect(res.allowed).toBe(true);
      expect(res.sanitizedColumns?.task_data?.dailyReports).toHaveLength(2);
      expect(res.sanitizedColumns?.task_data?.dailyReports.map((r: any) => r.id)).toEqual([
        'dlr-mobile-1',
        'dlr-web-2',
      ]);
    });
  });
});
