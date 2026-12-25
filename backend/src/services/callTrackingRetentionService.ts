import { hasDatabaseTable, withTenantTransaction } from '../config/database.js';
import { env } from '../config/env.js';
import type {
  CallRetentionPreviewCompany,
  CallRetentionPreviewResult,
} from '../types/callTracking.js';

const DEFAULT_RETENTION_DAYS = 180;
const PROTECTED_TABLES = ['crm_contacts', 'enterprise_tasks', 'tasks', 'notifications'];

/**
 * Computes (and NEVER deletes while CALL_TRACKING_RETENTION_AUTO_DELETE is false)
 * how many Call Tracking rows are older than each company's retention_days setting.
 *
 * STRICT PRIVACY & SAFETY GUARANTEES:
 * - Auto-delete is OFF by default (`CALL_TRACKING_RETENTION_AUTO_DELETE=false`).
 * - Even if explicitly enabled later, it ONLY ever operates on `call_logs`
 *   (and dependent `call_notes` via FK cascade).
 * - NEVER deletes or modifies `crm_contacts`, `enterprise_tasks`, `tasks`,
 *   `notifications`, `employees`, `attendance_records`, or `payroll_records`.
 */
export async function previewCallTrackingRetention(options?: {
  companyId?: string;
  now?: Date;
}): Promise<CallRetentionPreviewResult> {
  const now = options?.now ?? new Date();
  const executedAt = now.toISOString();
  const autoDeleteEnabled = Boolean(env.CALL_TRACKING_RETENTION_AUTO_DELETE);
  const mode: 'DRY_RUN_ONLY' | 'AUTO_DELETE_ENABLED' = autoDeleteEnabled
    ? 'AUTO_DELETE_ENABLED'
    : 'DRY_RUN_ONLY';

  const hasCallLogs = await hasDatabaseTable('call_logs').catch(() => false);
  const hasCallNotes = await hasDatabaseTable('call_notes').catch(() => false);
  const hasCallSettings = await hasDatabaseTable('call_settings').catch(() => false);

  if (!hasCallLogs) {
    return {
      autoDeleteEnabled,
      mode,
      executedAt,
      totalWouldDeleteCallLogs: 0,
      totalWouldDeleteCallNotes: 0,
      deletedCallLogs: 0,
      companies: [],
      protectedTablesUntouched: [...PROTECTED_TABLES],
    };
  }

  return withTenantTransaction(
    options?.companyId || null,
    !options?.companyId,
    async (client) => {
      const targetCompaniesRes = options?.companyId
        ? await client.query<{ company_id: string; retention_days: number }>(
            `SELECT c.id AS company_id,
                    COALESCE(cs.retention_days, $2)::int AS retention_days
             FROM public.companies c
             ${hasCallSettings ? 'LEFT JOIN public.call_settings cs ON cs.company_id = c.id' : ''}
             WHERE c.id = $1`,
            [options.companyId, DEFAULT_RETENTION_DAYS]
          )
        : await client.query<{ company_id: string; retention_days: number }>(
            `SELECT c.id AS company_id,
                    COALESCE(cs.retention_days, $1)::int AS retention_days
             FROM public.companies c
             ${hasCallSettings ? 'LEFT JOIN public.call_settings cs ON cs.company_id = c.id' : ''}
             ORDER BY c.id ASC`,
            [DEFAULT_RETENTION_DAYS]
          );

      const companies: CallRetentionPreviewCompany[] = [];
      let totalWouldDeleteCallLogs = 0;
      let totalWouldDeleteCallNotes = 0;

      for (const row of targetCompaniesRes.rows) {
        const cid = String(row.company_id);
        const retentionDays = Math.max(7, Number(row.retention_days || DEFAULT_RETENTION_DAYS));
        const cutoffDate = new Date(now.getTime() - retentionDays * 24 * 60 * 60 * 1000);
        const cutoffUtc = cutoffDate.toISOString();

        const logsCountRes = await client.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt
           FROM public.call_logs
           WHERE company_id = $1
             AND started_at < $2::timestamptz`,
          [cid, cutoffUtc]
        );
        const wouldDeleteLogs = Number(logsCountRes.rows[0]?.cnt || 0);

        let wouldDeleteNotes = 0;
        if (hasCallNotes && wouldDeleteLogs > 0) {
          const notesCountRes = await client.query<{ cnt: string }>(
            `SELECT COUNT(*)::text AS cnt
             FROM public.call_notes cn
             JOIN public.call_logs cl ON cl.id = cn.call_log_id
             WHERE cn.company_id = $1
               AND cl.company_id = $1
               AND cl.started_at < $2::timestamptz`,
            [cid, cutoffUtc]
          );
          wouldDeleteNotes = Number(notesCountRes.rows[0]?.cnt || 0);
        }

        totalWouldDeleteCallLogs += wouldDeleteLogs;
        totalWouldDeleteCallNotes += wouldDeleteNotes;

        companies.push({
          companyId: cid,
          retentionDays,
          cutoffUtc,
          wouldDeleteCallLogs: wouldDeleteLogs,
          wouldDeleteCallNotes: wouldDeleteNotes,
        });
      }

      return {
        autoDeleteEnabled,
        mode,
        executedAt,
        totalWouldDeleteCallLogs,
        totalWouldDeleteCallNotes,
        deletedCallLogs: 0, // Preview ALWAYS deletes 0 records
        companies,
        protectedTablesUntouched: [...PROTECTED_TABLES],
      };
    }
  );
}

/**
 * Retention runner invoked by scheduler or admin check.
 * Remains strictly DRY-RUN (deletes 0 rows) until CALL_TRACKING_RETENTION_AUTO_DELETE=true
 * is explicitly approved and enabled by the platform owner.
 */
export async function runCallTrackingRetentionCheck(options?: {
  companyId?: string;
  now?: Date;
  triggeredBy?: string;
}): Promise<CallRetentionPreviewResult> {
  const preview = await previewCallTrackingRetention(options);
  if (!preview.autoDeleteEnabled) {
    if (preview.totalWouldDeleteCallLogs > 0) {
      console.log(
        `[CallTrackingRetention][DRY-RUN] Triggered by ${options?.triggeredBy || 'MANUAL'}: ` +
          `would delete ${preview.totalWouldDeleteCallLogs} call_logs and ${preview.totalWouldDeleteCallNotes} call_notes ` +
          `(auto-delete is OFF; 0 rows deleted).`
      );
    }
    return preview;
  }

  // Only reached when CALL_TRACKING_RETENTION_AUTO_DELETE='true' is explicitly opted in.
  // Deletes strictly from call_logs (FK cascade removes dependent call_notes only).
  // NEVER touches crm_contacts, enterprise_tasks, tasks, or notifications.
  let deletedCallLogs = 0;
  await withTenantTransaction(
    options?.companyId || null,
    !options?.companyId,
    async (client) => {
      for (const comp of preview.companies) {
        if (comp.wouldDeleteCallLogs <= 0) continue;
        const del = await client.query(
          `DELETE FROM public.call_logs
           WHERE company_id = $1
             AND started_at < $2::timestamptz`,
          [comp.companyId, comp.cutoffUtc]
        );
        deletedCallLogs += del.rowCount || 0;
      }
    }
  );

  return {
    ...preview,
    deletedCallLogs,
  };
}
