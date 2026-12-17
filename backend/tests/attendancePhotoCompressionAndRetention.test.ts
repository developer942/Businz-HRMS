import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import sharp from 'sharp';

let pgliteDb: PGlite;

vi.mock('../src/config/database.js', async () => {
  const ctxMod = await import('../src/config/tenantTxContext.js');
  const execQuery = async (text: string, params?: unknown[]) => {
    const res = await pgliteDb.query(text, params as any[]);
    return { rows: res.rows, rowCount: res.affectedRows ?? res.rows.length };
  };
  return {
    query: vi.fn(execQuery),
    runWithTenantContext: ctxMod.runWithTenantContext,
    withTenantTransaction: async <T>(
      companyId: string | null,
      isPlatformAdmin: boolean,
      fn: (client: any) => Promise<T>
    ): Promise<T> => {
      await pgliteDb.query('BEGIN');
      try {
        await pgliteDb.query(`SELECT set_config('app.current_company_id', $1, true)`, [companyId || '']);
        await pgliteDb.query(
          `SELECT set_config('app.is_platform_super_admin', $1, true)`,
          [isPlatformAdmin ? 'true' : 'false']
        );
        const client = { query: execQuery };
        const result = await ctxMod.runWithTenantContext(companyId, isPlatformAdmin, () => fn(client));
        await pgliteDb.query('COMMIT');
        return result;
      } catch (err) {
        await pgliteDb.query('ROLLBACK');
        throw err;
      }
    },
    hasDatabaseTable: async (table: string) => {
      const r = await pgliteDb.query(
        `SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name=$1`,
        [table]
      );
      return r.rows.length > 0;
    },
  };
});

import {
  compressFaceAttendancePhoto,
  compressAttendancePhotosInPayload,
} from '../src/services/attendancePhotoService.js';
import {
  getCurrentIstMonthStart,
  purgePreviousMonthAttendancePhotos,
} from '../src/services/attendancePhotoRetentionService.js';

describe('Face Attendance Photo KB Compression & Automatic Previous-Month Photo Retention', () => {
  beforeAll(async () => {
    pgliteDb = new PGlite();
    await pgliteDb.exec(`
      CREATE TABLE public.employees (
        id UUID PRIMARY KEY,
        employee_id TEXT NOT NULL,
        company_id TEXT NOT NULL DEFAULT 'company-a',
        avatar_url TEXT,
        face_photo_url TEXT
      );
      CREATE TABLE public.attendance_records (
        id UUID PRIMARY KEY,
        employee_id UUID NOT NULL,
        company_id TEXT NOT NULL DEFAULT 'company-a',
        date DATE NOT NULL,
        shift_date DATE,
        check_in TEXT,
        check_out TEXT,
        working_hours NUMERIC(6,2) DEFAULT 9.00,
        status TEXT NOT NULL DEFAULT 'Present',
        check_in_photo TEXT,
        check_out_photo TEXT,
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE TABLE public.face_logs (
        id UUID PRIMARY KEY,
        employee_id UUID NOT NULL,
        company_id TEXT NOT NULL DEFAULT 'company-a',
        timestamp TIMESTAMPTZ NOT NULL,
        type TEXT NOT NULL,
        status TEXT NOT NULL,
        photo_url TEXT
      );
      CREATE TABLE public.company_settings (
        company_id TEXT NOT NULL,
        setting_key TEXT NOT NULL,
        setting_val JSONB,
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        PRIMARY KEY (company_id, setting_key)
      );
    `);

    const empA = '11111111-1111-4111-8111-111111111111';
    const empB = '22222222-2222-4222-8222-222222222222';
    const samplePhoto = 'data:image/jpeg;base64,' + 'A'.repeat(2048);

    await pgliteDb.query(
      `INSERT INTO public.employees (id, employee_id, company_id, avatar_url, face_photo_url) VALUES
       ($1::uuid, 'VRM-001', 'company-a', 'data:image/jpeg;base64,PROFILE_KEEP', 'data:image/jpeg;base64,TEMPLATE_KEEP'),
       ($2::uuid, 'CMP-001', 'company-b', 'data:image/jpeg;base64,PROFILE_B_KEEP', 'data:image/jpeg;base64,TEMPLATE_B_KEEP')`,
      [empA, empB]
    );

    // Seed Oct 2026, Nov 2026, and Dec 2026 attendance records across Company A & Company B
    await pgliteDb.query(
      `INSERT INTO public.attendance_records
        (id, employee_id, company_id, date, shift_date, check_in, check_out, working_hours, status, check_in_photo, check_out_photo)
       VALUES
        ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', $1::uuid, 'company-a', '2026-10-20', '2026-10-20', '09:30', '18:30', 9.0, 'Present', $3, $3),
        ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2', $1::uuid, 'company-a', '2026-11-15', '2026-11-15', '09:35', '18:40', 9.1, 'Present', $3, $3),
        ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3', $1::uuid, 'company-a', '2026-12-01', '2026-12-01', '09:28', '18:32', 9.0, 'Present', $3, $3),
        ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4', $1::uuid, 'company-a', '2026-12-17', '2026-12-17', '09:30', NULL, 0.0, 'Present', $3, NULL),
        ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1', $2::uuid, 'company-b', '2026-11-28', '2026-11-28', '10:00', '19:00', 9.0, 'Present', $3, $3)`,
      [empA, empB, samplePhoto]
    );

    // Seed face_logs in Nov 2026 & Dec 2026
    await pgliteDb.query(
      `INSERT INTO public.face_logs (id, employee_id, company_id, timestamp, type, status, photo_url) VALUES
       ('cccccccc-cccc-4ccc-8ccc-ccccccccccc1', $1::uuid, 'company-a', '2026-11-25T04:00:00Z', 'Check In', 'Verified', $2),
       ('cccccccc-cccc-4ccc-8ccc-ccccccccccc2', $1::uuid, 'company-a', '2026-12-05T04:00:00Z', 'Check In', 'Verified', $2)`,
      [empA, samplePhoto]
    );

    // Seed legacy company_settings.face_logs_data with Nov + Dec entries
    await pgliteDb.query(
      `INSERT INTO public.company_settings (company_id, setting_key, setting_val) VALUES
       ('company-a', 'face_logs_data', $1::jsonb)`,
      [
        JSON.stringify([
          { id: 'fl-nov', timestamp: '2026-11-20T09:30:00+05:30', employeeId: 'VRM-001', photoUrl: samplePhoto },
          { id: 'fl-dec', timestamp: '2026-12-10T09:30:00+05:30', employeeId: 'VRM-001', photoUrl: samplePhoto },
        ]),
      ]
    );
  });

  afterAll(async () => {
    await pgliteDb.close();
  });

  it('compresses a large 1600x1200 high-entropy PNG/JPEG face photo down to compact KB size (<= 55 KB)', async () => {
    // Generate a realistic high-entropy 1600x1200 noisy RGB image (~1.5 MB PNG)
    const width = 1600;
    const height = 1200;
    const rawPixels = Buffer.alloc(width * height * 3);
    for (let i = 0; i < rawPixels.length; i += 3) {
      const px = i / 3;
      const x = px % width;
      const y = (px / width) | 0;
      rawPixels[i] = (x * 7 + y * 3 + ((x ^ y) & 63)) & 255;
      rawPixels[i + 1] = (x * 5 + y * 11 + ((x * y) & 31)) & 255;
      rawPixels[i + 2] = (x * 13 + y * 2) & 255;
    }
    const largePng = await sharp(rawPixels, { raw: { width, height, channels: 3 } })
      .png({ compressionLevel: 1 })
      .toBuffer();

    expect(largePng.byteLength).toBeGreaterThan(500 * 1024); // > 500 KB input

    const rawDataUri = `data:image/png;base64,${largePng.toString('base64')}`;
    const compressedUri = await compressFaceAttendancePhoto(rawDataUri);

    expect(compressedUri).toBeDefined();
    expect(compressedUri!.startsWith('data:image/jpeg;base64,')).toBe(true);

    const outBytes = Buffer.from(compressedUri!.split(',')[1], 'base64');
    expect(outBytes.byteLength).toBeLessThanOrEqual(55 * 1024); // strictly <= 55 KB decoded!
    expect(outBytes.byteLength).toBeGreaterThan(1024); // valid non-empty JPEG

    const meta = await sharp(outBytes).metadata();
    expect(meta.format).toBe('jpeg');
    expect(Math.max(meta.width || 0, meta.height || 0)).toBeLessThanOrEqual(420);

    // Payload helper also compresses both check_in_photo and check_out_photo cleanly
    const payloadOut = (await compressAttendancePhotosInPayload('attendance_records', {
      employee_id: 'VRM-001',
      check_in_photo: rawDataUri,
      check_out_photo: rawDataUri,
    })) as Record<string, string>;
    expect(payloadOut.check_in_photo.startsWith('data:image/jpeg;base64,')).toBe(true);
    expect(Buffer.from(payloadOut.check_out_photo.split(',')[1], 'base64').byteLength).toBeLessThanOrEqual(55 * 1024);
  });

  it('automatically deletes ONLY previous-month attendance photos in Dec 2026 while preserving all attendance rows, Dec photos, and employee profile/face templates', async () => {
    // Current IST month = Dec 2026 -> cutoff = 2026-12-01
    const decNow = new Date('2026-12-17T10:55:00Z'); // 16:25 IST on 17 Dec 2026
    expect(getCurrentIstMonthStart(decNow)).toBe('2026-12-01');

    const res1 = await purgePreviousMonthAttendancePhotos({ now: decNow, triggeredBy: 'TEST_DEC' });
    expect(res1.skippedDueToLock).toBe(false);
    expect(res1.cutoffDateIst).toBe('2026-12-01');
    // 3 previous-month attendance rows cleared (Oct A, Nov A, Nov B)
    expect(res1.attendanceRowsCleared).toBe(3);
    expect(res1.faceLogRowsCleared).toBe(1);
    expect(res1.legacySettingsEntriesCleared).toBe(1);
    expect(res1.estimatedBytesFreed).toBeGreaterThan(0);

    // ALL 5 attendance rows STILL EXIST with exact punch times, hours, and statuses intact!
    const allAtt = await pgliteDb.query(
      `SELECT id, to_char(date, 'YYYY-MM-DD') AS d, check_in, check_out, working_hours, status, check_in_photo, check_out_photo
         FROM public.attendance_records ORDER BY date ASC`
    );
    expect(allAtt.rows).toHaveLength(5);

    const octAndNov = allAtt.rows.filter((r: any) => r.d < '2026-12-01');
    const decRows = allAtt.rows.filter((r: any) => r.d >= '2026-12-01');
    expect(octAndNov).toHaveLength(3);
    expect(decRows).toHaveLength(2);

    for (const r of octAndNov as any[]) {
      expect(r.check_in_photo).toBeNull();
      expect(r.check_out_photo).toBeNull();
      expect(r.check_in).toBeTruthy(); // attendance punch time preserved!
      expect(r.status).toBe('Present');
    }
    for (const r of decRows as any[]) {
      expect(r.check_in_photo).toBeTruthy(); // Dec 2026 photos preserved!
    }

    // Face logs: Nov photo cleared, Dec photo preserved, BOTH rows preserved!
    const faceLogs = await pgliteDb.query(`SELECT id, photo_url FROM public.face_logs ORDER BY timestamp ASC`);
    expect(faceLogs.rows).toHaveLength(2);
    expect((faceLogs.rows[0] as any).photo_url).toBeNull();
    expect((faceLogs.rows[1] as any).photo_url).toBeTruthy();

    // Legacy settings: Nov entry photoUrl stripped, Dec entry photoUrl preserved!
    const settings = await pgliteDb.query(
      `SELECT setting_val FROM public.company_settings WHERE setting_key = 'face_logs_data'`
    );
    const items = (settings.rows[0] as any).setting_val as any[];
    expect(items).toHaveLength(2);
    expect(items.find((x) => x.id === 'fl-nov')?.photoUrl).toBeUndefined();
    expect(items.find((x) => x.id === 'fl-dec')?.photoUrl).toBeTruthy();

    // Employee profile photos (avatar_url) and enrolled face templates (face_photo_url) NEVER touched!
    const emps = await pgliteDb.query(`SELECT avatar_url, face_photo_url FROM public.employees`);
    for (const e of emps.rows as any[]) {
      expect(e.avatar_url).toContain('PROFILE');
      expect(e.face_photo_url).toContain('TEMPLATE');
    }

    // Idempotent second run in Dec clears 0 rows
    const res2 = await purgePreviousMonthAttendancePhotos({ now: decNow, triggeredBy: 'TEST_DEC_RERUN' });
    expect(res2.attendanceRowsCleared).toBe(0);
    expect(res2.faceLogRowsCleared).toBe(0);

    // When calendar rolls over to January 2027 (00:05 IST on 1 Jan 2027), Dec 2026 photos auto-delete!
    const janNow = new Date('2026-12-31T18:35:00Z'); // = 2027-01-01 00:05 IST!
    expect(getCurrentIstMonthStart(janNow)).toBe('2027-01-01');
    const resJan = await purgePreviousMonthAttendancePhotos({ now: janNow, triggeredBy: 'TEST_JAN' });
    expect(resJan.attendanceRowsCleared).toBe(2); // Both Dec rows cleared!
    expect(resJan.faceLogRowsCleared).toBe(1);
    expect(resJan.legacySettingsEntriesCleared).toBe(1);
  });
});
