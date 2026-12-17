import { hasDatabaseTable, withTenantTransaction } from '../config/database.js';

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000; // Asia/Kolkata = UTC+05:30
const RETENTION_ADVISORY_LOCK_KEY = 784210551;

export interface AttendancePhotoPurgeSummary {
  skippedDueToLock: boolean;
  cutoffDateIst: string; // YYYY-MM-01 (first day of current IST month)
  attendanceRowsCleared: number;
  attendanceCheckInPhotosCleared: number;
  attendanceCheckOutPhotosCleared: number;
  faceLogRowsCleared: number;
  legacySettingsEntriesCleared: number;
  estimatedBytesFreed: number;
  executedAtIso: string;
}

/**
 * Returns the first day (`YYYY-MM-01`) of the current calendar month in Asia/Kolkata (IST).
 * Example: On 17 Dec 2026 IST -> '2026-12-01' (so all Nov 2026 and earlier photos are purged).
 */
export function getCurrentIstMonthStart(now: Date = new Date()): string {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  const year = ist.getUTCFullYear();
  const month = String(ist.getUTCMonth() + 1).padStart(2, '0');
  return `${year}-${month}-01`;
}

function extractIstDateFromTimestamp(raw: unknown): string | null {
  if (!raw) return null;
  const str = String(raw).trim();
  if (!str) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return str;
  const parsed = new Date(str);
  if (Number.isNaN(parsed.getTime())) return null;
  const ist = new Date(parsed.getTime() + IST_OFFSET_MS);
  const y = ist.getUTCFullYear();
  const m = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const d = String(ist.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Automatically deletes ONLY face attendance photo blobs from all previous months
 * (strictly before the 1st of the current IST month).
 *
 * STRICT DATA PRESERVATION GUARANTEES:
 * - NEVER deletes any `attendance_records` or `face_logs` rows.
 * - NEVER modifies punch times, working hours, OT, late status, GPS, or payroll data.
 * - NEVER touches `employees.avatar_url`, `employees.face_photo_url`, employee documents,
 *   expense receipts, petty cash bills, visiting cards, or WhatsApp media.
 * - Safe to run repeatedly (idempotent) and across multiple backend instances (advisory lock).
 */
export async function purgePreviousMonthAttendancePhotos(options?: {
  now?: Date;
  triggeredBy?: string;
}): Promise<AttendancePhotoPurgeSummary> {
  const now = options?.now ?? new Date();
  const cutoffDateIst = getCurrentIstMonthStart(now);
  const executedAtIso = now.toISOString();

  const hasAttendanceRecords = await hasDatabaseTable('attendance_records').catch(() => false);
  const hasFaceLogs = await hasDatabaseTable('face_logs').catch(() => false);
  const hasCompanySettings = await hasDatabaseTable('company_settings').catch(() => false);

  if (!hasAttendanceRecords && !hasFaceLogs && !hasCompanySettings) {
    return {
      skippedDueToLock: false,
      cutoffDateIst,
      attendanceRowsCleared: 0,
      attendanceCheckInPhotosCleared: 0,
      attendanceCheckOutPhotosCleared: 0,
      faceLogRowsCleared: 0,
      legacySettingsEntriesCleared: 0,
      estimatedBytesFreed: 0,
      executedAtIso,
    };
  }

  return withTenantTransaction(null, true, async (client) => {
    // Non-blocking advisory lock when supported (PostgreSQL); skip cleanly on PGlite
    let lockAcquired = true;
    await client.query('SAVEPOINT sp_att_photo_lock');
    try {
      const lockRes = await client.query<{ locked: boolean }>(
        `SELECT pg_try_advisory_xact_lock($1) AS locked`,
        [RETENTION_ADVISORY_LOCK_KEY]
      );
      lockAcquired = lockRes.rows[0]?.locked !== false;
      await client.query('RELEASE SAVEPOINT sp_att_photo_lock');
    } catch {
      await client.query('ROLLBACK TO SAVEPOINT sp_att_photo_lock');
      lockAcquired = true;
    }

    if (!lockAcquired) {
      return {
        skippedDueToLock: true,
        cutoffDateIst,
        attendanceRowsCleared: 0,
        attendanceCheckInPhotosCleared: 0,
        attendanceCheckOutPhotosCleared: 0,
        faceLogRowsCleared: 0,
        legacySettingsEntriesCleared: 0,
        estimatedBytesFreed: 0,
        executedAtIso,
      };
    }

    let attendanceRowsCleared = 0;
    let attendanceCheckInPhotosCleared = 0;
    let attendanceCheckOutPhotosCleared = 0;
    let faceLogRowsCleared = 0;
    let legacySettingsEntriesCleared = 0;
    let estimatedBytesFreed = 0;

    // 1. Clear ONLY check_in_photo & check_out_photo on previous-month attendance_records
    if (hasAttendanceRecords) {
      const preStats = await client.query<{
        in_cnt: string;
        out_cnt: string;
        bytes_total: string;
      }>(
        `SELECT
           COUNT(check_in_photo)::text AS in_cnt,
           COUNT(check_out_photo)::text AS out_cnt,
           COALESCE(SUM(COALESCE(octet_length(check_in_photo), 0) + COALESCE(octet_length(check_out_photo), 0)), 0)::text AS bytes_total
         FROM public.attendance_records
        WHERE COALESCE(shift_date, date) < $1::date
          AND (check_in_photo IS NOT NULL OR check_out_photo IS NOT NULL)`,
        [cutoffDateIst]
      );

      attendanceCheckInPhotosCleared = Number(preStats.rows[0]?.in_cnt || 0);
      attendanceCheckOutPhotosCleared = Number(preStats.rows[0]?.out_cnt || 0);
      estimatedBytesFreed += Number(preStats.rows[0]?.bytes_total || 0);

      if (attendanceCheckInPhotosCleared > 0 || attendanceCheckOutPhotosCleared > 0) {
        const upd = await client.query(
          `UPDATE public.attendance_records
              SET check_in_photo = NULL,
                  check_out_photo = NULL,
                  updated_at = NOW()
            WHERE COALESCE(shift_date, date) < $1::date
              AND (check_in_photo IS NOT NULL OR check_out_photo IS NOT NULL)`,
          [cutoffDateIst]
        );
        attendanceRowsCleared = upd.rowCount || 0;
      }
    }

    // 2. Clear ONLY photo_url on previous-month face_logs rows (preserving log entries)
    if (hasFaceLogs) {
      const flStats = await client.query<{ cnt: string; bytes_total: string }>(
        `SELECT
           COUNT(*)::text AS cnt,
           COALESCE(SUM(COALESCE(octet_length(photo_url), 0)), 0)::text AS bytes_total
         FROM public.face_logs
        WHERE (timestamp AT TIME ZONE 'Asia/Kolkata')::date < $1::date
          AND photo_url IS NOT NULL`,
        [cutoffDateIst]
      );

      const pendingFaceLogs = Number(flStats.rows[0]?.cnt || 0);
      estimatedBytesFreed += Number(flStats.rows[0]?.bytes_total || 0);

      if (pendingFaceLogs > 0) {
        const updFl = await client.query(
          `UPDATE public.face_logs
              SET photo_url = NULL
            WHERE (timestamp AT TIME ZONE 'Asia/Kolkata')::date < $1::date
              AND photo_url IS NOT NULL`,
          [cutoffDateIst]
        );
        faceLogRowsCleared = updFl.rowCount || 0;
      }
    }

    // 3. Strip ONLY photoUrl/photo_url from previous-month entries in legacy company_settings.face_logs_data
    if (hasCompanySettings) {
      const settingsRes = await client.query<{
        company_id: string;
        setting_key: string;
        setting_val: unknown;
      }>(
        `SELECT company_id, setting_key, setting_val
           FROM public.company_settings
          WHERE setting_key = 'face_logs_data'`
      );

      for (const row of settingsRes.rows) {
        if (!Array.isArray(row.setting_val)) continue;
        let rowModified = false;
        const cleaned = row.setting_val.map((item: any) => {
          if (!item || typeof item !== 'object') return item;
          const itemDate = extractIstDateFromTimestamp(item.timestamp || item.date || item.createdAt);
          if (!itemDate || itemDate >= cutoffDateIst) return item;
          const hasPhoto =
            (typeof item.photoUrl === 'string' && item.photoUrl.trim().length > 0) ||
            (typeof item.photo_url === 'string' && item.photo_url.trim().length > 0);
          if (!hasPhoto) return item;

          if (typeof item.photoUrl === 'string') estimatedBytesFreed += Buffer.byteLength(item.photoUrl, 'utf8');
          if (typeof item.photo_url === 'string') estimatedBytesFreed += Buffer.byteLength(item.photo_url, 'utf8');
          rowModified = true;
          legacySettingsEntriesCleared += 1;
          const copy = { ...item };
          delete copy.photoUrl;
          delete copy.photo_url;
          return copy;
        });

        if (rowModified) {
          await client.query(
            `UPDATE public.company_settings
                SET setting_val = $1::jsonb,
                    updated_at = NOW()
              WHERE company_id = $2
                AND setting_key = 'face_logs_data'`,
            [JSON.stringify(cleaned), row.company_id]
          );
        }
      }
    }

    const summary: AttendancePhotoPurgeSummary = {
      skippedDueToLock: false,
      cutoffDateIst,
      attendanceRowsCleared,
      attendanceCheckInPhotosCleared,
      attendanceCheckOutPhotosCleared,
      faceLogRowsCleared,
      legacySettingsEntriesCleared,
      estimatedBytesFreed,
      executedAtIso,
    };

    if (
      attendanceRowsCleared > 0 ||
      faceLogRowsCleared > 0 ||
      legacySettingsEntriesCleared > 0
    ) {
      const mbFreed = (estimatedBytesFreed / (1024 * 1024)).toFixed(2);
      console.log(
        `[AttendancePhotoRetention] Purged previous-month face attendance photos (< ${cutoffDateIst} IST, trigger=${options?.triggeredBy || 'SCHEDULER'}): ` +
          `attendance_records=${attendanceRowsCleared} (in=${attendanceCheckInPhotosCleared}, out=${attendanceCheckOutPhotosCleared}), ` +
          `face_logs=${faceLogRowsCleared}, legacy_settings=${legacySettingsEntriesCleared}, freed≈${mbFreed} MB`
      );
    }

    return summary;
  });
}
