import {
  databasePool,
  runWithTenantContext,
  withTenantTransaction,
} from '../config/database.js';
import {
  ADMS_CHUNK_SIZE,
  normalizeAdmsSerial,
  parseAdmsAttlogBody,
  type ParsedAdmsLineError,
} from '../services/admsProtocolService.js';
import { biometricSyncRepository } from './biometricSyncRepository.js';
import { notificationRepository } from './notificationRepository.js';
import type {
  CreateAdmsDeviceInput,
  UpdateAdmsDeviceInput,
} from '../validators/biometricAdmsValidators.js';

export class BiometricAdmsError extends Error {
  statusCode: number;
  code: string;

  constructor(message: string, statusCode = 400, code = 'BIOMETRIC_ADMS_ERROR') {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

export interface AdmsDeviceLookupResult {
  deviceId: string;
  companyId: string;
  serialNumber: string;
  deviceName: string;
  isEnabled: boolean;
  allowedIps: string[];
}

const GENERIC_DUPLICATE_SERIAL_MESSAGE =
  'This device serial number cannot be registered because it is already in use. Please verify the serial number or contact support.';

function toIsoOrNull(val: unknown): string | null {
  if (!val) return null;
  if (val instanceof Date) return val.toISOString();
  const s = String(val).trim();
  return s || null;
}

export class BiometricAdmsRepository {
  /**
   * Resolves a registered ADMS device strictly through the narrow SECURITY DEFINER
   * function (`public.lookup_biometric_adms_device`). Never reads any other table
   * outside RLS and never derives company_id from request parameters.
   */
  async lookupDeviceBySerial(serial: string): Promise<AdmsDeviceLookupResult | null> {
    const cleanSerial = normalizeAdmsSerial(serial);
    if (!cleanSerial || cleanSerial.length < 3) return null;

    const res = await databasePool.query<{
      device_id: string;
      company_id: string;
      serial_number: string;
      device_name: string;
      is_enabled: boolean;
      allowed_ips: string[] | null;
    }>(`SELECT * FROM public.lookup_biometric_adms_device($1)`, [cleanSerial]);

    const row = res.rows[0];
    if (!row?.device_id || !row?.company_id) return null;
    return {
      deviceId: row.device_id,
      companyId: row.company_id,
      serialNumber: row.serial_number,
      deviceName: row.device_name,
      isEnabled: Boolean(row.is_enabled),
      allowedIps: Array.isArray(row.allowed_ips) ? row.allowed_ips : [],
    };
  }

  /**
   * Records an unknown-serial, disabled-device, or disallowed-IP ADMS hit via
   * narrow SECURITY DEFINER function (never stores payload bodies/templates).
   * For a registered company's disabled/IP-blocked device, also records `last_error`
   * and dispatches a throttled (hourly deduped) alert to CEO & HR.
   */
  async recordSecurityAlert(params: {
    companyId: string | null;
    deviceId?: string | null;
    deviceName?: string | null;
    serialNumber: string;
    alertType: 'UNKNOWN_SERIAL' | 'DISABLED_DEVICE' | 'IP_NOT_ALLOWED' | 'MODULE_DISABLED';
    sourceIp: string;
    endpoint: string;
  }): Promise<void> {
    const cleanSerial = normalizeAdmsSerial(params.serialNumber) || 'UNKNOWN';
    const safeIp = String(params.sourceIp || 'unknown').slice(0, 64);
    const safeEndpoint = String(params.endpoint || '/iclock').slice(0, 64);

    try {
      await databasePool.query(
        `SELECT public.record_biometric_adms_security_alert($1, $2, $3, $4, $5)`,
        [params.companyId, cleanSerial, params.alertType, safeIp, safeEndpoint]
      );
    } catch (err) {
      console.error('[biometricAdmsRepository] Failed to log security alert:', (err as any)?.message || err);
    }

    if (params.companyId && params.deviceId && params.alertType !== 'MODULE_DISABLED') {
      const msg =
        params.alertType === 'IP_NOT_ALLOWED'
          ? `Blocked connection from unauthorized IP (${safeIp}) for ADMS device ${params.deviceName || cleanSerial}.`
          : `Blocked connection from disabled ADMS device ${params.deviceName || cleanSerial} (${safeIp}).`;

      await runWithTenantContext(params.companyId, false, () =>
        withTenantTransaction(params.companyId!, false, async (client) => {
          await client.query(
            `UPDATE public.biometric_adms_devices
             SET last_error = $3, last_error_at = NOW(), last_ip = $4, updated_at = NOW()
             WHERE company_id = $1 AND id = $2`,
            [params.companyId, params.deviceId, msg, safeIp]
          );
        })
      ).catch(() => {});

      const hourBucket = new Date().toISOString().slice(0, 13);
      await runWithTenantContext(params.companyId, false, () =>
        notificationRepository.createNotification({
          companyId: params.companyId!,
          title:
            params.alertType === 'IP_NOT_ALLOWED'
              ? 'Biometric ADMS: Blocked Unauthorized IP'
              : 'Biometric ADMS: Disabled Device Attempt',
          message: msg,
          priority: 'Urgent',
          category: 'Security',
          module: 'settings',
          eventType: `adms_${params.alertType.toLowerCase()}`,
          dedupKey: `adms:${params.alertType}:${cleanSerial}:${safeIp}:${hourBucket}`,
          targetRoles: ['CEO', 'HR'],
          senderName: 'Biometric ADMS Guard',
        })
      ).catch(() => {});
    }
  }

  /**
   * Updates last_contact_at & last_ip for handshake / heartbeat / discarded non-ATTLOG uploads.
   */
  async recordDeviceContact(params: {
    companyId: string;
    deviceId: string;
    clientIp: string;
    stamp?: string | null;
  }): Promise<{ lastStamp: string | null }> {
    const safeIp = String(params.clientIp || 'unknown').slice(0, 64);
    const safeStamp = params.stamp ? String(params.stamp).trim().slice(0, 64) : null;

    return runWithTenantContext(params.companyId, false, () =>
      withTenantTransaction(params.companyId, false, async (client) => {
        const res = await client.query<{ last_stamp: string | null }>(
          `UPDATE public.biometric_adms_devices
           SET last_contact_at = NOW(),
               last_ip = $3,
               last_stamp = COALESCE($4, last_stamp),
               updated_at = NOW()
           WHERE company_id = $1 AND id = $2
           RETURNING last_stamp`,
          [params.companyId, params.deviceId, safeIp, safeStamp]
        );
        return { lastStamp: res.rows[0]?.last_stamp || null };
      })
    );
  }

  /**
   * Processes an ADMS ATTLOG plain-text payload:
   * 1. Parses line-by-line (never fails batch for one damaged line; records bad lines for HR).
   * 2. Chunks > 500 punches into 500-row transactions so long offline backlogs never stall.
   * 3. Updates device telemetry (last_contact_at, last_punch_at, clock warning, parse errors).
   * 4. Throws ONLY on genuine database/server failures so caller returns 500 and device retries.
   */
  async ingestAdmsAttlog(params: {
    companyId: string;
    deviceId: string;
    serialNumber: string;
    deviceName: string;
    clientIp: string;
    stamp?: string | null;
    rawBody: string;
    nowInstant?: Date;
  }): Promise<{
    totalLines: number;
    goodLines: number;
    parseErrors: number;
    inserted: number;
    duplicates: number;
    processed: number;
    unmatched: number;
    reviewRequired: number;
    clockWarnings: number;
    skippedProtected: number;
    skippedBeforeStartDate: number;
    skippedDoubleTap: number;
    chunksProcessed: number;
  }> {
    const parsed = parseAdmsAttlogBody(params.rawBody, params.serialNumber);

    const totals = {
      totalLines: parsed.totalLines,
      goodLines: parsed.punches.length,
      parseErrors: parsed.errors.length,
      inserted: 0,
      duplicates: 0,
      processed: 0,
      unmatched: 0,
      reviewRequired: 0,
      clockWarnings: 0,
      skippedProtected: 0,
      skippedBeforeStartDate: 0,
      skippedDoubleTap: 0,
      chunksProcessed: 0,
    };

    let firstClockWarning: string | null = null;

    // Process all valid punch lines in chunks of ADMS_CHUNK_SIZE (500) — never reject large backlogs!
    for (let offset = 0; offset < parsed.punches.length; offset += ADMS_CHUNK_SIZE) {
      const chunk = parsed.punches.slice(offset, offset + ADMS_CHUNK_SIZE);
      const chunkRes = await biometricSyncRepository.ingestAdmsPunchChunk({
        companyId: params.companyId,
        serialNumber: params.serialNumber,
        punches: chunk,
        nowInstant: params.nowInstant,
      });

      totals.chunksProcessed += 1;
      totals.inserted += chunkRes.inserted;
      totals.duplicates += chunkRes.duplicates;
      totals.processed += chunkRes.processed;
      totals.unmatched += chunkRes.unmatched;
      totals.reviewRequired += chunkRes.reviewRequired;
      totals.clockWarnings += chunkRes.clockWarnings;
      totals.skippedProtected += chunkRes.skippedProtected;
      totals.skippedBeforeStartDate += chunkRes.skippedBeforeStartDate;
      totals.skippedDoubleTap += chunkRes.skippedDoubleTap;
      if (!firstClockWarning && chunkRes.firstClockWarning) {
        firstClockWarning = chunkRes.firstClockWarning;
      }
    }

    // Persist sanitized damaged-line errors & update device contact / clock warning status
    const safeIp = String(params.clientIp || 'unknown').slice(0, 64);
    const safeStamp = params.stamp ? String(params.stamp).trim().slice(0, 64) : null;
    const cappedErrors: ParsedAdmsLineError[] = parsed.errors.slice(0, 200);
    const parseErrorSummary =
      parsed.errors.length > 0
        ? `${parsed.errors.length} damaged punch line(s) skipped while ${parsed.punches.length} valid punch(es) were saved. First error (line ${parsed.errors[0].lineNumber}): ${parsed.errors[0].errorReason}`
        : null;

    await runWithTenantContext(params.companyId, false, () =>
      withTenantTransaction(params.companyId, false, async (client) => {
        if (cappedErrors.length > 0) {
          const lineNums = cappedErrors.map((e) => e.lineNumber);
          const reasons = cappedErrors.map((e) => e.errorReason.slice(0, 300));
          const snippets = cappedErrors.map((e) => e.lineSnippet.slice(0, 200));

          await client.query(
            `INSERT INTO public.biometric_adms_parse_errors (
               company_id, device_id, serial_number, line_number, error_reason, line_snippet
             )
             SELECT $1, $2, $3, u.line_number, u.error_reason, u.line_snippet
             FROM UNNEST($4::int[], $5::text[], $6::text[]) AS u(line_number, error_reason, line_snippet)`,
            [params.companyId, params.deviceId, params.serialNumber, lineNums, reasons, snippets]
          );
        }

        await client.query(
          `UPDATE public.biometric_adms_devices
           SET last_contact_at = NOW(),
               last_punch_at = CASE WHEN $3::int > 0 THEN NOW() ELSE last_punch_at END,
               last_ip = $4,
               last_stamp = COALESCE($5, last_stamp),
               last_error = CASE WHEN $6::text IS NOT NULL THEN $6::text ELSE last_error END,
               last_error_at = CASE WHEN $6::text IS NOT NULL THEN NOW() ELSE last_error_at END,
               clock_warning_message = CASE WHEN $7::text IS NOT NULL THEN $7::text ELSE clock_warning_message END,
               clock_warning_at = CASE WHEN $7::text IS NOT NULL THEN NOW() ELSE clock_warning_at END,
               updated_at = NOW()
           WHERE company_id = $1 AND id = $2`,
          [
            params.companyId,
            params.deviceId,
            parsed.punches.length,
            safeIp,
            safeStamp,
            parseErrorSummary,
            firstClockWarning,
          ]
        );
      })
    );

    if (firstClockWarning) {
      const dayBucket = new Date().toISOString().slice(0, 10);
      await runWithTenantContext(params.companyId, false, () =>
        notificationRepository.createNotification({
          companyId: params.companyId,
          title: 'Biometric Machine Clock Warning',
          message: `${params.deviceName} (${params.serialNumber}): ${firstClockWarning}`,
          priority: 'Important',
          category: 'Attendance',
          module: 'settings',
          eventType: 'adms_clock_warning',
          dedupKey: `adms:clock:${params.serialNumber}:${dayBucket}`,
          targetRoles: ['CEO', 'HR'],
          senderName: 'Biometric ADMS Monitor',
        })
      ).catch(() => {});
    }

    return totals;
  }

  // --------------------------------------------------------------------------
  // HR / CEO ADMS DEVICE MANAGEMENT (Strict Tenant RLS)
  // --------------------------------------------------------------------------

  async listDevices(companyId: string): Promise<{
    devices: Array<{
      id: string;
      serialNumber: string;
      deviceName: string;
      deviceModel: string;
      isEnabled: boolean;
      allowedIps: string[];
      lastContactAt: string | null;
      lastPunchAt: string | null;
      lastIp: string | null;
      lastStamp: string | null;
      lastError: string | null;
      lastErrorAt: string | null;
      clockWarningMessage: string | null;
      clockWarningAt: string | null;
      createdAt: string;
    }>;
    parseErrors: Array<{
      id: string;
      deviceId: string | null;
      serialNumber: string;
      lineNumber: number;
      errorReason: string;
      lineSnippet: string;
      receivedAt: string;
    }>;
    securityAlerts: Array<{
      id: string;
      serialNumber: string;
      alertType: string;
      sourceIp: string;
      endpoint: string;
      hitCount: number;
      firstSeenAt: string;
      lastSeenAt: string;
    }>;
  }> {
    return runWithTenantContext(companyId, false, () =>
      withTenantTransaction(companyId, false, async (client) => {
        const devRes = await client.query<any>(
          `SELECT *
           FROM public.biometric_adms_devices
           WHERE company_id = $1 AND released_at IS NULL
           ORDER BY created_at DESC`,
          [companyId]
        );

        const errRes = await client.query<any>(
          `SELECT *
           FROM public.biometric_adms_parse_errors
           WHERE company_id = $1
           ORDER BY received_at DESC
           LIMIT 50`,
          [companyId]
        );

        const alertRes = await client.query<any>(
          `SELECT *
           FROM public.biometric_adms_security_alerts
           WHERE company_id = $1
           ORDER BY last_seen_at DESC
           LIMIT 30`,
          [companyId]
        );

        return {
          devices: devRes.rows.map((r: any) => ({
            id: r.id,
            serialNumber: r.serial_number,
            deviceName: r.device_name,
            deviceModel: r.device_model || 'eSSL AiFace Uranus',
            isEnabled: Boolean(r.is_enabled),
            allowedIps: Array.isArray(r.allowed_ips) ? r.allowed_ips : [],
            lastContactAt: toIsoOrNull(r.last_contact_at),
            lastPunchAt: toIsoOrNull(r.last_punch_at),
            lastIp: r.last_ip || null,
            lastStamp: r.last_stamp || null,
            lastError: r.last_error || null,
            lastErrorAt: toIsoOrNull(r.last_error_at),
            clockWarningMessage: r.clock_warning_message || null,
            clockWarningAt: toIsoOrNull(r.clock_warning_at),
            createdAt: toIsoOrNull(r.created_at) || '',
          })),
          parseErrors: errRes.rows.map((r: any) => ({
            id: r.id,
            deviceId: r.device_id || null,
            serialNumber: r.serial_number,
            lineNumber: Number(r.line_number || 1),
            errorReason: r.error_reason,
            lineSnippet: r.line_snippet,
            receivedAt: toIsoOrNull(r.received_at) || '',
          })),
          securityAlerts: alertRes.rows.map((r: any) => ({
            id: r.id,
            serialNumber: r.serial_number,
            alertType: r.alert_type,
            sourceIp: r.source_ip,
            endpoint: r.endpoint,
            hitCount: Number(r.hit_count || 1),
            firstSeenAt: toIsoOrNull(r.first_seen_at) || '',
            lastSeenAt: toIsoOrNull(r.last_seen_at) || '',
          })),
        };
      })
    );
  }

  /**
   * Registers a new ADMS device by serial number for `companyId`.
   * If the serial is already registered anywhere (same OR different company),
   * returns a strictly generic 409 message without revealing the other company (Req #7).
   */
  async registerDevice(
    companyId: string,
    input: CreateAdmsDeviceInput,
    actor: string
  ): Promise<{
    id: string;
    serialNumber: string;
    deviceName: string;
    deviceModel: string;
    isEnabled: boolean;
    allowedIps: string[];
  }> {
    const cleanSerial = normalizeAdmsSerial(input.serialNumber);
    if (!cleanSerial || cleanSerial.length < 3) {
      throw new BiometricAdmsError('Invalid device serial number.', 400, 'INVALID_SERIAL');
    }

    // Narrow check: never leak whether another company owns this serial!
    const existing = await this.lookupDeviceBySerial(cleanSerial);
    if (existing) {
      throw new BiometricAdmsError(GENERIC_DUPLICATE_SERIAL_MESSAGE, 409, 'SERIAL_ALREADY_IN_USE');
    }

    const cleanIps = Array.from(
      new Set((input.allowedIps || []).map((ip) => ip.trim()).filter(Boolean))
    );

    try {
      return await runWithTenantContext(companyId, false, () =>
        withTenantTransaction(companyId, false, async (client) => {
          const ins = await client.query<any>(
            `INSERT INTO public.biometric_adms_devices (
               company_id, serial_number, device_name, device_model, is_enabled, allowed_ips, created_by, updated_by
             ) VALUES ($1, $2, $3, $4, $5, $6::text[], $7, $7)
             RETURNING id, serial_number, device_name, device_model, is_enabled, allowed_ips`,
            [
              companyId,
              cleanSerial,
              input.deviceName.trim(),
              (input.deviceModel || 'eSSL AiFace Uranus').trim(),
              input.isEnabled ?? true,
              cleanIps,
              actor,
            ]
          );
          const row = ins.rows[0];
          return {
            id: row.id,
            serialNumber: row.serial_number,
            deviceName: row.device_name,
            deviceModel: row.device_model,
            isEnabled: Boolean(row.is_enabled),
            allowedIps: Array.isArray(row.allowed_ips) ? row.allowed_ips : [],
          };
        })
      );
    } catch (err: any) {
      // Unique constraint race condition -> still return strictly generic message!
      if (err?.code === '23505') {
        throw new BiometricAdmsError(GENERIC_DUPLICATE_SERIAL_MESSAGE, 409, 'SERIAL_ALREADY_IN_USE');
      }
      throw err;
    }
  }

  async updateDevice(
    companyId: string,
    deviceId: string,
    input: UpdateAdmsDeviceInput,
    actor: string
  ): Promise<{
    id: string;
    serialNumber: string;
    deviceName: string;
    deviceModel: string;
    isEnabled: boolean;
    allowedIps: string[];
  }> {
    return runWithTenantContext(companyId, false, () =>
      withTenantTransaction(companyId, false, async (client) => {
        const curRes = await client.query<any>(
          `SELECT * FROM public.biometric_adms_devices WHERE company_id = $1 AND id = $2 AND released_at IS NULL LIMIT 1`,
          [companyId, deviceId]
        );
        const cur = curRes.rows[0];
        if (!cur) {
          throw new BiometricAdmsError('ADMS device not found.', 404, 'DEVICE_NOT_FOUND');
        }

        const nextName = input.deviceName !== undefined ? input.deviceName.trim() : cur.device_name;
        const nextModel = input.deviceModel !== undefined ? input.deviceModel.trim() : cur.device_model;
        const nextEnabled = input.isEnabled !== undefined ? Boolean(input.isEnabled) : Boolean(cur.is_enabled);
        const nextIps =
          input.allowedIps !== undefined
            ? Array.from(new Set(input.allowedIps.map((x) => x.trim()).filter(Boolean)))
            : Array.isArray(cur.allowed_ips)
              ? cur.allowed_ips
              : [];

        const upd = await client.query<any>(
          `UPDATE public.biometric_adms_devices
           SET device_name = $3,
               device_model = $4,
               is_enabled = $5,
               allowed_ips = $6::text[],
               updated_by = $7,
               updated_at = NOW()
           WHERE company_id = $1 AND id = $2
           RETURNING id, serial_number, device_name, device_model, is_enabled, allowed_ips`,
          [companyId, deviceId, nextName, nextModel, nextEnabled, nextIps, actor]
        );
        const row = upd.rows[0];
        return {
          id: row.id,
          serialNumber: row.serial_number,
          deviceName: row.device_name,
          deviceModel: row.device_model,
          isEnabled: Boolean(row.is_enabled),
          allowedIps: Array.isArray(row.allowed_ips) ? row.allowed_ips : [],
        };
      })
    );
  }

  async deleteDevice(companyId: string, deviceId: string): Promise<{ deleted: boolean }> {
    return runWithTenantContext(companyId, false, () =>
      withTenantTransaction(companyId, false, async (client) => {
        const res = await client.query(
          `DELETE FROM public.biometric_adms_devices WHERE company_id = $1 AND id = $2 RETURNING id`,
          [companyId, deviceId]
        );
        return { deleted: (res.rowCount || 0) > 0 };
      })
    );
  }

  async clearDeviceWarnings(companyId: string, deviceId: string): Promise<void> {
    await runWithTenantContext(companyId, false, () =>
      withTenantTransaction(companyId, false, async (client) => {
        await client.query(
          `UPDATE public.biometric_adms_devices
           SET last_error = NULL,
               last_error_at = NULL,
               clock_warning_message = NULL,
               clock_warning_at = NULL,
               updated_at = NOW()
           WHERE company_id = $1 AND id = $2 AND released_at IS NULL`,
          [companyId, deviceId]
        );
      })
    );
  }

  // --------------------------------------------------------------------------
  // PLATFORM SUPER ADMIN ONLY — Machine Inventory (Status & Last Contact Only)
  // & Audited Serial Number Release
  // STRICT PRIVACY: NEVER queries or returns employee punches, names, or codes!
  // --------------------------------------------------------------------------

  async listAllDevicesForSuperAdmin(): Promise<{
    summary: {
      totalActiveDevices: number;
      enabledDevices: number;
      disabledDevices: number;
      releasedDevices: number;
      companiesWithDevices: number;
    };
    devices: Array<{
      id: string;
      companyId: string;
      companyName: string;
      companyCode: string;
      moduleEnabled: boolean;
      serialNumber: string;
      deviceName: string;
      deviceModel: string;
      status: 'ENABLED' | 'DISABLED' | 'RELEASED';
      isEnabled: boolean;
      lastContactAt: string | null;
      releasedAt: string | null;
      releasedBy: string | null;
      releaseReason: string | null;
      createdAt: string;
    }>;
    releaseHistory: Array<{
      id: string;
      deviceId: string | null;
      serialNumber: string;
      deviceName: string;
      previousCompanyId: string;
      previousCompanyName: string;
      releasedBy: string;
      releaseReason: string;
      releasedAt: string;
    }>;
  }> {
    return runWithTenantContext(null, true, () =>
      withTenantTransaction(null, true, async (client) => {
        // Strictly metadata columns only: NO punches, NO employees, NO last_punch_at!
        const devRes = await client.query<any>(
          `SELECT
             d.id,
             d.company_id,
             COALESCE(c.display_name, c.name, d.company_id) AS company_name,
             COALESCE(c.company_code, d.company_id) AS company_code,
             COALESCE(cme.is_enabled, FALSE) AS module_enabled,
             d.serial_number,
             d.device_name,
             d.device_model,
             d.is_enabled,
             d.last_contact_at,
             d.released_at,
             d.released_by,
             d.release_reason,
             d.created_at
           FROM public.biometric_adms_devices d
           LEFT JOIN public.companies c ON c.id = d.company_id
           LEFT JOIN public.company_module_entitlements cme
             ON cme.company_id = d.company_id AND cme.module_key = 'biometric_adms'
           ORDER BY
             CASE WHEN d.released_at IS NULL THEN 0 ELSE 1 END ASC,
             COALESCE(c.display_name, c.name, d.company_id) ASC,
             d.created_at DESC`
        );

        const relRes = await client.query<any>(
          `SELECT
             r.id,
             r.device_id,
             r.serial_number,
             r.device_name,
             r.previous_company_id,
             COALESCE(c.display_name, c.name, r.previous_company_id) AS previous_company_name,
             r.released_by,
             r.release_reason,
             r.released_at
           FROM public.biometric_adms_serial_releases r
           LEFT JOIN public.companies c ON c.id = r.previous_company_id
           ORDER BY r.released_at DESC
           LIMIT 100`
        );

        type SuperAdminDeviceRow = {
          id: string;
          companyId: string;
          companyName: string;
          companyCode: string;
          moduleEnabled: boolean;
          serialNumber: string;
          deviceName: string;
          deviceModel: string;
          status: 'ENABLED' | 'DISABLED' | 'RELEASED';
          isEnabled: boolean;
          lastContactAt: string | null;
          releasedAt: string | null;
          releasedBy: string | null;
          releaseReason: string | null;
          createdAt: string;
        };

        const devices: SuperAdminDeviceRow[] = devRes.rows.map((r: any) => {
          const isReleased = Boolean(r.released_at);
          const status: 'ENABLED' | 'DISABLED' | 'RELEASED' = isReleased
            ? 'RELEASED'
            : r.is_enabled
              ? 'ENABLED'
              : 'DISABLED';
          return {
            id: String(r.id),
            companyId: String(r.company_id),
            companyName: String(r.company_name || r.company_id),
            companyCode: String(r.company_code || r.company_id),
            moduleEnabled: Boolean(r.module_enabled),
            serialNumber: String(r.serial_number),
            deviceName: String(r.device_name),
            deviceModel: String(r.device_model || 'eSSL AiFace Uranus'),
            status,
            isEnabled: !isReleased && Boolean(r.is_enabled),
            lastContactAt: toIsoOrNull(r.last_contact_at),
            releasedAt: toIsoOrNull(r.released_at),
            releasedBy: r.released_by ? String(r.released_by) : null,
            releaseReason: r.release_reason ? String(r.release_reason) : null,
            createdAt: toIsoOrNull(r.created_at) || '',
          };
        });

        const activeDevices = devices.filter((d) => d.status !== 'RELEASED');
        const companySet = new Set<string>(activeDevices.map((d) => d.companyId));

        return {
          summary: {
            totalActiveDevices: activeDevices.length,
            enabledDevices: activeDevices.filter((d) => d.status === 'ENABLED').length,
            disabledDevices: activeDevices.filter((d) => d.status === 'DISABLED').length,
            releasedDevices: devices.filter((d) => d.status === 'RELEASED').length,
            companiesWithDevices: companySet.size,
          },
          devices,
          releaseHistory: relRes.rows.map((r: any) => ({
            id: String(r.id),
            deviceId: r.device_id ? String(r.device_id) : null,
            serialNumber: String(r.serial_number),
            deviceName: String(r.device_name),
            previousCompanyId: String(r.previous_company_id),
            previousCompanyName: String(r.previous_company_name || r.previous_company_id),
            releasedBy: String(r.released_by),
            releaseReason: String(r.release_reason),
            releasedAt: toIsoOrNull(r.released_at) || '',
          })),
        };
      })
    );
  }

  /**
   * Super Admin-only audited release of an ADMS serial number from its current
   * company (e.g., registered by the wrong company, or machine sold/moved).
   * - Preserves ALL historical punches and attendance strictly under the old company.
   * - Logs who released it, when, and why in both `biometric_adms_serial_releases`
   *   and `super_admin_audit_logs`.
   * - Frees the serial number so the rightful company can register it cleanly.
   */
  async releaseDeviceSerialAsSuperAdmin(params: {
    deviceId: string;
    reason: string;
    actorEmail: string;
    actorUserId?: string | null;
    ipAddress?: string | null;
  }): Promise<{
    releaseId: string;
    deviceId: string;
    serialNumber: string;
    deviceName: string;
    previousCompanyId: string;
    releasedBy: string;
    releaseReason: string;
    releasedAt: string;
  }> {
    const cleanDeviceId = String(params.deviceId || '').trim();
    const cleanReason = String(params.reason || '').trim();
    if (!cleanDeviceId) {
      throw new BiometricAdmsError('Device ID is required.', 400, 'INVALID_DEVICE_ID');
    }
    if (cleanReason.length < 3) {
      throw new BiometricAdmsError('A reason (at least 3 characters) is required to release a serial number.', 400, 'REASON_REQUIRED');
    }

    return runWithTenantContext(null, true, () =>
      withTenantTransaction(null, true, async (client) => {
        const devRes = await client.query<any>(
          `SELECT id, company_id, serial_number, device_name, is_enabled, released_at
           FROM public.biometric_adms_devices
           WHERE id = $1::uuid
           FOR UPDATE`,
          [cleanDeviceId]
        );
        const dev = devRes.rows[0];
        if (!dev) {
          throw new BiometricAdmsError('Biometric machine not found.', 404, 'DEVICE_NOT_FOUND');
        }
        if (dev.released_at) {
          throw new BiometricAdmsError(
            `Serial number ${dev.serial_number} has already been released.`,
            409,
            'SERIAL_ALREADY_RELEASED'
          );
        }

        const updRes = await client.query<{ released_at: Date }>(
          `UPDATE public.biometric_adms_devices
           SET is_enabled = FALSE,
               released_at = NOW(),
               released_by = $2,
               release_reason = $3,
               updated_by = $2,
               updated_at = NOW()
           WHERE id = $1::uuid
           RETURNING released_at`,
          [cleanDeviceId, params.actorEmail, cleanReason]
        );
        const releasedAtIso = toIsoOrNull(updRes.rows[0]?.released_at) || new Date().toISOString();

        const relIns = await client.query<{ id: string }>(
          `INSERT INTO public.biometric_adms_serial_releases (
             device_id, serial_number, device_name, previous_company_id,
             released_by, released_by_user_id, release_reason, released_at
           ) VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8::timestamptz)
           RETURNING id`,
          [
            dev.id,
            dev.serial_number,
            dev.device_name,
            dev.company_id,
            params.actorEmail,
            params.actorUserId || null,
            cleanReason,
            releasedAtIso,
          ]
        );

        await client
          .query(
            `INSERT INTO public.super_admin_audit_logs (
               actor_user_id, actor_email, action, target_company_id, target_entity_type,
               target_entity_id, old_values, new_values, reason, ip_address
             ) VALUES ($1::uuid, $2, 'RELEASE_BIOMETRIC_ADMS_SERIAL', $3, 'biometric_adms_devices', $4, $5::jsonb, $6::jsonb, $7, $8)`,
            [
              params.actorUserId || null,
              params.actorEmail,
              dev.company_id,
              String(dev.id),
              JSON.stringify({
                serialNumber: dev.serial_number,
                deviceName: dev.device_name,
                companyId: dev.company_id,
                isEnabled: Boolean(dev.is_enabled),
              }),
              JSON.stringify({
                serialNumber: dev.serial_number,
                releasedAt: releasedAtIso,
                releasedBy: params.actorEmail,
                oldPunchesPreservedWithCompany: dev.company_id,
              }),
              cleanReason,
              params.ipAddress || null,
            ]
          )
          .catch(() => {});

        return {
          releaseId: String(relIns.rows[0].id),
          deviceId: String(dev.id),
          serialNumber: String(dev.serial_number),
          deviceName: String(dev.device_name),
          previousCompanyId: String(dev.company_id),
          releasedBy: params.actorEmail,
          releaseReason: cleanReason,
          releasedAt: releasedAtIso,
        };
      })
    );
  }
}

export const biometricAdmsRepository = new BiometricAdmsRepository();
