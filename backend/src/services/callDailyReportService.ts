import {
  hasDatabaseColumn,
  hasDatabaseTable,
  query,
  withTenantTransaction,
} from '../config/database.js';
import { runWithTenantContext } from '../config/tenantTxContext.js';
import {
  callTrackingRepository,
  formatIsoDateDDMMYYYY,
  formatUtcToIstDate,
  formatUtcToIstDisplay,
  resolveIstDateBounds,
} from '../repositories/callTrackingRepository.js';
import { notificationRepository } from '../repositories/notificationRepository.js';
import { tenantRepository } from '../repositories/tenantRepository.js';
import { sendCallDailyReportEmail } from './emailService.js';
import type {
  CallDailyReportEmployeeRow,
  CallDailyReportPayload,
  CallDailyReportPreviewResponse,
  CallDailyReportRunRecord,
  CallDailyReportSettings,
  CallDailyReportUnsyncedPhone,
  CallTrackingAccessScope,
  CallTrackingOffPeriodRecord,
} from '../types/callTracking.js';

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const WEEKDAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

const CEO_ROLES = new Set([
  'ceo',
  'admin',
  'management',
  'erp administrator',
  'super admin',
]);

const MANAGER_ROLES = new Set([
  'manager',
  'department manager',
  'dept manager',
  'dept_manager',
  'team leader',
  'team lead',
  'team_lead',
]);

const DEFAULT_DAILY_REPORT_SETTINGS: Omit<CallDailyReportSettings, 'companyId'> = {
  notifyEnabled: false,
  emailEnabled: false,
  sendTimeIst: '19:00',
  updatedByName: null,
  updatedAt: null,
};

interface ResolvedRecipient {
  employeeId: string;
  employeeCode: string;
  name: string;
  email: string | null;
  role: 'CEO' | 'Manager';
  scopeType: 'company' | 'team';
  teamEmployeeIds: string[] | null; // null = whole company
}

export function formatDurationHuman(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds || 0));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hrs > 0) return `${hrs}h ${mins}m`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}

export function getIstDateAndTimeParts(utcDate: Date): {
  dateYmd: string;
  hhmm: string;
  weekdayName: (typeof WEEKDAY_NAMES)[number];
} {
  const ist = new Date(utcDate.getTime() + IST_OFFSET_MS);
  const yyyy = ist.getUTCFullYear();
  const mm = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(ist.getUTCDate()).padStart(2, '0');
  const hh = String(ist.getUTCHours()).padStart(2, '0');
  const min = String(ist.getUTCMinutes()).padStart(2, '0');
  const weekdayName = WEEKDAY_NAMES[ist.getUTCDay()];
  return {
    dateYmd: `${yyyy}-${mm}-${dd}`,
    hhmm: `${hh}:${min}`,
    weekdayName,
  };
}

function getWeekdayNameForYmd(dateYmd: string): (typeof WEEKDAY_NAMES)[number] {
  const d = new Date(`${dateYmd}T12:00:00.000+05:30`);
  const ist = new Date(d.getTime() + IST_OFFSET_MS);
  return WEEKDAY_NAMES[ist.getUTCDay()];
}

function normalizeHolidayDateYmd(raw: unknown): string {
  const str = String(raw || '').trim();
  if (!str) return '';
  if (/^\d{4}-\d{2}-\d{2}/.test(str)) return str.slice(0, 10);
  const dmy = str.match(/^(\d{2})[-/](\d{2})[-/](\d{4})$/);
  if (dmy) return `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
  return '';
}

function escapeHtml(input: unknown): string {
  return String(input ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatSendTime12h(hhmm: string): string {
  const parts = String(hhmm || '19:00').split(':');
  const hRaw = Number(parts[0] || 19);
  const m = String(Number(parts[1] || 0)).padStart(2, '0');
  const ampm = hRaw >= 12 ? 'PM' : 'AM';
  const h12 = hRaw % 12 || 12;
  return `${h12}:${m} ${ampm} IST`;
}

export class CallDailyReportService {
  // ==========================================================================
  // 1. SETTINGS (GET / UPDATE — CEO ONLY FOR UPDATE)
  // ==========================================================================
  async getSettings(companyId: string): Promise<CallDailyReportSettings> {
    if (!(await hasDatabaseTable('call_daily_report_settings'))) {
      return { companyId, ...DEFAULT_DAILY_REPORT_SETTINGS };
    }
    const res = await query(
      `SELECT * FROM public.call_daily_report_settings WHERE company_id = $1 LIMIT 1`,
      [companyId]
    );
    const row = res.rows[0];
    if (!row) {
      return { companyId, ...DEFAULT_DAILY_REPORT_SETTINGS };
    }
    return {
      companyId: String(row.company_id),
      notifyEnabled: Boolean(row.notify_enabled),
      emailEnabled: Boolean(row.email_enabled),
      sendTimeIst: String(row.send_time_ist || '19:00'),
      updatedByName: row.updated_by_name ? String(row.updated_by_name) : null,
      updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : null,
    };
  }

  async updateSettings(
    scope: CallTrackingAccessScope,
    input: {
      notifyEnabled: boolean;
      emailEnabled: boolean;
      sendTimeIst: string;
    },
    actorUserId?: string | null
  ): Promise<CallDailyReportSettings> {
    if (!scope.canManageSettings) {
      throw Object.assign(
        new Error('Only the Company CEO or Administrator can configure Daily Call Report settings.'),
        { statusCode: 403, code: 'CALL_DAILY_REPORT_SETTINGS_FORBIDDEN' }
      );
    }

    const res = await query(
      `INSERT INTO public.call_daily_report_settings (
         company_id, notify_enabled, email_enabled, send_time_ist,
         updated_by_user_id, updated_by_name, updated_at
       )
       VALUES ($1, $2, $3, $4, $5::uuid, $6, NOW())
       ON CONFLICT (company_id) DO UPDATE SET
         notify_enabled = EXCLUDED.notify_enabled,
         email_enabled = EXCLUDED.email_enabled,
         send_time_ist = EXCLUDED.send_time_ist,
         updated_by_user_id = EXCLUDED.updated_by_user_id,
         updated_by_name = EXCLUDED.updated_by_name,
         updated_at = NOW()
       RETURNING *`,
      [
        scope.companyId,
        Boolean(input.notifyEnabled),
        Boolean(input.emailEnabled),
        input.sendTimeIst,
        actorUserId && UUID_REGEX.test(actorUserId) ? actorUserId : null,
        scope.employeeName,
      ]
    );

    const row = res.rows[0];
    return {
      companyId: String(row.company_id),
      notifyEnabled: Boolean(row.notify_enabled),
      emailEnabled: Boolean(row.email_enabled),
      sendTimeIst: String(row.send_time_ist || '19:00'),
      updatedByName: row.updated_by_name ? String(row.updated_by_name) : null,
      updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : null,
    };
  }

  // ==========================================================================
  // 2. WORKING DAY & HOLIDAY EVALUATION (FOLLOWS EXISTING HRMS HOLIDAYS)
  // ==========================================================================
  async evaluateReportDay(
    companyId: string,
    reportDateYmd: string,
    dailySettings?: CallDailyReportSettings
  ): Promise<{
    sendTimeIst: string;
    notifyEnabled: boolean;
    emailEnabled: boolean;
    workingDays: string[];
    weekdayName: string;
    isWorkingDay: boolean;
    isHoliday: boolean;
    holidayName: string | null;
    wouldSendOnDate: boolean;
    skipReason: string | null;
  }> {
    const [callSettings, reportSettings] = await Promise.all([
      callTrackingRepository.getSettings(companyId),
      dailySettings ? Promise.resolve(dailySettings) : this.getSettings(companyId),
    ]);

    const workingDays = Array.isArray(callSettings.workingDays) && callSettings.workingDays.length > 0
      ? callSettings.workingDays
      : ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const weekdayName = getWeekdayNameForYmd(reportDateYmd);
    const isWorkingDay = workingDays.some(
      (d) => d.trim().toLowerCase() === weekdayName.toLowerCase()
    );

    let isHoliday = false;
    let holidayName: string | null = null;

    try {
      if (await hasDatabaseTable('company_settings')) {
        const hRes = await query<{ setting_key: string; setting_val: any }>(
          `SELECT setting_key, setting_val
           FROM public.company_settings
           WHERE company_id = $1
             AND setting_key IN ('holidays_data', 'holidays', 'holiday_policies_data')`,
          [companyId]
        );
        for (const row of hRes.rows) {
          const val = row.setting_val;
          if (!Array.isArray(val)) continue;
          for (const item of val) {
            if (Array.isArray(item?.holidays)) {
              for (const sub of item.holidays) {
                if (normalizeHolidayDateYmd(sub?.date) === reportDateYmd) {
                  isHoliday = true;
                  holidayName = String(sub?.name || sub?.holidayName || item?.name || 'Company Holiday');
                  break;
                }
              }
            } else if (normalizeHolidayDateYmd(item?.date) === reportDateYmd) {
              isHoliday = true;
              holidayName = String(item?.name || item?.holidayName || 'Company Holiday');
            }
            if (isHoliday) break;
          }
          if (isHoliday) break;
        }
      }
    } catch {
      // Resilient fallback if company_settings table is unavailable
    }

    let skipReason: string | null = null;
    if (isHoliday) {
      skipReason = `Company holiday (${holidayName || 'Holiday'})`;
    } else if (!isWorkingDay) {
      skipReason = `Non-working day (${weekdayName})`;
    } else if (!reportSettings.notifyEnabled && !reportSettings.emailEnabled) {
      skipReason = 'Both Notification and Email switches are OFF';
    }

    return {
      sendTimeIst: reportSettings.sendTimeIst,
      notifyEnabled: reportSettings.notifyEnabled,
      emailEnabled: reportSettings.emailEnabled,
      workingDays,
      weekdayName,
      isWorkingDay,
      isHoliday,
      holidayName,
      wouldSendOnDate: isWorkingDay && !isHoliday && (reportSettings.notifyEnabled || reportSettings.emailEnabled),
      skipReason,
    };
  }

  // ==========================================================================
  // 3. RECIPIENT RESOLUTION (CEO = WHOLE COMPANY, MANAGER = OWN TEAM ONLY)
  // ==========================================================================
  async resolveRecipients(companyId: string): Promise<{
    companyName: string;
    ceos: ResolvedRecipient[];
    managers: ResolvedRecipient[];
  }> {
    let companyName = companyId;
    try {
      const cRes = await query<{ name: string }>(
        `SELECT name FROM public.companies WHERE id = $1 LIMIT 1`,
        [companyId]
      );
      if (cRes.rows[0]?.name) {
        companyName = String(cRes.rows[0].name);
      }
    } catch {
      // Keep fallback
    }

    const hasRolesTable = await hasDatabaseTable('roles').catch(() => false);
    const hasMembershipsTable = await hasDatabaseTable('company_memberships').catch(() => false);
    const hasAccountStatusCol = await hasDatabaseColumn('employees', 'account_status').catch(() => false);

    const empRes = await query<{
      id: string;
      employee_id: string | null;
      first_name: string | null;
      last_name: string | null;
      email: string | null;
      reporting_manager_id: string | null;
      profile_data: any;
      role_name: string | null;
      membership_role: string | null;
    }>(
      `SELECT
         e.id,
         e.employee_id,
         e.first_name,
         e.last_name,
         e.email,
         e.reporting_manager_id::text AS reporting_manager_id,
         e.profile_data,
         ${hasRolesTable ? 'r.name AS role_name,' : 'NULL::text AS role_name,'}
         ${
           hasMembershipsTable
             ? `(SELECT cm.role_key FROM public.company_memberships cm
                 WHERE cm.company_id = e.company_id
                   AND cm.employee_record_id = e.id
                   AND cm.status = 'ACTIVE'
                 ORDER BY cm.updated_at DESC NULLS LAST
                 LIMIT 1) AS membership_role`
             : 'NULL::text AS membership_role'
         }
       FROM public.employees e
       ${hasRolesTable ? 'LEFT JOIN public.roles r ON r.id = e.role_id' : ''}
       WHERE e.company_id = $1
         AND LOWER(COALESCE(e.status::text, 'active')) = 'active'
         ${hasAccountStatusCol ? "AND UPPER(COALESCE(e.account_status, 'ACTIVE')) = 'ACTIVE'" : ''}
       ORDER BY e.first_name ASC, e.last_name ASC`,
      [companyId]
    );

    const employees = empRes.rows.map((r) => {
      const profileRole =
        r.profile_data && typeof r.profile_data === 'object'
          ? String(r.profile_data.role || '').trim()
          : '';
      const rawRole = String(r.membership_role || r.role_name || profileRole || 'Employee').trim();
      const reportingMgrKey = String(
        r.reporting_manager_id ||
          (r.profile_data && typeof r.profile_data === 'object'
            ? r.profile_data.reportingManagerId || ''
            : '')
      )
        .trim()
        .toLowerCase();

      return {
        id: String(r.id),
        employeeCode: String(r.employee_id || '').trim(),
        name: `${r.first_name || ''} ${r.last_name || ''}`.trim() || String(r.employee_id || 'Employee'),
        email: r.email ? String(r.email).trim() : null,
        roleLower: rawRole.toLowerCase(),
        reportingMgrKey,
      };
    });

    // Map each manager (by UUID and by employeeCode) to their direct reports inside the SAME company
    const directReportsByMgrId = new Map<string, Set<string>>();
    for (const candidate of employees) {
      const idKey = candidate.id.toLowerCase();
      const codeKey = candidate.employeeCode.toLowerCase();
      const reports = new Set<string>();
      for (const member of employees) {
        if (member.id === candidate.id) continue;
        if (
          member.reportingMgrKey &&
          (member.reportingMgrKey === idKey || (codeKey && member.reportingMgrKey === codeKey))
        ) {
          reports.add(member.id);
        }
      }
      if (reports.size > 0) {
        directReportsByMgrId.set(candidate.id, reports);
      }
    }

    const ceos: ResolvedRecipient[] = [];
    const ceoIdSet = new Set<string>();
    const managers: ResolvedRecipient[] = [];

    for (const emp of employees) {
      if (CEO_ROLES.has(emp.roleLower)) {
        ceoIdSet.add(emp.id);
        ceos.push({
          employeeId: emp.id,
          employeeCode: emp.employeeCode,
          name: emp.name,
          email: emp.email,
          role: 'CEO',
          scopeType: 'company',
          teamEmployeeIds: null,
        });
      }
    }

    for (const emp of employees) {
      if (ceoIdSet.has(emp.id)) continue;
      const directReports = directReportsByMgrId.get(emp.id);
      const isManagerRole = MANAGER_ROLES.has(emp.roleLower);
      if (isManagerRole || (directReports && directReports.size > 0)) {
        const teamSet = new Set<string>([emp.id]);
        if (directReports) {
          for (const id of directReports) teamSet.add(id);
        }
        managers.push({
          employeeId: emp.id,
          employeeCode: emp.employeeCode,
          name: emp.name,
          email: emp.email,
          role: 'Manager',
          scopeType: 'team',
          teamEmployeeIds: Array.from(teamSet),
        });
      }
    }

    return { companyName, ceos, managers };
  }

  // ==========================================================================
  // 4. BUILD ZERO-PHONE-NUMBER DAILY REPORT PAYLOAD FOR A RECIPIENT
  // ==========================================================================
  async buildReportPayload(params: {
    companyId: string;
    companyName: string;
    reportDateYmd: string;
    recipient: ResolvedRecipient;
    dailyCallTarget: number;
  }): Promise<CallDailyReportPayload> {
    const { companyId, companyName, reportDateYmd, recipient, dailyCallTarget } = params;
    const bounds = resolveIstDateBounds(reportDateYmd, reportDateYmd);
    const reportDateDisplay = formatIsoDateDDMMYYYY(reportDateYmd);

    const hasTeamFilter = recipient.scopeType === 'team';
    const teamIds = recipient.teamEmployeeIds || [];

    // 1. Aggregate call logs for the exact IST reportDate (scoped strictly to company or manager team)
    const callValues: unknown[] = [companyId, bounds.startUtc, bounds.endUtcExclusive];
    let teamClause = '';
    if (hasTeamFilter) {
      if (teamIds.length === 0) {
        teamClause = ' AND 1 = 0';
      } else {
        callValues.push(teamIds);
        teamClause = ` AND cl.employee_id = ANY($${callValues.length}::uuid[])`;
      }
    }

    const perEmpCallRes = await query<{
      employee_id: string;
      employee_code: string | null;
      employee_name: string | null;
      department_name: string | null;
      total_calls: number;
      connected_calls: number;
      missed_calls: number;
      missed_not_called_back: number;
      talk_time_seconds: number;
    }>(
      `SELECT
         cl.employee_id,
         COALESCE(e.employee_id, '') AS employee_code,
         TRIM(CONCAT(COALESCE(e.first_name, ''), ' ', COALESCE(e.last_name, ''))) AS employee_name,
         COALESCE(d.name, 'General') AS department_name,
         COUNT(*)::int AS total_calls,
         COUNT(*) FILTER (WHERE cl.call_type IN ('incoming', 'outgoing') AND cl.duration_seconds > 0)::int AS connected_calls,
         COUNT(*) FILTER (WHERE cl.call_type = 'missed')::int AS missed_calls,
         COUNT(*) FILTER (
           WHERE cl.call_type = 'missed'
             AND NOT EXISTS (
               SELECT 1 FROM public.call_logs cb
               WHERE cb.company_id = cl.company_id
                 AND cb.phone_last10 = cl.phone_last10
                 AND cb.started_at > cl.started_at
                 AND (cb.call_type = 'outgoing' OR (cb.call_type = 'incoming' AND cb.duration_seconds > 0))
             )
         )::int AS missed_not_called_back,
         COALESCE(SUM(cl.duration_seconds), 0)::int AS talk_time_seconds
       FROM public.call_logs cl
       LEFT JOIN public.employees e ON e.id = cl.employee_id AND e.company_id = cl.company_id
       LEFT JOIN public.departments d ON d.id = e.department_id
       WHERE cl.company_id = $1
         AND cl.started_at >= $2::timestamptz
         AND cl.started_at < $3::timestamptz
         ${teamClause}
       GROUP BY cl.employee_id, e.employee_id, e.first_name, e.last_name, d.name`,
      callValues
    );

    // 2. Active consented devices in scope -> check which phones have NOT synced on/after reportDate start
    const devValues: unknown[] = [companyId];
    let devTeamClause = '';
    if (hasTeamFilter) {
      if (teamIds.length === 0) {
        devTeamClause = ' AND 1 = 0';
      } else {
        devValues.push(teamIds);
        devTeamClause = ` AND cd.employee_id = ANY($${devValues.length}::uuid[])`;
      }
    }

    const deviceRes = await query<{
      employee_id: string;
      employee_code: string | null;
      employee_name: string | null;
      department_name: string | null;
      phone_model: string | null;
      last_sync_at: string | null;
    }>(
      `SELECT DISTINCT ON (cd.employee_id)
         cd.employee_id,
         COALESCE(e.employee_id, '') AS employee_code,
         TRIM(CONCAT(COALESCE(e.first_name, ''), ' ', COALESCE(e.last_name, ''))) AS employee_name,
         COALESCE(d.name, 'General') AS department_name,
         COALESCE(cd.phone_model, '') AS phone_model,
         cd.last_sync_at
       FROM public.call_devices cd
       JOIN public.call_consents cc
         ON cc.company_id = cd.company_id
        AND cc.employee_id = cd.employee_id
        AND cc.withdrawn_at IS NULL
       LEFT JOIN public.employees e ON e.id = cd.employee_id AND e.company_id = cd.company_id
       LEFT JOIN public.departments d ON d.id = e.department_id
       WHERE cd.company_id = $1
         AND cd.is_active = TRUE
         ${devTeamClause}
       ORDER BY cd.employee_id, cd.last_sync_at DESC NULLS LAST`,
      devValues
    );

    const startUtcMs = new Date(bounds.startUtc).getTime();
    const deviceByEmp = new Map<
      string,
      {
        employeeCode: string;
        employeeName: string;
        department: string;
        phoneModel: string;
        lastSyncAt: string | null;
        syncedForDay: boolean;
      }
    >();
    const phonesNotSynced: CallDailyReportUnsyncedPhone[] = [];

    for (const d of deviceRes.rows) {
      const empId = String(d.employee_id);
      const lastSyncIso = d.last_sync_at ? new Date(d.last_sync_at).toISOString() : null;
      const syncedForDay = Boolean(lastSyncIso && new Date(lastSyncIso).getTime() >= startUtcMs);
      const entry = {
        employeeCode: String(d.employee_code || ''),
        employeeName: String(d.employee_name || 'Unknown').trim(),
        department: String(d.department_name || 'General'),
        phoneModel: String(d.phone_model || 'Android Phone'),
        lastSyncAt: lastSyncIso,
        syncedForDay,
      };
      deviceByEmp.set(empId, entry);
      if (!syncedForDay) {
        phonesNotSynced.push({
          employeeId: empId,
          employeeCode: entry.employeeCode,
          employeeName: entry.employeeName,
          phoneModel: entry.phoneModel,
          lastSyncAtIst: lastSyncIso ? formatUtcToIstDisplay(lastSyncIso) : null,
        });
      }
    }

    // 3. Merge per-employee rows (everyone who either called today OR has an active consented phone)
    const empRowMap = new Map<string, CallDailyReportEmployeeRow>();
    for (const r of perEmpCallRes.rows) {
      const empId = String(r.employee_id);
      const dev = deviceByEmp.get(empId);
      const totalCalls = Number(r.total_calls || 0);
      const talkSec = Number(r.talk_time_seconds || 0);
      empRowMap.set(empId, {
        employeeId: empId,
        employeeCode: String(r.employee_code || dev?.employeeCode || ''),
        employeeName: String(r.employee_name || dev?.employeeName || 'Unknown').trim(),
        department: String(r.department_name || dev?.department || 'General'),
        totalCalls,
        connectedCalls: Number(r.connected_calls || 0),
        missedCalls: Number(r.missed_calls || 0),
        missedNotCalledBack: Number(r.missed_not_called_back || 0),
        talkTimeSeconds: talkSec,
        talkTimeFormatted: formatDurationHuman(talkSec),
        dailyTarget: dailyCallTarget,
        targetAchievementPct: dailyCallTarget > 0 ? Math.round((totalCalls / dailyCallTarget) * 100) : 0,
        phoneSynced: dev ? dev.syncedForDay : true,
        lastSyncAtIst: dev?.lastSyncAt ? formatUtcToIstDisplay(dev.lastSyncAt) : null,
      });
    }

    for (const [empId, dev] of deviceByEmp.entries()) {
      if (!empRowMap.has(empId)) {
        empRowMap.set(empId, {
          employeeId: empId,
          employeeCode: dev.employeeCode,
          employeeName: dev.employeeName,
          department: dev.department,
          totalCalls: 0,
          connectedCalls: 0,
          missedCalls: 0,
          missedNotCalledBack: 0,
          talkTimeSeconds: 0,
          talkTimeFormatted: '0s',
          dailyTarget: dailyCallTarget,
          targetAchievementPct: 0,
          phoneSynced: dev.syncedForDay,
          lastSyncAtIst: dev.lastSyncAt ? formatUtcToIstDisplay(dev.lastSyncAt) : null,
        });
      }
    }

    const employeeBreakdown = Array.from(empRowMap.values()).sort(
      (a, b) => b.totalCalls - a.totalCalls || a.employeeName.localeCompare(b.employeeName)
    );

    const totalCalls = employeeBreakdown.reduce((acc, r) => acc + r.totalCalls, 0);
    const connectedCalls = employeeBreakdown.reduce((acc, r) => acc + r.connectedCalls, 0);
    const missedCalls = employeeBreakdown.reduce((acc, r) => acc + r.missedCalls, 0);
    const missedNotCalledBack = employeeBreakdown.reduce((acc, r) => acc + r.missedNotCalledBack, 0);
    const talkTimeSeconds = employeeBreakdown.reduce((acc, r) => acc + r.talkTimeSeconds, 0);
    const talkTimeFormatted = formatDurationHuman(talkTimeSeconds);
    const trackedEmployeesCount = employeeBreakdown.length;
    const targetCalls = dailyCallTarget * trackedEmployeesCount;
    const targetAchievementPct = targetCalls > 0 ? Math.round((totalCalls / targetCalls) * 100) : 0;
    const phonesNotSyncedCount = phonesNotSynced.length;

    // Query Tracking OFF periods overlapping this report date (or still OFF), scoped to CEO/Manager
    let trackingOffPeriods: CallTrackingOffPeriodRecord[] = [];
    if (await hasDatabaseTable('call_tracking_off_periods').catch(() => false)) {
      const offParams: unknown[] = [companyId, bounds.startUtc, bounds.endUtcExclusive];
      let offTeamClause = '';
      if (hasTeamFilter) {
        if (teamIds.length === 0) {
          offTeamClause = ' AND 1 = 0';
        } else {
          offParams.push(teamIds);
          offTeamClause = ` AND op.employee_id = ANY($${offParams.length}::uuid[])`;
        }
      }
      const offRes = await query(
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
           ${offTeamClause}
         ORDER BY op.stopped_at DESC
         LIMIT 50`,
        offParams
      );
      trackingOffPeriods = offRes.rows.map((r: any) => {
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

    const unsyncedNames = phonesNotSynced
      .slice(0, 5)
      .map((p) => p.employeeName)
      .join(', ');
    const moreCount = phonesNotSyncedCount > 5 ? ` +${phonesNotSyncedCount - 5} more` : '';
    const incompleteDataWarning =
      phonesNotSyncedCount > 0
        ? `Note: ${phonesNotSyncedCount} phone${phonesNotSyncedCount > 1 ? 's have' : ' has'} not synced today (${unsyncedNames}${moreCount}). Call numbers in this report may be incomplete.`
        : null;

    const scopeLabel =
      recipient.scopeType === 'company'
        ? 'Whole Company'
        : `My Team (${teamIds.length} member${teamIds.length === 1 ? '' : 's'})`;

    const notificationTitle = `Daily Call Report — ${reportDateDisplay} (${recipient.scopeType === 'company' ? 'Company' : 'Team'})`;
    const notificationLines = [
      `Total: ${totalCalls} | Connected: ${connectedCalls} | Missed: ${missedCalls} | Not Called Back: ${missedNotCalledBack}`,
      `Talk Time: ${talkTimeFormatted} | Target vs Actual: ${totalCalls}/${targetCalls} (${targetAchievementPct}%)`,
      phonesNotSyncedCount > 0
        ? `Phones not synced: ${phonesNotSyncedCount}. Numbers may be incomplete.`
        : 'All tracked phones synced today.',
      ...(trackingOffPeriods.length > 0
        ? [`Tracking OFF periods: ${trackingOffPeriods.length} (calls while OFF are not collected).`]
        : []),
    ];
    const notificationMessage = notificationLines.join(' • ');

    const emailSubject = `[${companyName}] Daily Call Summary (${reportDateDisplay}) — ${recipient.scopeType === 'company' ? 'Company' : 'Team'}`;
    const emailText = this.renderPlainTextEmail({
      companyName,
      reportDateDisplay,
      recipientName: recipient.name,
      scopeLabel,
      totalCalls,
      connectedCalls,
      missedCalls,
      missedNotCalledBack,
      talkTimeFormatted,
      targetCalls,
      targetAchievementPct,
      phonesNotSyncedCount,
      incompleteDataWarning,
      trackingOffPeriods,
      employeeBreakdown,
    });
    const emailHtml = this.renderHtmlEmail({
      companyName,
      reportDateDisplay,
      recipientName: recipient.name,
      scopeLabel,
      totalCalls,
      connectedCalls,
      missedCalls,
      missedNotCalledBack,
      talkTimeFormatted,
      targetCalls,
      targetAchievementPct,
      phonesNotSyncedCount,
      incompleteDataWarning,
      trackingOffPeriods,
      employeeBreakdown,
    });

    return {
      companyId,
      companyName,
      reportDate: reportDateYmd,
      reportDateDisplay,
      recipientEmployeeId: recipient.employeeId,
      recipientName: recipient.name,
      recipientEmail: recipient.email,
      recipientRole: recipient.role,
      scopeType: recipient.scopeType,
      scopeLabel,
      metrics: {
        totalCalls,
        connectedCalls,
        missedCalls,
        missedNotCalledBack,
        talkTimeSeconds,
        talkTimeFormatted,
        targetCalls,
        actualCalls: totalCalls,
        targetAchievementPct,
        trackedEmployeesCount,
        phonesNotSyncedCount,
      },
      incompleteDataWarning,
      phonesNotSynced,
      trackingOffPeriods,
      employeeBreakdown,
      notificationSample: {
        title: notificationTitle,
        message: notificationMessage,
      },
      emailSample: {
        to: recipient.email,
        subject: emailSubject,
        text: emailText,
        html: emailHtml,
      },
    };
  }

  private renderPlainTextEmail(p: {
    companyName: string;
    reportDateDisplay: string;
    recipientName: string;
    scopeLabel: string;
    totalCalls: number;
    connectedCalls: number;
    missedCalls: number;
    missedNotCalledBack: number;
    talkTimeFormatted: string;
    targetCalls: number;
    targetAchievementPct: number;
    phonesNotSyncedCount: number;
    incompleteDataWarning: string | null;
    trackingOffPeriods: CallTrackingOffPeriodRecord[];
    employeeBreakdown: CallDailyReportEmployeeRow[];
  }): string {
    const lines: string[] = [
      `Hello ${p.recipientName},`,
      '',
      `Here is your Daily Call Tracking Summary for ${p.reportDateDisplay} (${p.scopeLabel} — ${p.companyName}):`,
      '',
      `- Total Calls: ${p.totalCalls}`,
      `- Connected Calls: ${p.connectedCalls}`,
      `- Missed Calls: ${p.missedCalls}`,
      `- Missed, Not Called Back: ${p.missedNotCalledBack}`,
      `- Total Talk Time: ${p.talkTimeFormatted}`,
      `- Target vs Actual: ${p.totalCalls} / ${p.targetCalls} (${p.targetAchievementPct}%)`,
      `- Phones Not Synced Today: ${p.phonesNotSyncedCount}`,
    ];

    if (p.incompleteDataWarning) {
      lines.push('', p.incompleteDataWarning);
    }

    if (p.trackingOffPeriods.length > 0) {
      lines.push('', 'Tracking OFF Periods (calls during OFF periods are never collected):');
      for (const off of p.trackingOffPeriods) {
        lines.push(
          `  * ${off.employeeName}: OFF ${off.stoppedAtIst} -> ${off.restartedAtIst || 'Still OFF'} (${off.durationFormatted})`
        );
      }
    }

    if (p.employeeBreakdown.length > 0) {
      lines.push('', 'Employee Breakdown:');
      for (const row of p.employeeBreakdown) {
        const syncNote = row.phoneSynced ? 'Synced' : 'Not Synced';
        lines.push(
          `  * ${row.employeeName}: Total ${row.totalCalls}, Connected ${row.connectedCalls}, Missed ${row.missedCalls} (Not Called Back: ${row.missedNotCalledBack}), Talk ${row.talkTimeFormatted}, Target ${row.totalCalls}/${row.dailyTarget} (${row.targetAchievementPct}%), Phone: ${syncNote}`
        );
      }
    }

    lines.push(
      '',
      'Privacy notice: For data protection, individual phone numbers are never included in daily summary emails. Open Call Tracking in BUSINZ HRMS to review call details.',
      '',
      `Regards,`,
      `${p.companyName} — BUSINZ HRMS`
    );
    return lines.join('\n');
  }

  private renderHtmlEmail(p: {
    companyName: string;
    reportDateDisplay: string;
    recipientName: string;
    scopeLabel: string;
    totalCalls: number;
    connectedCalls: number;
    missedCalls: number;
    missedNotCalledBack: number;
    talkTimeFormatted: string;
    targetCalls: number;
    targetAchievementPct: number;
    phonesNotSyncedCount: number;
    incompleteDataWarning: string | null;
    trackingOffPeriods: CallTrackingOffPeriodRecord[];
    employeeBreakdown: CallDailyReportEmployeeRow[];
  }): string {
    const rowsHtml =
      p.employeeBreakdown.length === 0
        ? `<tr><td colspan="7" style="padding:12px;text-align:center;color:#64748B;font-size:13px;">No calls recorded for this date.</td></tr>`
        : p.employeeBreakdown
            .map(
              (r) => `
            <tr>
              <td style="padding:8px 10px;border-bottom:1px solid #E7ECF3;font-weight:600;color:#1E293B;">${escapeHtml(r.employeeName)}</td>
              <td style="padding:8px 10px;border-bottom:1px solid #E7ECF3;text-align:right;font-weight:700;">${r.totalCalls}</td>
              <td style="padding:8px 10px;border-bottom:1px solid #E7ECF3;text-align:right;color:#15803D;font-weight:600;">${r.connectedCalls}</td>
              <td style="padding:8px 10px;border-bottom:1px solid #E7ECF3;text-align:right;color:#DC2626;">${r.missedCalls} (${r.missedNotCalledBack})</td>
              <td style="padding:8px 10px;border-bottom:1px solid #E7ECF3;text-align:right;">${escapeHtml(r.talkTimeFormatted)}</td>
              <td style="padding:8px 10px;border-bottom:1px solid #E7ECF3;text-align:right;">${r.totalCalls}/${r.dailyTarget} (${r.targetAchievementPct}%)</td>
              <td style="padding:8px 10px;border-bottom:1px solid #E7ECF3;text-align:center;">
                <span style="display:inline-block;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:700;background:${r.phoneSynced ? '#DCFCE7' : '#FEF3C7'};color:${r.phoneSynced ? '#166534' : '#92400E'};">
                  ${r.phoneSynced ? 'Synced' : 'Not Synced'}
                </span>
              </td>
            </tr>`
            )
            .join('');

    return `
      <div style="font-family:'DM Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:680px;margin:0 auto;padding:24px;background:#F7F9FC;color:#1E293B;">
        <div style="background:#FFFFFF;border:1px solid #E7ECF3;border-radius:16px;padding:24px;">
          <div style="border-bottom:2px solid #0E7490;padding-bottom:14px;margin-bottom:18px;">
            <div style="font-size:12px;font-weight:700;color:#0E7490;text-transform:uppercase;letter-spacing:0.4px;">BUSINZ HRMS · Call Tracking</div>
            <h2 style="margin:4px 0 2px;font-size:20px;color:#0F172A;">Daily Call Summary — ${escapeHtml(p.reportDateDisplay)}</h2>
            <div style="font-size:13px;color:#64748B;">${escapeHtml(p.companyName)} · ${escapeHtml(p.scopeLabel)} · Prepared for ${escapeHtml(p.recipientName)}</div>
          </div>

          ${
            p.incompleteDataWarning
              ? `<div style="margin-bottom:16px;padding:12px 14px;border-radius:10px;background:#FFFBEB;border:1px solid #FDE68A;color:#92400E;font-size:13px;font-weight:600;">
                  ${escapeHtml(p.incompleteDataWarning)}
                </div>`
              : ''
          }

          <table style="width:100%;border-collapse:separate;border-spacing:8px;margin-bottom:16px;">
            <tr>
              <td style="background:#ECFEFF;border:1px solid #A5F3FC;border-radius:10px;padding:12px;text-align:center;">
                <div style="font-size:11px;color:#0E7490;font-weight:700;">TOTAL CALLS</div>
                <div style="font-size:22px;font-weight:800;color:#0F172A;">${p.totalCalls}</div>
              </td>
              <td style="background:#F0FDF4;border:1px solid #BBF7D0;border-radius:10px;padding:12px;text-align:center;">
                <div style="font-size:11px;color:#15803D;font-weight:700;">CONNECTED</div>
                <div style="font-size:22px;font-weight:800;color:#0F172A;">${p.connectedCalls}</div>
              </td>
              <td style="background:#FEF2F2;border:1px solid #FECACA;border-radius:10px;padding:12px;text-align:center;">
                <div style="font-size:11px;color:#DC2626;font-weight:700;">MISSED / NOT CALLED BACK</div>
                <div style="font-size:22px;font-weight:800;color:#0F172A;">${p.missedCalls} / ${p.missedNotCalledBack}</div>
              </td>
            </tr>
            <tr>
              <td style="background:#F8FAFC;border:1px solid #E7ECF3;border-radius:10px;padding:12px;text-align:center;">
                <div style="font-size:11px;color:#64748B;font-weight:700;">TALK TIME</div>
                <div style="font-size:18px;font-weight:800;color:#0F172A;">${escapeHtml(p.talkTimeFormatted)}</div>
              </td>
              <td style="background:#F8FAFC;border:1px solid #E7ECF3;border-radius:10px;padding:12px;text-align:center;">
                <div style="font-size:11px;color:#64748B;font-weight:700;">TARGET VS ACTUAL</div>
                <div style="font-size:18px;font-weight:800;color:#0E7490;">${p.totalCalls} / ${p.targetCalls} (${p.targetAchievementPct}%)</div>
              </td>
              <td style="background:${p.phonesNotSyncedCount > 0 ? '#FFFBEB' : '#F8FAFC'};border:1px solid ${p.phonesNotSyncedCount > 0 ? '#FDE68A' : '#E7ECF3'};border-radius:10px;padding:12px;text-align:center;">
                <div style="font-size:11px;color:${p.phonesNotSyncedCount > 0 ? '#92400E' : '#64748B'};font-weight:700;">PHONES NOT SYNCED</div>
                <div style="font-size:18px;font-weight:800;color:${p.phonesNotSyncedCount > 0 ? '#B45309' : '#0F172A'};">${p.phonesNotSyncedCount}</div>
              </td>
            </tr>
          </table>

          <h3 style="margin:14px 0 8px;font-size:14px;color:#1E293B;">Employee Summary</h3>
          <table style="width:100%;border-collapse:collapse;font-size:12.5px;">
            <thead>
              <tr style="background:#F8FAFC;color:#64748B;text-transform:uppercase;font-size:11px;">
                <th style="padding:8px 10px;text-align:left;border-bottom:1px solid #E7ECF3;">Employee</th>
                <th style="padding:8px 10px;text-align:right;border-bottom:1px solid #E7ECF3;">Total</th>
                <th style="padding:8px 10px;text-align:right;border-bottom:1px solid #E7ECF3;">Conn.</th>
                <th style="padding:8px 10px;text-align:right;border-bottom:1px solid #E7ECF3;">Missed (NCB)</th>
                <th style="padding:8px 10px;text-align:right;border-bottom:1px solid #E7ECF3;">Talk</th>
                <th style="padding:8px 10px;text-align:right;border-bottom:1px solid #E7ECF3;">Target</th>
                <th style="padding:8px 10px;text-align:center;border-bottom:1px solid #E7ECF3;">Phone</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>

          ${
            p.trackingOffPeriods.length > 0
              ? `<div style="margin-top:16px;padding:12px 14px;border-radius:10px;background:#FFF7ED;border:1px solid #FED7AA;">
                  <div style="font-size:13px;font-weight:700;color:#9A3412;margin-bottom:6px;">Tracking OFF Periods (${p.trackingOffPeriods.length})</div>
                  <div style="font-size:11.5px;color:#7C2D12;margin-bottom:8px;">Calls made while Call Tracking is OFF are never collected or shown.</div>
                  <ul style="margin:0;padding-left:18px;font-size:12px;color:#7C2D12;">
                    ${p.trackingOffPeriods
                      .map(
                        (off) =>
                          `<li style="margin-bottom:4px;"><strong>${escapeHtml(off.employeeName)}</strong>: OFF ${escapeHtml(off.stoppedAtIst)} → ${escapeHtml(off.restartedAtIst || 'Still OFF')} (${escapeHtml(off.durationFormatted)})</li>`
                      )
                      .join('')}
                  </ul>
                </div>`
              : ''
          }

          <div style="margin-top:18px;padding-top:12px;border-top:1px solid #E7ECF3;font-size:11.5px;color:#94A3B8;">
            No customer or staff phone numbers are included in this summary email. Open Call Tracking in BUSINZ HRMS for detailed logs.
          </div>
        </div>
      </div>`;
  }

  // ==========================================================================
  // 5. CEO PREVIEW ENDPOINT (READ-ONLY — NEVER SENDS EMAILS OR NOTIFICATIONS)
  // ==========================================================================
  async previewDailyReport(
    scope: CallTrackingAccessScope,
    dateYmd?: string
  ): Promise<CallDailyReportPreviewResponse> {
    if (!scope.canManageSettings) {
      throw Object.assign(
        new Error('Only the Company CEO or Administrator can preview Daily Call Reports.'),
        { statusCode: 403, code: 'CALL_DAILY_REPORT_PREVIEW_FORBIDDEN' }
      );
    }

    const reportDate = dateYmd && /^\d{4}-\d{2}-\d{2}$/.test(dateYmd)
      ? dateYmd
      : formatUtcToIstDate(new Date());

    const [callSettings, schedule, recipients] = await Promise.all([
      callTrackingRepository.getSettings(scope.companyId),
      this.evaluateReportDay(scope.companyId, reportDate),
      this.resolveRecipients(scope.companyId),
    ]);

    const primaryCeo: ResolvedRecipient = recipients.ceos[0] || {
      employeeId: scope.employeeUuid || '00000000-0000-0000-0000-000000000000',
      employeeCode: scope.employeeCode || '',
      name: scope.employeeName,
      email: null,
      role: 'CEO',
      scopeType: 'company',
      teamEmployeeIds: null,
    };

    const companyPreview = await this.buildReportPayload({
      companyId: scope.companyId,
      companyName: recipients.companyName,
      reportDateYmd: reportDate,
      recipient: primaryCeo,
      dailyCallTarget: callSettings.dailyCallTarget,
    });

    const managerPreviews: CallDailyReportPayload[] = [];
    for (const mgr of recipients.managers) {
      const mp = await this.buildReportPayload({
        companyId: scope.companyId,
        companyName: recipients.companyName,
        reportDateYmd: reportDate,
        recipient: mgr,
        dailyCallTarget: callSettings.dailyCallTarget,
      });
      managerPreviews.push(mp);
    }

    return {
      reportDate,
      reportDateDisplay: formatIsoDateDDMMYYYY(reportDate),
      schedule,
      companyPreview,
      managerPreviews,
    };
  }

  // ==========================================================================
  // 6. DELIVERY RUN HISTORY (CEO ONLY)
  // ==========================================================================
  async listRuns(scope: CallTrackingAccessScope, limit = 50): Promise<CallDailyReportRunRecord[]> {
    if (!scope.canManageSettings) {
      throw Object.assign(
        new Error('Only the Company CEO or Administrator can view Daily Call Report delivery history.'),
        { statusCode: 403, code: 'CALL_DAILY_REPORT_RUNS_FORBIDDEN' }
      );
    }
    if (!(await hasDatabaseTable('call_daily_report_runs'))) {
      return [];
    }

    const res = await query(
      `SELECT *
       FROM public.call_daily_report_runs
       WHERE company_id = $1
       ORDER BY report_date DESC, created_at DESC
       LIMIT $2`,
      [scope.companyId, Math.min(200, Math.max(1, limit))]
    );

    return res.rows.map((r: any) => {
      const dateStr =
        r.report_date instanceof Date
          ? r.report_date.toISOString().slice(0, 10)
          : String(r.report_date || '').slice(0, 10);
      const sentIso = r.sent_at ? new Date(r.sent_at).toISOString() : null;
      return {
        id: String(r.id),
        companyId: String(r.company_id),
        reportDate: dateStr,
        reportDateDisplay: formatIsoDateDDMMYYYY(dateStr),
        recipientEmployeeId: String(r.recipient_employee_id),
        recipientRole: (String(r.recipient_role) === 'Manager' ? 'Manager' : 'CEO') as 'CEO' | 'Manager',
        recipientName: String(r.recipient_name || ''),
        recipientEmail: r.recipient_email ? String(r.recipient_email) : null,
        scopeType: (String(r.scope_type) === 'team' ? 'team' : 'company') as 'company' | 'team',
        channel: (String(r.channel) === 'email' ? 'email' : 'notification') as 'notification' | 'email',
        status: String(r.status || 'pending') as CallDailyReportRunRecord['status'],
        triggeredBy: String(r.triggered_by || 'scheduler'),
        summary: (r.summary_json && typeof r.summary_json === 'object' ? r.summary_json : {}) as Record<string, unknown>,
        errorMessage: r.error_message ? String(r.error_message) : null,
        sentAt: sentIso,
        sentAtIst: sentIso ? formatUtcToIstDisplay(sentIso) : null,
        createdAt: new Date(r.created_at).toISOString(),
      };
    });
  }

  // ==========================================================================
  // 7. IDEMPOTENT SCHEDULED DISPATCH (RESTART-SAFE, ZERO DUPLICATES)
  // ==========================================================================
  async processDueDailyReports(
    nowUtc = new Date(),
    options: {
      companyId?: string;
      ignoreTimeCheck?: boolean;
      triggeredBy?: string;
    } = {}
  ): Promise<{
    reportDate: string;
    checkedCompanies: number;
    dispatchedNotifications: number;
    dispatchedEmails: number;
    capturedLocalEmails: number;
    skippedOutboundDisabled: number;
    deduplicatedCount: number;
    skippedNonWorkingCompanies: number;
    skippedBeforeTimeCompanies: number;
    failedCount: number;
  }> {
    const istNow = getIstDateAndTimeParts(nowUtc);
    const reportDate = istNow.dateYmd;
    const triggeredBy = options.triggeredBy || 'scheduler';

    const stats = {
      reportDate,
      checkedCompanies: 0,
      dispatchedNotifications: 0,
      dispatchedEmails: 0,
      capturedLocalEmails: 0,
      skippedOutboundDisabled: 0,
      deduplicatedCount: 0,
      skippedNonWorkingCompanies: 0,
      skippedBeforeTimeCompanies: 0,
      failedCount: 0,
    };

    const hasTables = await runWithTenantContext(null, true, async () => {
      const [s, r] = await Promise.all([
        hasDatabaseTable('call_daily_report_settings'),
        hasDatabaseTable('call_daily_report_runs'),
      ]);
      return s && r;
    });
    if (!hasTables) return stats;

    // Fetch companies that explicitly turned ON at least one Daily Report switch
    const enabledRows = await runWithTenantContext(null, true, async () => {
      const vals: unknown[] = [];
      let whereCompany = '';
      if (options.companyId) {
        vals.push(options.companyId);
        whereCompany = ' AND s.company_id = $1';
      }
      const res = await query<{
        company_id: string;
        notify_enabled: boolean;
        email_enabled: boolean;
        send_time_ist: string;
      }>(
        `SELECT s.company_id, s.notify_enabled, s.email_enabled, s.send_time_ist
         FROM public.call_daily_report_settings s
         JOIN public.companies c ON c.id = s.company_id
         WHERE (s.notify_enabled = TRUE OR s.email_enabled = TRUE)
           AND UPPER(COALESCE(c.status::text, 'ACTIVE')) = 'ACTIVE'
           ${whereCompany}`,
        vals
      );
      return res.rows;
    });

    for (const cfg of enabledRows) {
      const companyId = String(cfg.company_id);
      stats.checkedCompanies++;

      // Confirm call_tracking module is still ON for this company
      const enabledModules = await tenantRepository.getEnabledModuleKeys(companyId).catch((): string[] => []);
      if (!enabledModules.includes('call_tracking')) {
        continue;
      }

      const sendTimeIst = String(cfg.send_time_ist || '19:00');
      if (!options.ignoreTimeCheck && istNow.hhmm < sendTimeIst) {
        stats.skippedBeforeTimeCompanies++;
        continue;
      }

      await runWithTenantContext(companyId, false, async () => {
        const dayEval = await this.evaluateReportDay(companyId, reportDate, {
          companyId,
          notifyEnabled: Boolean(cfg.notify_enabled),
          emailEnabled: Boolean(cfg.email_enabled),
          sendTimeIst,
          updatedByName: null,
          updatedAt: null,
        });

        if (!dayEval.isWorkingDay || dayEval.isHoliday) {
          stats.skippedNonWorkingCompanies++;
          return;
        }

        const [callSettings, recipients] = await Promise.all([
          callTrackingRepository.getSettings(companyId),
          this.resolveRecipients(companyId),
        ]);

        const allRecipients: ResolvedRecipient[] = [...recipients.ceos, ...recipients.managers];
        const enabledChannels: Array<'notification' | 'email'> = [];
        if (cfg.notify_enabled) enabledChannels.push('notification');
        if (cfg.email_enabled) enabledChannels.push('email');

        for (const recipient of allRecipients) {
          const payload = await this.buildReportPayload({
            companyId,
            companyName: recipients.companyName,
            reportDateYmd: reportDate,
            recipient,
            dailyCallTarget: callSettings.dailyCallTarget,
          });

          // Summary snapshot stored in DB strictly excludes phone numbers
          const safeSummaryJson = {
            scopeLabel: payload.scopeLabel,
            metrics: payload.metrics,
            incompleteDataWarning: payload.incompleteDataWarning,
            sendTimeIst: formatSendTime12h(sendTimeIst),
          };

          for (const channel of enabledChannels) {
            // Atomic DB idempotency lock: guarantees NEVER sent twice even across server restarts
            const claimRes = await withTenantTransaction(companyId, false, async (client) => {
              return client.query<{ id: string }>(
                `INSERT INTO public.call_daily_report_runs (
                   company_id, report_date, recipient_employee_id, recipient_role,
                   recipient_name, recipient_email, scope_type, channel, status,
                   triggered_by, summary_json
                 )
                 VALUES ($1, $2::date, $3::uuid, $4, $5, $6, $7, $8, 'pending', $9, $10::jsonb)
                 ON CONFLICT ON CONSTRAINT uq_call_daily_report_once DO NOTHING
                 RETURNING id`,
                [
                  companyId,
                  reportDate,
                  recipient.employeeId,
                  recipient.role,
                  recipient.name,
                  recipient.email,
                  recipient.scopeType,
                  channel,
                  triggeredBy,
                  JSON.stringify(safeSummaryJson),
                ]
              );
            });

            const runId = claimRes.rows[0]?.id;
            if (!runId) {
              stats.deduplicatedCount++;
              continue;
            }

            if (channel === 'notification') {
              try {
                await notificationRepository.createNotification({
                  companyId,
                  title: payload.notificationSample.title,
                  message: payload.notificationSample.message,
                  priority: payload.metrics.phonesNotSyncedCount > 0 ? 'Important' : 'Normal',
                  category: 'Call Tracking',
                  module: 'call_tracking',
                  recordId: `${reportDate}:${recipient.employeeId}`,
                  eventType: 'CALL_DAILY_REPORT',
                  dedupKey: `ct_daily_report:${companyId}:${reportDate}:${recipient.employeeId}`,
                  link: '/call-tracking',
                  actionRequired: false,
                  senderName: 'Call Tracking Daily Report',
                  targetEmployeeIds: [recipient.employeeId],
                  metadata: safeSummaryJson,
                });
                await query(
                  `UPDATE public.call_daily_report_runs
                   SET status = 'sent', sent_at = NOW()
                   WHERE id = $1::uuid AND company_id = $2`,
                  [runId, companyId]
                );
                stats.dispatchedNotifications++;
              } catch (err: any) {
                await query(
                  `UPDATE public.call_daily_report_runs
                   SET status = 'failed', error_message = $3
                   WHERE id = $1::uuid AND company_id = $2`,
                  [runId, companyId, String(err?.message || 'Notification creation failed')]
                );
                stats.failedCount++;
              }
            } else if (channel === 'email') {
              if (!recipient.email) {
                await query(
                  `UPDATE public.call_daily_report_runs
                   SET status = 'failed', error_message = 'Recipient has no email address configured.'
                   WHERE id = $1::uuid AND company_id = $2`,
                  [runId, companyId]
                );
                stats.failedCount++;
                continue;
              }
              const emailRes = await sendCallDailyReportEmail({
                companyId,
                companyName: recipients.companyName,
                to: recipient.email,
                subject: payload.emailSample.subject,
                text: payload.emailSample.text,
                html: payload.emailSample.html,
                reportDate,
              });

              if (emailRes.status === 'SENT') {
                await query(
                  `UPDATE public.call_daily_report_runs
                   SET status = 'sent', sent_at = NOW()
                   WHERE id = $1::uuid AND company_id = $2`,
                  [runId, companyId]
                );
                stats.dispatchedEmails++;
              } else if (emailRes.status === 'CAPTURED_LOCAL') {
                await query(
                  `UPDATE public.call_daily_report_runs
                   SET status = 'captured_local', sent_at = NOW()
                   WHERE id = $1::uuid AND company_id = $2`,
                  [runId, companyId]
                );
                stats.capturedLocalEmails++;
              } else if (emailRes.status === 'SKIPPED_OUTBOUND_DISABLED') {
                await query(
                  `UPDATE public.call_daily_report_runs
                   SET status = 'skipped_outbound_disabled', sent_at = NOW()
                   WHERE id = $1::uuid AND company_id = $2`,
                  [runId, companyId]
                );
                stats.skippedOutboundDisabled++;
              } else {
                await query(
                  `UPDATE public.call_daily_report_runs
                   SET status = 'failed', error_message = $3
                   WHERE id = $1::uuid AND company_id = $2`,
                  [runId, companyId, emailRes.error || 'Email delivery failed']
                );
                stats.failedCount++;
              }
            }
          }
        }
      });
    }

    return stats;
  }
}

export const callDailyReportService = new CallDailyReportService();
