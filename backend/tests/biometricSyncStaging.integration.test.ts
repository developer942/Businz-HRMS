import http from 'node:http';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createApp } from '../src/app.js';
import { databasePool, withTenantTransaction, runWithTenantContext } from '../src/config/database.js';
import { biometricSyncRepository } from '../src/repositories/biometricSyncRepository.js';
import { attendanceRepository } from '../src/repositories/attendanceRepository.js';
import { moduleEntitlementService } from '../src/services/moduleEntitlementService.js';
import { tenantRepository } from '../src/repositories/tenantRepository.js';

/**
 * Real Staging PostgreSQL Integration Test Suite for Part A + Part C.
 * Runs ONLY when DATABASE_URL points strictly to a staging database (never live!).
 * Uses zero extra HTTP test libraries (ephemeral 127.0.0.1:0 Node http.Server + native fetch).
 */
const DB_URL = String(process.env.DATABASE_URL || '');
const IS_SAFE_STAGING_DB =
  DB_URL.includes('staging') &&
  !DB_URL.includes('/businz_hrms?') &&
  !DB_URL.endsWith('/businz_hrms') &&
  !DB_URL.includes(':5432/');

const describeStaging = IS_SAFE_STAGING_DB ? describe : describe.skip;

async function postJson(
  baseUrl: string,
  path: string,
  body: unknown,
  headers: Record<string, string> = {}
): Promise<{ status: number; body: any; headers: Headers }> {
  const res = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, body: json, headers: res.headers };
}

describeStaging('Biometric eTimeTrackLite Sync — Real Staging PostgreSQL Integration', () => {
  const app = createApp();
  let server: http.Server | null = null;
  let baseUrl = '';

  const runSuffix = `bio${Date.now().toString(36)}`;
  const companyA = 'company-a';
  let companyB = '';
  let createdTempCompanyB = false;
  let empAUuid = '';
  const empACode = `TEST-${runSuffix.toUpperCase()}-A`;
  let empNightUuid = '';
  const empNightCode = `TEST-${runSuffix.toUpperCase()}-N`;
  let empComboUuid = '';
  const empComboCode = `TEST-${runSuffix.toUpperCase()}-C`;
  let nightShiftId = '';
  let keyA = '';
  let keyARotated = '';
  let keyB = '';
  let prevSettingsA: { syncStartDate: string; doubleTapGapMinutes: number; isEnabled: boolean } | null = null;
  let prevModA: boolean | null = null;
  let prevModB: boolean | null = null;

  beforeAll(async () => {
    // 0. Start ephemeral local HTTP server on 127.0.0.1:0
    server = http.createServer(app);
    await new Promise<void>((resolve) => {
      server!.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind ephemeral server');
    baseUrl = `http://127.0.0.1:${addr.port}`;

    // 1. Verify we are strictly on staging DB and non-superuser NOBYPASSRLS role
    const idRes = await databasePool.query<{ db: string; usr: string; bypass: boolean }>(
      `SELECT current_database() AS db, current_user AS usr, rolbypassrls AS bypass
       FROM pg_roles WHERE rolname = current_user`
    );
    expect(idRes.rows[0].db).toContain('staging');
    expect(idRes.rows[0].bypass).toBe(false);

    // 2. Find a second real company in staging or create a temporary test company B
    const compRes = await withTenantTransaction(null, true, async (client) => {
      return client.query<{ id: string }>(
        `SELECT id FROM public.companies WHERE id <> $1 AND status <> 'ARCHIVED' ORDER BY created_at ASC LIMIT 1`,
        [companyA]
      );
    });
    if (compRes.rows[0]?.id) {
      companyB = compRes.rows[0].id;
    } else {
      companyB = `test-company-b-${runSuffix}`;
      createdTempCompanyB = true;
      await withTenantTransaction(null, true, async (client) => {
        await client.query(
          `INSERT INTO public.companies (id, company_code, name, legal_name, display_name, status, is_grandfathered)
           VALUES ($1, $2, $3, $3, $3, 'ACTIVE', FALSE)`,
          [companyB, `CB${runSuffix.slice(-4).toUpperCase()}`, `Staging Sync B ${runSuffix}`]
        );
      });
    }

    const existingOverviewA = await biometricSyncRepository.getOverview(companyA);
    prevSettingsA = {
      syncStartDate: existingOverviewA.settings.syncStartDate,
      doubleTapGapMinutes: existingOverviewA.settings.doubleTapGapMinutes,
      isEnabled: existingOverviewA.settings.isEnabled,
    };

    const snapA = await tenantRepository.getCompanyEntitlementSnapshot(companyA);
    const snapB = await tenantRepository.getCompanyEntitlementSnapshot(companyB);
    prevModA = Boolean(snapA?.enabledModules?.includes('biometric_adms'));
    prevModB = Boolean(snapB?.enabledModules?.includes('biometric_adms'));
    await runWithTenantContext(null, true, () =>
      moduleEntitlementService.setCompanyModule(companyA, 'biometric_adms', true, {
        email: 'bio-sync-staging-test@businz.local',
        reason: 'Enable biometric_adms for biometric sync staging test',
        autoEnableDependencies: true,
      })
    );
    await runWithTenantContext(null, true, () =>
      moduleEntitlementService.setCompanyModule(companyB, 'biometric_adms', true, {
        email: 'bio-sync-staging-test@businz.local',
        reason: 'Enable biometric_adms for biometric sync staging test',
        autoEnableDependencies: true,
      })
    );

    await biometricSyncRepository.updateSettings(
      companyA,
      { syncStartDate: '2026-12-20', doubleTapGapMinutes: 2, isEnabled: true },
      'staging-test'
    );

    // 3. Create isolated temporary staging test employees & night shift in company-a
    await withTenantTransaction(companyA, false, async (client) => {
      const roleRes = await client.query<{ role_id: string }>(
        `SELECT role_id FROM public.employees WHERE company_id = $1 AND role_id IS NOT NULL LIMIT 1`,
        [companyA]
      );
      const roleId = roleRes.rows[0]?.role_id;
      if (!roleId) throw new Error('No existing employee role_id found in staging company-a');

      const shIns = await client.query<{ id: string }>(
        `INSERT INTO public.shifts (
           company_id, shift_name, start_time, end_time, break_duration_mins, working_hours, grace_period_mins, color
         ) VALUES ($1, $2, '22:00', '07:00', 60, 8, 15, '#1E293B')
         RETURNING id`,
        [companyA, `Night Shift ${runSuffix}`]
      );
      nightShiftId = shIns.rows[0].id;

      const e1 = await client.query<{ id: string }>(
        `INSERT INTO public.employees (
           company_id, role_id, employee_id, first_name, last_name, email, phone,
           designation, status, attendance_method, basic_salary
         ) VALUES (
           $1, $2, $3, 'BioTest', 'DayWorker', $4, '9000000001',
           'Technician', 'Active', 'Face Attendance', 18000
         ) RETURNING id`,
        [companyA, roleId, empACode, `${runSuffix}.a@staging.local`]
      );
      empAUuid = e1.rows[0].id;

      const e2 = await client.query<{ id: string }>(
        `INSERT INTO public.employees (
           company_id, role_id, employee_id, first_name, last_name, email, phone,
           designation, status, attendance_method, work_shift, basic_salary
         ) VALUES (
           $1, $2, $3, 'BioTest', 'NightWorker', $4, '9000000002',
           'Operator', 'Active', 'Biometric Fingerprint', $5, 18000
         ) RETURNING id`,
        [companyA, roleId, empNightCode, `${runSuffix}.n@staging.local`, `Night Shift ${runSuffix}`]
      );
      empNightUuid = e2.rows[0].id;

      const e3 = await client.query<{ id: string }>(
        `INSERT INTO public.employees (
           company_id, role_id, employee_id, first_name, last_name, email, phone,
           designation, status, attendance_method, basic_salary
         ) VALUES (
           $1, $2, $3, 'BioTest', 'ComboWorker', $4, '9000000003',
           'Engineer', 'Active', 'Face Attendance', 18000
         ) RETURNING id`,
        [companyA, roleId, empComboCode, `${runSuffix}.c@staging.local`]
      );
      empComboUuid = e3.rows[0].id;
    });

    const genA = await biometricSyncRepository.generateOrRotateKey(companyA, 'staging-test', 'Test Key A');
    keyA = genA.apiKey;
    const genB = await biometricSyncRepository.generateOrRotateKey(companyB, 'staging-test', 'Test Key B');
    keyB = genB.apiKey;
  }, 45_000);

  afterAll(async () => {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }

    const testEmpIds = [empAUuid, empNightUuid, empComboUuid].filter(Boolean);
    if (testEmpIds.length > 0) {
      await withTenantTransaction(companyA, false, async (client) => {
        await client.query(`DELETE FROM public.attendance_source_reviews WHERE company_id = $1 AND employee_id = ANY($2::uuid[])`, [companyA, testEmpIds]).catch(() => {});
        await client.query(`DELETE FROM public.biometric_raw_punches WHERE company_id = $1 AND source_table LIKE $2`, [companyA, `%${runSuffix}%`]).catch(() => {});
        await client.query(`DELETE FROM public.biometric_employee_mappings WHERE company_id = $1 AND employee_id = ANY($2::uuid[])`, [companyA, testEmpIds]).catch(() => {});
        await client.query(`DELETE FROM public.attendance_punch_events WHERE company_id = $1 AND employee_id = ANY($2::uuid[])`, [companyA, testEmpIds]).catch(() => {});
        await client.query(`DELETE FROM public.attendance_records WHERE company_id = $1 AND employee_id = ANY($2::uuid[])`, [companyA, testEmpIds]).catch(() => {});
        await client.query(`DELETE FROM public.employees WHERE company_id = $1 AND id = ANY($2::uuid[])`, [companyA, testEmpIds]).catch(() => {});
        if (nightShiftId) {
          await client.query(`DELETE FROM public.shifts WHERE company_id = $1 AND id = $2`, [companyA, nightShiftId]).catch(() => {});
        }
        await client.query(`DELETE FROM public.biometric_sync_keys WHERE company_id = $1 AND created_by = 'staging-test'`, [companyA]).catch(() => {});
      }).catch(() => {});
    }

    if (prevSettingsA) {
      await biometricSyncRepository.updateSettings(companyA, prevSettingsA, 'staging-test-restore').catch(() => {});
    }

    if (companyB) {
      await withTenantTransaction(companyB, false, async (client) => {
        await client.query(`DELETE FROM public.biometric_raw_punches WHERE company_id = $1 AND source_table LIKE $2`, [companyB, `%${runSuffix}%`]).catch(() => {});
        await client.query(`DELETE FROM public.biometric_sync_keys WHERE company_id = $1 AND created_by = 'staging-test'`, [companyB]).catch(() => {});
      }).catch(() => {});
    }

    if (prevModA !== null) {
      await runWithTenantContext(null, true, () =>
        moduleEntitlementService.setCompanyModule(companyA, 'biometric_adms', prevModA!, {
          email: 'bio-sync-staging-test@businz.local',
          reason: 'Restore biometric_adms after staging test',
          autoEnableDependencies: true,
        })
      ).catch(() => {});
    }
    if (createdTempCompanyB && companyB) {
      await withTenantTransaction(null, true, async (client) => {
        await client.query(`DELETE FROM public.biometric_sync_settings WHERE company_id = $1`, [companyB]).catch(() => {});
        await client.query(`DELETE FROM public.company_module_entitlements WHERE company_id = $1`, [companyB]).catch(() => {});
        await client.query(`DELETE FROM public.companies WHERE id = $1`, [companyB]).catch(() => {});
      }).catch(() => {});
    } else if (prevModB !== null && companyB) {
      await runWithTenantContext(null, true, () =>
        moduleEntitlementService.setCompanyModule(companyB, 'biometric_adms', prevModB!, {
          email: 'bio-sync-staging-test@businz.local',
          reason: 'Restore biometric_adms after staging test',
          autoEnableDependencies: true,
        })
      ).catch(() => {});
    }
    await withTenantTransaction(null, true, async (client) => {
      await client.query(`DELETE FROM public.super_admin_audit_logs WHERE actor_email = 'bio-sync-staging-test@businz.local'`).catch(() => {});
    }).catch(() => {});
  }, 45_000);

  it('rejects missing, wrong, and revoked sync keys with 401 and accepts valid key on ping', async () => {
    const noKey = await postJson(baseUrl, '/api/v1/biometric-sync/ping', {});
    expect(noKey.status).toBe(401);

    const badKey = await postJson(
      baseUrl,
      '/api/v1/biometric-sync/ping',
      {},
      { 'X-Biometric-Sync-Key': 'bhrm_bio_' + '0'.repeat(64) }
    );
    expect(badKey.status).toBe(401);

    const okPing = await postJson(
      baseUrl,
      '/api/v1/biometric-sync/ping',
      {},
      { 'X-Biometric-Sync-Key': keyA }
    );
    expect(okPing.status).toBe(200);
    expect(okPing.body.success).toBe(true);
    expect(okPing.body.data.syncStartDate).toBe('2026-12-20');
    expect(okPing.body.data.doubleTapGapMinutes).toBe(2);

    // Rotate key -> old keyA must immediately return 401!
    const rotated = await biometricSyncRepository.generateOrRotateKey(companyA, 'staging-test', 'Test Key A Rotated');
    keyARotated = rotated.apiKey;
    expect(keyARotated.length).toBeGreaterThanOrEqual(73);

    const oldKeyRes = await postJson(
      baseUrl,
      '/api/v1/biometric-sync/ping',
      {},
      { 'X-Biometric-Sync-Key': keyA }
    );
    expect(oldKeyRes.status).toBe(401);

    const newKeyRes = await postJson(
      baseUrl,
      '/api/v1/biometric-sync/ping',
      {},
      { 'X-Biometric-Sync-Key': keyARotated }
    );
    expect(newKeyRes.status).toBe(200);
  });

  it('enforces deduplication, month/year rollover log IDs, sync start date, unmatched -> map -> reprocess', async () => {
    const unmappedCode = `BIO_${runSuffix}_1`;
    const tableDec = `DeviceLogs_12_2026_${runSuffix}`;
    const tableJan = `DeviceLogs_01_2027_${runSuffix}`;

    const batchPayload = {
      source: 'etimetracklite',
      sourceType: 'sql_server',
      punches: [
        { sourceTable: tableDec, sourceLogId: '99', biometricCode: unmappedCode, punchTime: '2026-12-18 09:00:00', deviceId: 'DEV-1' },
        { sourceTable: tableDec, sourceLogId: '1', biometricCode: unmappedCode, punchTime: '2026-12-22 09:05:00', deviceId: 'DEV-1' },
        { sourceTable: tableJan, sourceLogId: '1', biometricCode: unmappedCode, punchTime: '2027-01-02 09:03:00', deviceId: 'DEV-1' },
      ],
    };

    const first = await postJson(baseUrl, '/api/v1/biometric-sync/punches', batchPayload, {
      'X-Biometric-Sync-Key': keyARotated,
    });
    expect(first.status).toBe(200);
    expect(first.body.data.inserted).toBe(3);
    expect(first.body.data.duplicates).toBe(0);
    expect(first.body.data.unmatched).toBe(3);

    // Resend exact same batch -> 100% deduplicated via ON CONFLICT DO NOTHING
    const second = await postJson(baseUrl, '/api/v1/biometric-sync/punches', batchPayload, {
      'X-Biometric-Sync-Key': keyARotated,
    });
    expect(second.status).toBe(200);
    expect(second.body.data.inserted).toBe(0);
    expect(second.body.data.duplicates).toBe(3);

    // Map code -> empAUuid: auto-reprocesses unmatched punches!
    const mapped = await biometricSyncRepository.upsertEmployeeMapping({
      companyId: companyA,
      employeeIdOrCode: empAUuid,
      input: { biometricCode: unmappedCode, allowedPunchSource: 'BOTH' },
      actor: 'staging-test',
    });
    expect(mapped.reprocessed.total).toBe(3);
    expect(mapped.reprocessed.processed).toBe(2);
    expect(mapped.reprocessed.skippedBeforeStartDate).toBe(1);

    const rows = await withTenantTransaction(companyA, false, async (client) => {
      const r = await client.query(
        `SELECT shift_date, check_in_source, method FROM public.attendance_records
         WHERE company_id = $1 AND employee_id = $2 ORDER BY shift_date ASC`,
        [companyA, empAUuid]
      );
      return r.rows;
    });
    expect(rows.map((r) => String(r.shift_date).slice(0, 10))).toEqual(['2026-12-22', '2027-01-02']);
    expect(rows[0].check_in_source).toBe('Biometric');
    expect(rows[0].method).toBe('Biometric');
  });

  it('handles double-tap gap, provisional biometric checkout + Mobile Punch Out merge, and night shift', async () => {
    const bioCodeA = `BIO_${runSuffix}_1`;
    const bioCodeNight = `BIO_${runSuffix}_N`;
    const bioCodeCombo = `BIO_${runSuffix}_C`;
    const tableDec = `DeviceLogs_12_2026_${runSuffix}`;

    // Night worker has attendance_method = 'Biometric Fingerprint' -> MUST default to BOTH!
    await biometricSyncRepository.upsertEmployeeMapping({
      companyId: companyA,
      employeeIdOrCode: empNightUuid,
      input: { biometricCode: bioCodeNight },
      actor: 'staging-test',
    });
    await biometricSyncRepository.upsertEmployeeMapping({
      companyId: companyA,
      employeeIdOrCode: empComboUuid,
      input: { biometricCode: bioCodeCombo },
      actor: 'staging-test',
    });

    const listMap = await biometricSyncRepository.listEmployeeMappings(companyA);
    const nightEmpMap = listMap.employees.find((e) => e.id === empNightUuid);
    expect(nightEmpMap?.allowedPunchSource).toBe('BOTH');

    // 1. Day worker on 2026-12-23: 09:00 IN, 09:01:30 double-tap (<2m), 13:00 provisional biometric checkout
    const res1 = await postJson(
      baseUrl,
      '/api/v1/biometric-sync/punches',
      {
        punches: [
          { sourceTable: tableDec, sourceLogId: '201', biometricCode: bioCodeA, punchTime: '2026-12-23 09:00:00' },
          { sourceTable: tableDec, sourceLogId: '202', biometricCode: bioCodeA, punchTime: '2026-12-23 09:01:30' },
          { sourceTable: tableDec, sourceLogId: '203', biometricCode: bioCodeA, punchTime: '2026-12-23 13:00:00' },
        ],
      },
      { 'X-Biometric-Sync-Key': keyARotated }
    );
    expect(res1.status).toBe(200);
    expect(res1.body.data.skippedDoubleTap).toBe(1);
    expect(res1.body.data.processed).toBe(2);

    // Shift status for existing APK stays CHECKED_IN + canCheckOut = true with provisionalCheckOut hidden from checkOut
    const shiftStatus = await runWithTenantContext(companyA, false, () =>
      attendanceRepository.getShiftAttendanceStatus(
        empACode,
        new Date('2026-12-23T12:00:00.000Z'), // 17:30 IST
        companyA
      )
    );
    expect(shiftStatus.state).toBe('CHECKED_IN');
    expect(shiftStatus.canCheckOut).toBe(true);
    expect(shiftStatus.activeAttendance?.checkOut).toBeUndefined();
    expect(shiftStatus.provisionalCheckOut).toBeTruthy();

    // 2. Combo worker: TODAY's Biometric IN (2h ago) + provisional Biometric scan (1h50m ago) -> REAL Mobile Punch OUT now!
    const nowMs = Date.now();
    const twoHoursAgoIso = new Date(nowMs - 2 * 60 * 60 * 1000).toISOString();
    const hundredTenMinsAgoIso = new Date(nowMs - 110 * 60 * 1000).toISOString();

    const comboBioRes = await postJson(
      baseUrl,
      '/api/v1/biometric-sync/punches',
      {
        punches: [
          { sourceTable: tableDec, sourceLogId: '251', biometricCode: bioCodeCombo, punchTime: twoHoursAgoIso },
          { sourceTable: tableDec, sourceLogId: '252', biometricCode: bioCodeCombo, punchTime: hundredTenMinsAgoIso },
        ],
      },
      { 'X-Biometric-Sync-Key': keyARotated }
    );
    expect(comboBioRes.status).toBe(200);
    expect(comboBioRes.body.data.processed).toBe(2);

    // Now Mobile Punch OUT executes cleanly despite provisional biometric checkout!
    const mobileOutRes = await runWithTenantContext(companyA, false, () =>
      attendanceRepository.recordPunch({
        employeeId: empComboCode,
        companyId: companyA,
        type: 'OUT',
        method: 'Face Scan',
        inGeofence: true,
        locationLat: 13.151968,
        locationLng: 80.208605,
        photoBase64: 'data:image/jpeg;base64,' + 'B'.repeat(120),
        bypassShiftWindow: true,
      })
    );
    expect(mobileOutRes.checkInSource).toBe('Biometric');
    expect(mobileOutRes.checkOutSource).toBe('Mobile');
    expect(mobileOutRes.checkOutProvisional).toBe(false);
    expect(mobileOutRes.punchSource).toBe('Mobile + Biometric');
    expect(mobileOutRes.method).toBe('Biometric + Mobile');

    // 3. Night shift worker: 2026-12-23 22:02 IST and 2026-12-24 07:05 IST -> ONE record on 2026-12-23!
    const nightRes = await postJson(
      baseUrl,
      '/api/v1/biometric-sync/punches',
      {
        punches: [
          { sourceTable: tableDec, sourceLogId: '301', biometricCode: bioCodeNight, punchTime: '2026-12-23 22:02:00' },
          { sourceTable: tableDec, sourceLogId: '302', biometricCode: bioCodeNight, punchTime: '2026-12-24 07:05:00' },
        ],
      },
      { 'X-Biometric-Sync-Key': keyARotated }
    );
    expect(nightRes.status).toBe(200);
    expect(nightRes.body.data.processed).toBe(2);

    const nightRows = await withTenantTransaction(companyA, false, async (client) => {
      const r = await client.query(
        `SELECT shift_date, check_in, check_out, working_hours
         FROM public.attendance_records
         WHERE company_id = $1 AND employee_id = $2`,
        [companyA, empNightUuid]
      );
      return r.rows;
    });
    expect(nightRows).toHaveLength(1);
    expect(String(nightRows[0].shift_date).slice(0, 10)).toBe('2026-12-23');
    expect(Number(nightRows[0].working_hours)).toBeGreaterThan(7);
  });

  it('enforces MOBILE_ONLY, BIOMETRIC_ONLY, Week Off HR Review, Protected records, and Cross-Tenant RLS isolation', async () => {
    const bioCodeA = `BIO_${runSuffix}_1`;
    const tableDec = `DeviceLogs_12_2026_${runSuffix}`;

    // 1. Sunday Week Off (2026-12-27 is Sunday) -> sent to HR Review (NOT silently skipped!)
    const sundayRes = await postJson(
      baseUrl,
      '/api/v1/biometric-sync/punches',
      {
        punches: [
          { sourceTable: tableDec, sourceLogId: '401', biometricCode: bioCodeA, punchTime: '2026-12-27 10:00:00' },
        ],
      },
      { 'X-Biometric-Sync-Key': keyARotated }
    );
    expect(sundayRes.status).toBe(200);
    expect(sundayRes.body.data.reviewRequired).toBe(1);

    const pendingReviews = await biometricSyncRepository.listSourceReviews(companyA, 'PENDING');
    const sundayRev = pendingReviews.find((r) => r.employeeId === empAUuid && r.shiftDate === '2026-12-27');
    expect(sundayRev).toBeTruthy();
    expect(sundayRev.reviewReasonCode).toBe('NON_WORKING_DAY_WEEK_OFF');

    // HR approves Sunday work -> attendance record is created cleanly!
    const approvedSun = await biometricSyncRepository.resolveSourceReview({
      companyId: companyA,
      reviewId: sundayRev.id,
      action: 'APPROVE',
      actor: 'hr-test',
    });
    expect(approvedSun.status).toBe('APPROVED');
    expect(approvedSun.attendanceRecordId).toBeTruthy();

    // 2. Protected Record (is_corrected = true on 2026-12-22): biometric punch MUST NOT overwrite it!
    await withTenantTransaction(companyA, false, async (client) => {
      await client.query(
        `UPDATE public.attendance_records
         SET is_corrected = TRUE, correction_reason = 'HR manual lock test'
         WHERE company_id = $1 AND employee_id = $2 AND shift_date = '2026-12-22'`,
        [companyA, empAUuid]
      );
    });

    const protRes = await postJson(
      baseUrl,
      '/api/v1/biometric-sync/punches',
      {
        punches: [
          { sourceTable: tableDec, sourceLogId: '402', biometricCode: bioCodeA, punchTime: '2026-12-22 19:30:00' },
        ],
      },
      { 'X-Biometric-Sync-Key': keyARotated }
    );
    expect(protRes.status).toBe(200);
    expect(protRes.body.data.skippedProtected).toBe(1);

    const protLogs = await biometricSyncRepository.listRawPunches(companyA, {
      status: 'SKIPPED_PROTECTED',
      search: bioCodeA,
    });
    expect(protLogs.items.length).toBeGreaterThanOrEqual(1);

    // 3. MOBILE_ONLY employee -> Biometric punch goes to HR Review (not attendance)
    await biometricSyncRepository.upsertEmployeeMapping({
      companyId: companyA,
      employeeIdOrCode: empAUuid,
      input: { allowedPunchSource: 'MOBILE_ONLY' },
      actor: 'staging-test',
    });

    const mobOnlyBioRes = await postJson(
      baseUrl,
      '/api/v1/biometric-sync/punches',
      {
        punches: [
          { sourceTable: tableDec, sourceLogId: '403', biometricCode: bioCodeA, punchTime: '2026-12-24 09:05:00' },
        ],
      },
      { 'X-Biometric-Sync-Key': keyARotated }
    );
    expect(mobOnlyBioRes.status).toBe(200);
    expect(mobOnlyBioRes.body.data.reviewRequired).toBe(1);

    // 4. BIOMETRIC_ONLY employee -> Mobile punch returns 403 PUNCH_SOURCE_NOT_ALLOWED & saves HR Review!
    await biometricSyncRepository.upsertEmployeeMapping({
      companyId: companyA,
      employeeIdOrCode: empAUuid,
      input: { allowedPunchSource: 'BIOMETRIC_ONLY' },
      actor: 'staging-test',
    });

    let caughtErr: any = null;
    try {
      await runWithTenantContext(companyA, false, () =>
        attendanceRepository.recordPunch({
          employeeId: empACode,
          companyId: companyA,
          type: 'IN',
          method: 'Face Scan',
          inGeofence: true,
          locationLat: 13.151968,
          locationLng: 80.208605,
          photoBase64: 'data:image/jpeg;base64,' + 'A'.repeat(120),
          bypassShiftWindow: true,
        })
      );
    } catch (e) {
      caughtErr = e;
    }
    expect(caughtErr).toBeTruthy();
    expect(caughtErr.statusCode).toBe(403);
    expect(caughtErr.code).toBe('PUNCH_SOURCE_NOT_ALLOWED');
    expect(caughtErr.message).toMatch(/Biometric only.*HR review/i);

    const reviewsAfterMob = await biometricSyncRepository.listSourceReviews(companyA, 'PENDING');
    const mobReview = reviewsAfterMob.find(
      (r) => r.employeeId === empAUuid && r.punchSource === 'Mobile' && r.reviewReasonCode === 'SOURCE_NOT_ALLOWED'
    );
    expect(mobReview).toBeTruthy();

    // 5. Cross-tenant RLS isolation: Company B's key CANNOT see or touch Company A's employees or punches!
    const crossRes = await postJson(
      baseUrl,
      '/api/v1/biometric-sync/punches',
      {
        punches: [
          { sourceTable: tableDec, sourceLogId: '501', biometricCode: bioCodeA, punchTime: '2026-12-28 09:00:00' },
        ],
      },
      { 'X-Biometric-Sync-Key': keyB }
    );
    expect(crossRes.status).toBe(200);
    expect(crossRes.body.data.unmatched).toBe(1);
    expect(crossRes.body.data.processed).toBe(0);

    const aLogs = await biometricSyncRepository.listRawPunches(companyA, { search: tableDec });
    expect(aLogs.items.some((x) => x.sourceLogId === '501')).toBe(false);

    // 6. Spoofing companyId in batch request body is strictly rejected (400)
    const spoofRes = await postJson(
      baseUrl,
      '/api/v1/biometric-sync/punches',
      {
        companyId: companyA,
        punches: [
          { sourceTable: tableDec, sourceLogId: '502', biometricCode: bioCodeA, punchTime: '2026-12-28 09:05:00' },
        ],
      },
      { 'X-Biometric-Sync-Key': keyB }
    );
    expect(spoofRes.status).toBe(400);
  });
});
