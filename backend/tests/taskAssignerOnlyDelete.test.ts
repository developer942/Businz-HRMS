import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Request, Response } from 'express';

const mockQuery = vi.fn();
const mockExecuteDataGateway = vi.fn();

vi.mock('../src/config/database.js', () => ({
  query: (...args: any[]) => mockQuery(...args),
}));

vi.mock('../src/services/dataGatewaySqlExecutor.js', () => ({
  executeTenantScopedDataGatewayQuery: (...args: any[]) => mockExecuteDataGateway(...args),
}));

import {
  proxyDataGatewayRequest,
  isTaskCreatorCaller,
} from '../src/controllers/dataGatewayController.js';

function createMockRes() {
  const res: any = {
    statusCode: 200,
    body: null,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: any) {
      this.body = payload;
      return this;
    },
  };
  return res as Response & { statusCode: number; body: any };
}

describe('Task assigner-only deletion enforcement', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('isTaskCreatorCaller matches assigner identifiers and names regardless of casing', () => {
    const taskRow = {
      id: 'TSK-100',
      assigned_by: 'Pavithra Ravi (HR Manager)',
      created_by: 'VRM-002',
      task_data: {
        assignedBy: 'Pavithra Ravi (HR Manager)',
        assignedByName: 'Pavithra Ravi',
        assignedById: 'VRM-002',
        assignees: [{ employeeId: 'VRM-018', employeeName: 'Arun Kumar' }],
      },
    };

    expect(isTaskCreatorCaller(taskRow, 'vrm-002', 'uuid-hr', 'Pavithra Ravi')).toBe(true);
    expect(isTaskCreatorCaller(taskRow, '', '', 'Pavithra Ravi')).toBe(true);
    expect(isTaskCreatorCaller(taskRow, 'vrm-018', 'uuid-emp', 'Arun Kumar')).toBe(false);
    expect(isTaskCreatorCaller(taskRow, 'vrm-001', 'uuid-ceo', 'Velmurugan M')).toBe(false);
  });

  it('blocks CEO / HR / Super Admin / assignee with 403 when deleting a task assigned by someone else', async () => {
    const taskRow = {
      id: 'TSK-200',
      assigned_by: 'Pavithra Ravi (HR Manager)',
      created_by: 'VRM-002',
      task_data: {
        assignedBy: 'Pavithra Ravi (HR Manager)',
        assignedByName: 'Pavithra Ravi',
        assignedById: 'VRM-002',
        assignees: [{ employeeId: 'VRM-018', employeeName: 'Arun Kumar' }],
      },
    };

    const rolesToBlock = [
      { id: 'uuid-ceo-test', employeeId: 'VRM-001', email: 'ceo-test@vrm.com', name: 'Velmurugan M', role: 'CEO' },
      { id: 'uuid-hr2-test', employeeId: 'VRM-003', email: 'hr2@vrm.com', name: 'Other HR', role: 'HR Manager' },
      { id: 'uuid-sa-test', employeeId: 'VRM-000', email: 'sa@vrm.com', name: 'Super Admin User', role: 'Super Admin' },
      { id: 'uuid-emp-test', employeeId: 'VRM-018', email: 'arun@vrm.com', name: 'Arun Kumar', role: 'Employee' },
    ];

    for (const user of rolesToBlock) {
      mockQuery.mockResolvedValueOnce({ rows: [] }); // resolveCallerIdentifiers
      mockQuery.mockResolvedValueOnce({ rows: [taskRow] }); // SELECT enterprise_tasks

      const req = {
        user,
        body: {
          path: '/enterprise_tasks?id=eq.TSK-200',
          method: 'DELETE',
        },
      } as unknown as Request;
      const res = createMockRes();
      const next = vi.fn();

      await proxyDataGatewayRequest(req, res, next);

      expect(res.statusCode).toBe(403);
      expect(res.body?.error?.code).toBe('FORBIDDEN');
      expect(res.body?.error?.message).toBe('Only the person who assigned this task can delete it.');
    }

    expect(mockExecuteDataGateway).not.toHaveBeenCalled();
  });

  it('allows the original assigner (even a regular Employee) to delete their own assigned task', async () => {
    const taskRow = {
      id: 'TSK-300',
      assigned_by: 'Arun Kumar (Employee)',
      created_by: 'VRM-018',
      task_data: {
        assignedBy: 'Arun Kumar (Employee)',
        assignedByName: 'Arun Kumar',
        assignedById: 'VRM-018',
        assignees: [{ employeeId: 'VRM-027', employeeName: 'Ravi Kumar' }],
      },
    };

    mockQuery.mockResolvedValueOnce({ rows: [] }); // resolveCallerIdentifiers
    mockQuery.mockResolvedValueOnce({ rows: [taskRow] }); // SELECT enterprise_tasks
    mockExecuteDataGateway.mockResolvedValueOnce({ ok: true, status: 200, data: [] });

    const req = {
      user: {
        id: 'uuid-arun-creator',
        employeeId: 'VRM-018',
        email: 'arun.creator@vrm.com',
        name: 'Arun Kumar',
        role: 'Employee',
      },
      body: {
        path: '/enterprise_tasks?id=eq.TSK-300',
        method: 'DELETE',
      },
    } as unknown as Request;
    const res = createMockRes();
    const next = vi.fn();

    await proxyDataGatewayRequest(req, res, next);

    expect(res.statusCode).toBe(200);
    expect(mockExecuteDataGateway).toHaveBeenCalledTimes(1);
  });
});
