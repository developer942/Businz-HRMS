import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {
  hasDatabaseTable,
  query,
  withTenantTransaction,
  withTransaction,
} from '../config/database.js';
import { env } from '../config/env.js';
import {
  callTrackingRepository,
  extractPhoneLast10,
  formatUtcToIstDisplay,
} from '../repositories/callTrackingRepository.js';
import { callExcludedNumbersService } from './callExcludedNumbersService.js';
import { tenantRepository } from '../repositories/tenantRepository.js';
import type {
  CallRecordingAccessLogRecord,
  CallRecordingConsentRecord,
  CallRecordingPlayLinkResult,
  CallRecordingSettings,
  CallRecordingStorageSummary,
  CallRecordingSummary,
  CallTrackingAccessScope,
  EligibleCallForRecording,
} from '../types/callTracking.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PLAY_LINK_TTL_SECONDS = 120; // Short-lived 2-minute signed play link

const ALLOWED_AUDIO_EXT_TO_MIME: Record<string, string> = {
  '.m4a': 'audio/mp4',
  '.mp4': 'audio/mp4',
  '.mp3': 'audio/mpeg',
  '.aac': 'audio/aac',
  '.amr': 'audio/amr',
  '.awb': 'audio/amr-wb',
  '.3gp': 'audio/3gpp',
  '.3gpp': 'audio/3gpp',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/opus',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
};

const DEFAULT_RECORDING_SETTINGS: Omit<CallRecordingSettings, 'companyId'> = {
  enabled: false,
  wifiOnlyDefault: true,
  retentionDays: 30,
  autoDeleteEnabled: false,
  maxFileSizeMb: 25,
  updatedByName: null,
  updatedAt: null,
};

interface SignedPlayTokenPayload {
  rid: string; // recordingId
  cid: string; // companyId
  clid: string; // callLogId
  uid: string; // userId
  emp: string | null; // employeeUuid
  name: string;
  role: string;
  exp: number; // unix epoch seconds
}

function getStorageRoot(): string {
  const configured = process.env.CALL_RECORDING_STORAGE_DIR?.trim();
  if (configured) return path.resolve(configured);
  return path.resolve(process.cwd(), 'private_storage', 'call_recordings');
}

function sanitizeCompanyFolder(companyId: string): string {
  const cleaned = String(companyId || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_');
  if (!cleaned) {
    throw Object.assign(new Error('Invalid company storage scope.'), {
      statusCode: 400,
      code: 'INVALID_STORAGE_SCOPE',
    });
  }
  return cleaned;
}

function resolveSafePrivatePath(storageKey: string): string {
  const root = getStorageRoot();
  const normalizedKey = String(storageKey || '').replace(/\\/g, '/').replace(/^\/+/, '');
  const resolved = path.resolve(root, normalizedKey);
  const rootWithSep = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
  if (!resolved.startsWith(rootWithSep)) {
    throw Object.assign(new Error('Invalid recording storage key.'), {
      statusCode: 400,
      code: 'INVALID_STORAGE_KEY',
    });
  }
  return resolved;
}

function getSigningSecret(): string {
  return `${env.JWT_SECRET}:businz_call_recording_play_v1`;
}

export function signRecordingPlayToken(
  payload: Omit<SignedPlayTokenPayload, 'exp'>,
  ttlSeconds: number = PLAY_LINK_TTL_SECONDS
): { token: string; expiresAt: string; expiresInSeconds: number } {
  const exp = Math.floor(Date.now() / 1000) + Math.max(10, Math.min(300, ttlSeconds));
  const full: SignedPlayTokenPayload = { ...payload, exp };
  const encodedPayload = Buffer.from(JSON.stringify(full), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSigningSecret())
    .update(encodedPayload)
    .digest('base64url');
  return {
    token: `${encodedPayload}.${sig}`,
    expiresAt: new Date(exp * 1000).toISOString(),
    expiresInSeconds: exp - Math.floor(Date.now() / 1000),
  };
}

export function verifyRecordingPlayToken(token: string): SignedPlayTokenPayload {
  const raw = String(token || '').trim();
  const dotIdx = raw.indexOf('.');
  if (dotIdx <= 0 || dotIdx >= raw.length - 1) {
    throw Object.assign(new Error('Invalid playback link.'), {
      statusCode: 401,
      code: 'INVALID_PLAY_TOKEN',
    });
  }
  const encodedPayload = raw.slice(0, dotIdx);
  const providedSig = raw.slice(dotIdx + 1);
  const expectedSig = crypto
    .createHmac('sha256', getSigningSecret())
    .update(encodedPayload)
    .digest('base64url');

  const a = Buffer.from(providedSig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw Object.assign(new Error('Invalid or tampered playback link.'), {
      statusCode: 401,
      code: 'INVALID_PLAY_TOKEN',
    });
  }

  let parsed: SignedPlayTokenPayload;
  try {
    parsed = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8'));
  } catch {
    throw Object.assign(new Error('Malformed playback link.'), {
      statusCode: 401,
      code: 'INVALID_PLAY_TOKEN',
    });
  }

  if (!parsed?.rid || !parsed?.cid || !parsed?.exp) {
    throw Object.assign(new Error('Incomplete playback link.'), {
      statusCode: 401,
      code: 'INVALID_PLAY_TOKEN',
    });
  }

  if (Math.floor(Date.now() / 1000) > Number(parsed.exp)) {
    throw Object.assign(new Error('Playback link has expired. Please click Play again.'), {
      statusCode: 410,
      code: 'PLAY_TOKEN_EXPIRED',
    });
  }

  return parsed;
}

/**
 * Validates audio container magic bytes so arbitrary scripts/executables cannot
 * be uploaded disguised as .m4a / .mp3 call recordings.
 */
export function isValidAudioBuffer(buf: Buffer, ext: string): boolean {
  if (!buf || buf.length < 12) return false;
  const lower = ext.toLowerCase();

  // ISO BMFF containers (.m4a, .mp4, .3gp, .3gpp): 'ftyp' at byte offset 4
  if (lower === '.m4a' || lower === '.mp4' || lower === '.3gp' || lower === '.3gpp') {
    const ftyp = buf.subarray(4, 8).toString('ascii');
    return ftyp === 'ftyp';
  }
  // MP3: ID3 tag or MPEG frame sync (0xFF 0xE0 mask)
  if (lower === '.mp3') {
    const id3 = buf.subarray(0, 3).toString('ascii') === 'ID3';
    const mpegSync = buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0;
    return id3 || mpegSync;
  }
  // AAC: ADTS sync (0xFF 0xF0 mask) or ADIF or MP4 ftyp
  if (lower === '.aac') {
    const adts = buf[0] === 0xff && (buf[1] & 0xf0) === 0xf0;
    const adif = buf.subarray(0, 4).toString('ascii') === 'ADIF';
    const ftyp = buf.subarray(4, 8).toString('ascii') === 'ftyp';
    return adts || adif || ftyp;
  }
  // AMR / AMR-WB: '#!AMR'
  if (lower === '.amr' || lower === '.awb') {
    return buf.subarray(0, 5).toString('ascii') === '#!AMR';
  }
  // OGG / Opus: 'OggS'
  if (lower === '.ogg' || lower === '.opus') {
    return buf.subarray(0, 4).toString('ascii') === 'OggS';
  }
  // WAV: 'RIFF' ... 'WAVE'
  if (lower === '.wav') {
    return (
      buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'WAVE'
    );
  }
  // FLAC: 'fLaC'
  if (lower === '.flac') {
    return buf.subarray(0, 4).toString('ascii') === 'fLaC';
  }
  return false;
}

function mapSettingsRow(companyId: string, r: any): CallRecordingSettings {
  if (!r) {
    return { companyId, ...DEFAULT_RECORDING_SETTINGS };
  }
  return {
    companyId,
    enabled: Boolean(r.enabled),
    wifiOnlyDefault: r.wifi_only_default === undefined ? true : Boolean(r.wifi_only_default),
    retentionDays: Number(r.retention_days ?? 30),
    // Auto-delete remains strictly OFF until explicitly approved
    autoDeleteEnabled: false,
    maxFileSizeMb: Number(r.max_file_size_mb ?? 25),
    updatedByName: r.updated_by_name ? String(r.updated_by_name) : null,
    updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : null,
  };
}

function mapConsentRow(r: any): CallRecordingConsentRecord {
  return {
    id: String(r.id),
    companyId: String(r.company_id),
    employeeId: String(r.employee_id),
    deviceId: r.device_id ? String(r.device_id) : null,
    consentVersion: String(r.consent_version || '1.0'),
    folderLabel: r.folder_label ? String(r.folder_label) : null,
    wifiOnly: r.wifi_only === undefined ? true : Boolean(r.wifi_only),
    acceptedAt: new Date(r.accepted_at).toISOString(),
    withdrawnAt: r.withdrawn_at ? new Date(r.withdrawn_at).toISOString() : null,
  };
}

function mapRecordingRow(r: any): CallRecordingSummary {
  const uploadedIso = new Date(r.uploaded_at || r.created_at).toISOString();
  return {
    id: String(r.id),
    callLogId: String(r.call_log_id),
    originalFileName: String(r.original_file_name || ''),
    mimeType: String(r.mime_type || 'audio/mp4'),
    fileSizeBytes: Number(r.file_size_bytes || 0),
    durationSeconds:
      r.duration_seconds === null || r.duration_seconds === undefined
        ? null
        : Number(r.duration_seconds),
    phoneBrand: String(r.phone_brand || 'unknown'),
    recordedAt: r.recorded_at ? new Date(r.recorded_at).toISOString() : null,
    uploadedAt: uploadedIso,
    uploadedAtIst: formatUtcToIstDisplay(uploadedIso),
  };
}

class CallRecordingService {
  private async ensureTablesExist(): Promise<boolean> {
    return hasDatabaseTable('call_recording_settings').catch(() => false);
  }

  // ==========================================================================
  // 1. COMPANY SETTINGS & STORAGE USAGE + DRY-RUN RETENTION PREVIEW
  // ==========================================================================
  async getSettingsAndStorage(scope: CallTrackingAccessScope): Promise<{
    settings: CallRecordingSettings;
    storage: CallRecordingStorageSummary;
  }> {
    const hasTables = await this.ensureTablesExist();
    if (!hasTables) {
      const settings: CallRecordingSettings = {
        companyId: scope.companyId,
        ...DEFAULT_RECORDING_SETTINGS,
      };
      return {
        settings,
        storage: {
          totalRecordings: 0,
          totalStorageBytes: 0,
          totalStorageMb: 0,
          retentionPreview: {
            autoDeleteEnabled: false,
            mode: 'DRY_RUN_ONLY',
            retentionDays: 30,
            cutoffUtc: new Date(Date.now() - 30 * 86400_000).toISOString(),
            wouldDeleteRecordings: 0,
            wouldFreeBytes: 0,
          },
        },
      };
    }

    const settingsRes = await query(
      `SELECT * FROM public.call_recording_settings WHERE company_id = $1 LIMIT 1`,
      [scope.companyId]
    );
    const settings = mapSettingsRow(scope.companyId, settingsRes.rows[0]);
    const cutoffUtc = new Date(
      Date.now() - settings.retentionDays * 24 * 60 * 60 * 1000
    ).toISOString();

    const statsRes = await query<{
      total_count: string;
      total_bytes: string;
      old_count: string;
      old_bytes: string;
    }>(
      `SELECT
         COUNT(*)::text AS total_count,
         COALESCE(SUM(file_size_bytes), 0)::text AS total_bytes,
         COUNT(*) FILTER (WHERE uploaded_at < $2::timestamptz)::text AS old_count,
         COALESCE(SUM(file_size_bytes) FILTER (WHERE uploaded_at < $2::timestamptz), 0)::text AS old_bytes
       FROM public.call_recordings
       WHERE company_id = $1 AND deleted_at IS NULL`,
      [scope.companyId, cutoffUtc]
    );

    const row = statsRes.rows[0];
    const totalStorageBytes = Number(row?.total_bytes || 0);
    return {
      settings,
      storage: {
        totalRecordings: Number(row?.total_count || 0),
        totalStorageBytes,
        totalStorageMb: Number((totalStorageBytes / (1024 * 1024)).toFixed(2)),
        retentionPreview: {
          autoDeleteEnabled: false,
          mode: 'DRY_RUN_ONLY',
          retentionDays: settings.retentionDays,
          cutoffUtc,
          wouldDeleteRecordings: Number(row?.old_count || 0),
          wouldFreeBytes: Number(row?.old_bytes || 0),
        },
      },
    };
  }

  async updateSettings(
    scope: CallTrackingAccessScope,
    userId: string | undefined,
    input: {
      enabled: boolean;
      wifiOnlyDefault: boolean;
      retentionDays: number;
    }
  ): Promise<{ settings: CallRecordingSettings; storage: CallRecordingStorageSummary }> {
    if (!scope.canManageSettings) {
      throw Object.assign(
        new Error('Only Company CEO / Admin can update Call Recording Sync settings.'),
        { statusCode: 403, code: 'CALL_RECORDING_SETTINGS_FORBIDDEN' }
      );
    }

    const safeUserId = userId && UUID_REGEX.test(userId) ? userId : null;
    await query(
      `INSERT INTO public.call_recording_settings (
         company_id, enabled, wifi_only_default, retention_days,
         auto_delete_enabled, updated_by_user_id, updated_by_name, updated_at
       )
       VALUES ($1, $2, $3, $4, FALSE, $5::uuid, $6, NOW())
       ON CONFLICT (company_id)
       DO UPDATE SET
         enabled = EXCLUDED.enabled,
         wifi_only_default = EXCLUDED.wifi_only_default,
         retention_days = EXCLUDED.retention_days,
         auto_delete_enabled = FALSE,
         updated_by_user_id = EXCLUDED.updated_by_user_id,
         updated_by_name = EXCLUDED.updated_by_name,
         updated_at = NOW()`,
      [
        scope.companyId,
        Boolean(input.enabled),
        Boolean(input.wifiOnlyDefault),
        Math.min(3650, Math.max(1, Math.floor(Number(input.retentionDays || 30)))),
        safeUserId,
        scope.employeeName || 'CEO',
      ]
    );

    return this.getSettingsAndStorage(scope);
  }

  // ==========================================================================
  // 2. SEPARATE EMPLOYEE RECORDING CONSENT (ACCEPT / WITHDRAW / STATUS)
  // ==========================================================================
  async getConsentStatus(scope: CallTrackingAccessScope): Promise<{
    companyEnabled: boolean;
    wifiOnlyDefault: boolean;
    retentionDays: number;
    hasActiveRecordingConsent: boolean;
    activeConsent: CallRecordingConsentRecord | null;
  }> {
    const hasTables = await this.ensureTablesExist();
    if (!hasTables) {
      return {
        companyEnabled: false,
        wifiOnlyDefault: true,
        retentionDays: 30,
        hasActiveRecordingConsent: false,
        activeConsent: null,
      };
    }

    const settingsRes = await query(
      `SELECT * FROM public.call_recording_settings WHERE company_id = $1 LIMIT 1`,
      [scope.companyId]
    );
    const settings = mapSettingsRow(scope.companyId, settingsRes.rows[0]);

    if (!scope.employeeUuid) {
      return {
        companyEnabled: settings.enabled,
        wifiOnlyDefault: settings.wifiOnlyDefault,
        retentionDays: settings.retentionDays,
        hasActiveRecordingConsent: false,
        activeConsent: null,
      };
    }

    const consentRes = await query(
      `SELECT * FROM public.call_recording_consents
       WHERE company_id = $1 AND employee_id = $2::uuid AND withdrawn_at IS NULL
       ORDER BY accepted_at DESC
       LIMIT 1`,
      [scope.companyId, scope.employeeUuid]
    );
    const active = consentRes.rows[0] ? mapConsentRow(consentRes.rows[0]) : null;

    return {
      companyEnabled: settings.enabled,
      wifiOnlyDefault: settings.wifiOnlyDefault,
      retentionDays: settings.retentionDays,
      hasActiveRecordingConsent: Boolean(active),
      activeConsent: active,
    };
  }

  async acceptConsent(
    scope: CallTrackingAccessScope,
    input: {
      consentVersion: string;
      deviceId?: string | null;
      deviceIdentifier?: string | null;
      folderLabel?: string | null;
      wifiOnly?: boolean;
      ipAddress?: string | null;
      userAgent?: string | null;
    }
  ): Promise<CallRecordingConsentRecord> {
    if (!scope.employeeUuid) {
      throw Object.assign(
        new Error('No employee profile linked to your login account.'),
        { statusCode: 400, code: 'EMPLOYEE_PROFILE_REQUIRED' }
      );
    }

    return withTransaction(async (client) => {
      // 1. Company recording switch MUST be ON
      const settingsRes = await client.query(
        `SELECT * FROM public.call_recording_settings WHERE company_id = $1 LIMIT 1`,
        [scope.companyId]
      );
      const settings = mapSettingsRow(scope.companyId, settingsRes.rows[0]);
      if (!settings.enabled) {
        throw Object.assign(
          new Error('Call Recording Sync is currently turned OFF for your company.'),
          { statusCode: 403, code: 'RECORDING_SYNC_DISABLED' }
        );
      }

      // 2. Employee must already have active Call Tracking consent
      const callConsentRes = await client.query(
        `SELECT id FROM public.call_consents
         WHERE company_id = $1 AND employee_id = $2::uuid AND withdrawn_at IS NULL
         LIMIT 1`,
        [scope.companyId, scope.employeeUuid]
      );
      if (!callConsentRes.rows[0]) {
        throw Object.assign(
          new Error('Please enable Call Tracking consent first before enabling Call Recording Sync.'),
          { statusCode: 403, code: 'CONSENT_REQUIRED' }
        );
      }

      // 3. Resolve device if provided
      let resolvedDeviceId: string | null = null;
      if (input.deviceId && UUID_REGEX.test(input.deviceId)) {
        const dRes = await client.query(
          `SELECT id FROM public.call_devices
           WHERE id = $1::uuid AND company_id = $2 AND employee_id = $3::uuid
           LIMIT 1`,
          [input.deviceId, scope.companyId, scope.employeeUuid]
        );
        resolvedDeviceId = dRes.rows[0]?.id ? String(dRes.rows[0].id) : null;
      } else if (input.deviceIdentifier) {
        const dRes = await client.query(
          `SELECT id FROM public.call_devices
           WHERE device_identifier = $1 AND company_id = $2 AND employee_id = $3::uuid
           LIMIT 1`,
          [input.deviceIdentifier.trim(), scope.companyId, scope.employeeUuid]
        );
        resolvedDeviceId = dRes.rows[0]?.id ? String(dRes.rows[0].id) : null;
      }

      const wifiOnly =
        input.wifiOnly === undefined ? settings.wifiOnlyDefault : Boolean(input.wifiOnly);

      // 4. If an active recording consent already exists on this same device, update folder/wifi
      //    WITHOUT backdating accepted_at; if switching phone, withdraw old and create a fresh session!
      const existingRes = await client.query(
        `SELECT * FROM public.call_recording_consents
         WHERE company_id = $1 AND employee_id = $2::uuid AND withdrawn_at IS NULL
         ORDER BY accepted_at DESC
         LIMIT 1`,
        [scope.companyId, scope.employeeUuid]
      );
      const existing = existingRes.rows[0];
      if (existing) {
        const sameDevice =
          !resolvedDeviceId ||
          !existing.device_id ||
          String(existing.device_id) === resolvedDeviceId;
        if (sameDevice) {
          const upd = await client.query(
            `UPDATE public.call_recording_consents
             SET device_id = COALESCE($1::uuid, device_id),
                 folder_label = COALESCE($2, folder_label),
                 wifi_only = $3,
                 updated_at = NOW()
             WHERE id = $4::uuid
             RETURNING *`,
            [
              resolvedDeviceId,
              input.folderLabel?.trim() || null,
              wifiOnly,
              existing.id,
            ]
          );
          return mapConsentRow(upd.rows[0]);
        }

        // Different phone -> withdraw previous session so new phone starts strictly from NOW()
        await client.query(
          `UPDATE public.call_recording_consents
           SET withdrawn_at = NOW(), updated_at = NOW()
           WHERE id = $1::uuid`,
          [existing.id]
        );
      }

      const ins = await client.query(
        `INSERT INTO public.call_recording_consents (
           company_id, employee_id, device_id, consent_version,
           folder_label, wifi_only, accepted_at, ip_address, user_agent
         )
         VALUES ($1, $2::uuid, $3::uuid, $4, $5, $6, NOW(), $7, $8)
         RETURNING *`,
        [
          scope.companyId,
          scope.employeeUuid,
          resolvedDeviceId,
          input.consentVersion || '1.0',
          input.folderLabel?.trim() || null,
          wifiOnly,
          input.ipAddress || null,
          input.userAgent || null,
        ]
      );
      return mapConsentRow(ins.rows[0]);
    });
  }

  async withdrawConsent(scope: CallTrackingAccessScope): Promise<{
    withdrawn: boolean;
    consent: CallRecordingConsentRecord | null;
  }> {
    if (!scope.employeeUuid) {
      throw Object.assign(
        new Error('No employee profile linked to your login account.'),
        { statusCode: 400, code: 'EMPLOYEE_PROFILE_REQUIRED' }
      );
    }

    const hasTables = await this.ensureTablesExist();
    if (!hasTables) return { withdrawn: false, consent: null };

    const upd = await query(
      `UPDATE public.call_recording_consents
       SET withdrawn_at = NOW(), updated_at = NOW()
       WHERE company_id = $1 AND employee_id = $2::uuid AND withdrawn_at IS NULL
       RETURNING *`,
      [scope.companyId, scope.employeeUuid]
    );
    return {
      withdrawn: upd.rows.length > 0,
      consent: upd.rows[0] ? mapConsentRow(upd.rows[0]) : null,
    };
  }

  // ==========================================================================
  // 3. ELIGIBLE SYNCED OFFICE-SIM CALLS FOR MOBILE RECORDING MATCHER
  // ==========================================================================
  async listEligibleCallsForEmployee(
    scope: CallTrackingAccessScope,
    deviceIdentifier?: string
  ): Promise<{
    companyEnabled: boolean;
    hasActiveRecordingConsent: boolean;
    recordingConsentAcceptedAt: string | null;
    wifiOnly: boolean;
    calls: EligibleCallForRecording[];
  }> {
    if (!scope.employeeUuid) {
      return {
        companyEnabled: false,
        hasActiveRecordingConsent: false,
        recordingConsentAcceptedAt: null,
        wifiOnly: true,
        calls: [],
      };
    }

    const status = await this.getConsentStatus(scope);
    if (!status.companyEnabled || !status.hasActiveRecordingConsent || !status.activeConsent) {
      return {
        companyEnabled: status.companyEnabled,
        hasActiveRecordingConsent: status.hasActiveRecordingConsent,
        recordingConsentAcceptedAt: status.activeConsent?.acceptedAt || null,
        wifiOnly: status.activeConsent?.wifiOnly ?? status.wifiOnlyDefault,
        calls: [],
      };
    }

    // Strict cutoff: only synced connected Office SIM calls made AFTER recording consent
    // and within the last 72 hours that do NOT yet have an uploaded recording.
    const cutoff72h = new Date(Date.now() - 72 * 60 * 60 * 1000);
    const consentDate = new Date(status.activeConsent.acceptedAt);
    const effectiveSince = consentDate > cutoff72h ? consentDate : cutoff72h;

    const params: unknown[] = [
      scope.companyId,
      scope.employeeUuid,
      effectiveSince.toISOString(),
    ];
    let deviceClause = '';
    if (deviceIdentifier && deviceIdentifier.trim()) {
      params.push(deviceIdentifier.trim());
      deviceClause = ` AND cd.device_identifier = $${params.length}`;
    }

    const res = await query(
      `SELECT
         cl.id,
         cl.device_call_id,
         cl.phone_number,
         cl.contact_name,
         cl.call_type,
         cl.started_at,
         cl.duration_seconds,
         cl.sim_slot
       FROM public.call_logs cl
       INNER JOIN public.call_devices cd
         ON cd.id = cl.device_id
        AND cd.company_id = cl.company_id
        AND cd.is_active = TRUE
       LEFT JOIN public.call_recordings cr
         ON cr.call_log_id = cl.id
        AND cr.company_id = cl.company_id
        AND cr.deleted_at IS NULL
       WHERE cl.company_id = $1
         AND cl.employee_id = $2::uuid
         AND cl.started_at >= $3::timestamptz
         AND cl.call_type IN ('incoming', 'outgoing')
         AND cl.duration_seconds > 0
         AND cr.id IS NULL
         ${deviceClause}
       ORDER BY cl.started_at DESC
       LIMIT 100`,
      params
    );

    const excludedLast10 = await callExcludedNumbersService.getEffectiveExcludedLast10Set(
      scope.companyId,
      scope.employeeUuid
    );

    const eligibleFiltered = res.rows
      .filter((r: any) => !excludedLast10.has(extractPhoneLast10(String(r.phone_number || ''))))
      .map((r: any) => ({
        id: String(r.id),
        deviceCallId: String(r.device_call_id),
        phoneNumber: String(r.phone_number),
        contactName: r.contact_name ? String(r.contact_name) : null,
        callType: r.call_type === 'incoming' ? ('incoming' as const) : ('outgoing' as const),
        startedAt: new Date(r.started_at).toISOString(),
        durationSeconds: Number(r.duration_seconds || 0),
        simSlot: String(r.sim_slot || ''),
      }));

    return {
      companyEnabled: true,
      hasActiveRecordingConsent: true,
      recordingConsentAcceptedAt: status.activeConsent.acceptedAt,
      wifiOnly: status.activeConsent.wifiOnly,
      calls: eligibleFiltered,
    };
  }

  // ==========================================================================
  // 4. UPLOAD RECORDING (STRICT SERVER ENFORCEMENT + PRIVATE PER-COMPANY DISK)
  // ==========================================================================
  async uploadRecording(
    scope: CallTrackingAccessScope,
    meta: {
      callLogId: string;
      deviceId?: string | null;
      deviceIdentifier?: string | null;
      originalFileName: string;
      mimeType?: string;
      durationSeconds?: number | null;
      phoneBrand?: string;
      recordedAt?: string | null;
      matchDetails?: Record<string, unknown>;
    },
    audioBuffer: Buffer
  ): Promise<{ recording: CallRecordingSummary; duplicate: boolean }> {
    if (!scope.employeeUuid) {
      throw Object.assign(
        new Error('No employee profile linked to your login account.'),
        { statusCode: 400, code: 'EMPLOYEE_PROFILE_REQUIRED' }
      );
    }

    if (!Buffer.isBuffer(audioBuffer) || audioBuffer.length === 0) {
      throw Object.assign(new Error('Audio file content is required.'), {
        statusCode: 400,
        code: 'EMPTY_AUDIO_FILE',
      });
    }

    const cleanOriginalName = path.basename(String(meta.originalFileName || '').trim());
    const ext = path.extname(cleanOriginalName).toLowerCase();
    const resolvedMime = ALLOWED_AUDIO_EXT_TO_MIME[ext];
    if (!resolvedMime) {
      throw Object.assign(
        new Error(`Unsupported recording audio format (${ext || 'unknown'}).`),
        { statusCode: 400, code: 'UNSUPPORTED_AUDIO_FORMAT' }
      );
    }

    if (!isValidAudioBuffer(audioBuffer, ext)) {
      throw Object.assign(
        new Error('Uploaded file does not match a valid audio container signature.'),
        { statusCode: 400, code: 'INVALID_AUDIO_SIGNATURE' }
      );
    }

    const fileSha256 = crypto.createHash('sha256').update(audioBuffer).digest('hex');

    // Verify all server-side policy rules BEFORE writing anything to disk
    const check = await withTransaction(async (client) => {
      // 1. Company recording sync switch MUST be ON
      const settingsRes = await client.query(
        `SELECT * FROM public.call_recording_settings WHERE company_id = $1 LIMIT 1`,
        [scope.companyId]
      );
      const settings = mapSettingsRow(scope.companyId, settingsRes.rows[0]);
      if (!settings.enabled) {
        throw Object.assign(
          new Error('Call Recording Sync is turned OFF for your company.'),
          { statusCode: 403, code: 'RECORDING_SYNC_DISABLED' }
        );
      }

      const maxBytes = settings.maxFileSizeMb * 1024 * 1024;
      if (audioBuffer.length > maxBytes) {
        throw Object.assign(
          new Error(`Recording exceeds the ${settings.maxFileSizeMb} MB limit.`),
          { statusCode: 413, code: 'RECORDING_TOO_LARGE' }
        );
      }

      // 2. Active Call Tracking consent MUST exist
      const ctConsentRes = await client.query(
        `SELECT id, accepted_at FROM public.call_consents
         WHERE company_id = $1 AND employee_id = $2::uuid AND withdrawn_at IS NULL
         ORDER BY accepted_at DESC LIMIT 1`,
        [scope.companyId, scope.employeeUuid]
      );
      if (!ctConsentRes.rows[0]) {
        throw Object.assign(
          new Error('Active Call Tracking consent is required before uploading recordings.'),
          { statusCode: 403, code: 'CONSENT_REQUIRED' }
        );
      }

      // 3. Separate active Recording Sync consent MUST exist
      const recConsentRes = await client.query(
        `SELECT * FROM public.call_recording_consents
         WHERE company_id = $1 AND employee_id = $2::uuid AND withdrawn_at IS NULL
         ORDER BY accepted_at DESC LIMIT 1`,
        [scope.companyId, scope.employeeUuid]
      );
      const activeRecConsent = recConsentRes.rows[0];
      if (!activeRecConsent) {
        throw Object.assign(
          new Error('Active Call Recording consent is required before uploading recordings.'),
          { statusCode: 403, code: 'RECORDING_CONSENT_REQUIRED' }
        );
      }

      // 4. Call log MUST already be synced, belong to THIS company + THIS employee,
      //    be an active office SIM connected call, and have started AFTER recording consent!
      const callRes = await client.query(
        `SELECT cl.*, cd.is_active AS device_active
         FROM public.call_logs cl
         INNER JOIN public.call_devices cd
           ON cd.id = cl.device_id AND cd.company_id = cl.company_id
         WHERE cl.id = $1::uuid
           AND cl.company_id = $2
           AND cl.employee_id = $3::uuid
         LIMIT 1`,
        [meta.callLogId, scope.companyId, scope.employeeUuid]
      );
      const callRow = callRes.rows[0];
      if (!callRow) {
        throw Object.assign(
          new Error('Matching synced office SIM call was not found for your account.'),
          { statusCode: 404, code: 'SYNCED_CALL_NOT_FOUND' }
        );
      }

      if (callRow.call_type !== 'incoming' && callRow.call_type !== 'outgoing') {
        throw Object.assign(
          new Error('Only answered incoming or outgoing office SIM calls can attach recordings.'),
          { statusCode: 400, code: 'CALL_NOT_CONNECTED' }
        );
      }

      const callStartedMs = new Date(callRow.started_at).getTime();
      const recConsentAcceptedMs = new Date(activeRecConsent.accepted_at).getTime();
      if (callStartedMs < recConsentAcceptedMs) {
        throw Object.assign(
          new Error('Recordings of calls made before recording consent cannot be uploaded.'),
          { statusCode: 403, code: 'RECORDING_BEFORE_CONSENT' }
        );
      }

      // Block recording upload if this call's phone number is in company or employee personal excluded list
      if (await hasDatabaseTable('call_excluded_numbers').catch(() => false)) {
        const callLast10 = extractPhoneLast10(String(callRow.phone_last10 || callRow.phone_number || ''));
        if (callLast10) {
          const exclCheck = await client.query(
            `SELECT 1 FROM public.call_excluded_numbers
             WHERE company_id = $1
               AND phone_last10 = $2
               AND (
                 scope = 'company'
                 OR (scope = 'personal' AND employee_id = $3::uuid)
               )
             LIMIT 1`,
            [scope.companyId, callLast10, scope.employeeUuid]
          );
          if (exclCheck.rows[0]) {
            throw Object.assign(
              new Error('Recordings for excluded internal or personal numbers cannot be uploaded.'),
              { statusCode: 403, code: 'CALL_NUMBER_EXCLUDED' }
            );
          }
        }
      }

      // 5. Check if this call or exact file hash was already uploaded (idempotent)
      const existingByCall = await client.query(
        `SELECT * FROM public.call_recordings
         WHERE company_id = $1 AND call_log_id = $2::uuid AND deleted_at IS NULL
         LIMIT 1`,
        [scope.companyId, meta.callLogId]
      );
      if (existingByCall.rows[0]) {
        return { existing: mapRecordingRow(existingByCall.rows[0]), callRow, activeRecConsent };
      }

      const existingBySha = await client.query(
        `SELECT * FROM public.call_recordings
         WHERE company_id = $1 AND device_id = $2::uuid AND file_sha256 = $3 AND deleted_at IS NULL
         LIMIT 1`,
        [scope.companyId, callRow.device_id, fileSha256]
      );
      if (existingBySha.rows[0]) {
        return { existing: mapRecordingRow(existingBySha.rows[0]), callRow, activeRecConsent };
      }

      return { existing: null, callRow, activeRecConsent };
    });

    if (check.existing) {
      return { recording: check.existing, duplicate: true };
    }

    // Write audio bytes into PRIVATE per-company storage directory
    const recordingId = crypto.randomUUID();
    const now = new Date();
    const yyyyMm = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
    const storageKey = `${sanitizeCompanyFolder(scope.companyId)}/${yyyyMm}/${recordingId}${ext}`;
    const fullDiskPath = resolveSafePrivatePath(storageKey);

    fs.mkdirSync(path.dirname(fullDiskPath), { recursive: true });
    fs.writeFileSync(fullDiskPath, audioBuffer, { mode: 0o600 });

    try {
      const inserted = await query(
        `INSERT INTO public.call_recordings (
           id, company_id, call_log_id, employee_id, device_id, recording_consent_id,
           storage_key, original_file_name, mime_type, file_size_bytes,
           duration_seconds, file_sha256, phone_brand, match_details, recorded_at, uploaded_at
         )
         VALUES (
           $1::uuid, $2, $3::uuid, $4::uuid, $5::uuid, $6::uuid,
           $7, $8, $9, $10,
           $11, $12, $13, $14::jsonb, $15::timestamptz, NOW()
         )
         RETURNING *`,
        [
          recordingId,
          scope.companyId,
          meta.callLogId,
          scope.employeeUuid,
          check.callRow.device_id,
          check.activeRecConsent.id,
          storageKey,
          cleanOriginalName.slice(0, 240),
          resolvedMime,
          audioBuffer.length,
          meta.durationSeconds ?? null,
          fileSha256,
          String(meta.phoneBrand || 'unknown').trim().slice(0, 60) || 'unknown',
          JSON.stringify(meta.matchDetails || {}),
          meta.recordedAt ? new Date(meta.recordedAt).toISOString() : check.callRow.started_at,
        ]
      );
      return { recording: mapRecordingRow(inserted.rows[0]), duplicate: false };
    } catch (err: any) {
      // Remove orphan disk file if DB insert collided or failed
      try {
        if (fs.existsSync(fullDiskPath)) fs.unlinkSync(fullDiskPath);
      } catch {
        // ignore cleanup error
      }
      if (err?.code === '23505') {
        const existing = await query(
          `SELECT * FROM public.call_recordings
           WHERE company_id = $1 AND (call_log_id = $2::uuid OR file_sha256 = $3) AND deleted_at IS NULL
           LIMIT 1`,
          [scope.companyId, meta.callLogId, fileSha256]
        );
        if (existing.rows[0]) {
          return { recording: mapRecordingRow(existing.rows[0]), duplicate: true };
        }
      }
      throw err;
    }
  }

  // ==========================================================================
  // 5. SHORT-LIVED PLAY LINK + ACCESS AUDIT LOG ("WHO LISTENED")
  // ==========================================================================
  async createPlayLink(
    scope: CallTrackingAccessScope,
    callLogId: string,
    actor: {
      userId?: string;
      ipAddress?: string | null;
      userAgent?: string | null;
    },
    ttlSeconds: number = PLAY_LINK_TTL_SECONDS
  ): Promise<CallRecordingPlayLinkResult> {
    if (!UUID_REGEX.test(callLogId)) {
      throw Object.assign(new Error('Invalid call log ID.'), {
        statusCode: 400,
        code: 'INVALID_CALL_ID',
      });
    }

    // Strictly enforce RBAC scope: CEO/HR company, Manager own team, Employee own calls
    const callDetail = await callTrackingRepository.getCallById(scope, callLogId);
    if (!callDetail) {
      throw Object.assign(
        new Error('Call record not found or outside your permitted scope.'),
        { statusCode: 404, code: 'CALL_NOT_FOUND' }
      );
    }

    const recRes = await query(
      `SELECT * FROM public.call_recordings
       WHERE company_id = $1 AND call_log_id = $2::uuid AND deleted_at IS NULL
       LIMIT 1`,
      [scope.companyId, callLogId]
    );
    const rec = recRes.rows[0];
    if (!rec) {
      throw Object.assign(new Error('Recording not available'), {
        statusCode: 404,
        code: 'RECORDING_NOT_AVAILABLE',
      });
    }

    const diskPath = resolveSafePrivatePath(String(rec.storage_key));
    if (!fs.existsSync(diskPath)) {
      throw Object.assign(new Error('Recording not available'), {
        statusCode: 404,
        code: 'RECORDING_NOT_AVAILABLE',
      });
    }

    const safeUserId = actor.userId && UUID_REGEX.test(actor.userId) ? actor.userId : null;
    await query(
      `INSERT INTO public.call_recording_access_logs (
         company_id, recording_id, call_log_id,
         accessed_by_user_id, accessed_by_employee_id,
         accessed_by_name, accessed_by_role, access_type,
         ip_address, user_agent, accessed_at
       )
       VALUES ($1, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6, $7, 'play_link', $8, $9, NOW())`,
      [
        scope.companyId,
        rec.id,
        callLogId,
        safeUserId,
        scope.employeeUuid,
        scope.employeeName || 'User',
        scope.role || 'Employee',
        actor.ipAddress || null,
        actor.userAgent || null,
      ]
    );

    const signed = signRecordingPlayToken(
      {
        rid: String(rec.id),
        cid: scope.companyId,
        clid: callLogId,
        uid: safeUserId || scope.employeeUuid || 'user',
        emp: scope.employeeUuid,
        name: scope.employeeName || 'User',
        role: scope.role || 'Employee',
      },
      ttlSeconds
    );

    return {
      recordingId: String(rec.id),
      callLogId,
      playUrl: `/api/v1/call-tracking/recordings/stream/${signed.token}`,
      mimeType: String(rec.mime_type || 'audio/mp4'),
      durationSeconds:
        rec.duration_seconds === null || rec.duration_seconds === undefined
          ? null
          : Number(rec.duration_seconds),
      fileSizeBytes: Number(rec.file_size_bytes || 0),
      originalFileName: String(rec.original_file_name || 'recording.m4a'),
      expiresAt: signed.expiresAt,
      expiresInSeconds: signed.expiresInSeconds,
    };
  }

  async resolveStreamByToken(token: string): Promise<{
    filePath: string;
    mimeType: string;
    fileSizeBytes: number;
    originalFileName: string;
    companyId: string;
    recordingId: string;
  }> {
    const payload = verifyRecordingPlayToken(token);

    // Ensure the company still has Call Tracking enabled
    const snapshot = await tenantRepository.getCompanyEntitlementSnapshot(payload.cid);
    const enabled = Boolean(snapshot?.enabledModules?.includes('call_tracking'));
    if (!enabled) {
      throw Object.assign(new Error('Call Tracking module is not enabled.'), {
        statusCode: 403,
        code: 'MODULE_NOT_ENABLED',
      });
    }

    const rec = await withTenantTransaction(payload.cid, false, async (client) => {
      const res = await client.query(
        `SELECT * FROM public.call_recordings
         WHERE id = $1::uuid AND company_id = $2 AND deleted_at IS NULL
         LIMIT 1`,
        [payload.rid, payload.cid]
      );
      return res.rows[0] || null;
    });

    if (!rec) {
      throw Object.assign(new Error('Recording not available'), {
        statusCode: 404,
        code: 'RECORDING_NOT_AVAILABLE',
      });
    }

    const filePath = resolveSafePrivatePath(String(rec.storage_key));
    if (!fs.existsSync(filePath)) {
      throw Object.assign(new Error('Recording not available'), {
        statusCode: 404,
        code: 'RECORDING_NOT_AVAILABLE',
      });
    }

    const stat = fs.statSync(filePath);
    return {
      filePath,
      mimeType: String(rec.mime_type || 'audio/mp4'),
      fileSizeBytes: stat.size,
      originalFileName: String(rec.original_file_name || 'recording.m4a'),
      companyId: payload.cid,
      recordingId: String(rec.id),
    };
  }

  async listAccessLogs(
    scope: CallTrackingAccessScope,
    callLogId: string
  ): Promise<CallRecordingAccessLogRecord[]> {
    if (!UUID_REGEX.test(callLogId)) return [];
    // Verify caller has RBAC permission to view this call first
    const callDetail = await callTrackingRepository.getCallById(scope, callLogId);
    if (!callDetail) {
      throw Object.assign(
        new Error('Call record not found or outside your permitted scope.'),
        { statusCode: 404, code: 'CALL_NOT_FOUND' }
      );
    }

    const hasTables = await this.ensureTablesExist();
    if (!hasTables) return [];

    const res = await query(
      `SELECT * FROM public.call_recording_access_logs
       WHERE company_id = $1 AND call_log_id = $2::uuid
       ORDER BY accessed_at DESC
       LIMIT 100`,
      [scope.companyId, callLogId]
    );
    return res.rows.map((r: any) => {
      const ts = new Date(r.accessed_at).toISOString();
      return {
        id: String(r.id),
        recordingId: String(r.recording_id),
        callLogId: String(r.call_log_id),
        accessedByName: String(r.accessed_by_name || 'User'),
        accessedByRole: String(r.accessed_by_role || ''),
        accessType: r.access_type === 'stream' ? 'stream' : 'play_link',
        accessedAt: ts,
        accessedAtIst: formatUtcToIstDisplay(ts),
      };
    });
  }
}

export const callRecordingService = new CallRecordingService();
