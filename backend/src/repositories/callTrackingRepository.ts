import crypto from 'crypto';
import {
  hasDatabaseColumn,
  hasDatabaseTable,
  query,
  withTenantTransaction,
  withTransaction,
} from '../config/database.js';
import type { AuthenticatedUser } from '../types/auth.js';
import { notificationRepository } from './notificationRepository.js';
import { previewCallTrackingRetention } from '../services/callTrackingRetentionService.js';
import { tenantRepository } from './tenantRepository.js';
import type {
  CallBatchUploadItem,
  CallBatchUploadResult,
  CallConsentRecord,
  CallDeviceRecord,
  CallExportFormat,
  CallLogItem,
  CallNoteRecord,
  CallReportType,
  CallResult,
  CallSettingsRecord,
  CallSummaryAnalytics,
  CallTrackingAccessScope,
  CallTrackingOffPeriodRecord,
  CallType,
  SuperAdminCallTrackingUsage,
} from '../types/callTracking.js';

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEFAULT_SETTINGS: Omit<CallSettingsRecord, 'companyId'> = {
  workingHoursStart: '09:00',
  workingHoursEnd: '18:00',
  workingDays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
  dailyCallTarget: 30,
  retentionDays: 180,
  updatedByName: null,
  updatedAt: null,
};

export function normalizePhoneDigits(raw: string): string {
  return String(raw || '').replace(/\D/g, '');
}

export function extractPhoneLast10(raw: string): string {
  const digits = normalizePhoneDigits(raw);
  if (digits.length >= 10) return digits.slice(-10);
  return digits;
}

export function formatUtcToIstDate(utcInput: Date | string): string {
  const d = typeof utcInput === 'string' ? new Date(utcInput) : utcInput;
  if (Number.isNaN(d.getTime())) return '';
  const ist = new Date(d.getTime() + IST_OFFSET_MS);
  const y = ist.getUTCFullYear();
  const m = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const day = String(ist.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function formatUtcToIstDisplay(utcInput: Date | string): string {
  const d = typeof utcInput === 'string' ? new Date(utcInput) : utcInput;
  if (Number.isNaN(d.getTime())) return '';
  const ist = new Date(d.getTime() + IST_OFFSET_MS);
  const dd = String(ist.getUTCDate()).padStart(2, '0');
  const mm = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = ist.getUTCFullYear();
  let hours = ist.getUTCHours();
  const mins = String(ist.getUTCMinutes()).padStart(2, '0');
  const ampm = hours >= 12 ? 'PM' : 'AM';
  hours = hours % 12;
  if (hours === 0) hours = 12;
  return `${dd}-${mm}-${yyyy} ${String(hours).padStart(2, '0')}:${mins} ${ampm} IST`;
}

export function formatIsoDateDDMMYYYY(yyyyMmDd: string): string {
  const parts = String(yyyyMmDd || '').split('-');
  if (parts.length !== 3) return yyyyMmDd;
  return `${parts[2]}-${parts[1]}-${parts[0]}`;
}

export function resolveIstDateBounds(dateFrom?: string, dateTo?: string): {
  dateFrom: string;
  dateTo: string;
  startUtc: string;
  endUtcExclusive: string;
  dayCount: number;
} {
  const todayIst = formatUtcToIstDate(new Date());
  const defaultFromDate = new Date(Date.now() - 29 * 24 * 60 * 60 * 1000);
  const resolvedTo = dateTo && /^\d{4}-\d{2}-\d{2}$/.test(dateTo) ? dateTo : todayIst;
  const resolvedFrom =
    dateFrom && /^\d{4}-\d{2}-\d{2}$/.test(dateFrom)
      ? dateFrom
      : dateTo
        ? resolvedTo
        : formatUtcToIstDate(defaultFromDate);

  const startUtcDate = new Date(`${resolvedFrom}T00:00:00.000+05:30`);
  const endInclusiveStart = new Date(`${resolvedTo}T00:00:00.000+05:30`);
  const endUtcExclusiveDate = new Date(endInclusiveStart.getTime() + 24 * 60 * 60 * 1000);
  const dayCount = Math.max(
    1,
    Math.round((endUtcExclusiveDate.getTime() - startUtcDate.getTime()) / (24 * 60 * 60 * 1000))
  );

  return {
    dateFrom: resolvedFrom,
    dateTo: resolvedTo,
    startUtc: startUtcDate.toISOString(),
    endUtcExclusive: endUtcExclusiveDate.toISOString(),
    dayCount,
  };
}

function normalizeSimToken(val?: string | null): string {
  return String(val || '')
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '');
}

function doesSimMatchDeviceSelection(
  device: {
    selected_office_sim?: string | null;
    selected_sim_slot?: number | null;
    selected_sim_label?: string | null;
  },
  incomingSimSlot: string
): boolean {
  const cleanIncoming = normalizeSimToken(incomingSimSlot);
  if (!cleanIncoming) return false;
  // If device has not selected a specific SIM yet, require explicit selection before accepting
  const selectedTokens = new Set<string>();
  if (device.selected_office_sim) {
    selectedTokens.add(normalizeSimToken(device.selected_office_sim));
  }
  if (device.selected_sim_slot) {
    selectedTokens.add(String(device.selected_sim_slot));
    selectedTokens.add(`sim${device.selected_sim_slot}`);
    selectedTokens.add(`slot${device.selected_sim_slot}`);
  }
  if (device.selected_sim_label) {
    selectedTokens.add(normalizeSimToken(device.selected_sim_label));
  }
  if (selectedTokens.size === 0) return false;
  return selectedTokens.has(cleanIncoming);
}

function mapDeviceRow(r: any): CallDeviceRecord {
  return {
    id: String(r.id),
    companyId: String(r.company_id),
    employeeId: String(r.employee_id),
    deviceIdentifier: String(r.device_identifier),
    phoneModel: String(r.phone_model || ''),
    androidVersion: String(r.android_version || ''),
    appVersion: String(r.app_version || ''),
    selectedOfficeSim: r.selected_office_sim ? String(r.selected_office_sim) : null,
    selectedSimSlot: r.selected_sim_slot !== null && r.selected_sim_slot !== undefined ? Number(r.selected_sim_slot) : null,
    selectedSimLabel: r.selected_sim_label ? String(r.selected_sim_label) : null,
    lastSyncAt: r.last_sync_at ? new Date(r.last_sync_at).toISOString() : null,
    isActive: Boolean(r.is_active),
    createdAt: new Date(r.created_at).toISOString(),
    updatedAt: new Date(r.updated_at).toISOString(),
  };
}

function mapConsentRow(r: any): CallConsentRecord {
  return {
    id: String(r.id),
    companyId: String(r.company_id),
    employeeId: String(r.employee_id),
    consentVersion: String(r.consent_version || '1.0'),
    acceptedAt: new Date(r.accepted_at).toISOString(),
    withdrawnAt: r.withdrawn_at ? new Date(r.withdrawn_at).toISOString() : null,
    deviceId: r.device_id ? String(r.device_id) : null,
    createdAt: new Date(r.created_at).toISOString(),
  };
}

function mapNoteRow(r: any): CallNoteRecord {
  return {
    id: String(r.id),
    companyId: String(r.company_id),
    callLogId: String(r.call_log_id),
    employeeId: String(r.employee_id),
    employeeName: r.employee_name ? String(r.employee_name).trim() : undefined,
    note: String(r.note || ''),
    callResult: (r.call_result || null) as CallResult | null,
    followUpDate: r.follow_up_date ? new Date(r.follow_up_date).toISOString() : null,
    reminderNotificationId: r.reminder_notification_id ? String(r.reminder_notification_id) : null,
    reminderTaskId: r.reminder_task_id ? String(r.reminder_task_id) : null,
    createdAt: new Date(r.created_at).toISOString(),
    updatedAt: new Date(r.updated_at).toISOString(),
  };
}

function mapCallLogRow(r: any): CallLogItem {
  const startedAtIso = new Date(r.started_at).toISOString();
  const hasRec = Boolean(r.rec_id);
  const recUploadedIso = r.rec_uploaded_at ? new Date(r.rec_uploaded_at).toISOString() : '';
  return {
    id: String(r.id),
    companyId: String(r.company_id),
    employeeId: String(r.employee_id),
    employeeCode: r.employee_code ? String(r.employee_code) : null,
    employeeName: String(r.employee_name || 'Unknown Employee').trim(),
    department: r.department_name ? String(r.department_name) : null,
    deviceId: String(r.device_id),
    deviceCallId: String(r.device_call_id),
    phoneNumber: String(r.phone_number),
    phoneNormalized: String(r.phone_normalized),
    phoneLast10: String(r.phone_last10),
    contactName: r.contact_name ? String(r.contact_name) : null,
    callType: String(r.call_type) as CallType,
    startedAt: startedAtIso,
    startedAtIst: formatUtcToIstDisplay(startedAtIso),
    durationSeconds: Number(r.duration_seconds || 0),
    simSlot: String(r.sim_slot || ''),
    leadId: r.lead_id ? String(r.lead_id) : null,
    leadName: r.lead_name ? String(r.lead_name) : null,
    syncedAt: new Date(r.synced_at).toISOString(),
    latestNote: r.latest_note ? String(r.latest_note) : null,
    latestResult: (r.latest_result || null) as CallResult | null,
    latestFollowUpDate: r.latest_follow_up_date ? new Date(r.latest_follow_up_date).toISOString() : null,
    hasRecording: hasRec,
    recording: hasRec
      ? {
          id: String(r.rec_id),
          callLogId: String(r.id),
          originalFileName: String(r.rec_file_name || ''),
          mimeType: String(r.rec_mime_type || 'audio/mp4'),
          fileSizeBytes: Number(r.rec_file_size_bytes || 0),
          durationSeconds:
            r.rec_duration_seconds === null || r.rec_duration_seconds === undefined
              ? null
              : Number(r.rec_duration_seconds),
          phoneBrand: String(r.rec_phone_brand || 'unknown'),
          recordedAt: r.rec_recorded_at ? new Date(r.rec_recorded_at).toISOString() : null,
          uploadedAt: recUploadedIso,
          uploadedAtIst: recUploadedIso ? formatUtcToIstDisplay(recUploadedIso) : '',
        }
      : null,
  };
}

export class CallTrackingRepository {
  /**
   * Resolves the authenticated caller's employee UUID and server-enforced data
   * visibility scope for Call Tracking strictly from verified session claims.
   *
   * Role rules:
   * - Platform Super Admin: BLOCKED from tenant call details (counts-only endpoint only).
   * - CEO / Admin: all calls in own company + settings edit.
   * - HR / HR Manager / HR Admin: all employees' reports in own company (no settings edit).
   * - Manager / Department Manager / Team Leader: own team + own calls only.
   * - Employee / Finance Manager: own calls only.
   */
  async resolveAccessScope(user: AuthenticatedUser, companyId: string): Promise<CallTrackingAccessScope> {
    if (user.isPlatformSuperAdmin || user.platformRole === 'PLATFORM_SUPER_ADMIN') {
      throw Object.assign(
        new Error('Platform Super Administrators can view Call Tracking usage counts only, never phone numbers or call details.'),
        { statusCode: 403, code: 'SUPER_ADMIN_CALL_DETAILS_FORBIDDEN' }
      );
    }

    const cleanCompanyId = String(companyId || '').trim();
    const roleRaw = String(user.role || 'Employee').trim();
    const roleLower = roleRaw.toLowerCase();

    // Resolve caller's employee record strictly inside caller's company
    const candidateId = String(user.id || '').trim();
    const candidateEmpCode = String(user.employeeId || '').trim();
    const candidateEmail = String(user.email || '').trim().toLowerCase();

    const empRes = await query<{
      id: string;
      employee_id: string;
      first_name: string;
      last_name: string;
    }>(
      `SELECT id, employee_id, first_name, last_name
       FROM public.employees
       WHERE company_id = $1
         AND (
           ($2 <> '' AND id::text = $2)
           OR ($3 <> '' AND LOWER(TRIM(employee_id)) = LOWER($3))
           OR ($4 <> '' AND LOWER(TRIM(email)) = $4)
         )
       LIMIT 1`,
      [cleanCompanyId, candidateId, candidateEmpCode, candidateEmail]
    );

    const empRow = empRes.rows[0] || null;
    const employeeUuid = empRow ? String(empRow.id) : null;
    const employeeCode = empRow ? String(empRow.employee_id) : candidateEmpCode || null;
    const employeeName = empRow
      ? `${empRow.first_name || ''} ${empRow.last_name || ''}`.trim() || user.name || 'Employee'
      : user.name || 'Employee';

    const isCeo = ['ceo', 'admin', 'management', 'erp administrator', 'super admin'].includes(roleLower);
    const isHr = ['hr', 'hr manager', 'hr admin', 'hr_admin'].includes(roleLower);
    const isManagerOrLead = [
      'manager',
      'department manager',
      'dept manager',
      'dept_manager',
      'team leader',
      'team lead',
      'team_lead',
    ].includes(roleLower);

    if (isCeo) {
      return {
        companyId: cleanCompanyId,
        employeeUuid,
        employeeCode,
        employeeName,
        role: roleRaw,
        level: 'all',
        allowedEmployeeUuids: null,
        canManageSettings: true,
        canExport: true,
      };
    }

    if (isHr) {
      return {
        companyId: cleanCompanyId,
        employeeUuid,
        employeeCode,
        employeeName,
        role: roleRaw,
        level: 'all',
        allowedEmployeeUuids: null,
        canManageSettings: false,
        canExport: true,
      };
    }

    if (isManagerOrLead) {
      const teamUuids = new Set<string>();
      if (employeeUuid) teamUuids.add(employeeUuid);

      // Resolve direct & reporting team members inside caller's company only
      const managerKeyUuid = (employeeUuid || '').toLowerCase();
      const managerKeyCode = (employeeCode || '').toLowerCase();
      if (managerKeyUuid || managerKeyCode) {
        const teamRes = await query<{ id: string }>(
          `SELECT id
           FROM public.employees
           WHERE company_id = $1
             AND (
               ($2 <> '' AND LOWER(COALESCE(reporting_manager_id::text, '')) = $2)
               OR ($3 <> '' AND LOWER(COALESCE(reporting_manager_id::text, '')) = $3)
               OR ($2 <> '' AND LOWER(COALESCE(profile_data->>'reportingManagerId', '')) = $2)
               OR ($3 <> '' AND LOWER(COALESCE(profile_data->>'reportingManagerId', '')) = $3)
             )`,
          [cleanCompanyId, managerKeyUuid, managerKeyCode]
        );
        for (const r of teamRes.rows) {
          if (r.id) teamUuids.add(String(r.id));
        }
      }

      return {
        companyId: cleanCompanyId,
        employeeUuid,
        employeeCode,
        employeeName,
        role: roleRaw,
        level: 'team',
        allowedEmployeeUuids: Array.from(teamUuids),
        canManageSettings: false,
        canExport: true,
      };
    }

    // Standard Employee / Finance Manager: strictly own calls only
    return {
      companyId: cleanCompanyId,
      employeeUuid,
      employeeCode,
      employeeName,
      role: roleRaw,
      level: 'own',
      allowedEmployeeUuids: employeeUuid ? [employeeUuid] : [],
      canManageSettings: false,
      canExport: false,
    };
  }

  private buildEmployeeScopeFilter(
    scope: CallTrackingAccessScope,
    requestedEmployeeId: string | undefined,
    alias: string,
    values: unknown[]
  ): { clause: string; emptyResult: boolean } {
    const cleanReq = String(requestedEmployeeId || '').trim();

    if (scope.level === 'all') {
      if (!cleanReq || cleanReq.toLowerCase() === 'all') {
        return { clause: '', emptyResult: false };
      }
      if (UUID_REGEX.test(cleanReq)) {
        values.push(cleanReq);
        return { clause: ` AND ${alias}.employee_id = $${values.length}::uuid`, emptyResult: false };
      }
      values.push(cleanReq.toLowerCase());
      return {
        clause: ` AND EXISTS (SELECT 1 FROM public.employees ef WHERE ef.id = ${alias}.employee_id AND ef.company_id = ${alias}.company_id AND LOWER(TRIM(ef.employee_id)) = $${values.length})`,
        emptyResult: false,
      };
    }

    const allowed = scope.allowedEmployeeUuids || [];
    if (allowed.length === 0) {
      return { clause: ' AND 1 = 0', emptyResult: true };
    }

    if (cleanReq && cleanReq.toLowerCase() !== 'all') {
      if (UUID_REGEX.test(cleanReq)) {
        if (!allowed.includes(cleanReq)) {
          return { clause: ' AND 1 = 0', emptyResult: true };
        }
        values.push(cleanReq);
        return { clause: ` AND ${alias}.employee_id = $${values.length}::uuid`, emptyResult: false };
      }
      values.push(allowed);
      const allowedIdx = values.length;
      values.push(cleanReq.toLowerCase());
      const codeIdx = values.length;
      return {
        clause: ` AND ${alias}.employee_id = ANY($${allowedIdx}::uuid[]) AND EXISTS (SELECT 1 FROM public.employees ef WHERE ef.id = ${alias}.employee_id AND ef.company_id = ${alias}.company_id AND LOWER(TRIM(ef.employee_id)) = $${codeIdx})`,
        emptyResult: false,
      };
    }

    values.push(allowed);
    return { clause: ` AND ${alias}.employee_id = ANY($${values.length}::uuid[])`, emptyResult: false };
  }

  // ==========================================================================
  // 1. DEVICE REGISTRATION
  // ==========================================================================
  async registerDevice(
    scope: CallTrackingAccessScope,
    input: {
      deviceIdentifier: string;
      phoneModel: string;
      androidVersion: string;
      appVersion: string;
      selectedOfficeSim?: string | null;
      selectedSimSlot?: number | null;
      selectedSimLabel?: string | null;
    }
  ): Promise<CallDeviceRecord> {
    if (!scope.employeeUuid) {
      throw Object.assign(
        new Error('No employee profile linked to your login account.'),
        { statusCode: 400, code: 'EMPLOYEE_PROFILE_REQUIRED' }
      );
    }

    return withTransaction(async (client) => {
      // Enrolment is strictly per employee AND per phone:
      // If another employee previously used this same physical phone (device_identifier),
      // deactivate that previous employee's active device row so stale tokens cannot upload
      // and so returning to this phone later always requires fresh enrolment.
      await client.query(
        `UPDATE public.call_devices
         SET is_active = FALSE, updated_at = NOW()
         WHERE company_id = $1
           AND device_identifier = $2
           AND employee_id <> $3::uuid
           AND is_active = TRUE`,
        [scope.companyId, input.deviceIdentifier, scope.employeeUuid]
      );

      const res = await client.query(
        `INSERT INTO public.call_devices (
           company_id, employee_id, device_identifier, phone_model, android_version,
           app_version, selected_office_sim, selected_sim_slot, selected_sim_label,
           is_active, updated_at
         )
         VALUES ($1, $2::uuid, $3, $4, $5, $6, $7, $8, $9, TRUE, NOW())
         ON CONFLICT (company_id, employee_id, device_identifier)
         DO UPDATE SET
           phone_model = EXCLUDED.phone_model,
           android_version = EXCLUDED.android_version,
           app_version = EXCLUDED.app_version,
           selected_office_sim = COALESCE(EXCLUDED.selected_office_sim, public.call_devices.selected_office_sim),
           selected_sim_slot = COALESCE(EXCLUDED.selected_sim_slot, public.call_devices.selected_sim_slot),
           selected_sim_label = COALESCE(EXCLUDED.selected_sim_label, public.call_devices.selected_sim_label),
           created_at = CASE
             WHEN public.call_devices.is_active = FALSE THEN NOW()
             ELSE public.call_devices.created_at
           END,
           is_active = TRUE,
           updated_at = NOW()
         RETURNING *`,
        [
          scope.companyId,
          scope.employeeUuid,
          input.deviceIdentifier,
          input.phoneModel || '',
          input.androidVersion || '',
          input.appVersion || '',
          input.selectedOfficeSim ?? null,
          input.selectedSimSlot ?? null,
          input.selectedSimLabel ?? null,
        ]
      );
      return mapDeviceRow(res.rows[0]);
    });
  }

  async getMyDevices(scope: CallTrackingAccessScope): Promise<CallDeviceRecord[]> {
    if (!scope.employeeUuid) return [];
    const res = await query(
      `SELECT *
       FROM public.call_devices
       WHERE company_id = $1 AND employee_id = $2::uuid
       ORDER BY is_active DESC, updated_at DESC`,
      [scope.companyId, scope.employeeUuid]
    );
    return res.rows.map(mapDeviceRow);
  }

  // ==========================================================================
  // 2. CONSENT LIFECYCLE (APPEND-ONLY SESSIONS + GAP PROTECTION)
  // ==========================================================================
  async getConsentStatus(scope: CallTrackingAccessScope): Promise<{
    hasActiveConsent: boolean;
    activeConsent: CallConsentRecord | null;
    history: CallConsentRecord[];
    devices: CallDeviceRecord[];
  }> {
    if (!scope.employeeUuid) {
      return { hasActiveConsent: false, activeConsent: null, history: [], devices: [] };
    }
    const [consentsRes, devices] = await Promise.all([
      query(
        `SELECT *
         FROM public.call_consents
         WHERE company_id = $1 AND employee_id = $2::uuid
         ORDER BY accepted_at DESC
         LIMIT 20`,
        [scope.companyId, scope.employeeUuid]
      ),
      this.getMyDevices(scope),
    ]);

    const history = consentsRes.rows.map(mapConsentRow);
    const activeConsent = history.find((c) => c.withdrawnAt === null) || null;
    return {
      hasActiveConsent: Boolean(activeConsent),
      activeConsent,
      history,
      devices,
    };
  }

  async acceptConsent(
    scope: CallTrackingAccessScope,
    input: {
      consentVersion: string;
      deviceId?: string | null;
      deviceIdentifier?: string | null;
      ipAddress?: string | null;
      userAgent?: string | null;
    }
  ): Promise<CallConsentRecord> {
    if (!scope.employeeUuid) {
      throw Object.assign(
        new Error('No employee profile linked to your login account.'),
        { statusCode: 400, code: 'EMPLOYEE_PROFILE_REQUIRED' }
      );
    }

    return withTransaction(async (client) => {
      // Check if an active consent already exists; preserve its accepted_at idempotently
      const existing = await client.query(
        `SELECT *
         FROM public.call_consents
         WHERE company_id = $1 AND employee_id = $2::uuid AND withdrawn_at IS NULL
         ORDER BY accepted_at DESC
         LIMIT 1
         FOR UPDATE`,
        [scope.companyId, scope.employeeUuid]
      );
      if (existing.rows[0]) {
        return mapConsentRow(existing.rows[0]);
      }

      let resolvedDeviceId: string | null = null;
      if (input.deviceId) {
        const dRes = await client.query<{ id: string }>(
          `SELECT id FROM public.call_devices WHERE id = $1::uuid AND company_id = $2 AND employee_id = $3::uuid LIMIT 1`,
          [input.deviceId, scope.companyId, scope.employeeUuid]
        );
        resolvedDeviceId = dRes.rows[0]?.id || null;
      } else if (input.deviceIdentifier) {
        const dRes = await client.query<{ id: string }>(
          `SELECT id FROM public.call_devices WHERE device_identifier = $1 AND company_id = $2 AND employee_id = $3::uuid LIMIT 1`,
          [input.deviceIdentifier, scope.companyId, scope.employeeUuid]
        );
        resolvedDeviceId = dRes.rows[0]?.id || null;
      }

      // Insert a BRAND-NEW consent session with NOW() as accepted_at.
      // Any call prior to this timestamp (including during a stopped gap) is strictly rejected.
      const inserted = await client.query(
        `INSERT INTO public.call_consents (
           company_id, employee_id, consent_version, accepted_at, withdrawn_at,
           device_id, ip_address, user_agent
         )
         VALUES ($1, $2::uuid, $3, NOW(), NULL, $4::uuid, $5, $6)
         RETURNING *`,
        [
          scope.companyId,
          scope.employeeUuid,
          input.consentVersion || '1.0',
          resolvedDeviceId,
          input.ipAddress || null,
          input.userAgent || null,
        ]
      );

      if (resolvedDeviceId) {
        await client.query(
          `UPDATE public.call_devices SET is_active = TRUE, updated_at = NOW() WHERE id = $1::uuid AND company_id = $2`,
          [resolvedDeviceId, scope.companyId]
        );
      }

      // Close any open Tracking OFF period & notify the employee's reporting Manager
      if (await hasDatabaseTable('call_tracking_off_periods').catch(() => false)) {
        const closedRes = await client.query<{
          id: string;
          stopped_at: string;
          restarted_at: string;
        }>(
          `UPDATE public.call_tracking_off_periods
           SET restarted_at = NOW(), updated_at = NOW()
           WHERE company_id = $1 AND employee_id = $2::uuid AND restarted_at IS NULL
           RETURNING id, stopped_at, restarted_at`,
          [scope.companyId, scope.employeeUuid]
        );
        const closedPeriod = closedRes.rows[0];
        if (closedPeriod) {
          const offMins = Math.max(
            0,
            Math.round(
              (new Date(closedPeriod.restarted_at).getTime() -
                new Date(closedPeriod.stopped_at).getTime()) /
                60_000
            )
          );
          const offLabel =
            offMins >= 60
              ? `${Math.floor(offMins / 60)}h ${offMins % 60}m`
              : `${offMins}m`;
          const restartNotifId = await this.notifyManagerOfTrackingToggle({
            companyId: scope.companyId,
            employeeUuid: scope.employeeUuid!,
            employeeCode: scope.employeeCode,
            employeeName: scope.employeeName,
            eventType: 'restarted',
            periodId: closedPeriod.id,
            eventIso: closedPeriod.restarted_at,
            offDurationLabel: offLabel,
          });
          if (restartNotifId) {
            await client.query(
              `UPDATE public.call_tracking_off_periods
               SET restart_notification_id = $1::uuid, updated_at = NOW()
               WHERE id = $2::uuid`,
              [restartNotifId, closedPeriod.id]
            );
          }
        }
      }

      return mapConsentRow(inserted.rows[0]);
    });
  }

  private async notifyManagerOfTrackingToggle(params: {
    companyId: string;
    employeeUuid: string;
    employeeCode: string | null;
    employeeName: string;
    eventType: 'stopped' | 'restarted';
    periodId: string;
    eventIso: string;
    offDurationLabel?: string;
  }): Promise<string | null> {
    try {
      if (!(await hasDatabaseTable('notifications').catch(() => false))) return null;

      // Resolve the employee's reporting Manager in the SAME company (fallback to Company CEO)
      const empRes = await query<{
        reporting_manager_id: string | null;
        profile_data: any;
      }>(
        `SELECT reporting_manager_id::text AS reporting_manager_id, profile_data
         FROM public.employees
         WHERE company_id = $1 AND id = $2::uuid
         LIMIT 1`,
        [params.companyId, params.employeeUuid]
      );
      const rawMgr = String(
        empRes.rows[0]?.reporting_manager_id ||
          (empRes.rows[0]?.profile_data && typeof empRes.rows[0].profile_data === 'object'
            ? empRes.rows[0].profile_data.reportingManagerId || ''
            : '')
      ).trim();

      const targetIds = new Set<string>();
      if (rawMgr) {
        if (UUID_REGEX.test(rawMgr)) {
          const mgrCheck = await query<{ id: string }>(
            `SELECT id FROM public.employees
             WHERE company_id = $1 AND id = $2::uuid AND LOWER(COALESCE(status::text, 'active')) = 'active'
             LIMIT 1`,
            [params.companyId, rawMgr]
          );
          if (mgrCheck.rows[0]?.id && mgrCheck.rows[0].id !== params.employeeUuid) {
            targetIds.add(String(mgrCheck.rows[0].id));
          }
        } else {
          const mgrCheck = await query<{ id: string }>(
            `SELECT id FROM public.employees
             WHERE company_id = $1 AND LOWER(employee_id) = LOWER($2) AND LOWER(COALESCE(status::text, 'active')) = 'active'
             LIMIT 1`,
            [params.companyId, rawMgr]
          );
          if (mgrCheck.rows[0]?.id && mgrCheck.rows[0].id !== params.employeeUuid) {
            targetIds.add(String(mgrCheck.rows[0].id));
          }
        }
      }

      // Fallback to Company CEO if no active reporting manager is assigned
      if (targetIds.size === 0) {
        const hasRoles = await hasDatabaseTable('roles').catch(() => false);
        const ceoRes = await query<{ id: string }>(
          `SELECT e.id
           FROM public.employees e
           ${hasRoles ? 'LEFT JOIN public.roles r ON r.id = e.role_id' : ''}
           WHERE e.company_id = $1
             AND e.id <> $2::uuid
             AND LOWER(COALESCE(e.status::text, 'active')) = 'active'
             AND (
               ${hasRoles ? "LOWER(COALESCE(r.name, '')) IN ('ceo', 'admin', 'management')" : 'FALSE'}
               OR LOWER(COALESCE(e.designation, '')) IN ('ceo', 'chief executive officer', 'admin')
             )
           LIMIT 3`,
          [params.companyId, params.employeeUuid]
        );
        for (const r of ceoRes.rows) {
          if (r.id) targetIds.add(String(r.id));
        }
      }

      if (targetIds.size === 0) return null;

      const istTime = formatUtcToIstDisplay(params.eventIso);
      const staffLabel = params.employeeCode
        ? `${params.employeeName} (${params.employeeCode})`
        : params.employeeName;

      const title =
        params.eventType === 'stopped'
          ? `Call Tracking Turned OFF — ${params.employeeName}`
          : `Call Tracking Restarted — ${params.employeeName}`;
      const message =
        params.eventType === 'stopped'
          ? `${staffLabel} turned Call Tracking OFF at ${istTime}. Calls made during the OFF period are never collected or shown.`
          : `${staffLabel} restarted Call Tracking at ${istTime}${params.offDurationLabel ? ` (was OFF for ${params.offDurationLabel})` : ''}. Calls made during the OFF period were not collected.`;

      const notif = await notificationRepository.createNotification({
        companyId: params.companyId,
        title,
        message,
        priority: params.eventType === 'stopped' ? 'Important' : 'Normal',
        category: 'Call Tracking',
        module: 'call_tracking',
        recordId: params.periodId,
        eventType:
          params.eventType === 'stopped'
            ? 'CALL_TRACKING_OFF'
            : 'CALL_TRACKING_RESTARTED',
        dedupKey: `ct_toggle:${params.companyId}:${params.periodId}:${params.eventType}`,
        link: '/call-tracking',
        actionRequired: false,
        actionStatus: 'None',
        senderName: 'Call Tracking Alert',
        targetEmployeeIds: Array.from(targetIds),
        metadata: {
          employeeId: params.employeeUuid,
          employeeCode: params.employeeCode,
          employeeName: params.employeeName,
          eventType: params.eventType,
          periodId: params.periodId,
          eventTimeIst: istTime,
          offDurationLabel: params.offDurationLabel || null,
        },
      });
      return notif.id;
    } catch {
      return null;
    }
  }

  async withdrawConsent(
    scope: CallTrackingAccessScope,
    reason?: string
  ): Promise<{
    withdrawn: boolean;
    consent: CallConsentRecord | null;
  }> {
    if (!scope.employeeUuid) {
      throw Object.assign(
        new Error('No employee profile linked to your login account.'),
        { statusCode: 400, code: 'EMPLOYEE_PROFILE_REQUIRED' }
      );
    }

    return withTransaction(async (client) => {
      const upd = await client.query(
        `UPDATE public.call_consents
         SET withdrawn_at = NOW()
         WHERE company_id = $1 AND employee_id = $2::uuid AND withdrawn_at IS NULL
         RETURNING *`,
        [scope.companyId, scope.employeeUuid]
      );

      // Pause active tracking devices for this employee on withdrawal
      await client.query(
        `UPDATE public.call_devices
         SET is_active = FALSE, updated_at = NOW()
         WHERE company_id = $1 AND employee_id = $2::uuid AND is_active = TRUE`,
        [scope.companyId, scope.employeeUuid]
      );

      // Also withdraw any active Call Recording Sync consent when stopping Call Tracking
      if (await hasDatabaseTable('call_recording_consents').catch(() => false)) {
        await client.query(
          `UPDATE public.call_recording_consents
           SET withdrawn_at = NOW(), updated_at = NOW()
           WHERE company_id = $1 AND employee_id = $2::uuid AND withdrawn_at IS NULL`,
          [scope.companyId, scope.employeeUuid]
        );
      }

      // Record Tracking OFF period & notify the employee's Manager in the app
      if (
        upd.rows.length > 0 &&
        (await hasDatabaseTable('call_tracking_off_periods').catch(() => false))
      ) {
        const existingOpen = await client.query<{ id: string }>(
          `SELECT id FROM public.call_tracking_off_periods
           WHERE company_id = $1 AND employee_id = $2::uuid AND restarted_at IS NULL
           LIMIT 1`,
          [scope.companyId, scope.employeeUuid]
        );
        if (!existingOpen.rows[0]) {
          const offIns = await client.query<{ id: string; stopped_at: string }>(
            `INSERT INTO public.call_tracking_off_periods (
               company_id, employee_id, stopped_at, reason
             )
             VALUES ($1, $2::uuid, NOW(), $3)
             RETURNING id, stopped_at`,
            [scope.companyId, scope.employeeUuid, reason?.trim() || null]
          );
          const offRow = offIns.rows[0];
          if (offRow) {
            const stopNotifId = await this.notifyManagerOfTrackingToggle({
              companyId: scope.companyId,
              employeeUuid: scope.employeeUuid!,
              employeeCode: scope.employeeCode,
              employeeName: scope.employeeName,
              eventType: 'stopped',
              periodId: offRow.id,
              eventIso: offRow.stopped_at,
            });
            if (stopNotifId) {
              await client.query(
                `UPDATE public.call_tracking_off_periods
                 SET stop_notification_id = $1::uuid, updated_at = NOW()
                 WHERE id = $2::uuid`,
                [stopNotifId, offRow.id]
              );
            }
          }
        }
      }

      return {
        withdrawn: upd.rows.length > 0,
        consent: upd.rows[0] ? mapConsentRow(upd.rows[0]) : null,
      };
    });
  }

  // ==========================================================================
  // 3. BATCH CALL UPLOAD (CONSENT + GAP + SIM + RESET-SAFE DEDUPE + CRM MATCH)
  // ==========================================================================
  async uploadCallBatch(
    scope: CallTrackingAccessScope,
    input: {
      deviceId?: string;
      deviceIdentifier?: string;
      calls: CallBatchUploadItem[];
    }
  ): Promise<CallBatchUploadResult> {
    if (!scope.employeeUuid) {
      throw Object.assign(
        new Error('No employee profile linked to your login account.'),
        { statusCode: 400, code: 'EMPLOYEE_PROFILE_REQUIRED' }
      );
    }

    const hasCrmContacts = await hasDatabaseTable('crm_contacts').catch(() => false);

    return withTransaction(async (client) => {
      // 1. Verify active consent strictly on the server
      const consentsRes = await client.query<{
        id: string;
        accepted_at: string;
        withdrawn_at: string | null;
      }>(
        `SELECT id, accepted_at, withdrawn_at
         FROM public.call_consents
         WHERE company_id = $1 AND employee_id = $2::uuid
         ORDER BY accepted_at ASC`,
        [scope.companyId, scope.employeeUuid]
      );

      const allConsents = consentsRes.rows;
      const activeConsent = [...allConsents].reverse().find((c) => c.withdrawn_at === null);
      if (!activeConsent) {
        throw Object.assign(
          new Error('Active call tracking consent is required before uploading calls.'),
          { statusCode: 403, code: 'CONSENT_REQUIRED' }
        );
      }

      const activeAcceptedMs = new Date(activeConsent.accepted_at).getTime();
      const firstConsentMs = allConsents.length > 0 ? new Date(allConsents[0].accepted_at).getTime() : activeAcceptedMs;
      const priorWithdrawnConsents = allConsents.filter((c) => c.withdrawn_at !== null);

      // Load Tracking OFF periods so calls made during any OFF period are NEVER collected
      let offWindows: Array<{ startMs: number; endMs: number | null }> = [];
      if (await hasDatabaseTable('call_tracking_off_periods').catch(() => false)) {
        const offRes = await client.query<{ stopped_at: string; restarted_at: string | null }>(
          `SELECT stopped_at, restarted_at
           FROM public.call_tracking_off_periods
           WHERE company_id = $1 AND employee_id = $2::uuid`,
          [scope.companyId, scope.employeeUuid]
        );
        offWindows = offRes.rows.map((w) => ({
          startMs: new Date(w.stopped_at).getTime(),
          endMs: w.restarted_at ? new Date(w.restarted_at).getTime() : null,
        }));
      }

      // 2. Resolve caller's registered device (strictly scoped to company + employee)
      const deviceRes = input.deviceId
        ? await client.query(
            `SELECT * FROM public.call_devices
             WHERE id = $1::uuid AND company_id = $2 AND employee_id = $3::uuid
             LIMIT 1`,
            [input.deviceId, scope.companyId, scope.employeeUuid]
          )
        : await client.query(
            `SELECT * FROM public.call_devices
             WHERE device_identifier = $1 AND company_id = $2 AND employee_id = $3::uuid
             LIMIT 1`,
            [input.deviceIdentifier, scope.companyId, scope.employeeUuid]
          );

      const device = deviceRes.rows[0];
      if (!device) {
        throw Object.assign(
          new Error('Registered call tracking device not found for your account. Please register the device and select your office SIM first.'),
          { statusCode: 404, code: 'CALL_DEVICE_NOT_FOUND' }
        );
      }

      if (!device.is_active) {
        throw Object.assign(
          new Error('This phone is not currently active for your Call Tracking enrolment. Please re-enable Call Tracking on this phone.'),
          { statusCode: 403, code: 'CALL_DEVICE_INACTIVE' }
        );
      }

      if (!device.selected_office_sim && !device.selected_sim_slot) {
        throw Object.assign(
          new Error('Office SIM is not selected on this device. Calls cannot be uploaded until an office SIM is selected.'),
          { statusCode: 400, code: 'OFFICE_SIM_NOT_SELECTED' }
        );
      }

      // Per-employee AND per-phone enrolment cutoff:
      // 1) Never allow calls before activeConsent.accepted_at.
      // 2) Never allow calls before THIS employee's enrolment on THIS phone (device.created_at).
      // 3) If another employee previously used this same physical phone (device_identifier),
      //    never allow calls from before that other employee's last activity on this phone.
      const deviceCreatedMs = device.created_at
        ? new Date(device.created_at).getTime()
        : activeAcceptedMs;
      const otherEmpRes = await client.query<{ latest_ts: string | null }>(
        `SELECT MAX(GREATEST(created_at, updated_at, COALESCE(last_sync_at, created_at))) AS latest_ts
         FROM public.call_devices
         WHERE company_id = $1
           AND device_identifier = $2
           AND employee_id <> $3::uuid`,
        [scope.companyId, String(device.device_identifier), scope.employeeUuid]
      );
      const otherEmpLatestMs = otherEmpRes.rows[0]?.latest_ts
        ? new Date(otherEmpRes.rows[0].latest_ts).getTime()
        : 0;
      const effectiveStartMs = Math.max(
        activeAcceptedMs,
        Number.isNaN(deviceCreatedMs) ? activeAcceptedMs : deviceCreatedMs,
        Number.isNaN(otherEmpLatestMs) ? 0 : otherEmpLatestMs
      );

      // 3. Pre-match WhatsApp CRM leads strictly within the SAME company using Indian last-10 digits
      const crmLeadByLast10 = new Map<string, string>();
      if (hasCrmContacts) {
        const last10Set = Array.from(
          new Set(
            input.calls
              .map((c) => extractPhoneLast10(c.phoneNumber))
              .filter((v) => v.length >= 7)
          )
        );
        if (last10Set.length > 0) {
          const leadRes = await client.query<{ id: string; last10: string }>(
            `SELECT id, RIGHT(phone_normalized, 10) AS last10
             FROM public.crm_contacts
             WHERE company_id = $1
               AND RIGHT(phone_normalized, 10) = ANY($2::text[])
             ORDER BY updated_at DESC`,
            [scope.companyId, last10Set]
          );
          for (const lr of leadRes.rows) {
            const key = String(lr.last10 || '');
            if (key && !crmLeadByLast10.has(key)) {
              crmLeadByLast10.set(key, String(lr.id));
            }
          }
        }
      }

      // Load Excluded Numbers (company internal + this employee's personal) so calls
      // to/from excluded numbers are NEVER uploaded even if the phone cache is stale.
      const excludedLast10Set = new Set<string>();
      if (await hasDatabaseTable('call_excluded_numbers').catch(() => false)) {
        const exclRes = await client.query<{ phone_last10: string }>(
          `SELECT phone_last10
           FROM public.call_excluded_numbers
           WHERE company_id = $1
             AND (
               scope = 'company'
               OR (scope = 'personal' AND employee_id = $2::uuid)
             )`,
          [scope.companyId, scope.employeeUuid]
        );
        for (const row of exclRes.rows) {
          if (row.phone_last10) excludedLast10Set.add(String(row.phone_last10));
        }
      }

      const nowMs = Date.now();
      const maxFutureMs = nowMs + 5 * 60 * 1000;

      let inserted = 0;
      let duplicatesSkipped = 0;
      let rejectedPreConsent = 0;
      let rejectedConsentGap = 0;
      let rejectedMissingSim = 0;
      let rejectedWrongSim = 0;
      let rejectedInvalidTime = 0;
      let rejectedExcludedNumber = 0;
      let matchedLeadsCount = 0;

      for (const item of input.calls) {
        const startedDate = new Date(item.startedAt);
        const startedMs = startedDate.getTime();
        if (Number.isNaN(startedMs) || startedMs > maxFutureMs || startedMs < Date.UTC(2020, 0, 1)) {
          rejectedInvalidTime++;
          continue;
        }

        // Strict consent, gap, and per-device enrollment check:
        // NEVER accept any call started before max(activeConsent.accepted_at, device.created_at).
        // 1) If employee stopped tracking and re-enabled later, calls during the stopped gap
        //    have startedMs < activeAcceptedMs and are strictly blocked (rejectedConsentGap).
        // 2) If employee switched to a brand-new phone, calls from before this phone was
        //    registered have startedMs < deviceCreatedMs and are strictly blocked (rejectedPreConsent).
        if (startedMs < effectiveStartMs) {
          const fellInStoppedGap =
            startedMs < activeAcceptedMs &&
            priorWithdrawnConsents.length > 0 &&
            startedMs >= firstConsentMs;
          if (fellInStoppedGap) {
            rejectedConsentGap++;
          } else {
            rejectedPreConsent++;
          }
          continue;
        }

        const fellInOffPeriod = offWindows.some(
          (w) => startedMs >= w.startMs && (w.endMs === null || startedMs < w.endMs)
        );
        if (fellInOffPeriod) {
          rejectedConsentGap++;
          continue;
        }

        const cleanSim = String(item.simSlot || '').trim();
        if (!cleanSim || cleanSim.toLowerCase() === 'unknown') {
          rejectedMissingSim++;
          continue;
        }

        if (!doesSimMatchDeviceSelection(device, cleanSim)) {
          rejectedWrongSim++;
          continue;
        }

        const phoneNormalized = normalizePhoneDigits(item.phoneNumber);
        const phoneLast10 = extractPhoneLast10(item.phoneNumber);
        if (phoneNormalized.length < 3) {
          rejectedInvalidTime++;
          continue;
        }
        if (excludedLast10Set.has(phoneLast10)) {
          rejectedExcludedNumber++;
          continue;
        }

        const matchedLeadId = crmLeadByLast10.get(phoneLast10) || null;
        const ins = await client.query<{ id: string }>(
          `INSERT INTO public.call_logs (
             company_id, employee_id, device_id, device_call_id,
             phone_number, phone_normalized, phone_last10, contact_name,
             call_type, started_at, duration_seconds, sim_slot,
             lead_id, consent_id, synced_at
           )
           VALUES (
             $1, $2::uuid, $3::uuid, $4,
             $5, $6, $7, $8,
             $9, $10::timestamptz, $11, $12,
             $13::uuid, $14::uuid, NOW()
           )
           ON CONFLICT DO NOTHING
           RETURNING id`,
          [
            scope.companyId,
            scope.employeeUuid,
            device.id,
            item.deviceCallId.trim(),
            item.phoneNumber.trim(),
            phoneNormalized,
            phoneLast10,
            item.contactName ? item.contactName.trim() : null,
            item.callType,
            startedDate.toISOString(),
            Math.max(0, Math.floor(Number(item.durationSeconds || 0))),
            cleanSim,
            matchedLeadId,
            activeConsent.id,
          ]
        );

        if (ins.rows[0]?.id) {
          inserted++;
          if (matchedLeadId) matchedLeadsCount++;
        } else {
          duplicatesSkipped++;
        }
      }

      const syncedAt = new Date().toISOString();
      await client.query(
        `UPDATE public.call_devices
         SET last_sync_at = $1::timestamptz, is_active = TRUE, updated_at = NOW()
         WHERE id = $2::uuid AND company_id = $3`,
        [syncedAt, device.id, scope.companyId]
      );

      return {
        totalReceived: input.calls.length,
        inserted,
        duplicatesSkipped,
        rejectedPreConsent,
        rejectedConsentGap,
        rejectedMissingSim,
        rejectedWrongSim,
        rejectedInvalidTime,
        rejectedExcludedNumber,
        matchedLeadsCount,
        syncedAt,
      };
    });
  }

  // ==========================================================================
  // 4. LIST CALLS WITH FILTERS & PAGINATION
  // ==========================================================================
  async listCalls(
    scope: CallTrackingAccessScope,
    filters: {
      dateFrom?: string;
      dateTo?: string;
      employeeId?: string;
      callType?: string;
      minDuration?: number;
      maxDuration?: number;
      result?: string;
      search?: string;
      missedNotCalledBack?: boolean;
      leadId?: string;
      page?: number;
      pageSize?: number;
    }
  ): Promise<{ items: CallLogItem[]; total: number; page: number; pageSize: number }> {
    const page = Math.max(1, Number(filters.page || 1));
    const pageSize = Math.min(100, Math.max(1, Number(filters.pageSize || 20)));
    const offset = (page - 1) * pageSize;

    const hasCrmContacts = await hasDatabaseTable('crm_contacts').catch(() => false);
    const hasRecordings = await hasDatabaseTable('call_recordings').catch(() => false);
    const values: unknown[] = [scope.companyId];
    let where = `WHERE cl.company_id = $1`;

    const empScope = this.buildEmployeeScopeFilter(scope, filters.employeeId, 'cl', values);
    if (empScope.emptyResult) {
      return { items: [], total: 0, page, pageSize };
    }
    where += empScope.clause;

    if (filters.dateFrom || filters.dateTo) {
      const bounds = resolveIstDateBounds(filters.dateFrom, filters.dateTo);
      values.push(bounds.startUtc, bounds.endUtcExclusive);
      where += ` AND cl.started_at >= $${values.length - 1}::timestamptz AND cl.started_at < $${values.length}::timestamptz`;
    }

    if (filters.callType && filters.callType !== 'all') {
      values.push(filters.callType);
      where += ` AND cl.call_type = $${values.length}`;
    }

    if (typeof filters.minDuration === 'number') {
      values.push(filters.minDuration);
      where += ` AND cl.duration_seconds >= $${values.length}`;
    }

    if (typeof filters.maxDuration === 'number') {
      values.push(filters.maxDuration);
      where += ` AND cl.duration_seconds <= $${values.length}`;
    }

    if (filters.leadId) {
      values.push(filters.leadId);
      where += ` AND cl.lead_id = $${values.length}::uuid`;
    }

    if (filters.result && filters.result !== 'all') {
      values.push(filters.result);
      where += ` AND ln.call_result = $${values.length}`;
    }

    if (filters.search && filters.search.trim()) {
      const cleanSearch = filters.search.trim();
      const digitsOnly = normalizePhoneDigits(cleanSearch);
      values.push(`%${cleanSearch.toLowerCase()}%`);
      const textIdx = values.length;
      if (digitsOnly.length >= 3) {
        values.push(`%${digitsOnly}%`);
        const digitIdx = values.length;
        where += ` AND (
          LOWER(cl.phone_number) LIKE $${textIdx}
          OR cl.phone_normalized LIKE $${digitIdx}
          OR cl.phone_last10 LIKE $${digitIdx}
          OR LOWER(COALESCE(cl.contact_name, '')) LIKE $${textIdx}
          OR LOWER(CONCAT(COALESCE(e.first_name, ''), ' ', COALESCE(e.last_name, ''))) LIKE $${textIdx}
          ${hasCrmContacts ? `OR LOWER(COALESCE(cc.name, '')) LIKE $${textIdx}` : ''}
        )`;
      } else {
        where += ` AND (
          LOWER(cl.phone_number) LIKE $${textIdx}
          OR LOWER(COALESCE(cl.contact_name, '')) LIKE $${textIdx}
          OR LOWER(CONCAT(COALESCE(e.first_name, ''), ' ', COALESCE(e.last_name, ''))) LIKE $${textIdx}
          ${hasCrmContacts ? `OR LOWER(COALESCE(cc.name, '')) LIKE $${textIdx}` : ''}
        )`;
      }
    }

    if (filters.missedNotCalledBack) {
      where += ` AND cl.call_type = 'missed'
        AND NOT EXISTS (
          SELECT 1 FROM public.call_logs cb
          WHERE cb.company_id = cl.company_id
            AND cb.phone_last10 = cl.phone_last10
            AND cb.started_at > cl.started_at
            AND (cb.call_type = 'outgoing' OR (cb.call_type = 'incoming' AND cb.duration_seconds > 0))
        )`;
    }

    const latestNoteJoin = `
      LEFT JOIN LATERAL (
        SELECT cn.note, cn.call_result, cn.follow_up_date
        FROM public.call_notes cn
        WHERE cn.call_log_id = cl.id AND cn.company_id = cl.company_id
        ORDER BY cn.created_at DESC
        LIMIT 1
      ) ln ON TRUE
    `;

    const crmJoin = hasCrmContacts
      ? `LEFT JOIN public.crm_contacts cc ON cc.id = cl.lead_id AND cc.company_id = cl.company_id`
      : '';
    const recJoin = hasRecordings
      ? `LEFT JOIN public.call_recordings cr ON cr.call_log_id = cl.id AND cr.company_id = cl.company_id AND cr.deleted_at IS NULL`
      : '';
    const recCols = hasRecordings
      ? `cr.id AS rec_id, cr.original_file_name AS rec_file_name, cr.mime_type AS rec_mime_type, cr.file_size_bytes AS rec_file_size_bytes, cr.duration_seconds AS rec_duration_seconds, cr.phone_brand AS rec_phone_brand, cr.recorded_at AS rec_recorded_at, cr.uploaded_at AS rec_uploaded_at,`
      : `NULL::uuid AS rec_id, NULL::text AS rec_file_name, NULL::text AS rec_mime_type, NULL::bigint AS rec_file_size_bytes, NULL::int AS rec_duration_seconds, NULL::text AS rec_phone_brand, NULL::timestamptz AS rec_recorded_at, NULL::timestamptz AS rec_uploaded_at,`;

    const countRes = await query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt
       FROM public.call_logs cl
       LEFT JOIN public.employees e ON e.id = cl.employee_id AND e.company_id = cl.company_id
       ${crmJoin}
       ${latestNoteJoin}
       ${where}`,
      values
    );
    const total = Number(countRes.rows[0]?.cnt || 0);

    const dataValues = [...values, pageSize, offset];
    const limitIdx = dataValues.length - 1;
    const offsetIdx = dataValues.length;

    const rowsRes = await query(
      `SELECT
         cl.*,
         e.employee_id AS employee_code,
         TRIM(CONCAT(COALESCE(e.first_name, ''), ' ', COALESCE(e.last_name, ''))) AS employee_name,
         d.name AS department_name,
         ${hasCrmContacts ? 'cc.name AS lead_name,' : 'NULL::text AS lead_name,'}
         ${recCols}
         ln.note AS latest_note,
         ln.call_result AS latest_result,
         ln.follow_up_date AS latest_follow_up_date
       FROM public.call_logs cl
       LEFT JOIN public.employees e ON e.id = cl.employee_id AND e.company_id = cl.company_id
       LEFT JOIN public.departments d ON d.id = e.department_id
       ${crmJoin}
       ${recJoin}
       ${latestNoteJoin}
       ${where}
       ORDER BY cl.started_at DESC
       LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
      dataValues
    );

    return {
      items: rowsRes.rows.map(mapCallLogRow),
      total,
      page,
      pageSize,
    };
  }

  // ==========================================================================
  // 5. CALL DETAILS + NOTES
  // ==========================================================================
  async getCallById(
    scope: CallTrackingAccessScope,
    callId: string
  ): Promise<{ call: CallLogItem; notes: CallNoteRecord[] } | null> {
    if (!UUID_REGEX.test(callId)) return null;
    const hasCrmContacts = await hasDatabaseTable('crm_contacts').catch(() => false);
    const hasRecordings = await hasDatabaseTable('call_recordings').catch(() => false);
    const values: unknown[] = [scope.companyId, callId];
    const empScope = this.buildEmployeeScopeFilter(scope, undefined, 'cl', values);
    if (empScope.emptyResult) return null;

    const crmJoin = hasCrmContacts
      ? `LEFT JOIN public.crm_contacts cc ON cc.id = cl.lead_id AND cc.company_id = cl.company_id`
      : '';
    const recJoin = hasRecordings
      ? `LEFT JOIN public.call_recordings cr ON cr.call_log_id = cl.id AND cr.company_id = cl.company_id AND cr.deleted_at IS NULL`
      : '';
    const recCols = hasRecordings
      ? `cr.id AS rec_id, cr.original_file_name AS rec_file_name, cr.mime_type AS rec_mime_type, cr.file_size_bytes AS rec_file_size_bytes, cr.duration_seconds AS rec_duration_seconds, cr.phone_brand AS rec_phone_brand, cr.recorded_at AS rec_recorded_at, cr.uploaded_at AS rec_uploaded_at,`
      : `NULL::uuid AS rec_id, NULL::text AS rec_file_name, NULL::text AS rec_mime_type, NULL::bigint AS rec_file_size_bytes, NULL::int AS rec_duration_seconds, NULL::text AS rec_phone_brand, NULL::timestamptz AS rec_recorded_at, NULL::timestamptz AS rec_uploaded_at,`;

    const callRes = await query(
      `SELECT
         cl.*,
         e.employee_id AS employee_code,
         TRIM(CONCAT(COALESCE(e.first_name, ''), ' ', COALESCE(e.last_name, ''))) AS employee_name,
         d.name AS department_name,
         ${hasCrmContacts ? 'cc.name AS lead_name,' : 'NULL::text AS lead_name,'}
         ${recCols}
         NULL::text AS latest_note,
         NULL::text AS latest_result,
         NULL::timestamptz AS latest_follow_up_date
       FROM public.call_logs cl
       LEFT JOIN public.employees e ON e.id = cl.employee_id AND e.company_id = cl.company_id
       LEFT JOIN public.departments d ON d.id = e.department_id
       ${crmJoin}
       ${recJoin}
       WHERE cl.company_id = $1 AND cl.id = $2::uuid
       ${empScope.clause}
       LIMIT 1`,
      values
    );

    if (!callRes.rows[0]) return null;

    const notesRes = await query(
      `SELECT
         cn.*,
         TRIM(CONCAT(COALESCE(e.first_name, ''), ' ', COALESCE(e.last_name, ''))) AS employee_name
       FROM public.call_notes cn
       LEFT JOIN public.employees e ON e.id = cn.employee_id AND e.company_id = cn.company_id
       WHERE cn.company_id = $1 AND cn.call_log_id = $2::uuid
       ORDER BY cn.created_at DESC`,
      [scope.companyId, callId]
    );

    const notes = notesRes.rows.map(mapNoteRow);
    const call = mapCallLogRow(callRes.rows[0]);
    if (notes[0]) {
      call.latestNote = notes[0].note || null;
      call.latestResult = notes[0].callResult;
      call.latestFollowUpDate = notes[0].followUpDate;
    }

    return { call, notes };
  }

  async addCallNote(
    scope: CallTrackingAccessScope,
    callId: string,
    input: {
      note: string;
      callResult?: CallResult | null;
      followUpDate?: string | null;
    }
  ): Promise<{ note: CallNoteRecord; reminderCreated: boolean }> {
    if (!UUID_REGEX.test(callId)) {
      throw Object.assign(new Error('Invalid call log ID.'), { statusCode: 400, code: 'INVALID_CALL_ID' });
    }

    const detail = await this.getCallById(scope, callId);
    if (!detail) {
      throw Object.assign(new Error('Call record not found or outside your permitted scope.'), {
        statusCode: 404,
        code: 'CALL_NOT_FOUND',
      });
    }

    const authorEmployeeUuid = scope.employeeUuid || detail.call.employeeId;
    let followUpIso: string | null = null;
    let followUpDateIst: string | null = null;

    if (input.followUpDate && input.followUpDate.trim()) {
      const raw = input.followUpDate.trim();
      const parsed = /^\d{4}-\d{2}-\d{2}$/.test(raw)
        ? new Date(`${raw}T10:00:00.000+05:30`)
        : new Date(raw);
      if (Number.isNaN(parsed.getTime())) {
        throw Object.assign(new Error('Invalid followUpDate.'), { statusCode: 400, code: 'INVALID_FOLLOW_UP_DATE' });
      }
      followUpIso = parsed.toISOString();
      followUpDateIst = formatUtcToIstDate(parsed);
    }

    const inserted = await query(
      `INSERT INTO public.call_notes (
         company_id, call_log_id, employee_id, note, call_result, follow_up_date
       )
       VALUES ($1, $2::uuid, $3::uuid, $4, $5, $6::timestamptz)
       RETURNING *`,
      [
        scope.companyId,
        callId,
        authorEmployeeUuid,
        input.note.trim(),
        input.callResult ?? null,
        followUpIso,
      ]
    );

    let noteRow = mapNoteRow(inserted.rows[0]);
    noteRow.employeeName = scope.employeeName;

    let reminderCreated = false;
    if (followUpIso && followUpDateIst) {
      let reminderNotificationId: string | null = null;
      let reminderTaskId: string | null = null;
      const targetName = detail.call.leadName || detail.call.contactName || detail.call.phoneNumber;
      const reminderTitle = `Call Follow-Up: ${targetName}`;
      const reminderMsg = `Scheduled follow-up call with ${targetName} (${detail.call.phoneNumber}) on ${formatIsoDateDDMMYYYY(followUpDateIst)}${input.note.trim() ? ` — ${input.note.trim().slice(0, 160)}` : ''}`;

      // 1. Create reminder in existing Notifications system (scoped strictly to company & employee)
      try {
        if (await hasDatabaseTable('notifications')) {
          const notif = await notificationRepository.createNotification({
            companyId: scope.companyId,
            title: reminderTitle,
            message: reminderMsg,
            priority: 'Important',
            category: 'Call Tracking',
            module: 'call_tracking',
            recordId: callId,
            eventType: 'CALL_FOLLOW_UP_REMINDER',
            dedupKey: `ct_followup:${scope.companyId}:${noteRow.id}`,
            link: '/call-tracking',
            actionRequired: true,
            actionStatus: 'Pending',
            senderName: 'Call Tracking Reminder',
            targetEmployeeIds: [detail.call.employeeId],
            metadata: {
              callLogId: callId,
              callNoteId: noteRow.id,
              phoneNumber: detail.call.phoneNumber,
              leadId: detail.call.leadId,
              followUpDate: followUpIso,
              followUpDateIst,
            },
          });
          reminderNotificationId = notif.id;
          reminderCreated = true;
        }
      } catch {
        // Keep note creation resilient even if notifications table is absent in a minimal test
      }

      // 2. Create follow-up task in existing enterprise_tasks system
      try {
        if (await hasDatabaseTable('enterprise_tasks')) {
          const hasCompanyIdCol = await hasDatabaseColumn('enterprise_tasks', 'company_id');
          const taskId = `ct-followup-${crypto.randomUUID()}`;
          const taskNum = `CALL-${Date.now().toString().slice(-6)}`;
          const responsibleId = detail.call.employeeCode || detail.call.employeeId;
          const taskData = {
            id: taskId,
            taskNumber: taskNum,
            title: reminderTitle,
            description: reminderMsg,
            sourceModule: 'call_tracking',
            callLogId: callId,
            callNoteId: noteRow.id,
            phoneNumber: detail.call.phoneNumber,
            leadId: detail.call.leadId,
            dueDate: followUpDateIst,
            priority: 'High',
            overallStatus: 'OPEN',
            overallProgress: 0,
            assignedBy: scope.employeeName,
            responsiblePersonId: responsibleId,
            responsiblePersonName: detail.call.employeeName,
            assignees: [
              {
                employeeId: responsibleId,
                employeeName: detail.call.employeeName,
                role: 'Responsible',
                progressPercentage: 0,
              },
            ],
          };

          if (hasCompanyIdCol) {
            await query(
              `INSERT INTO public.enterprise_tasks (
                 id, company_id, task_number, title, assigned_by,
                 responsible_person_id, responsible_person_name, department,
                 priority, due_date, overall_status, overall_progress, task_data
               )
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'High', $9, 'OPEN', 0, $10::jsonb)`,
              [
                taskId,
                scope.companyId,
                taskNum,
                reminderTitle,
                scope.employeeName,
                responsibleId,
                detail.call.employeeName,
                detail.call.department || 'General',
                followUpDateIst,
                JSON.stringify(taskData),
              ]
            );
          } else {
            await query(
              `INSERT INTO public.enterprise_tasks (
                 id, task_number, title, assigned_by,
                 responsible_person_id, responsible_person_name, department,
                 priority, due_date, overall_status, overall_progress, task_data
               )
               VALUES ($1, $2, $3, $4, $5, $6, $7, 'High', $8, 'OPEN', 0, $9::jsonb)`,
              [
                taskId,
                taskNum,
                reminderTitle,
                scope.employeeName,
                responsibleId,
                detail.call.employeeName,
                detail.call.department || 'General',
                followUpDateIst,
                JSON.stringify(taskData),
              ]
            );
          }
          reminderTaskId = taskId;
          reminderCreated = true;
        }
      } catch {
        // Non-blocking fallback
      }

      if (reminderNotificationId || reminderTaskId) {
        await query(
          `UPDATE public.call_notes
           SET reminder_notification_id = $1::uuid,
               reminder_task_id = $2,
               updated_at = NOW()
           WHERE id = $3::uuid AND company_id = $4`,
          [reminderNotificationId, reminderTaskId, noteRow.id, scope.companyId]
        );
        noteRow = {
          ...noteRow,
          reminderNotificationId,
          reminderTaskId,
        };
      }
    }

    return { note: noteRow, reminderCreated };
  }

  // ==========================================================================
  // 6. WHATSAPP CRM LEAD LINKING & LEAD CALL HISTORY (SAME COMPANY ONLY)
  // ==========================================================================
  async addCallAsLead(
    scope: CallTrackingAccessScope,
    callId: string,
    input: {
      name?: string;
      email?: string;
      companyName?: string;
      category?: 'Customers' | 'Scanned Contacts' | 'Others';
      notes?: string;
    }
  ): Promise<{ lead: any; created: boolean; linkedCallsCount: number }> {
    const detail = await this.getCallById(scope, callId);
    if (!detail) {
      throw Object.assign(new Error('Call record not found or outside your permitted scope.'), {
        statusCode: 404,
        code: 'CALL_NOT_FOUND',
      });
    }

    if (!(await hasDatabaseTable('crm_contacts'))) {
      throw Object.assign(new Error('WhatsApp CRM contacts table is not available.'), {
        statusCode: 503,
        code: 'CRM_UNAVAILABLE',
      });
    }

    return withTransaction(async (client) => {
      const last10 = detail.call.phoneLast10;
      const existingRes = await client.query(
        `SELECT *
         FROM public.crm_contacts
         WHERE company_id = $1 AND RIGHT(phone_normalized, 10) = $2
         ORDER BY updated_at DESC
         LIMIT 1`,
        [scope.companyId, last10]
      );

      let lead = existingRes.rows[0] || null;
      let created = false;

      if (!lead) {
        const displayName =
          (input.name && input.name.trim()) ||
          detail.call.contactName ||
          detail.call.phoneNumber;
        const ins = await client.query(
          `INSERT INTO public.crm_contacts (
             company_id, phone, name, email, company_name, category,
             source_type, consent_status, notes
           )
           VALUES ($1, $2, $3, $4, $5, $6, 'MANUAL', 'Unknown', $7)
           RETURNING *`,
          [
            scope.companyId,
            detail.call.phoneNumber,
            displayName,
            input.email && input.email.trim() ? input.email.trim() : null,
            input.companyName && input.companyName.trim() ? input.companyName.trim() : null,
            input.category || 'Customers',
            input.notes && input.notes.trim() ? input.notes.trim() : `Added from Call Tracking by ${scope.employeeName}`,
          ]
        );
        lead = ins.rows[0];
        created = true;
      }

      // Link this call and any matching unlinked calls in the SAME company only
      const upd = await client.query(
        `UPDATE public.call_logs
         SET lead_id = $1::uuid
         WHERE company_id = $2
           AND phone_last10 = $3
           AND (id = $4::uuid OR lead_id IS NULL)`,
        [lead.id, scope.companyId, last10, callId]
      );

      return {
        lead: {
          id: String(lead.id),
          companyId: String(lead.company_id),
          name: String(lead.name),
          phone: String(lead.phone),
          email: lead.email ? String(lead.email) : null,
          companyName: lead.company_name ? String(lead.company_name) : null,
          category: String(lead.category || 'Customers'),
        },
        created,
        linkedCallsCount: upd.rowCount || 0,
      };
    });
  }

  async getLeadCallHistory(
    scope: CallTrackingAccessScope,
    leadId: string
  ): Promise<{ lead: { id: string; name: string; phone: string } | null; calls: CallLogItem[] }> {
    if (!UUID_REGEX.test(leadId)) {
      return { lead: null, calls: [] };
    }
    if (!(await hasDatabaseTable('crm_contacts'))) {
      return { lead: null, calls: [] };
    }

    const leadRes = await query<{
      id: string;
      name: string;
      phone: string;
      phone_normalized: string;
    }>(
      `SELECT id, name, phone, phone_normalized
       FROM public.crm_contacts
       WHERE id = $1::uuid AND company_id = $2
       LIMIT 1`,
      [leadId, scope.companyId]
    );
    const lead = leadRes.rows[0];
    if (!lead) {
      return { lead: null, calls: [] };
    }

    const last10 = extractPhoneLast10(lead.phone_normalized || lead.phone);
    const values: unknown[] = [scope.companyId, lead.id, last10, String(lead.name)];
    const empScope = this.buildEmployeeScopeFilter(scope, undefined, 'cl', values);
    if (empScope.emptyResult) {
      return {
        lead: { id: String(lead.id), name: String(lead.name), phone: String(lead.phone) },
        calls: [],
      };
    }

    const hasRecordings = await hasDatabaseTable('call_recordings').catch(() => false);
    const recJoin = hasRecordings
      ? `LEFT JOIN public.call_recordings cr ON cr.call_log_id = cl.id AND cr.company_id = cl.company_id AND cr.deleted_at IS NULL`
      : '';
    const recCols = hasRecordings
      ? `cr.id AS rec_id, cr.original_file_name AS rec_file_name, cr.mime_type AS rec_mime_type, cr.file_size_bytes AS rec_file_size_bytes, cr.duration_seconds AS rec_duration_seconds, cr.phone_brand AS rec_phone_brand, cr.recorded_at AS rec_recorded_at, cr.uploaded_at AS rec_uploaded_at,`
      : `NULL::uuid AS rec_id, NULL::text AS rec_file_name, NULL::text AS rec_mime_type, NULL::bigint AS rec_file_size_bytes, NULL::int AS rec_duration_seconds, NULL::text AS rec_phone_brand, NULL::timestamptz AS rec_recorded_at, NULL::timestamptz AS rec_uploaded_at,`;

    const res = await query(
      `SELECT
         cl.*,
         e.employee_id AS employee_code,
         TRIM(CONCAT(COALESCE(e.first_name, ''), ' ', COALESCE(e.last_name, ''))) AS employee_name,
         d.name AS department_name,
         $4::text AS lead_name,
         ${recCols}
         ln.note AS latest_note,
         ln.call_result AS latest_result,
         ln.follow_up_date AS latest_follow_up_date
       FROM public.call_logs cl
       LEFT JOIN public.employees e ON e.id = cl.employee_id AND e.company_id = cl.company_id
       LEFT JOIN public.departments d ON d.id = e.department_id
       ${recJoin}
       LEFT JOIN LATERAL (
         SELECT cn.note, cn.call_result, cn.follow_up_date
         FROM public.call_notes cn
         WHERE cn.call_log_id = cl.id AND cn.company_id = cl.company_id
         ORDER BY cn.created_at DESC
         LIMIT 1
       ) ln ON TRUE
       WHERE cl.company_id = $1
         AND (cl.lead_id = $2::uuid OR cl.phone_last10 = $3)
         ${empScope.clause}
       ORDER BY cl.started_at DESC
       LIMIT 200`,
      values
    );

    return {
      lead: { id: String(lead.id), name: String(lead.name), phone: String(lead.phone) },
      calls: res.rows.map(mapCallLogRow),
    };
  }

  // ==========================================================================
  // 7. SETTINGS (PER COMPANY — CEO ONLY FOR EDIT)
  // ==========================================================================
  async getSettings(companyId: string): Promise<CallSettingsRecord> {
    const res = await query(
      `SELECT * FROM public.call_settings WHERE company_id = $1 LIMIT 1`,
      [companyId]
    );
    const row = res.rows[0];
    if (!row) {
      return { companyId, ...DEFAULT_SETTINGS };
    }
    return {
      companyId: String(row.company_id),
      workingHoursStart: String(row.working_hours_start || '09:00'),
      workingHoursEnd: String(row.working_hours_end || '18:00'),
      workingDays: Array.isArray(row.working_days) ? row.working_days.map(String) : DEFAULT_SETTINGS.workingDays,
      dailyCallTarget: Number(row.daily_call_target ?? 30),
      retentionDays: Number(row.retention_days ?? 180),
      updatedByName: row.updated_by_name ? String(row.updated_by_name) : null,
      updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : null,
    };
  }

  async updateSettings(
    scope: CallTrackingAccessScope,
    input: {
      workingHoursStart: string;
      workingHoursEnd: string;
      workingDays: string[];
      dailyCallTarget: number;
      retentionDays: number;
    },
    actorUserId?: string | null
  ): Promise<CallSettingsRecord> {
    if (!scope.canManageSettings) {
      throw Object.assign(
        new Error('Only the Company CEO or Administrator can update Call Tracking settings.'),
        { statusCode: 403, code: 'CALL_SETTINGS_FORBIDDEN' }
      );
    }

    const res = await query(
      `INSERT INTO public.call_settings (
         company_id, working_hours_start, working_hours_end, working_days,
         daily_call_target, retention_days, updated_by_user_id, updated_by_name, updated_at
       )
       VALUES ($1, $2, $3, $4::text[], $5, $6, $7::uuid, $8, NOW())
       ON CONFLICT (company_id) DO UPDATE SET
         working_hours_start = EXCLUDED.working_hours_start,
         working_hours_end = EXCLUDED.working_hours_end,
         working_days = EXCLUDED.working_days,
         daily_call_target = EXCLUDED.daily_call_target,
         retention_days = EXCLUDED.retention_days,
         updated_by_user_id = EXCLUDED.updated_by_user_id,
         updated_by_name = EXCLUDED.updated_by_name,
         updated_at = NOW()
       RETURNING *`,
      [
        scope.companyId,
        input.workingHoursStart,
        input.workingHoursEnd,
        input.workingDays,
        input.dailyCallTarget,
        input.retentionDays,
        actorUserId && UUID_REGEX.test(actorUserId) ? actorUserId : null,
        scope.employeeName,
      ]
    );

    const row = res.rows[0];
    return {
      companyId: String(row.company_id),
      workingHoursStart: String(row.working_hours_start),
      workingHoursEnd: String(row.working_hours_end),
      workingDays: Array.isArray(row.working_days) ? row.working_days.map(String) : DEFAULT_SETTINGS.workingDays,
      dailyCallTarget: Number(row.daily_call_target),
      retentionDays: Number(row.retention_days),
      updatedByName: row.updated_by_name ? String(row.updated_by_name) : null,
      updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : null,
    };
  }

  // ==========================================================================
  // 8. DASHBOARD SUMMARY ANALYTICS
  // ==========================================================================
  async getSummary(
    scope: CallTrackingAccessScope,
    filters: { dateFrom?: string; dateTo?: string; employeeId?: string }
  ): Promise<CallSummaryAnalytics> {
    const bounds = resolveIstDateBounds(filters.dateFrom, filters.dateTo);
    const settings = await this.getSettings(scope.companyId);
    const hasCrmContacts = await hasDatabaseTable('crm_contacts').catch(() => false);

    const values: unknown[] = [scope.companyId, bounds.startUtc, bounds.endUtcExclusive];
    const empScope = this.buildEmployeeScopeFilter(scope, filters.employeeId, 'cl', values);

    const emptyAnalytics: CallSummaryAnalytics = {
      period: { dateFrom: bounds.dateFrom, dateTo: bounds.dateTo, timezone: 'Asia/Kolkata' },
      kpis: {
        totalCalls: 0,
        incomingCalls: 0,
        outgoingCalls: 0,
        missedCalls: 0,
        rejectedCalls: 0,
        connectedCalls: 0,
        totalTalkTimeSeconds: 0,
        avgDurationSeconds: 0,
        uniqueNumbersCalled: 0,
      },
      callsPerDay: [],
      callsPerHour: Array.from({ length: 24 }, (_, hour) => ({
        hour,
        label: `${String(hour).padStart(2, '0')}:00`,
        total: 0,
        incoming: 0,
        outgoing: 0,
        missed: 0,
      })),
      employeeComparison: [],
      missedNotCalledBack: [],
      staleDevices: [],
      trackingOffPeriods: [],
      settings,
    };

    if (empScope.emptyResult) {
      return emptyAnalytics;
    }

    const baseWhere = `WHERE cl.company_id = $1 AND cl.started_at >= $2::timestamptz AND cl.started_at < $3::timestamptz ${empScope.clause}`;

    // 1. KPI totals
    const kpiRes = await query(
      `SELECT
         COUNT(*)::int AS total_calls,
         COUNT(*) FILTER (WHERE cl.call_type = 'incoming')::int AS incoming_calls,
         COUNT(*) FILTER (WHERE cl.call_type = 'outgoing')::int AS outgoing_calls,
         COUNT(*) FILTER (WHERE cl.call_type = 'missed')::int AS missed_calls,
         COUNT(*) FILTER (WHERE cl.call_type = 'rejected')::int AS rejected_calls,
         COUNT(*) FILTER (WHERE cl.call_type IN ('incoming', 'outgoing') AND cl.duration_seconds > 0)::int AS connected_calls,
         COALESCE(SUM(cl.duration_seconds), 0)::int AS total_talk_time_seconds,
         COUNT(DISTINCT cl.phone_last10)::int AS unique_numbers_called
       FROM public.call_logs cl
       ${baseWhere}`,
      values
    );
    const kr = kpiRes.rows[0] || {};
    const connectedCalls = Number(kr.connected_calls || 0);
    const totalTalkTimeSeconds = Number(kr.total_talk_time_seconds || 0);

    // 2. Calls per day (IST)
    const perDayRes = await query(
      `SELECT
         TO_CHAR(cl.started_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS ist_date,
         COUNT(*)::int AS total,
         COUNT(*) FILTER (WHERE cl.call_type = 'incoming')::int AS incoming,
         COUNT(*) FILTER (WHERE cl.call_type = 'outgoing')::int AS outgoing,
         COUNT(*) FILTER (WHERE cl.call_type = 'missed')::int AS missed,
         COUNT(*) FILTER (WHERE cl.call_type = 'rejected')::int AS rejected,
         COUNT(*) FILTER (WHERE cl.call_type IN ('incoming', 'outgoing') AND cl.duration_seconds > 0)::int AS connected,
         COALESCE(SUM(cl.duration_seconds), 0)::int AS talk_time_seconds
       FROM public.call_logs cl
       ${baseWhere}
       GROUP BY 1
       ORDER BY 1 ASC`,
      values
    );

    // 3. Calls per hour (IST 0..23)
    const perHourRes = await query(
      `SELECT
         EXTRACT(HOUR FROM (cl.started_at AT TIME ZONE 'Asia/Kolkata'))::int AS ist_hour,
         COUNT(*)::int AS total,
         COUNT(*) FILTER (WHERE cl.call_type = 'incoming')::int AS incoming,
         COUNT(*) FILTER (WHERE cl.call_type = 'outgoing')::int AS outgoing,
         COUNT(*) FILTER (WHERE cl.call_type = 'missed')::int AS missed
       FROM public.call_logs cl
       ${baseWhere}
       GROUP BY 1
       ORDER BY 1 ASC`,
      values
    );
    const hourMap = new Map<number, any>();
    for (const r of perHourRes.rows) {
      hourMap.set(Number(r.ist_hour), r);
    }

    // 4. Employee comparison (with last sync + 24h warning)
    const empCompRes = await query(
      `SELECT
         cl.employee_id,
         e.employee_id AS employee_code,
         TRIM(CONCAT(COALESCE(e.first_name, ''), ' ', COALESCE(e.last_name, ''))) AS employee_name,
         COALESCE(d.name, 'General') AS department_name,
         COUNT(*)::int AS total_calls,
         COUNT(*) FILTER (WHERE cl.call_type = 'incoming')::int AS incoming_calls,
         COUNT(*) FILTER (WHERE cl.call_type = 'outgoing')::int AS outgoing_calls,
         COUNT(*) FILTER (WHERE cl.call_type = 'missed')::int AS missed_calls,
         COUNT(*) FILTER (WHERE cl.call_type IN ('incoming', 'outgoing') AND cl.duration_seconds > 0)::int AS connected_calls,
         COALESCE(SUM(cl.duration_seconds), 0)::int AS talk_time_seconds,
         (
           SELECT MAX(cd.last_sync_at)
           FROM public.call_devices cd
           WHERE cd.company_id = cl.company_id AND cd.employee_id = cl.employee_id AND cd.is_active = TRUE
         ) AS last_sync_at
       FROM public.call_logs cl
       LEFT JOIN public.employees e ON e.id = cl.employee_id AND e.company_id = cl.company_id
       LEFT JOIN public.departments d ON d.id = e.department_id
       ${baseWhere}
       GROUP BY cl.company_id, cl.employee_id, e.employee_id, e.first_name, e.last_name, d.name
       ORDER BY total_calls DESC, employee_name ASC`,
      values
    );

    const nowMs = Date.now();
    const periodTarget = settings.dailyCallTarget * bounds.dayCount;

    const employeeComparison = empCompRes.rows.map((r: any) => {
      const total = Number(r.total_calls || 0);
      const connected = Number(r.connected_calls || 0);
      const talkSec = Number(r.talk_time_seconds || 0);
      const lastSyncAt = r.last_sync_at ? new Date(r.last_sync_at).toISOString() : null;
      const syncStale24h = !lastSyncAt || nowMs - new Date(lastSyncAt).getTime() >= 24 * 60 * 60 * 1000;
      return {
        employeeId: String(r.employee_id),
        employeeCode: String(r.employee_code || ''),
        employeeName: String(r.employee_name || 'Unknown').trim(),
        department: String(r.department_name || 'General'),
        totalCalls: total,
        incomingCalls: Number(r.incoming_calls || 0),
        outgoingCalls: Number(r.outgoing_calls || 0),
        missedCalls: Number(r.missed_calls || 0),
        connectedCalls: connected,
        talkTimeSeconds: talkSec,
        avgDurationSeconds: connected > 0 ? Math.round(talkSec / connected) : 0,
        dailyTarget: settings.dailyCallTarget,
        periodTarget,
        targetAchievementPct: periodTarget > 0 ? Math.round((total / periodTarget) * 100) : 0,
        lastSyncAt,
        syncStale24h,
      };
    });

    // 5. Missed, not called back
    const missedRes = await query(
      `SELECT
         cl.id,
         cl.employee_id,
         TRIM(CONCAT(COALESCE(e.first_name, ''), ' ', COALESCE(e.last_name, ''))) AS employee_name,
         cl.phone_number,
         cl.phone_last10,
         cl.contact_name,
         cl.lead_id,
         ${hasCrmContacts ? 'cc.name AS lead_name,' : 'NULL::text AS lead_name,'}
         cl.started_at,
         cl.sim_slot
       FROM public.call_logs cl
       LEFT JOIN public.employees e ON e.id = cl.employee_id AND e.company_id = cl.company_id
       ${hasCrmContacts ? 'LEFT JOIN public.crm_contacts cc ON cc.id = cl.lead_id AND cc.company_id = cl.company_id' : ''}
       ${baseWhere}
         AND cl.call_type = 'missed'
         AND NOT EXISTS (
           SELECT 1 FROM public.call_logs cb
           WHERE cb.company_id = cl.company_id
             AND cb.phone_last10 = cl.phone_last10
             AND cb.started_at > cl.started_at
             AND (cb.call_type = 'outgoing' OR (cb.call_type = 'incoming' AND cb.duration_seconds > 0))
         )
       ORDER BY cl.started_at DESC
       LIMIT 100`,
      values
    );

    // 6. Active consented phones not synced in 24+ hours (scoped by role)
    const staleValues: unknown[] = [scope.companyId];
    const staleEmpScope = this.buildEmployeeScopeFilter(scope, filters.employeeId, 'cd', staleValues);
    const staleRes = staleEmpScope.emptyResult
      ? { rows: [] }
      : await query(
          `SELECT
             cd.id AS device_id,
             cd.employee_id,
             e.employee_id AS employee_code,
             TRIM(CONCAT(COALESCE(e.first_name, ''), ' ', COALESCE(e.last_name, ''))) AS employee_name,
             cd.phone_model,
             cd.selected_office_sim,
             cd.last_sync_at
           FROM public.call_devices cd
           JOIN public.call_consents cc
             ON cc.company_id = cd.company_id
            AND cc.employee_id = cd.employee_id
            AND cc.withdrawn_at IS NULL
           LEFT JOIN public.employees e ON e.id = cd.employee_id AND e.company_id = cd.company_id
           WHERE cd.company_id = $1
             AND cd.is_active = TRUE
             AND (cd.last_sync_at IS NULL OR cd.last_sync_at < NOW() - INTERVAL '24 hours')
             ${staleEmpScope.clause}
           ORDER BY cd.last_sync_at ASC NULLS FIRST`,
          staleValues
        );

    // 7. Tracking OFF periods overlapping selected date range or currently OFF (RBAC-scoped)
    let trackingOffPeriods: CallTrackingOffPeriodRecord[] = [];
    if (await hasDatabaseTable('call_tracking_off_periods').catch(() => false)) {
      const offValues: unknown[] = [scope.companyId, bounds.startUtc, bounds.endUtcExclusive];
      const offEmpScope = this.buildEmployeeScopeFilter(scope, filters.employeeId, 'op', offValues);
      if (!offEmpScope.emptyResult) {
        const offRows = await query(
          `SELECT
             op.id,
             op.employee_id,
             COALESCE(e.employee_id, '') AS employee_code,
             TRIM(CONCAT(COALESCE(e.first_name, ''), ' ', COALESCE(e.last_name, ''))) AS employee_name,
             COALESCE(d.name, 'General') AS department_name,
             op.stopped_at,
             op.restarted_at,
             op.reason
           FROM public.call_tracking_off_periods op
           LEFT JOIN public.employees e ON e.id = op.employee_id AND e.company_id = op.company_id
           LEFT JOIN public.departments d ON d.id = e.department_id
           WHERE op.company_id = $1
             AND (
               op.restarted_at IS NULL
               OR (op.stopped_at < $3::timestamptz AND op.restarted_at >= $2::timestamptz)
             )
             ${offEmpScope.clause}
           ORDER BY op.stopped_at DESC
           LIMIT 100`,
          offValues
        );
        trackingOffPeriods = offRows.rows.map((r: any) => {
          const stoppedIso = new Date(r.stopped_at).toISOString();
          const restartedIso = r.restarted_at ? new Date(r.restarted_at).toISOString() : null;
          const endMs = restartedIso ? new Date(restartedIso).getTime() : Date.now();
          const mins = Math.max(0, Math.round((endMs - new Date(stoppedIso).getTime()) / 60_000));
          const durFmt = mins >= 60 ? `${Math.floor(mins / 60)}h ${mins % 60}m` : `${mins}m`;
          return {
            id: String(r.id),
            employeeId: String(r.employee_id),
            employeeCode: String(r.employee_code || ''),
            employeeName: String(r.employee_name || 'Employee').trim(),
            department: String(r.department_name || 'General'),
            stoppedAt: stoppedIso,
            stoppedAtIst: formatUtcToIstDisplay(stoppedIso),
            restartedAt: restartedIso,
            restartedAtIst: restartedIso ? formatUtcToIstDisplay(restartedIso) : null,
            durationMinutes: mins,
            durationFormatted: durFmt,
            isCurrentlyOff: restartedIso === null,
            reason: r.reason ? String(r.reason) : null,
          };
        });
      }
    }

    return {
      period: { dateFrom: bounds.dateFrom, dateTo: bounds.dateTo, timezone: 'Asia/Kolkata' },
      kpis: {
        totalCalls: Number(kr.total_calls || 0),
        incomingCalls: Number(kr.incoming_calls || 0),
        outgoingCalls: Number(kr.outgoing_calls || 0),
        missedCalls: Number(kr.missed_calls || 0),
        rejectedCalls: Number(kr.rejected_calls || 0),
        connectedCalls,
        totalTalkTimeSeconds,
        avgDurationSeconds: connectedCalls > 0 ? Math.round(totalTalkTimeSeconds / connectedCalls) : 0,
        uniqueNumbersCalled: Number(kr.unique_numbers_called || 0),
      },
      callsPerDay: perDayRes.rows.map((r: any) => ({
        date: String(r.ist_date),
        label: formatIsoDateDDMMYYYY(String(r.ist_date)),
        total: Number(r.total || 0),
        incoming: Number(r.incoming || 0),
        outgoing: Number(r.outgoing || 0),
        missed: Number(r.missed || 0),
        rejected: Number(r.rejected || 0),
        connected: Number(r.connected || 0),
        talkTimeSeconds: Number(r.talk_time_seconds || 0),
      })),
      callsPerHour: Array.from({ length: 24 }, (_, hour) => {
        const r = hourMap.get(hour);
        return {
          hour,
          label: `${String(hour).padStart(2, '0')}:00`,
          total: Number(r?.total || 0),
          incoming: Number(r?.incoming || 0),
          outgoing: Number(r?.outgoing || 0),
          missed: Number(r?.missed || 0),
        };
      }),
      employeeComparison,
      missedNotCalledBack: missedRes.rows.map((r: any) => {
        const startedIso = new Date(r.started_at).toISOString();
        return {
          id: String(r.id),
          employeeId: String(r.employee_id),
          employeeName: String(r.employee_name || 'Unknown').trim(),
          phoneNumber: String(r.phone_number),
          phoneLast10: String(r.phone_last10),
          contactName: r.contact_name ? String(r.contact_name) : null,
          leadId: r.lead_id ? String(r.lead_id) : null,
          leadName: r.lead_name ? String(r.lead_name) : null,
          startedAt: startedIso,
          startedAtIst: formatUtcToIstDisplay(startedIso),
          simSlot: String(r.sim_slot || ''),
        };
      }),
      staleDevices: staleRes.rows.map((r: any) => {
        const lastSyncAt = r.last_sync_at ? new Date(r.last_sync_at).toISOString() : null;
        const hoursSinceSync = lastSyncAt
          ? Math.round((nowMs - new Date(lastSyncAt).getTime()) / (60 * 60 * 1000))
          : null;
        return {
          deviceId: String(r.device_id),
          employeeId: String(r.employee_id),
          employeeCode: String(r.employee_code || ''),
          employeeName: String(r.employee_name || 'Unknown').trim(),
          phoneModel: String(r.phone_model || ''),
          selectedOfficeSim: r.selected_office_sim ? String(r.selected_office_sim) : null,
          lastSyncAt,
          hoursSinceSync,
        };
      }),
      trackingOffPeriods,
      settings,
    };
  }

  // ==========================================================================
  // 9. REPORTS DATA (Daily Call, Employee-wise, Missed Calls, Lead-wise)
  // ==========================================================================
  async getReportRows(
    scope: CallTrackingAccessScope,
    reportType: CallReportType,
    filters: { dateFrom?: string; dateTo?: string; employeeId?: string }
  ): Promise<{
    title: string;
    period: { dateFrom: string; dateTo: string };
    columns: Array<{ key: string; label: string }>;
    rows: Array<Record<string, string | number>>;
  }> {
    const bounds = resolveIstDateBounds(filters.dateFrom, filters.dateTo);
    const settings = await this.getSettings(scope.companyId);
    const hasCrmContacts = await hasDatabaseTable('crm_contacts').catch(() => false);
    const values: unknown[] = [scope.companyId, bounds.startUtc, bounds.endUtcExclusive];
    const empScope = this.buildEmployeeScopeFilter(scope, filters.employeeId, 'cl', values);

    if (reportType === 'daily_call') {
      const columns = [
        { key: 'date', label: 'Date (IST)' },
        { key: 'employeeCode', label: 'Employee ID' },
        { key: 'employeeName', label: 'Employee Name' },
        { key: 'department', label: 'Department' },
        { key: 'totalCalls', label: 'Total Calls' },
        { key: 'incoming', label: 'Incoming' },
        { key: 'outgoing', label: 'Outgoing' },
        { key: 'missed', label: 'Missed' },
        { key: 'rejected', label: 'Rejected' },
        { key: 'connected', label: 'Connected' },
        { key: 'talkTimeSeconds', label: 'Talk Time (sec)' },
        { key: 'avgDurationSeconds', label: 'Avg Duration (sec)' },
      ];
      if (empScope.emptyResult) {
        return { title: 'Daily Call Report', period: { dateFrom: bounds.dateFrom, dateTo: bounds.dateTo }, columns, rows: [] };
      }
      const res = await query(
        `SELECT
           TO_CHAR(cl.started_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS ist_date,
           COALESCE(e.employee_id, '') AS employee_code,
           TRIM(CONCAT(COALESCE(e.first_name, ''), ' ', COALESCE(e.last_name, ''))) AS employee_name,
           COALESCE(d.name, 'General') AS department_name,
           COUNT(*)::int AS total_calls,
           COUNT(*) FILTER (WHERE cl.call_type = 'incoming')::int AS incoming,
           COUNT(*) FILTER (WHERE cl.call_type = 'outgoing')::int AS outgoing,
           COUNT(*) FILTER (WHERE cl.call_type = 'missed')::int AS missed,
           COUNT(*) FILTER (WHERE cl.call_type = 'rejected')::int AS rejected,
           COUNT(*) FILTER (WHERE cl.call_type IN ('incoming', 'outgoing') AND cl.duration_seconds > 0)::int AS connected,
           COALESCE(SUM(cl.duration_seconds), 0)::int AS talk_time_seconds
         FROM public.call_logs cl
         LEFT JOIN public.employees e ON e.id = cl.employee_id AND e.company_id = cl.company_id
         LEFT JOIN public.departments d ON d.id = e.department_id
         WHERE cl.company_id = $1 AND cl.started_at >= $2::timestamptz AND cl.started_at < $3::timestamptz
           ${empScope.clause}
         GROUP BY 1, e.employee_id, e.first_name, e.last_name, d.name
         ORDER BY 1 DESC, employee_name ASC`,
        values
      );
      return {
        title: 'Daily Call Report',
        period: { dateFrom: bounds.dateFrom, dateTo: bounds.dateTo },
        columns,
        rows: res.rows.map((r: any) => {
          const connected = Number(r.connected || 0);
          const talk = Number(r.talk_time_seconds || 0);
          return {
            date: formatIsoDateDDMMYYYY(String(r.ist_date)),
            employeeCode: String(r.employee_code || ''),
            employeeName: String(r.employee_name || 'Unknown').trim(),
            department: String(r.department_name || 'General'),
            totalCalls: Number(r.total_calls || 0),
            incoming: Number(r.incoming || 0),
            outgoing: Number(r.outgoing || 0),
            missed: Number(r.missed || 0),
            rejected: Number(r.rejected || 0),
            connected,
            talkTimeSeconds: talk,
            avgDurationSeconds: connected > 0 ? Math.round(talk / connected) : 0,
          };
        }),
      };
    }

    if (reportType === 'employee_wise') {
      const summary = await this.getSummary(scope, filters);
      return {
        title: 'Employee-wise Call Report',
        period: { dateFrom: bounds.dateFrom, dateTo: bounds.dateTo },
        columns: [
          { key: 'employeeCode', label: 'Employee ID' },
          { key: 'employeeName', label: 'Employee Name' },
          { key: 'department', label: 'Department' },
          { key: 'totalCalls', label: 'Total Calls' },
          { key: 'incomingCalls', label: 'Incoming' },
          { key: 'outgoingCalls', label: 'Outgoing' },
          { key: 'connectedCalls', label: 'Connected' },
          { key: 'missedCalls', label: 'Missed' },
          { key: 'talkTimeSeconds', label: 'Talk Time (sec)' },
          { key: 'avgDurationSeconds', label: 'Avg Duration (sec)' },
          { key: 'periodTarget', label: 'Target Calls' },
          { key: 'targetAchievementPct', label: 'Target %' },
          { key: 'lastSyncIst', label: 'Last Sync (IST)' },
        ],
        rows: summary.employeeComparison.map((e) => ({
          employeeCode: e.employeeCode,
          employeeName: e.employeeName,
          department: e.department,
          totalCalls: e.totalCalls,
          incomingCalls: e.incomingCalls,
          outgoingCalls: e.outgoingCalls,
          connectedCalls: e.connectedCalls,
          missedCalls: e.missedCalls,
          talkTimeSeconds: e.talkTimeSeconds,
          avgDurationSeconds: e.avgDurationSeconds,
          periodTarget: e.periodTarget,
          targetAchievementPct: e.targetAchievementPct,
          lastSyncIst: e.lastSyncAt ? formatUtcToIstDisplay(e.lastSyncAt) : 'Never',
        })),
      };
    }

    if (reportType === 'missed_calls') {
      const columns = [
        { key: 'startedAtIst', label: 'Date & Time (IST)' },
        { key: 'employeeCode', label: 'Employee ID' },
        { key: 'employeeName', label: 'Employee Name' },
        { key: 'phoneNumber', label: 'Phone Number' },
        { key: 'contactOrLead', label: 'Contact / Lead' },
        { key: 'simSlot', label: 'SIM Slot' },
        { key: 'calledBack', label: 'Called Back?' },
        { key: 'latestResult', label: 'Result' },
        { key: 'latestNote', label: 'Note' },
      ];
      if (empScope.emptyResult) {
        return { title: 'Missed Calls Report', period: { dateFrom: bounds.dateFrom, dateTo: bounds.dateTo }, columns, rows: [] };
      }
      const res = await query(
        `SELECT
           cl.started_at,
           COALESCE(e.employee_id, '') AS employee_code,
           TRIM(CONCAT(COALESCE(e.first_name, ''), ' ', COALESCE(e.last_name, ''))) AS employee_name,
           cl.phone_number,
           COALESCE(${hasCrmContacts ? 'cc.name, ' : ''}cl.contact_name, 'Unknown') AS contact_or_lead,
           cl.sim_slot,
           EXISTS (
             SELECT 1 FROM public.call_logs cb
             WHERE cb.company_id = cl.company_id
               AND cb.phone_last10 = cl.phone_last10
               AND cb.started_at > cl.started_at
               AND (cb.call_type = 'outgoing' OR (cb.call_type = 'incoming' AND cb.duration_seconds > 0))
           ) AS called_back,
           ln.call_result AS latest_result,
           ln.note AS latest_note
         FROM public.call_logs cl
         LEFT JOIN public.employees e ON e.id = cl.employee_id AND e.company_id = cl.company_id
         ${hasCrmContacts ? 'LEFT JOIN public.crm_contacts cc ON cc.id = cl.lead_id AND cc.company_id = cl.company_id' : ''}
         LEFT JOIN LATERAL (
           SELECT cn.call_result, cn.note
           FROM public.call_notes cn
           WHERE cn.call_log_id = cl.id AND cn.company_id = cl.company_id
           ORDER BY cn.created_at DESC
           LIMIT 1
         ) ln ON TRUE
         WHERE cl.company_id = $1
           AND cl.call_type = 'missed'
           AND cl.started_at >= $2::timestamptz
           AND cl.started_at < $3::timestamptz
           ${empScope.clause}
         ORDER BY cl.started_at DESC`,
        values
      );
      return {
        title: 'Missed Calls Report',
        period: { dateFrom: bounds.dateFrom, dateTo: bounds.dateTo },
        columns,
        rows: res.rows.map((r: any) => ({
          startedAtIst: formatUtcToIstDisplay(r.started_at),
          employeeCode: String(r.employee_code || ''),
          employeeName: String(r.employee_name || 'Unknown').trim(),
          phoneNumber: String(r.phone_number || ''),
          contactOrLead: String(r.contact_or_lead || 'Unknown'),
          simSlot: String(r.sim_slot || ''),
          calledBack: r.called_back ? 'Yes' : 'No',
          latestResult: r.latest_result ? String(r.latest_result) : '',
          latestNote: r.latest_note ? String(r.latest_note) : '',
        })),
      };
    }

    // lead_wise
    const columns = [
      { key: 'leadName', label: 'Lead / Contact' },
      { key: 'phoneNumber', label: 'Phone Number' },
      { key: 'leadCompany', label: 'Company' },
      { key: 'totalCalls', label: 'Total Calls' },
      { key: 'incoming', label: 'Incoming' },
      { key: 'outgoing', label: 'Outgoing' },
      { key: 'missed', label: 'Missed' },
      { key: 'connected', label: 'Connected' },
      { key: 'talkTimeSeconds', label: 'Talk Time (sec)' },
      { key: 'lastCallIst', label: 'Last Call (IST)' },
      { key: 'latestResult', label: 'Latest Result' },
    ];
    if (empScope.emptyResult) {
      return { title: 'Lead-wise Call Report', period: { dateFrom: bounds.dateFrom, dateTo: bounds.dateTo }, columns, rows: [] };
    }
    const leadRes = await query(
      `SELECT
         cl.phone_last10,
         MAX(cl.phone_number) AS phone_number,
         COALESCE(MAX(${hasCrmContacts ? 'cc.name' : 'NULL::text'}), MAX(cl.contact_name), 'Unknown Lead') AS lead_name,
         COALESCE(MAX(${hasCrmContacts ? 'cc.company_name' : 'NULL::text'}), '') AS lead_company,
         COUNT(*)::int AS total_calls,
         COUNT(*) FILTER (WHERE cl.call_type = 'incoming')::int AS incoming,
         COUNT(*) FILTER (WHERE cl.call_type = 'outgoing')::int AS outgoing,
         COUNT(*) FILTER (WHERE cl.call_type = 'missed')::int AS missed,
         COUNT(*) FILTER (WHERE cl.call_type IN ('incoming', 'outgoing') AND cl.duration_seconds > 0)::int AS connected,
         COALESCE(SUM(cl.duration_seconds), 0)::int AS talk_time_seconds,
         MAX(cl.started_at) AS last_call_at,
         (
           SELECT cn.call_result
           FROM public.call_notes cn
           JOIN public.call_logs cl2 ON cl2.id = cn.call_log_id
           WHERE cn.company_id = cl.company_id
             AND cl2.company_id = cl.company_id
             AND cl2.phone_last10 = cl.phone_last10
             AND cn.call_result IS NOT NULL
           ORDER BY cn.created_at DESC
           LIMIT 1
         ) AS latest_result
       FROM public.call_logs cl
       ${hasCrmContacts ? 'LEFT JOIN public.crm_contacts cc ON cc.id = cl.lead_id AND cc.company_id = cl.company_id' : ''}
       WHERE cl.company_id = $1
         AND cl.started_at >= $2::timestamptz
         AND cl.started_at < $3::timestamptz
         ${empScope.clause}
       GROUP BY cl.company_id, cl.phone_last10
       ORDER BY total_calls DESC, last_call_at DESC`,
      values
    );

    // Keep lint/unused check happy for settings
    void settings;

    return {
      title: 'Lead-wise Call Report',
      period: { dateFrom: bounds.dateFrom, dateTo: bounds.dateTo },
      columns,
      rows: leadRes.rows.map((r: any) => ({
        leadName: String(r.lead_name || 'Unknown Lead'),
        phoneNumber: String(r.phone_number || r.phone_last10 || ''),
        leadCompany: String(r.lead_company || ''),
        totalCalls: Number(r.total_calls || 0),
        incoming: Number(r.incoming || 0),
        outgoing: Number(r.outgoing || 0),
        missed: Number(r.missed || 0),
        connected: Number(r.connected || 0),
        talkTimeSeconds: Number(r.talk_time_seconds || 0),
        lastCallIst: r.last_call_at ? formatUtcToIstDisplay(r.last_call_at) : '',
        latestResult: r.latest_result ? String(r.latest_result) : '',
      })),
    };
  }

  // ==========================================================================
  // 10. EXPORT AUDIT LOGGING
  // ==========================================================================
  async recordExportLog(params: {
    companyId: string;
    userId?: string | null;
    employeeId?: string | null;
    name: string;
    email?: string | null;
    role?: string | null;
    reportType: string;
    format: CallExportFormat;
    filters: Record<string, unknown>;
    rowCount: number;
    ipAddress?: string | null;
  }): Promise<string> {
    const res = await query<{ id: string }>(
      `INSERT INTO public.call_export_logs (
         company_id, exported_by_user_id, exported_by_employee_id, exported_by_name,
         exported_by_email, exported_by_role, report_type, format,
         filters_json, row_count, ip_address, exported_at
       )
       VALUES ($1, $2::uuid, $3::uuid, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, NOW())
       RETURNING id`,
      [
        params.companyId,
        params.userId && UUID_REGEX.test(params.userId) ? params.userId : null,
        params.employeeId && UUID_REGEX.test(params.employeeId) ? params.employeeId : null,
        params.name,
        params.email || null,
        params.role || null,
        params.reportType,
        params.format,
        JSON.stringify(params.filters || {}),
        Math.max(0, Number(params.rowCount || 0)),
        params.ipAddress || null,
      ]
    );
    return String(res.rows[0].id);
  }

  async listExportLogs(scope: CallTrackingAccessScope, limit = 50): Promise<any[]> {
    if (scope.level !== 'all') {
      throw Object.assign(new Error('Only CEO or HR can view company export logs.'), {
        statusCode: 403,
        code: 'EXPORT_LOGS_FORBIDDEN',
      });
    }
    const res = await query(
      `SELECT *
       FROM public.call_export_logs
       WHERE company_id = $1
       ORDER BY exported_at DESC
       LIMIT $2`,
      [scope.companyId, Math.min(200, Math.max(1, limit))]
    );
    return res.rows.map((r: any) => ({
      id: String(r.id),
      companyId: String(r.company_id),
      exportedByName: String(r.exported_by_name),
      exportedByEmail: r.exported_by_email ? String(r.exported_by_email) : null,
      exportedByRole: r.exported_by_role ? String(r.exported_by_role) : null,
      reportType: String(r.report_type),
      format: String(r.format),
      filters: r.filters_json || {},
      rowCount: Number(r.row_count || 0),
      ipAddress: r.ip_address ? String(r.ip_address) : null,
      exportedAt: new Date(r.exported_at).toISOString(),
      exportedAtIst: formatUtcToIstDisplay(r.exported_at),
    }));
  }

  // ==========================================================================
  // 11. PLATFORM SUPER ADMIN USAGE COUNTS ONLY (NO PHONE NUMBERS / NO DETAILS!)
  // ==========================================================================
  async getSuperAdminUsageCounts(companyId: string): Promise<SuperAdminCallTrackingUsage> {
    const cleanId = String(companyId || '').trim();
    const [enabledKeys, hasLogs, hasDevices, hasConsents, retention] = await Promise.all([
      tenantRepository.getEnabledModuleKeys(cleanId).catch((): string[] => []),
      hasDatabaseTable('call_logs').catch(() => false),
      hasDatabaseTable('call_devices').catch(() => false),
      hasDatabaseTable('call_consents').catch(() => false),
      previewCallTrackingRetention({ companyId: cleanId }),
    ]);

    const moduleEnabled = enabledKeys.includes('call_tracking');
    const compRetention = retention.companies[0] || {
      companyId: cleanId,
      retentionDays: 180,
      cutoffUtc: new Date(Date.now() - 180 * 24 * 60 * 60 * 1000).toISOString(),
      wouldDeleteCallLogs: 0,
      wouldDeleteCallNotes: 0,
    };

    if (!hasLogs && !hasDevices && !hasConsents) {
      return {
        companyId: cleanId,
        moduleEnabled,
        activeDevicesCount: 0,
        consentedEmployeesCount: 0,
        totalSyncedCallsCount: 0,
        callsLast30DaysCount: 0,
        lastSyncAt: null,
        retentionDays: compRetention.retentionDays,
        retentionPreview: {
          autoDeleteEnabled: retention.autoDeleteEnabled,
          mode: retention.mode,
          wouldDeleteCallLogs: 0,
          wouldDeleteCallNotes: 0,
          cutoffUtc: compRetention.cutoffUtc,
        },
      };
    }

    const stats = await withTenantTransaction(cleanId, true, async (client) => {
      const [devRes, conRes, logRes] = await Promise.all([
        hasDevices
          ? client.query<{ active_devices: string; last_sync_at: string | null }>(
              `SELECT
                 COUNT(*) FILTER (WHERE is_active = TRUE)::text AS active_devices,
                 MAX(last_sync_at) AS last_sync_at
               FROM public.call_devices
               WHERE company_id = $1`,
              [cleanId]
            )
          : Promise.resolve({ rows: [{ active_devices: '0', last_sync_at: null }] }),
        hasConsents
          ? client.query<{ consented_employees: string }>(
              `SELECT COUNT(DISTINCT employee_id)::text AS consented_employees
               FROM public.call_consents
               WHERE company_id = $1 AND withdrawn_at IS NULL`,
              [cleanId]
            )
          : Promise.resolve({ rows: [{ consented_employees: '0' }] }),
        hasLogs
          ? client.query<{ total_calls: string; last_30d_calls: string }>(
              `SELECT
                 COUNT(*)::text AS total_calls,
                 COUNT(*) FILTER (WHERE started_at >= NOW() - INTERVAL '30 days')::text AS last_30d_calls
               FROM public.call_logs
               WHERE company_id = $1`,
              [cleanId]
            )
          : Promise.resolve({ rows: [{ total_calls: '0', last_30d_calls: '0' }] }),
      ]);

      return {
        activeDevicesCount: Number(devRes.rows[0]?.active_devices || 0),
        lastSyncAt: devRes.rows[0]?.last_sync_at
          ? new Date(devRes.rows[0].last_sync_at).toISOString()
          : null,
        consentedEmployeesCount: Number(conRes.rows[0]?.consented_employees || 0),
        totalSyncedCallsCount: Number(logRes.rows[0]?.total_calls || 0),
        callsLast30DaysCount: Number(logRes.rows[0]?.last_30d_calls || 0),
      };
    });

    // Strictly aggregate counts ONLY — never phone numbers, contact names, notes, or employee rows
    return {
      companyId: cleanId,
      moduleEnabled,
      ...stats,
      retentionDays: compRetention.retentionDays,
      retentionPreview: {
        autoDeleteEnabled: retention.autoDeleteEnabled,
        mode: retention.mode,
        wouldDeleteCallLogs: compRetention.wouldDeleteCallLogs,
        wouldDeleteCallNotes: compRetention.wouldDeleteCallNotes,
        cutoffUtc: compRetention.cutoffUtc,
      },
    };
  }
}

export const callTrackingRepository = new CallTrackingRepository();
