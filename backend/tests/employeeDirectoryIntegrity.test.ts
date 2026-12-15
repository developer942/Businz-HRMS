import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { execFileSync } from 'child_process';
import { env } from '../src/config/env.js';
import { app } from '../src/app.js';
import * as dbModule from '../src/config/database.js';
import { employeeRepository } from '../src/repositories/employeeRepository.js';
import { authRepository } from '../src/repositories/authRepository.js';
import { auditRepository } from '../src/repositories/auditRepository.js';
import { checkDatabaseHealth } from '../src/services/databaseHealthService.js';
import { resetProfileSyncSchemaCache } from '../src/services/employeeProfileSyncService.js';
import { memoryCache } from '../src/services/cacheService.js';

/**
 * Helper to recursively check that no forbidden secret keys or bcrypt hashes appear in any JSON payload.
 */
function assertNoSecretsInPayload(payload: unknown, pathPrefix = 'root'): void {
  if (payload === null || payload === undefined) return;
  if (typeof payload === 'string') {
    expect(payload, `Bcrypt hash leaked at ${pathPrefix}`).not.toMatch(/^\$2[aby]\$\d{2}\$/);
    return;
  }
  if (Array.isArray(payload)) {
    payload.forEach((item, idx) => assertNoSecretsInPayload(item, `${pathPrefix}[${idx}]`));
    return;
  }
  if (typeof payload === 'object') {
    for (const [key, value] of Object.entries(payload as Record<string, unknown>)) {
      const lower = key.toLowerCase();
      expect(
        ['password', 'portalpassword', 'portal_password', 'plainpassword', 'passwordhash', 'password_hash', 'temporarypassword'].includes(lower),
        `Secret key "${key}" exposed at ${pathPrefix}.${key}`
      ).toBe(false);
      assertNoSecretsInPayload(value, `${pathPrefix}.${key}`);
    }
  }
}

describe('BUSINZ HRMS — Employee Directory Permanent Data Integrity Regression Suite (Tests A–N)', () => {
  const hrToken = jwt.sign(
    {
      id: '11111111-1111-4111-8111-111111111101',
      email: 'hr@businz.com',
      role: 'HR Manager',
      employeeId: 'EMP-001',
      name: 'HR Admin',
      company_id: 'company-a',
    },
    env.JWT_SECRET,
    { expiresIn: '1h' }
  );

  const employeeToken = jwt.sign(
    {
      id: '22222222-2222-4222-8222-222222222202',
      email: 'arun.a@businz.com',
      role: 'Employee',
      employeeId: 'EMP-101',
      name: 'Arun Kumar',
      company_id: 'company-a',
    },
    env.JWT_SECRET,
    { expiresIn: '1h' }
  );

  // Full transactional in-memory PostgreSQL simulator (supports commit & true rollback on error)
  interface SimState {
    employees: Record<string, any>[];
    departments: Record<string, any>[];
    roles: Record<string, any>[];
    shifts: Record<string, any>[];
    shiftAssignments: Record<string, any>[];
    weeklyOffAssignments: Record<string, any>[];
    salaryStructures: Record<string, any>[];
    attendanceRecords: Record<string, any>[];
    leaveRequests: Record<string, any>[];
    payrollRecords: Record<string, any>[];
    auditLogs: Record<string, any>[];
    authAuditLogs: Record<string, any>[];
    refreshSessions: Record<string, any>[];
    companySettings: Record<string, any>[];
  }

  let db: SimState;
  let executedSql: string[];
  let injectFailOnPattern: RegExp | null;
  let empAPasswordHash: string;
  let empBPasswordHash: string;
  let uuidCounter: number;

  const nextUuid = () => {
    uuidCounter += 1;
    return `99999999-9999-4999-8999-${String(uuidCounter).padStart(12, '0')}`;
  };

  async function runRequest(method: string, reqPath: string, token?: string, body?: any) {
    const server = app.listen(0);
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    try {
      const res = await fetch(`http://127.0.0.1:${port}${reqPath}`, {
        method,
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      const json = await res.json().catch(() => ({}));
      return { status: res.status, body: json };
    } finally {
      server.close();
    }
  }

  function createSqlExecutor(state: SimState) {
    return async (rawSql: string, params: any[] = []) => {
      const norm = rawSql.replace(/\s+/g, ' ').trim();
      executedSql.push(norm);

      if (injectFailOnPattern && injectFailOnPattern.test(norm)) {
        throw Object.assign(new Error('Simulated mid-transaction PostgreSQL failure'), { code: '55000' });
      }

      // Health / identity queries
      if (norm.includes('current_database()')) {
        return {
          rows: [{
            ok: 1,
            live_database: 'businz_hrms',
            live_schema: 'public',
            live_port: 5432,
          }],
          rowCount: 1,
        };
      }

      if (norm.startsWith('SELECT pg_advisory_xact_lock') || norm.startsWith('SAVEPOINT') || norm.startsWith('RELEASE SAVEPOINT') || norm.startsWith('ROLLBACK TO SAVEPOINT')) {
        return { rows: [], rowCount: 0 };
      }

      // DDL / schema guard queries
      if (
        norm.startsWith('ALTER TABLE') ||
        norm.startsWith('CREATE TABLE') ||
        norm.startsWith('CREATE UNIQUE INDEX') ||
        norm.startsWith('CREATE INDEX') ||
        norm.startsWith('DROP INDEX') ||
        norm.startsWith('DO $$')
      ) {
        return { rows: [], rowCount: 0 };
      }

      // Deduplication queries in ensureProfileSyncSchema
      if (norm.startsWith('DELETE FROM public.shift_assignments') || norm.startsWith('DELETE FROM public.employee_weekly_off_assignments')) {
        return { rows: [], rowCount: 0 };
      }

      // Guard: NO physical DELETE on public.employees should EVER run!
      if (/DELETE\s+FROM\s+public\.employees/i.test(norm)) {
        throw new Error('FORBIDDEN_PHYSICAL_DELETE_ON_EMPLOYEES');
      }

      // Refresh sessions revoke (public.auth_refresh_tokens)
      if (norm.includes('UPDATE public.auth_refresh_tokens') || norm.includes('UPDATE auth_refresh_tokens')) {
        const targetUid = String(params[0] || '').toLowerCase();
        state.refreshSessions.forEach(s => {
          if (String(s.user_id).toLowerCase() === targetUid || String(s.employee_id || '').toLowerCase() === targetUid) {
            s.is_revoked = true;
          }
        });
        return { rows: [], rowCount: 1 };
      }

      // Roles lookup
      if (norm.includes('FROM public.roles')) {
        const key = String(params[0] || 'employee').toLowerCase();
        const exact = state.roles.find(r => r.key.toLowerCase() === key);
        const fallback = state.roles.find(r => r.key.toLowerCase() === 'employee');
        const chosen = exact || fallback;
        return { rows: chosen ? [chosen] : [], rowCount: chosen ? 1 : 0 };
      }

      // Departments lookup / insert
      if (norm.includes('SELECT id, name FROM public.departments')) {
        const q = String(params[0] || '').trim().toLowerCase();
        const found = state.departments.find(
          d => d.name.toLowerCase() === q || String(d.code || '').toLowerCase() === q
        );
        return { rows: found ? [{ id: found.id, name: found.name }] : [], rowCount: found ? 1 : 0 };
      }
      if (norm.startsWith('INSERT INTO public.departments')) {
        const created = { id: nextUuid(), name: params[0], code: params[1] };
        state.departments.push(created);
        return { rows: [{ id: created.id, name: created.name }], rowCount: 1 };
      }

      // Integrity summary aggregate query
      if (norm.includes('AS total_employees')) {
        const emps = state.employees;
        const active = emps.filter(e => e.status === 'Active').length;
        const inactive = emps.filter(e => e.status === 'Inactive' || e.status === 'Terminated' || e.account_status === 'DEACTIVATED').length;
        const onLeave = emps.filter(e => e.status === 'On Leave').length;
        const terminated = emps.filter(e => e.status === 'Terminated').length;
        const archived = emps.filter(e => Boolean(e.is_archived || e.profile_data?.isArchived)).length;
        return {
          rows: [{
            total_employees: emps.length,
            active_employees: active,
            inactive_employees: inactive,
            on_leave_employees: onLeave,
            terminated_employees: terminated,
            archived_employees: archived,
            orphaned_department_refs: 0,
            orphaned_manager_refs: 0,
            duplicate_employee_codes: 0,
            duplicate_emails: 0,
          }],
          rowCount: 1,
        };
      }

      // Duplicate email / code checks
      if (norm.includes('SELECT id, employee_id FROM public.employees WHERE LOWER(TRIM(email::text)) = LOWER($1)')) {
        const email = String(params[0] || '').trim().toLowerCase();
        const found = state.employees.find(e => String(e.email || '').trim().toLowerCase() === email);
        return { rows: found ? [{ id: found.id, employee_id: found.employee_id }] : [], rowCount: found ? 1 : 0 };
      }
      if (norm.includes('SELECT id, employee_id FROM public.employees WHERE LOWER(TRIM(email)) = LOWER($1) AND id <> $2::uuid')) {
        const email = String(params[0] || '').trim().toLowerCase();
        const excludeId = String(params[1] || '');
        const found = state.employees.find(
          e => String(e.email || '').trim().toLowerCase() === email && String(e.id) !== excludeId
        );
        return { rows: found ? [{ id: found.id, employee_id: found.employee_id }] : [], rowCount: found ? 1 : 0 };
      }
      if (norm.includes('SELECT id FROM public.employees WHERE LOWER(TRIM(employee_id)) = LOWER($1)')) {
        const code = String(params[0] || '').trim().toLowerCase();
        const found = state.employees.find(e => String(e.employee_id || '').trim().toLowerCase() === code);
        return { rows: found ? [{ id: found.id }] : [], rowCount: found ? 1 : 0 };
      }
      if (norm.startsWith('SELECT employee_id FROM public.employees')) {
        return { rows: state.employees.map(e => ({ employee_id: e.employee_id })), rowCount: state.employees.length };
      }
      if (norm.includes('SELECT id, first_name, last_name FROM public.employees WHERE id::text = $1 OR LOWER(employee_id) = LOWER($1)')) {
        const idOrCode = String(params[0] || '').trim().toLowerCase();
        const found = state.employees.find(
          e => String(e.id).toLowerCase() === idOrCode || String(e.employee_id).toLowerCase() === idOrCode
        );
        return {
          rows: found ? [{ id: found.id, first_name: found.first_name, last_name: found.last_name }] : [],
          rowCount: found ? 1 : 0,
        };
      }

      // INSERT INTO public.employees (atomic createEmployee)
      if (norm.startsWith('INSERT INTO public.employees (')) {
        const colMatch = norm.match(/INSERT INTO public\.employees \(([^)]+)\) VALUES/i);
        const cols = colMatch ? colMatch[1].split(',').map(c => c.trim()) : [];
        const newRow: Record<string, any> = {
          id: nextUuid(),
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          row_version: 1,
          is_archived: false,
          payroll_eligible: true,
        };
        cols.forEach((col, i) => {
          let val = params[i];
          if (col === 'profile_data' && typeof val === 'string') {
            try { val = JSON.parse(val); } catch { /* noop */ }
          }
          newRow[col] = val;
        });
        // Check uniqueness like PostgreSQL constraints
        if (state.employees.some(e => e.email.toLowerCase() === String(newRow.email).toLowerCase())) {
          throw Object.assign(new Error('duplicate key value violates unique constraint "employees_email_key"'), { code: '23505', constraint: 'employees_email_key' });
        }
        if (state.employees.some(e => e.employee_id.toLowerCase() === String(newRow.employee_id).toLowerCase())) {
          throw Object.assign(new Error('duplicate key value violates unique constraint "employees_employee_id_key"'), { code: '23505', constraint: 'employees_employee_id_key' });
        }
        const dept = state.departments.find(d => d.id === newRow.department_id);
        newRow.department_name = dept?.name || newRow.profile_data?.department || 'General';
        state.employees.push(newRow);
        return { rows: [{ ...newRow }], rowCount: 1 };
      }

      // SELECT ... FROM public.employees ... FOR UPDATE (strict row lookup)
      if (norm.includes('FROM public.employees') && norm.includes('FOR UPDATE')) {
        // Tenant-scoped lookups may also bind company_id; resolve the identifier param that matches an employee
        const candidates = params.map((p: any) => String(p || '').trim().toLowerCase()).filter(Boolean);
        const found = state.employees.find(
          e => candidates.includes(String(e.id).toLowerCase()) || candidates.includes(String(e.employee_id).toLowerCase())
        );
        if (!found) return { rows: [], rowCount: 0 };
        const dept = state.departments.find(d => d.id === found.department_id);
        return { rows: [{ ...found, department_name: dept?.name || found.department_name || 'General' }], rowCount: 1 };
      }

      // SELECT employees (single or list)
      if (norm.includes('FROM public.employees e') && norm.startsWith('SELECT')) {
        const attachDept = (e: Record<string, any>) => {
          const dept = state.departments.find(d => d.id === e.department_id);
          return { ...e, department_name: dept?.name || e.department_name || 'General' };
        };

        if (norm.includes('WHERE e.id = $1::uuid')) {
          const targetId = String(params[0]);
          const found = state.employees.find(e => String(e.id) === targetId);
          return { rows: found ? [attachDept(found)] : [], rowCount: found ? 1 : 0 };
        }
        if (norm.includes('WHERE LOWER(e.employee_id) = LOWER($1)')) {
          const targetCode = String(params[0]).toLowerCase();
          const found = state.employees.find(e => String(e.employee_id).toLowerCase() === targetCode);
          return { rows: found ? [attachDept(found)] : [], rowCount: found ? 1 : 0 };
        }
        if (norm.includes('WHERE LOWER(TRIM(e.email::text)) = LOWER($1)')) {
          const targetEmail = String(params[0]).toLowerCase();
          const found = state.employees.find(e => String(e.email).toLowerCase() === targetEmail);
          return { rows: found ? [attachDept(found)] : [], rowCount: found ? 1 : 0 };
        }
        // Directory list query
        let rows = state.employees.map(attachDept);
        if (norm.includes(`e.status = 'Active'`)) {
          rows = rows.filter(e => e.status === 'Active');
        }
        return { rows, rowCount: rows.length };
      }

      // UPDATE public.employees (supports profile sync, updateEmployee, deactivateEmployee)
      if (norm.startsWith('UPDATE public.employees SET')) {
        // Soft-deactivation main query
        if (norm.includes(`status = 'Inactive'`) && norm.includes(`account_status = 'DEACTIVATED'`)) {
          const targetId = String(params[0]);
          const nextProfileData = typeof params[1] === 'string' ? JSON.parse(params[1]) : params[1];
          const row = state.employees.find(e => String(e.id) === targetId);
          if (!row) return { rows: [], rowCount: 0 };
          row.status = 'Inactive';
          row.account_status = 'DEACTIVATED';
          row.payroll_eligible = false;
          row.profile_data = nextProfileData;
          row.row_version = (Number(row.row_version) || 1) + 1;
          row.updated_at = new Date().toISOString();
          return { rows: [{ ...row }], rowCount: 1 };
        }
        // Soft-deactivation extended columns (migration 041)
        if (norm.includes('SET is_archived = TRUE')) {
          const targetId = String(params[0]);
          const row = state.employees.find(e => String(e.id) === targetId);
          if (!row) return { rows: [], rowCount: 0 };
          row.is_archived = true;
          row.deactivated_at = new Date().toISOString();
          row.deactivated_by = params[1];
          return { rows: [{ ...row }], rowCount: 1 };
        }

        // Dynamic SET clause parser for both employeeProfileSyncService & employeeRepository.updateEmployee
        const whereMatch = norm.match(/WHERE\s+id\s*=\s*\$(\d+)(?:::uuid)?/i);
        if (whereMatch) {
          const idParamIdx = parseInt(whereMatch[1], 10) - 1;
          const targetId = String(params[idParamIdx]);
          const row = state.employees.find(e => String(e.id) === targetId);
          if (!row) return { rows: [], rowCount: 0 };

          const setSection = norm.slice('UPDATE public.employees SET '.length, norm.search(/\s+WHERE\s+/i));
          const assignments = setSection.split(/,\s*(?=[a-z_]+\s*=)/i);
          for (const assign of assignments) {
            const m = assign.trim().match(/^([a-z_]+)\s*=\s*(.+)$/i);
            if (!m) continue;
            const col = m[1].trim();
            const expr = m[2].trim();
            if (col === 'updated_at') {
              row.updated_at = new Date().toISOString();
            } else if (col === 'row_version' && expr.includes('COALESCE(row_version')) {
              row.row_version = (Number(row.row_version) || 1) + 1;
            } else {
              const coalesceMatch = expr.match(/^COALESCE\(\$(\d+)(?:::[\w\[\]]+)?\s*,/i);
              const directMatch = expr.match(/^\$(\d+)/);
              if (coalesceMatch) {
                const val = params[parseInt(coalesceMatch[1], 10) - 1];
                if (val !== null && val !== undefined) {
                  row[col] = val;
                }
              } else if (directMatch) {
                let val = params[parseInt(directMatch[1], 10) - 1];
                if (col === 'profile_data' && typeof val === 'string') {
                  try { val = JSON.parse(val); } catch { /* noop */ }
                }
                row[col] = val;
              }
            }
          }
          const dept = state.departments.find(d => d.id === row.department_id);
          row.department_name = dept?.name || row.department_name || 'General';
          return { rows: [{ ...row }], rowCount: 1 };
        }
      }

      // Shifts lookup
      if (norm.includes('FROM public.shifts')) {
        const needle = String(params[0] || '').trim().toLowerCase();
        const found = state.shifts.find(
          s => s.id.toLowerCase() === needle || s.shift_name.toLowerCase() === needle
        );
        return { rows: found ? [found] : [], rowCount: found ? 1 : 0 };
      }

      // Shift assignments
      if (norm.includes('public.shift_assignments')) {
        if (norm.startsWith('INSERT INTO public.shift_assignments')) {
          state.shiftAssignments.push({
            id: nextUuid(),
            company_id: params[0],
            employee_id: params[1],
            shift_id: params[2],
            effective_from: params[3],
            effective_to: null,
          });
          return { rows: [{ id: state.shiftAssignments[state.shiftAssignments.length - 1].id }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      }

      // Weekly off assignments
      if (norm.includes('public.employee_weekly_off_assignments')) {
        if (norm.startsWith('INSERT INTO public.employee_weekly_off_assignments')) {
          state.weeklyOffAssignments.push({
            id: nextUuid(),
            employee_id: params[1],
            weekly_off_pattern: params[2],
            effective_from: params[3],
          });
        }
        return { rows: [], rowCount: 0 };
      }

      // Salary structures
      if (norm.includes('public.salary_structures')) {
        if (norm.startsWith('INSERT INTO public.salary_structures')) {
          const rec = {
            id: nextUuid(),
            employee_id: params[0],
            monthly_salary: params[1],
            basic_percentage: params[2],
            da_percentage: params[3],
            conveyance_percentage: params[4],
            hra_percentage: params[5],
            effective_from: params[6],
            is_active: true,
          };
          state.salaryStructures.push(rec);
          return { rows: [{ id: rec.id }], rowCount: 1 };
        }
        if (norm.startsWith('SELECT * FROM public.salary_structures')) {
          const empId = String(params[0]);
          const found = state.salaryStructures.filter(s => s.employee_id === empId && s.is_active);
          return { rows: found.slice(-1), rowCount: found.length ? 1 : 0 };
        }
        return { rows: [], rowCount: 0 };
      }

      // Attendance & Payroll updates on shift/salary sync
      if (norm.includes('public.attendance_records') || norm.includes('public.payroll_records') || norm.includes('public.employee_documents')) {
        return { rows: [], rowCount: 0 };
      }

      // company_settings
      if (norm.includes('public.company_settings')) {
        if (norm.startsWith('SELECT setting_val') || norm.startsWith('SELECT setting_value')) {
          const rec = state.companySettings.find(s => s.setting_key === 'employee_profiles_data');
          return { rows: rec ? [{ setting_val: rec.setting_value, setting_value: rec.setting_value }] : [], rowCount: rec ? 1 : 0 };
        }
        if (norm.startsWith('UPDATE public.company_settings')) {
          const val = typeof params[0] === 'string' ? JSON.parse(params[0]) : params[0];
          const existing = state.companySettings.find(s => s.setting_key === 'employee_profiles_data');
          if (existing) existing.setting_value = val;
          else state.companySettings.push({ setting_key: 'employee_profiles_data', setting_value: val });
          return { rows: [], rowCount: 1 };
        }
        if (norm.startsWith('INSERT INTO public.company_settings')) {
          const key = params[0] || 'employee_profiles_data';
          const val = typeof params[1] === 'string' ? JSON.parse(params[1]) : params[1];
          const existing = state.companySettings.find(s => s.setting_key === key);
          if (existing) existing.setting_value = val;
          else state.companySettings.push({ setting_key: key, setting_value: val });
          return { rows: [], rowCount: 1 };
        }
      }

      // employee_profile_audit_logs (parse column list & VALUES expressions dynamically)
      if (norm.includes('public.employee_profile_audit_logs')) {
        if (norm.startsWith('INSERT INTO public.employee_profile_audit_logs')) {
          const colMatch = norm.match(/INSERT INTO public\.employee_profile_audit_logs \(([^)]+)\) VALUES \(([^)]+)\)/i);
          const rec: Record<string, any> = {
            id: nextUuid(),
            created_at: new Date().toISOString(),
          };
          if (colMatch) {
            const cols = colMatch[1].split(',').map(c => c.trim());
            const vals = colMatch[2].split(',').map(v => v.trim());
            cols.forEach((col, i) => {
              const expr = vals[i] || '';
              if (/^NULL$/i.test(expr)) {
                rec[col] = null;
              } else if (/^'[^']*'$/.test(expr)) {
                rec[col] = expr.slice(1, -1);
              } else {
                const pMatch = expr.match(/^\$(\d+)/);
                if (pMatch) {
                  let val = params[parseInt(pMatch[1], 10) - 1];
                  if (typeof val === 'string' && (col === 'old_values' || col === 'new_values' || col === 'effective_dates')) {
                    try { val = JSON.parse(val); } catch { /* noop */ }
                  }
                  rec[col] = val;
                }
              }
            });
          }
          state.auditLogs.push(rec);
          return { rows: [{ id: rec.id }], rowCount: 1 };
        }
        if (norm.startsWith('SELECT')) {
          const empId = String(params[0] || '');
          const empCode = String(params[1] || '').toLowerCase();
          const rows = state.auditLogs
            .filter(l => (empId && String(l.employee_id) === empId) || (empCode && String(l.employee_code || '').toLowerCase() === empCode))
            .slice()
            .reverse();
          return { rows, rowCount: rows.length };
        }
      }

      // auth_audit_logs
      if (norm.includes('public.auth_audit_logs')) {
        if (norm.startsWith('SELECT')) {
          const empCode = String(params[0] || '').toLowerCase();
          const email = String(params[1] || '').toLowerCase();
          const rows = state.authAuditLogs.filter(
            l => String(l.target_employee_id || '').toLowerCase() === empCode || String(l.target_employee_id || '').toLowerCase() === email
          );
          return { rows, rowCount: rows.length };
        }
        return { rows: [], rowCount: 0 };
      }

      return { rows: [], rowCount: 0 };
    };
  }

  beforeEach(async () => {
    vi.restoreAllMocks();
    memoryCache.clear();
    resetProfileSyncSchemaCache();
    executedSql = [];
    injectFailOnPattern = null;
    uuidCounter = 100;

    empAPasswordHash = await bcrypt.hash('SecureUser@2026!', 10);
    empBPasswordHash = await bcrypt.hash('OtherUser@2026!', 10);

    db = {
      departments: [
        { id: 'dddddddd-0000-4000-8000-000000000001', name: 'Engineering', code: 'ENG' },
        { id: 'dddddddd-0000-4000-8000-000000000002', name: 'Operations', code: 'OPS' },
        { id: 'dddddddd-0000-4000-8000-000000000003', name: 'Sales', code: 'SLS' },
      ],
      roles: [
        { id: '965e3410-4ab8-4930-9740-89aa34216ac3', key: 'employee' },
        { id: '42a8b0c3-22e5-40a0-bf78-2dd14475c6d6', key: 'ceo' },
        { id: '77777777-0000-4000-8000-000000000001', key: 'hr_manager' },
      ],
      shifts: [
        { id: '55555555-0000-4000-8000-000000000001', company_id: 'company-a', shift_name: 'General Shift', start_time: '09:30:00', end_time: '18:30:00', grace_period_mins: 15 },
        { id: '55555555-0000-4000-8000-000000000002', company_id: 'company-a', shift_name: 'Night Shift', start_time: '21:00:00', end_time: '06:00:00', grace_period_mins: 15 },
      ],
      employees: [
        {
          id: '22222222-2222-4222-8222-222222222202',
          company_id: 'company-a',
          employee_id: 'EMP-101',
          first_name: 'Arun',
          last_name: 'Kumar',
          email: 'arun.a@businz.com',
          phone: '9876543210',
          dob: '1994-06-15',
          gender: 'Male',
          address: 'No 12, Anna Nagar, Chennai - 600040',
          address_line1: 'No 12, Anna Nagar',
          city: 'Chennai',
          state: 'Tamil Nadu',
          country: 'India',
          pincode: '600040',
          department_id: 'dddddddd-0000-4000-8000-000000000001',
          department_name: 'Engineering',
          designation: 'Software Engineer',
          reporting_manager_id: '11111111-1111-4111-8111-111111111101',
          reporting_manager_name: 'HR Admin',
          joining_date: '2024-04-01',
          employment_type: 'Full-Time',
          status: 'Active',
          account_status: 'ACTIVE',
          payroll_eligible: true,
          is_archived: false,
          basic_salary: 24000,
          allowances_hra: 12000,
          allowances_transport: 2000,
          bank_name: 'HDFC Bank',
          account_number: '112233445566',
          ifsc_code: 'HDFC0001234',
          pan_number: 'ABCDE1234F',
          uan_number: '100200300401',
          work_shift: 'General Shift',
          attendance_method: 'Face Scan',
          gps_allowed: true,
          password: empAPasswordHash,
          must_change_password: false,
          row_version: 1,
          profile_data: {
            firstName: 'Arun',
            lastName: 'Kumar',
            department: 'Engineering',
            designation: 'Software Engineer',
            workShift: 'General Shift',
            tokenVersion: 1,
            bankDetails: { bankName: 'HDFC Bank', accountNumber: '112233445566', ifscCode: 'HDFC0001234' },
            salaryDetails: { monthlyCtc: 60000, basicSalary: 24000, panNumber: 'ABCDE1234F', uanNumber: '100200300401' },
            educationalDetails: { highestQualification: 'B.E / B.Tech', degreeName: 'B.E CSE', university: 'Anna University' },
          },
        },
        {
          id: '33333333-3333-4333-8333-333333333303',
          company_id: 'company-a',
          employee_id: 'EMP-102',
          first_name: 'Divya',
          last_name: 'Menon',
          email: 'divya.b@businz.com',
          phone: '9123456789',
          dob: '1993-02-20',
          gender: 'Female',
          address: '45 T Nagar, Chennai - 600017',
          address_line1: '45 T Nagar',
          city: 'Chennai',
          state: 'Tamil Nadu',
          country: 'India',
          pincode: '600017',
          department_id: 'dddddddd-0000-4000-8000-000000000002',
          department_name: 'Operations',
          designation: 'Operations Lead',
          reporting_manager_id: '11111111-1111-4111-8111-111111111101',
          reporting_manager_name: 'HR Admin',
          joining_date: '2023-08-10',
          employment_type: 'Full-Time',
          status: 'On Leave',
          account_status: 'ACTIVE',
          payroll_eligible: true,
          is_archived: false,
          basic_salary: 30000,
          allowances_hra: 15000,
          allowances_transport: 2500,
          bank_name: 'ICICI Bank',
          account_number: '998877665544',
          ifsc_code: 'ICIC0004321',
          pan_number: 'FGHIJ5678K',
          uan_number: '100200300402',
          work_shift: 'General Shift',
          attendance_method: 'Face Scan',
          gps_allowed: true,
          password: empBPasswordHash,
          must_change_password: false,
          row_version: 1,
          profile_data: {
            firstName: 'Divya',
            lastName: 'Menon',
            department: 'Operations',
            designation: 'Operations Lead',
            workShift: 'General Shift',
            tokenVersion: 1,
          },
        },
        {
          id: '44444444-4444-4444-8444-444444444404',
          company_id: 'company-a',
          employee_id: 'EMP-103',
          first_name: 'Suresh',
          last_name: 'Former',
          email: 'suresh.inactive@businz.com',
          phone: '9000011111',
          department_id: 'dddddddd-0000-4000-8000-000000000003',
          department_name: 'Sales',
          designation: 'Sales Executive',
          joining_date: '2022-01-10',
          employment_type: 'Full-Time',
          status: 'Inactive',
          account_status: 'DEACTIVATED',
          payroll_eligible: false,
          is_archived: true,
          basic_salary: 18000,
          password: empBPasswordHash,
          must_change_password: false,
          row_version: 1,
          profile_data: {
            firstName: 'Suresh',
            lastName: 'Former',
            department: 'Sales',
            designation: 'Sales Executive',
            tokenVersion: 2,
          },
        },
      ],
      shiftAssignments: [
        { id: 'sa-101', company_id: 'company-a', employee_id: '22222222-2222-4222-8222-222222222202', shift_id: '55555555-0000-4000-8000-000000000001', effective_from: '2026-01-01', effective_to: null },
      ],
      weeklyOffAssignments: [],
      salaryStructures: [],
      attendanceRecords: [
        { id: 'att-101', employee_id: '22222222-2222-4222-8222-222222222202', attendance_date: '2026-11-28', status: 'Present' },
      ],
      leaveRequests: [
        { id: 'lv-101', employee_id: '22222222-2222-4222-8222-222222222202', status: 'Approved' },
      ],
      payrollRecords: [
        { id: 'pay-101', employee_id: '22222222-2222-4222-8222-222222222202', status: 'PAID', net_salary: 54000 },
      ],
      auditLogs: [],
      authAuditLogs: [],
      refreshSessions: [
        { id: 'sess-101', user_id: '22222222-2222-4222-8222-222222222202', employee_id: 'EMP-101', is_revoked: false },
      ],
      companySettings: [
        { setting_key: 'employee_profiles_data', setting_value: {} },
      ],
    };

    vi.spyOn(dbModule, 'query').mockImplementation((sql: string, params?: any[]) => createSqlExecutor(db)(sql, params));
    vi.spyOn(dbModule.databasePool, 'query').mockImplementation((sql: any, params?: any) => createSqlExecutor(db)(String(sql), params) as any);
    vi.spyOn(dbModule, 'withTransaction').mockImplementation(async (fn: any) => {
      // Deep-clone state to simulate real PostgreSQL ACID ROLLBACK on error!
      const txState: SimState = JSON.parse(JSON.stringify(db));
      const txClient: any = {
        query: (sql: string, params?: any[]) => createSqlExecutor(txState)(sql, params),
      };
      const result = await fn(txClient);
      // Commit only if callback resolves cleanly
      db = txState;
      return result;
    });
    vi.spyOn(auditRepository, 'recordLog').mockResolvedValue({
      id: 'auth-log-1',
      action: 'EMPLOYEE_LOGIN_CREATED',
      targetEmployeeId: 'EMP-104',
      performedBy: 'hr@businz.com',
      timestamp: new Date().toISOString(),
    });
    vi.spyOn(authRepository, 'updateEmailStatus').mockResolvedValue();
  });

  // ============================================================================
  // TEST A — Employee Creation & Persistence Across Cache Clear / Restart
  // ============================================================================
  it('Test A: creates employee atomically in PostgreSQL and persists accurately after cache clear / reload', async () => {
    const createRes = await runRequest('POST', '/api/v1/employees', hrToken, {
      employeeId: 'EMP-104',
      firstName: 'Kavya',
      lastName: 'Nair',
      email: 'kavya.nair@businz.com',
      phone: '9840123456',
      department: 'Engineering',
      designation: 'QA Architect',
      joiningDate: '2026-11-01',
      employmentType: 'Permanent',
      basicSalary: 28000,
      grossSalary: 70000,
      workShift: 'General Shift',
      addressLine1: '18 Velachery Main Rd',
      city: 'Chennai',
      state: 'Tamil Nadu',
      pincode: '600042',
    });

    expect(createRes.status).toBe(201);
    expect(createRes.body.success).toBe(true);
    expect(createRes.body.data.employeeId).toBe('EMP-104');
    expect(createRes.body.data.firstName).toBe('Kavya');
    expect(createRes.body.data.designation).toBe('QA Architect');
    assertNoSecretsInPayload(createRes.body);

    // Confirm bcrypt hash persisted in DB (never plaintext) and CREATE audit log written
    const savedRow = db.employees.find(e => e.employee_id === 'EMP-104');
    expect(savedRow).toBeDefined();
    expect(savedRow?.password).toMatch(/^\$2[aby]\$12\$/);
    expect(savedRow?.profile_data?.portalPassword).toBeUndefined();
    expect(db.auditLogs.some(l => l.employee_code === 'EMP-104' && l.action === 'CREATE')).toBe(true);

    // Simulate full backend restart / reload by clearing all memory caches
    memoryCache.clear();

    const listRes = await runRequest('GET', '/api/v1/employees', hrToken);
    expect(listRes.status).toBe(200);
    const fetched = listRes.body.data.find((e: any) => e.employeeId === 'EMP-104');
    expect(fetched).toBeDefined();
    expect(fetched.email).toBe('kavya.nair@businz.com');
    expect(fetched.designation).toBe('QA Architect');
    expect(fetched.city).toBe('Chennai');
    assertNoSecretsInPayload(listRes.body);
  });

  // ============================================================================
  // TEST B — Cross-Employee Isolation (Editing Employee A NEVER Mutates Employee B)
  // ============================================================================
  it('Test B: editing Employee A leaves Employee B completely untouched across columns and JSONB', async () => {
    const empBBefore = JSON.stringify(db.employees.find(e => e.employee_id === 'EMP-102'));

    const syncRes = await runRequest('PUT', '/api/v1/employees/EMP-101/profile-sync', hrToken, {
      expectedVersion: 1,
      changedFields: ['designation', 'phone', 'department', 'address'],
      designation: 'Principal Engineer',
      phone: '9888877777',
      department: 'Operations',
      currentAddress: {
        line1: '99 OMR Road',
        city: 'Chennai',
        state: 'Tamil Nadu',
        country: 'India',
        pincode: '600097',
      },
    });

    expect(syncRes.status).toBe(200);
    expect(syncRes.body.data.designation).toBe('Principal Engineer');
    expect(syncRes.body.data.phone).toBe('9888877777');

    // Employee B MUST be 100% byte-for-byte identical
    const empBAfter = JSON.stringify(db.employees.find(e => e.employee_id === 'EMP-102'));
    expect(empBAfter).toBe(empBBefore);

    // Data gateway bulk/unsafe mutations on employees MUST be rejected
    const putGateway = await runRequest('POST', '/api/v1/data-gateway/proxy', hrToken, {
      method: 'PUT',
      path: '/employees',
      body: { designation: 'Corrupted' },
    });
    expect(putGateway.status).toBe(403);
    const delGateway = await runRequest('POST', '/api/v1/data-gateway/proxy', hrToken, {
      method: 'DELETE',
      path: '/employees?id=eq.22222222-2222-4222-8222-222222222202',
    });
    expect(delGateway.status).toBe(403);
    const unsafePatchGateway = await runRequest('POST', '/api/v1/data-gateway/proxy', hrToken, {
      method: 'PATCH',
      path: '/employees',
      body: { designation: 'MassOverwrite' },
    });
    expect(unsafePatchGateway.status).toBe(400);
  });

  // ============================================================================
  // TEST C — Password Stability Across Unrelated Profile Edits + Bcrypt Login Check
  // ============================================================================
  it('Test C: unrelated profile edits (even with rogue portalPassword/password fields) NEVER change employee password hash', async () => {
    const originalHash = db.employees.find(e => e.employee_id === 'EMP-101')!.password;

    const edits = [
      { changedFields: ['address'], currentAddress: { line1: '101 Adyar', city: 'Chennai', state: 'Tamil Nadu', country: 'India', pincode: '600020' }, portalPassword: 'Password@123' },
      { changedFields: ['department'], department: 'Operations', password: 'HijackedPassword@999' },
      { changedFields: ['designation'], designation: 'Tech Lead', portalPassword: 'AutofillPassword@123' },
      { changedFields: ['workShift'], workShift: 'Night Shift' },
      { changedFields: ['reportingManagerId'], reportingManagerId: '33333333-3333-4333-8333-333333333303', reportingManagerName: 'Divya Menon' },
    ];

    let version = 1;
    for (const payload of edits) {
      const res = await runRequest('PUT', '/api/v1/employees/EMP-101/profile-sync', hrToken, {
        expectedVersion: version,
        ...payload,
      });
      expect(res.status).toBe(200);
      version = res.body.data.rowVersion;

      const row = db.employees.find(e => e.employee_id === 'EMP-101')!;
      expect(row.password).toBe(originalHash);
      expect(row.profile_data?.portalPassword).toBeUndefined();
      expect(row.profile_data?.password).toBeUndefined();
      assertNoSecretsInPayload(res.body);
    }

    // Verify original password still passes bcrypt verification & rogue password fails
    const finalRow = db.employees.find(e => e.employee_id === 'EMP-101')!;
    expect(await bcrypt.compare('SecureUser@2026!', finalRow.password)).toBe(true);
    expect(await bcrypt.compare('Password@123', finalRow.password)).toBe(false);
    expect(await bcrypt.compare('AutofillPassword@123', finalRow.password)).toBe(false);

    // Verify authRepository.verifyPassword rejects plaintext backdoor even if passed
    expect(await authRepository.verifyPassword('SecureUser@2026!', finalRow.password, false, ['Password@123'])).toBe(true);
    expect(await authRepository.verifyPassword('Password@123', finalRow.password, false, ['Password@123'])).toBe(false);
  });

  // ============================================================================
  // TEST D — Partial Update Preservation
  // ============================================================================
  it('Test D: partial phone-only update preserves address, bank, salary, education, PAN, UAN, and manager', async () => {
    const res = await runRequest('PUT', '/api/v1/employees/EMP-101/profile-sync', hrToken, {
      expectedVersion: 1,
      changedFields: ['phone'],
      phone: '9777766666',
    });
    expect(res.status).toBe(200);

    const row = db.employees.find(e => e.employee_id === 'EMP-101')!;
    expect(row.phone).toBe('9777766666');
    expect(row.bank_name).toBe('HDFC Bank');
    expect(row.account_number).toBe('112233445566');
    expect(row.ifsc_code).toBe('HDFC0001234');
    expect(row.pan_number).toBe('ABCDE1234F');
    expect(row.uan_number).toBe('100200300401');
    expect(row.address_line1).toBe('No 12, Anna Nagar');
    expect(row.basic_salary).toBe(24000);
    expect(row.reporting_manager_id).toBe('11111111-1111-4111-8111-111111111101');
    expect(row.profile_data.educationalDetails.university).toBe('Anna University');
  });

  // ============================================================================
  // TEST E — Concurrent Edit Conflict Detection & Non-Overlapping Merge
  // ============================================================================
  it('Test E: safely merges non-overlapping concurrent edits and returns 409 STALE_EMPLOYEE_VERSION on conflicting field edits', async () => {
    // Admin 1 updates phone (version 1 -> 2)
    const admin1 = await runRequest('PUT', '/api/v1/employees/EMP-101/profile-sync', hrToken, {
      employee: { phone: '9666655555' },
      options: {
        expectedVersion: 1,
        changedFields: ['phone'],
        baseValues: { phone: '9876543210' },
      },
    });
    expect(admin1.status).toBe(200);
    expect(admin1.body.data.rowVersion).toBe(2);

    // Admin 2 updates non-overlapping field (designation) using stale version 1 -> merges cleanly (2 -> 3)
    const admin2 = await runRequest('PUT', '/api/v1/employees/EMP-101/profile-sync', hrToken, {
      employee: { designation: 'Senior Software Engineer' },
      options: {
        expectedVersion: 1,
        changedFields: ['designation'],
        baseValues: { designation: 'Software Engineer' },
      },
    });
    expect(admin2.status).toBe(200);
    expect(admin2.body.data.rowVersion).toBe(3);
    expect(admin2.body.data.phone).toBe('9666655555');
    expect(admin2.body.data.designation).toBe('Senior Software Engineer');

    // Admin 3 updates SAME field (phone) using stale version 1 -> 409 conflict with latest server snapshot (no secrets)
    const admin3 = await runRequest('PUT', '/api/v1/employees/EMP-101/profile-sync', hrToken, {
      employee: { phone: '9555544444' },
      options: {
        expectedVersion: 1,
        changedFields: ['phone'],
        baseValues: { phone: '9876543210' },
      },
    });
    expect(admin3.status).toBe(409);
    expect(admin3.body.error.code).toBe('STALE_EMPLOYEE_VERSION');
    expect(admin3.body.error.currentVersion).toBe(3);
    expect(admin3.body.error.conflictingFields.some((c: any) => c.field === 'phone')).toBe(true);
    assertNoSecretsInPayload(admin3.body);
  });

  // ============================================================================
  // TEST F — Duplicate Employee Code (Including Inactive) & Duplicate Email Protection
  // ============================================================================
  it('Test F: rejects duplicate employee code (even inactive/archived codes) and duplicate email with 409 without corruption', async () => {
    const countBefore = db.employees.length;

    // Duplicate code of an INACTIVE employee (EMP-103) must NEVER be reused!
    const dupCodeRes = await runRequest('POST', '/api/v1/employees', hrToken, {
      employeeId: 'EMP-103',
      firstName: 'Reuse',
      lastName: 'Attempt',
      email: 'unique.reuse@businz.com',
      department: 'Sales',
      designation: 'Executive',
    });
    expect(dupCodeRes.status).toBe(409);
    expect(dupCodeRes.body.error.code).toBe('DUPLICATE_EMPLOYEE_CODE');

    // Duplicate email (case-insensitive)
    const dupEmailRes = await runRequest('POST', '/api/v1/employees', hrToken, {
      employeeId: 'EMP-109',
      firstName: 'Dup',
      lastName: 'Email',
      email: 'ARUN.A@BUSINZ.COM',
      department: 'Engineering',
      designation: 'Engineer',
    });
    expect(dupEmailRes.status).toBe(409);
    expect(dupEmailRes.body.error.code).toBe('DUPLICATE_EMAIL');

    expect(db.employees.length).toBe(countBefore);
  });

  // ============================================================================
  // TEST G — Transaction Rollback on Mid-Save Failure
  // ============================================================================
  it('Test G: rolls back full transaction on mid-save failure leaving zero partial records or corrupted columns', async () => {
    const beforeEmployeesSnapshot = JSON.stringify(db.employees);
    const beforeDeptCount = db.departments.length;

    // 1. Mid-create failure after auto-creating a new department -> BOTH department & employee insert must roll back
    injectFailOnPattern = /INSERT INTO public\.employees/i;
    const failedCreate = await runRequest('POST', '/api/v1/employees', hrToken, {
      employeeId: 'EMP-105',
      firstName: 'Rollback',
      lastName: 'Tester',
      email: 'rollback.test@businz.com',
      department: 'BrandNewRollbackDept',
      designation: 'Tester',
    });
    expect(failedCreate.status).toBeGreaterThanOrEqual(500);
    expect(db.employees.find(e => e.employee_id === 'EMP-105')).toBeUndefined();
    expect(db.departments.length).toBe(beforeDeptCount);
    expect(JSON.stringify(db.employees)).toBe(beforeEmployeesSnapshot);

    // 2. Mid-update failure on audit log insert during profile-sync -> employee column update must roll back
    injectFailOnPattern = /INSERT INTO public\.employee_profile_audit_logs/i;
    const failedUpdate = await runRequest('PUT', '/api/v1/employees/EMP-101/profile-sync', hrToken, {
      expectedVersion: 1,
      changedFields: ['designation'],
      designation: 'ShouldRollBack',
    });
    expect(failedUpdate.status).toBeGreaterThanOrEqual(500);
    expect(db.employees.find(e => e.employee_id === 'EMP-101')!.designation).toBe('Software Engineer');
    expect(JSON.stringify(db.employees)).toBe(beforeEmployeesSnapshot);
  });

  // ============================================================================
  // TEST H — Directory List Query, Status Filters (Active / On Leave / Inactive) & Full-Name Search
  // ============================================================================
  it('Test H: lists ALL employee statuses by default (no disappearing Inactive/On Leave records) and filters accurately', async () => {
    const allRes = await runRequest('GET', '/api/v1/employees', hrToken);
    expect(allRes.status).toBe(200);
    const codes = allRes.body.data.map((e: any) => e.employeeId).sort();
    expect(codes).toEqual(['EMP-101', 'EMP-102', 'EMP-103']);

    const inactiveRes = await runRequest('GET', '/api/v1/employees?status=Inactive', hrToken);
    expect(inactiveRes.status).toBe(200);
    expect(inactiveRes.body.data.map((e: any) => e.employeeId)).toEqual(['EMP-103']);

    const onLeaveRes = await runRequest('GET', '/api/v1/employees?status=On%20Leave', hrToken);
    expect(onLeaveRes.status).toBe(200);
    expect(onLeaveRes.body.data.map((e: any) => e.employeeId)).toEqual(['EMP-102']);

    const activeOnlyRes = await runRequest('GET', '/api/v1/employees?includeInactive=false', hrToken);
    expect(activeOnlyRes.status).toBe(200);
    expect(activeOnlyRes.body.data.map((e: any) => e.employeeId)).toEqual(['EMP-101']);

    const fullNameSearch = await runRequest('GET', '/api/v1/employees?search=Arun%20Kumar', hrToken);
    expect(fullNameSearch.status).toBe(200);
    expect(fullNameSearch.body.data.map((e: any) => e.employeeId)).toEqual(['EMP-101']);
  });

  // ============================================================================
  // TEST I — Cache Invalidation & Fail-Closed Protection Against Stale Overwrites
  // ============================================================================
  it('Test I: immediately invalidates employee caches on update so stale cache never overwrites fresh edits', async () => {
    // Prime cache
    const initial = await runRequest('GET', '/api/v1/employees', hrToken);
    expect(initial.body.data.find((e: any) => e.employeeId === 'EMP-101').designation).toBe('Software Engineer');

    // Update via API
    const updateRes = await runRequest('PUT', '/api/v1/employees/EMP-101/profile-sync', hrToken, {
      expectedVersion: 1,
      changedFields: ['designation'],
      designation: 'Staff Engineer',
    });
    expect(updateRes.status).toBe(200);

    // Immediate subsequent list read MUST reflect fresh DB state without waiting for 30s TTL
    const refreshed = await runRequest('GET', '/api/v1/employees', hrToken);
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.data.find((e: any) => e.employeeId === 'EMP-101').designation).toBe('Staff Engineer');
  });

  // ============================================================================
  // TEST J — Migration 041 Additive Safety & Destructive Script Refusal Guards
  // ============================================================================
  it('Test J: migration 041 is strictly additive/non-destructive and dangerous scripts refuse unguarded execution', () => {
    const migPath = path.resolve(process.cwd(), 'migrations/041_employee_directory_permanent_integrity.sql');
    const sql = fs.readFileSync(migPath, 'utf-8');
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.schema_migrations/i);
    expect(sql).toMatch(/ALTER TABLE public\.employees/i);
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS is_archived/i);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.employee_profile_audit_logs/i);
    expect(sql).toMatch(/trg_employee_profile_audit_logs_immutable/i);
    expect(sql).toMatch(/CREATE OR REPLACE VIEW public\.v_employee_directory_integrity/i);
    // Strictly zero destructive statements
    expect(sql).not.toMatch(/DROP\s+TABLE/i);
    expect(sql).not.toMatch(/TRUNCATE\s+/i);
    expect(sql).not.toMatch(/DELETE\s+FROM\s+public\.employees/i);

    // Verify cleanMockData.mjs refuses execution without explicit override
    const cleanScript = path.resolve(process.cwd(), 'scripts/cleanMockData.mjs');
    let cleanExitedNonZero = false;
    try {
      execFileSync(process.execPath, [cleanScript], { stdio: 'pipe', env: { ...process.env, CONFIRM_DESTRUCTIVE_MOCK_CLEANUP: '' } });
    } catch (err: any) {
      cleanExitedNonZero = err.status !== 0;
      expect(String(err.stderr || err.stdout)).toMatch(/ABORTED|REFUSED/i);
    }
    expect(cleanExitedNonZero).toBe(true);

    // Verify runMigration.mjs refuses execution without explicit override
    const runMigScript = path.resolve(process.cwd(), 'scripts/runMigration.mjs');
    let migExitedNonZero = false;
    try {
      execFileSync(process.execPath, [runMigScript], { stdio: 'pipe', env: { ...process.env, ALLOW_SCHEMA_BOOTSTRAP: '' } });
    } catch (err: any) {
      migExitedNonZero = err.status !== 0;
      expect(String(err.stderr || err.stdout)).toMatch(/ABORTED|REFUSED/i);
    }
    expect(migExitedNonZero).toBe(true);
  });

  // ============================================================================
  // TEST K — Zero Password / Secret Exposure Across All Employee Endpoints & Audit Redaction
  // ============================================================================
  it('Test K: zero passwords, portalPassword, or bcrypt hashes leak on list, detail, create, update, or audit history APIs', async () => {
    const listRes = await runRequest('GET', '/api/v1/employees', hrToken);
    assertNoSecretsInPayload(listRes.body);

    const detailRes = await runRequest('GET', '/api/v1/employees/EMP-101', hrToken);
    expect(detailRes.status).toBe(200);
    assertNoSecretsInPayload(detailRes.body);

    const updateRes = await runRequest('PUT', '/api/v1/employees/EMP-101', hrToken, {
      designation: 'Senior Developer',
      portalPassword: 'ShouldNeverAppear@123',
      password: 'ShouldNeverAppear@456',
    });
    expect(updateRes.status).toBe(200);
    assertNoSecretsInPayload(updateRes.body);

    const auditRes = await runRequest('GET', '/api/v1/employees/EMP-101/audit-history', hrToken);
    expect(auditRes.status).toBe(200);
    assertNoSecretsInPayload(auditRes.body);

    // Check auditRepository redaction directly
    const realRecordLog = Object.getPrototypeOf(auditRepository).recordLog;
    vi.restoreAllMocks();
    const persistedLog = await realRecordLog.call(auditRepository, 'PASSWORD_CHANGED', 'EMP-101', 'hr@businz.com', {
      portalPassword: 'LeakedValue1!',
      panNumber: 'ABCDE1234F',
      uanNumber: '100200300401',
      accountNumber: '112233445566',
      safeField: 'allowed',
    });
    expect(persistedLog.metadata?.portalPassword).toBeUndefined();
    expect(persistedLog.metadata?.panNumber).toBeUndefined();
    expect(persistedLog.metadata?.uanNumber).toBeUndefined();
    expect(persistedLog.metadata?.accountNumber).toBeUndefined();
    expect(persistedLog.metadata?.safeField).toBe('allowed');
  });

  // ============================================================================
  // TEST L — Single Authoritative Database Connection & Non-Secret DB Identity
  // ============================================================================
  it('Test L: exposes non-secret database identity and live DB health with zero leaked credentials', async () => {
    const identity = dbModule.getNonSecretDatabaseIdentity();
    expect(identity.applicationName).toBe('businz-hrms-backend');
    expect(identity.database).toBeTruthy();
    expect(identity.schema).toBe('public');
    expect(identity.host).toBeTruthy();
    expect(typeof identity.port).toBe('number');
    expect(JSON.stringify(identity)).not.toContain('postgres://');
    expect(JSON.stringify(identity)).not.toContain('postgresql://');

    const health = await checkDatabaseHealth();
    expect(health.postgres.connected).toBe(true);
    expect(health.identity.liveDatabase).toBe('businz_hrms');
    expect(health.identity.liveSchema).toBe('public');
    expect(health.identity.applicationName).toBe('businz-hrms-backend');
  });

  // ============================================================================
  // TEST M — Soft-Deactivation Preserves Linked Modules + Admin-Only Audit History & Integrity Summary
  // ============================================================================
  it('Test M: soft-deactivation revokes login without physical DELETE, preserves linked HRMS data, and enforces admin RBAC on audit/integrity endpoints', async () => {
    // 1. Standard Employee is forbidden from admin integrity & audit endpoints
    const empSummaryRes = await runRequest('GET', '/api/v1/employees/integrity/summary', employeeToken);
    expect(empSummaryRes.status).toBe(403);
    const empAuditRes = await runRequest('GET', '/api/v1/employees/EMP-101/audit-history', employeeToken);
    expect(empAuditRes.status).toBe(403);

    // 2. Soft-deactivate EMP-101 via DELETE /api/v1/employees/:id
    const delRes = await runRequest('DELETE', '/api/v1/employees/EMP-101', hrToken);
    expect(delRes.status).toBe(200);
    expect(delRes.body.deactivated).toBe(true);
    expect(delRes.body.preservedHistory).toBe(true);
    assertNoSecretsInPayload(delRes.body);

    // 3. Employee row MUST still exist in PostgreSQL (zero physical DELETE), marked Inactive/DEACTIVATED/archived
    const row = db.employees.find(e => e.employee_id === 'EMP-101')!;
    expect(row).toBeDefined();
    expect(row.status).toBe('Inactive');
    expect(row.account_status).toBe('DEACTIVATED');
    expect(row.payroll_eligible).toBe(false);
    expect(row.is_archived).toBe(true);
    expect(row.profile_data.tokenVersion).toBeGreaterThan(1);
    expect(db.refreshSessions.every(s => s.is_revoked === true)).toBe(true);
    expect(executedSql.some(s => /DELETE\s+FROM\s+public\.employees/i.test(s))).toBe(false);

    // 4. All linked attendance, leave, and payroll history remain 100% intact
    expect(db.attendanceRecords.length).toBe(1);
    expect(db.leaveRequests.length).toBe(1);
    expect(db.payrollRecords.length).toBe(1);

    // 5. Admin can inspect DEACTIVATE audit history and directory integrity summary
    const adminAudit = await runRequest('GET', '/api/v1/employees/EMP-101/audit-history', hrToken);
    expect(adminAudit.status).toBe(200);
    expect(adminAudit.body.data.some((entry: any) => entry.action === 'DEACTIVATE')).toBe(true);
    assertNoSecretsInPayload(adminAudit.body);

    const adminSummary = await runRequest('GET', '/api/v1/employees/integrity/summary', hrToken);
    expect(adminSummary.status).toBe(200);
    expect(adminSummary.body.data.counts.totalEmployees).toBe(3);
    expect(adminSummary.body.data.counts.inactiveEmployees).toBe(2);
    expect(adminSummary.body.data.counts.duplicateEmployeeCodes).toBe(0);
    expect(adminSummary.body.data.counts.duplicateEmails).toBe(0);
    expect(adminSummary.body.data.databaseIdentity.applicationName).toBe('businz-hrms-backend');
  });

  // ============================================================================
  // TEST N — Automated PostgreSQL Backup & Isolated Restore Verification Scripts
  // ============================================================================
  it('Test N: backup-postgres.sh and verify-restore.sh implement compressed checksummed backups and isolated temp-DB restore verification', () => {
    const repoRoot = path.resolve(process.cwd(), '..');
    const backupScriptPath = path.join(repoRoot, 'deploy/vps/scripts/backup-postgres.sh');
    const verifyScriptPath = path.join(repoRoot, 'deploy/vps/scripts/verify-restore.sh');

    expect(fs.existsSync(backupScriptPath)).toBe(true);
    expect(fs.existsSync(verifyScriptPath)).toBe(true);

    const backupScript = fs.readFileSync(backupScriptPath, 'utf-8');
    expect(backupScript).toContain('set -euo pipefail');
    expect(backupScript).toContain('pg_dump');
    expect(backupScript).toContain('sha256sum');
    expect(backupScript).toContain('chmod 600');
    expect(backupScript).toContain('RETENTION_DAYS');

    const verifyScript = fs.readFileSync(verifyScriptPath, 'utf-8');
    expect(verifyScript).toContain('set -euo pipefail');
    expect(verifyScript).toContain('pg_restore');
    expect(verifyScript).toContain('sha256sum -c');
    expect(verifyScript).toContain('CREATE DATABASE');
    expect(verifyScript).toContain('DROP DATABASE IF EXISTS');
    expect(verifyScript).toContain('trap cleanup EXIT');
  });
});
