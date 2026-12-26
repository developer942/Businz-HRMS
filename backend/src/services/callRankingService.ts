import { hasDatabaseTable, query } from '../config/database.js';
import {
  callTrackingRepository,
  formatIsoDateDDMMYYYY,
  formatUtcToIstDate,
  resolveIstDateBounds,
} from '../repositories/callTrackingRepository.js';
import { formatDurationHuman } from './callDailyReportService.js';
import type {
  CallRankingEmployeeVisibility,
  CallRankingEntry,
  CallRankingPeriod,
  CallRankingResponse,
  CallRankingSettings,
  CallRankingSortBy,
  CallTrackingAccessScope,
} from '../types/callTracking.js';

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const WEEKDAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

const DEFAULT_RANKING_SETTINGS: Omit<CallRankingSettings, 'companyId'> = {
  enabled: false,
  minDurationSeconds: 10,
  excludeRepeatSameDay: true,
  employeeVisibility: 'own_only',
  updatedByName: null,
  updatedAt: null,
};

function resolveRankingPeriodBounds(
  period: CallRankingPeriod,
  referenceDateYmd?: string,
  workingDays: string[] = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
): {
  dateFrom: string;
  dateTo: string;
  startUtc: string;
  endUtcExclusive: string;
  workingDaysInPeriod: number;
} {
  const refYmd =
    referenceDateYmd && /^\d{4}-\d{2}-\d{2}$/.test(referenceDateYmd)
      ? referenceDateYmd
      : formatUtcToIstDate(new Date());

  const refNoon = new Date(`${refYmd}T12:00:00.000+05:30`);
  const refIst = new Date(refNoon.getTime() + IST_OFFSET_MS);

  let dateFrom = refYmd;
  if (period === 'week') {
    // Monday-based IST week
    const dow = refIst.getUTCDay(); // 0=Sun, 1=Mon, ..., 6=Sat
    const daysSinceMonday = dow === 0 ? 6 : dow - 1;
    const mondayIst = new Date(refIst.getTime() - daysSinceMonday * 86400000);
    dateFrom = `${mondayIst.getUTCFullYear()}-${String(mondayIst.getUTCMonth() + 1).padStart(2, '0')}-${String(mondayIst.getUTCDate()).padStart(2, '0')}`;
  } else if (period === 'month') {
    dateFrom = `${refIst.getUTCFullYear()}-${String(refIst.getUTCMonth() + 1).padStart(2, '0')}-01`;
  }

  const bounds = resolveIstDateBounds(dateFrom, refYmd);

  // Count working days in [dateFrom .. dateTo] (min 1 so target % is always meaningful)
  const workingSet = new Set(workingDays.map((d) => d.trim().toLowerCase()));
  let workingDaysCount = 0;
  const cursor = new Date(`${dateFrom}T12:00:00.000+05:30`);
  const end = new Date(`${refYmd}T12:00:00.000+05:30`);
  while (cursor.getTime() <= end.getTime()) {
    const cIst = new Date(cursor.getTime() + IST_OFFSET_MS);
    const wd = WEEKDAY_NAMES[cIst.getUTCDay()].toLowerCase();
    if (workingSet.has(wd)) workingDaysCount++;
    cursor.setTime(cursor.getTime() + 86400000);
  }

  return {
    dateFrom: bounds.dateFrom,
    dateTo: bounds.dateTo,
    startUtc: bounds.startUtc,
    endUtcExclusive: bounds.endUtcExclusive,
    workingDaysInPeriod: Math.max(1, workingDaysCount),
  };
}

export class CallRankingService {
  // ==========================================================================
  // 1. RANKING SETTINGS (GET / UPDATE — CEO ONLY FOR UPDATE)
  // ==========================================================================
  async getSettings(companyId: string): Promise<CallRankingSettings> {
    if (!(await hasDatabaseTable('call_ranking_settings'))) {
      return { companyId, ...DEFAULT_RANKING_SETTINGS };
    }
    const res = await query(
      `SELECT * FROM public.call_ranking_settings WHERE company_id = $1 LIMIT 1`,
      [companyId]
    );
    const row = res.rows[0];
    if (!row) {
      return { companyId, ...DEFAULT_RANKING_SETTINGS };
    }
    return {
      companyId: String(row.company_id),
      enabled: Boolean(row.enabled),
      minDurationSeconds: Number(row.min_duration_seconds ?? 10),
      excludeRepeatSameDay: row.exclude_repeat_same_day !== false,
      employeeVisibility:
        String(row.employee_visibility) === 'full_ranking' ? 'full_ranking' : 'own_only',
      updatedByName: row.updated_by_name ? String(row.updated_by_name) : null,
      updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : null,
    };
  }

  async updateSettings(
    scope: CallTrackingAccessScope,
    input: {
      enabled: boolean;
      minDurationSeconds: number;
      excludeRepeatSameDay: boolean;
      employeeVisibility: CallRankingEmployeeVisibility;
    },
    actorUserId?: string | null
  ): Promise<CallRankingSettings> {
    if (!scope.canManageSettings) {
      throw Object.assign(
        new Error('Only the Company CEO or Administrator can update Top Caller Ranking settings.'),
        { statusCode: 403, code: 'CALL_RANKING_SETTINGS_FORBIDDEN' }
      );
    }

    const res = await query(
      `INSERT INTO public.call_ranking_settings (
         company_id, enabled, min_duration_seconds, exclude_repeat_same_day,
         employee_visibility, updated_by_user_id, updated_by_name, updated_at
       )
       VALUES ($1, $2, $3, $4, $5, $6::uuid, $7, NOW())
       ON CONFLICT (company_id) DO UPDATE SET
         enabled = EXCLUDED.enabled,
         min_duration_seconds = EXCLUDED.min_duration_seconds,
         exclude_repeat_same_day = EXCLUDED.exclude_repeat_same_day,
         employee_visibility = EXCLUDED.employee_visibility,
         updated_by_user_id = EXCLUDED.updated_by_user_id,
         updated_by_name = EXCLUDED.updated_by_name,
         updated_at = NOW()
       RETURNING *`,
      [
        scope.companyId,
        Boolean(input.enabled),
        Math.max(0, Math.min(3600, Math.floor(Number(input.minDurationSeconds)))),
        Boolean(input.excludeRepeatSameDay),
        input.employeeVisibility,
        actorUserId && UUID_REGEX.test(actorUserId) ? actorUserId : null,
        scope.employeeName,
      ]
    );

    const row = res.rows[0];
    return {
      companyId: String(row.company_id),
      enabled: Boolean(row.enabled),
      minDurationSeconds: Number(row.min_duration_seconds ?? 10),
      excludeRepeatSameDay: row.exclude_repeat_same_day !== false,
      employeeVisibility:
        String(row.employee_visibility) === 'full_ranking' ? 'full_ranking' : 'own_only',
      updatedByName: row.updated_by_name ? String(row.updated_by_name) : null,
      updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : null,
    };
  }

  // ==========================================================================
  // 2. TOP CALLER RANKING LEADERBOARD (SERVER-SCOPED & ANTI-GAMING FILTERED)
  // ==========================================================================
  async getRankings(
    scope: CallTrackingAccessScope,
    params: {
      period: CallRankingPeriod;
      sortBy: CallRankingSortBy;
      referenceDate?: string;
    }
  ): Promise<CallRankingResponse> {
    const [callSettings, rankingSettings] = await Promise.all([
      callTrackingRepository.getSettings(scope.companyId),
      this.getSettings(scope.companyId),
    ]);

    const bounds = resolveRankingPeriodBounds(
      params.period,
      params.referenceDate,
      callSettings.workingDays
    );
    const dailyTarget = callSettings.dailyCallTarget;
    const periodTarget = dailyTarget * bounds.workingDaysInPeriod;

    const visibilityMode: CallRankingResponse['visibilityMode'] =
      scope.level === 'all'
        ? 'company_full'
        : scope.level === 'team'
          ? 'team_full'
          : rankingSettings.employeeVisibility === 'full_ranking'
            ? 'employee_full'
            : 'employee_own_only';

    // When ranking is turned OFF for the company, return empty rankings cleanly
    if (!rankingSettings.enabled) {
      return {
        enabled: false,
        period: params.period,
        dateFrom: bounds.dateFrom,
        dateTo: bounds.dateTo,
        dateFromDisplay: formatIsoDateDDMMYYYY(bounds.dateFrom),
        dateToDisplay: formatIsoDateDDMMYYYY(bounds.dateTo),
        workingDaysInPeriod: bounds.workingDaysInPeriod,
        dailyTarget,
        periodTarget,
        sortBy: params.sortBy,
        visibilityMode,
        settings: rankingSettings,
        filterStats: {
          minDurationSeconds: rankingSettings.minDurationSeconds,
          excludeRepeatSameDay: rankingSettings.excludeRepeatSameDay,
          totalQualifiedCalls: 0,
          totalExcludedShortCalls: 0,
          totalExcludedRepeatCalls: 0,
        },
        totalRanked: 0,
        myRank: null,
        rankings: [],
      };
    }

    // Determine SQL participant scope:
    // - CEO/HR ('all'): whole company
    // - Manager ('team'): own team only
    // - Employee ('own'): compute across company so rank # is accurate, then enforce
    //   employeeVisibility strictly BEFORE returning (own_only strips every other row!).
    const values: unknown[] = [
      scope.companyId,
      bounds.startUtc,
      bounds.endUtcExclusive,
      rankingSettings.minDurationSeconds,
    ];
    let scopeWhere = '';
    if (scope.level === 'team') {
      const allowed = scope.allowedEmployeeUuids || [];
      if (allowed.length === 0) {
        scopeWhere = ' AND 1 = 0';
      } else {
        values.push(allowed);
        scopeWhere = ` AND cl.employee_id = ANY($${values.length}::uuid[])`;
      }
    }

    // Single atomic SQL query:
    // 1. Filters to incoming/outgoing calls with duration > 0 (connected calls).
    // 2. Separates calls below minDurationSeconds as excluded_short_calls.
    // 3. Among calls >= minDurationSeconds, numbers each (employee_id, IST calendar day, phone_last10)
    //    ordered by started_at ASC so rn = 1 is the first qualifying call of that day and rn > 1
    //    are repeated calls to the same number on the same day (excluded when excludeRepeatSameDay=true).
    // 4. Never returns any phone numbers — only aggregate scores & employee metadata.
    const repeatCondition = rankingSettings.excludeRepeatSameDay
      ? 'rn = 1'
      : 'TRUE';

    const sql = `
      WITH raw_connected AS (
        SELECT
          cl.id,
          cl.employee_id,
          cl.phone_last10,
          cl.duration_seconds,
          cl.started_at,
          TO_CHAR(cl.started_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS ist_date
        FROM public.call_logs cl
        WHERE cl.company_id = $1
          AND cl.started_at >= $2::timestamptz
          AND cl.started_at < $3::timestamptz
          AND cl.call_type IN ('incoming', 'outgoing')
          AND cl.duration_seconds > 0
          ${scopeWhere}
      ),
      short_stats AS (
        SELECT
          employee_id,
          COUNT(*)::int AS raw_connected_calls,
          COUNT(*) FILTER (WHERE duration_seconds < $4)::int AS excluded_short_calls
        FROM raw_connected
        GROUP BY employee_id
      ),
      duration_ok AS (
        SELECT
          id,
          employee_id,
          phone_last10,
          duration_seconds,
          ist_date,
          ROW_NUMBER() OVER (
            PARTITION BY employee_id, ist_date, phone_last10
            ORDER BY started_at ASC, id ASC
          ) AS rn
        FROM raw_connected
        WHERE duration_seconds >= $4
      ),
      qualified_agg AS (
        SELECT
          employee_id,
          COUNT(*) FILTER (WHERE ${repeatCondition})::int AS qualified_connected_calls,
          COALESCE(SUM(duration_seconds) FILTER (WHERE ${repeatCondition}), 0)::int AS qualified_talk_time_seconds,
          COUNT(*) FILTER (WHERE NOT (${repeatCondition}))::int AS excluded_repeat_calls
        FROM duration_ok
        GROUP BY employee_id
      )
      SELECT
        s.employee_id,
        COALESCE(e.employee_id, '') AS employee_code,
        TRIM(CONCAT(COALESCE(e.first_name, ''), ' ', COALESCE(e.last_name, ''))) AS employee_name,
        COALESCE(d.name, 'General') AS department_name,
        s.raw_connected_calls,
        s.excluded_short_calls,
        COALESCE(q.qualified_connected_calls, 0)::int AS connected_calls,
        COALESCE(q.qualified_talk_time_seconds, 0)::int AS talk_time_seconds,
        COALESCE(q.excluded_repeat_calls, 0)::int AS excluded_repeat_calls
      FROM short_stats s
      LEFT JOIN qualified_agg q ON q.employee_id = s.employee_id
      LEFT JOIN public.employees e ON e.id = s.employee_id AND e.company_id = $1
      LEFT JOIN public.departments d ON d.id = e.department_id
    `;

    const res = await query<{
      employee_id: string;
      employee_code: string | null;
      employee_name: string | null;
      department_name: string | null;
      raw_connected_calls: number;
      excluded_short_calls: number;
      connected_calls: number;
      talk_time_seconds: number;
      excluded_repeat_calls: number;
    }>(sql, values);

    const unsortEntries: Array<Omit<CallRankingEntry, 'rank'>> = res.rows.map((r) => {
      const empId = String(r.employee_id);
      const connectedCalls = Number(r.connected_calls || 0);
      const talkTimeSeconds = Number(r.talk_time_seconds || 0);
      const targetAchievementPct =
        periodTarget > 0 ? Math.round((connectedCalls / periodTarget) * 100) : 0;

      return {
        employeeId: empId,
        employeeCode: String(r.employee_code || ''),
        employeeName: String(r.employee_name || 'Unknown').trim(),
        department: String(r.department_name || 'General'),
        connectedCalls,
        talkTimeSeconds,
        talkTimeFormatted: formatDurationHuman(talkTimeSeconds),
        periodTarget,
        targetAchievementPct,
        rawConnectedCalls: Number(r.raw_connected_calls || 0),
        excludedShortCalls: Number(r.excluded_short_calls || 0),
        excludedRepeatCalls: Number(r.excluded_repeat_calls || 0),
        isCurrentUser: Boolean(scope.employeeUuid && empId === scope.employeeUuid),
      };
    });

    // Deterministic sort based on selected metric
    unsortEntries.sort((a, b) => {
      if (params.sortBy === 'talk_time') {
        return (
          b.talkTimeSeconds - a.talkTimeSeconds ||
          b.connectedCalls - a.connectedCalls ||
          b.targetAchievementPct - a.targetAchievementPct ||
          a.employeeName.localeCompare(b.employeeName)
        );
      }
      if (params.sortBy === 'target_pct') {
        return (
          b.targetAchievementPct - a.targetAchievementPct ||
          b.connectedCalls - a.connectedCalls ||
          b.talkTimeSeconds - a.talkTimeSeconds ||
          a.employeeName.localeCompare(b.employeeName)
        );
      }
      return (
        b.connectedCalls - a.connectedCalls ||
        b.talkTimeSeconds - a.talkTimeSeconds ||
        b.targetAchievementPct - a.targetAchievementPct ||
        a.employeeName.localeCompare(b.employeeName)
      );
    });

    const fullRanked: CallRankingEntry[] = unsortEntries.map((entry, idx) => ({
      rank: idx + 1,
      ...entry,
    }));

    const myRank = fullRanked.find((e) => e.isCurrentUser) || null;
    const totalRanked = fullRanked.length;

    // Server-side enforcement of CEO's Employee Visibility choice:
    // If caller is a regular employee and CEO selected 'own_only', strip ALL other employees
    // from the response payload so the employee can NEVER inspect colleagues' rankings via API.
    const visibleRankings =
      visibilityMode === 'employee_own_only'
        ? myRank
          ? [myRank]
          : []
        : fullRanked;

    const statsSource = visibilityMode === 'employee_own_only' ? visibleRankings : fullRanked;
    const totalQualifiedCalls = statsSource.reduce((sum, r) => sum + r.connectedCalls, 0);
    const totalExcludedShortCalls = statsSource.reduce((sum, r) => sum + r.excludedShortCalls, 0);
    const totalExcludedRepeatCalls = statsSource.reduce((sum, r) => sum + r.excludedRepeatCalls, 0);

    return {
      enabled: true,
      period: params.period,
      dateFrom: bounds.dateFrom,
      dateTo: bounds.dateTo,
      dateFromDisplay: formatIsoDateDDMMYYYY(bounds.dateFrom),
      dateToDisplay: formatIsoDateDDMMYYYY(bounds.dateTo),
      workingDaysInPeriod: bounds.workingDaysInPeriod,
      dailyTarget,
      periodTarget,
      sortBy: params.sortBy,
      visibilityMode,
      settings: rankingSettings,
      filterStats: {
        minDurationSeconds: rankingSettings.minDurationSeconds,
        excludeRepeatSameDay: rankingSettings.excludeRepeatSameDay,
        totalQualifiedCalls,
        totalExcludedShortCalls,
        totalExcludedRepeatCalls,
      },
      totalRanked,
      myRank,
      rankings: visibleRankings,
    };
  }
}

export const callRankingService = new CallRankingService();
