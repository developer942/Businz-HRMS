import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import bcrypt from 'bcrypt';

let pgliteDb: PGlite;

vi.mock('../src/config/database.js', async () => {
  const execQuery = async (text: string, params?: unknown[]) => {
    const res = await pgliteDb.query(text, params as any[]);
    return {
      rows: res.rows,
      rowCount: res.rows.length > 0 ? res.rows.length : (res.affectedRows ?? 0),
    };
  };
  return {
    query: vi.fn(execQuery),
    hasDatabaseTable: vi.fn(async (tableName: string) => {
      const res = await pgliteDb.query(
        `SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = $1 LIMIT 1`,
        [tableName]
      );
      return res.rows.length > 0;
    }),
    hasDatabaseColumn: vi.fn(async (tableName: string, columnName: string) => {
      const res = await pgliteDb.query(
        `SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2 LIMIT 1`,
        [tableName, columnName]
      );
      return res.rows.length > 0;
    }),
    runWithTenantContext: async <T>(_companyId: string | null, _isPlatform: boolean, fn: () => Promise<T>): Promise<T> =>
      fn(),
    withTransaction: async <T>(fn: (client: { query: typeof execQuery }) => Promise<T>): Promise<T> => {
      await pgliteDb.query('BEGIN');
      try {
        const result = await fn({ query: execQuery });
        await pgliteDb.query('COMMIT');
        return result;
      } catch (err) {
        await pgliteDb.query('ROLLBACK');
        throw err;
      }
    },
  };
});

vi.mock('../src/repositories/auditRepository.js', () => ({
  auditRepository: {
    recordLog: vi.fn(async () => undefined),
    getLogs: vi.fn(async () => []),
  },
}));

vi.mock('../src/repositories/refreshSessionRepository.js', () => ({
  refreshSessionRepository: {
    revokeAllForUser: vi.fn(async () => undefined),
  },
}));

describe('Inactive Employee Reactivation — AuthRepository & SaaS Memberships', () => {
  const emp1Id = '11111111-1111-4111-8111-111111111111';
  const emp2Id = '22222222-2222-4222-8222-222222222222';
  const user1Id = '33333333-3333-4333-8333-333333333333';
  const deptId = '44444444-4444-4444-8444-444444444444';
  const roleId = '55555555-5555-4555-8555-555555555555';
  let passwordHash: string;

  beforeAll(async () => {
    pgliteDb = new PGlite();
    passwordHash = await bcrypt.hash('ExistingPass@2026', 10);

    await pgliteDb.exec(`
      CREATE TYPE hr_employee_status AS ENUM ('Active', 'Inactive', 'On Leave', 'Terminated');

      CREATE TABLE public.companies (
        id TEXT PRIMARY KEY,
        company_code TEXT NOT NULL,
        name TEXT NOT NULL,
        legal_name TEXT,
        display_name TEXT,
        status TEXT NOT NULL DEFAULT 'ACTIVE',
        is_grandfathered BOOLEAN NOT NULL DEFAULT FALSE,
        timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
        currency TEXT NOT NULL DEFAULT 'INR',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE public.users (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        email TEXT NOT NULL UNIQUE,
        phone TEXT,
        full_name TEXT NOT NULL DEFAULT 'Staff',
        password_hash TEXT NOT NULL DEFAULT '',
        legacy_plain_password TEXT,
        is_platform_super_admin BOOLEAN NOT NULL DEFAULT FALSE,
        platform_role TEXT,
        mfa_enabled BOOLEAN NOT NULL DEFAULT FALSE,
        account_status TEXT NOT NULL DEFAULT 'ACTIVE',
        must_change_password BOOLEAN NOT NULL DEFAULT FALSE,
        token_version INTEGER NOT NULL DEFAULT 1,
        last_login_at TIMESTAMPTZ,
        password_changed_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE public.company_memberships (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID NOT NULL REFERENCES public.users(id),
        company_id TEXT NOT NULL REFERENCES public.companies(id),
        employee_record_id UUID,
        employee_code TEXT,
        role_key TEXT NOT NULL DEFAULT 'employee',
        role_label TEXT NOT NULL DEFAULT 'Employee',
        department_access TEXT,
        branch_access TEXT,
        status TEXT NOT NULL DEFAULT 'ACTIVE',
        is_billing_admin BOOLEAN NOT NULL DEFAULT FALSE,
        is_default BOOLEAN NOT NULL DEFAULT TRUE,
        revoked_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (user_id, company_id)
      );

      CREATE TABLE public.departments (
        id UUID PRIMARY KEY,
        company_id TEXT NOT NULL,
        name TEXT NOT NULL
      );

      CREATE TABLE public.roles (
        id UUID PRIMARY KEY,
        key TEXT NOT NULL,
        name TEXT NOT NULL
      );

      CREATE TABLE public.employees (
        id UUID PRIMARY KEY,
        auth_id UUID,
        company_id TEXT NOT NULL DEFAULT 'company-a',
        employee_id TEXT NOT NULL,
        first_name TEXT NOT NULL,
        last_name TEXT NOT NULL DEFAULT '',
        email TEXT NOT NULL,
        phone TEXT,
        designation TEXT DEFAULT 'Staff',
        department_id UUID,
        role_id UUID,
        status hr_employee_status NOT NULL DEFAULT 'Active',
        account_status TEXT NOT NULL DEFAULT 'ACTIVE',
        payroll_eligible BOOLEAN NOT NULL DEFAULT TRUE,
        is_archived BOOLEAN NOT NULL DEFAULT FALSE,
        deactivated_at TIMESTAMPTZ,
        deactivated_by TEXT,
        password TEXT NOT NULL DEFAULT '',
        must_change_password BOOLEAN NOT NULL DEFAULT FALSE,
        credential_email_status TEXT DEFAULT 'SENT',
        credential_email_sent_at TIMESTAMPTZ,
        last_login_at TIMESTAMPTZ,
        attendance_method TEXT DEFAULT 'Face Attendance',
        avatar_url TEXT,
        profile_data JSONB NOT NULL DEFAULT '{}'::jsonb,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE public.company_settings (
        company_id TEXT NOT NULL,
        setting_key TEXT NOT NULL,
        setting_val JSONB NOT NULL DEFAULT '{}'::jsonb,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      INSERT INTO public.companies (id, company_code, name, is_grandfathered) VALUES
        ('company-a', 'VRM', 'VRM Structures India Private Limited', TRUE),
        ('company-b', 'COMPB', 'Test Company B', FALSE);

      INSERT INTO public.departments (id, company_id, name) VALUES
        ('${deptId}', 'company-a', 'Operations');

      INSERT INTO public.roles (id, key, name) VALUES
        ('${roleId}', 'employee', 'Employee');

      INSERT INTO public.company_settings (company_id, setting_key, setting_val) VALUES
        ('company-a', 'employee_profiles_data', '{"VRM-099":{"status":"Inactive","accountStatus":"DEACTIVATED","isArchived":true}}'::jsonb);
    `);

    // 1. Deactivated SaaS employee (has public.users + SUSPENDED company_memberships)
    await pgliteDb.query(
      `INSERT INTO public.employees (
         id, company_id, employee_id, first_name, last_name, email, phone,
         department_id, role_id, status, account_status, payroll_eligible,
         is_archived, deactivated_at, deactivated_by, password, profile_data
       ) VALUES (
         $1, 'company-a', 'VRM-099', 'Suresh', 'Kumar', 'suresh.inactive@vrm.local', '9876543211',
         $2, $3, 'Inactive', 'DEACTIVATED', FALSE,
         TRUE, NOW(), 'ceo@vrm.local', $4, '{"status":"Inactive","accountStatus":"DEACTIVATED","isArchived":true}'::jsonb
       )`,
      [emp1Id, deptId, roleId, passwordHash]
    );
    await pgliteDb.query(
      `INSERT INTO public.users (id, email, full_name, password_hash, account_status)
       VALUES ($1, 'suresh.inactive@vrm.local', 'Suresh Kumar', $2, 'DEACTIVATED')`,
      [user1Id, passwordHash]
    );
    await pgliteDb.query(
      `INSERT INTO public.company_memberships (
         user_id, company_id, employee_record_id, employee_code, role_key, role_label, status, revoked_at
       ) VALUES (
         $1, 'company-a', $2, 'VRM-099', 'employee', 'Employee', 'SUSPENDED', NOW()
       )`,
      [user1Id, emp1Id]
    );

    // 2. Legacy deactivated employee (NO public.users or company_memberships row yet)
    await pgliteDb.query(
      `INSERT INTO public.employees (
         id, company_id, employee_id, first_name, last_name, email, phone,
         department_id, role_id, status, account_status, payroll_eligible,
         is_archived, password, profile_data
       ) VALUES (
         $1, 'company-a', 'VRM-098', 'Meena', 'Devi', 'meena.legacy@vrm.local', '9876543212',
         $2, $3, 'Inactive', 'DEACTIVATED', FALSE,
         TRUE, $4, '{"status":"Inactive","accountStatus":"DEACTIVATED","isArchived":true}'::jsonb
       )`,
      [emp2Id, deptId, roleId, passwordHash]
    );
  });

  afterAll(async () => {
    await pgliteDb.close();
  });

  it('keeps deactivated employees blocked for normal login, but activates them cleanly without "No login account found"', async () => {
    const { authRepository } = await import('../src/repositories/authRepository.js');

    // Before reactivation: normal login lookup MUST remain blocked (returns null because membership is SUSPENDED)
    const loginBefore = await authRepository.findByIdentifier('VRM-099', 'company-a');
    expect(loginBefore).toBeNull();

    // Admin lookup with includeInactiveMembership finds the inactive employee
    const adminLookup = await authRepository.findByIdentifier('VRM-099', 'company-a', {
      includeInactiveMembership: true,
    });
    expect(adminLookup).not.toBeNull();
    expect(adminLookup?.employeeId).toBe('VRM-099');
    expect(adminLookup?.accountStatus).toBe('DEACTIVATED');

    // Reactivate employee via updateAccountStatus('ACTIVE')
    const result = await authRepository.updateAccountStatus(
      'VRM-099',
      'ACTIVE',
      'ceo@vrm.local',
      'company-a'
    );
    expect(result).toEqual({ success: true });

    // Verify DB state across employees, company_memberships, users, and company_settings
    const empRow = (await pgliteDb.query(`SELECT * FROM public.employees WHERE id = $1`, [emp1Id])).rows[0] as any;
    expect(empRow.status).toBe('Active');
    expect(empRow.account_status).toBe('ACTIVE');
    expect(empRow.payroll_eligible).toBe(true);
    expect(empRow.is_archived).toBe(false);
    expect(empRow.deactivated_at).toBeNull();
    expect(empRow.profile_data.isArchived).toBe(false);
    expect(empRow.profile_data.accountStatus).toBe('ACTIVE');

    const memRow = (await pgliteDb.query(
      `SELECT status, revoked_at FROM public.company_memberships WHERE company_id = 'company-a' AND employee_record_id = $1`,
      [emp1Id]
    )).rows[0] as any;
    expect(memRow.status).toBe('ACTIVE');
    expect(memRow.revoked_at).toBeNull();

    const userRow = (await pgliteDb.query(`SELECT account_status FROM public.users WHERE id = $1`, [user1Id])).rows[0] as any;
    expect(userRow.account_status).toBe('ACTIVE');

    // After reactivation: normal login lookup SUCCEEDS and employee can authenticate again!
    const loginAfter = await authRepository.findByIdentifier('VRM-099', 'company-a');
    expect(loginAfter).not.toBeNull();
    expect(loginAfter?.isActive).toBe(true);
    expect(loginAfter?.accountStatus).toBe('ACTIVE');
    expect(await authRepository.verifyPassword('ExistingPass@2026', loginAfter!.passwordHash, loginAfter!.plainPassword)).toBe(true);
  });

  it('activates a legacy inactive employee with no prior SaaS membership and provisions login access seamlessly', async () => {
    const { authRepository } = await import('../src/repositories/authRepository.js');

    const result = await authRepository.updateAccountStatus(
      'VRM-098',
      'ACTIVE',
      'hr@vrm.local',
      'company-a'
    );
    expect(result).toEqual({ success: true });

    const loginAfter = await authRepository.findByIdentifier('meena.legacy@vrm.local', 'company-a');
    expect(loginAfter).not.toBeNull();
    expect(loginAfter?.employeeId).toBe('VRM-098');
    expect(loginAfter?.isActive).toBe(true);
    expect(await authRepository.verifyPassword('ExistingPass@2026', loginAfter!.passwordHash, loginAfter!.plainPassword)).toBe(true);
  });

  it('enforces tenant isolation — company-b cannot activate or inspect company-a inactive employee', async () => {
    const { authRepository } = await import('../src/repositories/authRepository.js');

    const crossTenantRes = await authRepository.updateAccountStatus(
      'VRM-099',
      'DEACTIVATED',
      'admin@companyb.local',
      'company-b'
    );
    expect(crossTenantRes.success).toBe(false);
    expect(crossTenantRes.message).toContain('No login account found');

    // company-a employee remains ACTIVE untouched
    const stillActive = await authRepository.findByIdentifier('VRM-099', 'company-a');
    expect(stillActive?.isActive).toBe(true);
  });
});
