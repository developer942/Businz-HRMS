import { describe, it, expect, beforeEach, vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';

const dbHolder: { db: PGlite | null } = { db: null };

vi.mock('../src/config/database.js', () => {
  const exec = async (sql: string, params?: any[]) => {
    if ((!params || params.length === 0) && sql.includes(';')) {
      const results = await dbHolder.db!.exec(sql);
      const last = results[results.length - 1];
      return { rows: (last?.rows || []) as any[], rowCount: last?.affectedRows ?? last?.rows?.length ?? 0 };
    }
    const res = await dbHolder.db!.query(sql, params || []);
    return { rows: res.rows as any[], rowCount: res.affectedRows ?? res.rows.length };
  };
  const runTx = async (fn: any) => {
    await dbHolder.db!.exec('BEGIN');
    try {
      const client = { query: exec };
      const result = await fn(client);
      await dbHolder.db!.exec('COMMIT');
      return result;
    } catch (err) {
      await dbHolder.db!.exec('ROLLBACK');
      throw err;
    }
  };
  return {
    query: vi.fn(exec),
    withTransaction: runTx,
    withTenantTransaction: async (_companyId: any, _isSuperAdmin: any, fn: any) => runTx(fn),
    runWithTenantContext: async (_companyId: any, _isPlatform: any, fn: any) => fn(),
    hasDatabaseColumn: vi.fn(async (table: string, col: string) => {
      const r = await dbHolder.db!.query(
        `SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 AND column_name=$2 LIMIT 1`,
        [table, col]
      );
      return r.rows.length > 0;
    }),
    hasDatabaseTable: vi.fn(async (table: string) => {
      const r = await dbHolder.db!.query(
        `SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name=$1 LIMIT 1`,
        [table]
      );
      return r.rows.length > 0;
    }),
    isDatabaseConfigured: () => true,
  };
});

describe('Employee Role (Portal Access) Sync Fix — employees + company_memberships + auth', () => {
  beforeEach(async () => {
    process.env.USE_REAL_DB_IN_TEST = 'true';
    const db = new PGlite();
    dbHolder.db = db;

    await db.exec(`
      CREATE TABLE public.companies (
        id TEXT PRIMARY KEY,
        company_code TEXT DEFAULT 'VRM',
        name TEXT NOT NULL,
        legal_name TEXT DEFAULT 'VRM Structures',
        display_name TEXT DEFAULT 'VRM Structures',
        slug TEXT,
        status TEXT DEFAULT 'ACTIVE',
        is_grandfathered BOOLEAN DEFAULT TRUE,
        timezone TEXT DEFAULT 'Asia/Kolkata',
        currency TEXT DEFAULT 'INR',
        created_at TIMESTAMPTZ DEFAULT NOW()
      );
      INSERT INTO public.companies(id, company_code, name, legal_name, display_name, slug, status, is_grandfathered)
      VALUES ('company-a', 'VRM', 'VRM Structures', 'VRM Structures', 'VRM Structures', 'vrm', 'ACTIVE', TRUE);

      CREATE TABLE public.roles (
        id UUID PRIMARY KEY,
        key TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL
      );
      INSERT INTO public.roles(id, key, name) VALUES
        ('42a8b0c3-22e5-40a0-bf78-2dd14475c6d6', 'ceo', 'CEO'),
        ('778f15fb-584e-4452-9768-eb305fd09966', 'hr_admin', 'HR Manager'),
        ('d89d1984-d3ff-4d30-9f0e-3cda85b32e0a', 'finance_manager', 'Finance Manager'),
        ('eba38dd1-c2c8-4ca9-9cb4-e64292100d09', 'dept_manager', 'Department Manager'),
        ('965e3410-4ab8-4930-9740-89aa34216ac3', 'employee', 'Employee');

      CREATE TABLE public.departments (
        id UUID PRIMARY KEY,
        company_id TEXT DEFAULT 'company-a',
        name TEXT NOT NULL
      );
      INSERT INTO public.departments(id, company_id, name) VALUES
        ('10000000-0000-4000-8000-000000000001', 'company-a', 'SALES'),
        ('10000000-0000-4000-8000-000000000002', 'company-a', 'Accounts');

      CREATE TABLE public.users (
        id UUID PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        phone TEXT,
        full_name TEXT NOT NULL,
        password_hash TEXT,
        legacy_plain_password TEXT,
        is_platform_super_admin BOOLEAN DEFAULT FALSE,
        platform_role TEXT,
        account_status TEXT DEFAULT 'ACTIVE',
        must_change_password BOOLEAN DEFAULT FALSE,
        token_version INTEGER DEFAULT 1,
        last_login_at TIMESTAMPTZ,
        password_changed_at TIMESTAMPTZ,
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE TABLE public.employees (
        id UUID PRIMARY KEY,
        auth_id UUID,
        company_id TEXT DEFAULT 'company-a',
        employee_id TEXT NOT NULL,
        first_name TEXT NOT NULL,
        last_name TEXT DEFAULT '',
        email TEXT NOT NULL,
        phone TEXT,
        dob DATE,
        gender TEXT,
        address TEXT,
        department_id UUID,
        designation TEXT,
        reporting_manager_id TEXT,
        reporting_manager_name TEXT,
        joining_date DATE,
        employment_type TEXT DEFAULT 'Full-Time',
        status TEXT DEFAULT 'Active',
        avatar_url TEXT,
        basic_salary NUMERIC DEFAULT 0,
        allowances_hra NUMERIC DEFAULT 0,
        allowances_transport NUMERIC DEFAULT 0,
        allowances_medical NUMERIC DEFAULT 0,
        allowances_special NUMERIC DEFAULT 0,
        bank_name TEXT,
        account_number TEXT,
        ifsc_code TEXT,
        branch TEXT,
        attendance_method TEXT DEFAULT 'Face Attendance',
        gps_allowed BOOLEAN DEFAULT TRUE,
        work_shift TEXT DEFAULT 'Normal Shift',
        pan_number TEXT,
        uan_number TEXT,
        address_line1 TEXT,
        address_line2 TEXT,
        city TEXT,
        state TEXT,
        country TEXT DEFAULT 'India',
        pincode TEXT,
        highest_qualification TEXT,
        degree_name TEXT,
        specialization TEXT,
        university TEXT,
        year_of_passing TEXT,
        grade_percentage TEXT,
        experience_profile TEXT,
        total_experience TEXT,
        previous_company TEXT,
        previous_designation TEXT,
        previous_department TEXT,
        employment_start_date DATE,
        employment_end_date DATE,
        last_drawn_salary NUMERIC,
        previous_company_location TEXT,
        profile_data JSONB DEFAULT '{}'::jsonb,
        account_status TEXT DEFAULT 'ACTIVE',
        credential_email_status TEXT DEFAULT 'SENT',
        credential_email_sent_at TIMESTAMPTZ,
        last_login_at TIMESTAMPTZ,
        must_change_password BOOLEAN DEFAULT FALSE,
        payroll_eligible BOOLEAN DEFAULT TRUE,
        role_id UUID,
        password TEXT DEFAULT 'Pass@123',
        row_version INTEGER DEFAULT 1,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE TABLE public.company_memberships (
        id UUID PRIMARY KEY,
        user_id UUID NOT NULL,
        company_id TEXT NOT NULL,
        employee_record_id UUID,
        employee_code TEXT,
        role_key TEXT NOT NULL DEFAULT 'employee',
        role_label TEXT NOT NULL DEFAULT 'Employee',
        department_access TEXT,
        branch_access TEXT,
        status TEXT NOT NULL DEFAULT 'ACTIVE',
        is_billing_admin BOOLEAN DEFAULT FALSE,
        is_default BOOLEAN DEFAULT TRUE,
        revoked_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE TABLE public.company_subscriptions (
        id UUID PRIMARY KEY,
        company_id TEXT NOT NULL,
        plan_code TEXT DEFAULT 'LEGACY',
        status TEXT DEFAULT 'ACTIVE',
        is_grandfathered BOOLEAN DEFAULT TRUE
      );

      CREATE TABLE public.company_settings (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        company_id TEXT NOT NULL,
        setting_key TEXT NOT NULL,
        setting_val JSONB,
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE TABLE public.employee_profile_audit_logs (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        company_id TEXT,
        employee_id UUID,
        performed_by TEXT,
        changed_fields TEXT[],
        old_values JSONB,
        new_values JSONB,
        effective_dates JSONB,
        employee_code TEXT,
        action TEXT,
        actor_user_id TEXT,
        operation_result TEXT,
        request_id TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE TABLE public.shifts (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        company_id TEXT DEFAULT 'company-a',
        shift_name TEXT NOT NULL,
        start_time TIME DEFAULT '09:30',
        end_time TIME DEFAULT '18:30',
        grace_period_mins INTEGER DEFAULT 15,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE TABLE public.shift_assignments (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        company_id TEXT DEFAULT 'company-a',
        employee_id UUID,
        shift_id UUID,
        effective_from DATE,
        effective_to DATE,
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE (employee_id, effective_from)
      );

      CREATE TABLE public.attendance_records (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        company_id TEXT DEFAULT 'company-a',
        employee_id UUID,
        shift_date DATE,
        shift_id UUID,
        check_in TIMESTAMPTZ,
        late_status TEXT,
        shift_policy_snapshot JSONB,
        is_finalized BOOLEAN DEFAULT FALSE,
        is_corrected BOOLEAN DEFAULT FALSE,
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE TABLE public.employee_weekly_off_assignments (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        company_id TEXT DEFAULT 'company-a',
        employee_id UUID,
        schedule_name TEXT,
        effective_from DATE,
        effective_to DATE,
        created_by TEXT,
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE (employee_id, effective_from)
      );

      CREATE TABLE public.salary_structures (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        company_id TEXT DEFAULT 'company-a',
        employee_id UUID,
        monthly_salary NUMERIC DEFAULT 0,
        basic_percentage NUMERIC DEFAULT 40,
        da_percentage NUMERIC DEFAULT 20,
        conveyance_percentage NUMERIC DEFAULT 5,
        hra_percentage NUMERIC DEFAULT 35,
        is_active BOOLEAN DEFAULT TRUE,
        effective_from DATE DEFAULT CURRENT_DATE,
        effective_to DATE,
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE TABLE public.employee_department_history (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        company_id TEXT,
        employee_id UUID,
        old_department_id UUID,
        new_department_id UUID,
        old_department_name TEXT,
        new_department_name TEXT,
        effective_from DATE,
        changed_by TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );

      -- 1. VRM-046: Already-drifted employee (employees.role_id = hr_admin + roleExplicitlySet=true, stale company_memberships = employee)
      INSERT INTO public.users(id, email, full_name, legacy_plain_password, account_status)
      VALUES ('20000000-0000-4000-8000-000000000046', 'emp046@example.com', 'Employee 046', 'Pass@123', 'ACTIVE');
      INSERT INTO public.employees(id, company_id, employee_id, first_name, last_name, email, department_id, designation, status, account_status, role_id, profile_data)
      VALUES (
        '30000000-0000-4000-8000-000000000046',
        'company-a',
        'VRM-046',
        'Employee',
        '046',
        'emp046@example.com',
        '10000000-0000-4000-8000-000000000001',
        'SENIOR',
        'Active',
        'ACTIVE',
        '778f15fb-584e-4452-9768-eb305fd09966',
        '{"role":"HR Manager","systemAccess":{"role":"HR Manager","roleExplicitlySet":true}}'::jsonb
      );
      INSERT INTO public.company_memberships(id, user_id, company_id, employee_record_id, employee_code, role_key, role_label, department_access, status)
      VALUES (
        '40000000-0000-4000-8000-000000000046',
        '20000000-0000-4000-8000-000000000046',
        'company-a',
        '30000000-0000-4000-8000-000000000046',
        'VRM-046',
        'employee',
        'Employee',
        'SALES',
        'ACTIVE'
      );

      -- 2. VRM-014: Legacy Accounts employee (employees.role_id = employee, roleExplicitlySet NOT set, company_memberships = finance_manager)
      INSERT INTO public.users(id, email, full_name, legacy_plain_password, account_status)
      VALUES ('20000000-0000-4000-8000-000000000014', 'acc014@example.com', 'Accounts 014', 'Pass@123', 'ACTIVE');
      INSERT INTO public.employees(id, company_id, employee_id, first_name, last_name, email, department_id, designation, status, account_status, role_id, profile_data)
      VALUES (
        '30000000-0000-4000-8000-000000000014',
        'company-a',
        'VRM-014',
        'Accounts',
        '014',
        'acc014@example.com',
        '10000000-0000-4000-8000-000000000002',
        'Accounts Executive',
        'Active',
        'ACTIVE',
        '965e3410-4ab8-4930-9740-89aa34216ac3',
        '{"systemAccess":{"role":"Employee"}}'::jsonb
      );
      INSERT INTO public.company_memberships(id, user_id, company_id, employee_record_id, employee_code, role_key, role_label, department_access, status)
      VALUES (
        '40000000-0000-4000-8000-000000000014',
        '20000000-0000-4000-8000-000000000014',
        'company-a',
        '30000000-0000-4000-8000-000000000014',
        'VRM-014',
        'finance_manager',
        'Finance Manager',
        'Accounts',
        'ACTIVE'
      );

      -- 3. VRM-099: Standard Employee to test Edit Profile role promotion & demotion end-to-end
      INSERT INTO public.users(id, email, full_name, legacy_plain_password, account_status)
      VALUES ('20000000-0000-4000-8000-000000000099', 'emp099@example.com', 'Staff 099', 'Pass@123', 'ACTIVE');
      INSERT INTO public.employees(id, company_id, employee_id, first_name, last_name, email, department_id, designation, status, account_status, role_id, profile_data)
      VALUES (
        '30000000-0000-4000-8000-000000000099',
        'company-a',
        'VRM-099',
        'Staff',
        '099',
        'emp099@example.com',
        '10000000-0000-4000-8000-000000000001',
        'Executive',
        'Active',
        'ACTIVE',
        '965e3410-4ab8-4930-9740-89aa34216ac3',
        '{}'::jsonb
      );
      INSERT INTO public.company_memberships(id, user_id, company_id, employee_record_id, employee_code, role_key, role_label, department_access, status)
      VALUES (
        '40000000-0000-4000-8000-000000000099',
        '20000000-0000-4000-8000-000000000099',
        'company-a',
        '30000000-0000-4000-8000-000000000099',
        'VRM-099',
        'employee',
        'Employee',
        'SALES',
        'ACTIVE'
      );
    `);
  });

  it('resolves already-drifted HR employee (roleExplicitlySet=true, stale membership=employee) to HR Manager immediately', async () => {
    const { authRepository } = await import('../src/repositories/authRepository.js');
    const acc = await authRepository.findByIdentifier('emp046@example.com', 'company-a');
    expect(acc).not.toBeNull();
    expect(acc!.role).toBe('HR Manager');
    expect(acc!.memberships?.[0]?.role).toBe('HR Manager');
    expect(acc!.memberships?.[0]?.roleKey).toBe('hr_admin');
  });

  it('preserves legacy Accounts/HR memberships when roleExplicitlySet is not set', async () => {
    const { authRepository } = await import('../src/repositories/authRepository.js');
    const acc = await authRepository.findByIdentifier('acc014@example.com', 'company-a');
    expect(acc).not.toBeNull();
    expect(acc!.role).toBe('Finance Manager');
  });

  it('syncs Edit Profile role changes (Employee -> HR -> Employee) to both employees and company_memberships', async () => {
    const { employeeProfileSyncService } = await import('../src/services/employeeProfileSyncService.js');
    const { authRepository } = await import('../src/repositories/authRepository.js');

    // Promote VRM-099 from Employee -> HR
    await employeeProfileSyncService.save(
      'VRM-099',
      {
        role: 'HR',
        systemAccess: { role: 'HR', roleExplicitlySet: true },
        changedFields: ['systemAccess'],
      },
      { companyId: 'company-a' },
      { id: 'ceo-1', employeeId: 'VRM-001', email: 'ceo@example.com', role: 'CEO', company_id: 'company-a' }
    );

    const cmAfterHr = await dbHolder.db!.query(
      `SELECT role_key, role_label FROM public.company_memberships WHERE employee_code = 'VRM-099'`
    );
    expect((cmAfterHr.rows[0] as any).role_key).toBe('hr_admin');
    expect((cmAfterHr.rows[0] as any).role_label).toBe('HR Manager');

    const accHr = await authRepository.findByIdentifier('emp099@example.com', 'company-a');
    expect(accHr!.role).toBe('HR Manager');

    // Demote VRM-099 back from HR -> Employee
    await employeeProfileSyncService.save(
      'VRM-099',
      {
        role: 'Employee',
        systemAccess: { role: 'Employee', roleExplicitlySet: true },
        changedFields: ['systemAccess'],
      },
      { companyId: 'company-a' },
      { id: 'ceo-1', employeeId: 'VRM-001', email: 'ceo@example.com', role: 'CEO', company_id: 'company-a' }
    );

    const cmAfterEmp = await dbHolder.db!.query(
      `SELECT role_key, role_label FROM public.company_memberships WHERE employee_code = 'VRM-099'`
    );
    expect((cmAfterEmp.rows[0] as any).role_key).toBe('employee');
    expect((cmAfterEmp.rows[0] as any).role_label).toBe('Employee');

    const accEmp = await authRepository.findByIdentifier('emp099@example.com', 'company-a');
    expect(accEmp!.role).toBe('Employee');
  });
});
