-- ============================================================================
-- Migration 048: Deduplicated GPS Alerts & Preserved Event History
--
-- Guarantees:
-- 1. Strictly ONE open alert per (employee_id, trip_id, tracking_source, cause).
-- 2. Continuing issues update last_seen_at & repeat_count on the same open row.
-- 3. Upload retries are deduplicated by event_id without double counting.
-- 4. Full immutable event timeline is preserved in field_tracking_alert_events.
-- 5. Consolidates any pre-existing duplicate open alerts while preserving all events.
-- ============================================================================

ALTER TABLE public.field_tracking_alerts
  ADD COLUMN IF NOT EXISTS trip_id UUID REFERENCES public.field_trip_sessions(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS tracking_source TEXT NOT NULL DEFAULT 'unknown',
  ADD COLUMN IF NOT EXISTS cause TEXT NOT NULL DEFAULT 'signal_interrupted',
  ADD COLUMN IF NOT EXISTS cause_message TEXT,
  ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS repeat_count INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS resolved_reason TEXT;

-- Create immutable event history table preserving every interruption & resolution
CREATE TABLE IF NOT EXISTS public.field_tracking_alert_events (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  alert_id        UUID NOT NULL REFERENCES public.field_tracking_alerts(id) ON DELETE CASCADE,
  trip_id         UUID REFERENCES public.field_trip_sessions(id) ON DELETE CASCADE,
  employee_id     UUID NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  event_id        TEXT,
  event_kind      TEXT NOT NULL DEFAULT 'interruption', -- 'interruption' | 'auto_resolved' | 'manual_resolved' | 'session_closed'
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

-- 1. Backfill last_seen_at, cause_message, cause, alert_type, tracking_source, and trip_id on legacy rows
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

-- Normalize alert_type to match canonical cause where legacy rows used generic 'Tracking Interrupted'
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

-- Backfill trip_id on legacy alert rows by matching the employee's trip session active at issue_start_time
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

-- 2. Seed missing initial event history rows for every existing alert BEFORE consolidating duplicates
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

-- 3a. Repoint all child event rows from duplicate OPEN alerts onto the canonical kept row FIRST
--     (separate sequential statement guarantees ON DELETE CASCADE never removes preserved events)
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

-- 3b. Aggregate first-seen, last-seen, and total repeat_count onto the canonical kept row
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

-- 3c. Delete duplicate OPEN alert rows now that all events and repeat counts are consolidated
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

-- 4. Enforce strictly ONE open alert per (employee, duty session, tracking source, cause)
CREATE UNIQUE INDEX IF NOT EXISTS uq_field_tracking_alerts_open_dedup
  ON public.field_tracking_alerts (
    employee_id,
    COALESCE(trip_id, '00000000-0000-0000-0000-000000000000'::uuid),
    tracking_source,
    cause
  )
  WHERE status = 'Open';

-- 5. Enforce idempotent upload retries by event_id
CREATE UNIQUE INDEX IF NOT EXISTS uq_field_tracking_alert_events_idempotency
  ON public.field_tracking_alert_events (
    employee_id,
    COALESCE(trip_id, '00000000-0000-0000-0000-000000000000'::uuid),
    event_id
  )
  WHERE event_id IS NOT NULL AND event_id <> '';

CREATE INDEX IF NOT EXISTS idx_field_tracking_alerts_open_lookup
  ON public.field_tracking_alerts (status, last_seen_at DESC);
