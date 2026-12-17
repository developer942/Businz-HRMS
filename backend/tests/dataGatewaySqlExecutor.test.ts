import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { uuid_ossp } from '@electric-sql/pglite/contrib/uuid_ossp';
import { citext } from '@electric-sql/pglite/contrib/citext';

const pgliteHolder = vi.hoisted(() => ({
  db: null as PGlite | null,
}));

vi.mock('../src/config/database.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/config/database.js')>();
  const runQuery = async (text: string, values: unknown[] = []) => {
    if (!pgliteHolder.db) throw new Error('PGlite not initialized');
    return await pgliteHolder.db.query(text, values);
  };
  return {
    ...actual,
    query: vi.fn(runQuery),
    withTenantTransaction: vi.fn(async (companyId: string | null, isPlatformSuperAdmin: boolean, work: any) => {
      if (!pgliteHolder.db) throw new Error('PGlite not initialized');
      await pgliteHolder.db.exec('BEGIN');
      try {
        await pgliteHolder.db.query(
          `SELECT set_config('app.current_company_id', $1, true), set_config('app.is_platform_super_admin', $2, true)`,
          [companyId || '', isPlatformSuperAdmin ? 'true' : 'false']
        );
        const res = await work({ query: runQuery });
        await pgliteHolder.db.exec('COMMIT');
        return res;
      } catch (err) {
        await pgliteHolder.db.exec('ROLLBACK');
        throw err;
      }
    }),
  };
});

import {
  clearDataGatewaySchemaCache,
  executeTenantScopedDataGatewayQuery,
} from '../src/services/dataGatewaySqlExecutor.js';

describe('dataGatewaySqlExecutor — Mobile Tasks, Holidays, Assets, Attendance & Strict Tenant Isolation', () => {
  let db: PGlite;

  beforeAll(async () => {
    db = new PGlite({ extensions: { uuid_ossp, citext } });
    await db.exec(`
      CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

      CREATE TABLE public.departments (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        company_id TEXT NOT NULL,
        name TEXT NOT NULL
      );

      CREATE TABLE public.employees (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        company_id TEXT NOT NULL,
        employee_id TEXT NOT NULL,
        first_name TEXT NOT NULL,
        last_name TEXT,
        designation TEXT,
        status TEXT DEFAULT 'Active',
        department_id UUID REFERENCES public.departments(id)
      );

      CREATE TABLE public.enterprise_tasks (
        id TEXT PRIMARY KEY,
        company_id TEXT NOT NULL,
        task_number TEXT,
        title TEXT NOT NULL,
        overall_status TEXT DEFAULT 'OPEN',
        overall_progress INT DEFAULT 0,
        task_data JSONB,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE TABLE public.company_settings (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        company_id TEXT NOT NULL,
        setting_key TEXT NOT NULL,
        setting_val JSONB,
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE (company_id, setting_key)
      );

      CREATE TABLE public.assets (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        company_id TEXT NOT NULL,
        asset_tag TEXT NOT NULL,
        name TEXT NOT NULL,
        status TEXT DEFAULT 'Available',
        assigned_employee_id UUID REFERENCES public.employees(id),
        created_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE TABLE public.attendance_records (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        company_id TEXT NOT NULL,
        employee_id UUID NOT NULL,
        date DATE NOT NULL,
        working_hours NUMERIC(5,2) DEFAULT 8.50,
        status TEXT DEFAULT 'Present'
      );

      INSERT INTO public.departments (id, company_id, name) VALUES
        ('11111111-1111-4111-8111-000000000001', 'company-a', 'Engineering'),
        ('22222222-2222-4222-8222-000000000001', 'company-b', 'Sales');

      INSERT INTO public.employees (id, company_id, employee_id, first_name, last_name, designation, department_id) VALUES
        ('11111111-1111-4111-8111-000000000002', 'company-a', 'VRM-001', 'Velmurugan', 'M', 'CEO', '11111111-1111-4111-8111-000000000001'),
        ('22222222-2222-4222-8222-000000000002', 'company-b', 'COB-001', 'CompanyB', 'User', 'Lead', '22222222-2222-4222-8222-000000000001');

      INSERT INTO public.enterprise_tasks (id, company_id, task_number, title, task_data) VALUES
        ('task-a1', 'company-a', 'TSK-001', 'VRM Site Inspection', '{"priority":"High"}'),
        ('task-b1', 'company-b', 'TSK-001', 'Company B Secret Task', '{"priority":"Low"}');

      INSERT INTO public.company_settings (company_id, setting_key, setting_val) VALUES
        ('company-a', 'holiday_policies_data', '[{"name":"Pongal","date":"2026-01-14"},{"name":"Diwali","date":"2026-11-08"}]'::jsonb),
        ('company-b', 'holiday_policies_data', '[{"name":"Company B Holiday","date":"2026-05-01"}]'::jsonb),
        ('company-a', 'company_info', '{"name":"VRM Structures"}'::jsonb);

      INSERT INTO public.assets (id, company_id, asset_tag, name, status, assigned_employee_id) VALUES
        ('11111111-1111-4111-8111-000000000009', 'company-a', 'VRM-LT-01', 'Dell Latitude', 'Assigned', '11111111-1111-4111-8111-000000000002'),
        ('22222222-2222-4222-8222-000000000009', 'company-b', 'COB-LT-01', 'Company B Laptop', 'Assigned', '22222222-2222-4222-8222-000000000002');

      INSERT INTO public.attendance_records (company_id, employee_id, date, working_hours, status) VALUES
        ('company-a', '11111111-1111-4111-8111-000000000002', '2026-12-05', 9.0, 'Present'),
        ('company-a', '11111111-1111-4111-8111-000000000002', '2026-12-15', 8.5, 'Present'),
        ('company-b', '22222222-2222-4222-8222-000000000002', '2026-12-10', 8.0, 'Present');
    `);
    pgliteHolder.db = db;
    clearDataGatewaySchemaCache();
  });

  afterAll(async () => {
    pgliteHolder.db = null;
    if (db) await db.close();
  });

  it('returns VRM tasks and holidays isolated strictly to company-a (never leaks company-b)', async () => {
    const tasksRes = await executeTenantScopedDataGatewayQuery({
      table: 'enterprise_tasks',
      method: 'GET',
      queryString: 'select=*&order=created_at.desc&limit=250&company_id=eq.company-a',
      companyId: 'company-a',
    });
    expect(tasksRes.ok).toBe(true);
    expect(tasksRes.data).toHaveLength(1);
    expect(tasksRes.data[0].title).toBe('VRM Site Inspection');

    const holidaysRes = await executeTenantScopedDataGatewayQuery({
      table: 'company_settings',
      method: 'GET',
      queryString: 'select=setting_key,setting_val&setting_key=eq.holiday_policies_data&limit=1&company_id=eq.company-a',
      companyId: 'company-a',
    });
    expect(holidaysRes.ok).toBe(true);
    expect(holidaysRes.data).toHaveLength(1);
    expect(holidaysRes.data[0].setting_val).toHaveLength(2);
    expect(holidaysRes.data[0].setting_val[0].name).toBe('Pongal');

    const multiSettings = await executeTenantScopedDataGatewayQuery({
      table: 'company_settings',
      method: 'GET',
      queryString: 'select=setting_key,setting_val&setting_key=in.(holiday_policies_data,company_info)&limit=10&company_id=eq.company-a',
      companyId: 'company-a',
    });
    expect(multiSettings.ok).toBe(true);
    expect(multiSettings.data).toHaveLength(2);
  });

  it('supports embedded foreign-key joins on assets and employees matching PostgREST JSON shape', async () => {
    const assetsRes = await executeTenantScopedDataGatewayQuery({
      table: 'assets',
      method: 'GET',
      queryString:
        'select=*,assigned_employee:employees!assets_assigned_employee_id_fkey(id,employee_id,first_name,last_name)&order=created_at.desc&limit=500&company_id=eq.company-a',
      companyId: 'company-a',
    });
    expect(assetsRes.ok).toBe(true);
    expect(assetsRes.data).toHaveLength(1);
    expect(assetsRes.data[0].name).toBe('Dell Latitude');
    expect(assetsRes.data[0].assigned_employee).toEqual({
      id: '11111111-1111-4111-8111-000000000002',
      employee_id: 'VRM-001',
      first_name: 'Velmurugan',
      last_name: 'M',
    });

    const empRes = await executeTenantScopedDataGatewayQuery({
      table: 'employees',
      method: 'GET',
      queryString:
        'select=id,employee_id,first_name,departments!employees_department_id_fkey(name)&order=first_name.asc&limit=500&company_id=eq.company-a',
      companyId: 'company-a',
    });
    expect(empRes.ok).toBe(true);
    expect(empRes.data).toHaveLength(1);
    expect(empRes.data[0].departments).toEqual({ name: 'Engineering' });
  });

  it('supports attendance date range (multiple params for same col) and returns 400 on unknown select column', async () => {
    const rangeRes = await executeTenantScopedDataGatewayQuery({
      table: 'attendance_records',
      method: 'GET',
      queryString:
        'select=id,employee_id,date,working_hours,status&date=gte.2026-12-01&date=lte.2026-12-31&order=date.asc&limit=4000&company_id=eq.company-a',
      companyId: 'company-a',
    });
    expect(rangeRes.ok).toBe(true);
    expect(rangeRes.data).toHaveLength(2);
    expect(rangeRes.data[0].date).toBe('2026-12-05');
    expect(rangeRes.data[0].working_hours).toBe(9);

    // Unknown column in select= returns 400 so mobile progressive column fallback works
    const badCol = await executeTenantScopedDataGatewayQuery({
      table: 'attendance_records',
      method: 'GET',
      queryString: 'select=id,calculated_ot_hours&company_id=eq.company-a',
      companyId: 'company-a',
    });
    expect(badCol.ok).toBe(false);
    expect(badCol.status).toBe(400);
  });

  it('supports POST, PATCH, jsonb array upsert on company_settings, and tenant-scoped DELETE', async () => {
    const created = await executeTenantScopedDataGatewayQuery({
      table: 'enterprise_tasks',
      method: 'POST',
      queryString: 'company_id=eq.company-a',
      prefer: 'return=representation',
      payload: {
        id: 'task-a2',
        task_number: 'TSK-002',
        title: 'Mobile Created Task',
        task_data: { tags: ['mobile', 'urgent'] },
      },
      companyId: 'company-a',
    });
    expect(created.ok).toBe(true);
    expect(created.data[0].title).toBe('Mobile Created Task');

    const patched = await executeTenantScopedDataGatewayQuery({
      table: 'enterprise_tasks',
      method: 'PATCH',
      queryString: 'id=eq.task-a2&company_id=eq.company-a',
      payload: { overall_status: 'COMPLETED', overall_progress: 100 },
      companyId: 'company-a',
    });
    expect(patched.ok).toBe(true);
    expect(patched.data[0].overall_status).toBe('COMPLETED');

    // Cross-tenant PATCH attempt from company-b against company-a task affects 0 rows!
    const crossPatch = await executeTenantScopedDataGatewayQuery({
      table: 'enterprise_tasks',
      method: 'PATCH',
      queryString: 'id=eq.task-a2&company_id=eq.company-b',
      payload: { title: 'Hacked' },
      companyId: 'company-b',
    });
    expect(crossPatch.ok).toBe(true);
    expect(crossPatch.data).toHaveLength(0);

    // JSONB array upsert on company_settings works cleanly
    const settingUpsert = await executeTenantScopedDataGatewayQuery({
      table: 'company_settings',
      method: 'POST',
      queryString: 'on_conflict=setting_key&company_id=eq.company-a',
      prefer: 'resolution=merge-duplicates,return=representation',
      payload: {
        setting_key: 'holiday_policies_data',
        setting_val: [{ name: 'Pongal', date: '2026-01-14' }, { name: 'Republic Day', date: '2026-01-26' }],
      },
      companyId: 'company-a',
    });
    expect(settingUpsert.ok).toBe(true);
    expect(settingUpsert.data[0].setting_val).toHaveLength(2);

    const deleted = await executeTenantScopedDataGatewayQuery({
      table: 'enterprise_tasks',
      method: 'DELETE',
      queryString: 'id=eq.task-a2&company_id=eq.company-a',
      companyId: 'company-a',
    });
    expect(deleted.ok).toBe(true);
    expect(deleted.data).toHaveLength(1);
  });
});
