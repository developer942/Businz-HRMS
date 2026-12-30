import { describe, it, expect, vi, beforeEach } from 'vitest';

const { queryMock } = vi.hoisted(() => ({
  queryMock: vi.fn(),
}));

vi.mock('../src/config/database.js', async () => {
  const actual = await vi.importActual<typeof import('../src/config/database.js')>('../src/config/database.js');
  return {
    ...actual,
    query: queryMock,
  };
});

import { workspaceRepository } from '../src/repositories/workspaceRepository.js';

describe('Leave approval/rejection reviewer persistence (workspaceRepository.updateLeaveRequest)', () => {
  beforeEach(() => {
    queryMock.mockReset();
  });

  it('saves the authenticated CEO name and role on Approve instead of dropping approved_by to NULL', async () => {
    queryMock.mockResolvedValueOnce({ rowCount: 1, rows: [] });

    const ok = await workspaceRepository.updateLeaveRequest(
      'company-a',
      '61e8659a-2601-4f54-bbad-366acace0952',
      { status: 'Approved', approved_by: 'Spoofed Name (CEO)' },
      {
        id: 'b6091825-7ef7-427e-a767-1cd390529cac',
        employeeId: 'VRM-001',
        email: 'velmurugan@vrmstructures.in',
        name: 'Velmurugan M',
        role: 'CEO',
        companyId: 'company-a',
        isPrivileged: true,
      }
    );

    expect(ok).toBe(true);
    expect(queryMock).toHaveBeenCalledTimes(1);
    const [sql, params] = queryMock.mock.calls[0];
    expect(sql).toContain('approved_by =');
    expect(params).toContain('Approved');
    expect(params).toContain('Velmurugan M (CEO)');
    expect(params).not.toContain('Spoofed Name (CEO)');
  });

  it('saves the authenticated HR Manager name and role on Reject', async () => {
    queryMock.mockResolvedValueOnce({ rowCount: 1, rows: [] });

    const ok = await workspaceRepository.updateLeaveRequest(
      'company-a',
      'ffee1a4f-6d0b-477b-b25c-25e7a1bebf89',
      { status: 'Rejected', comment: 'Insufficient notice' },
      {
        id: '11111111-1111-4111-8111-111111111111',
        employeeId: 'VRM-010',
        email: 'pavianushiya@gmail.com',
        name: 'Pavithra Ravi',
        role: 'HR Manager',
        companyId: 'company-a',
        isPrivileged: true,
      }
    );

    expect(ok).toBe(true);
    const [sql, params] = queryMock.mock.calls[0];
    expect(sql).toContain('approved_by =');
    expect(params).toContain('Rejected');
    expect(params).toContain('Pavithra Ravi (HR Manager)');
    expect(params).toContain('Insufficient notice');
  });

  it('gracefully falls back to caller UUID if a legacy schema has UUID-typed approved_by column', async () => {
    const uuidErr = Object.assign(new Error('invalid input syntax for type uuid: "Velmurugan M (CEO)"'), {
      code: '22P02',
    });
    queryMock
      .mockRejectedValueOnce(uuidErr)
      .mockResolvedValueOnce({ rowCount: 1, rows: [] });

    const ok = await workspaceRepository.updateLeaveRequest(
      'company-a',
      '61e8659a-2601-4f54-bbad-366acace0952',
      { status: 'Approved' },
      {
        id: 'b6091825-7ef7-427e-a767-1cd390529cac',
        employeeId: 'VRM-001',
        email: 'velmurugan@vrmstructures.in',
        name: 'Velmurugan M',
        role: 'CEO',
        companyId: 'company-a',
        isPrivileged: true,
      }
    );

    expect(ok).toBe(true);
    expect(queryMock).toHaveBeenCalledTimes(2);
    expect(queryMock.mock.calls[1][1]).toContain('b6091825-7ef7-427e-a767-1cd390529cac');
  });
});
