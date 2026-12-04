-- 047_performance_indexes.sql
-- Idempotent performance indexes covering verified hot-path lookups across
-- attendance, field tracking, field allowance approvals, and notifications.

CREATE INDEX IF NOT EXISTS idx_attendance_records_shift_date
  ON public.attendance_records (shift_date);

CREATE INDEX IF NOT EXISTS idx_attendance_records_emp_date_desc
  ON public.attendance_records (employee_id, date DESC);

CREATE INDEX IF NOT EXISTS idx_field_trip_sessions_start_time_desc
  ON public.field_trip_sessions (trip_start_time DESC);

CREATE INDEX IF NOT EXISTS idx_field_duty_assignments_canonical_session
  ON public.field_duty_assignments (canonical_session_id)
  WHERE canonical_session_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_field_allowance_approvals_req_decided
  ON public.field_allowance_approvals (request_id, decided_at DESC);

CREATE INDEX IF NOT EXISTS idx_notifications_target_roles_gin
  ON public.notifications USING GIN (target_roles);
