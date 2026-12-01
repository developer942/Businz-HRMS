-- Migration 042: Flexible & Tracking Field Attendance Permanent Fix
-- BUSINZ Enterprise HRMS
-- Strictly additive & idempotent:
--   * Preserves all historical attendance records, timestamps, and tracking sessions.
--   * Adds dedicated Punch In / Punch Out GPS coordinates, addresses, accuracy, device capture timestamps,
--     attendance method snapshot, and atomic tracking_session_id FK on public.attendance_records.
--   * Adds tracking gap counters on public.field_trip_sessions for truthful GPS interruption reporting.
--   * Normalizes legacy employees.attendance_method values cleanly without modifying unrelated employee fields.

BEGIN;

-- 1. Ensure schema_migrations exists
CREATE TABLE IF NOT EXISTS public.schema_migrations (
  version TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  applied_by TEXT NOT NULL DEFAULT current_user
);

-- 2. Ensure public.employees.attendance_method & index exist and backfill blanks safely
ALTER TABLE public.employees
  ADD COLUMN IF NOT EXISTS attendance_method TEXT NOT NULL DEFAULT 'Face Attendance',
  ADD COLUMN IF NOT EXISTS gps_allowed BOOLEAN NOT NULL DEFAULT TRUE;

CREATE INDEX IF NOT EXISTS idx_employees_attendance_method
  ON public.employees (attendance_method);

-- Backfill NULL/blank attendance_method from profile_data only when column is empty
UPDATE public.employees
SET attendance_method = CASE
  WHEN LOWER(TRIM(COALESCE(profile_data->>'attendanceMethod', ''))) IN ('tracking field', 'tracking_field', 'tracking field (new)', 'permanent field') THEN 'Tracking Field'
  WHEN LOWER(TRIM(COALESCE(profile_data->>'attendanceMethod', ''))) IN ('flexible', 'daily field work') THEN 'Flexible'
  WHEN LOWER(TRIM(COALESCE(profile_data->>'attendanceMethod', ''))) IN ('biometric', 'biometric fingerprint', 'biometric device', 'biometric_fingerprint') THEN 'Biometric Fingerprint'
  WHEN LOWER(TRIM(COALESCE(profile_data->>'attendanceMethod', ''))) = 'exempt' THEN 'Exempt'
  ELSE 'Face Attendance'
END
WHERE attendance_method IS NULL OR TRIM(attendance_method) = '';

-- 3. Add dedicated Punch In / Punch Out location, accuracy, method snapshot & tracking session link on attendance_records
ALTER TABLE public.attendance_records
  ADD COLUMN IF NOT EXISTS attendance_method_used TEXT,
  ADD COLUMN IF NOT EXISTS check_in_lat DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS check_in_lng DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS check_in_address TEXT,
  ADD COLUMN IF NOT EXISTS check_in_accuracy DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS check_in_device_time TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS check_out_lat DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS check_out_lng DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS check_out_address TEXT,
  ADD COLUMN IF NOT EXISTS check_out_accuracy DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS check_out_device_time TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS tracking_session_id UUID REFERENCES public.field_trip_sessions(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_attendance_records_tracking_session
  ON public.attendance_records (tracking_session_id)
  WHERE tracking_session_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_attendance_records_method_used
  ON public.attendance_records (attendance_method_used)
  WHERE attendance_method_used IS NOT NULL;

-- 4. Ensure field_trip_sessions, field_location_points & field_duty_assignments support
--    standalone Tracking Field sessions (nullable assignment_id) and all GPS/gap columns idempotently
ALTER TABLE public.field_trip_sessions
  ALTER COLUMN assignment_id DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS attendance_record_id UUID REFERENCES public.attendance_records(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS raw_points_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS accepted_points_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS rejected_points_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS recorded_distance_meters NUMERIC(12, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS road_matched_distance_meters NUMERIC(12, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS unverified_distance_meters NUMERIC(12, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS gps_quality TEXT DEFAULT 'Partial GPS Data',
  ADD COLUMN IF NOT EXISTS child_visits_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS notes TEXT,
  ADD COLUMN IF NOT EXISTS check_in_time TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS check_out_time TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS tracking_gaps_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_gap_reason TEXT;

ALTER TABLE public.field_location_points
  ALTER COLUMN assignment_id DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS heading DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS distance_from_prev_meters DOUBLE PRECISION NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS is_rejected BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS rejection_reason TEXT,
  ADD COLUMN IF NOT EXISTS source TEXT DEFAULT 'gps';

ALTER TABLE public.field_duty_assignments
  ADD COLUMN IF NOT EXISTS canonical_session_id UUID REFERENCES public.field_trip_sessions(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS attendance_record_id UUID REFERENCES public.attendance_records(id) ON DELETE SET NULL;

-- Ensure single active tracking session per employee invariant exists
CREATE UNIQUE INDEX IF NOT EXISTS uq_active_trip_per_employee
  ON public.field_trip_sessions (employee_id)
  WHERE status = 'Active';

-- 5. Non-destructive backfill of check_in_address / check_out_address & tracking_session_id for existing rows
--    Safely handles both pure JSON notes and hybrid "{...} | Correction (...)" notes without JSON parse failure.
CREATE OR REPLACE FUNCTION pg_temp.safe_jsonb_field(raw_txt TEXT, key_name TEXT) RETURNS TEXT AS $$
DECLARE
  candidate TEXT;
BEGIN
  IF raw_txt IS NULL THEN
    RETURN NULL;
  END IF;
  candidate := TRIM(split_part(raw_txt, ' | ', 1));
  IF LEFT(candidate, 1) <> '{' THEN
    RETURN NULL;
  END IF;
  RETURN NULLIF(TRIM(candidate::jsonb->>key_name), '');
EXCEPTION WHEN OTHERS THEN
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

UPDATE public.attendance_records ar
SET check_in_address = COALESCE(
      NULLIF(TRIM(ar.check_in_address), ''),
      pg_temp.safe_jsonb_field(ar.notes, 'checkInLocation'),
      NULLIF(TRIM(ar.location_address), '')
    ),
    check_out_address = COALESCE(
      NULLIF(TRIM(ar.check_out_address), ''),
      CASE
        WHEN ar.check_out IS NOT NULL
          THEN pg_temp.safe_jsonb_field(ar.notes, 'checkOutLocation')
        ELSE NULL
      END
    )
WHERE (ar.check_in IS NOT NULL AND ar.check_in_address IS NULL)
   OR (ar.check_out IS NOT NULL AND ar.check_out_address IS NULL);

UPDATE public.attendance_records ar
SET tracking_session_id = ts.id
FROM public.field_trip_sessions ts
WHERE ts.attendance_record_id = ar.id
  AND ar.tracking_session_id IS NULL;

-- Record migration version
INSERT INTO public.schema_migrations (version, name)
VALUES ('042', '042_flexible_and_tracking_field_attendance')
ON CONFLICT (version) DO NOTHING;

COMMIT;
