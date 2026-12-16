import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import jwt from 'jsonwebtoken';
import { app } from '../src/app.js';
import { env } from '../src/config/env.js';
import {
  addCalendarMonthsUtc,
  addCalendarYearsUtc,
  calculateBillingPeriodEnd,
} from '../src/utils/billingDates.js';

describe('BUSINZ HRMS — Pre-Deployment SaaS Security & Calendar Renewal Hardening', () => {
  let server: Server;
  let baseUrl = '';

  beforeAll(async () => {
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => {
        const port = (server.address() as AddressInfo).port;
        baseUrl = `http://127.0.0.1:${port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  describe('1. Stop saving login tokens in URL query strings / server logs', () => {
    it('rejects valid JWT supplied in ?token= query parameter with 401', async () => {
      const token = jwt.sign(
        {
          id: 'test-user-1',
          employeeId: 'EMP-999',
          email: 'test@company.local',
          role: 'CEO',
          company_id: 'company-a',
          tokenVersion: 1,
        },
        env.JWT_SECRET,
        { expiresIn: '10m' }
      );

      const res = await fetch(`${baseUrl}/api/v1/auth/me?token=${encodeURIComponent(token)}`);
      expect(res.status).toBe(401);
      const body = await res.json();
      expect(body?.error?.code).toBe('HRMS_UNAUTHENTICATED');

      const sseRes = await fetch(`${baseUrl}/api/v1/tracking/live-stream?token=${encodeURIComponent(token)}`);
      expect(sseRes.status).toBe(401);
    });

    it('never passes ?token= or uses EventSource in trackingApiService.ts', () => {
      const repoRoot = path.resolve(__dirname, '../..');
      const trackingClient = fs.readFileSync(
        path.join(repoRoot, 'frontend/src/services/trackingApiService.ts'),
        'utf8'
      );
      expect(trackingClient).not.toContain('?token=');
      expect(trackingClient).not.toContain('new EventSource');
      expect(trackingClient).toContain('text/event-stream');
    });
  });

  describe('2. Exact UTC calendar-month & calendar-year renewal dates (incl. leap years)', () => {
    it('advances 15 Jan monthly to 15 Feb', () => {
      const start = new Date('2026-01-15T10:30:00.000Z');
      const r = calculateBillingPeriodEnd(start, 'MONTHLY');
      expect(r.endUtc.toISOString()).toBe('2026-02-15T10:30:00.000Z');
      expect(r.durationDays).toBe(31);
      expect(r.anchorDay).toBe(15);
    });

    it('advances 31 Jan -> 28 Feb (non-leap) -> 31 Mar -> 30 Apr -> 31 May preserving anchor day 31', () => {
      const jan31 = new Date('2026-01-31T00:00:00.000Z');
      const feb = calculateBillingPeriodEnd(jan31, 'MONTHLY');
      expect(feb.endUtc.toISOString()).toBe('2026-02-28T00:00:00.000Z');
      expect(feb.anchorDay).toBe(31);

      const mar = calculateBillingPeriodEnd(feb.endUtc, 'MONTHLY', { anchorDay: feb.anchorDay });
      expect(mar.endUtc.toISOString()).toBe('2026-03-31T00:00:00.000Z');

      const apr = calculateBillingPeriodEnd(mar.endUtc, 'MONTHLY', { anchorDay: feb.anchorDay });
      expect(apr.endUtc.toISOString()).toBe('2026-04-30T00:00:00.000Z');

      const may = calculateBillingPeriodEnd(apr.endUtc, 'MONTHLY', { anchorDay: feb.anchorDay });
      expect(may.endUtc.toISOString()).toBe('2026-05-31T00:00:00.000Z');
    });

    it('handles leap year 2028 accurately for both monthly and annual renewals', () => {
      // Leap year monthly: 31 Jan 2028 -> 29 Feb 2028 -> 31 Mar 2028
      const jan31Leap = new Date('2028-01-31T08:00:00.000Z');
      const feb29 = calculateBillingPeriodEnd(jan31Leap, 'MONTHLY');
      expect(feb29.endUtc.toISOString()).toBe('2028-02-29T08:00:00.000Z');
      const mar31 = calculateBillingPeriodEnd(feb29.endUtc, 'MONTHLY', { anchorDay: feb29.anchorDay });
      expect(mar31.endUtc.toISOString()).toBe('2028-03-31T08:00:00.000Z');

      // Leap year annual starting 29 Feb 2028 -> 28 Feb 2029 -> ... -> 29 Feb 2032 with anchor 29
      const y1 = calculateBillingPeriodEnd(new Date('2028-02-29T00:00:00.000Z'), 'ANNUAL');
      expect(y1.endUtc.toISOString()).toBe('2029-02-28T00:00:00.000Z');
      expect(y1.anchorDay).toBe(29);
      const y4 = addCalendarYearsUtc(y1.endUtc, 3, y1.anchorDay);
      expect(y4.toISOString()).toBe('2032-02-29T00:00:00.000Z');

      // Crossing leap day in annual cycle: 15 Mar 2027 -> 15 Mar 2028 (366 days, exact calendar year)
      const crossLeap = calculateBillingPeriodEnd(new Date('2027-03-15T00:00:00.000Z'), 'ANNUAL');
      expect(crossLeap.endUtc.toISOString()).toBe('2028-03-15T00:00:00.000Z');
      expect(crossLeap.durationDays).toBe(366);
    });

    it('addCalendarMonthsUtc supports multi-month jumps cleanly and YEARLY alias matches ANNUAL', () => {
      expect(addCalendarMonthsUtc(new Date('2026-01-31T00:00:00.000Z'), 13, 31).toISOString()).toBe(
        '2027-02-28T00:00:00.000Z'
      );
      const yr = calculateBillingPeriodEnd(new Date('2026-12-16T00:00:00.000Z'), 'YEARLY');
      expect(yr.endUtc.toISOString()).toBe('2027-12-16T00:00:00.000Z');
      expect(yr.durationDays).toBe(365);
    });
  });

  describe('3. Migration 058 safety & release hygiene', () => {
    it('covers all 5 report_* tables, all 10 field_visit_* tables, revokes 3 backup_* tables without DROP, and has zero test data', () => {
      const migPath = path.resolve(__dirname, '../migrations/058_saas_complete_rls_and_invites.sql');
      const sql = fs.readFileSync(migPath, 'utf8');

      for (const tbl of [
        'report_user_preferences',
        'report_saved_views',
        'report_export_templates',
        'report_schedules',
        'report_export_logs',
        'field_visit_advances',
        'field_visit_advance_approvals',
        'field_visit_advance_disbursements',
        'field_visit_audit_logs',
        'field_visit_balance_returns',
        'field_visit_distance_segments',
        'field_visit_expenses',
        'field_visit_reimbursements',
        'field_visit_settlements',
        'field_visit_stops',
        'backup_field_duty_assignments_phase1',
        'backup_field_location_points_phase1',
        'backup_field_trip_sessions_phase1',
      ]) {
        expect(sql).toContain(tbl);
      }
      expect(sql).toContain('FORCE ROW LEVEL SECURITY');
      expect(sql).toContain('REVOKE ALL ON TABLE');
      expect(sql.toUpperCase()).not.toContain('DROP TABLE');
      expect(sql).not.toMatch(/test\s*company|acme|dummy/i);
    });

    it('disables dev captured email endpoint when CAPTURE_LOCAL_EMAILS is not enabled', async () => {
      const res = await fetch(`${baseUrl}/api/v1/auth/dev-captured-emails`);
      expect(res.status).toBe(404);
    });
  });
});
