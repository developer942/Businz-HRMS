import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { query } from '../config/database.js';
import {
  AlertType,
  GpsAlertCause,
  TrackingAlert,
  TrackingAlertEvent,
  TrackingSource,
} from '../types/tracking.js';

export const ZERO_UUID = '00000000-0000-0000-0000-000000000000';

const NON_LIVE_POINT_SOURCES = new Set([
  'face_punch_in',
  'face_punch_out',
  'punch_in',
  'punch_out',
  'start_point',
  'destination_arrival',
  'checkin',
  'check_in',
  'checkout',
  'check_out',
]);

/**
 * Normalizes a tracker source identifier into a canonical tracking_source token.
 * Keeps mobile vs browser trackers strictly distinct so one tracker never
 * suppresses or auto-resolves alerts belonging to another tracker.
 */
export function normalizeTrackingSource(
  rawSource?: string | null,
  reason?: string | null
): TrackingSource {
  const src = String(rawSource || '').trim().toLowerCase();
  if (
    src === 'flutter_mobile' ||
    src === 'mobile' ||
    src === 'android' ||
    src === 'ios' ||
    src === 'flutter' ||
    src === 'app'
  ) {
    return 'flutter_mobile';
  }
  if (
    src === 'browser_watch' ||
    src === 'browser' ||
    src === 'web' ||
    src === 'web_browser' ||
    src === 'pwa'
  ) {
    return 'browser_watch';
  }
  if (src && src !== 'unknown') {
    return src as TrackingSource;
  }

  // Fallback inference for legacy callers that did not send trackingSource explicitly
  const text = String(reason || '').toLowerCase();
  if (text.includes('browser') || text.includes('tab ')) {
    return 'browser_watch';
  }
  if (
    text.includes('user denied permissions to access the device') ||
    text.includes('location services are turned off on device') ||
    text.includes('flutter') ||
    text.includes('android') ||
    text.includes('ios')
  ) {
    return 'flutter_mobile';
  }
  return 'unknown';
}

/**
 * Returns true if a location point source represents a live tracker capable of
 * confirming GPS recovery (excludes static punch-in/punch-out markers).
 */
export function isLiveTrackerPointSource(rawSource?: string | null): boolean {
  const src = String(rawSource || '').trim().toLowerCase();
  if (!src) return false;
  return !NON_LIVE_POINT_SOURCES.has(src);
}

/**
 * Normalizes a GPS interruption cause + free-text reason into a canonical cause key
 * and display AlertType so repeated reports of the same problem always map to one row.
 */
export function normalizeAlertCause(
  rawCause?: string | null,
  reason?: string | null,
  fallbackAlertType?: string | null
): { cause: GpsAlertCause; alertType: AlertType } {
  const c = String(rawCause || '').trim().toLowerCase();
  if (c === 'permission_denied' || c === 'location_permission_denied') {
    return { cause: 'permission_denied', alertType: 'Location Permission Denied' };
  }
  if (c === 'gps_disabled' || c === 'location_service_disabled' || c === 'gps_off') {
    return { cause: 'gps_disabled', alertType: 'GPS Disabled' };
  }
  if (c === 'fix_timeout' || c === 'no_location_received' || c === 'timeout') {
    return { cause: 'fix_timeout', alertType: 'No Location Received' };
  }
  if (c === 'low_accuracy' || c === 'weak_signal') {
    return { cause: 'low_accuracy', alertType: 'Low Accuracy' };
  }
  if (c === 'background_paused' || c === 'tab_backgrounded') {
    return { cause: 'background_paused', alertType: 'Tracking Interrupted' };
  }

  const combined = `${reason || ''} ${fallbackAlertType || ''}`.toLowerCase();
  if (
    combined.includes('permission') ||
    combined.includes('denied') ||
    combined.includes('revoked') ||
    combined.includes('not authorized')
  ) {
    return { cause: 'permission_denied', alertType: 'Location Permission Denied' };
  }
  if (
    combined.includes('location service') ||
    combined.includes('gps disabled') ||
    combined.includes('gps off') ||
    combined.includes('gps is turned off') ||
    combined.includes('turned off') ||
    combined.includes('position_unavailable')
  ) {
    return { cause: 'gps_disabled', alertType: 'GPS Disabled' };
  }
  if (
    combined.includes('timeout') ||
    combined.includes('timed out') ||
    combined.includes('no location') ||
    combined.includes('no fix')
  ) {
    return { cause: 'fix_timeout', alertType: 'No Location Received' };
  }
  if (
    combined.includes('low accuracy') ||
    combined.includes('weak gps') ||
    combined.includes('weak signal') ||
    combined.includes('poor accuracy')
  ) {
    return { cause: 'low_accuracy', alertType: 'Low Accuracy' };
  }
  if (combined.includes('background')) {
    return { cause: 'background_paused', alertType: 'Tracking Interrupted' };
  }
  return { cause: 'signal_interrupted', alertType: 'Tracking Interrupted' };
}

/**
 * Canonical deduplication key for an open GPS alert:
 * (employeeId, tripId/session, trackingSource, cause).
 */
export function buildOpenAlertDedupKey(params: {
  employeeId: string;
  tripId?: string | null;
  assignmentId?: string | null;
  trackingSource?: string | null;
  cause?: string | null;
  alertType?: string | null;
}): string {
  const emp = String(params.employeeId || '').trim().toLowerCase();
  const session = String(params.tripId || params.assignmentId || ZERO_UUID).trim().toLowerCase();
  const src = normalizeTrackingSource(params.trackingSource);
  const { cause } = normalizeAlertCause(params.cause, null, params.alertType);
  return `${emp}|${session}|${src}|${cause}`;
}

/**
 * Counts unique open GPS alerts across an alert collection.
 */
export function countUniqueOpenAlerts(
  alerts: Array<{
    status?: string;
    employeeId: string;
    tripId?: string | null;
    assignmentId?: string | null;
    trackingSource?: string | null;
    cause?: string | null;
    alertType?: string | null;
  }>
): number {
  const seen = new Set<string>();
  for (const alt of alerts || []) {
    if (String(alt?.status || '').trim().toLowerCase() !== 'open') continue;
    seen.add(buildOpenAlertDedupKey(alt));
  }
  return seen.size;
}

/**
 * Checks whether a confirmed recovery signal from `recoverySource` at `recoveryTime`
 * is eligible to auto-resolve an open alert from `alertSource` whose last occurrence
 * was at `alertLastSeenAt`.
 *
 * Rules:
 * 1. Only the affected tracker (`alertSource === recoverySource`, or legacy `'unknown'`)
 *    can confirm recovery.
 * 2. The recovery capture timestamp MUST be >= the alert's `lastSeenAt` so delayed
 *    offline points captured *before* the interruption never falsely resolve a newer alert.
 */
export function canTrackerConfirmRecovery(params: {
  alertTrackingSource: string;
  recoveryTrackingSource: string;
  alertLastSeenAt: string;
  recoveryOccurredAt: string;
}): boolean {
  const aSrc = normalizeTrackingSource(params.alertTrackingSource);
  const rSrc = normalizeTrackingSource(params.recoveryTrackingSource);
  if (rSrc === 'unknown') return false;
  if (aSrc !== 'unknown' && aSrc !== rSrc) return false;

  const alertMs = Date.parse(params.alertLastSeenAt);
  const recoveryMs = Date.parse(params.recoveryOccurredAt);
  if (Number.isNaN(alertMs) || Number.isNaN(recoveryMs)) return false;
  return recoveryMs >= alertMs;
}

export interface InMemoryGapInput {
  employeeId: string;
  employeeName?: string;
  department?: string;
  tripId: string;
  assignmentId?: string;
  trackingSource?: string;
  cause?: string;
  reason: string;
  occurredAt: string;
  eventId?: string;
  lastKnownLocation?: string;
  lastKnownLat?: number;
  lastKnownLng?: number;
}

/**
 * Deterministic reference state machine mirroring the exact PostgreSQL transaction
 * semantics in `trackingRepository` for unit testing and cross-checking.
 */
export class GpsAlertStateMachine {
  public alerts: TrackingAlert[] = [];
  public events: TrackingAlertEvent[] = [];

  recordInterruption(input: InMemoryGapInput): {
    alert: TrackingAlert;
    event: TrackingAlertEvent;
    deduplicatedRetry: boolean;
    createdNewAlert: boolean;
  } {
    const trackingSource = normalizeTrackingSource(input.trackingSource, input.reason);
    const { cause, alertType } = normalizeAlertCause(input.cause, input.reason);
    const occurredMs = Date.parse(input.occurredAt);
    const occurredIso = Number.isNaN(occurredMs) ? new Date().toISOString() : new Date(occurredMs).toISOString();
    const cleanReason = String(input.reason || alertType).trim().slice(0, 300);

    // 1. Upload retry idempotency check (explicit eventId OR exact same timestamp + source + cause + reason)
    const duplicateEvent = this.events.find((e) => {
      if (e.employeeId !== input.employeeId || e.tripId !== input.tripId) return false;
      if (input.eventId && input.eventId.trim() !== '' && e.eventId === input.eventId.trim()) {
        return true;
      }
      if (!input.eventId || input.eventId.trim() === '') {
        const dt = Math.abs(Date.parse(e.occurredAt) - Date.parse(occurredIso));
        return (
          e.eventKind === 'interruption' &&
          e.trackingSource === trackingSource &&
          e.cause === cause &&
          dt <= 500 &&
          (e.reason || '') === cleanReason
        );
      }
      return false;
    });

    if (duplicateEvent) {
      const existingAlert = this.alerts.find((a) => a.id === duplicateEvent.alertId)!;
      return {
        alert: existingAlert,
        event: duplicateEvent,
        deduplicatedRetry: true,
        createdNewAlert: false,
      };
    }

    // 2. Find existing OPEN alert for (employeeId, tripId, trackingSource, cause)
    const dedupKey = buildOpenAlertDedupKey({
      employeeId: input.employeeId,
      tripId: input.tripId,
      trackingSource,
      cause,
    });
    const openAlert = this.alerts.find(
      (a) => a.status === 'Open' && buildOpenAlertDedupKey(a) === dedupKey
    );

    let alert: TrackingAlert;
    let createdNewAlert = false;

    if (openAlert) {
      const nextLastSeenMs = Math.max(
        Date.parse(openAlert.lastSeenAt || openAlert.issueStartTime),
        Date.parse(occurredIso)
      );
      const firstSeenMs = Math.min(Date.parse(openAlert.issueStartTime), Date.parse(occurredIso));
      openAlert.issueStartTime = new Date(firstSeenMs).toISOString();
      openAlert.lastSeenAt = new Date(nextLastSeenMs).toISOString();
      openAlert.repeatCount = (openAlert.repeatCount || 1) + 1;
      openAlert.causeMessage = cleanReason;
      openAlert.durationMinutes = Math.max(0, Math.round((nextLastSeenMs - firstSeenMs) / 60000));
      if (input.lastKnownLocation) openAlert.lastKnownLocation = input.lastKnownLocation;
      if (input.lastKnownLat !== undefined) openAlert.lastKnownLat = input.lastKnownLat;
      if (input.lastKnownLng !== undefined) openAlert.lastKnownLng = input.lastKnownLng;
      openAlert.updatedAt = new Date().toISOString();
      alert = openAlert;
    } else {
      createdNewAlert = true;
      alert = {
        id: crypto.randomUUID(),
        tripId: input.tripId,
        assignmentId: input.assignmentId,
        employeeId: input.employeeId,
        employeeName: input.employeeName || 'Staff',
        department: input.department || 'Operations',
        alertType,
        cause,
        causeMessage: cleanReason,
        trackingSource,
        issueStartTime: occurredIso,
        lastSeenAt: occurredIso,
        repeatCount: 1,
        durationMinutes: 0,
        lastKnownLocation: input.lastKnownLocation,
        lastKnownLat: input.lastKnownLat,
        lastKnownLng: input.lastKnownLng,
        status: 'Open',
        events: [],
        createdAt: occurredIso,
        updatedAt: occurredIso,
      };
      this.alerts.unshift(alert);
    }

    const evt: TrackingAlertEvent = {
      id: crypto.randomUUID(),
      alertId: alert.id,
      tripId: input.tripId,
      employeeId: input.employeeId,
      eventId: input.eventId?.trim() || undefined,
      eventKind: 'interruption',
      trackingSource,
      cause,
      reason: cleanReason,
      occurredAt: occurredIso,
      latitude: input.lastKnownLat,
      longitude: input.lastKnownLng,
      createdAt: occurredIso,
    };
    this.events.push(evt);
    alert.events = this.events
      .filter((e) => e.alertId === alert.id)
      .sort((a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt));

    return {
      alert,
      event: evt,
      deduplicatedRetry: false,
      createdNewAlert,
    };
  }

  confirmTrackerRecovery(params: {
    employeeId: string;
    tripId: string;
    trackingSource: string;
    occurredAt: string;
    cause?: string;
    reason?: string;
    latitude?: number;
    longitude?: number;
    accuracyMeters?: number;
  }): TrackingAlert[] {
    const recoverySource = normalizeTrackingSource(params.trackingSource);
    const resolved: TrackingAlert[] = [];

    for (const alert of this.alerts) {
      if (alert.status !== 'Open') continue;
      if (alert.employeeId !== params.employeeId || alert.tripId !== params.tripId) continue;
      if (params.cause) {
        const normalized = normalizeAlertCause(params.cause).cause;
        if (alert.cause !== normalized) continue;
      }
      if (
        !canTrackerConfirmRecovery({
          alertTrackingSource: alert.trackingSource || 'unknown',
          recoveryTrackingSource: recoverySource,
          alertLastSeenAt: alert.lastSeenAt || alert.issueStartTime,
          recoveryOccurredAt: params.occurredAt,
        })
      ) {
        continue;
      }

      const startMs = Date.parse(alert.issueStartTime);
      const endMs = Date.parse(params.occurredAt);
      alert.status = 'Resolved';
      alert.issueEndTime = new Date(endMs).toISOString();
      alert.durationMinutes = Math.max(0, Math.round((endMs - startMs) / 60000));
      alert.resolvedReason = params.reason || 'Auto-resolved on tracker recovery';
      alert.updatedAt = new Date().toISOString();

      const recoveryEvt: TrackingAlertEvent = {
        id: crypto.randomUUID(),
        alertId: alert.id,
        tripId: alert.tripId,
        employeeId: alert.employeeId,
        eventKind: 'auto_resolved',
        trackingSource: recoverySource,
        cause: alert.cause || 'signal_interrupted',
        reason: alert.resolvedReason,
        occurredAt: alert.issueEndTime,
        latitude: params.latitude,
        longitude: params.longitude,
        accuracyMeters: params.accuracyMeters,
        createdAt: alert.issueEndTime,
      };
      this.events.push(recoveryEvt);
      alert.events = this.events
        .filter((e) => e.alertId === alert.id)
        .sort((a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt));

      resolved.push(alert);
    }

    return resolved;
  }

  getUniqueOpenAlertCount(): number {
    return countUniqueOpenAlerts(this.alerts);
  }
}

let alertSchemaEnsurePromise: Promise<boolean> | null = null;
let alertSchemaReady = false;

const GPS_ALERT_MIGRATION_048_SQL = `
ALTER TABLE public.field_tracking_alerts
  ADD COLUMN IF NOT EXISTS trip_id UUID REFERENCES public.field_trip_sessions(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS tracking_source TEXT NOT NULL DEFAULT 'unknown',
  ADD COLUMN IF NOT EXISTS cause TEXT NOT NULL DEFAULT 'signal_interrupted',
  ADD COLUMN IF NOT EXISTS cause_message TEXT,
  ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS repeat_count INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS resolved_reason TEXT;

CREATE TABLE IF NOT EXISTS public.field_tracking_alert_events (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  alert_id        UUID NOT NULL REFERENCES public.field_tracking_alerts(id) ON DELETE CASCADE,
  trip_id         UUID REFERENCES public.field_trip_sessions(id) ON DELETE CASCADE,
  employee_id     UUID NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  event_id        TEXT,
  event_kind      TEXT NOT NULL DEFAULT 'interruption',
  tracking_source TEXT NOT NULL DEFAULT 'unknown',
  cause           TEXT NOT NULL DEFAULT 'signal_interrupted',
  reason          TEXT,
  occurred_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  latitude        DOUBLE PRECISION,
  longitude       DOUBLE PRECISION,
  accuracy_meters DOUBLE PRECISION,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_field_tracking_alert_events_alert_id
  ON public.field_tracking_alert_events (alert_id, occurred_at ASC);

CREATE INDEX IF NOT EXISTS idx_field_tracking_alert_events_trip_emp
  ON public.field_tracking_alert_events (employee_id, trip_id, occurred_at DESC);

UPDATE public.field_tracking_alerts a
SET
  last_seen_at = COALESCE(a.last_seen_at, a.issue_start_time, a.created_at, NOW()),
  repeat_count = GREATEST(COALESCE(a.repeat_count, 1), 1),
  cause_message = COALESCE(NULLIF(a.cause_message, ''), a.last_known_location, a.alert_type),
  cause = CASE
    WHEN LOWER(COALESCE(a.cause, '')) NOT IN ('', 'signal_interrupted') THEN LOWER(a.cause)
    WHEN LOWER(COALESCE(a.alert_type, '') || ' ' || COALESCE(a.cause_message, '') || ' ' || COALESCE(a.last_known_location, '')) ~ '(permission|denied|revoked|not authorized)' THEN 'permission_denied'
    WHEN LOWER(COALESCE(a.alert_type, '') || ' ' || COALESCE(a.cause_message, '') || ' ' || COALESCE(a.last_known_location, '')) ~ '(location service|gps disabled|gps off|turned off|position_unavailable)' THEN 'gps_disabled'
    WHEN LOWER(COALESCE(a.alert_type, '') || ' ' || COALESCE(a.cause_message, '') || ' ' || COALESCE(a.last_known_location, '')) ~ '(timeout|timed out|no location|no fix)' THEN 'fix_timeout'
    WHEN LOWER(COALESCE(a.alert_type, '') || ' ' || COALESCE(a.cause_message, '') || ' ' || COALESCE(a.last_known_location, '')) ~ '(low accuracy|weak gps|weak signal|poor accuracy)' THEN 'low_accuracy'
    WHEN LOWER(COALESCE(a.alert_type, '') || ' ' || COALESCE(a.cause_message, '') || ' ' || COALESCE(a.last_known_location, '')) ~ '(background|inactive in background)' THEN 'background_paused'
    ELSE 'signal_interrupted'
  END,
  tracking_source = CASE
    WHEN LOWER(COALESCE(a.tracking_source, '')) NOT IN ('', 'unknown') THEN LOWER(a.tracking_source)
    WHEN LOWER(COALESCE(a.cause_message, '') || ' ' || COALESCE(a.last_known_location, '')) ~ '(browser|tab)' THEN 'browser_watch'
    WHEN LOWER(COALESCE(a.cause_message, '') || ' ' || COALESCE(a.last_known_location, '')) ~ '(user denied permissions to access the device|location services are turned off on device|flutter|android|ios)' THEN 'flutter_mobile'
    ELSE 'unknown'
  END
WHERE a.cause_message IS NULL
   OR a.last_seen_at IS NULL
   OR a.tracking_source = 'unknown'
   OR a.cause = 'signal_interrupted';

ALTER TABLE public.field_tracking_alerts
  ALTER COLUMN last_seen_at SET DEFAULT NOW(),
  ALTER COLUMN last_seen_at SET NOT NULL;

UPDATE public.field_tracking_alerts
SET alert_type = CASE cause
  WHEN 'permission_denied' THEN 'Location Permission Denied'
  WHEN 'gps_disabled' THEN 'GPS Disabled'
  WHEN 'fix_timeout' THEN 'No Location Received'
  WHEN 'low_accuracy' THEN 'Low Accuracy'
  ELSE 'Tracking Interrupted'
END
WHERE alert_type = 'Tracking Interrupted'
  AND cause IN ('permission_denied', 'gps_disabled', 'fix_timeout', 'low_accuracy');

UPDATE public.field_tracking_alerts a
SET trip_id = matched.trip_id
FROM (
  SELECT DISTINCT ON (a2.id)
    a2.id AS alert_id,
    t.id AS trip_id
  FROM public.field_tracking_alerts a2
  JOIN public.field_trip_sessions t
    ON t.employee_id = a2.employee_id
   AND (
     (a2.assignment_id IS NOT NULL AND t.assignment_id = a2.assignment_id)
     OR (
       t.trip_start_time <= a2.issue_start_time + INTERVAL '5 minutes'
       AND COALESCE(t.trip_end_time, NOW() + INTERVAL '1 day') >= a2.issue_start_time - INTERVAL '5 minutes'
     )
   )
  WHERE a2.trip_id IS NULL
  ORDER BY a2.id, t.trip_start_time DESC
) matched
WHERE a.id = matched.alert_id
  AND a.trip_id IS NULL;

INSERT INTO public.field_tracking_alert_events (
  alert_id, trip_id, employee_id, event_id, event_kind, tracking_source, cause, reason, occurred_at, latitude, longitude
)
SELECT
  a.id,
  a.trip_id,
  a.employee_id,
  'legacy-alert-' || a.id::text,
  'interruption',
  a.tracking_source,
  a.cause,
  COALESCE(a.cause_message, a.last_known_location, a.alert_type),
  COALESCE(a.issue_start_time, a.created_at, NOW()),
  a.last_known_lat,
  a.last_known_lng
FROM public.field_tracking_alerts a
WHERE NOT EXISTS (
  SELECT 1 FROM public.field_tracking_alert_events e
  WHERE e.alert_id = a.id
);

WITH ranked AS (
  SELECT
    id,
    FIRST_VALUE(id) OVER (
      PARTITION BY employee_id, COALESCE(trip_id, '00000000-0000-0000-0000-000000000000'::uuid), tracking_source, cause
      ORDER BY issue_start_time ASC, created_at ASC, id ASC
    ) AS keep_id,
    ROW_NUMBER() OVER (
      PARTITION BY employee_id, COALESCE(trip_id, '00000000-0000-0000-0000-000000000000'::uuid), tracking_source, cause
      ORDER BY issue_start_time ASC, created_at ASC, id ASC
    ) AS rn
  FROM public.field_tracking_alerts
  WHERE status = 'Open'
)
UPDATE public.field_tracking_alert_events e
SET alert_id = r.keep_id
FROM ranked r
WHERE e.alert_id = r.id
  AND r.rn > 1;

WITH ranked AS (
  SELECT
    id,
    issue_start_time,
    last_seen_at,
    repeat_count,
    FIRST_VALUE(id) OVER (
      PARTITION BY employee_id, COALESCE(trip_id, '00000000-0000-0000-0000-000000000000'::uuid), tracking_source, cause
      ORDER BY issue_start_time ASC, created_at ASC, id ASC
    ) AS keep_id
  FROM public.field_tracking_alerts
  WHERE status = 'Open'
),
agg AS (
  SELECT
    keep_id,
    MIN(issue_start_time) AS first_seen,
    MAX(GREATEST(last_seen_at, issue_start_time)) AS latest_seen,
    SUM(GREATEST(repeat_count, 1))::int AS total_repeats
  FROM ranked
  GROUP BY keep_id
  HAVING COUNT(*) > 1
)
UPDATE public.field_tracking_alerts a
SET
  issue_start_time = agg.first_seen,
  last_seen_at = agg.latest_seen,
  repeat_count = agg.total_repeats,
  duration_minutes = GREATEST(0, ROUND(EXTRACT(EPOCH FROM (agg.latest_seen - agg.first_seen)) / 60.0)::int),
  updated_at = NOW()
FROM agg
WHERE a.id = agg.keep_id;

WITH ranked AS (
  SELECT
    id,
    ROW_NUMBER() OVER (
      PARTITION BY employee_id, COALESCE(trip_id, '00000000-0000-0000-0000-000000000000'::uuid), tracking_source, cause
      ORDER BY issue_start_time ASC, created_at ASC, id ASC
    ) AS rn
  FROM public.field_tracking_alerts
  WHERE status = 'Open'
)
DELETE FROM public.field_tracking_alerts a
USING ranked r
WHERE a.id = r.id
  AND r.rn > 1;

CREATE UNIQUE INDEX IF NOT EXISTS uq_field_tracking_alerts_open_dedup
  ON public.field_tracking_alerts (
    employee_id,
    COALESCE(trip_id, '00000000-0000-0000-0000-000000000000'::uuid),
    tracking_source,
    cause
  )
  WHERE status = 'Open';

CREATE UNIQUE INDEX IF NOT EXISTS uq_field_tracking_alert_events_idempotency
  ON public.field_tracking_alert_events (
    employee_id,
    COALESCE(trip_id, '00000000-0000-0000-0000-000000000000'::uuid),
    event_id
  )
  WHERE event_id IS NOT NULL AND event_id <> '';

CREATE INDEX IF NOT EXISTS idx_field_tracking_alerts_open_lookup
  ON public.field_tracking_alerts (status, last_seen_at DESC);
`;

/**
 * Idempotently applies Migration 048 (columns, field_tracking_alert_events table,
 * duplicate consolidation preserving event history, and unique partial indexes).
 */
export async function ensureGpsAlertSchemaAndConsolidate(): Promise<boolean> {
  if (alertSchemaReady) return true;
  if (alertSchemaEnsurePromise) return alertSchemaEnsurePromise;

  alertSchemaEnsurePromise = (async () => {
    try {
      const candidates = [
        path.resolve(process.cwd(), 'migrations', '048_deduplicate_gps_alerts_and_event_history.sql'),
        path.resolve(process.cwd(), 'backend', 'migrations', '048_deduplicate_gps_alerts_and_event_history.sql'),
      ];
      const sqlFile = candidates.find((p) => fs.existsSync(p));
      const sql = sqlFile ? fs.readFileSync(sqlFile, 'utf8') : GPS_ALERT_MIGRATION_048_SQL;
      await query(sql);
      alertSchemaReady = true;
      return true;
    } catch (err) {
      if (process.env.NODE_ENV !== 'test' && process.env.VITEST !== 'true') {
        console.warn('[GpsAlertEngine] Schema ensure notice:', err instanceof Error ? err.message : err);
      }
      alertSchemaEnsurePromise = null;
      return false;
    }
  })();

  return alertSchemaEnsurePromise;
}
