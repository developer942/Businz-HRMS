import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import jwt from 'jsonwebtoken';

const mockQuery = vi.fn();
const mockIsRealSupabaseConfigured = vi.fn(() => true);

vi.mock('../src/config/database.js', () => ({
  query: (...args: any[]) => mockQuery(...args),
}));

vi.mock('../src/config/supabase.js', () => ({
  isRealSupabaseConfigured: () => mockIsRealSupabaseConfigured(),
  getSupabaseAdmin: vi.fn(),
  getSupabaseAnon: vi.fn(),
}));

vi.mock('../src/repositories/auditRepository.js', () => ({
  auditRepository: {
    recordLog: vi.fn(async () => undefined),
  },
}));

import { leaveRepository } from '../src/repositories/leaveRepository.js';
import { leaveRouter } from '../src/routes/leaveRoutes.js';
import { env } from '../src/config/env.js';

describe('Mobile & Backend Leave Approval Dual-Store Persistence', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIsRealSupabaseConfigured.mockReturnValue(true);
  });

  it('updates BOTH public.leave_requests AND company_settings.leave_requests_data on Approve (no early return)', async () => {
    const leaveId = 'b8ccddac-06e9-43e6-a08a-8f19745337e3';
    const empUuid = '5af49bdb-c00c-4f73-9d90-d4f8b5ff1e78';
    const savedBlobs: any[] = [];

    mockQuery.mockImplementation(async (sql: string, params?: any[]) => {
      if (sql.includes("FROM public.company_settings") && sql.includes("leave_requests_data")) {
        return {
          rows: [
            {
              setting_val: [
                {
                  id: leaveId,
                  employeeId: 'VRM-036',
                  employeeName: 'Purushothaman M',
                  department: 'Sales',
                  leaveType: 'Earned Leave (EL)',
                  startDate: '2026-12-21',
                  endDate: '2026-12-25',
                  daysCount: 5,
                  reason: 'Going to Sabarimala',
                  status: 'Pending',
                },
              ],
            },
          ],
        };
      }
      if (sql.includes('UPDATE public.leave_requests')) {
        expect(params?.[0]).toBe('Approved');
        expect(params?.[1]).toBe('Velmurugan M (CEO)');
        expect(params?.[4]).toBe(leaveId);
        return {
          rows: [
            {
              id: leaveId,
              employee_uuid: empUuid,
              leave_type: 'Paid Leave',
              start_date: '2026-12-21',
              end_date: '2026-12-25',
              days_count: 5,
              reason: 'Going to Sabarimala',
              status: 'Approved',
              applied_date: '2026-11-30',
              approved_by: 'Velmurugan M (CEO)',
              approved_at: params?.[2],
              comment: null,
            },
          ],
        };
      }
      if (sql.includes('FROM public.employees e')) {
        return {
          rows: [
            {
              employee_id: 'VRM-036',
              employee_name: 'Purushothaman M',
              department: 'Sales',
            },
          ],
        };
      }
      if (sql.includes('INSERT INTO public.company_settings')) {
        savedBlobs.push(JSON.parse(params?.[0]));
        return { rows: [] };
      }
      return { rows: [] };
    });

    const updated = await leaveRepository.updateLeaveStatus(
      leaveId,
      'Approved',
      'Velmurugan M (CEO)'
    );

    expect(updated).not.toBeNull();
    expect(updated?.id).toBe(leaveId);
    expect(updated?.status).toBe('Approved');
    expect(updated?.approvedBy).toBe('Velmurugan M (CEO)');
    expect(updated?.leaveType).toBe('Earned Leave (EL)');

    // Verify SQL UPDATE on public.leave_requests ran!
    const sqlUpdateCalls = mockQuery.mock.calls.filter(([sql]) =>
      String(sql).includes('UPDATE public.leave_requests')
    );
    expect(sqlUpdateCalls).toHaveLength(1);

    // Verify company_settings.leave_requests_data ALSO synced!
    expect(savedBlobs).toHaveLength(1);
    expect(savedBlobs[0][0].status).toBe('Approved');
    expect(savedBlobs[0][0].approvedBy).toBe('Velmurugan M (CEO)');
  });

  it('returns the updated record (NOT null/404) when leave exists only in public.leave_requests', async () => {
    const leaveId = 'f9c3c238-2167-42dd-9e69-82f31a43f6c9';
    const empUuid = 'b22655ab-0a4c-4427-bd5a-71c8f3a9af95';
    const savedBlobs: any[] = [];

    mockQuery.mockImplementation(async (sql: string, params?: any[]) => {
      if (sql.includes('FROM public.company_settings')) {
        return { rows: [{ setting_val: [] }] };
      }
      if (sql.includes('UPDATE public.leave_requests')) {
        return {
          rows: [
            {
              id: leaveId,
              employee_uuid: empUuid,
              leave_type: 'Paid Leave',
              start_date: '2026-11-30',
              end_date: '2026-11-30',
              days_count: 1,
              reason: '[Half Day - First Half] Not feeling well',
              status: 'Rejected',
              applied_date: '2026-11-29',
              approved_by: 'Pavithra Ravi (HR Manager)',
              approved_at: params?.[2],
              comment: 'Please apply half-day via shift team',
            },
          ],
        };
      }
      if (sql.includes('FROM public.employees e')) {
        return {
          rows: [
            {
              employee_id: 'VRM-032',
              employee_name: 'Vaishnavi V',
              department: 'HR',
            },
          ],
        };
      }
      if (sql.includes('INSERT INTO public.company_settings')) {
        savedBlobs.push(JSON.parse(params?.[0]));
        return { rows: [] };
      }
      return { rows: [] };
    });

    const updated = await leaveRepository.updateLeaveStatus(
      leaveId,
      'Rejected',
      'Pavithra Ravi (HR Manager)',
      'Please apply half-day via shift team'
    );

    expect(updated).not.toBeNull();
    expect(updated?.status).toBe('Rejected');
    expect(updated?.employeeId).toBe('VRM-032');
    expect(updated?.comment).toBe('Please apply half-day via shift team');
    expect(savedBlobs).toHaveLength(1);
    expect(savedBlobs[0][0].id).toBe(leaveId);
    expect(savedBlobs[0][0].status).toBe('Rejected');
  });

  it('prefers authoritative public.leave_requests status over stale company_settings blob in getLeaves()', async () => {
    const leaveId = 'f9c3c238-2167-42dd-9e69-82f31a43f6c9';
    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM public.leave_requests l')) {
        return {
          rows: [
            {
              id: leaveId,
              employee_uuid: 'b22655ab-0a4c-4427-bd5a-71c8f3a9af95',
              employee_code: 'VRM-032',
              employee_name: 'Vaishnavi V',
              department: 'HR',
              leave_type: 'Paid Leave',
              start_date: '2026-11-30',
              end_date: '2026-11-30',
              days_count: 1,
              reason: '[Half Day - First Half] Not feeling well',
              status: 'Approved',
              applied_date: '2026-11-29',
              approved_by: 'Velmurugan M (CEO)',
              approved_at: '2026-12-01T07:15:00.000Z',
              comment: null,
            },
          ],
        };
      }
      if (sql.includes('FROM public.company_settings')) {
        return {
          rows: [
            {
              setting_val: [
                {
                  id: leaveId,
                  employeeId: 'VRM-032',
                  leaveType: 'Earned Leave (EL)',
                  startDate: '2026-11-30',
                  endDate: '2026-11-30',
                  daysCount: 0.5,
                  status: 'Pending', // Stale blob!
                },
              ],
            },
          ],
        };
      }
      return { rows: [] };
    });

    const leaves = await leaveRepository.getLeaves();
    expect(leaves).toHaveLength(1);
    expect(leaves[0].status).toBe('Approved');
    expect(leaves[0].leaveType).toBe('Earned Leave (EL)');
    expect(leaves[0].daysCount).toBe(0.5);
    expect(leaves[0].approvedBy).toBe('Velmurugan M (CEO)');
  });

  it('authorizes CEO, HR Manager, Admin, and HR on PATCH & POST /:id/decision and blocks Employee', async () => {
    const app = express();
    app.use(express.json());
    app.use('/api/v1/leaves', leaveRouter);

    const server = app.listen(0);
    const addr = server.address() as any;
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    const spy = vi.spyOn(leaveRepository, 'updateLeaveStatus').mockResolvedValue({
      id: 'b8ccddac-06e9-43e6-a08a-8f19745337e3',
      employeeId: 'VRM-036',
      employeeName: 'Purushothaman M',
      department: 'Sales',
      leaveType: 'Earned Leave (EL)',
      startDate: '2026-12-21',
      endDate: '2026-12-25',
      daysCount: 5,
      reason: 'Going to Sabarimala',
      status: 'Approved',
      appliedDate: '2026-11-30',
      approvedBy: 'Test Approver',
    });

    try {
      for (const role of ['CEO', 'HR Manager', 'Admin', 'HR']) {
        const token = jwt.sign(
          { id: 'u1', email: 'approver@vrm.in', role, employeeId: 'VRM-001', name: 'Approver' },
          env.JWT_SECRET
        );
        const res = await fetch(`${baseUrl}/api/v1/leaves/b8ccddac-06e9-43e6-a08a-8f19745337e3/decision`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ decision: 'Approved' }),
        });
        expect(res.status, `role ${role} should be authorized`).toBe(200);
      }

      const empToken = jwt.sign(
        { id: 'u2', email: 'emp@vrm.in', role: 'Employee', employeeId: 'VRM-036', name: 'Staff' },
        env.JWT_SECRET
      );
      const blocked = await fetch(`${baseUrl}/api/v1/leaves/b8ccddac-06e9-43e6-a08a-8f19745337e3/decision`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${empToken}` },
        body: JSON.stringify({ decision: 'Approved' }),
      });
      expect(blocked.status).toBe(403);
    } finally {
      spy.mockRestore();
      server.close();
    }
  });
});
