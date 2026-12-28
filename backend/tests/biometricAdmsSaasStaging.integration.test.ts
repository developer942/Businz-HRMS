import http from 'node:http';
import jwt from 'jsonwebtoken';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { databasePool, withTenantTransaction, runWithTenantContext } from '../src/config/database.js';
import { biometricSyncRepository } from '../src/repositories/biometricSyncRepository.js';
import { biometricAdmsRepository } from '../src/repositories/biometricAdmsRepository.js';
import { attendanceRepository } from '../src/repositories/attendanceRepository.js';
import { moduleEntitlementService } from '../src/services/moduleEntitlementService.js';
import { tenantRepository } from '../src/repositories/tenantRepository.js';
import { AdmsDeviceSimulator } from '../scripts/adms-simulator.js';

/**
 * Multi-Company SaaS Biometric (ADMS) Real Staging PostgreSQL 16 Integration Suite.
 * Runs strictly against isolated `businz_hrms_staging` (never live!).
 *
 * Tests ALL 4 required multi-company SaaS scenarios:
 * 1. Company A and Company B both use User ID "12" on different machines -> strict tenant isolation.
 * 2. One company with TWO ADMS machines -> check-in on Machine 1 + check-out on Machine 2 merge into 1 record.
 * 3. Module OFF -> HR APIs blocked (403), ADMS machine punches blocked (403), data preserved,
 *    and Mobile attendance continues working identically (even if employee was BIOMETRIC_ONLY);
 *    turning module back ON restores access & data seamlessly.
 * 4. Super Admin-only Serial Release -> HR cannot release/delete serial (403), non-Super-Admin blocked (403),
 *    Super Admin machines view exposes status & last contact ONLY (zero employee punches),
 *    Super Admin release logs actor/timestamp/reason, preserves all old punches with old company,
 *    and allows Company B to register & use the released serial cleanly.
 */
const DB_URL = String(process.env.DATABASE_URL || '');
const IS_SAFE_STAGING_DB =
  DB_URL.includes('staging') &&
  !DB_URL.includes('/businz_hrms?') &&
  !DB_URL.endsWith('/businz_hrms') &&
  !DB_URL.includes(':5432/');

const describeStaging = IS_SAFE_STAGING_DB ? describe : describe.skip;
if (IS_SAFE_STAGING_DB) {
  process.env.USE_REAL_DB_IN_TEST = 'true';
}

function signJwt(payload: Record<string, any>): string {
  return jwt.sign(payload, env.JWT_SECRET, { expiresIn: '1h' });
}

async function httpJson(
  baseUrl: string,
  method: string,
  path: string,
  token: string,
  body?: unknown
): Promise<{ status: number; body: any }> {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, body: json };
}

describeStaging('Biometric (ADMS) Multi-Company SaaS — Real Staging PostgreSQL Integration', () => {
  const app = createApp();
  let server: http.Server | null = null;
  let baseUrl = '';

  const runId = `SAAS${Date.now().toString(36).toUpperCase()}`;
  const companyA = 'company-a';
  let companyB = '';
  let createdTempCompanyB = false;

  const serialA1 = `ADMS-${runId}-A1`;
  const serialA2 = `ADMS-${runId}-A2`;
  const serialB1 = `ADMS-${runId}-B1`;
  const serialMove = `ADMS-${runId}-MV`;

  let devA1Id = '';
  let devA2Id = '';
  let devB1Id = '';
  let devMoveOldId = '';
  let devMoveNewId = '';

  let empAUuid = '';
  const empACode = `SA${runId.slice(-3)}-012`;
  let empBUuid = '';
  const empBCode = `SB${runId.slice(-3)}-012`;
  let ceoAUserId = '';
  let ceoBUserId = '';
  let superAdminUserId = '';

  let prevModA: boolean | null = null;
  let prevModB: boolean | null = null;
  let prevSettingsA: { syncStartDate: string; doubleTapGapMinutes: number; isEnabled: boolean } | null = null;
  let prevSettingsB: { syncStartDate: string; doubleTapGapMinutes: number; isEnabled: boolean } | null = null;
  let prevCode12OwnerA: { employee_id: string; biometric_code: string } | null = null;
  let prevCode12OwnerB: { employee_id: string; biometric_code: string } | null = null;

  let ceoAToken = '';
  let ceoBToken = '';
  let superAdminToken = '';

  async function setModuleState(companyId: string, enabled: boolean): Promise<void> {
    await runWithTenantContext(null, true, () =>
      moduleEntitlementService.setCompanyModule(companyId, 'biometric_adms', enabled, {
        email: 'staging-saas-test@businz.local',
        reason: `Staging SaaS test: set biometric_adms=${enabled}`,
        autoEnableDependencies: true,
      })
    );
  }

  beforeAll(async () => {
    server = http.createServer(app);
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Could not bind local server');
    baseUrl = `http://127.0.0.1:${addr.port}`;

    // Verify isolated staging DB + non-superuser NOBYPASSRLS role
    const idRes = await databasePool.query<{ db: string; bypass: boolean }>(
      `SELECT current_database() AS db, rolbypassrls AS bypass FROM pg_roles WHERE rolname = current_user`
    );
    expect(idRes.rows[0].db).toContain('staging');
    expect(idRes.rows[0].bypass).toBe(false);

    // Find a second active company in staging, or create an isolated temporary staging company B
    const compRes = await withTenantTransaction(null, true, async (client) =>
      client.query<{ id: string }>(
        `SELECT id FROM public.companies
         WHERE id <> $1 AND status <> 'ARCHIVED'
         ORDER BY created_at ASC LIMIT 1`,
        [companyA]
      )
    );
    if (compRes.rows[0]?.id) {
      companyB = compRes.rows[0].id;
    } else {
      companyB = `company-b-${runId.toLowerCase()}`;
      createdTempCompanyB = true;
      await withTenantTransaction(null, true, async (client) => {
        await client.query(
          `INSERT INTO public.companies (id, company_code, name, legal_name, display_name, status, is_grandfathered)
           VALUES ($1, $2, $3, $3, $3, 'ACTIVE', FALSE)`,
          [companyB, `CB${runId.slice(-4)}`, `Staging Tenant B ${runId}`]
        );
        const planRes = await client.query<{ id: string }>(
          `SELECT id FROM public.subscription_plans WHERE code = 'STANDARD' LIMIT 1`
        );
        if (planRes.rows[0]?.id) {
          await client.query(
            `INSERT INTO public.company_subscriptions (
               company_id, plan_id, status, is_grandfathered, current_period_start, current_period_end
             ) VALUES ($1, $2::uuid, 'ACTIVE', FALSE, NOW(), NOW() + INTERVAL '30 days')`,
            [companyB, planRes.rows[0].id]
          );
        }
      });
    }

    // Snapshot original biometric_adms entitlement for both companies
    // Also verify a fresh non-VRM company starts with biometric_adms OFF by default!
    const snapA = await tenantRepository.getCompanyEntitlementSnapshot(companyA);
    const snapB = await tenantRepository.getCompanyEntitlementSnapshot(companyB);
    prevModA = Boolean(snapA?.enabledModules?.includes('biometric_adms'));
    prevModB = Boolean(snapB?.enabledModules?.includes('biometric_adms'));
    if (createdTempCompanyB) {
      expect(prevModB).toBe(false);
    }

    // Snapshot settings
    const ovA = await biometricSyncRepository.getOverview(companyA);
    prevSettingsA = {
      syncStartDate: ovA.settings.syncStartDate,
      doubleTapGapMinutes: ovA.settings.doubleTapGapMinutes,
      isEnabled: ovA.settings.isEnabled,
    };
    const ovB = await biometricSyncRepository.getOverview(companyB);
    prevSettingsB = {
      syncStartDate: ovB.settings.syncStartDate,
      doubleTapGapMinutes: ovB.settings.doubleTapGapMinutes,
      isEnabled: ovB.settings.isEnabled,
    };

    const startDt = new Date(Date.now() - 20 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    await biometricSyncRepository.updateSettings(
      companyA,
      { syncStartDate: startDt, doubleTapGapMinutes: 2, isEnabled: true },
      'saas-staging-test'
    );
    await biometricSyncRepository.updateSettings(
      companyB,
      { syncStartDate: startDt, doubleTapGapMinutes: 2, isEnabled: true },
      'saas-staging-test'
    );

    // Enable biometric_adms on both companies for multi-company testing
    await setModuleState(companyA, true);
    await setModuleState(companyB, true);

    // Temporarily move aside any pre-existing mapping on biometric_code '12' so our test uses exact User ID "12"
    await withTenantTransaction(companyA, false, async (client) => {
      const existing = await client.query<{ employee_id: string; biometric_code: string }>(
        `SELECT employee_id, biometric_code FROM public.biometric_employee_mappings
         WHERE company_id = $1 AND LOWER(TRIM(biometric_code)) = '12' AND is_active = TRUE LIMIT 1`,
        [companyA]
      );
      if (existing.rows[0]) {
        prevCode12OwnerA = existing.rows[0];
        await client.query(
          `UPDATE public.biometric_employee_mappings SET biometric_code = NULL WHERE company_id = $1 AND employee_id = $2`,
          [companyA, existing.rows[0].employee_id]
        );
      }

      const roleRes = await client.query<{ id: string }>(
        `SELECT id FROM public.roles LIMIT 1`
      );
      const ins = await client.query<{ id: string }>(
        `INSERT INTO public.employees (
           company_id, role_id, employee_id, first_name, last_name, email, phone,
           designation, status, attendance_method, basic_salary, must_change_password
         ) VALUES ($1, $2, $3, 'SaasA', 'UserTwelve', $4, '9200000012', 'Engineer', 'Active', 'Face Attendance', 20000, FALSE) RETURNING id`,
        [companyA, roleRes.rows[0].id, empACode, `${runId.toLowerCase()}.a12@staging.local`]
      );
      empAUuid = ins.rows[0].id;
    });

    await withTenantTransaction(companyB, false, async (client) => {
      const existing = await client.query<{ employee_id: string; biometric_code: string }>(
        `SELECT employee_id, biometric_code FROM public.biometric_employee_mappings
         WHERE company_id = $1 AND LOWER(TRIM(biometric_code)) = '12' AND is_active = TRUE LIMIT 1`,
        [companyB]
      );
      if (existing.rows[0]) {
        prevCode12OwnerB = existing.rows[0];
        await client.query(
          `UPDATE public.biometric_employee_mappings SET biometric_code = NULL WHERE company_id = $1 AND employee_id = $2`,
          [companyB, existing.rows[0].employee_id]
        );
      }

      const roleRes = await client.query<{ id: string }>(
        `SELECT id FROM public.roles LIMIT 1`
      );
      const ins = await client.query<{ id: string }>(
        `INSERT INTO public.employees (
           company_id, role_id, employee_id, first_name, last_name, email, phone,
           designation, status, attendance_method, basic_salary, must_change_password
         ) VALUES ($1, $2, $3, 'SaasB', 'UserTwelve', $4, '9300000012', 'Operator', 'Active', 'Face Attendance', 20000, FALSE) RETURNING id`,
        [companyB, roleRes.rows[0].id, empBCode, `${runId.toLowerCase()}.b12@staging.local`]
      );
      empBUuid = ins.rows[0].id;
    });

    // Map BOTH Company A Employee AND Company B Employee to User ID "12"
    await biometricSyncRepository.upsertEmployeeMapping({
      companyId: companyA,
      employeeIdOrCode: empAUuid,
      input: { biometricCode: '12', allowedPunchSource: 'BOTH' },
      actor: 'saas-staging-test',
    });
    await biometricSyncRepository.upsertEmployeeMapping({
      companyId: companyB,
      employeeIdOrCode: empBUuid,
      input: { biometricCode: '12', allowedPunchSource: 'BOTH' },
      actor: 'saas-staging-test',
    });

    // Create real staging test SaaS users + company memberships (cleaned up in afterAll)
    // so authenticateToken verifies real DB identity & tenant memberships end-to-end!
    const ceoAEmail = `${runId.toLowerCase()}.ceoa@staging.local`;
    const ceoBEmail = `${runId.toLowerCase()}.ceob@staging.local`;
    const saEmail = `${runId.toLowerCase()}.superadmin@staging.local`;

    await withTenantTransaction(null, true, async (client) => {
      const uA = await client.query<{ id: string }>(
        `INSERT INTO public.users (email, full_name, password_hash, account_status, must_change_password, token_version)
         VALUES ($1, 'CEO Company A', 'staging-test-hash-not-for-login', 'ACTIVE', FALSE, 1) RETURNING id`,
        [ceoAEmail]
      );
      ceoAUserId = uA.rows[0].id;
      await client.query(
        `INSERT INTO public.company_memberships (user_id, company_id, employee_record_id, employee_code, role_key, role_label, status, is_default)
         VALUES ($1::uuid, $2, $3::uuid, $4, 'ceo', 'CEO', 'ACTIVE', TRUE)`,
        [ceoAUserId, companyA, empAUuid, empACode]
      );

      const uB = await client.query<{ id: string }>(
        `INSERT INTO public.users (email, full_name, password_hash, account_status, must_change_password, token_version)
         VALUES ($1, 'CEO Company B', 'staging-test-hash-not-for-login', 'ACTIVE', FALSE, 1) RETURNING id`,
        [ceoBEmail]
      );
      ceoBUserId = uB.rows[0].id;
      await client.query(
        `INSERT INTO public.company_memberships (user_id, company_id, employee_record_id, employee_code, role_key, role_label, status, is_default)
         VALUES ($1::uuid, $2, $3::uuid, $4, 'ceo', 'CEO', 'ACTIVE', TRUE)`,
        [ceoBUserId, companyB, empBUuid, empBCode]
      );

      const uSa = await client.query<{ id: string }>(
        `INSERT INTO public.users (email, full_name, password_hash, is_platform_super_admin, platform_role, account_status, must_change_password, token_version)
         VALUES ($1, 'Platform Super Admin', 'staging-test-hash-not-for-login', TRUE, 'PLATFORM_SUPER_ADMIN', 'ACTIVE', FALSE, 1) RETURNING id`,
        [saEmail]
      );
      superAdminUserId = uSa.rows[0].id;
    });

    // Sign real JWT tokens for Company A CEO, Company B CEO, and Platform Super Admin
    ceoAToken = signJwt({
      id: empAUuid,
      platformUserId: ceoAUserId,
      employeeId: empACode,
      email: ceoAEmail,
      name: 'CEO Company A',
      role: 'CEO',
      company_id: companyA,
      companyId: companyA,
      tokenVersion: 1,
    });
    ceoBToken = signJwt({
      id: empBUuid,
      platformUserId: ceoBUserId,
      employeeId: empBCode,
      email: ceoBEmail,
      name: 'CEO Company B',
      role: 'CEO',
      company_id: companyB,
      companyId: companyB,
      tokenVersion: 1,
    });
    superAdminToken = signJwt({
      id: superAdminUserId,
      platformUserId: superAdminUserId,
      email: saEmail,
      name: 'Platform Super Admin',
      role: 'Super Admin',
      isPlatformSuperAdmin: true,
      platformRole: 'PLATFORM_SUPER_ADMIN',
      company_id: 'platform',
      tokenVersion: 1,
    });
  }, 45_000);

  afterAll(async () => {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }

    const serialsA = [serialA1, serialA2, serialMove];
    const serialsB = [serialB1, serialMove];

    // Cleanup Company A test artifacts
    await withTenantTransaction(companyA, false, async (client) => {
      if (empAUuid) {
        await client.query(`DELETE FROM public.attendance_source_reviews WHERE company_id = $1 AND employee_id = $2`, [companyA, empAUuid]).catch(() => {});
        await client.query(`DELETE FROM public.biometric_employee_mappings WHERE company_id = $1 AND employee_id = $2`, [companyA, empAUuid]).catch(() => {});
        await client.query(`DELETE FROM public.attendance_punch_events WHERE company_id = $1 AND employee_id = $2`, [companyA, empAUuid]).catch(() => {});
        await client.query(`DELETE FROM public.attendance_records WHERE company_id = $1 AND employee_id = $2`, [companyA, empAUuid]).catch(() => {});
        await client.query(`DELETE FROM public.employees WHERE company_id = $1 AND id = $2`, [companyA, empAUuid]).catch(() => {});
      }
      await client.query(`DELETE FROM public.biometric_raw_punches WHERE company_id = $1 AND device_id = ANY($2::text[])`, [companyA, serialsA]).catch(() => {});
      await client.query(`DELETE FROM public.biometric_adms_parse_errors WHERE company_id = $1 AND serial_number = ANY($2::text[])`, [companyA, serialsA]).catch(() => {});
      await client.query(`DELETE FROM public.biometric_adms_security_alerts WHERE company_id = $1 AND serial_number = ANY($2::text[])`, [companyA, serialsA]).catch(() => {});
      await client.query(`DELETE FROM public.biometric_adms_devices WHERE company_id = $1 AND serial_number = ANY($2::text[])`, [companyA, serialsA]).catch(() => {});

      if (prevCode12OwnerA) {
        await client.query(
          `UPDATE public.biometric_employee_mappings SET biometric_code = $3 WHERE company_id = $1 AND employee_id = $2`,
          [companyA, prevCode12OwnerA.employee_id, prevCode12OwnerA.biometric_code]
        ).catch(() => {});
      }
    }).catch(() => {});

    // Cleanup Company B test artifacts
    if (companyB) {
      await withTenantTransaction(companyB, false, async (client) => {
        if (empBUuid) {
          await client.query(`DELETE FROM public.attendance_source_reviews WHERE company_id = $1 AND employee_id = $2`, [companyB, empBUuid]).catch(() => {});
          await client.query(`DELETE FROM public.biometric_employee_mappings WHERE company_id = $1 AND employee_id = $2`, [companyB, empBUuid]).catch(() => {});
          await client.query(`DELETE FROM public.attendance_punch_events WHERE company_id = $1 AND employee_id = $2`, [companyB, empBUuid]).catch(() => {});
          await client.query(`DELETE FROM public.attendance_records WHERE company_id = $1 AND employee_id = $2`, [companyB, empBUuid]).catch(() => {});
          await client.query(`DELETE FROM public.employees WHERE company_id = $1 AND id = $2`, [companyB, empBUuid]).catch(() => {});
        }
        await client.query(`DELETE FROM public.biometric_raw_punches WHERE company_id = $1 AND device_id = ANY($2::text[])`, [companyB, serialsB]).catch(() => {});
        await client.query(`DELETE FROM public.biometric_adms_parse_errors WHERE company_id = $1 AND serial_number = ANY($2::text[])`, [companyB, serialsB]).catch(() => {});
        await client.query(`DELETE FROM public.biometric_adms_security_alerts WHERE company_id = $1 AND serial_number = ANY($2::text[])`, [companyB, serialsB]).catch(() => {});
        await client.query(`DELETE FROM public.biometric_adms_devices WHERE company_id = $1 AND serial_number = ANY($2::text[])`, [companyB, serialsB]).catch(() => {});

        if (prevCode12OwnerB) {
          await client.query(
            `UPDATE public.biometric_employee_mappings SET biometric_code = $3 WHERE company_id = $1 AND employee_id = $2`,
            [companyB, prevCode12OwnerB.employee_id, prevCode12OwnerB.biometric_code]
          ).catch(() => {});
        }
      }).catch(() => {});
    }

    // Cleanup Super Admin serial release, test users, memberships & audit logs created by this test run
    const testUserIds = [ceoAUserId, ceoBUserId, superAdminUserId].filter(Boolean);
    const saEmail = `${runId.toLowerCase()}.superadmin@staging.local`;
    await withTenantTransaction(null, true, async (client) => {
      await client.query(`DELETE FROM public.biometric_adms_serial_releases WHERE serial_number = $1`, [serialMove]).catch(() => {});
      await client.query(`DELETE FROM public.biometric_adms_security_alerts WHERE serial_number = $1`, [serialMove]).catch(() => {});
      await client.query(`DELETE FROM public.super_admin_audit_logs WHERE actor_email IN ($1, 'staging-saas-test@businz.local')`, [saEmail]).catch(() => {});
      if (testUserIds.length > 0) {
        await client.query(`DELETE FROM public.company_memberships WHERE user_id = ANY($1::uuid[])`, [testUserIds]).catch(() => {});
        await client.query(`DELETE FROM public.users WHERE id = ANY($1::uuid[])`, [testUserIds]).catch(() => {});
      }
    }).catch(() => {});

    // Restore original module entitlement states and sync settings
    if (prevModA !== null) await setModuleState(companyA, prevModA).catch(() => {});
    if (prevSettingsA) await biometricSyncRepository.updateSettings(companyA, prevSettingsA, 'saas-staging-restore').catch(() => {});
    if (createdTempCompanyB && companyB) {
      await withTenantTransaction(null, true, async (client) => {
        await client.query(`DELETE FROM public.biometric_sync_settings WHERE company_id = $1`, [companyB]).catch(() => {});
        await client.query(`DELETE FROM public.company_module_entitlements WHERE company_id = $1`, [companyB]).catch(() => {});
        await client.query(`DELETE FROM public.company_subscriptions WHERE company_id = $1`, [companyB]).catch(() => {});
        await client.query(`DELETE FROM public.companies WHERE id = $1`, [companyB]).catch(() => {});
      }).catch(() => {});
    } else {
      if (prevModB !== null && companyB) await setModuleState(companyB, prevModB).catch(() => {});
      if (prevSettingsB && companyB) await biometricSyncRepository.updateSettings(companyB, prevSettingsB, 'saas-staging-restore').catch(() => {});
    }
  }, 45_000);

  it('isolates Company A and Company B when both use User ID 12 on different machines', async () => {
    const regA = await httpJson(baseUrl, 'POST', '/api/v1/biometric-sync/adms/devices', ceoAToken, {
      serialNumber: serialA1,
      deviceName: 'Company A Gate 1',
      deviceModel: 'eSSL AiFace Uranus',
    });
    expect(regA.status).toBe(201);
    devA1Id = regA.body.data.id;

    const regB = await httpJson(baseUrl, 'POST', '/api/v1/biometric-sync/adms/devices', ceoBToken, {
      serialNumber: serialB1,
      deviceName: 'Company B Reception',
      deviceModel: 'eSSL AiFace Uranus',
    });
    expect(regB.status).toBe(201);
    devB1Id = regB.body.data.id;

    const simA1 = new AdmsDeviceSimulator({ baseUrl, serialNumber: serialA1 });
    const simB1 = new AdmsDeviceSimulator({ baseUrl, serialNumber: serialB1 });

    // Both companies' machines push User ID "12" on the SAME date with DIFFERENT times
    const pushA = await simA1.pushAttlogLines([
      AdmsDeviceSimulator.formatAttlogLine({ biometricCode: '12', punchTime: '2026-12-22 09:05:00', status: '0' }),
      AdmsDeviceSimulator.formatAttlogLine({ biometricCode: '12', punchTime: '2026-12-22 18:10:00', status: '1' }),
    ]);
    expect(pushA.status).toBe(200);
    expect(pushA.body.trim()).toBe('OK:2');

    const pushB = await simB1.pushAttlogLines([
      AdmsDeviceSimulator.formatAttlogLine({ biometricCode: '12', punchTime: '2026-12-22 09:25:00', status: '0' }),
      AdmsDeviceSimulator.formatAttlogLine({ biometricCode: '12', punchTime: '2026-12-22 18:45:00', status: '1' }),
    ]);
    expect(pushB.status).toBe(200);
    expect(pushB.body.trim()).toBe('OK:2');

    // Verify Company A attendance belongs strictly to Company A's employee & punches (09:05 -> 18:10)
    const attA = await withTenantTransaction(companyA, false, async (client) =>
      client.query(
        `SELECT check_in, check_out, check_in_source, check_out_source
         FROM public.attendance_records
         WHERE company_id = $1 AND employee_id = $2 AND shift_date = '2026-12-22'`,
        [companyA, empAUuid]
      )
    );
    expect(attA.rows).toHaveLength(1);
    expect(new Date(attA.rows[0].check_in).toISOString()).toBe('2026-12-22T03:35:00.000Z');
    expect(new Date(attA.rows[0].check_out).toISOString()).toBe('2026-12-22T12:40:00.000Z');

    // Verify Company B attendance belongs strictly to Company B's employee & punches (09:25 -> 18:45)
    const attB = await withTenantTransaction(companyB, false, async (client) =>
      client.query(
        `SELECT check_in, check_out, check_in_source, check_out_source
         FROM public.attendance_records
         WHERE company_id = $1 AND employee_id = $2 AND shift_date = '2026-12-22'`,
        [companyB, empBUuid]
      )
    );
    expect(attB.rows).toHaveLength(1);
    expect(new Date(attB.rows[0].check_in).toISOString()).toBe('2026-12-22T03:55:00.000Z');
    expect(new Date(attB.rows[0].check_out).toISOString()).toBe('2026-12-22T13:15:00.000Z');

    // Strict RLS check: Company A cannot see Company B's device or punches
    const listA = await httpJson(baseUrl, 'GET', '/api/v1/biometric-sync/adms/devices', ceoAToken);
    expect(listA.status).toBe(200);
    expect(listA.body.data.devices.some((d: any) => d.serialNumber === serialA1)).toBe(true);
    expect(listA.body.data.devices.some((d: any) => d.serialNumber === serialB1)).toBe(false);
  });

  it('merges punches from TWO machines in ONE company into a single daily attendance record', async () => {
    const regA2 = await httpJson(baseUrl, 'POST', '/api/v1/biometric-sync/adms/devices', ceoAToken, {
      serialNumber: serialA2,
      deviceName: 'Company A Gate 2 (Back Exit)',
      deviceModel: 'eSSL AiFace Uranus',
    });
    expect(regA2.status).toBe(201);
    devA2Id = regA2.body.data.id;

    const simA1 = new AdmsDeviceSimulator({ baseUrl, serialNumber: serialA1 });
    const simA2 = new AdmsDeviceSimulator({ baseUrl, serialNumber: serialA2 });

    // Morning check-in at Machine 1 (09:00 AM IST)
    const inRes = await simA1.pushAttlogLines([
      AdmsDeviceSimulator.formatAttlogLine({ biometricCode: '12', punchTime: '2026-12-23 09:00:00', status: '0' }),
    ]);
    expect(inRes.status).toBe(200);

    // Evening check-out at Machine 2 (06:15 PM IST)
    const outRes = await simA2.pushAttlogLines([
      AdmsDeviceSimulator.formatAttlogLine({ biometricCode: '12', punchTime: '2026-12-23 18:15:00', status: '1' }),
    ]);
    expect(outRes.status).toBe(200);

    const att = await withTenantTransaction(companyA, false, async (client) =>
      client.query(
        `SELECT check_in, check_out, working_hours, check_in_source, check_out_source
         FROM public.attendance_records
         WHERE company_id = $1 AND employee_id = $2 AND shift_date = '2026-12-23'`,
        [companyA, empAUuid]
      )
    );
    expect(att.rows).toHaveLength(1);
    expect(new Date(att.rows[0].check_in).toISOString()).toBe('2026-12-23T03:30:00.000Z');
    expect(new Date(att.rows[0].check_out).toISOString()).toBe('2026-12-23T12:45:00.000Z');
    expect(Number(att.rows[0].working_hours)).toBeGreaterThan(8);
    expect(att.rows[0].check_in_source).toBe('Biometric');
    expect(att.rows[0].check_out_source).toBe('Biometric');

    // Both machines' raw punches preserved
    const rawDevs = await withTenantTransaction(companyA, false, async (client) =>
      client.query<{ device_id: string }>(
        `SELECT DISTINCT device_id FROM public.biometric_raw_punches
         WHERE company_id = $1 AND biometric_code = '12' AND punch_local_date = '2026-12-23'
         ORDER BY device_id`,
        [companyA]
      )
    );
    expect(rawDevs.rows.map((r) => r.device_id).sort()).toEqual([serialA1, serialA2].sort());
  });

  it('blocks APIs and device punches when module is OFF, preserves data, and keeps Mobile attendance working normally', async () => {
    // Set Employee A to BIOMETRIC_ONLY first to verify Mobile punch is NEVER stranded when module is turned OFF!
    await biometricSyncRepository.upsertEmployeeMapping({
      companyId: companyA,
      employeeIdOrCode: empAUuid,
      input: { biometricCode: '12', allowedPunchSource: 'BIOMETRIC_ONLY' },
      actor: 'saas-staging-test',
    });

    // Turn Biometric (ADMS) OFF for Company A
    await setModuleState(companyA, false);

    // 1. All HR / CEO Biometric APIs must be blocked with 403 MODULE_NOT_ENABLED
    const ovOff = await httpJson(baseUrl, 'GET', '/api/v1/biometric-sync/overview', ceoAToken);
    expect(ovOff.status).toBe(403);
    expect(ovOff.body?.error?.code).toBe('MODULE_NOT_ENABLED');

    const devOff = await httpJson(baseUrl, 'GET', '/api/v1/biometric-sync/adms/devices', ceoAToken);
    expect(devOff.status).toBe(403);
    expect(devOff.body?.error?.code).toBe('MODULE_NOT_ENABLED');

    const mapOff = await httpJson(baseUrl, 'GET', '/api/v1/biometric-sync/mappings', ceoAToken);
    expect(mapOff.status).toBe(403);

    // 2. Machine ADMS pushes & heartbeats must be blocked with 403 MODULE_DISABLED
    const simA1 = new AdmsDeviceSimulator({ baseUrl, serialNumber: serialA1 });
    const hbOff = await simA1.heartbeat();
    expect(hbOff.status).toBe(403);
    expect(hbOff.body).toContain('MODULE_DISABLED');

    const pushOff = await simA1.pushAttlogLines([
      AdmsDeviceSimulator.formatAttlogLine({ biometricCode: '12', punchTime: '2026-12-24 09:10:00', status: '0' }),
    ]);
    expect(pushOff.status).toBe(403);
    expect(pushOff.body).toContain('MODULE_DISABLED');

    // 3. Existing biometric data MUST still be preserved (not deleted!)
    const preserved = await withTenantTransaction(companyA, false, async (client) => {
      const pCnt = await client.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM public.biometric_raw_punches
         WHERE company_id = $1 AND device_id IN ($2, $3)`,
        [companyA, serialA1, serialA2]
      );
      const dCnt = await client.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM public.biometric_adms_devices
         WHERE company_id = $1 AND serial_number IN ($2, $3) AND released_at IS NULL`,
        [companyA, serialA1, serialA2]
      );
      return { punches: Number(pCnt.rows[0].cnt), devices: Number(dCnt.rows[0].cnt) };
    });
    expect(preserved.punches).toBeGreaterThanOrEqual(4);
    expect(preserved.devices).toBe(2);

    // 4. Mobile attendance MUST work identically while Biometric (ADMS) is OFF!
    const mobileIn = await runWithTenantContext(companyA, false, () =>
      attendanceRepository.recordPunch({
        employeeId: empACode,
        companyId: companyA,
        type: 'IN',
        method: 'Face Scan',
        inGeofence: true,
        locationLat: 13.151968,
        locationLng: 80.208605,
        photoBase64: 'data:image/jpeg;base64,' + 'M'.repeat(120),
        bypassShiftWindow: true,
      })
    );
    expect(mobileIn).toBeTruthy();
    expect(mobileIn.checkIn).toBeTruthy();
    expect(mobileIn.checkInSource).toBe('Mobile');

    // 5. Turn Biometric (ADMS) back ON -> existing machines, mappings & pushes work immediately!
    await setModuleState(companyA, true);
    await biometricSyncRepository.upsertEmployeeMapping({
      companyId: companyA,
      employeeIdOrCode: empAUuid,
      input: { biometricCode: '12', allowedPunchSource: 'BOTH' },
      actor: 'saas-staging-test',
    });

    const devBackOn = await httpJson(baseUrl, 'GET', '/api/v1/biometric-sync/adms/devices', ceoAToken);
    expect(devBackOn.status).toBe(200);
    expect(devBackOn.body.data.devices.some((d: any) => d.serialNumber === serialA1)).toBe(true);

    const hbBackOn = await simA1.heartbeat();
    expect(hbBackOn.status).toBe(200);
    expect(hbBackOn.body.trim()).toBe('OK');
  });

  it('enforces Super Admin-only serial release with audit trail, privacy-only machines view, and old punch preservation', async () => {
    // 1. Company A registers SN_MOVE and syncs a punch
    const regOld = await httpJson(baseUrl, 'POST', '/api/v1/biometric-sync/adms/devices', ceoAToken, {
      serialNumber: serialMove,
      deviceName: 'Portable Uranus Machine',
      deviceModel: 'eSSL AiFace Uranus',
    });
    expect(regOld.status).toBe(201);
    devMoveOldId = regOld.body.data.id;

    const simMove = new AdmsDeviceSimulator({ baseUrl, serialNumber: serialMove });
    const oldPush = await simMove.pushAttlogLines([
      AdmsDeviceSimulator.formatAttlogLine({ biometricCode: '12', punchTime: '2026-12-21 09:12:00', status: '0' }),
    ]);
    expect(oldPush.status).toBe(200);
    expect(oldPush.body.trim()).toBe('OK:1');

    // 2. Company B cannot register serialMove while Company A owns it (generic 409, never leaks Company A!)
    const hijackRes = await httpJson(baseUrl, 'POST', '/api/v1/biometric-sync/adms/devices', ceoBToken, {
      serialNumber: serialMove,
      deviceName: 'Company B Claim',
    });
    expect(hijackRes.status).toBe(409);
    expect(hijackRes.body?.error?.message).not.toContain(companyA);
    expect(hijackRes.body?.error?.message).not.toContain('Portable Uranus Machine');

    // 3. Company A HR/CEO CANNOT release/delete the serial themselves (403 SERIAL_RELEASE_SUPER_ADMIN_ONLY)
    const hrDelete = await httpJson(
      baseUrl,
      'DELETE',
      `/api/v1/biometric-sync/adms/devices/${devMoveOldId}`,
      ceoAToken
    );
    expect(hrDelete.status).toBe(403);
    expect(hrDelete.body?.error?.code).toBe('SERIAL_RELEASE_SUPER_ADMIN_ONLY');

    // 4. Company CEO CANNOT access Super Admin machine list or release endpoint (403 PLATFORM_SUPER_ADMIN_REQUIRED)
    const ceoSaList = await httpJson(baseUrl, 'GET', '/api/v1/saas/biometric-devices', ceoAToken);
    expect(ceoSaList.status).toBe(403);
    const ceoSaRelease = await httpJson(
      baseUrl,
      'POST',
      `/api/v1/saas/biometric-devices/${devMoveOldId}/release`,
      ceoAToken,
      { reason: 'Unauthorized attempt' }
    );
    expect(ceoSaRelease.status).toBe(403);

    // 5. Super Admin machine list shows status & last contact ONLY — NEVER employee punches!
    const saListBefore = await httpJson(baseUrl, 'GET', '/api/v1/saas/biometric-devices', superAdminToken);
    expect(saListBefore.status).toBe(200);
    const moveRow = saListBefore.body.data.devices.find((d: any) => d.id === devMoveOldId);
    expect(moveRow).toBeTruthy();
    expect(moveRow.companyId).toBe(companyA);
    expect(moveRow.status).toBe('ENABLED');
    expect(moveRow.lastContactAt).toBeTruthy();
    // Strict privacy check: zero punch or employee fields present!
    expect('lastPunchAt' in moveRow).toBe(false);
    expect('punches' in moveRow).toBe(false);
    expect(JSON.stringify(saListBefore.body.data)).not.toContain(empACode);
    expect(JSON.stringify(saListBefore.body.data)).not.toContain('UserTwelve');

    // 6. Super Admin releases serialMove with audit reason
    const relRes = await httpJson(
      baseUrl,
      'POST',
      `/api/v1/saas/biometric-devices/${devMoveOldId}/release`,
      superAdminToken,
      { reason: 'Machine physically moved from Company A to Company B' }
    );
    const expectedSaEmail = `${runId.toLowerCase()}.superadmin@staging.local`;
    expect(relRes.status).toBe(200);
    expect(relRes.body.data.serialNumber).toBe(serialMove);
    expect(relRes.body.data.previousCompanyId).toBe(companyA);
    expect(relRes.body.data.releasedBy).toBe(expectedSaEmail);
    expect(relRes.body.data.releasedAt).toBeTruthy();

    // Verify Super Admin release history log captured actor, timestamp, old company, and reason
    const saListAfter = await httpJson(baseUrl, 'GET', '/api/v1/saas/biometric-devices', superAdminToken);
    expect(saListAfter.status).toBe(200);
    const historyEntry = saListAfter.body.data.releaseHistory.find(
      (h: any) => h.serialNumber === serialMove && h.previousCompanyId === companyA
    );
    expect(historyEntry).toBeTruthy();
    expect(historyEntry.releasedBy).toBe(expectedSaEmail);
    expect(historyEntry.releaseReason).toContain('moved from Company A to Company B');

    // While released and unregistered, machine push MUST be rejected (403 UNREGISTERED_DEVICE)
    const midPush = await simMove.heartbeat();
    expect(midPush.status).toBe(403);
    expect(midPush.body).toContain('UNREGISTERED_DEVICE');

    // 7. Company B can now register serialMove cleanly!
    const regNew = await httpJson(baseUrl, 'POST', '/api/v1/biometric-sync/adms/devices', ceoBToken, {
      serialNumber: serialMove,
      deviceName: 'Company B Moved Uranus',
      deviceModel: 'eSSL AiFace Uranus',
    });
    expect(regNew.status).toBe(201);
    devMoveNewId = regNew.body.data.id;
    expect(devMoveNewId).not.toBe(devMoveOldId);

    // Machine now pushes under Company B
    const newPush = await simMove.pushAttlogLines([
      AdmsDeviceSimulator.formatAttlogLine({ biometricCode: '12', punchTime: '2026-12-24 09:18:00', status: '0' }),
    ]);
    expect(newPush.status).toBe(200);
    expect(newPush.body.trim()).toBe('OK:1');

    // 8. Verify old punches STAYED with Company A, and new punch went strictly to Company B!
    const oldCompanyPunches = await withTenantTransaction(companyA, false, async (client) =>
      client.query(
        `SELECT punch_local_date, biometric_code FROM public.biometric_raw_punches
         WHERE company_id = $1 AND device_id = $2`,
        [companyA, serialMove]
      )
    );
    expect(oldCompanyPunches.rows).toHaveLength(1);
    expect(String(oldCompanyPunches.rows[0].punch_local_date).slice(0, 10)).toBe('2026-12-21');

    const newCompanyPunches = await withTenantTransaction(companyB, false, async (client) =>
      client.query(
        `SELECT punch_local_date, biometric_code FROM public.biometric_raw_punches
         WHERE company_id = $1 AND device_id = $2`,
        [companyB, serialMove]
      )
    );
    expect(newCompanyPunches.rows).toHaveLength(1);
    expect(String(newCompanyPunches.rows[0].punch_local_date).slice(0, 10)).toBe('2026-12-24');
  }, 45_000);
});
