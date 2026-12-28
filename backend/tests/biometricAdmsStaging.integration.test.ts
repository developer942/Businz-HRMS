import http from 'node:http';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { databasePool, withTenantTransaction, runWithTenantContext } from '../src/config/database.js';
import { biometricSyncRepository } from '../src/repositories/biometricSyncRepository.js';
import { biometricAdmsRepository } from '../src/repositories/biometricAdmsRepository.js';
import { attendanceRepository } from '../src/repositories/attendanceRepository.js';
import { moduleEntitlementService } from '../src/services/moduleEntitlementService.js';
import { tenantRepository } from '../src/repositories/tenantRepository.js';
import { AdmsDeviceSimulator } from '../scripts/adms-simulator.js';

/**
 * Real Staging PostgreSQL 16 Integration Test Suite for eSSL ADMS Receiver.
 * Runs strictly against isolated `businz_hrms_staging` (never live!).
 * Covers ALL required scenarios:
 * - Handshake, heartbeat (never sends commands), devicecmd
 * - Generic duplicate serial error (never reveals the other company)
 * - Duplicates without log ID (company + device + employee code + punch time)
 * - 2,000 punches after long offline period (chunked > 500, backlog-safe rate limits)
 * - One damaged line in a batch (good lines saved, bad line recorded for HR, still replies OK)
 * - Large 2 MB photo & template upload (discarded, never stored/logged, still replies OK)
 * - Offline DB failure (returns 500, not OK) -> resend succeeds on retry
 * - Unknown serial, disabled device, and fake X-Forwarded-For IP spoofing blocked (403)
 * - Punches > 30 days old & future dates -> HR Review + "Check machine clock" warning
 * - Two-company RLS isolation
 * - Night shift crossing midnight & past 5 AM
 * - Mobile + ADMS Biometric on the same day
 */
const DB_URL = String(process.env.DATABASE_URL || '');
const IS_SAFE_STAGING_DB =
  DB_URL.includes('staging') &&
  !DB_URL.includes('/businz_hrms?') &&
  !DB_URL.endsWith('/businz_hrms') &&
  !DB_URL.includes(':5432/');

const describeStaging = IS_SAFE_STAGING_DB ? describe : describe.skip;

describeStaging('eSSL ADMS Receiver — Real Staging PostgreSQL Integration', () => {
  const app = createApp();
  let server: http.Server | null = null;
  let baseUrl = '';

  const runId = `adms${Date.now().toString(36)}`.toUpperCase();
  const companyA = 'company-a';
  let companyB = '';
  let createdTempCompanyB = false;
  const serialA = `URANUS-${runId}-A`;
  const serialB = `URANUS-${runId}-B`;
  const serialUnknown = `UNKNOWN-${runId}`;

  let deviceAId = '';
  let deviceBId = '';
  let empDayUuid = '';
  const empDayCode = `TEST-${runId}-D`;
  let empNightUuid = '';
  const empNightCode = `TEST-${runId}-N`;
  let empComboUuid = '';
  const empComboCode = `TEST-${runId}-C`;
  let autoCleanUuid = '';
  let autoConflictAUuid = '';
  let autoConflictBUuid = '';
  let autoExistingUuid = '';
  const autoBaseNum = 70000 + (Date.now() % 19000);
  const autoCleanNum = String(autoBaseNum);
  const autoConflictNum = String(autoBaseNum + 1);
  const autoExistingNum = String(autoBaseNum + 2);
  const autoExistingFixedCode = `KEEP${autoBaseNum}`;
  const autoCleanEmpCode = `T${runId.slice(-3)}-0${autoCleanNum}`;
  const autoConflictAEmpCode = `TA${runId.slice(-2)}-00${autoConflictNum}`;
  const autoConflictBEmpCode = `TB${runId.slice(-2)}-0${autoConflictNum}`;
  const autoExistingEmpCode = `TE${runId.slice(-2)}-0${autoExistingNum}`;
  let nightShiftId = '';
  let prevSettingsA: { syncStartDate: string; doubleTapGapMinutes: number; isEnabled: boolean } | null = null;
  let prevModA: boolean | null = null;
  let prevModB: boolean | null = null;

  beforeAll(async () => {
    server = http.createServer(app);
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Could not bind local server');
    baseUrl = `http://127.0.0.1:${addr.port}`;

    // Verify staging DB + non-superuser NOBYPASSRLS role
    const idRes = await databasePool.query<{ db: string; bypass: boolean }>(
      `SELECT current_database() AS db, rolbypassrls AS bypass FROM pg_roles WHERE rolname = current_user`
    );
    expect(idRes.rows[0].db).toContain('staging');
    expect(idRes.rows[0].bypass).toBe(false);

    // Find second company in staging or create temporary test company B
    const compRes = await withTenantTransaction(null, true, async (client) =>
      client.query<{ id: string }>(
        `SELECT id FROM public.companies WHERE id <> $1 AND status <> 'ARCHIVED' ORDER BY created_at ASC LIMIT 1`,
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
          [companyB, `CB${runId.slice(-4)}`, `Staging ADMS B ${runId}`]
        );
      });
    }

    const ovA = await biometricSyncRepository.getOverview(companyA);
    prevSettingsA = {
      syncStartDate: ovA.settings.syncStartDate,
      doubleTapGapMinutes: ovA.settings.doubleTapGapMinutes,
      isEnabled: ovA.settings.isEnabled,
    };

    const snapA = await tenantRepository.getCompanyEntitlementSnapshot(companyA);
    const snapB = await tenantRepository.getCompanyEntitlementSnapshot(companyB);
    prevModA = Boolean(snapA?.enabledModules?.includes('biometric_adms'));
    prevModB = Boolean(snapB?.enabledModules?.includes('biometric_adms'));
    await runWithTenantContext(null, true, () =>
      moduleEntitlementService.setCompanyModule(companyA, 'biometric_adms', true, {
        email: 'adms-staging-test@businz.local',
        reason: 'Enable biometric_adms for ADMS staging test',
        autoEnableDependencies: true,
      })
    );
    await runWithTenantContext(null, true, () =>
      moduleEntitlementService.setCompanyModule(companyB, 'biometric_adms', true, {
        email: 'adms-staging-test@businz.local',
        reason: 'Enable biometric_adms for ADMS staging test',
        autoEnableDependencies: true,
      })
    );

    // Set sync start date 25 days ago so recent punches process cleanly
    const startDt = new Date(Date.now() - 25 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    await biometricSyncRepository.updateSettings(
      companyA,
      { syncStartDate: startDt, doubleTapGapMinutes: 2, isEnabled: true },
      'adms-staging-test'
    );

    // Create 3 isolated staging test employees + night shift
    await withTenantTransaction(companyA, false, async (client) => {
      const roleRes = await client.query<{ role_id: string }>(
        `SELECT role_id FROM public.employees WHERE company_id = $1 AND role_id IS NOT NULL LIMIT 1`,
        [companyA]
      );
      const roleId = roleRes.rows[0]?.role_id;
      if (!roleId) throw new Error('No role_id found in company-a');

      const sh = await client.query<{ id: string }>(
        `INSERT INTO public.shifts (
           company_id, shift_name, start_time, end_time, break_duration_mins, working_hours, grace_period_mins, color
         ) VALUES ($1, $2, '22:00', '07:00', 60, 8, 15, '#1E293B') RETURNING id`,
        [companyA, `Night Shift ${runId}`]
      );
      nightShiftId = sh.rows[0].id;

      const e1 = await client.query<{ id: string }>(
        `INSERT INTO public.employees (
           company_id, role_id, employee_id, first_name, last_name, email, phone,
           designation, status, attendance_method, basic_salary
         ) VALUES ($1, $2, $3, 'Adms', 'DayStaff', $4, '9100000001', 'Engineer', 'Active', 'Face Attendance', 20000) RETURNING id`,
        [companyA, roleId, empDayCode, `${runId.toLowerCase()}.d@staging.local`]
      );
      empDayUuid = e1.rows[0].id;

      const e2 = await client.query<{ id: string }>(
        `INSERT INTO public.employees (
           company_id, role_id, employee_id, first_name, last_name, email, phone,
           designation, status, attendance_method, work_shift, basic_salary
         ) VALUES ($1, $2, $3, 'Adms', 'NightStaff', $4, '9100000002', 'Operator', 'Active', 'Biometric Fingerprint', $5, 20000) RETURNING id`,
        [companyA, roleId, empNightCode, `${runId.toLowerCase()}.n@staging.local`, `Night Shift ${runId}`]
      );
      empNightUuid = e2.rows[0].id;

      const e3 = await client.query<{ id: string }>(
        `INSERT INTO public.employees (
           company_id, role_id, employee_id, first_name, last_name, email, phone,
           designation, status, attendance_method, basic_salary
         ) VALUES ($1, $2, $3, 'Adms', 'ComboStaff', $4, '9100000003', 'Executive', 'Active', 'Face Attendance', 20000) RETURNING id`,
        [companyA, roleId, empComboCode, `${runId.toLowerCase()}.c@staging.local`]
      );
      empComboUuid = e3.rows[0].id;
    });

    // Map biometric codes
    await biometricSyncRepository.upsertEmployeeMapping({
      companyId: companyA,
      employeeIdOrCode: empDayUuid,
      input: { biometricCode: `PIN_${runId}_D`, allowedPunchSource: 'BOTH' },
      actor: 'adms-staging-test',
    });
    await biometricSyncRepository.upsertEmployeeMapping({
      companyId: companyA,
      employeeIdOrCode: empNightUuid,
      input: { biometricCode: `PIN_${runId}_N`, allowedPunchSource: 'BOTH' },
      actor: 'adms-staging-test',
    });
    await biometricSyncRepository.upsertEmployeeMapping({
      companyId: companyA,
      employeeIdOrCode: empComboUuid,
      input: { biometricCode: `PIN_${runId}_C`, allowedPunchSource: 'BOTH' },
      actor: 'adms-staging-test',
    });

    // Register Device A (company-a) and Device B (company-b)
    const devA = await biometricAdmsRepository.registerDevice(
      companyA,
      { serialNumber: serialA, deviceName: 'Staging Gate Uranus A', deviceModel: 'eSSL AiFace Uranus', isEnabled: true, allowedIps: [] },
      'adms-staging-test'
    );
    deviceAId = devA.id;

    const devB = await biometricAdmsRepository.registerDevice(
      companyB,
      { serialNumber: serialB, deviceName: 'Staging Gate Uranus B', deviceModel: 'eSSL AiFace Uranus', isEnabled: true, allowedIps: [] },
      'adms-staging-test'
    );
    deviceBId = devB.id;
  }, 45_000);

  afterAll(async () => {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    const empIds = [
      empDayUuid,
      empNightUuid,
      empComboUuid,
      autoCleanUuid,
      autoConflictAUuid,
      autoConflictBUuid,
      autoExistingUuid,
    ].filter(Boolean);

    await withTenantTransaction(companyA, false, async (client) => {
      if (empIds.length > 0) {
        await client.query(`DELETE FROM public.attendance_source_reviews WHERE company_id = $1 AND employee_id = ANY($2::uuid[])`, [companyA, empIds]).catch(() => {});
        await client.query(`DELETE FROM public.biometric_employee_mappings WHERE company_id = $1 AND employee_id = ANY($2::uuid[])`, [companyA, empIds]).catch(() => {});
        await client.query(`DELETE FROM public.attendance_punch_events WHERE company_id = $1 AND employee_id = ANY($2::uuid[])`, [companyA, empIds]).catch(() => {});
        await client.query(`DELETE FROM public.attendance_records WHERE company_id = $1 AND employee_id = ANY($2::uuid[])`, [companyA, empIds]).catch(() => {});
        await client.query(`DELETE FROM public.employees WHERE company_id = $1 AND id = ANY($2::uuid[])`, [companyA, empIds]).catch(() => {});
      }
      await client.query(`DELETE FROM public.biometric_raw_punches WHERE company_id = $1 AND device_id = $2`, [companyA, serialA]).catch(() => {});
      await client.query(`DELETE FROM public.biometric_adms_parse_errors WHERE company_id = $1 AND serial_number = $2`, [companyA, serialA]).catch(() => {});
      await client.query(`DELETE FROM public.biometric_adms_security_alerts WHERE company_id = $1 AND serial_number = $2`, [companyA, serialA]).catch(() => {});
      if (deviceAId) await client.query(`DELETE FROM public.biometric_adms_devices WHERE company_id = $1 AND id = $2`, [companyA, deviceAId]).catch(() => {});
      if (nightShiftId) await client.query(`DELETE FROM public.shifts WHERE company_id = $1 AND id = $2`, [companyA, nightShiftId]).catch(() => {});
    }).catch(() => {});

    await withTenantTransaction(companyB, false, async (client) => {
      await client.query(`DELETE FROM public.biometric_raw_punches WHERE company_id = $1 AND device_id = $2`, [companyB, serialB]).catch(() => {});
      if (deviceBId) await client.query(`DELETE FROM public.biometric_adms_devices WHERE company_id = $1 AND id = $2`, [companyB, deviceBId]).catch(() => {});
    }).catch(() => {});

    // Clean unknown serial alert via super-admin tx
    await withTenantTransaction(null, true, async (client) => {
      await client.query(`DELETE FROM public.biometric_adms_security_alerts WHERE serial_number = $1`, [serialUnknown]).catch(() => {});
    }).catch(() => {});

    if (prevSettingsA) {
      await biometricSyncRepository.updateSettings(companyA, prevSettingsA, 'adms-staging-restore').catch(() => {});
    }
    if (prevModA !== null) {
      await runWithTenantContext(null, true, () =>
        moduleEntitlementService.setCompanyModule(companyA, 'biometric_adms', prevModA!, {
          email: 'adms-staging-test@businz.local',
          reason: 'Restore biometric_adms state after ADMS staging test',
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
          email: 'adms-staging-test@businz.local',
          reason: 'Restore biometric_adms state after ADMS staging test',
          autoEnableDependencies: true,
        })
      ).catch(() => {});
    }
    await withTenantTransaction(null, true, async (client) => {
      await client.query(`DELETE FROM public.super_admin_audit_logs WHERE actor_email = 'adms-staging-test@businz.local'`).catch(() => {});
    }).catch(() => {});
  }, 45_000);

  it('handles handshake, command-free heartbeat, devicecmd, and hides other company on duplicate serial', async () => {
    // 1. Company B tries to register Company A's serial -> generic 409 message ONLY!
    let dupErr: any = null;
    try {
      await biometricAdmsRepository.registerDevice(
        companyB,
        { serialNumber: serialA, deviceName: 'Hijack Attempt', deviceModel: 'eSSL AiFace Uranus', isEnabled: true, allowedIps: [] },
        'attacker-hr'
      );
    } catch (e) {
      dupErr = e;
    }
    expect(dupErr).toBeTruthy();
    expect(dupErr.statusCode).toBe(409);
    expect(dupErr.message).toMatch(/already in use/i);
    expect(dupErr.message).not.toContain(companyA);
    expect(dupErr.message).not.toContain('Staging Gate Uranus A');

    // 2. Handshake, heartbeat (never sends commands!), and devicecmd
    const sim = new AdmsDeviceSimulator({ baseUrl, serialNumber: serialA });
    const hs = await sim.handshake();
    expect(hs.status).toBe(200);
    expect(hs.body).toContain(`GET OPTION FROM: ${serialA}`);
    expect(hs.body).toContain('TransFlag=1000000000');

    const hb = await sim.heartbeat();
    expect(hb.status).toBe(200);
    expect(hb.body.trim()).toBe('OK'); // Strictly OK — never sends any machine command!

    const cmd = await sim.ackDeviceCmd();
    expect(cmd.status).toBe(200);
    expect(cmd.body.trim()).toBe('OK');
  });

  it('saves good lines when one line is damaged, deduplicates without log ID, and discards large 2 MB photo/template uploads', async () => {
    const sim = new AdmsDeviceSimulator({ baseUrl, serialNumber: serialA });
    const pinD = `PIN_${runId}_D`;

    // Use a recent weekday (Dec 23 2026 = Wednesday)
    const good1 = AdmsDeviceSimulator.formatAttlogLine({ biometricCode: pinD, punchTime: '2026-12-23 09:04:00', status: '0' });
    const badLine = 'BROKEN_GARBAGE_LINE_2026-99-99';
    const good2 = AdmsDeviceSimulator.formatAttlogLine({ biometricCode: pinD, punchTime: '2026-12-23 18:10:00', status: '1' });

    const push1 = await sim.pushAttlogLines([good1, badLine, good2]);
    expect(push1.status).toBe(200);
    expect(push1.body.trim()).toBe('OK:2'); // Good lines saved, still replies OK!

    // Verify damaged line was recorded for HR
    const devState = await biometricAdmsRepository.listDevices(companyA);
    expect(devState.parseErrors.some((e) => e.serialNumber === serialA && e.lineNumber === 2)).toBe(true);

    // Resend exact same 2 punches (no log ID) -> 100% deduplicated!
    const pushDup = await sim.pushAttlogLines([good1, good2], { useAspxPath: true });
    expect(pushDup.status).toBe(200);
    expect(pushDup.body.trim()).toBe('OK:2');

    const rawCountRes = await withTenantTransaction(companyA, false, async (client) =>
      client.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM public.biometric_raw_punches
         WHERE company_id = $1 AND device_id = $2 AND biometric_code = $3 AND punch_local_date = '2026-12-23'`,
        [companyA, serialA, pinD]
      )
    );
    expect(Number(rawCountRes.rows[0].cnt)).toBe(2);

    // Large 2 MB ATTPHOTO & 512 KB BIODATA template uploads -> reply 200 OK and discard completely!
    const bigPhoto = Buffer.alloc(2 * 1024 * 1024, 0x41); // 2 MB
    const photoRes = await sim.pushNonAttendancePayload('ATTPHOTO', bigPhoto);
    expect(photoRes.status).toBe(200);
    expect(photoRes.body.trim()).toBe('OK');

    const bioTemplate = Buffer.alloc(512 * 1024, 0x42); // 512 KB
    const bioRes = await sim.pushNonAttendancePayload('BIODATA', bioTemplate);
    expect(bioRes.status).toBe(200);
    expect(bioRes.body.trim()).toBe('OK');

    // Confirm zero raw punches were added by ATTPHOTO / BIODATA
    const rawAfterPhoto = await withTenantTransaction(companyA, false, async (client) =>
      client.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM public.biometric_raw_punches
         WHERE company_id = $1 AND device_id = $2 AND punch_local_date = '2026-12-23'`,
        [companyA, serialA]
      )
    );
    expect(Number(rawAfterPhoto.rows[0].cnt)).toBe(2);
  });

  it('processes 2,000 punches after a long offline backlog in chunks without rejecting or rate-limiting', async () => {
    const sim = new AdmsDeviceSimulator({
      baseUrl,
      serialNumber: serialA,
      extraHeaders: { 'x-enforce-rate-limit-test': 'true' },
    });

    // Generate 2,000 distinct punches across 200 unmapped codes × 10 timestamps (4 chunks of 500!)
    const lines: string[] = [];
    for (let u = 1; u <= 200; u++) {
      const code = `BACKLOG_${runId}_${u}`;
      for (let m = 0; m < 10; m++) {
        const hh = String(9 + m).padStart(2, '0');
        lines.push(
          AdmsDeviceSimulator.formatAttlogLine({
            biometricCode: code,
            punchTime: `2026-12-24 ${hh}:00:00`,
          })
        );
      }
    }
    expect(lines).toHaveLength(2000);

    const res = await sim.pushAttlogLines(lines);
    expect(res.status).toBe(200);
    expect(res.body.trim()).toBe('OK:2000');

    // Verify all 2,000 punches saved in staging DB
    const cntRes = await withTenantTransaction(companyA, false, async (client) =>
      client.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM public.biometric_raw_punches
         WHERE company_id = $1 AND device_id = $2 AND biometric_code LIKE $3`,
        [companyA, serialA, `BACKLOG_${runId}_%`]
      )
    );
    expect(Number(cntRes.rows[0].cnt)).toBe(2000);

    // Resend same 2,000 punches -> deduplicated cleanly, still 2,000 rows in DB!
    const resDup = await sim.pushAttlogLines(lines);
    expect(resDup.status).toBe(200);
    expect(resDup.body.trim()).toBe('OK:2000');

    const cntResAfter = await withTenantTransaction(companyA, false, async (client) =>
      client.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM public.biometric_raw_punches
         WHERE company_id = $1 AND device_id = $2 AND biometric_code LIKE $3`,
        [companyA, serialA, `BACKLOG_${runId}_%`]
      )
    );
    expect(Number(cntResAfter.rows[0].cnt)).toBe(2000);
  }, 45_000);

  it('returns 500 on real DB error so offline device retries and succeeds once server recovers', async () => {
    const sim = new AdmsDeviceSimulator({ baseUrl, serialNumber: serialA });
    const line = AdmsDeviceSimulator.formatAttlogLine({
      biometricCode: `PIN_${runId}_D`,
      punchTime: '2026-12-22 09:05:00',
    });
    sim.queueOfflinePunch(line);

    // Simulate genuine database failure on first attempt
    const spy = vi
      .spyOn(biometricSyncRepository, 'ingestAdmsPunchChunk')
      .mockRejectedValueOnce(new Error('Simulated staging DB outage'));

    const failRes = await sim.flushOfflineBuffer();
    expect(failRes.status).toBe(500);
    expect(sim.pendingOfflineCount).toBe(1); // Device did NOT discard its offline buffer!
    spy.mockRestore();

    // Retry once DB is back -> replies 200 OK and flushes offline buffer!
    const okRes = await sim.flushOfflineBuffer();
    expect(okRes.status).toBe(200);
    expect(okRes.body.trim()).toBe('OK:1');
    expect(sim.pendingOfflineCount).toBe(0);
  });

  it('rejects unknown serial, fake X-Forwarded-For IP spoofing, disabled device, and enforces 30-day clock check, night shift, RLS & Mobile+Biometric', async () => {
    // 1. Unknown serial -> 403 + alert recorded
    const simUnknown = new AdmsDeviceSimulator({ baseUrl, serialNumber: serialUnknown });
    const unkRes = await simUnknown.pushAttlogLines([
      AdmsDeviceSimulator.formatAttlogLine({ biometricCode: '999', punchTime: '2026-12-26 09:00:00' }),
    ]);
    expect(unkRes.status).toBe(403);

    const unkAlertRes = await withTenantTransaction(null, true, async (client) =>
      client.query(
        `SELECT alert_type, hit_count FROM public.biometric_adms_security_alerts WHERE serial_number = $1`,
        [serialUnknown]
      )
    );
    expect(unkAlertRes.rows[0]?.alert_type).toBe('UNKNOWN_SERIAL');

    // 2. Fake forwarded IP header spoofing against office IP allowlist!
    await biometricAdmsRepository.updateDevice(
      companyA,
      deviceAId,
      { allowedIps: ['203.0.113.10'] },
      'adms-staging-test'
    );
    const simSpoof = new AdmsDeviceSimulator({
      baseUrl,
      serialNumber: serialA,
      extraHeaders: {
        'X-Forwarded-For': '203.0.113.10',
        'X-Real-IP': '203.0.113.10',
      },
    });
    const spoofRes = await simSpoof.heartbeat();
    expect(spoofRes.status).toBe(403);
    expect(spoofRes.body).toContain('IP_NOT_ALLOWED');

    // Clear IP allowlist & test Disabled device -> 403
    await biometricAdmsRepository.updateDevice(
      companyA,
      deviceAId,
      { allowedIps: [], isEnabled: false },
      'adms-staging-test'
    );
    const simA = new AdmsDeviceSimulator({ baseUrl, serialNumber: serialA });
    const disRes = await simA.heartbeat();
    expect(disRes.status).toBe(403);
    expect(disRes.body).toContain('DEVICE_DISABLED');

    // Re-enable Device A
    await biometricAdmsRepository.updateDevice(
      companyA,
      deviceAId,
      { isEnabled: true },
      'adms-staging-test'
    );

    // 3. Punches > 30 days old AND future year -> held in HR Review + "Check machine clock" warning!
    const oldPunch = AdmsDeviceSimulator.formatAttlogLine({
      biometricCode: `PIN_${runId}_D`,
      punchTime: '2026-10-15 09:00:00', // > 30 days old!
    });
    const futurePunch = AdmsDeviceSimulator.formatAttlogLine({
      biometricCode: `PIN_${runId}_D`,
      punchTime: '2030-01-05 09:00:00', // Future year!
    });
    const clockRes = await simA.pushAttlogLines([oldPunch, futurePunch]);
    expect(clockRes.status).toBe(200);
    expect(clockRes.body.trim()).toBe('OK:2');

    const devAfterClock = await biometricAdmsRepository.listDevices(companyA);
    const myDevA = devAfterClock.devices.find((d) => d.id === deviceAId);
    expect(myDevA?.clockWarningMessage).toMatch(/Check machine clock/i);

    const reviews = await biometricSyncRepository.listSourceReviews(companyA, 'PENDING');
    const clockReviews = reviews.filter(
      (r) => r.employeeId === empDayUuid && r.reviewReasonCode === 'CHECK_MACHINE_CLOCK'
    );
    expect(clockReviews.length).toBeGreaterThanOrEqual(2);

    // 4. Two-company RLS isolation: Company B device sends Company A employee's PIN -> UNMATCHED in Company B!
    const simB = new AdmsDeviceSimulator({ baseUrl, serialNumber: serialB });
    const crossPush = await simB.pushAttlogLines([
      AdmsDeviceSimulator.formatAttlogLine({
        biometricCode: `PIN_${runId}_D`,
        punchTime: '2026-12-26 09:00:00',
      }),
    ]);
    expect(crossPush.status).toBe(200);
    const bRaw = await biometricSyncRepository.listRawPunches(companyB, { search: `PIN_${runId}_D` });
    expect(bRaw.items[0]?.processingStatus).toBe('UNMATCHED');
    const aRawFromB = await biometricSyncRepository.listRawPunches(companyA, { search: serialB });
    expect(aRawFromB.items).toHaveLength(0);

    // 5. Night shift (22:00 -> 07:00): 2026-12-23 22:05 IST + 2026-12-24 07:10 IST -> ONE shift_date 2026-12-23!
    const nightPush = await simA.pushAttlogLines([
      AdmsDeviceSimulator.formatAttlogLine({ biometricCode: `PIN_${runId}_N`, punchTime: '2026-12-23 22:05:00', status: '0' }),
      AdmsDeviceSimulator.formatAttlogLine({ biometricCode: `PIN_${runId}_N`, punchTime: '2026-12-24 07:10:00', status: '1' }),
    ]);
    expect(nightPush.status).toBe(200);

    const nightRows = await withTenantTransaction(companyA, false, async (client) =>
      client.query(
        `SELECT shift_date, working_hours FROM public.attendance_records
         WHERE company_id = $1 AND employee_id = $2`,
        [companyA, empNightUuid]
      )
    );
    expect(nightRows.rows).toHaveLength(1);
    expect(String(nightRows.rows[0].shift_date).slice(0, 10)).toBe('2026-12-23');
    expect(Number(nightRows.rows[0].working_hours)).toBeGreaterThan(7);

    // 6. Mobile + ADMS Biometric on the SAME day (ADMS IN + provisional ADMS lunch -> real Mobile OUT!)
    const nowMs = Date.now();
    const toIstYmdHms = (ms: number) => {
      const ist = new Date(ms + 330 * 60_000);
      const pad = (n: number) => String(n).padStart(2, '0');
      return `${ist.getUTCFullYear()}-${pad(ist.getUTCMonth() + 1)}-${pad(ist.getUTCDate())} ${pad(ist.getUTCHours())}:${pad(ist.getUTCMinutes())}:${pad(ist.getUTCSeconds())}`;
    };

    const comboPush = await simA.pushAttlogLines([
      AdmsDeviceSimulator.formatAttlogLine({ biometricCode: `PIN_${runId}_C`, punchTime: toIstYmdHms(nowMs - 2 * 60 * 60 * 1000) }),
      AdmsDeviceSimulator.formatAttlogLine({ biometricCode: `PIN_${runId}_C`, punchTime: toIstYmdHms(nowMs - 110 * 60 * 1000) }),
    ]);
    expect(comboPush.status).toBe(200);

    const mobOut = await runWithTenantContext(companyA, false, () =>
      attendanceRepository.recordPunch({
        employeeId: empComboCode,
        companyId: companyA,
        type: 'OUT',
        method: 'Face Scan',
        inGeofence: true,
        locationLat: 13.151968,
        locationLng: 80.208605,
        photoBase64: 'data:image/jpeg;base64,' + 'C'.repeat(120),
        bypassShiftWindow: true,
      })
    );
    expect(mobOut.checkInSource).toBe('Biometric');
    expect(mobOut.checkOutSource).toBe('Mobile');
    expect(mobOut.checkOutProvisional).toBe(false);
    expect(mobOut.punchSource).toBe('Mobile + Biometric');
    expect(mobOut.method).toBe('Biometric + Mobile');
  }, 45_000);

  it('auto-match preview & HR-confirmed apply suggests 12 = VRM-012, flags conflicts, protects existing mappings, never changes employee codes, and reprocesses unmatched punches', async () => {
    // 1. Insert 4 active staging test employees in company-a
    await withTenantTransaction(companyA, false, async (client) => {
      const roleRes = await client.query<{ role_id: string }>(
        `SELECT role_id FROM public.employees WHERE company_id = $1 AND role_id IS NOT NULL LIMIT 1`,
        [companyA]
      );
      const roleId = roleRes.rows[0]?.role_id;
      if (!roleId) throw new Error('No role_id found in company-a');

      const ins = async (code: string, suffix: string, phoneLast: string) => {
        const r = await client.query<{ id: string }>(
          `INSERT INTO public.employees (
             company_id, role_id, employee_id, first_name, last_name, email, phone,
             designation, status, attendance_method, basic_salary
           ) VALUES ($1, $2, $3, 'AutoMatch', $4, $5, $6, 'Executive', 'Active', 'Face Attendance', 18000) RETURNING id`,
          [companyA, roleId, code, suffix, `${runId.toLowerCase()}.${suffix.toLowerCase()}@staging.local`, `9100000${phoneLast}`]
        );
        return r.rows[0].id;
      };

      autoCleanUuid = await ins(autoCleanEmpCode, 'Clean', '101');
      autoConflictAUuid = await ins(autoConflictAEmpCode, 'ConfA', '102');
      autoConflictBUuid = await ins(autoConflictBEmpCode, 'ConfB', '103');
      autoExistingUuid = await ins(autoExistingEmpCode, 'Existing', '104');
    });

    // Give autoExistingUuid a pre-existing mapping that must NEVER be overwritten
    await biometricSyncRepository.upsertEmployeeMapping({
      companyId: companyA,
      employeeIdOrCode: autoExistingUuid,
      input: { biometricCode: autoExistingFixedCode, allowedPunchSource: 'BOTH' },
      actor: 'adms-staging-test',
    });

    // Push an unmatched ADMS punch for autoCleanNum BEFORE confirming Auto-match
    const simA = new AdmsDeviceSimulator({ baseUrl, serialNumber: serialA });
    const prePush = await simA.pushAttlogLines([
      AdmsDeviceSimulator.formatAttlogLine({
        biometricCode: autoCleanNum,
        punchTime: '2026-12-23 09:08:00',
        status: '0',
      }),
    ]);
    expect(prePush.status).toBe(200);

    // 2. Preview Auto-match (read-only — must not save anything yet!)
    const preview = await biometricSyncRepository.previewAutoMatchMappings(companyA);

    const cleanSuggestion = preview.readyToMap.find((r) => r.employeeId === autoCleanUuid);
    expect(cleanSuggestion).toBeTruthy();
    expect(cleanSuggestion?.employeeCode).toBe(autoCleanEmpCode);
    expect(cleanSuggestion?.suggestedBiometricCode).toBe(autoCleanNum);
    expect(cleanSuggestion?.unmatchedPunchCount).toBeGreaterThanOrEqual(1);

    // Conflict group must contain BOTH conflicting employees and NEITHER may be in readyToMap
    const conflictGroup = preview.conflicts.find((c) => c.suggestedBiometricCode === autoConflictNum);
    expect(conflictGroup).toBeTruthy();
    expect(conflictGroup?.employees.map((e) => e.employeeId).sort()).toEqual(
      [autoConflictAUuid, autoConflictBUuid].sort()
    );
    expect(preview.readyToMap.some((r) => r.employeeId === autoConflictAUuid || r.employeeId === autoConflictBUuid)).toBe(false);

    // Pre-existing mapping must be in alreadyMapped and NOT in readyToMap
    const already = preview.alreadyMapped.find((a) => a.employeeId === autoExistingUuid);
    expect(already?.biometricCode).toBe(autoExistingFixedCode);
    expect(preview.readyToMap.some((r) => r.employeeId === autoExistingUuid)).toBe(false);

    // 3. Apply HR-confirmed mappings (including an explicit overwrite attempt on autoExistingUuid!)
    const applyRes = await biometricSyncRepository.applyAutoMatchMappings({
      companyId: companyA,
      actor: 'hr-staging-test',
      mappings: [
        { employeeId: autoCleanUuid, biometricCode: autoCleanNum },
        { employeeId: autoConflictAUuid, biometricCode: autoConflictNum },
        // Attempt to overwrite existing mapping -> MUST be skipped!
        { employeeId: autoExistingUuid, biometricCode: autoExistingNum },
      ],
    });

    expect(applyRes.applied).toBe(2);
    expect(applyRes.skippedAlreadyMapped).toBe(1);
    expect(applyRes.skippedCodeInUse).toBe(0);
    expect(applyRes.reprocessed.total).toBeGreaterThanOrEqual(1);
    expect(applyRes.reprocessed.processed).toBeGreaterThanOrEqual(1);

    // 4. Verify DB state:
    //    - Existing mapping kept untouched
    //    - Employee codes in public.employees completely unchanged
    //    - Pending unmatched punch for autoCleanNum is now PROCESSED
    const verifyRes = await withTenantTransaction(companyA, false, async (client) => {
      const emps = await client.query<{ id: string; employee_id: string }>(
        `SELECT id, employee_id FROM public.employees
         WHERE company_id = $1 AND id = ANY($2::uuid[])`,
        [companyA, [autoCleanUuid, autoConflictAUuid, autoConflictBUuid, autoExistingUuid]]
      );
      const maps = await client.query<{ employee_id: string; biometric_code: string }>(
        `SELECT employee_id, biometric_code FROM public.biometric_employee_mappings
         WHERE company_id = $1 AND employee_id = ANY($2::uuid[]) AND is_active = TRUE`,
        [companyA, [autoCleanUuid, autoConflictAUuid, autoConflictBUuid, autoExistingUuid]]
      );
      const punches = await client.query<{ processing_status: string }>(
        `SELECT processing_status FROM public.biometric_raw_punches
         WHERE company_id = $1 AND device_id = $2 AND biometric_code = $3`,
        [companyA, serialA, autoCleanNum]
      );
      return { emps: emps.rows, maps: maps.rows, punches: punches.rows };
    });

    const empCodeById = new Map(verifyRes.emps.map((e) => [e.id, e.employee_id]));
    expect(empCodeById.get(autoCleanUuid)).toBe(autoCleanEmpCode);
    expect(empCodeById.get(autoConflictAUuid)).toBe(autoConflictAEmpCode);
    expect(empCodeById.get(autoConflictBUuid)).toBe(autoConflictBEmpCode);
    expect(empCodeById.get(autoExistingUuid)).toBe(autoExistingEmpCode);

    const bioById = new Map(verifyRes.maps.map((m) => [m.employee_id, m.biometric_code]));
    expect(bioById.get(autoCleanUuid)).toBe(autoCleanNum);
    expect(bioById.get(autoConflictAUuid)).toBe(autoConflictNum);
    expect(bioById.get(autoConflictBUuid)).toBeUndefined(); // HR did not assign ConfB
    expect(bioById.get(autoExistingUuid)).toBe(autoExistingFixedCode); // NEVER overwritten!

    expect(verifyRes.punches.length).toBeGreaterThanOrEqual(1);
    expect(verifyRes.punches[0].processing_status).toBe('PROCESSED');
  }, 45_000);
});
