// ==============================================================================
// VRM Enterprise HRMS — PostgreSQL Tracking Repository
// ==============================================================================
import crypto from 'crypto';
import { query, withTransaction, hasDatabaseColumn } from '../config/database.js';
import { ensureGpsAlertSchemaAndConsolidate, normalizeTrackingSource, normalizeAlertCause, isLiveTrackerPointSource, ZERO_UUID, } from '../services/gpsAlertEngine.js';
import { employeeRepository } from './employeeRepository.js';
import { validateLocationPoint, calculateHaversineMeters, metersToKm, deriveAccurateGpsStatus, recomputeSessionMetricsFromPoints, } from '../services/gpsAccuracyEngine.js';
import { isGenericLocationLabel, isValidGpsCoordinate, reverseGeocodeCoordinates, } from '../services/reverseGeocodeService.js';
import { settingsRepository } from './settingsRepository.js';
import { shiftRepository } from './shiftRepository.js';
import { DEFAULT_ATTENDANCE_DAY_START_TIME, DEFAULT_ATTENDANCE_TIMEZONE, computeOpenSessionCutoff, resolveAttendanceDayWindow, } from '../services/attendanceDayEngine.js';
const isUuid = (val) => Boolean(val && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val));
/**
 * Converts any string identifier (e.g. 'FA-2026-001', 'TRIP-1793021575710', 'pt-1')
 * deterministically into a valid RFC-4122 UUID so PostgreSQL UUID columns accept it seamlessly.
 */
export const toDeterministicUuid = (val) => {
    if (!val)
        return crypto.randomUUID();
    const trimmed = String(val).trim();
    if (isUuid(trimmed))
        return trimmed.toLowerCase();
    const hash = crypto.createHash('md5').update(trimmed).digest('hex');
    return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
};
export class TrackingRepository {
    /**
     * Helper to resolve any employee identifier (e.g. 'VRM-027' or UUID) to employee UUID.
     */
    async resolveEmployeeUuid(identifier, companyId) {
        if (!identifier)
            return null;
        const emp = await employeeRepository.getEmployeeById(identifier, companyId);
        if (!emp)
            return null;
        return {
            uuid: emp.id,
            code: emp.employeeId || emp.id,
            name: `${emp.firstName} ${emp.lastName}`.trim(),
            dept: emp.department || 'Operations',
            companyId: emp.companyId || companyId || 'company-a',
        };
    }
    // --------------------------------------------------------------------------
    // Assignments
    // --------------------------------------------------------------------------
    async getAssignments(filters) {
        try {
            const companyId = filters?.companyId ? String(filters.companyId).trim() : 'company-a';
            const conditions = [];
            const values = [];
            let idx = 1;
            if (filters?.employeeId) {
                let empUuid = filters.employeeId;
                if (!isUuid(empUuid)) {
                    const emp = await employeeRepository.getEmployeeById(empUuid, companyId);
                    if (emp?.id)
                        empUuid = emp.id;
                }
                conditions.push(`(fa.employee_id::text = $${idx} OR e.employee_id = $${idx})`);
                values.push(empUuid);
                idx++;
            }
            if (filters?.date) {
                conditions.push(`($${idx}::date >= fa.start_date AND $${idx}::date <= fa.end_date)`);
                values.push(filters.date);
                idx++;
            }
            if (filters?.status) {
                conditions.push(`LOWER(fa.status) = LOWER($${idx})`);
                values.push(filters.status);
                idx++;
            }
            else {
                conditions.push(`fa.status NOT IN ('Archived', 'Cancelled')`);
            }
            conditions.push(`fa.company_id = $${idx}`);
            values.push(companyId);
            idx++;
            const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
            const sql = `
        SELECT 
          fa.id,
          fa.employee_id,
          COALESCE(e.employee_id, fa.employee_id::text) AS employee_code,
          TRIM(CONCAT(e.first_name, ' ', e.last_name)) AS employee_name,
          e.avatar_url AS employee_avatar,
          COALESCE(fa.department, d.name, 'Operations') AS department,
          fa.duty_type,
          fa.schedule_type,
          fa.start_date::text AS start_date,
          fa.end_date::text AS end_date,
          fa.start_time::text AS start_time,
          fa.end_time::text AS end_time,
          fa.customer_site_name,
          fa.site_address,
          fa.purpose,
          fa.tracking_required,
          fa.travel_km_required,
          fa.attendance_type,
          fa.site_lat,
          fa.site_lng,
          fa.allowed_radius_meters,
          fa.notes,
          fa.status,
          fa.is_permanent_field,
          fa.canonical_session_id,
          fa.attendance_record_id,
          fa.created_by,
          fa.created_at,
          fa.updated_at
        FROM public.field_duty_assignments fa
        LEFT JOIN public.employees e ON e.id = fa.employee_id
        LEFT JOIN public.departments d ON d.id = e.department_id
        ${whereClause}
        ORDER BY fa.start_date DESC, fa.created_at DESC
      `;
            const result = await query(sql, values);
            return result.rows.map((d) => ({
                id: d.id,
                employeeId: d.employee_code || d.employee_id,
                employeeName: d.employee_name || 'Staff',
                employeeAvatar: d.employee_avatar,
                department: d.department,
                dutyType: d.duty_type,
                scheduleType: d.schedule_type,
                startDate: d.start_date,
                endDate: d.end_date,
                startTime: (d.start_time || '09:00').substring(0, 5),
                endTime: (d.end_time || '18:00').substring(0, 5),
                customerSiteName: d.customer_site_name,
                siteAddress: d.site_address || '',
                purpose: d.purpose,
                trackingRequired: Boolean(d.tracking_required),
                travelKmRequired: Boolean(d.travel_km_required),
                attendanceType: d.attendance_type,
                siteLat: d.site_lat ? Number(d.site_lat) : undefined,
                siteLng: d.site_lng ? Number(d.site_lng) : undefined,
                allowedRadiusMeters: Number(d.allowed_radius_meters) || 200,
                notes: d.notes,
                status: d.status,
                isPermanentField: Boolean(d.is_permanent_field),
                canonicalSessionId: d.canonical_session_id || undefined,
                attendanceRecordId: d.attendance_record_id || undefined,
                createdBy: d.created_by,
                createdAt: d.created_at,
                updatedAt: d.updated_at,
            }));
        }
        catch (err) {
            console.error('[TrackingRepository] getAssignments error:', err);
            return [];
        }
    }
    async createAssignment(data) {
        if (!data.employeeId) {
            throw new Error('employeeId is required for field duty assignment');
        }
        const requestedCompany = data.companyId ? String(data.companyId).trim() : undefined;
        const empInfo = await this.resolveEmployeeUuid(data.employeeId, requestedCompany);
        if (!empInfo) {
            throw new Error(`Employee not found for identifier: ${data.employeeId}`);
        }
        const todayIso = new Date().toISOString().split('T')[0];
        const sDate = data.startDate || todayIso;
        const eDate = data.endDate || sDate;
        const sTime = data.startTime || '09:00';
        const eTime = data.endTime || '18:00';
        const assignmentUuid = data.id ? toDeterministicUuid(data.id) : crypto.randomUUID();
        const insertSql = `
      INSERT INTO public.field_duty_assignments (
        id,
        employee_id,
        department,
        duty_type,
        schedule_type,
        start_date,
        end_date,
        start_time,
        end_time,
        customer_site_name,
        site_address,
        purpose,
        tracking_required,
        travel_km_required,
        attendance_type,
        site_lat,
        site_lng,
        allowed_radius_meters,
        notes,
        status,
        company_id
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21)
      ON CONFLICT (id) DO UPDATE SET
        status = EXCLUDED.status,
        customer_site_name = EXCLUDED.customer_site_name,
        site_address = EXCLUDED.site_address,
        updated_at = NOW()
      RETURNING *
    `;
        const values = [
            assignmentUuid,
            empInfo.uuid,
            data.department || empInfo.dept,
            data.dutyType || 'Site Visit',
            data.scheduleType || 'One Day',
            sDate,
            eDate,
            sTime,
            eTime,
            data.customerSiteName || 'Client Site',
            data.siteAddress || 'Site Location',
            data.purpose || 'Field Duty Operations',
            data.trackingRequired ?? true,
            data.travelKmRequired ?? true,
            data.attendanceType || 'Site Geofence',
            typeof data.siteLat === 'number' && Number.isFinite(data.siteLat) ? data.siteLat : null,
            typeof data.siteLng === 'number' && Number.isFinite(data.siteLng) ? data.siteLng : null,
            data.allowedRadiusMeters ?? 200,
            data.notes || null,
            data.status || 'Scheduled',
            empInfo.companyId,
        ];
        const result = await query(insertSql, values);
        const row = result.rows[0];
        return {
            id: row.id,
            employeeId: empInfo.code,
            employeeName: empInfo.name,
            department: row.department,
            dutyType: row.duty_type,
            scheduleType: row.schedule_type,
            startDate: row.start_date,
            endDate: row.end_date,
            startTime: String(row.start_time).substring(0, 5),
            endTime: String(row.end_time).substring(0, 5),
            customerSiteName: row.customer_site_name,
            siteAddress: row.site_address,
            purpose: row.purpose,
            trackingRequired: Boolean(row.tracking_required),
            travelKmRequired: Boolean(row.travel_km_required),
            attendanceType: row.attendance_type,
            siteLat: row.site_lat ? Number(row.site_lat) : undefined,
            siteLng: row.site_lng ? Number(row.site_lng) : undefined,
            allowedRadiusMeters: Number(row.allowed_radius_meters),
            notes: row.notes,
            status: row.status,
            createdAt: row.created_at,
            updatedAt: row.updated_at,
        };
    }
    async updateAssignment(id, updates, companyId = 'company-a') {
        const fields = [];
        const values = [];
        let idx = 1;
        if (updates.status) {
            fields.push(`status = $${idx++}`);
            values.push(updates.status);
        }
        if (updates.customerSiteName) {
            fields.push(`customer_site_name = $${idx++}`);
            values.push(updates.customerSiteName);
        }
        if (updates.siteAddress) {
            fields.push(`site_address = $${idx++}`);
            values.push(updates.siteAddress);
        }
        if (updates.notes !== undefined) {
            fields.push(`notes = $${idx++}`);
            values.push(updates.notes);
        }
        if (fields.length === 0)
            return null;
        values.push(toDeterministicUuid(id), companyId);
        const sql = `
      UPDATE public.field_duty_assignments
      SET ${fields.join(', ')}, updated_at = NOW()
      WHERE id = $${idx} AND company_id = $${idx + 1}
      RETURNING *
    `;
        const result = await query(sql, values);
        if (result.rows.length === 0)
            return null;
        const row = result.rows[0];
        return {
            id: row.id,
            employeeId: row.employee_id,
            employeeName: 'Staff',
            department: row.department,
            dutyType: row.duty_type,
            scheduleType: row.schedule_type,
            startDate: row.start_date,
            endDate: row.end_date,
            startTime: String(row.start_time).substring(0, 5),
            endTime: String(row.end_time).substring(0, 5),
            customerSiteName: row.customer_site_name,
            siteAddress: row.site_address,
            purpose: row.purpose,
            trackingRequired: Boolean(row.tracking_required),
            travelKmRequired: Boolean(row.travel_km_required),
            attendanceType: row.attendance_type,
            allowedRadiusMeters: Number(row.allowed_radius_meters),
            status: row.status,
            createdAt: row.created_at,
            updatedAt: row.updated_at,
        };
    }
    // --------------------------------------------------------------------------
    // Trips & Sessions
    // --------------------------------------------------------------------------
    async startTrip(params) {
        const empInfo = await this.resolveEmployeeUuid(params.employeeId, params.companyId);
        if (!empInfo) {
            throw new Error(`Employee not found: ${params.employeeId}`);
        }
        const assignmentUuid = toDeterministicUuid(params.assignmentId);
        const requestedTripUuid = params.tripId ? toDeterministicUuid(params.tripId) : crypto.randomUUID();
        // 1. Auto-close previous-attendance-day active sessions that were left hanging (respecting 05:00 AM IST cycle, never fabricating checkout time)
        const startAttCfg = await settingsRepository.getAttendanceConfig().catch(() => ({
            attendanceDayStartTime: DEFAULT_ATTENDANCE_DAY_START_TIME,
            attendanceTimezone: DEFAULT_ATTENDANCE_TIMEZONE,
        }));
        const startDayWindow = resolveAttendanceDayWindow(new Date(), startAttCfg.attendanceDayStartTime, startAttCfg.attendanceTimezone);
        await query(`UPDATE public.field_trip_sessions
       SET status = 'Auto Closed',
           trip_end_time = COALESCE(trip_end_time, last_gps_update, $2::timestamptz),
           check_out_time = NULL,
           tracking_status = 'Auto Closed (Missing Punch Out)',
           gps_status = 'GPS Off',
           updated_at = NOW()
       WHERE employee_id = $1 AND company_id = $3 AND status = 'Active' AND trip_start_time < $2::timestamptz`, [empInfo.uuid, startDayWindow.dayStartInstant.toISOString(), empInfo.companyId]);
        // 2. Canonical Session Rule: Check if ANY active trip already exists for this employee today
        const checkSql = `
      SELECT * FROM public.field_trip_sessions
      WHERE employee_id = $1 AND company_id = $2 AND status = 'Active'
      ORDER BY is_permanent_field DESC, trip_start_time ASC
      LIMIT 1
    `;
        const existing = await query(checkSql, [empInfo.uuid, empInfo.companyId]);
        if (existing.rows.length > 0) {
            const activeTrip = existing.rows[0];
            // If assignmentId or destination site was supplied (e.g. site visit), link destination if not set
            if (params.startAddress && (!activeTrip.end_address || activeTrip.end_address === 'Starting Point')) {
                await query(`UPDATE public.field_trip_sessions SET end_address = $1, updated_at = NOW() WHERE id = $2 AND company_id = $3`, [params.startAddress, activeTrip.id, empInfo.companyId]);
                activeTrip.end_address = params.startAddress;
            }
            return this.mapTripRow(activeTrip, empInfo);
        }
        const resolvedStartAddress = !isGenericLocationLabel(params.startAddress)
            ? String(params.startAddress).trim()
            : (await reverseGeocodeCoordinates(params.startLat, params.startLng)) ||
                params.startAddress ||
                'Starting Point';
        return withTransaction(async (client) => {
            // Check if employee is permanent field worker
            const empMethodRes = await client.query(`SELECT attendance_method FROM public.employees WHERE id = $1`, [empInfo.uuid]);
            const isPermanent = empMethodRes.rows[0]?.attendance_method === 'Tracking Field';
            let assignmentIdToLink = null;
            // Only insert/ensure an assignment if this is a legitimate temporary duty or site visit
            if (params.assignmentId && !params.assignmentId.startsWith('perm-')) {
                assignmentIdToLink = assignmentUuid;
                await client.query(`INSERT INTO public.field_duty_assignments (
            id, employee_id, department, duty_type, schedule_type,
            start_date, end_date, start_time, end_time,
            customer_site_name, site_address, purpose,
            tracking_required, travel_km_required, attendance_type,
            site_lat, site_lng, allowed_radius_meters, status, is_permanent_field, company_id
          ) VALUES ($1, $2, $3, 'Site Visit', 'One Day', CURRENT_DATE, CURRENT_DATE, '09:00', '18:00',
            $4, $5, 'Field Duty Visit', TRUE, TRUE, 'Flexible Field Check-in', $6, $7, 200, 'Active', $8, $9)
          ON CONFLICT (id) DO UPDATE SET status = 'Active', updated_at = NOW()`, [
                    assignmentUuid,
                    empInfo.uuid,
                    empInfo.dept,
                    resolvedStartAddress || 'Client Site',
                    resolvedStartAddress || 'Client Location',
                    params.startLat,
                    params.startLng,
                    isPermanent,
                    empInfo.companyId,
                ]);
            }
            // 1. Insert new trip session
            const insertTripSql = `
        INSERT INTO public.field_trip_sessions (
          id,
          assignment_id,
          employee_id,
          trip_start_time,
          start_lat,
          start_lng,
          start_address,
          total_km,
          recorded_distance_meters,
          road_matched_distance_meters,
          unverified_distance_meters,
          status,
          tracking_status,
          gps_status,
          gps_quality,
          last_gps_update,
          raw_points_count,
          accepted_points_count,
          is_permanent_field,
          company_id
        ) VALUES ($1, $2, $3, NOW(), $4, $5, $6, 0.0, 0.0, 0.0, 0.0, 'Active', 'Travelling', 'GPS Active', 'Partial GPS Data', NOW(), 1, 1, $7, $8)
        ON CONFLICT (id) DO UPDATE SET updated_at = NOW()
        RETURNING *
      `;
            const tripRes = await client.query(insertTripSql, [
                requestedTripUuid,
                assignmentIdToLink,
                empInfo.uuid,
                params.startLat,
                params.startLng,
                resolvedStartAddress,
                isPermanent,
                empInfo.companyId,
            ]);
            const tripRow = tripRes.rows[0];
            // 2. Insert initial location point
            const insertPointSql = `
        INSERT INTO public.field_location_points (
          trip_id,
          assignment_id,
          employee_id,
          recorded_at,
          latitude,
          longitude,
          accuracy,
          speed,
          heading,
          distance_from_prev_meters,
          is_rejected,
          source,
          company_id
        ) VALUES ($1, $2, $3, NOW(), $4, $5, 10, 0, 0, 0, FALSE, 'start_point', $6)
        RETURNING *
      `;
            const ptRes = await client.query(insertPointSql, [
                tripRow.id,
                assignmentIdToLink,
                empInfo.uuid,
                params.startLat,
                params.startLng,
                empInfo.companyId,
            ]);
            const trip = this.mapTripRow(tripRow, empInfo);
            trip.locationPoints = [this.mapLocationPointRow(ptRes.rows[0])];
            return trip;
        });
    }
    async recordLocationPoints(points) {
        if (points.length === 0) {
            return {
                added: 0,
                batchAccepted: 0,
                accepted: 0,
                validFixCount: 0,
                distancePending: true,
                totalKm: 0,
                confirmedKm: 0,
                recordedKm: 0,
                roadMatchedKm: 0,
                acknowledgedIds: [],
                latestFixAt: null,
                latestLat: null,
                latestLng: null,
                latestAccuracyMeters: null,
            };
        }
        const tripId = toDeterministicUuid(points[0].tripId);
        const sortedPoints = points
            .slice()
            .sort((a, b) => new Date(a.recordedAt || 0).getTime() - new Date(b.recordedAt || 0).getTime());
        return withTransaction(async (client) => {
            // 1. Fetch trip row (locked)
            const tripRes = await client.query(`SELECT * FROM public.field_trip_sessions WHERE id = $1 AND status = 'Active' FOR UPDATE`, [tripId]);
            if (tripRes.rows.length === 0) {
                return {
                    added: 0,
                    batchAccepted: 0,
                    accepted: 0,
                    validFixCount: 0,
                    distancePending: true,
                    totalKm: 0,
                    confirmedKm: 0,
                    recordedKm: 0,
                    roadMatchedKm: 0,
                    acknowledgedIds: [],
                    latestFixAt: null,
                    latestLat: null,
                    latestLng: null,
                    latestAccuracyMeters: null,
                };
            }
            const trip = tripRes.rows[0];
            // Enforce Attendance Day / authorized overnight shift expiration on live GPS point uploads:
            // Stop tracking cleanly if the linked attendance session already expired at 05:00 AM (or overnight boundary).
            try {
                const attCfg = await settingsRepository.getAttendanceConfig().catch(() => ({
                    attendanceDayStartTime: DEFAULT_ATTENDANCE_DAY_START_TIME,
                    attendanceTimezone: DEFAULT_ATTENDANCE_TIMEZONE,
                }));
                const nowInstant = new Date();
                let recordDateStr = '';
                let linkedAttClosed = false;
                let assignedShift = null;
                if (trip.attendance_record_id) {
                    const attRes = await client.query(`SELECT ar.id, ar.date, ar.shift_date, ar.shift_id, ar.check_out, ar.status, e.employee_id AS employee_code, e.work_shift
               FROM public.attendance_records ar
               JOIN public.employees e ON e.id = ar.employee_id
              WHERE ar.id = $1::uuid
              LIMIT 1`, [trip.attendance_record_id]);
                    const att = attRes.rows[0];
                    if (att) {
                        const st = String(att.status || '').toLowerCase();
                        if (att.check_out || st === 'missing punch' || st === 'absent') {
                            linkedAttClosed = true;
                        }
                        const rawDate = att.shift_date || att.date;
                        recordDateStr = rawDate instanceof Date
                            ? resolveAttendanceDayWindow(rawDate, '00:00', attCfg.attendanceTimezone).calendarDate
                            : String(rawDate || '').slice(0, 10);
                        if (recordDateStr) {
                            assignedShift = await shiftRepository.resolveEmployeeShift({ id: trip.employee_id, employeeId: att.employee_code || trip.employee_id, workShift: att.work_shift || undefined }, recordDateStr).catch(() => null);
                        }
                    }
                }
                if (!recordDateStr && trip.trip_start_time) {
                    recordDateStr = resolveAttendanceDayWindow(new Date(trip.trip_start_time), attCfg.attendanceDayStartTime, attCfg.attendanceTimezone).attendanceDate;
                }
                const cutoff = recordDateStr
                    ? computeOpenSessionCutoff({
                        recordDateStr,
                        assignedShift,
                        dayStartTime: attCfg.attendanceDayStartTime,
                        timeZone: attCfg.attendanceTimezone,
                    })
                    : null;
                if (linkedAttClosed || (cutoff && nowInstant.getTime() >= cutoff.cutoffInstant.getTime())) {
                    await client.query(`UPDATE public.field_trip_sessions
                SET status = 'Auto Closed',
                    tracking_status = 'Auto Closed (Missing Punch Out)',
                    gps_status = 'GPS Off',
                    check_out_time = NULL,
                    trip_end_time = COALESCE(trip_end_time, last_gps_update, $2::timestamptz),
                    updated_at = NOW()
              WHERE id = $1::uuid AND status = 'Active'`, [tripId, (cutoff?.cutoffInstant || nowInstant).toISOString()]);
                    if (trip.attendance_record_id && !linkedAttClosed) {
                        await client.query(`UPDATE public.attendance_records
                  SET status = 'Missing Punch'::hr_attendance_status,
                      working_hours = 0,
                      calculated_ot_hours = 0,
                      updated_at = NOW()
                WHERE id = $1::uuid AND check_out IS NULL`, [trip.attendance_record_id]).catch(() => { });
                    }
                    return {
                        added: 0,
                        accepted: 0,
                        totalKm: metersToKm(Number(trip.road_matched_distance_meters || trip.recorded_distance_meters || 0)),
                        recordedKm: metersToKm(Number(trip.recorded_distance_meters || 0)),
                        roadMatchedKm: metersToKm(Number(trip.road_matched_distance_meters || trip.recorded_distance_meters || 0)),
                        sessionExpired: true,
                    };
                }
            }
            catch {
                // Non-blocking guard if optional tables unavailable
            }
            // 2. Insert incoming points idempotently by deterministic UUID so offline retries NEVER double-count
            const newlyInsertedIds = new Set();
            const acknowledgedIds = [];
            for (const pt of sortedPoints) {
                const rawPointId = pt.id ? String(pt.id) : crypto.randomUUID();
                const pointUuid = toDeterministicUuid(rawPointId);
                const capturedAt = pt.recordedAt || new Date().toISOString();
                const insertRes = await client.query(`INSERT INTO public.field_location_points (
            id, trip_id, assignment_id, employee_id, recorded_at, latitude, longitude,
            accuracy, speed, heading, altitude, battery_level, synced_offline,
            distance_from_prev_meters, is_rejected, rejection_reason, source, company_id
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 0, FALSE, NULL, $14, $15)
          ON CONFLICT (id) DO NOTHING
          RETURNING id`, [
                    pointUuid,
                    tripId,
                    trip.assignment_id,
                    trip.employee_id,
                    capturedAt,
                    pt.latitude,
                    pt.longitude,
                    pt.accuracy ?? null,
                    pt.speed ?? 0,
                    pt.heading ?? null,
                    pt.altitude ?? null,
                    pt.batteryLevel ?? null,
                    pt.syncedOffline ?? false,
                    pt.source || 'browser_watch',
                    trip.company_id || 'company-a',
                ]);
                if (insertRes.rows.length > 0) {
                    newlyInsertedIds.add(pointUuid);
                }
                acknowledgedIds.push(rawPointId);
            }
            // 3. Recompute session deterministically from ALL stored points in capture-time order (`recorded_at ASC`)
            //    so delayed offline batches & out-of-order replays produce exact, deduplicated confirmed KM.
            const allPtsRes = await client.query(`SELECT * FROM public.field_location_points
         WHERE trip_id = $1
         ORDER BY recorded_at ASC, id ASC`, [tripId]);
            const allSessionPoints = allPtsRes.rows.map((r) => this.mapLocationPointRow(r));
            const metrics = recomputeSessionMetricsFromPoints(allSessionPoints);
            // Persist updated rejection flags & per-leg distances for any point whose evaluation changed
            let batchAccepted = 0;
            for (const existingRow of allPtsRes.rows) {
                const ptId = String(existingRow.id);
                const evalPt = metrics.evaluatedById.get(ptId);
                if (!evalPt)
                    continue;
                if (newlyInsertedIds.has(ptId) && !evalPt.isRejected) {
                    batchAccepted++;
                }
                const prevRejected = Boolean(existingRow.is_rejected);
                const prevReason = existingRow.rejection_reason || null;
                const prevDist = Number(existingRow.distance_from_prev_meters || 0);
                const nextReason = evalPt.rejectionReason || null;
                if (newlyInsertedIds.has(ptId) ||
                    prevRejected !== evalPt.isRejected ||
                    prevReason !== nextReason ||
                    Math.abs(prevDist - evalPt.distanceFromPrevMeters) >= 0.5) {
                    await client.query(`UPDATE public.field_location_points
                SET is_rejected = $2,
                    rejection_reason = $3,
                    distance_from_prev_meters = $4
              WHERE id = $1`, [ptId, evalPt.isRejected, nextReason, evalPt.distanceFromPrevMeters]);
                }
            }
            const prevAccepted = metrics.latestValidFix;
            const recordedMeters = metrics.recordedDistanceMeters;
            const roadMatchedMeters = metrics.recordedDistanceMeters;
            const unverifiedMeters = metrics.unverifiedDistanceMeters;
            const rawCount = metrics.rawCount;
            const acceptedCount = metrics.validFixCount;
            const rejectedCount = metrics.rejectedCount;
            const lastSpeed = metrics.lastSpeedKmh;
            const lastRecordedAt = metrics.latestValidFix?.recordedAt ||
                (trip.last_gps_update instanceof Date
                    ? trip.last_gps_update.toISOString()
                    : trip.last_gps_update || new Date().toISOString());
            // 4. Compute final Confirmed KM (strictly excluding unverified gaps, drift, duplicates, and jumps)
            const finalKm = metrics.confirmedKm;
            let trackingStatus = lastSpeed > 3 ? 'Travelling' : 'Stationary';
            // 5. Geofence arrival detection against assigned client destination
            if (trip.assignment_id && prevAccepted) {
                try {
                    const assignRes = await client.query(`SELECT site_lat, site_lng, allowed_radius_meters, customer_site_name, site_address 
             FROM public.field_duty_assignments WHERE id = $1`, [trip.assignment_id]);
                    if (assignRes.rows.length > 0) {
                        const assign = assignRes.rows[0];
                        if (assign.site_lat && assign.site_lng) {
                            const distToSite = calculateHaversineMeters(prevAccepted.latitude, prevAccepted.longitude, Number(assign.site_lat), Number(assign.site_lng));
                            const fenceRadius = Number(assign.allowed_radius_meters) || 150;
                            if (distToSite <= fenceRadius) {
                                trackingStatus = 'Arrived at destination';
                                const stopCheck = await client.query(`SELECT id FROM public.field_visit_stops WHERE trip_id = $1 AND stop_type = 'Client Site Arrival' LIMIT 1`, [tripId]);
                                if (stopCheck.rows.length === 0) {
                                    await client.query(`INSERT INTO public.field_visit_stops (
                      trip_id, assignment_id, employee_id, stop_type, latitude, longitude, address, arrived_at, duration_seconds
                    ) VALUES ($1, $2, $3, 'Client Site Arrival', $4, $5, $6, NOW(), 0)`, [
                                        tripId,
                                        trip.assignment_id,
                                        trip.employee_id,
                                        prevAccepted.latitude,
                                        prevAccepted.longitude,
                                        assign.site_address || assign.customer_site_name || 'Assigned Client Site',
                                    ]);
                                    await client.query(`UPDATE public.field_trip_sessions SET stop_count = stop_count + 1 WHERE id = $1`, [tripId]);
                                }
                            }
                        }
                    }
                }
                catch (fenceErr) {
                    console.warn('[trackingRepository] Geofence check warning:', fenceErr);
                }
            }
            const accurate = deriveAccurateGpsStatus({
                tripStatus: trip.status,
                trackingStatus,
                lastGpsUpdate: lastRecordedAt,
                speedKmh: lastSpeed,
                accuracyMeters: metrics.latestValidFix?.accuracy,
            });
            const gpsQuality = metrics.gpsQuality;
            await client.query(`UPDATE public.field_trip_sessions SET
          total_km = $1,
          recorded_distance_meters = $2,
          road_matched_distance_meters = $3,
          unverified_distance_meters = $4,
          raw_points_count = $5,
          accepted_points_count = $6,
          rejected_points_count = $7,
          tracking_status = $8,
          last_gps_update = $9,
          gps_status = $10,
          gps_quality = $11,
          updated_at = NOW()
        WHERE id = $12`, [
                finalKm,
                Math.round(recordedMeters),
                Math.round(roadMatchedMeters),
                Math.round(unverifiedMeters),
                rawCount,
                acceptedCount,
                rejectedCount,
                accurate.trackingStatus,
                lastRecordedAt,
                accurate.gpsStatus,
                gpsQuality,
                tripId,
            ]);
            // Auto-resolve open alerts ONLY for the affected tracker(s) confirming a valid live recovery fix
            // captured at or after the alert's last_seen_at timestamp (old offline points never falsely resolve newer alerts).
            const resolvedAlertIds = [];
            const ackIdSet = new Set(acknowledgedIds.map((id) => toDeterministicUuid(id)));
            const latestRecoveryBySource = new Map();
            for (const existingRow of allPtsRes.rows) {
                const ptId = String(existingRow.id);
                if (!ackIdSet.has(ptId))
                    continue;
                const evalPt = metrics.evaluatedById.get(ptId);
                if (!evalPt || evalPt.isRejected)
                    continue;
                if (!isLiveTrackerPointSource(evalPt.point.source))
                    continue;
                const src = normalizeTrackingSource(evalPt.point.source);
                if (src === 'unknown')
                    continue;
                const prevRec = latestRecoveryBySource.get(src);
                if (!prevRec ||
                    new Date(evalPt.point.recordedAt).getTime() >= new Date(prevRec.recordedAt).getTime()) {
                    latestRecoveryBySource.set(src, {
                        recordedAt: evalPt.point.recordedAt,
                        latitude: evalPt.point.latitude,
                        longitude: evalPt.point.longitude,
                        accuracy: evalPt.point.accuracy,
                    });
                }
            }
            if (latestRecoveryBySource.size > 0) {
                await client.query('SAVEPOINT sp_alert_autorecovery');
                try {
                    for (const [src, fix] of latestRecoveryBySource.entries()) {
                        const ids = await this.autoResolveOpenAlertsTx(client, {
                            employeeId: trip.employee_id,
                            tripId,
                            trackingSource: src,
                            occurredAt: fix.recordedAt,
                            latitude: fix.latitude,
                            longitude: fix.longitude,
                            accuracyMeters: fix.accuracy,
                            eventKind: 'auto_resolved',
                            resolvedReason: 'Auto-resolved on tracker recovery',
                        });
                        resolvedAlertIds.push(...ids);
                    }
                    await client.query('RELEASE SAVEPOINT sp_alert_autorecovery');
                }
                catch {
                    await client.query('ROLLBACK TO SAVEPOINT sp_alert_autorecovery');
                }
            }
            return {
                added: newlyInsertedIds.size,
                batchAccepted,
                accepted: acceptedCount,
                validFixCount: acceptedCount,
                distancePending: metrics.distancePending,
                totalKm: finalKm,
                confirmedKm: finalKm,
                recordedKm: metersToKm(recordedMeters),
                roadMatchedKm: metersToKm(roadMatchedMeters),
                acknowledgedIds,
                latestFixAt: metrics.latestValidFix?.recordedAt || null,
                latestLat: metrics.latestValidFix ? metrics.latestValidFix.latitude : null,
                latestLng: metrics.latestValidFix ? metrics.latestValidFix.longitude : null,
                latestAccuracyMeters: metrics.latestValidFix?.accuracy ?? null,
                gpsStatus: accurate.gpsStatus,
                trackingStatus: accurate.trackingStatus,
                resolvedAlertsCount: resolvedAlertIds.length,
                resolvedAlertIds,
            };
        });
    }
    async endTrip(tripId, endLat, endLng, endAddress, totalKmOverride, companyId) {
        const resolvedTripId = toDeterministicUuid(tripId);
        const hasInputEndCoords = isValidGpsCoordinate(endLat, endLng);
        const resolvedEndAddress = !isGenericLocationLabel(endAddress)
            ? String(endAddress).trim()
            : (hasInputEndCoords ? await reverseGeocodeCoordinates(endLat, endLng) : null) ||
                endAddress ||
                'Destination Site';
        return withTransaction(async (client) => {
            const tripParams = [resolvedTripId];
            const tripCompanyClause = companyId ? (tripParams.push(companyId), ` AND company_id = $2`) : '';
            const tripRes = await client.query(`SELECT * FROM public.field_trip_sessions WHERE id = $1${tripCompanyClause} FOR UPDATE`, tripParams);
            if (tripRes.rows.length === 0)
                return null;
            const trip = tripRes.rows[0];
            // Add final arrival point if valid coordinates provided (validated through GPS Accuracy Engine)
            const hasValidEndCoords = typeof endLat === 'number' &&
                typeof endLng === 'number' &&
                Number.isFinite(endLat) &&
                Number.isFinite(endLng) &&
                !(Math.abs(endLat) < 0.0001 && Math.abs(endLng) < 0.0001);
            if (hasValidEndCoords) {
                const lastPtRes = await client.query(`SELECT * FROM public.field_location_points
           WHERE trip_id = $1 AND is_rejected = FALSE
           ORDER BY recorded_at DESC LIMIT 1`, [resolvedTripId]);
                const prevAccepted = lastPtRes.rows[0] ? this.mapLocationPointRow(lastPtRes.rows[0]) : null;
                const validation = validateLocationPoint({
                    latitude: endLat,
                    longitude: endLng,
                    accuracy: 15,
                    recordedAt: new Date().toISOString(),
                }, prevAccepted);
                await client.query(`INSERT INTO public.field_location_points (
            trip_id, assignment_id, employee_id, recorded_at, latitude, longitude,
            accuracy, speed, distance_from_prev_meters, is_rejected, rejection_reason, source, company_id
          ) VALUES ($1, $2, $3, NOW(), $4, $5, 15, $6, $7, $8, $9, 'destination_arrival', $10)`, [
                    resolvedTripId,
                    trip.assignment_id,
                    trip.employee_id,
                    endLat,
                    endLng,
                    validation.calculatedSpeedKmh,
                    validation.distanceFromPrevMeters,
                    !validation.accepted,
                    validation.rejectionReason || null,
                    trip.company_id || 'company-a',
                ]);
            }
            const endPtsRes = await client.query(`SELECT * FROM public.field_location_points
         WHERE trip_id = $1
         ORDER BY recorded_at ASC, id ASC`, [resolvedTripId]);
            const endMetrics = recomputeSessionMetricsFromPoints(endPtsRes.rows.map((r) => this.mapLocationPointRow(r)));
            const calculatedFinalKm = endMetrics.confirmedKm;
            const finalKm = totalKmOverride !== undefined ? totalKmOverride : calculatedFinalKm;
            const finalLastGps = endMetrics.latestValidFix?.recordedAt || trip.last_gps_update || new Date().toISOString();
            const updateSql = `
        UPDATE public.field_trip_sessions SET
          end_lat = COALESCE($1, end_lat),
          end_lng = COALESCE($2, end_lng),
          end_address = $3,
          trip_end_time = NOW(),
          total_km = $4,
          recorded_distance_meters = $5,
          road_matched_distance_meters = $5,
          unverified_distance_meters = $6,
          raw_points_count = $7,
          accepted_points_count = $8,
          rejected_points_count = $9,
          gps_quality = $10,
          last_gps_update = $11,
          status = 'Completed',
          tracking_status = 'Completed',
          gps_status = 'GPS Off',
          updated_at = NOW()
        WHERE id = $12
        RETURNING *
      `;
            const completedRes = await client.query(updateSql, [
                hasValidEndCoords ? endLat : null,
                hasValidEndCoords ? endLng : null,
                resolvedEndAddress,
                finalKm,
                Math.round(endMetrics.recordedDistanceMeters),
                Math.round(endMetrics.unverifiedDistanceMeters),
                endMetrics.rawCount,
                endMetrics.validFixCount,
                endMetrics.rejectedCount,
                endMetrics.gpsQuality,
                finalLastGps,
                resolvedTripId,
            ]);
            // Complete assignment
            if (trip.assignment_id) {
                await client.query(`UPDATE public.field_duty_assignments SET status = 'Completed', updated_at = NOW() WHERE id = $1`, [trip.assignment_id]);
            }
            // Close any open alerts tied to this completed duty session and preserve session_closed event history
            await client.query('SAVEPOINT sp_end_trip_alerts');
            try {
                await this.closeSessionOpenAlertsTx(client, {
                    employeeId: trip.employee_id,
                    tripId: resolvedTripId,
                    occurredAt: new Date().toISOString(),
                    resolvedReason: 'Duty session ended',
                });
                await client.query('RELEASE SAVEPOINT sp_end_trip_alerts');
            }
            catch {
                await client.query('ROLLBACK TO SAVEPOINT sp_end_trip_alerts');
            }
            return this.mapTripRow(completedRes.rows[0]);
        });
    }
    async autoResolveOpenAlertsTx(client, params) {
        const src = normalizeTrackingSource(params.trackingSource);
        const causeFilter = params.cause ? normalizeAlertCause(params.cause).cause : null;
        const openRes = await client.query(`SELECT id, trip_id, employee_id, tracking_source, cause, issue_start_time, last_seen_at
       FROM public.field_tracking_alerts
       WHERE employee_id = $1
         AND status = 'Open'
         AND (trip_id = $2::uuid OR trip_id IS NULL)
         AND (tracking_source = $3 OR tracking_source = 'unknown')
         AND ($4::text IS NULL OR cause = $4::text)
         AND COALESCE(last_seen_at, issue_start_time) <= $5::timestamptz
       FOR UPDATE`, [params.employeeId, params.tripId, src, causeFilter, params.occurredAt]);
        const resolvedIds = [];
        for (const row of openRes.rows) {
            await client.query(`UPDATE public.field_tracking_alerts
         SET status = 'Resolved',
             issue_end_time = $2::timestamptz,
             duration_minutes = GREATEST(0, ROUND(EXTRACT(EPOCH FROM ($2::timestamptz - issue_start_time)) / 60.0)::int),
             resolved_reason = $3,
             updated_at = NOW()
         WHERE id = $1`, [row.id, params.occurredAt, params.resolvedReason]);
            await client.query(`INSERT INTO public.field_tracking_alert_events (
           alert_id, trip_id, employee_id, company_id, event_kind, tracking_source, cause, reason,
           occurred_at, latitude, longitude, accuracy_meters
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::timestamptz, $10, $11, $12)`, [
                row.id,
                row.trip_id || params.tripId,
                row.employee_id,
                row.company_id || 'company-a',
                params.eventKind,
                src,
                row.cause || 'signal_interrupted',
                params.resolvedReason,
                params.occurredAt,
                params.latitude ?? null,
                params.longitude ?? null,
                params.accuracyMeters ?? null,
            ]);
            resolvedIds.push(row.id);
        }
        return resolvedIds;
    }
    async closeSessionOpenAlertsTx(client, params) {
        const openRes = await client.query(`SELECT id, trip_id, employee_id, company_id, tracking_source, cause, issue_start_time
       FROM public.field_tracking_alerts
       WHERE employee_id = $1
         AND status = 'Open'
         AND (trip_id = $2::uuid OR trip_id IS NULL)
       FOR UPDATE`, [params.employeeId, params.tripId]);
        const resolvedIds = [];
        for (const row of openRes.rows) {
            await client.query(`UPDATE public.field_tracking_alerts
         SET status = 'Resolved',
             issue_end_time = $2::timestamptz,
             duration_minutes = GREATEST(0, ROUND(EXTRACT(EPOCH FROM ($2::timestamptz - issue_start_time)) / 60.0)::int),
             resolved_reason = $3,
             updated_at = NOW()
         WHERE id = $1`, [row.id, params.occurredAt, params.resolvedReason]);
            await client.query(`INSERT INTO public.field_tracking_alert_events (
           alert_id, trip_id, employee_id, company_id, event_kind, tracking_source, cause, reason, occurred_at
         ) VALUES ($1, $2, $3, $4, 'session_closed', $5, $6, $7, $8::timestamptz)`, [
                row.id,
                row.trip_id || params.tripId,
                row.employee_id,
                row.company_id || 'company-a',
                row.tracking_source || 'unknown',
                row.cause || 'signal_interrupted',
                params.resolvedReason,
                params.occurredAt,
            ]);
            resolvedIds.push(row.id);
        }
        return resolvedIds;
    }
    /**
     * Records a truthful GPS interruption / tracking gap on an active tracking session
     * WITHOUT fabricating any route coordinates or inflating Travel KM.
     *
     * Deduplication & history invariants:
     * - Strictly ONE open alert per (employee, duty session, tracking source, cause).
     * - Repeated occurrences update last_seen_at & repeat_count on the same open row.
     * - Upload retries (duplicate eventId, or legacy exact timestamp + reason match) are
     *   idempotent and never double-count repeat_count or event history.
     * - If the prior alert was resolved, a subsequent occurrence opens a brand-new alert row.
     * - Full immutable occurrence history is preserved in public.field_tracking_alert_events.
     */
    async recordTrackingGap(tripId, reason, occurredAt, options) {
        await ensureGpsAlertSchemaAndConsolidate();
        const resolvedTripId = toDeterministicUuid(tripId);
        const hasGapCols = await hasDatabaseColumn('field_trip_sessions', 'tracking_gaps_count').catch(() => false);
        const cleanReason = String(reason || 'GPS signal interrupted').trim().slice(0, 300);
        const parsedTs = occurredAt ? new Date(occurredAt) : new Date();
        const gapTimestamp = Number.isNaN(parsedTs.getTime()) ? new Date().toISOString() : parsedTs.toISOString();
        const trackingSource = normalizeTrackingSource(options?.trackingSource, cleanReason);
        const { cause, alertType } = normalizeAlertCause(options?.cause, cleanReason);
        const cleanEventId = options?.eventId ? String(options.eventId).trim().slice(0, 128) : null;
        return withTransaction(async (client) => {
            const tripRes = await client.query(`SELECT * FROM public.field_trip_sessions WHERE id = $1 FOR UPDATE`, [resolvedTripId]);
            if (tripRes.rows.length === 0)
                return null;
            const trip = tripRes.rows[0];
            // 1. Upload retry idempotency check (explicit eventId OR legacy exact timestamp+reason replay)
            let duplicateAlertId = null;
            if (cleanEventId) {
                const dupRes = await client.query(`SELECT alert_id FROM public.field_tracking_alert_events
           WHERE employee_id = $1
             AND COALESCE(trip_id, $2::uuid) = $3::uuid
             AND event_id = $4
           LIMIT 1`, [trip.employee_id, ZERO_UUID, resolvedTripId, cleanEventId]);
                if (dupRes.rows.length > 0) {
                    duplicateAlertId = dupRes.rows[0].alert_id;
                }
            }
            else {
                const dupRes = await client.query(`SELECT alert_id FROM public.field_tracking_alert_events
           WHERE employee_id = $1
             AND COALESCE(trip_id, $2::uuid) = $3::uuid
             AND event_kind = 'interruption'
             AND tracking_source = $4
             AND cause = $5
             AND ABS(EXTRACT(EPOCH FROM (occurred_at - $6::timestamptz))) <= 0.5
             AND COALESCE(reason, '') = $7
           LIMIT 1`, [trip.employee_id, ZERO_UUID, resolvedTripId, trackingSource, cause, gapTimestamp, cleanReason]);
                if (dupRes.rows.length > 0) {
                    duplicateAlertId = dupRes.rows[0].alert_id;
                }
            }
            if (duplicateAlertId) {
                const existingAlert = await this.getAlertByIdTx(client, duplicateAlertId);
                return {
                    trip: this.mapTripRow(trip),
                    alert: existingAlert,
                    deduplicatedRetry: true,
                    createdNewAlert: false,
                };
            }
            // 2. Update trip status truthfully
            const updateSql = hasGapCols
                ? `UPDATE public.field_trip_sessions
           SET gps_status = 'GPS Interrupted',
               tracking_status = 'Signal Interrupted',
               gps_quality = 'GPS Gaps Detected',
               tracking_gaps_count = COALESCE(tracking_gaps_count, 0) + 1,
               last_gap_reason = $2,
               updated_at = NOW()
           WHERE id = $1
           RETURNING *`
                : `UPDATE public.field_trip_sessions
           SET gps_status = 'GPS Interrupted',
               tracking_status = 'Signal Interrupted',
               gps_quality = 'GPS Gaps Detected',
               notes = CASE
                 WHEN COALESCE(notes, '') = '' THEN $2
                 ELSE notes || ' | ' || $2
               END,
               updated_at = NOW()
           WHERE id = $1
           RETURNING *`;
            const updatedRes = await client.query(updateSql, [resolvedTripId, cleanReason]);
            // Resolve actual last known location/coords for the alert (never overwrite address with error reason)
            let lastKnownLat = options?.latitude ?? null;
            let lastKnownLng = options?.longitude ?? null;
            if (lastKnownLat === null || lastKnownLng === null) {
                const lastPtRes = await client.query(`SELECT latitude, longitude FROM public.field_location_points
           WHERE trip_id = $1 AND is_rejected = FALSE
           ORDER BY recorded_at DESC LIMIT 1`, [resolvedTripId]);
                if (lastPtRes.rows[0]) {
                    lastKnownLat = Number(lastPtRes.rows[0].latitude);
                    lastKnownLng = Number(lastPtRes.rows[0].longitude);
                }
                else if (isValidGpsCoordinate(Number(trip.start_lat), Number(trip.start_lng))) {
                    lastKnownLat = Number(trip.start_lat);
                    lastKnownLng = Number(trip.start_lng);
                }
            }
            const lastKnownLocation = !isGenericLocationLabel(trip.start_address)
                ? String(trip.start_address).trim()
                : null;
            // 3. Upsert into ONE open alert per (employee_id, trip_id, tracking_source, cause)
            let alertId = null;
            let createdNewAlert = false;
            await client.query('SAVEPOINT sp_gap_alert');
            try {
                const existingOpenRes = await client.query(`SELECT id, issue_start_time, last_seen_at, repeat_count
           FROM public.field_tracking_alerts
           WHERE employee_id = $1
             AND COALESCE(trip_id, $2::uuid) = $3::uuid
             AND tracking_source = $4
             AND cause = $5
             AND status = 'Open'
           FOR UPDATE
           LIMIT 1`, [trip.employee_id, ZERO_UUID, resolvedTripId, trackingSource, cause]);
                if (existingOpenRes.rows.length > 0) {
                    const openRow = existingOpenRes.rows[0];
                    alertId = openRow.id;
                    await client.query(`UPDATE public.field_tracking_alerts
             SET issue_start_time = LEAST(issue_start_time, $2::timestamptz),
                 last_seen_at = GREATEST(COALESCE(last_seen_at, issue_start_time), $2::timestamptz),
                 repeat_count = COALESCE(repeat_count, 1) + 1,
                 duration_minutes = GREATEST(
                   0,
                   ROUND(
                     EXTRACT(EPOCH FROM (
                       GREATEST(COALESCE(last_seen_at, issue_start_time), $2::timestamptz)
                       - LEAST(issue_start_time, $2::timestamptz)
                     )) / 60.0
                   )::int
                 ),
                 alert_type = $3,
                 cause_message = $4,
                 last_known_location = COALESCE($5, last_known_location),
                 last_known_lat = COALESCE($6, last_known_lat),
                 last_known_lng = COALESCE($7, last_known_lng),
                 updated_at = NOW()
             WHERE id = $1`, [alertId, gapTimestamp, alertType, cleanReason, lastKnownLocation, lastKnownLat, lastKnownLng]);
                }
                else {
                    createdNewAlert = true;
                    const insRes = await client.query(`INSERT INTO public.field_tracking_alerts (
               trip_id, assignment_id, employee_id, alert_type, cause, cause_message,
               tracking_source, issue_start_time, last_seen_at, repeat_count, duration_minutes,
               last_known_location, last_known_lat, last_known_lng, status, company_id
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::timestamptz, $8::timestamptz, 1, 0, $9, $10, $11, 'Open', $12)
             RETURNING id`, [
                        resolvedTripId,
                        trip.assignment_id || null,
                        trip.employee_id,
                        alertType,
                        cause,
                        cleanReason,
                        trackingSource,
                        gapTimestamp,
                        lastKnownLocation,
                        lastKnownLat,
                        lastKnownLng,
                        trip.company_id || 'company-a',
                    ]);
                    alertId = insRes.rows[0]?.id ?? null;
                }
                // Preserve immutable event occurrence
                if (alertId) {
                    await client.query(`INSERT INTO public.field_tracking_alert_events (
               alert_id, trip_id, employee_id, event_id, event_kind, tracking_source, cause, reason,
               occurred_at, latitude, longitude, accuracy_meters, company_id
             ) VALUES ($1, $2, $3, $4, 'interruption', $5, $6, $7, $8::timestamptz, $9, $10, $11, $12)`, [
                        alertId,
                        resolvedTripId,
                        trip.employee_id,
                        cleanEventId,
                        trackingSource,
                        cause,
                        cleanReason,
                        gapTimestamp,
                        lastKnownLat,
                        lastKnownLng,
                        options?.accuracyMeters ?? null,
                        trip.company_id || 'company-a',
                    ]);
                }
                await client.query('RELEASE SAVEPOINT sp_gap_alert');
            }
            catch (alertErr) {
                await client.query('ROLLBACK TO SAVEPOINT sp_gap_alert');
                console.warn('[TrackingRepository] gap alert upsert warning:', alertErr);
            }
            const hydratedAlert = alertId ? await this.getAlertByIdTx(client, alertId) : null;
            return {
                trip: this.mapTripRow(updatedRes.rows[0]),
                alert: hydratedAlert,
                deduplicatedRetry: false,
                createdNewAlert,
            };
        });
    }
    /**
     * Explicitly records confirmed recovery from an affected tracker (auto-resolving its open alerts).
     */
    async recordTrackingRecovery(tripId, params) {
        await ensureGpsAlertSchemaAndConsolidate();
        const resolvedTripId = toDeterministicUuid(tripId);
        const parsedTs = params.occurredAt ? new Date(params.occurredAt) : new Date();
        const recoveryTimestamp = Number.isNaN(parsedTs.getTime()) ? new Date().toISOString() : parsedTs.toISOString();
        return withTransaction(async (client) => {
            const tripRes = await client.query(`SELECT * FROM public.field_trip_sessions WHERE id = $1 FOR UPDATE`, [resolvedTripId]);
            if (tripRes.rows.length === 0)
                return null;
            const trip = tripRes.rows[0];
            const resolvedAlertIds = await this.autoResolveOpenAlertsTx(client, {
                employeeId: trip.employee_id,
                tripId: resolvedTripId,
                trackingSource: params.trackingSource,
                occurredAt: recoveryTimestamp,
                cause: params.cause,
                latitude: params.latitude,
                longitude: params.longitude,
                accuracyMeters: params.accuracyMeters,
                eventKind: 'auto_resolved',
                resolvedReason: params.reason || 'Auto-resolved on tracker recovery',
            });
            if (resolvedAlertIds.length > 0 && trip.status === 'Active') {
                await client.query(`UPDATE public.field_trip_sessions
           SET gps_status = 'Active',
               tracking_status = 'Stationary',
               updated_at = NOW()
           WHERE id = $1`, [resolvedTripId]);
            }
            return { resolvedAlertIds, resolvedCount: resolvedAlertIds.length };
        });
    }
    async getAlertByIdTx(client, alertId) {
        const res = await client.query(`SELECT a.*, e.employee_id AS employee_code, TRIM(CONCAT(e.first_name, ' ', e.last_name)) AS employee_name, d.name AS department
       FROM public.field_tracking_alerts a
       LEFT JOIN public.employees e ON e.id = a.employee_id
       LEFT JOIN public.departments d ON d.id = e.department_id
       WHERE a.id = $1`, [alertId]);
        if (res.rows.length === 0)
            return null;
        const eventsRes = await client.query(`SELECT * FROM public.field_tracking_alert_events
       WHERE alert_id = $1
       ORDER BY occurred_at ASC, created_at ASC`, [alertId]);
        return this.mapAlertRow(res.rows[0], eventsRes.rows);
    }
    mapAlertRow(r, eventRows = []) {
        const events = (eventRows || []).map((ev) => ({
            id: ev.id,
            alertId: ev.alert_id,
            tripId: ev.trip_id || undefined,
            employeeId: r.employee_code || ev.employee_id,
            eventId: ev.event_id || undefined,
            eventKind: ev.event_kind || 'interruption',
            trackingSource: ev.tracking_source || 'unknown',
            cause: ev.cause || 'signal_interrupted',
            reason: ev.reason || undefined,
            occurredAt: ev.occurred_at instanceof Date ? ev.occurred_at.toISOString() : ev.occurred_at,
            latitude: ev.latitude !== null && ev.latitude !== undefined ? Number(ev.latitude) : undefined,
            longitude: ev.longitude !== null && ev.longitude !== undefined ? Number(ev.longitude) : undefined,
            accuracyMeters: ev.accuracy_meters !== null && ev.accuracy_meters !== undefined ? Number(ev.accuracy_meters) : undefined,
            createdAt: ev.created_at instanceof Date ? ev.created_at.toISOString() : ev.created_at,
        }));
        const issueStartIso = r.issue_start_time instanceof Date ? r.issue_start_time.toISOString() : r.issue_start_time;
        const lastSeenIso = r.last_seen_at instanceof Date
            ? r.last_seen_at.toISOString()
            : r.last_seen_at || issueStartIso;
        const issueEndIso = r.issue_end_time instanceof Date ? r.issue_end_time.toISOString() : r.issue_end_time || undefined;
        return {
            id: r.id,
            tripId: r.trip_id || undefined,
            assignmentId: r.assignment_id || undefined,
            employeeId: r.employee_code || r.employee_id,
            employeeName: r.employee_name || 'Staff',
            department: r.department || 'Operations',
            alertType: r.alert_type,
            cause: r.cause || normalizeAlertCause(null, r.cause_message || r.last_known_location, r.alert_type).cause,
            causeMessage: r.cause_message || undefined,
            trackingSource: r.tracking_source || 'unknown',
            issueStartTime: issueStartIso,
            lastSeenAt: lastSeenIso,
            repeatCount: Number(r.repeat_count || 1),
            issueEndTime: issueEndIso,
            durationMinutes: r.duration_minutes !== null && r.duration_minutes !== undefined ? Number(r.duration_minutes) : undefined,
            resolvedReason: r.resolved_reason || undefined,
            lastKnownLocation: r.last_known_location || undefined,
            lastKnownLat: r.last_known_lat !== null && r.last_known_lat !== undefined ? Number(r.last_known_lat) : undefined,
            lastKnownLng: r.last_known_lng !== null && r.last_known_lng !== undefined ? Number(r.last_known_lng) : undefined,
            status: r.status,
            events,
            createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at,
            updatedAt: r.updated_at instanceof Date ? r.updated_at.toISOString() : r.updated_at,
        };
    }
    async getTrips(filters) {
        try {
            const companyId = filters?.companyId ? String(filters.companyId).trim() : 'company-a';
            const conditions = [];
            const values = [];
            let idx = 1;
            if (filters?.employeeId) {
                let empUuid = filters.employeeId;
                if (!isUuid(empUuid)) {
                    const emp = await employeeRepository.getEmployeeById(empUuid, companyId);
                    if (emp?.id)
                        empUuid = emp.id;
                }
                conditions.push(`(ts.employee_id::text = $${idx} OR e.employee_id = $${idx})`);
                values.push(empUuid);
                idx++;
            }
            if (filters?.status) {
                conditions.push(`LOWER(ts.status) = LOWER($${idx})`);
                values.push(filters.status);
                idx++;
            }
            else {
                conditions.push(`ts.status NOT IN ('Cancelled') AND COALESCE(ts.tracking_status, '') != 'Merged into canonical session'`);
            }
            conditions.push(`ts.company_id = $${idx}`);
            values.push(companyId);
            idx++;
            const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
            const hasAttLocationCols = await hasDatabaseColumn('attendance_records', 'check_in_address').catch(() => false);
            const attendanceSelectSql = hasAttLocationCols
                ? `
          ar.check_in AS ar_check_in,
          ar.check_out AS ar_check_out,
          ar.check_in_lat AS ar_check_in_lat,
          ar.check_in_lng AS ar_check_in_lng,
          ar.check_in_address AS ar_check_in_address,
          ar.check_out_lat AS ar_check_out_lat,
          ar.check_out_lng AS ar_check_out_lng,
          ar.check_out_address AS ar_check_out_address,
        `
                : `
          ar.check_in AS ar_check_in,
          ar.check_out AS ar_check_out,
          NULL::double precision AS ar_check_in_lat,
          NULL::double precision AS ar_check_in_lng,
          NULL::text AS ar_check_in_address,
          NULL::double precision AS ar_check_out_lat,
          NULL::double precision AS ar_check_out_lng,
          NULL::text AS ar_check_out_address,
        `;
            const sql = `
        SELECT 
          ts.*,
          ${attendanceSelectSql}
          COALESCE(e.employee_id, ts.employee_id::text) AS employee_code,
          TRIM(CONCAT(e.first_name, ' ', e.last_name)) AS employee_name,
          e.avatar_url AS employee_avatar,
          COALESCE(fa.department, d.name, 'Operations') AS department,
          CASE 
            WHEN ts.is_permanent_field THEN 'Permanent Field'
            ELSE COALESCE(fa.duty_type, 'Site Visit')
          END AS duty_type,
          COALESCE(fa.customer_site_name, 'Regular Field Duty') AS customer_site_name,
          COALESCE(ts.gps_quality, 
            CASE 
              WHEN ts.raw_points_count = 0 THEN 'No GPS Data'
              WHEN ts.accepted_points_count <= 1 THEN 'Insufficient GPS Data'
              WHEN ts.unverified_distance_meters > 0 THEN 'GPS Gaps Detected'
              WHEN ts.accepted_points_count >= 5 THEN 'Good GPS Data'
              ELSE 'Partial GPS Data'
            END
          ) AS derived_gps_quality,
          (
            SELECT COALESCE(json_agg(json_build_object(
              'id', cfa.id,
              'employeeId', COALESCE(e.employee_id, cfa.employee_id::text),
              'employeeName', TRIM(CONCAT(e.first_name, ' ', e.last_name)),
              'department', COALESCE(cfa.department, d.name, 'Operations'),
              'dutyType', cfa.duty_type,
              'customerSiteName', cfa.customer_site_name,
              'siteAddress', cfa.site_address,
              'purpose', cfa.purpose,
              'status', cfa.status
            )), '[]'::json)
            FROM public.field_duty_assignments cfa
            WHERE (cfa.canonical_session_id = ts.id OR cfa.id = ts.assignment_id)
              AND cfa.status NOT IN ('Archived', 'Cancelled')
              AND cfa.customer_site_name NOT IN ('Regular Field Duty')
          ) AS child_visits_json
        FROM public.field_trip_sessions ts
        LEFT JOIN public.employees e ON e.id = ts.employee_id
        LEFT JOIN public.departments d ON d.id = e.department_id
        LEFT JOIN public.field_duty_assignments fa ON fa.id = ts.assignment_id
        LEFT JOIN public.attendance_records ar ON ar.id = ts.attendance_record_id
        ${whereClause}
        ORDER BY ts.trip_start_time DESC
      `;
            const result = await query(sql, values);
            const validRows = result.rows.filter((row) => row.status !== 'Cancelled' && row.tracking_status !== 'Merged into canonical session');
            // Batch-fetch all GPS breadcrumbs in ONE query instead of N+1 per-trip queries
            const pointsByTripId = new Map();
            const tripIds = validRows.map((row) => row.id).filter(Boolean);
            if (tripIds.length > 0) {
                const ptsRes = await query(`SELECT * FROM public.field_location_points WHERE trip_id = ANY($1::uuid[]) ORDER BY trip_id, recorded_at ASC`, [tripIds]);
                for (const p of ptsRes.rows) {
                    const tid = String(p.trip_id);
                    const list = pointsByTripId.get(tid);
                    const mappedPoint = this.mapLocationPointRow(p);
                    if (list)
                        list.push(mappedPoint);
                    else
                        pointsByTripId.set(tid, [mappedPoint]);
                }
            }
            const tripsAttCfg = await settingsRepository.getAttendanceConfig().catch(() => ({
                attendanceDayStartTime: DEFAULT_ATTENDANCE_DAY_START_TIME,
                attendanceTimezone: DEFAULT_ATTENDANCE_TIMEZONE,
            }));
            const trips = [];
            const permanentDateMap = new Map();
            const applyRecomputedMetricsToTrip = (target) => {
                if (!target.locationPoints || target.locationPoints.length === 0) {
                    const storedAccepted = Number(target.acceptedPointsCount || 0);
                    target.validFixCount = storedAccepted;
                    target.distancePending = storedAccepted < 2;
                    target.confirmedKm = target.distancePending ? 0 : Number(target.totalKm || 0);
                    target.totalKm = target.confirmedKm;
                    target.isPunchInOnly = storedAccepted <= 1;
                    const elapsedMin = target.lastGpsUpdate
                        ? (Date.now() - new Date(target.lastGpsUpdate).getTime()) / 60000
                        : Infinity;
                    target.isStale = target.status === 'Active' && (elapsedMin >= 15 || target.gpsStatus === 'Stale Location' || target.gpsStatus === 'Offline' || target.gpsStatus === 'GPS Interrupted');
                    return;
                }
                const m = recomputeSessionMetricsFromPoints(target.locationPoints);
                target.rawPointsCount = m.rawCount;
                target.acceptedPointsCount = m.validFixCount;
                target.rejectedPointsCount = m.rejectedCount;
                target.validFixCount = m.validFixCount;
                target.distancePending = m.distancePending;
                target.recordedDistanceMeters = Math.round(m.recordedDistanceMeters);
                target.roadMatchedDistanceMeters = Math.round(m.recordedDistanceMeters);
                target.unverifiedDistanceMeters = Math.round(m.unverifiedDistanceMeters);
                target.confirmedKm = m.confirmedKm;
                target.totalKm = m.confirmedKm;
                target.gpsQuality = m.gpsQuality;
                target.isPunchInOnly = m.isPunchInOnly;
                if (m.latestValidFix) {
                    target.latestFixAt = m.latestValidFix.recordedAt;
                    target.latestLat = m.latestValidFix.latitude;
                    target.latestLng = m.latestValidFix.longitude;
                    target.latestAccuracyMeters = m.latestValidFix.accuracy;
                    target.lastGpsUpdate = m.latestValidFix.recordedAt;
                }
                const accurate = deriveAccurateGpsStatus({
                    tripStatus: target.status,
                    trackingStatus: target.trackingStatus,
                    lastGpsUpdate: target.lastGpsUpdate,
                    speedKmh: m.lastSpeedKmh,
                    accuracyMeters: m.latestValidFix?.accuracy,
                });
                if (target.gpsStatus !== 'GPS Interrupted') {
                    target.gpsStatus = accurate.gpsStatus;
                }
                if (target.trackingStatus !== 'Signal Interrupted') {
                    target.trackingStatus = accurate.trackingStatus;
                }
                const elapsedMin = target.lastGpsUpdate
                    ? (Date.now() - new Date(target.lastGpsUpdate).getTime()) / 60000
                    : Infinity;
                target.isStale =
                    target.status === 'Active' &&
                        (elapsedMin >= 15 ||
                            target.gpsStatus === 'Stale Location' ||
                            target.gpsStatus === 'Offline' ||
                            target.gpsStatus === 'GPS Interrupted');
            };
            for (const row of validRows) {
                const trip = this.mapTripRow(row, {
                    uuid: row.employee_id,
                    code: row.employee_code,
                    name: row.employee_name,
                    dept: row.department,
                }, tripsAttCfg);
                trip.locationPoints = pointsByTripId.get(String(row.id)) || [];
                const tripDate = trip.tripStartTime
                    ? resolveAttendanceDayWindow(new Date(trip.tripStartTime), tripsAttCfg.attendanceDayStartTime, tripsAttCfg.attendanceTimezone).attendanceDate
                    : '';
                const empKey = String(trip.employeeId || '').trim().toLowerCase();
                if (trip.isPermanentField && tripDate && empKey) {
                    const canonicalKey = `${empKey}__${tripDate}`;
                    const existing = permanentDateMap.get(canonicalKey);
                    if (!existing) {
                        permanentDateMap.set(canonicalKey, trip);
                        trips.push(trip);
                    }
                    else {
                        // Merge child visits from duplicate into the canonical session
                        if (trip.childVisits && trip.childVisits.length > 0) {
                            const visitMap = new Map((existing.childVisits || []).map((v) => [v.id, v]));
                            trip.childVisits.forEach((v) => visitMap.set(v.id, v));
                            existing.childVisits = Array.from(visitMap.values());
                            existing.childVisitsCount = existing.childVisits.length;
                        }
                        // Merge location points without duplicates
                        if (trip.locationPoints && trip.locationPoints.length > 0) {
                            const pointIds = new Set((existing.locationPoints || []).map((p) => p.id));
                            trip.locationPoints.forEach((p) => {
                                if (!pointIds.has(p.id)) {
                                    existing.locationPoints.push(p);
                                    pointIds.add(p.id);
                                }
                            });
                            existing.locationPoints.sort((a, b) => new Date(a.recordedAt).getTime() - new Date(b.recordedAt).getTime());
                        }
                        // Adopt better start/end addresses & checkout details if existing is missing or generic
                        if (isGenericLocationLabel(existing.startAddress) && !isGenericLocationLabel(trip.startAddress)) {
                            existing.startAddress = trip.startAddress;
                        }
                        if (!existing.checkOutTime && trip.checkOutTime) {
                            existing.checkOutTime = trip.checkOutTime;
                            existing.tripEndTime = trip.tripEndTime || trip.checkOutTime;
                            existing.status = 'Completed';
                        }
                        if ((!existing.endLat || !existing.endLng) && trip.endLat && trip.endLng) {
                            existing.endLat = trip.endLat;
                            existing.endLng = trip.endLng;
                        }
                        if (isGenericLocationLabel(existing.endAddress) && !isGenericLocationLabel(trip.endAddress)) {
                            existing.endAddress = trip.endAddress;
                        }
                    }
                }
                else {
                    trips.push(trip);
                }
            }
            for (const t of trips) {
                applyRecomputedMetricsToTrip(t);
            }
            return trips;
        }
        catch (err) {
            console.error('[TrackingRepository] getTrips error:', err);
            return [];
        }
    }
    async getTripOwnerIdentifiers(tripId) {
        try {
            const normalizedTarget = toDeterministicUuid(tripId);
            const res = await query(`SELECT ts.employee_id AS employee_uuid,
                COALESCE(e.employee_id, ts.employee_id::text) AS employee_code,
                COALESCE(ts.company_id, e.company_id, 'company-a') AS company_id
           FROM public.field_trip_sessions ts
           LEFT JOIN public.employees e ON e.id = ts.employee_id
          WHERE ts.id = $1 OR ts.id::text = $2
          LIMIT 1`, [normalizedTarget, String(tripId)]);
            if (!res.rows[0])
                return null;
            return {
                employeeUuid: String(res.rows[0].employee_uuid || '').trim().toLowerCase(),
                employeeCode: String(res.rows[0].employee_code || '').trim().toLowerCase(),
                companyId: String(res.rows[0].company_id || 'company-a').trim().toLowerCase(),
            };
        }
        catch {
            return null;
        }
    }
    async getTripLocationPoints(tripId) {
        try {
            const resolvedTripId = toDeterministicUuid(tripId);
            const sql = `
        SELECT * FROM public.field_location_points 
        WHERE trip_id = $1 
        ORDER BY recorded_at ASC
      `;
            const res = await query(sql, [resolvedTripId]);
            return res.rows.map((p) => this.mapLocationPointRow(p));
        }
        catch (err) {
            console.error('[TrackingRepository] getTripLocationPoints error:', err);
            return [];
        }
    }
    async getAlerts(status, companyId = 'company-a') {
        try {
            await ensureGpsAlertSchemaAndConsolidate();
            const values = [];
            let whereClause;
            if (status) {
                values.push(status, companyId);
                whereClause = `WHERE LOWER(a.status) = LOWER($1) AND a.company_id = $2`;
            }
            else {
                values.push(null, companyId);
                whereClause = `WHERE ($1::text IS NULL) AND a.company_id = $2`;
            }
            const sql = `
        SELECT a.*, e.employee_id AS employee_code, TRIM(CONCAT(e.first_name, ' ', e.last_name)) AS employee_name, d.name AS department
        FROM public.field_tracking_alerts a
        LEFT JOIN public.employees e ON e.id = a.employee_id
        LEFT JOIN public.departments d ON d.id = e.department_id
        ${whereClause}
        ORDER BY
          CASE WHEN a.status = 'Open' THEN 0 ELSE 1 END,
          COALESCE(a.last_seen_at, a.issue_start_time, a.created_at) DESC,
          a.created_at DESC
      `;
            const res = await query(sql, values);
            if (res.rows.length === 0)
                return [];
            const alertIds = res.rows.map((r) => r.id);
            const eventsByAlertId = new Map();
            try {
                const evRes = await query(`SELECT * FROM public.field_tracking_alert_events
           WHERE alert_id = ANY($1::uuid[])
           ORDER BY occurred_at ASC, created_at ASC`, [alertIds]);
                for (const ev of evRes.rows) {
                    const list = eventsByAlertId.get(ev.alert_id) || [];
                    list.push(ev);
                    eventsByAlertId.set(ev.alert_id, list);
                }
            }
            catch {
                // Fallback if event table is unavailable in a minimal schema
            }
            return res.rows.map((r) => this.mapAlertRow(r, eventsByAlertId.get(r.id) || []));
        }
        catch (err) {
            console.error('[TrackingRepository] getAlerts error:', err);
            return [];
        }
    }
    async resolveAlert(alertId, companyId = 'company-a') {
        try {
            await ensureGpsAlertSchemaAndConsolidate();
            const resolvedAlertId = toDeterministicUuid(alertId);
            return withTransaction(async (client) => {
                const res = await client.query(`UPDATE public.field_tracking_alerts SET
             status = 'Resolved',
             issue_end_time = NOW(),
             duration_minutes = GREATEST(0, ROUND(EXTRACT(EPOCH FROM (NOW() - issue_start_time)) / 60.0)::int),
             resolved_reason = COALESCE(resolved_reason, 'Manually resolved'),
             updated_at = NOW()
           WHERE id = $1 AND company_id = $2
           RETURNING *`, [resolvedAlertId, companyId]);
                if (res.rows.length === 0)
                    return null;
                const r = res.rows[0];
                await client.query('SAVEPOINT sp_manual_resolve_evt');
                try {
                    await client.query(`INSERT INTO public.field_tracking_alert_events (
               alert_id, trip_id, employee_id, event_kind, tracking_source, cause, reason, occurred_at, company_id
             ) VALUES ($1, $2, $3, 'manual_resolved', $4, $5, 'Manually resolved', NOW(), $6)`, [r.id, r.trip_id || null, r.employee_id, r.tracking_source || 'unknown', r.cause || 'signal_interrupted', companyId]);
                    await client.query('RELEASE SAVEPOINT sp_manual_resolve_evt');
                }
                catch {
                    await client.query('ROLLBACK TO SAVEPOINT sp_manual_resolve_evt');
                }
                return this.getAlertByIdTx(client, r.id);
            });
        }
        catch (err) {
            console.error('[TrackingRepository] resolveAlert error:', err);
            return null;
        }
    }
    async getTrackingOverview(companyId = 'company-a') {
        try {
            await ensureGpsAlertSchemaAndConsolidate();
            const ovCfg = await settingsRepository.getAttendanceConfig().catch(() => ({
                attendanceDayStartTime: DEFAULT_ATTENDANCE_DAY_START_TIME,
                attendanceTimezone: DEFAULT_ATTENDANCE_TIMEZONE,
            }));
            const ovDay = resolveAttendanceDayWindow(new Date(), ovCfg.attendanceDayStartTime, ovCfg.attendanceTimezone);
            const activeRes = await query(`SELECT COUNT(DISTINCT employee_id) FROM public.field_trip_sessions
         WHERE company_id = $2
           AND status = 'Active'
           AND trip_start_time >= $1::timestamptz
           AND COALESCE(tracking_status, '') != 'Merged into canonical session'`, [ovDay.dayStartInstant.toISOString(), companyId]);
            const alertsRes = await query(`SELECT COUNT(DISTINCT (
           employee_id,
           COALESCE(trip_id, '00000000-0000-0000-0000-000000000000'::uuid),
           COALESCE(tracking_source, 'unknown'),
           COALESCE(cause, 'signal_interrupted')
         )) FROM public.field_tracking_alerts WHERE status = 'Open' AND company_id = $1`, [companyId]);
            // Count each canonical session strictly ONCE in the daily total (never double-count merged/duplicate rows)
            const totalKmRes = await query(`WITH canonical_today AS (
           SELECT DISTINCT ON (
             CASE WHEN is_permanent_field THEN employee_id::text ELSE id::text END
           )
             id,
             COALESCE(total_km, 0) AS total_km
           FROM public.field_trip_sessions
           WHERE company_id = $2
             AND trip_start_time >= $1::timestamptz
             AND status NOT IN ('Cancelled')
             AND COALESCE(tracking_status, '') != 'Merged into canonical session'
           ORDER BY
             CASE WHEN is_permanent_field THEN employee_id::text ELSE id::text END,
             accepted_points_count DESC NULLS LAST,
             updated_at DESC NULLS LAST
         )
         SELECT COALESCE(SUM(total_km), 0) AS total_km FROM canonical_today`, [ovDay.dayStartInstant.toISOString(), companyId]);
            // Unique field employees today: count distinct employees across active sessions or scheduled assignments (no duplicate counts for site visits)
            const uniqueEmpsRes = await query(`SELECT COUNT(DISTINCT emp_id) FROM (
           SELECT employee_id AS emp_id FROM public.field_trip_sessions WHERE company_id = $3 AND trip_start_time >= $1::timestamptz AND status != 'Cancelled'
           UNION
           SELECT employee_id AS emp_id FROM public.field_duty_assignments WHERE company_id = $3 AND $2::date >= start_date AND $2::date <= end_date AND status NOT IN ('Cancelled', 'Archived')
         ) u`, [ovDay.dayStartInstant.toISOString(), ovDay.attendanceDate, companyId]);
            return {
                fieldEmployeesToday: Number(uniqueEmpsRes.rows[0]?.count || 0),
                currentlyTravelling: Number(activeRes.rows[0]?.count || 0),
                gpsIssues: Number(alertsRes.rows[0]?.count || 0),
                totalKmToday: Math.round(Number(totalKmRes.rows[0]?.total_km || 0) * 100) / 100,
            };
        }
        catch (err) {
            console.error('[TrackingRepository] getTrackingOverview error:', err);
            return {
                fieldEmployeesToday: 0,
                currentlyTravelling: 0,
                gpsIssues: 0,
                totalKmToday: 0,
            };
        }
    }
    // --------------------------------------------------------------------------
    // Row Mappers
    // --------------------------------------------------------------------------
    mapTripRow(row, empInfo, attCfg) {
        // Use configured Attendance Day Cycle (default 05:00 AM Asia/Kolkata, NEVER OS local midnight)
        const dayStart = attCfg?.attendanceDayStartTime || DEFAULT_ATTENDANCE_DAY_START_TIME;
        const tz = attCfg?.attendanceTimezone || DEFAULT_ATTENDANCE_TIMEZONE;
        const nowDay = resolveAttendanceDayWindow(new Date(), dayStart, tz);
        const tripDay = row.trip_start_time ? resolveAttendanceDayWindow(new Date(row.trip_start_time), dayStart, tz) : null;
        const isPastDay = Boolean(tripDay && tripDay.attendanceDate < nowDay.attendanceDate);
        // For past attendance days with missing punch-out, status is 'Auto Closed' (never falsely claim Completed!)
        const effectiveStatus = (isPastDay && row.status === 'Active') ? 'Auto Closed' : row.status;
        const accurate = deriveAccurateGpsStatus({
            tripStatus: effectiveStatus,
            trackingStatus: row.tracking_status,
            lastGpsUpdate: row.last_gps_update,
        });
        const rawPoints = Number(row.raw_points_count) || 0;
        const acceptedPoints = Number(row.accepted_points_count) || 0;
        const unverifiedDist = Number(row.unverified_distance_meters) || 0;
        const derivedQuality = row.derived_gps_quality || row.gps_quality || (rawPoints === 0 ? 'No GPS Data' :
            acceptedPoints <= 1 ? 'Insufficient GPS Data' :
                unverifiedDist > 0 ? 'GPS Gaps Detected' :
                    acceptedPoints >= 5 ? 'Good GPS Data' : 'Partial GPS Data');
        const resolvedStartLat = row.start_lat !== null && row.start_lat !== undefined
            ? Number(row.start_lat)
            : row.ar_check_in_lat !== null && row.ar_check_in_lat !== undefined
                ? Number(row.ar_check_in_lat)
                : NaN;
        const resolvedStartLng = row.start_lng !== null && row.start_lng !== undefined
            ? Number(row.start_lng)
            : row.ar_check_in_lng !== null && row.ar_check_in_lng !== undefined
                ? Number(row.ar_check_in_lng)
                : NaN;
        const resolvedStartAddress = !isGenericLocationLabel(row.start_address)
            ? String(row.start_address).trim()
            : !isGenericLocationLabel(row.ar_check_in_address)
                ? String(row.ar_check_in_address).trim()
                : row.start_address || 'Origin';
        const resolvedEndLat = row.end_lat !== null && row.end_lat !== undefined
            ? Number(row.end_lat)
            : row.ar_check_out_lat !== null && row.ar_check_out_lat !== undefined
                ? Number(row.ar_check_out_lat)
                : undefined;
        const resolvedEndLng = row.end_lng !== null && row.end_lng !== undefined
            ? Number(row.end_lng)
            : row.ar_check_out_lng !== null && row.ar_check_out_lng !== undefined
                ? Number(row.ar_check_out_lng)
                : undefined;
        const resolvedEndAddress = !isGenericLocationLabel(row.end_address)
            ? String(row.end_address).trim()
            : !isGenericLocationLabel(row.ar_check_out_address)
                ? String(row.ar_check_out_address).trim()
                : row.end_address || undefined;
        return {
            id: row.id,
            assignmentId: row.assignment_id,
            employeeId: empInfo?.code || row.employee_code || row.employee_id,
            employeeName: empInfo?.name || row.employee_name || 'Staff',
            department: empInfo?.dept || row.department || 'Operations',
            dutyType: row.duty_type || (row.is_permanent_field ? 'Permanent Field' : 'Site Visit'),
            customerSiteName: row.customer_site_name || 'Regular Field Duty',
            tripStartTime: row.trip_start_time,
            tripEndTime: row.trip_end_time,
            startLat: resolvedStartLat,
            startLng: resolvedStartLng,
            startAddress: resolvedStartAddress,
            endLat: resolvedEndLat,
            endLng: resolvedEndLng,
            endAddress: resolvedEndAddress,
            totalKm: Number(row.total_km) || 0,
            recordedDistanceMeters: Number(row.recorded_distance_meters) || 0,
            roadMatchedDistanceMeters: row.road_matched_distance_meters ? Number(row.road_matched_distance_meters) : undefined,
            unverifiedDistanceMeters: unverifiedDist,
            rawPointsCount: rawPoints,
            acceptedPointsCount: acceptedPoints,
            rejectedPointsCount: Number(row.rejected_points_count) || 0,
            status: effectiveStatus,
            isPermanentField: Boolean(row.is_permanent_field),
            attendanceRecordId: row.attendance_record_id,
            checkInTime: row.check_in_time || row.ar_check_in || undefined,
            checkOutTime: row.check_out_time || row.ar_check_out || undefined,
            locationPoints: [],
            childVisits: Array.isArray(row.child_visits_json) ? row.child_visits_json : [],
            childVisitsCount: Array.isArray(row.child_visits_json) ? row.child_visits_json.length : Number(row.child_visits_count || 0),
            gpsQuality: derivedQuality,
            gpsStatus: row.gps_status === 'GPS Interrupted' ? 'GPS Interrupted' : accurate.gpsStatus,
            trackingStatus: row.tracking_status === 'Signal Interrupted' ? 'Signal Interrupted' : accurate.trackingStatus,
            lastGpsUpdate: row.last_gps_update,
            trackingGapsCount: Number(row.tracking_gaps_count || 0),
            lastGapReason: row.last_gap_reason || undefined,
            notes: row.notes,
            createdAt: row.created_at,
            updatedAt: row.updated_at,
        };
    }
    mapLocationPointRow(row) {
        return {
            id: row.id,
            tripId: row.trip_id,
            assignmentId: row.assignment_id,
            employeeId: row.employee_id,
            recordedAt: row.recorded_at,
            latitude: Number(row.latitude),
            longitude: Number(row.longitude),
            accuracy: row.accuracy ? Number(row.accuracy) : undefined,
            speed: row.speed ? Number(row.speed) : undefined,
            heading: row.heading ? Number(row.heading) : undefined,
            altitude: row.altitude ? Number(row.altitude) : undefined,
            batteryLevel: row.battery_level ? Number(row.battery_level) : undefined,
            syncedOffline: Boolean(row.synced_offline),
            distanceFromPrevMeters: row.distance_from_prev_meters ? Number(row.distance_from_prev_meters) : 0,
            isRejected: Boolean(row.is_rejected),
            rejectionReason: row.rejection_reason,
            source: row.source,
            isRoadSnapped: Boolean(row.is_road_snapped),
            snappedLat: row.snapped_lat ? Number(row.snapped_lat) : undefined,
            snappedLng: row.snapped_lng ? Number(row.snapped_lng) : undefined,
        };
    }
}
export const trackingRepository = new TrackingRepository();
//# sourceMappingURL=trackingRepository.js.map