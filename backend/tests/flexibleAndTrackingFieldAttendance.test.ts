import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import jwt from 'jsonwebtoken';
import { env } from '../src/config/env.js';
import { app } from '../src/app.js';
import * as dbModule from '../src/config/database.js';
import { employeeRepository } from '../src/repositories/employeeRepository.js';
import { settingsRepository } from '../src/repositories/settingsRepository.js';
import { shiftRepository } from '../src/repositories/shiftRepository.js';
import { auditRepository } from '../src/repositories/auditRepository.js';
import { resetProfileSyncSchemaCache } from '../src/services/employeeProfileSyncService.js';
import { memoryCache } from '../src/services/cacheService.js';

const OFFICE_LAT = 13.151968;
const OFFICE_LNG = 80.208605;
const OFFICE_RADIUS = 300;
// ~1,417 meters away from office (reproduces exact reported production bug)
const FAR_LAT = 13.16471;
const FAR_LNG = 80.208605;
// Second distinct location ~2.4 km further north for Punch Out
const FAR_OUT_LAT = 13.1863;
const FAR_OUT_LNG = 80.208605;

const SAMPLE_PHOTO_IN = `data:image/jpeg;base64,${'A'.repeat(120)}`;
const SAMPLE_PHOTO_OUT = `data:image/jpeg;base64,${'B'.repeat(120)}`;

const makeToken = (payload: {
  id: string;
  email: string;
  role: string;
  employeeId: string;
  name: string;
}) =>
  jwt.sign({ ...payload, company_id: 'company-a' }, env.JWT_SECRET, {
    expiresIn: '1h',
  });

async function apiRequest(
  method: string,
  reqPath: string,
  token: string,
  body?: unknown
) {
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

interface SimDb {
  employees: Record<string, any>[];
  attendanceRecords: Record<string, any>[];
  punchEvents: Record<string, any>[];
  trips: Record<string, any>[];
  locationPoints: Record<string, any>[];
  distanceSegments: Record<string, any>[];
  assignments: Record<string, any>[];
  alerts: Record<string, any>[];
  auditLogs: Record<string, any>[];
}

describe('BUSINZ HRMS — Flexible & Tracking Field Attendance End-to-End API Suite (Tests 1–11)', () => {
  let db: SimDb;
  let seq = 1;
  const nextUuid = () =>
    `aaaa0000-0000-4000-8000-${String(seq++).padStart(12, '0')}`;

  const hrToken = makeToken({
    id: '11111111-1111-4111-8111-111111111001',
    email: 'hr@businz.com',
    role: 'HR Manager',
    employeeId: 'VRM-002',
    name: 'HR Manager',
  });
  const faceEmpToken = makeToken({
    id: '22222222-2222-4222-8222-222222222001',
    email: 'office@businz.com',
    role: 'Employee',
    employeeId: 'VRM-010',
    name: 'Office Staff',
  });
  const flexEmpToken = makeToken({
    id: '22222222-2222-4222-8222-222222222002',
    email: 'flex@businz.com',
    role: 'Employee',
    employeeId: 'VRM-011',
    name: 'Flexible Worker',
  });
  const trackEmpToken = makeToken({
    id: '22222222-2222-4222-8222-222222222003',
    email: 'field@businz.com',
    role: 'Employee',
    employeeId: 'VRM-008',
    name: 'Field Executive',
  });

  function createSqlExecutor(state: SimDb) {
    return async (rawSql: string, params: any[] = []) => {
      const sql = rawSql.replace(/\s+/g, ' ').trim();

      if (
        sql.startsWith('BEGIN') ||
        sql.startsWith('COMMIT') ||
        sql.startsWith('ROLLBACK') ||
        sql.startsWith('SAVEPOINT') ||
        sql.startsWith('RELEASE SAVEPOINT') ||
        sql.startsWith('SELECT pg_advisory_xact_lock')
      ) {
        return { rows: [], rowCount: 0 };
      }

      if (sql.includes('information_schema.columns')) {
        return { rows: [{ exists: true }], rowCount: 1 };
      }

      if (sql.includes('FROM public.company_settings')) {
        return { rows: [], rowCount: 0 };
      }

      if (sql.includes('FROM public.leave_requests')) {
        return { rows: [], rowCount: 0 };
      }

      // Employee lookups (handles both `FROM public.employees` and `FROM employees`)
      if (/\bFROM\s+(?:public\.)?employees\b/i.test(sql) && !sql.startsWith('UPDATE') && !sql.includes('FROM public.attendance_records') && !sql.includes('FROM public.field_trip_sessions')) {
        const key = String(params[0] || '').trim().toLowerCase();
        const found = state.employees.filter(
          (e) =>
            !key ||
            e.employee_id.toLowerCase() === key ||
            e.id.toLowerCase() === key ||
            e.email.toLowerCase() === key
        );
        return { rows: found.map((e) => ({ ...e })), rowCount: found.length };
      }

      // Employee update (HR method update)
      if (sql.startsWith('UPDATE public.employees SET')) {
        const idMatch = sql.match(/WHERE\s+(?:e\.)?id\s*=\s*\$(\d+)/i);
        const idTarget = String(
          idMatch ? params[Number(idMatch[1]) - 1] : params[params.length - 1] || ''
        ).toLowerCase();
        const emp = state.employees.find(
          (e) => e.id.toLowerCase() === idTarget || e.employee_id.toLowerCase() === idTarget
        );
        if (!emp) return { rows: [], rowCount: 0 };
        // Parse `col = $N` assignments safely
        const setPart = sql.slice(sql.indexOf('SET ') + 4, sql.indexOf(' WHERE '));
        for (const seg of setPart.split(',')) {
          const m = seg.trim().match(/^([a-z0-9_]+)\s*=\s*\$(\d+)/i);
          if (m) {
            const col = m[1];
            const val = params[Number(m[2]) - 1];
            emp[col] = col === 'profile_data' && typeof val === 'string' ? JSON.parse(val) : val;
          }
        }
        emp.row_version = Number(emp.row_version || 1) + 1;
        return { rows: [{ ...emp }], rowCount: 1 };
      }

      // Idempotency lookup/insert
      if (sql.includes('attendance_punch_events')) {
        if (sql.startsWith('SELECT')) {
          const match = state.punchEvents.find((p) => p.idempotency_key === params[0]);
          return { rows: match ? [match] : [], rowCount: match ? 1 : 0 };
        }
        state.punchEvents.push({
          idempotency_key: params[0],
          employee_id: params[1],
          attendance_record_id: params[2],
          punch_type: params[3],
        });
        return { rows: [], rowCount: 1 };
      }

      // Attendance record INSERT
      if (sql.startsWith('INSERT INTO public.attendance_records')) {
        const rec = {
          id: nextUuid(),
          employee_id: params[0],
          date: params[1],
          shift_id: params[2],
          shift_date: params[1],
          check_in: params[3],
          check_out: null,
          working_hours: 0,
          status: params[4],
          late_status: params[5],
          late_duration_minutes: params[6],
          method: params[7],
          in_geofence: params[8],
          face_verified: true,
          location_lat: params[9],
          location_lng: params[10],
          location_address: params[11],
          check_in_photo: params[12],
          check_out_photo: null,
          notes: params[13],
          attendance_method_used: null,
          check_in_lat: null,
          check_in_lng: null,
          check_in_address: null,
          check_out_lat: null,
          check_out_lng: null,
          check_out_address: null,
          tracking_session_id: null,
          created_at: params[3],
          updated_at: params[3],
        };
        state.attendanceRecords.push(rec);
        return { rows: [{ ...rec }], rowCount: 1 };
      }

      // Attendance record UPDATE
      if (sql.startsWith('UPDATE public.attendance_records SET')) {
        const rec = state.attendanceRecords.find((r) => r.id === params[0]);
        if (!rec) return { rows: [], rowCount: 0 };
        if (sql.includes('SET attendance_method_used = $2') && sql.includes('check_in_lat')) {
          rec.attendance_method_used = params[1];
          rec.check_in_lat = params[2] ?? rec.check_in_lat;
          rec.check_in_lng = params[3] ?? rec.check_in_lng;
          rec.check_in_address = params[4] ?? rec.check_in_address;
          rec.check_in_accuracy = params[5] ?? rec.check_in_accuracy;
          rec.check_in_device_time = params[6] ?? rec.check_in_device_time;
        } else if (sql.includes('check_out_lat')) {
          rec.attendance_method_used = rec.attendance_method_used || params[1];
          rec.check_out_lat = params[2] ?? rec.check_out_lat;
          rec.check_out_lng = params[3] ?? rec.check_out_lng;
          rec.check_out_address = params[4] ?? rec.check_out_address;
          rec.check_out_accuracy = params[5] ?? rec.check_out_accuracy;
          rec.check_out_device_time = params[6] ?? rec.check_out_device_time;
        } else if (sql.includes('SET tracking_session_id = $2')) {
          rec.tracking_session_id = params[1];
        } else if (sql.includes('SET check_out = $2')) {
          rec.check_out = params[1];
          rec.working_hours = params[2];
          rec.check_out_photo = params[3];
          rec.early_checkout_minutes = params[4];
          rec.calculated_ot_hours = params[5];
          rec.location_lat = params[6] ?? rec.location_lat;
          rec.location_lng = params[7] ?? rec.location_lng;
          rec.location_address = params[8] ?? rec.location_address;
          rec.notes = params[9] ?? rec.notes;
        }
        return { rows: [{ ...rec }], rowCount: 1 };
      }

      // Attendance record SELECTs
      if (sql.includes('FROM public.attendance_records')) {
        if (sql.includes('COUNT(*)')) {
          return { rows: [{ count: '0' }], rowCount: 1 };
        }
        if (sql.includes('check_in IS NOT NULL AND check_out IS NULL')) {
          const empUuid = params[0];
          const activeRows = state.attendanceRecords.filter(
            (r) => r.employee_id === empUuid && r.check_in && !r.check_out
          );
          return { rows: activeRows, rowCount: activeRows.length };
        }
        if (sql.includes('LEFT JOIN LATERAL')) {
          let rows = state.attendanceRecords.slice();
          if (params.length > 0) {
            const p0 = String(params[0]).toLowerCase();
            rows = rows.filter((r) => {
              const emp = state.employees.find((e) => e.id === r.employee_id);
              return (
                r.date === params[0] ||
                r.employee_id.toLowerCase() === p0 ||
                (emp && emp.employee_id.toLowerCase() === p0)
              );
            });
          }
          const enriched = rows.map((r) => {
            const emp = state.employees.find((e) => e.id === r.employee_id);
            const trip = state.trips.find(
              (t) => t.id === r.tracking_session_id || t.attendance_record_id === r.id
            );
            return {
              ...r,
              emp_code: emp?.employee_id,
              first_name: emp?.first_name,
              last_name: emp?.last_name,
              emp_attendance_method: emp?.attendance_method,
              ts_id: trip?.id ?? null,
              ts_total_km: trip?.total_km ?? null,
              ts_status: trip?.status ?? null,
              ts_tracking_status: trip?.tracking_status ?? null,
              ts_gps_quality: trip?.gps_quality ?? null,
              ts_gps_status: trip?.gps_status ?? null,
              ts_tracking_gaps_count: trip?.tracking_gaps_count ?? 0,
            };
          });
          return { rows: enriched, rowCount: enriched.length };
        }
        if (sql.includes('WHERE ar.id = $1')) {
          const attId = params[0];
          const found = state.attendanceRecords.filter((r) => r.id === attId).map((r) => {
            const emp = state.employees.find((e) => e.id === r.employee_id);
            return { ...r, employee_code: emp?.employee_id, work_shift: emp?.work_shift };
          });
          return { rows: found, rowCount: found.length };
        }
        // Per-employee date lookup inside transaction
        const empUuid = params[0];
        const rows = state.attendanceRecords.filter((r) => r.employee_id === empUuid);
        return { rows: rows.map((r) => ({ ...r })), rowCount: rows.length };
      }

      // field_duty_assignments (only when NOT a field_trip_sessions query)
      if (sql.includes('field_duty_assignments') && !sql.includes('FROM public.field_trip_sessions')) {
        if (sql.startsWith('SELECT')) {
          return { rows: [], rowCount: 0 };
        }
        return { rows: [], rowCount: 0 };
      }

      // field_trip_sessions
      if (sql.includes('field_trip_sessions')) {
        if (sql.startsWith('INSERT INTO public.field_trip_sessions')) {
          const trip = {
            id: params[0],
            assignment_id: params[1],
            employee_id: params[2],
            attendance_record_id: params[3],
            is_permanent_field: true,
            trip_start_time: params[4],
            start_lat: params[5],
            start_lng: params[6],
            start_address: params[7],
            end_lat: null,
            end_lng: null,
            end_address: null,
            trip_end_time: null,
            check_in_time: params[4],
            check_out_time: null,
            total_km: 0,
            recorded_distance_meters: 0,
            road_matched_distance_meters: 0,
            unverified_distance_meters: 0,
            status: 'Active',
            tracking_status: 'Travelling',
            gps_status: 'GPS Active',
            gps_quality: params[8] || 'Partial GPS Data',
            last_gps_update: params[4],
            raw_points_count: 1,
            accepted_points_count: 1,
            rejected_points_count: 0,
            tracking_gaps_count: 0,
            last_gap_reason: null,
            created_at: params[4],
            updated_at: params[4],
          };
          const existingIdx = state.trips.findIndex((t) => t.id === trip.id);
          if (existingIdx >= 0) {
            state.trips[existingIdx] = { ...state.trips[existingIdx], ...trip };
          } else {
            state.trips.push(trip);
          }
          return { rows: [{ ...trip }], rowCount: 1 };
        }
        if (sql.startsWith('UPDATE public.field_trip_sessions')) {
          if (sql.includes("status = 'Auto Closed'")) {
            return { rows: [], rowCount: 0 };
          }
          if (sql.includes("gps_status = 'GPS Interrupted'")) {
            const trip = state.trips.find((t) => t.id === params[0]);
            if (!trip) return { rows: [], rowCount: 0 };
            trip.gps_status = 'GPS Interrupted';
            trip.tracking_status = 'Signal Interrupted';
            trip.gps_quality = 'GPS Gaps Detected';
            trip.tracking_gaps_count = Number(trip.tracking_gaps_count || 0) + 1;
            trip.last_gap_reason = params[1];
            return { rows: [{ ...trip }], rowCount: 1 };
          }
          if (sql.includes("status = 'Completed'")) {
            const tripId = params[params.length - 1];
            const trip = state.trips.find((t) => t.id === tripId);
            if (!trip) return { rows: [], rowCount: 0 };
            trip.end_lat = params[0] ?? trip.end_lat ?? trip.start_lat;
            trip.end_lng = params[1] ?? trip.end_lng ?? trip.start_lng;
            trip.end_address = params[2];
            trip.trip_end_time = params[3];
            trip.check_out_time = params[3];
            trip.total_km = params[4];
            trip.recorded_distance_meters = params[5];
            trip.unverified_distance_meters = params[6];
            trip.gps_quality = params[7];
            trip.raw_points_count = params[8];
            trip.accepted_points_count = params[9];
            trip.rejected_points_count = params[10];
            trip.status = 'Completed';
            trip.tracking_status = 'Completed';
            trip.gps_status = 'GPS Off';
            return { rows: [{ ...trip }], rowCount: 1 };
          }
          if (sql.includes('SET total_km = $1')) {
            const trip = state.trips.find((t) => t.id === params[11]);
            if (!trip) return { rows: [], rowCount: 0 };
            trip.total_km = params[0];
            trip.recorded_distance_meters = params[1];
            trip.road_matched_distance_meters = params[2];
            trip.unverified_distance_meters = params[3];
            trip.raw_points_count = params[4];
            trip.accepted_points_count = params[5];
            trip.rejected_points_count = params[6];
            trip.tracking_status = params[7];
            trip.last_gps_update = params[8];
            trip.gps_status = params[9];
            trip.gps_quality = params[10];
            return { rows: [{ ...trip }], rowCount: 1 };
          }
          return { rows: [], rowCount: 0 };
        }
        if (sql.startsWith('SELECT')) {
          let rows = state.trips.slice();
          if (sql.includes('WHERE ts.id = $1') || sql.includes('WHERE id = $1')) {
            rows = rows.filter((t) => t.id === params[0] || (params[1] && t.id === params[1]));
            if (sql.includes("status = 'Active'")) {
              rows = rows.filter((t) => t.status === 'Active');
            }
          } else if (sql.includes('attendance_record_id = $1')) {
            rows = rows.filter(
              (t) =>
                t.attendance_record_id === params[0] ||
                (t.employee_id === params[1] && t.status === 'Active')
            );
          } else if (sql.includes('WHERE employee_id = $1')) {
            rows = rows.filter(
              (t) =>
                t.employee_id === params[0] &&
                (!sql.includes("status = 'Active'") || t.status === 'Active')
            );
          } else if (params.length > 0) {
            const p0 = String(params[0]).toLowerCase();
            rows = rows.filter((t) => {
              const emp = state.employees.find((e) => e.id === t.employee_id);
              return (
                t.employee_id.toLowerCase() === p0 ||
                (emp && emp.employee_id.toLowerCase() === p0)
              );
            });
          }
          const enriched = rows.map((t) => {
            const emp = state.employees.find((e) => e.id === t.employee_id);
            return {
              ...t,
              employee_uuid: t.employee_id,
              employee_code: emp?.employee_id || t.employee_id,
              employee_name: emp ? `${emp.first_name} ${emp.last_name}`.trim() : 'Staff',
              department: emp?.department_name || 'Operations',
              duty_type: t.is_permanent_field ? 'Permanent Field' : 'Site Visit',
              customer_site_name: 'Regular Field Duty',
              child_visits_json: [],
            };
          });
          return { rows: enriched, rowCount: enriched.length };
        }
      }

      // field_location_points
      if (sql.includes('field_location_points')) {
        if (sql.startsWith('INSERT INTO public.field_location_points')) {
          const isFacePunchIn = sql.includes("'face_punch_in'");
          const isFacePunchOut = sql.includes("'face_punch_out'");
          const isRejectedLiteralTrue = sql.includes(', TRUE,');
          let pt: Record<string, any>;
          if (isFacePunchIn) {
            pt = {
              id: params[0],
              trip_id: params[1],
              assignment_id: params[2],
              employee_id: params[3],
              recorded_at: params[4],
              latitude: params[5],
              longitude: params[6],
              accuracy: params[7],
              speed: 0,
              distance_from_prev_meters: 0,
              is_rejected: false,
              rejection_reason: null,
              source: 'face_punch_in',
            };
          } else if (isFacePunchOut) {
            pt = {
              id: params[0],
              trip_id: params[1],
              assignment_id: params[2],
              employee_id: params[3],
              recorded_at: params[4],
              latitude: params[5],
              longitude: params[6],
              accuracy: params[7],
              speed: params[8],
              distance_from_prev_meters: params[9],
              is_rejected: Boolean(params[10]),
              rejection_reason: params[11],
              source: 'face_punch_out',
            };
          } else {
            pt = {
              id: params[0],
              trip_id: params[1],
              assignment_id: params[2],
              employee_id: params[3],
              recorded_at: params[4],
              latitude: params[5],
              longitude: params[6],
              accuracy: params[7],
              speed: params[8],
              distance_from_prev_meters: params[13],
              is_rejected: isRejectedLiteralTrue,
              rejection_reason: isRejectedLiteralTrue ? params[14] : null,
              source: isRejectedLiteralTrue ? params[15] : params[14],
            };
          }
          if (!state.locationPoints.some((x) => x.id === pt.id)) {
            state.locationPoints.push(pt);
          }
          return { rows: [{ ...pt }], rowCount: 1 };
        }
        if (sql.startsWith('SELECT')) {
          if (sql.includes('WHERE id = $1')) {
            const match = state.locationPoints.filter((p) => p.id === params[0]);
            return { rows: match, rowCount: match.length };
          }
          let pts = state.locationPoints.filter((p) => p.trip_id === params[0]);
          if (sql.includes('is_rejected = FALSE')) {
            pts = pts.filter((p) => !p.is_rejected);
          }
          pts.sort((a, b) =>
            sql.includes('DESC')
              ? new Date(b.recorded_at).getTime() - new Date(a.recorded_at).getTime()
              : new Date(a.recorded_at).getTime() - new Date(b.recorded_at).getTime()
          );
          if (sql.includes('LIMIT 1')) {
            pts = pts.slice(0, 1);
          }
          return { rows: pts, rowCount: pts.length };
        }
      }

      if (sql.includes('field_visit_distance_segments')) {
        state.distanceSegments.push({ trip_id: params[0], params });
        return { rows: [], rowCount: 1 };
      }

      if (sql.includes('field_tracking_alerts')) {
        if (sql.startsWith('INSERT')) {
          state.alerts.push({ trip_assignment: params[0], employee_id: params[1], reason: params[3] });
        }
        return { rows: [], rowCount: 1 };
      }

      if (sql.includes('employee_profile_audit_logs')) {
        state.auditLogs.push({ params });
        return { rows: [], rowCount: 1 };
      }

      return { rows: [], rowCount: 0 };
    };
  }

  beforeEach(() => {
    vi.restoreAllMocks();
    memoryCache.clear();
    resetProfileSyncSchemaCache();
    seq = 1;

    db = {
      employees: [
        {
          id: '11111111-1111-4111-8111-111111111001',
          employee_id: 'VRM-002',
          first_name: 'HR',
          last_name: 'Manager',
          email: 'hr@businz.com',
          password: '$2b$10$fixedhrhashdonottouch0000000000000000000000000000000',
          department_name: 'HR',
          designation: 'HR Manager',
          role_name: 'HR Manager',
          status: 'Active',
          account_status: 'ACTIVE',
          work_shift: 'General Shift',
          basic_salary: 35000,
          attendance_method: 'Face Attendance',
          gps_allowed: true,
          row_version: 1,
          profile_data: { attendanceMethod: 'Face Attendance' },
        },
        {
          id: '22222222-2222-4222-8222-222222222001',
          employee_id: 'VRM-010',
          first_name: 'Office',
          last_name: 'Staff',
          email: 'office@businz.com',
          password: '$2b$10$fixedofficehashdonottouch000000000000000000000000000',
          department_name: 'Production',
          designation: 'Operator',
          role_name: 'Employee',
          status: 'Active',
          account_status: 'ACTIVE',
          work_shift: 'General Shift',
          basic_salary: 22000,
          attendance_method: 'Face Attendance',
          gps_allowed: true,
          row_version: 1,
          profile_data: { attendanceMethod: 'Face Attendance' },
        },
        {
          id: '22222222-2222-4222-8222-222222222002',
          employee_id: 'VRM-011',
          first_name: 'Flexible',
          last_name: 'Worker',
          email: 'flex@businz.com',
          password: '$2b$10$fixedflexhashdonottouch00000000000000000000000000000',
          department_name: 'Sales',
          designation: 'Sales Executive',
          role_name: 'Employee',
          status: 'Active',
          account_status: 'ACTIVE',
          work_shift: 'General Shift',
          basic_salary: 26000,
          attendance_method: 'Flexible',
          gps_allowed: true,
          row_version: 1,
          profile_data: { attendanceMethod: 'Flexible' },
        },
        {
          id: '22222222-2222-4222-8222-222222222003',
          employee_id: 'VRM-008',
          first_name: 'Field',
          last_name: 'Executive',
          email: 'field@businz.com',
          password: '$2b$10$fixedfieldhashdonottouch0000000000000000000000000000',
          department_name: 'Dispatch',
          designation: 'Supervisor',
          role_name: 'Employee',
          status: 'Active',
          account_status: 'ACTIVE',
          work_shift: 'General Shift',
          basic_salary: 28000,
          attendance_method: 'Tracking Field',
          gps_allowed: true,
          row_version: 1,
          profile_data: { attendanceMethod: 'Tracking Field' },
        },
      ],
      attendanceRecords: [],
      punchEvents: [],
      trips: [],
      locationPoints: [],
      distanceSegments: [],
      assignments: [],
      alerts: [],
      auditLogs: [],
    };

    const exec = createSqlExecutor(db);
    vi.spyOn(dbModule, 'query').mockImplementation(exec as any);
    vi.spyOn(dbModule, 'hasDatabaseColumn').mockResolvedValue(true);
    vi.spyOn(dbModule, 'withTransaction').mockImplementation(async (work: any) => {
      const client = { query: exec };
      return work(client);
    });

    vi.spyOn(settingsRepository, 'getGeofenceSettings').mockResolvedValue({
      enabled: true,
      isEnabled: true,
      officeName: 'VRM Main Plant HQ',
      latitude: OFFICE_LAT,
      longitude: OFFICE_LNG,
      radiusMeters: OFFICE_RADIUS,
      maxAccuracyMeters: 250,
    } as any);

    vi.spyOn(shiftRepository, 'resolveEmployeeShift').mockResolvedValue({
      id: '33333333-3333-4333-8333-333333333001',
      shiftName: 'General Shift',
      startTime: '00:00',
      endTime: '23:59',
      gracePeriodMins: 15,
      workingHours: 9,
      isDefault: true,
    } as any);

    vi.spyOn(auditRepository, 'recordLog').mockResolvedValue(undefined as any);

    vi.spyOn(employeeRepository, 'getEmployeeById').mockImplementation(async (id: string) => {
      const key = String(id || '').trim().toLowerCase();
      const row = db.employees.find(
        (e) => e.id.toLowerCase() === key || e.employee_id.toLowerCase() === key
      );
      if (!row) return null;
      return {
        id: row.id,
        employeeId: row.employee_id,
        firstName: row.first_name,
        lastName: row.last_name,
        email: row.email,
        department: row.department_name,
        designation: row.designation,
        role: row.role_name,
        status: row.status,
        accountStatus: row.account_status,
        workShift: row.work_shift,
        basicSalary: row.basic_salary,
        attendanceMethod: row.attendance_method,
        gpsAllowed: row.gps_allowed,
        rowVersion: row.row_version,
        profile_data: row.profile_data,
      } as any;
    });
  });

  it('Test 1: Face Attendance employee 1,417m outside 300m office geofence is rejected with GEOFENCE_BREACH', async () => {
    const res = await apiRequest('POST', '/api/v1/attendance/punch', faceEmpToken, {
      employeeId: 'VRM-010',
      type: 'IN',
      method: 'Face Scan',
      locationLat: FAR_LAT,
      locationLng: FAR_LNG,
      accuracyMeters: 15,
      locationTimestamp: new Date().toISOString(),
      locationAddress: 'Ambattur Industrial Estate, Chennai',
      photoBase64: SAMPLE_PHOTO_IN,
      idempotencyKey: 'test1-face-outside-geofence-001',
    });

    expect(res.status).toBe(422);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('GEOFENCE_BREACH');
    expect(res.body.error.message).toMatch(/outside/i);
    expect(db.attendanceRecords).toHaveLength(0);
    expect(db.trips).toHaveLength(0);
  });

  it('Test 2 & Test 3: Flexible employee punches IN 1,417m away and OUT from a second location — saves both addresses & creates ZERO tracking sessions', async () => {
    const inRes = await apiRequest('POST', '/api/v1/attendance/punch', flexEmpToken, {
      employeeId: 'VRM-011',
      type: 'IN',
      method: 'Face Scan',
      locationLat: FAR_LAT,
      locationLng: FAR_LNG,
      accuracyMeters: 18,
      locationTimestamp: new Date().toISOString(),
      locationAddress: 'Client Site A, Ambattur, Chennai',
      photoBase64: SAMPLE_PHOTO_IN,
      idempotencyKey: 'test2-flex-in-000000000001',
    });

    expect(inRes.status).toBe(201);
    expect(inRes.body.success).toBe(true);
    expect(inRes.body.data.attendanceMethod).toBe('Flexible');
    expect(inRes.body.data.checkInLocation).toBe('Client Site A, Ambattur, Chennai');
    expect(inRes.body.data.trackingSession).toBeUndefined();
    expect(db.trips).toHaveLength(0);

    // Backdate check_in by 65 minutes so 1-hour Punch Out lock passes cleanly
    db.attendanceRecords[0].check_in = new Date(Date.now() - 65 * 60_000).toISOString();

    const outRes = await apiRequest('POST', '/api/v1/attendance/punch', flexEmpToken, {
      employeeId: 'VRM-011',
      type: 'OUT',
      method: 'Face Scan',
      locationLat: FAR_OUT_LAT,
      locationLng: FAR_OUT_LNG,
      accuracyMeters: 20,
      locationTimestamp: new Date().toISOString(),
      locationAddress: 'Client Site B, Red Hills, Chennai',
      photoBase64: SAMPLE_PHOTO_OUT,
      idempotencyKey: 'test3-flex-out-00000000001',
    });

    expect(outRes.status).toBe(201);
    expect(outRes.body.success).toBe(true);
    expect(outRes.body.data.checkInLocation).toBe('Client Site A, Ambattur, Chennai');
    expect(outRes.body.data.checkOutLocation).toBe('Client Site B, Red Hills, Chennai');
    expect(db.trips).toHaveLength(0);
  });

  it('Test 4 & Test 5: Tracking Field Punch In starts 1 linked tracking session, filters impossible jumps, and Punch Out stops tracking & saves valid Travel KM', async () => {
    const inRes = await apiRequest('POST', '/api/v1/attendance/punch', trackEmpToken, {
      employeeId: 'VRM-008',
      type: 'IN',
      method: 'Face Scan',
      locationLat: FAR_LAT,
      locationLng: FAR_LNG,
      accuracyMeters: 12,
      locationTimestamp: new Date().toISOString(),
      locationAddress: 'Dispatch Hub, Ambattur',
      photoBase64: SAMPLE_PHOTO_IN,
      idempotencyKey: 'test4-track-in-00000000001',
    });

    expect(inRes.status).toBe(201);
    expect(inRes.body.data.attendanceMethod).toBe('Tracking Field');
    expect(inRes.body.data.trackingSession?.id).toBeTruthy();
    expect(inRes.body.data.trackingSession?.status).toBe('Active');
    expect(db.trips).toHaveLength(1);
    expect(db.trips[0].attendance_record_id).toBe(db.attendanceRecords[0].id);

    const tripId = inRes.body.data.trackingSession.id;

    // Shift status must expose authoritative method & activeTrackingSession
    const shiftStatusRes = await apiRequest(
      'GET',
      '/api/v1/attendance/shift-status?employeeId=VRM-008',
      trackEmpToken
    );
    expect(shiftStatusRes.status).toBe(200);
    expect(shiftStatusRes.body.data.attendanceMethod).toBe('Tracking Field');
    expect(shiftStatusRes.body.data.allowAnyValidGps).toBe(true);
    expect(shiftStatusRes.body.data.geofenceRequired).toBe(false);
    expect(shiftStatusRes.body.data.trackingRequired).toBe(true);
    expect(shiftStatusRes.body.data.activeTrackingSession?.id).toBe(tripId);

    // Push realistic route points (~2.4 km total) plus an impossible 90km teleport jump
    const baseMs = Date.now() - 40 * 60_000;
    db.locationPoints[0].recorded_at = new Date(baseMs).toISOString();

    const ptsRes = await apiRequest('POST', '/api/v1/tracking/points', trackEmpToken, [
      {
        id: 'pt-valid-1',
        tripId,
        latitude: 13.1710, // ~700m north
        longitude: FAR_LNG,
        accuracy: 10,
        recordedAt: new Date(baseMs + 60_000).toISOString(),
      },
      {
        id: 'pt-impossible-jump',
        tripId,
        latitude: 14.0000, // ~92 km teleport in 10s -> MUST BE REJECTED
        longitude: FAR_LNG,
        accuracy: 10,
        recordedAt: new Date(baseMs + 70_000).toISOString(),
      },
      {
        id: 'pt-valid-2',
        tripId,
        latitude: 13.1780, // ~780m further north
        longitude: FAR_LNG,
        accuracy: 10,
        recordedAt: new Date(baseMs + 120_000).toISOString(),
      },
    ]);
    expect(ptsRes.status).toBe(200);
    expect(ptsRes.body.data.totalKm).toBeGreaterThan(1.3);
    expect(ptsRes.body.data.totalKm).toBeLessThan(2.0); // teleport MUST NOT inflate KM!

    // Backdate check_in by 65 minutes and Punch Out at final destination
    db.attendanceRecords[0].check_in = new Date(Date.now() - 65 * 60_000).toISOString();
    const outRes = await apiRequest('POST', '/api/v1/attendance/punch', trackEmpToken, {
      employeeId: 'VRM-008',
      type: 'OUT',
      method: 'Face Scan',
      locationLat: FAR_OUT_LAT,
      locationLng: FAR_OUT_LNG,
      accuracyMeters: 12,
      locationTimestamp: new Date().toISOString(),
      locationAddress: 'Customer Site, Red Hills',
      photoBase64: SAMPLE_PHOTO_OUT,
      idempotencyKey: 'test5-track-out-0000000001',
    });

    expect(outRes.status).toBe(201);
    expect(outRes.body.data.trackingSession?.status).toBe('Completed');
    expect(outRes.body.data.trackingSession?.gpsStatus).toBe('GPS Off');
    expect(outRes.body.data.checkInLocation).toBe('Dispatch Hub, Ambattur');
    expect(outRes.body.data.checkOutLocation).toBe('Customer Site, Red Hills');
    expect(db.trips[0].status).toBe('Completed');
    expect(db.trips[0].gps_status).toBe('GPS Off');

    // Attendance Log returns method, addresses, Travel KM, tracking status, GPS quality
    const logRes = await apiRequest('GET', '/api/v1/attendance?employeeId=VRM-008', trackEmpToken);
    expect(logRes.status).toBe(200);
    expect(logRes.body.data[0].attendanceMethod).toBe('Tracking Field');
    expect(logRes.body.data[0].trackingSessionId).toBe(tripId);
    expect(logRes.body.data[0].trackingSessionStatus).toBe('Completed');
    expect(typeof logRes.body.data[0].travelKm).toBe('number');
    expect(logRes.body.data[0].gpsQuality).toBeTruthy();
  });

  it('Test 6: HR changes employee Face Attendance -> Flexible -> Tracking Field without altering password, department, salary, or shift', async () => {
    const beforeEmp = { ...db.employees.find((e) => e.employee_id === 'VRM-010')! };

    // Change Face Attendance -> Flexible
    const resFlex = await apiRequest(
      'PUT',
      '/api/v1/employees/VRM-010/profile-sync',
      hrToken,
      {
        employee: { attendanceMethod: 'Flexible' },
        options: {
          expectedVersion: 1,
          changedFields: ['attendanceMethod'],
          baseValues: { attendanceMethod: 'Face Attendance' },
        },
      }
    );
    expect(resFlex.status).toBe(200);
    const afterFlex = db.employees.find((e) => e.employee_id === 'VRM-010')!;
    expect(afterFlex.attendance_method).toBe('Flexible');
    expect(afterFlex.password).toBe(beforeEmp.password);
    expect(afterFlex.basic_salary).toBe(beforeEmp.basic_salary);
    expect(afterFlex.work_shift).toBe(beforeEmp.work_shift);
    expect(afterFlex.department_name).toBe(beforeEmp.department_name);

    // Verify /auth/me immediately returns updated live DB attendanceMethod
    const meRes = await apiRequest('GET', '/api/v1/auth/me', faceEmpToken);
    expect(meRes.status).toBe(200);
    expect(meRes.body.data.attendanceMethod).toBe('Flexible');
    expect(meRes.body.data.canonicalAttendanceMethod).toBe('FLEXIBLE');

    // Now change Flexible -> Tracking Field
    const resTrack = await apiRequest(
      'PUT',
      '/api/v1/employees/VRM-010/profile-sync',
      hrToken,
      {
        employee: { attendanceMethod: 'Tracking Field' },
        options: {
          expectedVersion: afterFlex.row_version,
          changedFields: ['attendanceMethod'],
          baseValues: { attendanceMethod: 'Flexible' },
        },
      }
    );
    expect(resTrack.status).toBe(200);
    const afterTrack = db.employees.find((e) => e.employee_id === 'VRM-010')!;
    expect(afterTrack.attendance_method).toBe('Tracking Field');
    expect(afterTrack.password).toBe(beforeEmp.password);
    expect(afterTrack.basic_salary).toBe(beforeEmp.basic_salary);
  });

  it('Test 7: Missing or Null Island (0,0) GPS fails clearly and NEVER fabricates coordinates', async () => {
    const resNull = await apiRequest('POST', '/api/v1/attendance/punch', flexEmpToken, {
      employeeId: 'VRM-011',
      type: 'IN',
      method: 'Face Scan',
      locationLat: 0,
      locationLng: 0,
      photoBase64: SAMPLE_PHOTO_IN,
      idempotencyKey: 'test7-null-island-00000001',
    });
    expect(resNull.status).toBe(422);
    expect(resNull.body.error.code).toBe('GEOFENCE_LOCATION_REQUIRED');
    expect(db.attendanceRecords).toHaveLength(0);
    expect(db.trips).toHaveLength(0);
  });

  it('Test 8: GPS interrupted during Tracking Field duty records a truthful tracking gap without fabricating route coordinates', async () => {
    const inRes = await apiRequest('POST', '/api/v1/attendance/punch', trackEmpToken, {
      employeeId: 'VRM-008',
      type: 'IN',
      method: 'Face Scan',
      locationLat: FAR_LAT,
      locationLng: FAR_LNG,
      accuracyMeters: 15,
      locationTimestamp: new Date().toISOString(),
      locationAddress: 'Ambattur Hub',
      photoBase64: SAMPLE_PHOTO_IN,
      idempotencyKey: 'test8-track-in-00000000001',
    });
    expect(inRes.status).toBe(201);
    const tripId = inRes.body.data.trackingSession.id;
    const pointsBeforeGap = db.locationPoints.length;

    const gapRes = await apiRequest(
      'POST',
      `/api/v1/tracking/trips/${tripId}/gap`,
      trackEmpToken,
      { reason: 'Location permission revoked / GPS turned off' }
    );
    expect(gapRes.status).toBe(200);
    expect(gapRes.body.data.gpsStatus).toBe('GPS Interrupted');
    expect(gapRes.body.data.gpsQuality).toBe('GPS Gaps Detected');
    expect(gapRes.body.data.trackingGapsCount).toBe(1);
    expect(db.locationPoints.length).toBe(pointsBeforeGap); // ZERO fabricated points!
    expect(db.trips[0].total_km).toBe(0);
  });

  it('Test 9: Duplicate Punch In is blocked and does not create duplicate tracking sessions', async () => {
    const first = await apiRequest('POST', '/api/v1/attendance/punch', trackEmpToken, {
      employeeId: 'VRM-008',
      type: 'IN',
      method: 'Face Scan',
      locationLat: FAR_LAT,
      locationLng: FAR_LNG,
      accuracyMeters: 15,
      locationTimestamp: new Date().toISOString(),
      locationAddress: 'Ambattur Hub',
      photoBase64: SAMPLE_PHOTO_IN,
      idempotencyKey: 'test9-first-in-00000000001',
    });
    expect(first.status).toBe(201);

    const dup = await apiRequest('POST', '/api/v1/attendance/punch', trackEmpToken, {
      employeeId: 'VRM-008',
      type: 'IN',
      method: 'Face Scan',
      locationLat: FAR_LAT,
      locationLng: FAR_LNG,
      accuracyMeters: 15,
      locationTimestamp: new Date().toISOString(),
      locationAddress: 'Ambattur Hub',
      photoBase64: SAMPLE_PHOTO_OUT,
      idempotencyKey: 'test9-second-in-0000000002',
    });
    expect([400, 409]).toContain(dup.status);
    expect(dup.body.success).toBe(false);
    expect(String(dup.body.error?.message || '')).toMatch(/already checked in|duplicate/i);
    expect(db.attendanceRecords).toHaveLength(1);
    expect(db.trips).toHaveLength(1);
  });

  it('Test 11: Security — Face Attendance employee cannot spoof Flexible/Manual/fieldDutyAuthorized, and hidden tracking outside active duty is blocked even for admins', async () => {
    // 1. Face Attendance employee spoofing method='Flexible' + fieldDutyAuthorized=true
    const spoofFlex = await apiRequest('POST', '/api/v1/attendance/punch', faceEmpToken, {
      employeeId: 'VRM-010',
      type: 'IN',
      method: 'Flexible',
      fieldDutyAuthorized: true,
      locationLat: FAR_LAT,
      locationLng: FAR_LNG,
      accuracyMeters: 12,
      locationTimestamp: new Date().toISOString(),
      photoBase64: SAMPLE_PHOTO_IN,
      idempotencyKey: 'test11-spoof-flex-00000001',
    });
    expect(spoofFlex.status).toBe(422);
    expect(spoofFlex.body.error.code).toBe('GEOFENCE_BREACH');

    // 2. Face Attendance employee spoofing method='Manual' to skip GPS/geofence
    const spoofManual = await apiRequest('POST', '/api/v1/attendance/punch', faceEmpToken, {
      employeeId: 'VRM-010',
      type: 'IN',
      method: 'Manual',
      locationLat: FAR_LAT,
      locationLng: FAR_LNG,
      accuracyMeters: 12,
      locationTimestamp: new Date().toISOString(),
      photoBase64: SAMPLE_PHOTO_IN,
      idempotencyKey: 'test11-spoof-manual-000001',
    });
    expect(spoofManual.status).toBe(422);
    expect(spoofManual.body.error.code).toBe('GEOFENCE_BREACH');

    // 3. Even HR/Admin CANNOT start hidden tracking for an employee without an active Punch In duty session
    const hiddenTrack = await apiRequest('POST', '/api/v1/tracking/trips/start', hrToken, {
      assignmentId: 'hidden-assignment-1',
      employeeId: 'VRM-008',
      startLat: FAR_LAT,
      startLng: FAR_LNG,
      startAddress: 'Secret Attempt',
    });
    expect(hiddenTrack.status).toBe(403);
    expect(hiddenTrack.body.error.code).toBe('TRACKING_REQUIRES_ACTIVE_DUTY');
    expect(db.trips).toHaveLength(0);

    // 4. Flexible employee who IS punched in still cannot start continuous tracking without an authorized assignment
    await apiRequest('POST', '/api/v1/attendance/punch', flexEmpToken, {
      employeeId: 'VRM-011',
      type: 'IN',
      method: 'Face Scan',
      locationLat: FAR_LAT,
      locationLng: FAR_LNG,
      accuracyMeters: 15,
      locationTimestamp: new Date().toISOString(),
      photoBase64: SAMPLE_PHOTO_IN,
      idempotencyKey: 'test11-flex-in-00000000001',
    });
    const unauthFlexTrack = await apiRequest('POST', '/api/v1/tracking/trips/start', flexEmpToken, {
      assignmentId: 'fake-assign-99',
      employeeId: 'VRM-011',
      startLat: FAR_LAT,
      startLng: FAR_LNG,
    });
    expect(unauthFlexTrack.status).toBe(403);
    expect(unauthFlexTrack.body.error.code).toBe('TRACKING_NOT_AUTHORIZED');
  });

  it('Migration 042 SQL is additive, idempotent, and registers schema_migrations version 042', () => {
    const sqlPath = path.resolve(
      process.cwd(),
      'migrations/042_flexible_and_tracking_field_attendance.sql'
    );
    const sqlText = fs.readFileSync(sqlPath, 'utf8');
    expect(sqlText).toContain('ADD COLUMN IF NOT EXISTS attendance_method_used');
    expect(sqlText).toContain('ADD COLUMN IF NOT EXISTS check_in_address');
    expect(sqlText).toContain('ADD COLUMN IF NOT EXISTS check_out_address');
    expect(sqlText).toContain('ADD COLUMN IF NOT EXISTS tracking_session_id');
    expect(sqlText).toContain('ADD COLUMN IF NOT EXISTS tracking_gaps_count');
    expect(sqlText).toContain("VALUES ('042'");
    expect(sqlText).not.toMatch(/DROP\s+TABLE|TRUNCATE/i);
  });
});
