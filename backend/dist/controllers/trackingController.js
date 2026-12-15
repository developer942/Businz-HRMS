import { trackingRepository } from '../repositories/trackingRepository.js';
import { employeeRepository } from '../repositories/employeeRepository.js';
import { resolveAuthoritativeEmployeeAttendanceMethod } from '../services/attendanceMethodService.js';
import { query } from '../config/database.js';
import { createAssignmentSchema, updateAssignmentSchema, startTripSchema, endTripSchema, locationPointsSchema, reportTrackingGapSchema, reportTrackingRecoverySchema, } from '../validators/trackingValidators.js';
import { checkDuplicateFieldAssignment, DUPLICATE_REQUEST_ERROR_MESSAGE } from '../utils/requestValidation.js';
import { isValidGpsCoordinate, reverseGeocodeCoordinates } from '../services/reverseGeocodeService.js';
const resolveTrackingCompanyId = (req) => req.tenant?.companyId || req.user?.company_id || 'company-a';
const ADMIN_TRACKING_ROLES = new Set([
    'super admin',
    'ceo',
    'hr manager',
    'hr admin',
    'hr',
    'department manager',
    'department head',
    'manager',
]);
const canViewAllTracking = (req) => {
    const role = String(req.user?.role || '').trim().toLowerCase();
    return ADMIN_TRACKING_ROLES.has(role);
};
async function callerOwnsTrip(req, tripId) {
    const callerCompanyId = resolveTrackingCompanyId(req).trim().toLowerCase();
    const owner = await trackingRepository.getTripOwnerIdentifiers(tripId);
    if (!owner)
        return false;
    if (owner.companyId && owner.companyId.trim().toLowerCase() !== callerCompanyId) {
        return false;
    }
    if (canViewAllTracking(req))
        return true;
    const callerIds = new Set([req.user?.employeeId, req.user?.id]
        .filter(Boolean)
        .map((v) => String(v).trim().toLowerCase()));
    if (callerIds.size === 0)
        return false;
    return callerIds.has(owner.employeeUuid) || callerIds.has(owner.employeeCode);
}
function denyTrackingAccess(res) {
    res.status(403).json({
        success: false,
        error: {
            code: 'FORBIDDEN',
            message: 'You can only access your own authorized tracking session.',
            details: [],
        },
    });
}
export const getAssignments = async (req, res, next) => {
    try {
        const companyId = resolveTrackingCompanyId(req);
        const { date, status, employeeId } = req.query;
        const effectiveEmployeeId = canViewAllTracking(req)
            ? employeeId
            : req.user?.employeeId || req.user?.id || employeeId;
        const assignments = await trackingRepository.getAssignments({
            date: date,
            status: status,
            employeeId: effectiveEmployeeId,
            companyId,
        });
        res.status(200).json({
            success: true,
            data: assignments,
        });
    }
    catch (err) {
        next(err);
    }
};
export const createAssignment = async (req, res, next) => {
    try {
        const companyId = resolveTrackingCompanyId(req);
        const validated = createAssignmentSchema.parse(req.body);
        // Business-specific duplicate validation for Field Duty Assignment
        const sDate = validated.startDate || validated.scheduledDate || new Date().toISOString().split('T')[0];
        const eDate = validated.endDate || sDate;
        const existing = await trackingRepository.getAssignments({ employeeId: validated.employeeId, companyId });
        const dupCheck = checkDuplicateFieldAssignment(existing, validated.employeeId, sDate, eDate);
        if (dupCheck.hasDuplicate) {
            res.status(409).json({
                success: false,
                error: {
                    code: 'DUPLICATE_REQUEST',
                    message: dupCheck.error || DUPLICATE_REQUEST_ERROR_MESSAGE,
                    details: [],
                },
            });
            return;
        }
        const assignment = await trackingRepository.createAssignment({
            ...validated,
            companyId,
        });
        res.status(201).json({
            success: true,
            data: assignment,
        });
    }
    catch (err) {
        next(err);
    }
};
export const updateAssignment = async (req, res, next) => {
    try {
        const companyId = resolveTrackingCompanyId(req);
        const id = String(req.params.id);
        const validated = updateAssignmentSchema.parse(req.body);
        const updated = await trackingRepository.updateAssignment(id, validated, companyId);
        if (!updated) {
            res.status(404).json({
                success: false,
                error: {
                    code: 'NOT_FOUND',
                    message: `Field assignment ${id} not found`,
                    details: [],
                },
            });
            return;
        }
        res.status(200).json({
            success: true,
            data: updated,
        });
    }
    catch (err) {
        next(err);
    }
};
export const startTrip = async (req, res, next) => {
    try {
        const validated = startTripSchema.parse(req.body);
        const targetEmpId = validated.employeeId || req.user?.employeeId;
        if (!targetEmpId) {
            res.status(422).json({
                success: false,
                error: {
                    code: 'VALIDATION_ERROR',
                    message: 'employeeId is required to start trip',
                    details: [],
                },
            });
            return;
        }
        if (!canViewAllTracking(req) &&
            req.user?.employeeId &&
            validated.employeeId &&
            validated.employeeId.trim().toLowerCase() !== req.user.employeeId.trim().toLowerCase() &&
            validated.employeeId.trim().toLowerCase() !== String(req.user.id || '').trim().toLowerCase()) {
            res.status(403).json({
                success: false,
                error: {
                    code: 'FORBIDDEN',
                    message: 'Employees may only start trips for their own field duty assignments.',
                    details: [],
                },
            });
            return;
        }
        const companyId = resolveTrackingCompanyId(req);
        // Privacy & Security Guard: Tracking may ONLY run during an employee's active recorded duty session
        // (punched in without punch out). Neither employees nor admins may start hidden tracking outside duty.
        const targetEmp = await employeeRepository.getEmployeeById(targetEmpId, companyId);
        if (!targetEmp) {
            res.status(404).json({
                success: false,
                error: {
                    code: 'EMPLOYEE_NOT_FOUND',
                    message: `Employee '${targetEmpId}' was not found.`,
                    details: [],
                },
            });
            return;
        }
        const methodPolicy = resolveAuthoritativeEmployeeAttendanceMethod(targetEmp);
        const activeDutyRes = await query(`SELECT id FROM public.attendance_records
       WHERE employee_id = $1
         AND company_id = $2
         AND check_in IS NOT NULL
         AND check_out IS NULL
         AND date >= CURRENT_DATE - INTERVAL '1 day'
       ORDER BY check_in DESC
       LIMIT 1`, [targetEmp.id, companyId]);
        const hasActiveRecordedDuty = activeDutyRes.rows.length > 0;
        if (!hasActiveRecordedDuty) {
            res.status(403).json({
                success: false,
                error: {
                    code: 'TRACKING_REQUIRES_ACTIVE_DUTY',
                    message: 'Duty tracking can only be started after the employee has recorded Punch In and before Punch Out.',
                    details: [],
                },
            });
            return;
        }
        const isPermanentTrackingEmployee = methodPolicy.canonical === 'TRACKING_FIELD';
        if (!isPermanentTrackingEmployee) {
            const assignments = await trackingRepository.getAssignments({ employeeId: targetEmpId, companyId });
            const ownsAssignment = assignments.some((assignment) => String(assignment.id) === String(validated.assignmentId));
            if (!ownsAssignment) {
                res.status(403).json({
                    success: false,
                    error: {
                        code: 'TRACKING_NOT_AUTHORIZED',
                        message: methodPolicy.canonical === 'FLEXIBLE'
                            ? 'Flexible attendance employees do not use continuous duty GPS tracking unless assigned a field visit.'
                            : 'Tracking requires either Tracking Field attendance method or an authorized field duty assignment.',
                        details: [],
                    },
                });
                return;
            }
        }
        const trip = await trackingRepository.startTrip({
            tripId: validated.tripId,
            assignmentId: validated.assignmentId,
            employeeId: targetEmpId,
            companyId,
            startLat: validated.startLat,
            startLng: validated.startLng,
            startAddress: validated.startAddress,
        });
        broadcastTrackingEvent({
            type: 'trip_started',
            companyId,
            trip,
        });
        res.status(201).json({
            success: true,
            data: trip,
        });
    }
    catch (err) {
        next(err);
    }
};
export const recordLocationPoints = async (req, res, next) => {
    try {
        const companyId = resolveTrackingCompanyId(req);
        const validated = locationPointsSchema.parse(req.body);
        const rawPoints = Array.isArray(validated) ? validated : [validated];
        const tripIds = [...new Set(rawPoints.map((point) => point.tripId))];
        const ownership = await Promise.all(tripIds.map((tripId) => callerOwnsTrip(req, tripId)));
        if (ownership.some((ownsTrip) => !ownsTrip)) {
            denyTrackingAccess(res);
            return;
        }
        const points = rawPoints.map((p, idx) => ({
            id: p.id || `lp-${Date.now()}-${idx}`,
            tripId: p.tripId,
            assignmentId: p.assignmentId || '',
            employeeId: canViewAllTracking(req)
                ? (p.employeeId || req.user?.employeeId || '')
                : (req.user?.employeeId || req.user?.id || ''),
            recordedAt: p.recordedAt || p.timestamp || new Date().toISOString(),
            latitude: p.latitude,
            longitude: p.longitude,
            accuracy: p.accuracy ?? 10,
            speed: p.speed ?? 0,
            speedMps: p.speedMps,
            heading: p.heading,
            altitude: p.altitude,
            source: p.source || 'browser_watch',
            batteryLevel: p.batteryLevel ?? 100,
            syncedOffline: p.syncedOffline ?? false,
            uploadStatus: 'uploaded',
        }));
        const result = await trackingRepository.recordLocationPoints(points);
        if (result?.sessionExpired) {
            res.status(409).json({
                success: false,
                error: {
                    code: 'TRACKING_SESSION_EXPIRED',
                    message: 'Attendance session expired at day cutoff. GPS tracking has been stopped automatically.',
                },
                data: result,
            });
            return;
        }
        broadcastTrackingEvent({
            type: 'location_update',
            companyId,
            tripId: points[0]?.tripId,
            employeeId: points[0]?.employeeId,
            points,
            result,
            totalKm: result.confirmedKm,
            confirmedKm: result.confirmedKm,
            validFixCount: result.validFixCount,
            distancePending: result.distancePending,
            latestFixAt: result.latestFixAt,
            latestLat: result.latestLat,
            latestLng: result.latestLng,
            latestAccuracyMeters: result.latestAccuracyMeters,
            gpsStatus: result.gpsStatus,
            trackingStatus: result.trackingStatus,
            resolvedAlertsCount: result.resolvedAlertsCount || 0,
            resolvedAlertIds: result.resolvedAlertIds || [],
        });
        if ((result.resolvedAlertsCount || 0) > 0) {
            broadcastTrackingEvent({
                type: 'alert_resolved',
                companyId,
                tripId: points[0]?.tripId,
                employeeId: points[0]?.employeeId,
                resolvedAlertIds: result.resolvedAlertIds || [],
                resolvedReason: 'Auto-resolved on tracker recovery',
            });
        }
        res.status(200).json({
            success: true,
            data: result,
        });
    }
    catch (err) {
        next(err);
    }
};
export const endTrip = async (req, res, next) => {
    try {
        const companyId = resolveTrackingCompanyId(req);
        const id = String(req.params.id);
        const validated = endTripSchema.parse(req.body);
        if (!(await callerOwnsTrip(req, id))) {
            denyTrackingAccess(res);
            return;
        }
        const completed = await trackingRepository.endTrip(id, validated.endLat, validated.endLng, validated.endAddress, validated.totalKm, companyId);
        if (!completed) {
            res.status(404).json({
                success: false,
                error: {
                    code: 'NOT_FOUND',
                    message: `Trip ${id} not found`,
                    details: [],
                },
            });
            return;
        }
        broadcastTrackingEvent({
            type: 'trip_ended',
            companyId,
            trip: completed,
        });
        res.status(200).json({
            success: true,
            data: completed,
        });
    }
    catch (err) {
        next(err);
    }
};
export const reportTrackingGap = async (req, res, next) => {
    try {
        const id = String(req.params.id);
        const validated = reportTrackingGapSchema.parse(req.body || {});
        if (!(await callerOwnsTrip(req, id))) {
            denyTrackingAccess(res);
            return;
        }
        const gapResult = await trackingRepository.recordTrackingGap(id, validated.reason, validated.occurredAt, {
            trackingSource: validated.trackingSource,
            cause: validated.cause,
            eventId: validated.eventId,
            latitude: validated.latitude,
            longitude: validated.longitude,
            accuracyMeters: validated.accuracyMeters,
        });
        if (!gapResult) {
            res.status(404).json({
                success: false,
                error: {
                    code: 'NOT_FOUND',
                    message: `Tracking session ${id} not found`,
                    details: [],
                },
            });
            return;
        }
        const companyId = resolveTrackingCompanyId(req);
        if (!gapResult.deduplicatedRetry) {
            broadcastTrackingEvent({
                type: 'tracking_gap',
                companyId,
                trip: gapResult.trip,
                alert: gapResult.alert,
                reason: validated.reason,
            });
        }
        res.status(200).json({
            success: true,
            data: {
                ...gapResult.trip,
                alert: gapResult.alert,
                deduplicatedRetry: gapResult.deduplicatedRetry,
                createdNewAlert: gapResult.createdNewAlert,
            },
        });
    }
    catch (err) {
        next(err);
    }
};
export const reportTrackingRecovery = async (req, res, next) => {
    try {
        const id = String(req.params.id);
        const validated = reportTrackingRecoverySchema.parse(req.body || {});
        if (!(await callerOwnsTrip(req, id))) {
            denyTrackingAccess(res);
            return;
        }
        const recovery = await trackingRepository.recordTrackingRecovery(id, {
            trackingSource: validated.trackingSource,
            cause: validated.cause,
            reason: validated.reason,
            occurredAt: validated.occurredAt,
            latitude: validated.latitude,
            longitude: validated.longitude,
            accuracyMeters: validated.accuracyMeters,
        });
        if (!recovery) {
            res.status(404).json({
                success: false,
                error: {
                    code: 'NOT_FOUND',
                    message: `Tracking session ${id} not found`,
                    details: [],
                },
            });
            return;
        }
        const companyId = resolveTrackingCompanyId(req);
        if (recovery.resolvedCount > 0) {
            broadcastTrackingEvent({
                type: 'alert_resolved',
                companyId,
                tripId: id,
                resolvedAlertIds: recovery.resolvedAlertIds,
                resolvedReason: validated.reason,
            });
        }
        res.status(200).json({
            success: true,
            data: recovery,
        });
    }
    catch (err) {
        next(err);
    }
};
export const getTrips = async (req, res, next) => {
    try {
        const companyId = resolveTrackingCompanyId(req);
        const { employeeId, status } = req.query;
        const effectiveEmployeeId = canViewAllTracking(req)
            ? employeeId
            : req.user?.employeeId || req.user?.id || employeeId;
        const trips = await trackingRepository.getTrips({
            employeeId: effectiveEmployeeId,
            status: status,
            companyId,
        });
        res.status(200).json({
            success: true,
            data: trips,
        });
    }
    catch (err) {
        next(err);
    }
};
export const getTripLocationPoints = async (req, res, next) => {
    try {
        const tripId = String(req.params.tripId);
        if (!(await callerOwnsTrip(req, tripId))) {
            denyTrackingAccess(res);
            return;
        }
        const points = await trackingRepository.getTripLocationPoints(tripId);
        res.status(200).json({
            success: true,
            data: points,
        });
    }
    catch (err) {
        next(err);
    }
};
const TRACKING_PRIVILEGED_ROLES = new Set([
    'Super Admin',
    'CEO',
    'HR Manager',
    'HR Admin',
    'HR',
    'Admin',
    'Department Manager',
    'Department Head',
    'ERP Administrator',
]);
export const getAlerts = async (req, res, next) => {
    try {
        const companyId = resolveTrackingCompanyId(req);
        const { status } = req.query;
        const alerts = await trackingRepository.getAlerts(status, companyId);
        const user = req.user;
        if (user && !TRACKING_PRIVILEGED_ROLES.has(user.role)) {
            const ownCode = String(user.employeeId || '').trim().toLowerCase();
            const ownId = String(user.id || '').trim().toLowerCase();
            const scoped = alerts.filter((a) => {
                const aEmp = String(a.employeeId || a.employee_id || '').trim().toLowerCase();
                return Boolean(aEmp && (aEmp === ownCode || aEmp === ownId));
            });
            res.status(200).json({ success: true, data: scoped });
            return;
        }
        res.status(200).json({
            success: true,
            data: alerts,
        });
    }
    catch (err) {
        next(err);
    }
};
export const resolveAlert = async (req, res, next) => {
    try {
        const companyId = resolveTrackingCompanyId(req);
        const id = String(req.params.id);
        const resolved = await trackingRepository.resolveAlert(id, companyId);
        if (!resolved) {
            res.status(404).json({
                success: false,
                error: {
                    code: 'NOT_FOUND',
                    message: `Alert ${id} not found`,
                    details: [],
                },
            });
            return;
        }
        broadcastTrackingEvent({
            type: 'alert_resolved',
            companyId,
            alert: resolved,
            resolvedAlertIds: [resolved.id],
            employeeId: resolved.employeeId,
        });
        res.status(200).json({
            success: true,
            data: resolved,
        });
    }
    catch (err) {
        next(err);
    }
};
export const getTrackingOverview = async (req, res, next) => {
    try {
        const user = req.user;
        if (!user || !TRACKING_PRIVILEGED_ROLES.has(user.role)) {
            res.status(403).json({
                success: false,
                error: {
                    code: 'FORBIDDEN',
                    message: 'Access denied: Only HR, Management, or Department Managers can view company-wide tracking overview.',
                    details: [],
                },
            });
            return;
        }
        const companyId = resolveTrackingCompanyId(req);
        const overview = await trackingRepository.getTrackingOverview(companyId);
        res.status(200).json({
            success: true,
            data: overview,
        });
    }
    catch (err) {
        next(err);
    }
};
export const reverseGeocodeLocation = async (req, res, next) => {
    try {
        const lat = Number(req.query.lat);
        const lng = Number(req.query.lng);
        if (!isValidGpsCoordinate(lat, lng)) {
            res.status(400).json({
                success: false,
                error: {
                    code: 'INVALID_COORDINATES',
                    message: 'Valid numeric lat and lng query parameters are required.',
                    details: [],
                },
            });
            return;
        }
        const address = await reverseGeocodeCoordinates(lat, lng);
        res.status(200).json({
            success: true,
            data: {
                lat,
                lng,
                address: address || null,
            },
        });
    }
    catch (err) {
        next(err);
    }
};
const sseClients = [];
export const streamLiveTracking = (req, res) => {
    res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no', // Disable proxy buffering for Nginx
    });
    res.write(`data: ${JSON.stringify({ type: 'connected', timestamp: new Date().toISOString() })}\n\n`);
    const clientId = `sse-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
    const companyId = resolveTrackingCompanyId(req).trim().toLowerCase();
    sseClients.push({
        id: clientId,
        res,
        companyId,
        canViewAll: canViewAllTracking(req),
        employeeId: req.user?.employeeId ? String(req.user.employeeId).trim().toLowerCase() : undefined,
    });
    // 25s keepalive heartbeat ping
    const pingInterval = setInterval(() => {
        try {
            res.write(': ping\n\n');
        }
        catch {
            clearInterval(pingInterval);
        }
    }, 25000);
    req.on('close', () => {
        clearInterval(pingInterval);
        const idx = sseClients.findIndex((c) => c.id === clientId);
        if (idx !== -1)
            sseClients.splice(idx, 1);
    });
};
export const broadcastTrackingEvent = (event) => {
    const payload = `data: ${JSON.stringify(event)}\n\n`;
    const eventCompany = String(event.companyId || event.trip?.companyId || event.alert?.companyId || 'company-a').trim().toLowerCase();
    const eventEmp = String(event.employeeId || event.trip?.employeeId || '').trim().toLowerCase();
    for (let i = sseClients.length - 1; i >= 0; i--) {
        const client = sseClients[i];
        if (client.companyId !== eventCompany) {
            continue;
        }
        if (!client.canViewAll && (!client.employeeId || !eventEmp || client.employeeId !== eventEmp)) {
            continue;
        }
        try {
            client.res.write(payload);
        }
        catch {
            sseClients.splice(i, 1);
        }
    }
};
//# sourceMappingURL=trackingController.js.map