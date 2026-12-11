import { describe, it, expect, vi, beforeEach } from 'vitest';
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { env } from '../src/config/env.js';
import { app } from '../src/app.js';
import * as dbModule from '../src/config/database.js';
import { settingsRepository } from '../src/repositories/settingsRepository.js';
import {
  GpsAlertStateMachine,
  normalizeAlertCause,
  normalizeTrackingSource,
  countUniqueOpenAlerts as countBackendUniqueOpenAlerts,
} from '../src/services/gpsAlertEngine.js';
import { countUniqueOpenAlerts as countWebUniqueOpenAlerts } from '../../frontend/src/services/trackingEngine.js';

const EMP_UUID = 'd252d7a5-2417-4dc6-8314-4caa8f6fc76a';
const EMP_CODE = 'VRM-042';
const TRIP_ID = 'e4f1c2aa-d470-436f-a636-d707eade5fe3';
const ASSIGN_ID = '11111111-2222-4333-a444-555555555555';

const makeToken = (role: string, employeeId: string, id: string) =>
  jwt.sign(
    { id, email: `${employeeId.toLowerCase()}@businz.com`, role, employeeId, name: 'Dhanasekar J', company_id: 'company-a' },
    env.JWT_SECRET,
    { expiresIn: '1h' }
  );

async function apiRequest(method: string, reqPath: string, token: string, body?: unknown) {
  const server = app.listen(0);
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  try {
    const res = await fetch(`http://127.0.0.1:${port}${reqPath}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const json = await res.json().catch(() => ({}));
    return { status: res.status, body: json };
  } finally {
    server.close();
  }
}

describe('GPS Alert Deduplication, Retry Idempotency, Auto-Resolve & Event History', () => {
  it('merges two permission-denied reports 7 seconds apart during one interruption into ONE open alert row with repeatCount = 2 and preserved history', () => {
    const sm = new GpsAlertStateMachine();

    const t1 = '2026-12-11T06:29:01.000Z';
    const t2 = '2026-12-11T06:29:08.000Z'; // 7 seconds later

    const first = sm.recordInterruption({
      employeeId: EMP_CODE,
      employeeName: 'Dhanasekar J',
      department: 'Field Operations',
      tripId: TRIP_ID,
      assignmentId: ASSIGN_ID,
      trackingSource: 'flutter_mobile',
      cause: 'permission_denied',
      reason: "User denied permissions to access the device's location.",
      occurredAt: t1,
      eventId: 'evt-perm-001',
      lastKnownLocation: 'Porur Gardens, Chennai',
      lastKnownLat: 13.0529766,
      lastKnownLng: 80.1543032,
    });

    const second = sm.recordInterruption({
      employeeId: EMP_CODE,
      employeeName: 'Dhanasekar J',
      department: 'Field Operations',
      tripId: TRIP_ID,
      assignmentId: ASSIGN_ID,
      trackingSource: 'flutter_mobile',
      cause: 'permission_denied',
      reason: "User denied permissions to access the device's location.",
      occurredAt: t2,
      eventId: 'evt-perm-002',
      lastKnownLocation: 'Porur Gardens, Chennai',
      lastKnownLat: 13.0529766,
      lastKnownLng: 80.1543032,
    });

    expect(first.createdNewAlert).toBe(true);
    expect(second.createdNewAlert).toBe(false);
    expect(second.deduplicatedRetry).toBe(false);
    expect(second.alert.id).toBe(first.alert.id);

    // Exactly ONE open alert row with repeatCount = 2 and updated lastSeenAt
    expect(sm.alerts.length).toBe(1);
    const row = sm.alerts[0];
    expect(row.status).toBe('Open');
    expect(row.repeatCount).toBe(2);
    expect(row.issueStartTime).toBe(t1);
    expect(row.lastSeenAt).toBe(t2);
    expect(row.trackingSource).toBe('flutter_mobile');
    expect(row.cause).toBe('permission_denied');
    expect(row.alertType).toBe('Location Permission Denied');

    // Both occurrences are preserved in event history
    expect(row.events?.length).toBe(2);
    expect(row.events?.[0].occurredAt).toBe(t1);
    expect(row.events?.[1].occurredAt).toBe(t2);

    // GPS Issues badge counts unique open alerts === 1 on both backend and frontend helpers
    expect(sm.getUniqueOpenAlertCount()).toBe(1);
    expect(countBackendUniqueOpenAlerts(sm.alerts)).toBe(1);
    expect(countWebUniqueOpenAlerts(sm.alerts)).toBe(1);
  });

  it('handles upload retries (same eventId OR identical legacy replay) without double-counting', () => {
    const sm = new GpsAlertStateMachine();
    const t1 = '2026-12-11T06:29:01.000Z';
    const t2 = '2026-12-11T06:29:08.000Z';

    sm.recordInterruption({
      employeeId: EMP_CODE,
      tripId: TRIP_ID,
      trackingSource: 'flutter_mobile',
      cause: 'permission_denied',
      reason: 'Location permission denied by user.',
      occurredAt: t1,
      eventId: 'evt-retry-1',
    });
    sm.recordInterruption({
      employeeId: EMP_CODE,
      tripId: TRIP_ID,
      trackingSource: 'flutter_mobile',
      cause: 'permission_denied',
      reason: 'Location permission denied by user.',
      occurredAt: t2,
      eventId: 'evt-retry-2',
    });

    // Retry exact same eventId 'evt-retry-2' twice
    const retry1 = sm.recordInterruption({
      employeeId: EMP_CODE,
      tripId: TRIP_ID,
      trackingSource: 'flutter_mobile',
      cause: 'permission_denied',
      reason: 'Location permission denied by user.',
      occurredAt: t2,
      eventId: 'evt-retry-2',
    });
    expect(retry1.deduplicatedRetry).toBe(true);
    expect(sm.alerts.length).toBe(1);
    expect(sm.alerts[0].repeatCount).toBe(2);
    expect(sm.alerts[0].events?.length).toBe(2);

    // Legacy client without eventId sends exact same timestamp + reason twice
    const t3 = '2026-12-11T06:29:20.000Z';
    const leg1 = sm.recordInterruption({
      employeeId: EMP_CODE,
      tripId: TRIP_ID,
      trackingSource: 'flutter_mobile',
      cause: 'permission_denied',
      reason: 'Location permission denied by user.',
      occurredAt: t3,
    });
    const legRetry = sm.recordInterruption({
      employeeId: EMP_CODE,
      tripId: TRIP_ID,
      trackingSource: 'flutter_mobile',
      cause: 'permission_denied',
      reason: 'Location permission denied by user.',
      occurredAt: t3,
    });
    expect(leg1.deduplicatedRetry).toBe(false);
    expect(legRetry.deduplicatedRetry).toBe(true);
    expect(sm.alerts[0].repeatCount).toBe(3);
    expect(sm.alerts[0].events?.length).toBe(3);
  });

  it('auto-resolves ONLY when the affected tracker confirms recovery after lastSeenAt, and opens a NEW alert if problem returns after recovery', () => {
    const sm = new GpsAlertStateMachine();

    // 1. Two flutter_mobile permission-denied reports 7s apart -> 1 open alert (repeatCount = 2)
    sm.recordInterruption({
      employeeId: EMP_CODE,
      tripId: TRIP_ID,
      trackingSource: 'flutter_mobile',
      cause: 'permission_denied',
      reason: 'Location permission denied by user.',
      occurredAt: '2026-12-11T06:29:01.000Z',
      eventId: 'e-1',
    });
    sm.recordInterruption({
      employeeId: EMP_CODE,
      tripId: TRIP_ID,
      trackingSource: 'flutter_mobile',
      cause: 'permission_denied',
      reason: 'Location permission denied by user.',
      occurredAt: '2026-12-11T06:29:08.000Z',
      eventId: 'e-2',
    });
    expect(sm.alerts.length).toBe(1);
    expect(sm.alerts[0].repeatCount).toBe(2);
    expect(sm.getUniqueOpenAlertCount()).toBe(1);

    // 2. Recovery from a DIFFERENT tracker (browser_watch) MUST NOT resolve flutter_mobile's alert
    const wrongSourceResolved = sm.confirmTrackerRecovery({
      employeeId: EMP_CODE,
      tripId: TRIP_ID,
      trackingSource: 'browser_watch',
      occurredAt: '2026-12-11T06:30:00.000Z',
    });
    expect(wrongSourceResolved.length).toBe(0);
    expect(sm.alerts[0].status).toBe('Open');

    // 3. Delayed old offline fix from flutter_mobile captured BEFORE lastSeenAt MUST NOT resolve alert
    const staleOfflineResolved = sm.confirmTrackerRecovery({
      employeeId: EMP_CODE,
      tripId: TRIP_ID,
      trackingSource: 'flutter_mobile',
      occurredAt: '2026-12-11T06:25:00.000Z',
    });
    expect(staleOfflineResolved.length).toBe(0);
    expect(sm.alerts[0].status).toBe('Open');

    // 4. Valid fresh recovery fix from flutter_mobile AFTER lastSeenAt auto-resolves alert #1
    const recovered = sm.confirmTrackerRecovery({
      employeeId: EMP_CODE,
      tripId: TRIP_ID,
      trackingSource: 'flutter_mobile',
      occurredAt: '2026-12-11T06:31:00.000Z',
      latitude: 13.0531,
      longitude: 80.1544,
      accuracyMeters: 9,
    });
    expect(recovered.length).toBe(1);
    expect(recovered[0].status).toBe('Resolved');
    expect(recovered[0].issueEndTime).toBe('2026-12-11T06:31:00.000Z');
    expect(recovered[0].events?.length).toBe(3); // 2 interruptions + 1 auto_resolved
    expect(recovered[0].events?.[2].eventKind).toBe('auto_resolved');
    expect(sm.getUniqueOpenAlertCount()).toBe(0);
    expect(countWebUniqueOpenAlerts(sm.alerts)).toBe(0);

    // 5. Problem returns AFTER recovery -> opens a BRAND NEW alert row #2 while preserving alert #1 history!
    const reopened = sm.recordInterruption({
      employeeId: EMP_CODE,
      tripId: TRIP_ID,
      trackingSource: 'flutter_mobile',
      cause: 'permission_denied',
      reason: 'Location permission revoked again.',
      occurredAt: '2026-12-11T06:40:00.000Z',
      eventId: 'e-3',
    });
    expect(reopened.createdNewAlert).toBe(true);
    expect(reopened.alert.id).not.toBe(recovered[0].id);
    expect(reopened.alert.status).toBe('Open');
    expect(reopened.alert.repeatCount).toBe(1);
    expect(reopened.alert.events?.length).toBe(1);

    // Total alert rows = 2 (1 Open new alert, 1 Resolved historical alert with 3 preserved events)
    expect(sm.alerts.length).toBe(2);
    expect(sm.getUniqueOpenAlertCount()).toBe(1);
    expect(countWebUniqueOpenAlerts(sm.alerts)).toBe(1);
    const historicalAlert = sm.alerts.find((a) => a.id === recovered[0].id)!;
    expect(historicalAlert.status).toBe('Resolved');
    expect(historicalAlert.repeatCount).toBe(2);
    expect(historicalAlert.events?.length).toBe(3);
  });

  it('keeps separate open alerts per (employee, duty session, tracking source, cause) and counts unique open alerts', () => {
    const sm = new GpsAlertStateMachine();
    const t = '2026-12-11T06:29:01.000Z';

    // Same employee, session, source, DIFFERENT cause -> 2 open alerts
    sm.recordInterruption({
      employeeId: EMP_CODE,
      tripId: TRIP_ID,
      trackingSource: 'flutter_mobile',
      cause: 'permission_denied',
      reason: 'Permission denied',
      occurredAt: t,
      eventId: 'k-1',
    });
    sm.recordInterruption({
      employeeId: EMP_CODE,
      tripId: TRIP_ID,
      trackingSource: 'flutter_mobile',
      cause: 'gps_disabled',
      reason: 'GPS is turned off',
      occurredAt: t,
      eventId: 'k-2',
    });
    // Same employee, session, cause, DIFFERENT tracking source -> 3rd open alert
    sm.recordInterruption({
      employeeId: EMP_CODE,
      tripId: TRIP_ID,
      trackingSource: 'browser_watch',
      cause: 'permission_denied',
      reason: 'Browser geolocation denied',
      occurredAt: t,
      eventId: 'k-3',
    });

    expect(sm.alerts.length).toBe(3);
    expect(sm.getUniqueOpenAlertCount()).toBe(3);
    expect(countWebUniqueOpenAlerts(sm.alerts)).toBe(3);
    expect(normalizeTrackingSource('android')).toBe('flutter_mobile');
    expect(normalizeAlertCause(null, "User denied permissions to access the device's location.").cause).toBe('permission_denied');
  });
});

describe('HTTP API + TrackingRepository End-to-End Alert Deduplication & Auto-Resolve', () => {
  interface AlertRow {
    id: string;
    trip_id: string | null;
    assignment_id: string | null;
    employee_id: string;
    alert_type: string;
    cause: string;
    cause_message: string | null;
    tracking_source: string;
    issue_start_time: string;
    last_seen_at: string;
    repeat_count: number;
    issue_end_time: string | null;
    duration_minutes: number | null;
    resolved_reason: string | null;
    last_known_location: string | null;
    last_known_lat: number | null;
    last_known_lng: number | null;
    status: string;
    created_at: string;
    updated_at: string;
  }

  interface AlertEventRow {
    id: string;
    alert_id: string;
    trip_id: string | null;
    employee_id: string;
    event_id: string | null;
    event_kind: string;
    tracking_source: string;
    cause: string;
    reason: string | null;
    occurred_at: string;
    latitude: number | null;
    longitude: number | null;
    accuracy_meters: number | null;
    created_at: string;
  }

  interface PointRow {
    id: string;
    trip_id: string;
    assignment_id: string | null;
    employee_id: string;
    recorded_at: string;
    latitude: number;
    longitude: number;
    accuracy: number;
    speed: number;
    heading: number | null;
    altitude: number | null;
    source: string;
    synced_offline: boolean;
    is_rejected: boolean;
    rejection_reason: string | null;
    distance_from_prev_meters: number;
  }

  let alertsTable: AlertRow[];
  let eventsTable: AlertEventRow[];
  let pointsTable: PointRow[];
  let tripRow: any;

  beforeEach(() => {
    vi.restoreAllMocks();
    alertsTable = [];
    eventsTable = [];
    pointsTable = [
      {
        id: '00000000-0000-4000-a000-000000000001',
        trip_id: TRIP_ID,
        assignment_id: ASSIGN_ID,
        employee_id: EMP_UUID,
        recorded_at: '2026-12-11T04:18:06.000Z',
        latitude: 13.0529766,
        longitude: 80.1543032,
        accuracy: 12,
        speed: 0,
        heading: null,
        altitude: null,
        source: 'face_punch_in',
        synced_offline: false,
        is_rejected: false,
        rejection_reason: null,
        distance_from_prev_meters: 0,
      },
    ];
    tripRow = {
      id: TRIP_ID,
      assignment_id: ASSIGN_ID,
      employee_id: EMP_UUID,
      attendance_record_id: null,
      is_permanent_field: true,
      trip_start_time: '2026-12-11T04:18:06.000Z',
      trip_end_time: null,
      start_lat: 13.0529766,
      start_lng: 80.1543032,
      start_address: 'Porur Gardens, Chennai',
      end_lat: null,
      end_lng: null,
      end_address: null,
      total_km: 0,
      recorded_distance_meters: 0,
      road_matched_distance_meters: 0,
      unverified_distance_meters: 0,
      raw_points_count: 1,
      accepted_points_count: 1,
      rejected_points_count: 0,
      status: 'Active',
      tracking_status: 'Stationary',
      gps_status: 'Active',
      gps_quality: 'Insufficient GPS Data',
      last_gps_update: '2026-12-11T04:18:06.000Z',
      tracking_gaps_count: 0,
      last_gap_reason: null,
      created_at: '2026-12-11T04:18:06.000Z',
      updated_at: '2026-12-11T04:18:06.000Z',
    };

    const runMockSql = async (sql: string, params: any[] = []): Promise<any> => {
      const s = sql.replace(/\s+/g, ' ').trim();

      // Migration / SAVEPOINT / DDL no-ops
      if (
        s.startsWith('ALTER TABLE') ||
        s.startsWith('CREATE TABLE') ||
        s.startsWith('CREATE UNIQUE INDEX') ||
        s.startsWith('CREATE INDEX') ||
        s.includes('SAVEPOINT') ||
        s.includes('uq_field_tracking_alerts_open_dedup')
      ) {
        return { rows: [], rowCount: 0 };
      }

      // Trip owner check
      if (s.includes('SELECT ts.employee_id AS employee_uuid') && s.includes('FROM public.field_trip_sessions ts')) {
        return { rows: [{ employee_uuid: EMP_UUID, employee_code: EMP_CODE }], rowCount: 1 };
      }

      // Lock trip session
      if (s.startsWith('SELECT * FROM public.field_trip_sessions WHERE id = $1')) {
        return { rows: params[0] === TRIP_ID ? [{ ...tripRow }] : [], rowCount: params[0] === TRIP_ID ? 1 : 0 };
      }

      // Update trip session on gap
      if (s.startsWith("UPDATE public.field_trip_sessions SET gps_status = 'GPS Interrupted'")) {
        tripRow.gps_status = 'GPS Interrupted';
        tripRow.last_gap_reason = params[1];
        tripRow.tracking_gaps_count = (tripRow.tracking_gaps_count || 0) + 1;
        return { rows: [{ ...tripRow }], rowCount: 1 };
      }

      // Update trip session on points
      if (s.startsWith('UPDATE public.field_trip_sessions SET total_km = $1')) {
        tripRow.total_km = params[0];
        tripRow.recorded_distance_meters = params[1];
        tripRow.accepted_points_count = params[5];
        tripRow.tracking_status = params[7];
        tripRow.last_gps_update = params[8];
        tripRow.gps_status = params[9];
        tripRow.gps_quality = params[10];
        return { rows: [{ ...tripRow }], rowCount: 1 };
      }

      // Alert event retry check by event_id
      if (s.includes('SELECT alert_id FROM public.field_tracking_alert_events') && s.includes('AND event_id = $4')) {
        const match = eventsTable.find(
          (e) => e.employee_id === params[0] && (e.trip_id || params[1]) === params[2] && e.event_id === params[3]
        );
        return { rows: match ? [{ alert_id: match.alert_id }] : [], rowCount: match ? 1 : 0 };
      }

      // Alert event legacy retry check
      if (s.includes('SELECT alert_id FROM public.field_tracking_alert_events') && s.includes('ABS(EXTRACT')) {
        const targetMs = Date.parse(params[5]);
        const match = eventsTable.find(
          (e) =>
            e.employee_id === params[0] &&
            (e.trip_id || params[1]) === params[2] &&
            e.event_kind === 'interruption' &&
            e.tracking_source === params[3] &&
            e.cause === params[4] &&
            Math.abs(Date.parse(e.occurred_at) - targetMs) <= 500 &&
            (e.reason || '') === params[6]
        );
        return { rows: match ? [{ alert_id: match.alert_id }] : [], rowCount: match ? 1 : 0 };
      }

      // Check existing open alert for (employee_id, trip_id, tracking_source, cause)
      if (s.startsWith('SELECT id, issue_start_time, last_seen_at, repeat_count FROM public.field_tracking_alerts')) {
        const match = alertsTable.find(
          (a) =>
            a.employee_id === params[0] &&
            (a.trip_id || params[1]) === params[2] &&
            a.tracking_source === params[3] &&
            a.cause === params[4] &&
            a.status === 'Open'
        );
        return { rows: match ? [{ ...match }] : [], rowCount: match ? 1 : 0 };
      }

      // Update existing open alert (increment repeat_count, update last_seen_at)
      if (s.startsWith('UPDATE public.field_tracking_alerts SET issue_start_time = LEAST')) {
        const a = alertsTable.find((row) => row.id === params[0]);
        if (a) {
          const tsMs = Date.parse(params[1]);
          const firstMs = Math.min(Date.parse(a.issue_start_time), tsMs);
          const lastMs = Math.max(Date.parse(a.last_seen_at || a.issue_start_time), tsMs);
          a.issue_start_time = new Date(firstMs).toISOString();
          a.last_seen_at = new Date(lastMs).toISOString();
          a.repeat_count = (a.repeat_count || 1) + 1;
          a.duration_minutes = Math.max(0, Math.round((lastMs - firstMs) / 60000));
          a.alert_type = params[2];
          a.cause_message = params[3];
          if (params[4]) a.last_known_location = params[4];
          if (params[5] !== null) a.last_known_lat = params[5];
          if (params[6] !== null) a.last_known_lng = params[6];
          a.updated_at = new Date().toISOString();
        }
        return { rows: [], rowCount: a ? 1 : 0 };
      }

      // Insert new open alert
      if (s.startsWith('INSERT INTO public.field_tracking_alerts')) {
        const id = crypto.randomUUID();
        const now = new Date().toISOString();
        alertsTable.push({
          id,
          trip_id: params[0],
          assignment_id: params[1],
          employee_id: params[2],
          alert_type: params[3],
          cause: params[4],
          cause_message: params[5],
          tracking_source: params[6],
          issue_start_time: params[7],
          last_seen_at: params[7],
          repeat_count: 1,
          issue_end_time: null,
          duration_minutes: 0,
          resolved_reason: null,
          last_known_location: params[8],
          last_known_lat: params[9],
          last_known_lng: params[10],
          status: 'Open',
          created_at: now,
          updated_at: now,
        });
        return { rows: [{ id }], rowCount: 1 };
      }

      // Insert alert event (interruption)
      if (s.startsWith('INSERT INTO public.field_tracking_alert_events') && s.includes("'interruption'")) {
        const ev: AlertEventRow = {
          id: crypto.randomUUID(),
          alert_id: params[0],
          trip_id: params[1],
          employee_id: params[2],
          event_id: params[3],
          event_kind: 'interruption',
          tracking_source: params[4],
          cause: params[5],
          reason: params[6],
          occurred_at: params[7],
          latitude: params[8],
          longitude: params[9],
          accuracy_meters: params[10],
          created_at: new Date().toISOString(),
        };
        eventsTable.push(ev);
        return { rows: [ev], rowCount: 1 };
      }

      // Insert alert event (auto_resolved / recovery)
      if (s.startsWith('INSERT INTO public.field_tracking_alert_events') && !s.includes("'interruption'")) {
        const ev: AlertEventRow = {
          id: crypto.randomUUID(),
          alert_id: params[0],
          trip_id: params[1],
          employee_id: params[2],
          event_id: null,
          event_kind: params[3],
          tracking_source: params[4],
          cause: params[5],
          reason: params[6],
          occurred_at: params[7],
          latitude: params[8] ?? null,
          longitude: params[9] ?? null,
          accuracy_meters: params[10] ?? null,
          created_at: new Date().toISOString(),
        };
        eventsTable.push(ev);
        return { rows: [ev], rowCount: 1 };
      }

      // Auto-resolve candidate open alerts query
      if (s.startsWith('SELECT id, trip_id, employee_id, tracking_source, cause, issue_start_time, last_seen_at FROM public.field_tracking_alerts')) {
        const [empId, tId, src, causeFilter, recoveryAt] = params;
        const recoveryMs = Date.parse(recoveryAt);
        const matches = alertsTable.filter(
          (a) =>
            a.employee_id === empId &&
            a.status === 'Open' &&
            (a.trip_id === tId || a.trip_id === null) &&
            (a.tracking_source === src || a.tracking_source === 'unknown') &&
            (causeFilter === null || a.cause === causeFilter) &&
            Date.parse(a.last_seen_at || a.issue_start_time) <= recoveryMs
        );
        return { rows: matches.map((m) => ({ ...m })), rowCount: matches.length };
      }

      // Resolve alert by ID
      if (s.startsWith("UPDATE public.field_tracking_alerts SET status = 'Resolved'")) {
        const a = alertsTable.find((row) => row.id === params[0]);
        if (a) {
          a.status = 'Resolved';
          a.issue_end_time = params[1];
          a.duration_minutes = Math.max(0, Math.round((Date.parse(params[1]) - Date.parse(a.issue_start_time)) / 60000));
          a.resolved_reason = params[2];
          a.updated_at = new Date().toISOString();
        }
        return { rows: a ? [{ ...a }] : [], rowCount: a ? 1 : 0 };
      }

      // Get alert by ID (hydrated)
      if (s.includes('FROM public.field_tracking_alerts a') && s.includes('WHERE a.id = $1')) {
        const a = alertsTable.find((row) => row.id === params[0]);
        return {
          rows: a ? [{ ...a, employee_code: EMP_CODE, employee_name: 'Dhanasekar J', department: 'Field Operations' }] : [],
          rowCount: a ? 1 : 0,
        };
      }

      // Get all alerts list
      if (s.includes('FROM public.field_tracking_alerts a') && s.includes('ORDER BY')) {
        const list = alertsTable
          .filter((a) => (!params[0] ? true : a.status.toLowerCase() === String(params[0]).toLowerCase()))
          .map((a) => ({ ...a, employee_code: EMP_CODE, employee_name: 'Dhanasekar J', department: 'Field Operations' }))
          .sort((a, b) => {
            const ao = a.status === 'Open' ? 0 : 1;
            const bo = b.status === 'Open' ? 0 : 1;
            if (ao !== bo) return ao - bo;
            return Date.parse(b.last_seen_at) - Date.parse(a.last_seen_at);
          });
        return { rows: list, rowCount: list.length };
      }

      // Fetch events for single alert or batch
      if (s.startsWith('SELECT * FROM public.field_tracking_alert_events WHERE alert_id = $1')) {
        const list = eventsTable
          .filter((e) => e.alert_id === params[0])
          .sort((a, b) => Date.parse(a.occurred_at) - Date.parse(b.occurred_at));
        return { rows: list, rowCount: list.length };
      }
      if (s.startsWith('SELECT * FROM public.field_tracking_alert_events WHERE alert_id = ANY($1::uuid[])')) {
        const set = new Set<string>(params[0] || []);
        const list = eventsTable
          .filter((e) => set.has(e.alert_id))
          .sort((a, b) => Date.parse(a.occurred_at) - Date.parse(b.occurred_at));
        return { rows: list, rowCount: list.length };
      }

      // Last point lookup for gap alert
      if (s.startsWith('SELECT latitude, longitude FROM public.field_location_points')) {
        const valid = pointsTable
          .filter((p) => p.trip_id === params[0] && !p.is_rejected)
          .sort((a, b) => Date.parse(b.recorded_at) - Date.parse(a.recorded_at));
        return { rows: valid.slice(0, 1), rowCount: valid.length > 0 ? 1 : 0 };
      }

      // Location point insert
      if (s.startsWith('INSERT INTO public.field_location_points')) {
        const exists = pointsTable.some((p) => p.id === params[0]);
        if (exists) return { rows: [], rowCount: 0 };
        pointsTable.push({
          id: params[0],
          trip_id: params[1],
          assignment_id: params[2],
          employee_id: params[3],
          recorded_at: params[4],
          latitude: Number(params[5]),
          longitude: Number(params[6]),
          accuracy: Number(params[7]),
          speed: Number(params[8]),
          heading: params[9],
          altitude: params[10],
          battery_level: params[11],
          synced_offline: Boolean(params[12]),
          source: params[13],
          is_rejected: false,
          rejection_reason: null,
          distance_from_prev_meters: 0,
        });
        return { rows: [{ id: params[0] }], rowCount: 1 };
      }

      // Fetch all session points
      if (s.startsWith('SELECT * FROM public.field_location_points WHERE trip_id = $1')) {
        const list = pointsTable
          .filter((p) => p.trip_id === params[0])
          .sort((a, b) => Date.parse(a.recorded_at) - Date.parse(b.recorded_at));
        return { rows: list.map((p) => ({ ...p })), rowCount: list.length };
      }

      // Update point evaluation
      if (s.startsWith('UPDATE public.field_location_points SET is_rejected = $2')) {
        const pt = pointsTable.find((p) => p.id === params[0]);
        if (pt) {
          pt.is_rejected = Boolean(params[1]);
          pt.rejection_reason = params[2];
          pt.distance_from_prev_meters = Number(params[3] || 0);
        }
        return { rows: [], rowCount: pt ? 1 : 0 };
      }

      // Overview unique open alert count query
      if (s.includes('SELECT COUNT(DISTINCT ( employee_id') && s.includes('FROM public.field_tracking_alerts WHERE status')) {
        const unique = new Set(
          alertsTable
            .filter((a) => a.status === 'Open')
            .map((a) => `${a.employee_id}|${a.trip_id || ''}|${a.tracking_source}|${a.cause}`)
        );
        return { rows: [{ count: unique.size }], rowCount: 1 };
      }

      // Other overview counts
      if (s.includes('FROM public.field_trip_sessions') || s.includes('FROM public.field_duty_assignments')) {
        return { rows: [{ count: 1, total_km: tripRow.total_km }], rowCount: 1 };
      }

      return { rows: [], rowCount: 0 };
    };

    vi.spyOn(dbModule, 'hasDatabaseColumn').mockResolvedValue(true);
    vi.spyOn(dbModule, 'query').mockImplementation(runMockSql as any);
    vi.spyOn(dbModule, 'withTransaction').mockImplementation(async (cb: any) => {
      return cb({ query: runMockSql });
    });
    vi.spyOn(settingsRepository, 'getAttendanceConfig').mockResolvedValue({
      attendanceDayStartTime: '05:00',
      attendanceTimezone: 'Asia/Kolkata',
    } as any);
  });

  it('verifies end-to-end API flow: two permission-denied reports 7s apart -> 1 alert row with repeatCount=2, retry idempotency, tracker-specific auto-resolve, and new alert on recurrence', async () => {
    const empToken = makeToken('Employee', EMP_CODE, EMP_UUID);
    const hrToken = makeToken('HR Manager', 'VRM-001', '99999999-9999-4999-a999-999999999999');

    // 1. Report #1 at 06:29:01Z
    const r1 = await apiRequest('POST', `/api/v1/tracking/trips/${TRIP_ID}/gap`, empToken, {
      reason: "User denied permissions to access the device's location.",
      occurredAt: '2026-12-11T06:29:01.000Z',
      trackingSource: 'flutter_mobile',
      cause: 'permission_denied',
      eventId: 'gap-evt-1',
    });
    expect(r1.status).toBe(200);
    expect(r1.body.data.createdNewAlert).toBe(true);
    expect(r1.body.data.alert.repeatCount).toBe(1);

    // 2. Report #2 seven seconds later at 06:29:08Z during the same interruption
    const r2 = await apiRequest('POST', `/api/v1/tracking/trips/${TRIP_ID}/gap`, empToken, {
      reason: "User denied permissions to access the device's location.",
      occurredAt: '2026-12-11T06:29:08.000Z',
      trackingSource: 'flutter_mobile',
      cause: 'permission_denied',
      eventId: 'gap-evt-2',
    });
    expect(r2.status).toBe(200);
    expect(r2.body.data.createdNewAlert).toBe(false);
    expect(r2.body.data.deduplicatedRetry).toBe(false);
    expect(r2.body.data.alert.id).toBe(r1.body.data.alert.id);
    expect(r2.body.data.alert.repeatCount).toBe(2);
    expect(r2.body.data.alert.issueStartTime).toBe('2026-12-11T06:29:01.000Z');
    expect(r2.body.data.alert.lastSeenAt).toBe('2026-12-11T06:29:08.000Z');

    // 3. Upload retry of exact same eventId 'gap-evt-2' -> MUST NOT double count
    const r2Retry = await apiRequest('POST', `/api/v1/tracking/trips/${TRIP_ID}/gap`, empToken, {
      reason: "User denied permissions to access the device's location.",
      occurredAt: '2026-12-11T06:29:08.000Z',
      trackingSource: 'flutter_mobile',
      cause: 'permission_denied',
      eventId: 'gap-evt-2',
    });
    expect(r2Retry.status).toBe(200);
    expect(r2Retry.body.data.deduplicatedRetry).toBe(true);
    expect(r2Retry.body.data.alert.repeatCount).toBe(2);

    // 4. Verify GET /alerts returns ONE row with repeatCount = 2 and 2 preserved events,
    //    and GET /overview reports gpsIssues = 1
    const alertsRes1 = await apiRequest('GET', '/api/v1/tracking/alerts', hrToken);
    expect(alertsRes1.status).toBe(200);
    expect(alertsRes1.body.data.length).toBe(1);
    expect(alertsRes1.body.data[0].repeatCount).toBe(2);
    expect(alertsRes1.body.data[0].events.length).toBe(2);

    const ovRes1 = await apiRequest('GET', '/api/v1/tracking/overview', hrToken);
    expect(ovRes1.status).toBe(200);
    expect(ovRes1.body.data.gpsIssues).toBe(1);

    // 5. Point from a DIFFERENT tracker (browser_watch) MUST NOT resolve flutter_mobile's open alert
    const wrongFix = await apiRequest('POST', '/api/v1/tracking/points', empToken, [
      {
        id: 'pt-browser-1',
        tripId: TRIP_ID,
        employeeId: EMP_CODE,
        recordedAt: '2026-12-11T06:30:00.000Z',
        latitude: 13.0531,
        longitude: 80.1544,
        accuracy: 12,
        source: 'browser_watch',
      },
    ]);
    expect(wrongFix.status).toBe(200);
    expect(wrongFix.body.data.resolvedAlertsCount).toBe(0);

    // 6. Valid recovery fix from affected tracker (flutter_mobile) auto-resolves the open alert
    const recoveryFix = await apiRequest('POST', '/api/v1/tracking/points', empToken, [
      {
        id: 'pt-mobile-recover-1',
        tripId: TRIP_ID,
        employeeId: EMP_CODE,
        recordedAt: '2026-12-11T06:31:00.000Z',
        latitude: 13.0535,
        longitude: 80.1545,
        accuracy: 9,
        source: 'flutter_mobile',
      },
    ]);
    expect(recoveryFix.status).toBe(200);
    expect(recoveryFix.body.data.resolvedAlertsCount).toBe(1);
    expect(recoveryFix.body.data.resolvedAlertIds).toEqual([r1.body.data.alert.id]);

    const ovResAfterRecovery = await apiRequest('GET', '/api/v1/tracking/overview', hrToken);
    expect(ovResAfterRecovery.body.data.gpsIssues).toBe(0);

    // 7. Permission denied returns AFTER recovery -> opens a NEW alert row while keeping prior resolved row & events
    const r3 = await apiRequest('POST', `/api/v1/tracking/trips/${TRIP_ID}/gap`, empToken, {
      reason: "User denied permissions to access the device's location.",
      occurredAt: '2026-12-11T06:40:00.000Z',
      trackingSource: 'flutter_mobile',
      cause: 'permission_denied',
      eventId: 'gap-evt-3',
    });
    expect(r3.status).toBe(200);
    expect(r3.body.data.createdNewAlert).toBe(true);
    expect(r3.body.data.alert.id).not.toBe(r1.body.data.alert.id);
    expect(r3.body.data.alert.repeatCount).toBe(1);

    const alertsResFinal = await apiRequest('GET', '/api/v1/tracking/alerts', hrToken);
    expect(alertsResFinal.body.data.length).toBe(2);
    const openRow = alertsResFinal.body.data.find((a: any) => a.status === 'Open');
    const resolvedRow = alertsResFinal.body.data.find((a: any) => a.status === 'Resolved');
    expect(openRow.repeatCount).toBe(1);
    expect(resolvedRow.repeatCount).toBe(2);
    expect(resolvedRow.events.length).toBe(3); // 2 interruptions + 1 auto_resolved

    const ovResFinal = await apiRequest('GET', '/api/v1/tracking/overview', hrToken);
    expect(ovResFinal.body.data.gpsIssues).toBe(1);
  });
});
