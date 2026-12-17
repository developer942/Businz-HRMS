import { attendanceRepository, AttendancePunchError, normalizeAttendancePhotoDataUri } from '../repositories/attendanceRepository.js';
import { compressFaceAttendancePhoto } from '../services/attendancePhotoService.js';
import { auditRepository } from '../repositories/auditRepository.js';
import { punchSchema, verifyFaceSchema, gpsDiagnosticSchema, attendanceCorrectionSchema } from '../validators/attendanceValidators.js';
import { settingsRepository } from '../repositories/settingsRepository.js';
import { employeeRepository } from '../repositories/employeeRepository.js';
import { verifyPunchGeofence, recordGpsDiagnostic, getRecentGpsDiagnostics, isValidCoordinate, } from '../services/geofenceService.js';
import { resolveAuthoritativeEmployeeAttendanceMethod } from '../services/attendanceMethodService.js';
import { isCeoOrOwnerEmployee } from '../services/calculationEngine.js';
import { resolveOvernightAttendanceSession, parseTimeOrIsoInTimezone, } from '../services/shiftAttendanceEngine.js';
import { loadBackendOvertimePolicyContext } from '../services/overtimePolicyService.js';
import { loadActiveLatePoliciesFromDb, resolveEffectiveLatePolicyForEmployee, countEmployeeMonthlyLateOccurrences, evaluateCheckInPunctualityAndPenalty, rerankEmployeeMonthlyLateRecords, } from '../services/latePolicyService.js';
import { shiftRepository } from '../repositories/shiftRepository.js';
import * as dbConfig from '../config/database.js';
const { query } = dbConfig;
export const getAttendanceLogs = async (req, res, next) => {
    try {
        const user = req.user;
        if (!user) {
            res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Authentication required' } });
            return;
        }
        const isHrOrAdmin = ['Super Admin', 'CEO', 'HR Manager', 'HR Admin', 'Admin', 'HR'].includes(user.role);
        const { date, status } = req.query;
        let employeeId = req.query.employeeId;
        // IDOR / BOLA Prevention: Non-admin employees can only view their own attendance logs
        if (!isHrOrAdmin) {
            if (employeeId && user.employeeId && employeeId.toLowerCase() !== user.employeeId.toLowerCase()) {
                res.status(403).json({
                    success: false,
                    error: {
                        code: 'FORBIDDEN',
                        message: 'Access denied: You are not authorized to view attendance logs for other employees.',
                        details: [`Requested employee ID: ${employeeId}`],
                    },
                });
                return;
            }
            employeeId = user.employeeId;
        }
        const logs = await attendanceRepository.getAttendanceLogs({
            date: date,
            employeeId,
            status: status,
            companyId: req.tenant?.companyId || user.company_id || 'company-a',
        });
        res.status(200).json({
            success: true,
            data: logs,
        });
    }
    catch (err) {
        next(err);
    }
};
export const recordPunch = async (req, res, next) => {
    try {
        const user = req.user;
        if (!user) {
            res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Authentication required' } });
            return;
        }
        const isHrOrAdmin = ['Super Admin', 'CEO', 'HR Manager', 'HR Admin', 'Admin', 'HR'].includes(user.role);
        const rawRequestedEmpId = typeof req.body?.employeeId === 'string'
            ? req.body.employeeId.trim()
            : '';
        // Perform ownership enforcement before detailed payload validation so an
        // attacker cannot use validation errors to probe another employee's flow.
        if (rawRequestedEmpId &&
            user.employeeId &&
            rawRequestedEmpId.toLowerCase() !== user.employeeId.toLowerCase() &&
            !isHrOrAdmin) {
            res.status(403).json({
                success: false,
                error: {
                    code: 'FORBIDDEN',
                    message: 'Access denied: You are not authorized to record attendance on behalf of another employee.',
                    details: [`Target employee: ${rawRequestedEmpId}`],
                },
            });
            return;
        }
        const validated = punchSchema.parse(req.body);
        const isCeo = user.role === 'CEO' || user.designation?.toLowerCase?.().includes('ceo');
        const requestedEmpId = validated.employeeId?.trim();
        let targetEmpId = user.employeeId;
        // Attendance Impersonation Prevention: Employees cannot punch for other employees
        if (requestedEmpId && user.employeeId && requestedEmpId.toLowerCase() !== user.employeeId.toLowerCase()) {
            // Authorized HR/Admin manual override
            targetEmpId = requestedEmpId;
            await auditRepository.recordLog('ATTENDANCE_MANUAL_OVERRIDE', targetEmpId, user.email, {
                overrideBy: user.email,
                overrideRole: user.role,
                targetEmployeeId: targetEmpId,
                type: validated.type,
            });
        }
        else if (!targetEmpId && requestedEmpId && isHrOrAdmin) {
            targetEmpId = requestedEmpId;
        }
        if (!targetEmpId) {
            res.status(422).json({
                success: false,
                error: {
                    code: 'VALIDATION_ERROR',
                    message: 'Employee identity could not be resolved from authenticated session.',
                    details: [],
                },
            });
            return;
        }
        const isSelfPunch = !requestedEmpId || (user.employeeId && requestedEmpId.toLowerCase() === user.employeeId.toLowerCase());
        if ((isSelfPunch && isCeoOrOwnerEmployee(user)) ||
            isCeoOrOwnerEmployee({ employeeId: targetEmpId })) {
            res.status(403).json({
                success: false,
                error: {
                    code: 'CEO_ATTENDANCE_EXEMPT',
                    message: 'CEO is the company owner and is exempt from attendance tracking, punch-in/punch-out, and face attendance.',
                    details: [],
                },
            });
            return;
        }
        // Server-side Authoritative Attendance Method & Geofence Verification
        // SECURITY: Never trust client-supplied `method` or `fieldDutyAuthorized` flags to bypass geofence!
        let isInsideGeofence = false;
        const normalizedType = validated.type === 'OUT' || validated.type === 'Check-Out' ? 'OUT' : 'IN';
        const punchCompanyId = req.tenant?.companyId || user.company_id || 'company-a';
        const [geofence, preloadedEmployee, dbFieldDuty] = await Promise.all([
            !isCeo ? settingsRepository.getGeofenceSettings(punchCompanyId) : Promise.resolve(null),
            employeeRepository.getEmployeeById(targetEmpId, punchCompanyId),
            attendanceRepository.getTodayFieldDutyAssignment(targetEmpId, undefined, undefined, punchCompanyId),
        ]);
        if (preloadedEmployee && isCeoOrOwnerEmployee(preloadedEmployee)) {
            res.status(403).json({
                success: false,
                error: {
                    code: 'CEO_ATTENDANCE_EXEMPT',
                    message: 'CEO is the company owner and is exempt from attendance tracking, punch-in/punch-out, and face attendance.',
                    details: [],
                },
            });
            return;
        }
        const methodPolicy = resolveAuthoritativeEmployeeAttendanceMethod(preloadedEmployee);
        const isFlexibleWorker = methodPolicy.canonical === 'FLEXIBLE';
        const isTrackingFieldWorker = methodPolicy.canonical === 'TRACKING_FIELD';
        const isBiometricWorker = methodPolicy.canonical === 'BIOMETRIC_FINGERPRINT';
        const isTemporaryFieldDuty = Boolean(dbFieldDuty.authorized);
        // Only HR/Admin performing a manual/biometric punch or an employee assigned BIOMETRIC_FINGERPRINT
        // may skip GPS/geofence verification. Office FACE_ATTENDANCE employees cannot spoof method='Manual'/'Flexible'.
        const requestedMethodLower = String(validated.method || '').toLowerCase();
        const isAuthorizedNonGpsPunch = (isBiometricWorker && requestedMethodLower.includes('biometric')) ||
            (isHrOrAdmin && !isSelfPunch && (requestedMethodLower === 'manual' || requestedMethodLower.includes('biometric')));
        const allowAnyValidGps = isFlexibleWorker ||
            isTrackingFieldWorker ||
            (isTemporaryFieldDuty && !(typeof dbFieldDuty.latitude === 'number' && dbFieldDuty.latitude !== 0));
        const geofenceEnabled = Boolean(geofence && (geofence.isEnabled || geofence.enabled));
        const mustValidateLocation = !isCeo &&
            !isAuthorizedNonGpsPunch &&
            (methodPolicy.gpsCoordinatesMandatory || allowAnyValidGps || isTemporaryFieldDuty || (methodPolicy.officeGeofenceRequired && geofenceEnabled));
        let freshnessTimestamp = validated.locationTimestamp;
        if (mustValidateLocation) {
            const configuredRadius = Number((isTemporaryFieldDuty && !isFlexibleWorker && !isTrackingFieldWorker && dbFieldDuty.radiusMeters) ||
                geofence?.radiusMeters ||
                300);
            const maxAccuracyMeters = typeof geofence?.maxAccuracyMeters === 'number' && Number(geofence.maxAccuracyMeters) > 0
                ? Number(geofence.maxAccuracyMeters)
                : undefined;
            if (!isValidCoordinate(validated.locationLat, validated.locationLng)) {
                recordGpsDiagnostic({
                    employeeCode: targetEmpId,
                    punchType: normalizedType,
                    gpsRequestDurationMs: validated.gpsDurationMs ?? 0,
                    gpsAcquisitionStatus: 'POSITION_UNAVAILABLE',
                    reportedAccuracyMeters: null,
                    locationReadingAgeMs: null,
                    calculatedDistanceMeters: null,
                    configuredRadiusMeters: configuredRadius,
                    errorCode: 'INVALID_COORDINATES',
                    browserDeviceCategory: validated.browserDeviceCategory || String(req.headers['user-agent'] || 'Unknown').slice(0, 80),
                    classification: 'N/A',
                    sampleCount: validated.gpsSampleCount,
                    retryCount: validated.gpsRetryCount,
                });
                res.status(422).json({
                    success: false,
                    error: {
                        code: 'GEOFENCE_LOCATION_REQUIRED',
                        message: 'Location permission and valid GPS coordinates are required to record attendance. Please enable Location Services and retry.',
                        details: [],
                    },
                });
                return;
            }
            const deviceMeasuredAgeMs = typeof validated.gpsReadingAgeMs === 'number' && Number.isFinite(validated.gpsReadingAgeMs)
                ? validated.gpsReadingAgeMs
                : null;
            freshnessTimestamp =
                deviceMeasuredAgeMs !== null
                    ? new Date(Date.now() - deviceMeasuredAgeMs).toISOString()
                    : validated.locationTimestamp;
            const readingAgeMs = deviceMeasuredAgeMs !== null
                ? deviceMeasuredAgeMs
                : validated.locationTimestamp
                    ? Math.max(0, Date.now() - new Date(validated.locationTimestamp).getTime())
                    : 0;
            // For Flexible and Tracking Field, NEVER enforce office or fixed site geofence radius.
            // For temporary Field Duty on a Face Attendance employee, evaluate against the assigned site if coordinates exist.
            const rawFieldLat = !isFlexibleWorker && !isTrackingFieldWorker && isTemporaryFieldDuty && typeof dbFieldDuty.latitude === 'number' && dbFieldDuty.latitude !== 0
                ? dbFieldDuty.latitude
                : undefined;
            const rawFieldLng = !isFlexibleWorker && !isTrackingFieldWorker && isTemporaryFieldDuty && typeof dbFieldDuty.longitude === 'number' && dbFieldDuty.longitude !== 0
                ? dbFieldDuty.longitude
                : undefined;
            const rawGeoLat = Number(geofence?.latitude ?? geofence?.centerLat ?? 0);
            const rawGeoLng = Number(geofence?.longitude ?? geofence?.centerLng ?? 0);
            const targetOfficeLat = rawFieldLat ?? (Number.isFinite(rawGeoLat) && rawGeoLat !== 0 ? rawGeoLat : 13.151968);
            const targetOfficeLng = rawFieldLng ?? (Number.isFinite(rawGeoLng) && rawGeoLng !== 0 ? rawGeoLng : 80.208605);
            const targetOfficeName = (!isFlexibleWorker && !isTrackingFieldWorker && isTemporaryFieldDuty && dbFieldDuty.locationName) ||
                geofence?.officeName ||
                'Office';
            const geoResult = verifyPunchGeofence({
                userLat: validated.locationLat,
                userLng: validated.locationLng,
                officeLat: targetOfficeLat,
                officeLng: targetOfficeLng,
                radiusMeters: configuredRadius,
                accuracyMeters: validated.accuracyMeters,
                maxAccuracyMeters,
                locationTimestamp: freshnessTimestamp,
                officeName: targetOfficeName,
                allowAnyValidGps,
                fieldDutyAuthorized: allowAnyValidGps,
                attendanceModeLabel: methodPolicy.label,
            });
            recordGpsDiagnostic({
                employeeCode: targetEmpId,
                punchType: normalizedType,
                gpsRequestDurationMs: validated.gpsDurationMs ?? 0,
                gpsAcquisitionStatus: geoResult.valid
                    ? 'SUCCESS'
                    : geoResult.evaluation?.errorCode === 'LOW_GPS_ACCURACY'
                        ? 'LOW_ACCURACY'
                        : 'SUCCESS',
                reportedAccuracyMeters: validated.accuracyMeters ?? geoResult.evaluation?.accuracyMeters ?? null,
                locationReadingAgeMs: Number.isFinite(readingAgeMs) ? Math.round(readingAgeMs) : null,
                calculatedDistanceMeters: geoResult.evaluation?.distanceMeters ?? null,
                configuredRadiusMeters: configuredRadius,
                errorCode: geoResult.evaluation?.errorCode || (geoResult.valid ? 'NONE' : 'INVALID_COORDINATES'),
                browserDeviceCategory: validated.browserDeviceCategory || String(req.headers['user-agent'] || 'Unknown').slice(0, 80),
                classification: geoResult.evaluation?.classification || 'N/A',
                sampleCount: validated.gpsSampleCount,
                retryCount: validated.gpsRetryCount,
            });
            if (!geoResult.valid) {
                const isUncertain = geoResult.evaluation?.classification === 'UNCERTAIN';
                res.status(geoResult.statusCode || 422).json({
                    success: false,
                    error: {
                        code: isUncertain ? 'GPS_ACCURACY_INSUFFICIENT' : 'GEOFENCE_BREACH',
                        message: geoResult.evaluation?.userMessage ||
                            geoResult.error ||
                            'Geofence boundary verification failed',
                        reason: geoResult.error,
                        evaluation: geoResult.evaluation,
                        canRequestCorrection: Boolean(geoResult.evaluation?.canRequestCorrection),
                        details: geoResult.evaluation
                            ? [
                                `Distance: ${geoResult.evaluation.distanceMeters}m`,
                                `Radius: ${geoResult.evaluation.radiusMeters}m`,
                                `Accuracy: ±${geoResult.evaluation.accuracyMeters}m`,
                                `Classification: ${geoResult.evaluation.classification}`,
                                `Attendance Method: ${methodPolicy.label}`,
                            ]
                            : [],
                    },
                });
                return;
            }
            isInsideGeofence = true;
        }
        else {
            isInsideGeofence = true;
        }
        const isFaceRequired = !isAuthorizedNonGpsPunch &&
            (methodPolicy.facePhotoRequired || requestedMethodLower.includes('face'));
        const rawFacePhoto = validated.photoBase64 || validated.photoUrl;
        const facePhoto = normalizeAttendancePhotoDataUri(rawFacePhoto);
        if (isFaceRequired) {
            if (!facePhoto || facePhoto.trim().length < 50) {
                res.status(422).json({
                    success: false,
                    error: {
                        code: 'FACE_CAPTURE_REQUIRED',
                        message: 'A fresh face photograph is required for this punch.',
                        details: [],
                    },
                });
                return;
            }
            const faceResult = await attendanceRepository.verifyFace(targetEmpId, facePhoto, preloadedEmployee);
            if (!faceResult.verified) {
                res.status(422).json({
                    success: false,
                    error: {
                        code: 'FACE_VERIFICATION_FAILED',
                        message: faceResult.message || faceResult.reason || 'Face verification failed.',
                        details: [],
                    },
                });
                return;
            }
        }
        const compressedFacePhoto = facePhoto
            ? await compressFaceAttendancePhoto(facePhoto)
            : undefined;
        const punch = await attendanceRepository.recordPunch({
            ...validated,
            // Never allow a client-supplied clock or attendance method to override server authority.
            type: normalizedType,
            employeeId: targetEmpId,
            companyId: punchCompanyId,
            method: isAuthorizedNonGpsPunch && requestedMethodLower === 'manual'
                ? 'Manual'
                : isBiometricWorker && requestedMethodLower.includes('biometric')
                    ? 'Biometric'
                    : 'Face Scan',
            inGeofence: isInsideGeofence,
            photoBase64: compressedFacePhoto ?? facePhoto,
            locationTimestamp: freshnessTimestamp,
            bypassShiftWindow: methodPolicy.bypassShiftWindow || isTemporaryFieldDuty,
            notes: validated.notes ||
                (isTrackingFieldWorker
                    ? 'Tracking Field (Automatic Duty GPS Tracking)'
                    : isFlexibleWorker
                        ? 'Flexible Attendance (GPS Location Verified)'
                        : undefined),
        });
        res.status(201).json({
            success: true,
            data: punch,
        });
    }
    catch (err) {
        if (err instanceof AttendancePunchError) {
            res.status(err.statusCode).json({
                success: false,
                error: {
                    code: err.code,
                    message: err.message,
                    details: [],
                },
            });
            return;
        }
        next(err);
    }
};
export const verifyFace = async (req, res, next) => {
    try {
        const user = req.user;
        if (!user) {
            res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Authentication required' } });
            return;
        }
        const validated = verifyFaceSchema.parse(req.body);
        const isHrOrAdmin = ['Super Admin', 'CEO', 'HR Manager', 'HR Admin', 'Admin', 'HR'].includes(user.role);
        const requestedEmpId = validated.employeeId?.trim();
        let targetEmpId = user.employeeId;
        // Prevent face verification impersonation
        if (requestedEmpId && user.employeeId && requestedEmpId.toLowerCase() !== user.employeeId.toLowerCase()) {
            if (!isHrOrAdmin) {
                res.status(403).json({
                    success: false,
                    error: {
                        code: 'FORBIDDEN',
                        message: 'Access denied: You are not authorized to verify biometric attendance for another employee.',
                        details: [`Target employee: ${requestedEmpId}`],
                    },
                });
                return;
            }
            targetEmpId = requestedEmpId;
        }
        else if (!targetEmpId && requestedEmpId && isHrOrAdmin) {
            targetEmpId = requestedEmpId;
        }
        if (!targetEmpId) {
            res.status(422).json({
                success: false,
                error: {
                    code: 'VALIDATION_ERROR',
                    message: 'Employee identity could not be resolved from authenticated session.',
                    details: [],
                },
            });
            return;
        }
        const isSelfVerify = !requestedEmpId || (user.employeeId && requestedEmpId.toLowerCase() === user.employeeId.toLowerCase());
        if ((isSelfVerify && isCeoOrOwnerEmployee(user)) ||
            isCeoOrOwnerEmployee({ employeeId: targetEmpId })) {
            res.status(403).json({
                success: false,
                error: {
                    code: 'CEO_ATTENDANCE_EXEMPT',
                    message: 'CEO is the company owner and is exempt from face attendance verification.',
                    details: [],
                },
            });
            return;
        }
        const result = await attendanceRepository.verifyFace(targetEmpId, validated.facePhotoBase64);
        res.status(200).json({
            success: true,
            data: result,
        });
    }
    catch (err) {
        next(err);
    }
};
export const getTodaySummary = async (req, res, next) => {
    try {
        const summary = await attendanceRepository.getTodaySummary(undefined, req.tenant?.companyId || req.user?.company_id || 'company-a');
        res.status(200).json({
            success: true,
            data: summary,
        });
    }
    catch (err) {
        next(err);
    }
};
export const getShiftStatus = async (req, res, next) => {
    try {
        const requestedEmployeeId = req.query.employeeId?.trim();
        const user = req.user;
        const isPrivileged = Boolean(user &&
            ['Super Admin', 'CEO', 'HR Manager', 'HR Admin', 'Admin', 'HR', 'Department Manager', 'Department Head', 'ERP Administrator'].includes(user.role));
        if (user && !isPrivileged && requestedEmployeeId) {
            const ownCode = String(user.employeeId || '').trim().toLowerCase();
            const ownId = String(user.id || '').trim().toLowerCase();
            const reqLower = requestedEmployeeId.toLowerCase();
            if (reqLower !== ownCode && reqLower !== ownId) {
                res.status(403).json({
                    success: false,
                    error: {
                        code: 'FORBIDDEN',
                        message: 'Access denied: You can only view your own attendance shift status.',
                        details: [],
                    },
                });
                return;
            }
        }
        const employeeId = (isPrivileged ? requestedEmployeeId : undefined) || user?.employeeId || requestedEmployeeId;
        if (!employeeId) {
            res.status(422).json({
                success: false,
                error: {
                    code: 'VALIDATION_ERROR',
                    message: 'employeeId is required to check shift status',
                    details: [],
                },
            });
            return;
        }
        const status = await attendanceRepository.getShiftAttendanceStatus(employeeId, undefined, req.tenant?.companyId || user?.company_id || 'company-a');
        res.status(200).json({
            success: true,
            data: status,
        });
    }
    catch (err) {
        next(err);
    }
};
export const reportGpsDiagnostic = async (req, res, next) => {
    try {
        const parsed = gpsDiagnosticSchema.parse(req.body);
        const entry = recordGpsDiagnostic({
            ...parsed,
            employeeCode: parsed.employeeCode || req.user?.employeeId || 'EMP',
        });
        res.status(201).json({
            success: true,
            data: entry,
        });
    }
    catch (err) {
        next(err);
    }
};
export const getGpsDiagnostics = async (req, res, next) => {
    try {
        const user = req.user;
        const isAuthorized = user &&
            ['Super Admin', 'CEO', 'HR Manager', 'HR Admin', 'Admin', 'HR', 'ERP Administrator'].includes(user.role);
        if (!isAuthorized) {
            res.status(403).json({
                success: false,
                error: {
                    code: 'FORBIDDEN',
                    message: 'Only authorized HR administrators and developers can access GPS diagnostics.',
                },
            });
            return;
        }
        const limit = Number(req.query.limit || 50);
        res.status(200).json({
            success: true,
            data: getRecentGpsDiagnostics(limit),
        });
    }
    catch (err) {
        next(err);
    }
};
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isBlankPunchValue = (val) => {
    if (!val)
        return true;
    const clean = String(val).trim();
    return (!clean ||
        clean === '-' ||
        clean === '--:--' ||
        clean === '—' ||
        clean.toLowerCase().includes('missed') ||
        clean.toLowerCase().includes('progress') ||
        clean.toLowerCase() === 'none');
};
/**
 * Maps UI / API correction status labels to canonical PostgreSQL `hr_attendance_status` enum values:
 * ['Present', 'Absent', 'Late', 'Half Day', 'Work From Home', 'On Leave', 'Holiday', 'Week Off', 'Missing Punch']
 */
export const mapCorrectionStatusToDbEnum = (status) => {
    const s = String(status || '').trim();
    switch (s) {
        case 'MU':
        case 'Missed Punch':
        case 'Missed Punch-In':
        case 'Missed Punch-Out':
        case 'Missing Punch':
            return { dbStatus: 'Missing Punch', dbMethod: 'Manual Punch', lateStatus: 'N/A' };
        case 'Absent':
            return { dbStatus: 'Absent', dbMethod: 'Manual Punch', lateStatus: 'N/A' };
        case 'Unpaid Leave':
            return { dbStatus: 'Absent', dbMethod: 'Unpaid Leave', lateStatus: 'N/A' };
        case 'Paid Leave':
        case 'On Leave':
            return { dbStatus: 'On Leave', dbMethod: 'Manual Punch', lateStatus: 'N/A' };
        case 'Holiday':
            return { dbStatus: 'Holiday', dbMethod: 'Holiday', lateStatus: 'N/A' };
        case 'Week Off':
            return { dbStatus: 'Week Off', dbMethod: 'Holiday', lateStatus: 'N/A' };
        case 'Half Day':
            return { dbStatus: 'Half Day', dbMethod: 'Manual Punch', lateStatus: 'N/A' };
        case 'Work From Home':
            return { dbStatus: 'Work From Home', dbMethod: 'Manual Punch', lateStatus: 'On Time' };
        case 'Field Visit':
            return { dbStatus: 'Present', dbMethod: 'Field Visit', lateStatus: 'On Time' };
        case 'Late':
            return { dbStatus: 'Late', dbMethod: 'Manual Punch', lateStatus: 'Late (<30m)' };
        case 'Present':
        default:
            return { dbStatus: 'Present', dbMethod: 'Manual Punch', lateStatus: 'On Time' };
    }
};
export const correctAttendance = async (req, res, next) => {
    try {
        const user = req.user;
        if (!user) {
            res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Authentication required' } });
            return;
        }
        const isHrOrAdmin = ['Super Admin', 'CEO', 'HR Manager', 'HR Admin', 'Admin', 'HR'].includes(user.role);
        if (!isHrOrAdmin) {
            res.status(403).json({
                success: false,
                error: {
                    code: 'FORBIDDEN',
                    message: 'Access denied: Only HR or CEO administrators can correct attendance records.',
                },
            });
            return;
        }
        const validated = attendanceCorrectionSchema.parse(req.body);
        const emp = await employeeRepository.getEmployeeById(validated.employeeId, req.tenant?.companyId || user.company_id || 'company-a');
        if (!emp) {
            res.status(404).json({
                success: false,
                error: {
                    code: 'EMPLOYEE_NOT_FOUND',
                    message: `Employee with ID '${validated.employeeId}' not found.`,
                },
            });
            return;
        }
        const canonicalEmpId = emp.employeeId || emp.id;
        const employeeDbId = emp.id;
        const companyId = emp.companyId || emp.company_id || user.company_id || 'company-a';
        // 1. Fetch existing record(s) FIRST so partial edits preserve untouched valid fields
        //    and original raw punches are archived safely before any update.
        const existingRecResult = UUID_REGEX.test(String(employeeDbId || ''))
            ? await query(`SELECT * FROM public.attendance_records
           WHERE employee_id = $1::uuid
             AND (date = $2::date OR shift_date = $2::date)
           ORDER BY COALESCE(correction_version, 0) DESC NULLS LAST, updated_at DESC NULLS LAST, created_at DESC NULLS LAST`, [employeeDbId, validated.date]).catch(async () => query(`SELECT * FROM public.attendance_records
             WHERE employee_id = $1::uuid
               AND (date = $2::date OR shift_date = $2::date)
             ORDER BY updated_at DESC NULLS LAST, created_at DESC NULLS LAST`, [employeeDbId, validated.date]))
            : await query(`SELECT * FROM public.attendance_records
           WHERE employee_id::text = $1
             AND (date = $2::date OR shift_date = $2::date)
           ORDER BY updated_at DESC NULLS LAST, created_at DESC NULLS LAST`, [String(employeeDbId || canonicalEmpId), validated.date]);
        const existingRec = existingRecResult?.rows?.[0] || null;
        const hasDuplicateExistingRows = (existingRecResult?.rows?.length || 0) > 1;
        // Concurrency protection: reject stale overwrite if caller passed expectedCorrectionVersion
        const currentCorrectionVersion = Number(existingRec?.correction_version ?? 0);
        if (validated.expectedCorrectionVersion !== undefined &&
            existingRec &&
            currentCorrectionVersion > validated.expectedCorrectionVersion) {
            res.status(409).json({
                success: false,
                error: {
                    code: 'STALE_CORRECTION_VERSION',
                    message: 'A newer attendance correction has already been saved for this date. Reload and re-apply if needed.',
                    details: [{ currentCorrectionVersion, expectedCorrectionVersion: validated.expectedCorrectionVersion }],
                },
            });
            return;
        }
        let computedHours = validated.workingHours;
        // Partial-field preservation: undefined preserves existing punch; explicit null/"" clears it
        let rawCheckIn = validated.checkIn === undefined
            ? (existingRec?.check_in ? String(existingRec.check_in instanceof Date ? existingRec.check_in.toISOString() : existingRec.check_in) : null)
            : (isBlankPunchValue(validated.checkIn) ? null : String(validated.checkIn).trim());
        let rawCheckOut = validated.checkOut === undefined
            ? (existingRec?.check_out ? String(existingRec.check_out instanceof Date ? existingRec.check_out.toISOString() : existingRec.check_out) : null)
            : (isBlankPunchValue(validated.checkOut) ? null : String(validated.checkOut).trim());
        let cleanCheckIn = null;
        let cleanCheckOut = null;
        let otHours = validated.otHours !== undefined ? validated.otHours : Number(existingRec?.calculated_ot_hours ?? 0);
        let effectiveRequestedStatus = validated.status;
        const isRequestedMu = effectiveRequestedStatus === 'MU' ||
            effectiveRequestedStatus === 'Missed Punch' ||
            effectiveRequestedStatus === 'Missed Punch-In' ||
            effectiveRequestedStatus === 'Missed Punch-Out' ||
            effectiveRequestedStatus === 'Missing Punch';
        // If HR/CEO entered both valid Check-In and Check-Out times while status was still MU / Missing Punch,
        // automatically regularize to Present instead of discarding the entered times!
        if (isRequestedMu && rawCheckIn && rawCheckOut && validated.checkIn !== undefined && validated.checkOut !== undefined) {
            effectiveRequestedStatus = 'Present';
        }
        const isNonWorking = ['Absent', 'Holiday', 'Week Off', 'Paid Leave', 'On Leave', 'Unpaid Leave'].includes(effectiveRequestedStatus);
        const isFinalMu = effectiveRequestedStatus === 'MU' ||
            effectiveRequestedStatus === 'Missed Punch' ||
            effectiveRequestedStatus === 'Missed Punch-In' ||
            effectiveRequestedStatus === 'Missed Punch-Out' ||
            effectiveRequestedStatus === 'Missing Punch';
        if (isNonWorking) {
            cleanCheckIn = null;
            cleanCheckOut = null;
            computedHours = 0;
            otHours = 0;
        }
        else if (isFinalMu) {
            if (effectiveRequestedStatus === 'Missed Punch-In' && validated.checkIn === undefined) {
                rawCheckIn = null;
            }
            if (effectiveRequestedStatus === 'Missed Punch-Out' && validated.checkOut === undefined) {
                rawCheckOut = null;
            }
            if (rawCheckIn) {
                const parsedIn = parseTimeOrIsoInTimezone(rawCheckIn, validated.date);
                if (!parsedIn) {
                    res.status(422).json({
                        success: false,
                        error: {
                            code: 'INVALID_TIMESTAMPS',
                            message: `Invalid check-in time format: '${rawCheckIn}'.`,
                        },
                    });
                    return;
                }
                cleanCheckIn = parsedIn.instant.toISOString();
            }
            else {
                cleanCheckIn = null;
            }
            if (rawCheckOut) {
                const parsedOut = parseTimeOrIsoInTimezone(rawCheckOut, validated.date);
                if (!parsedOut) {
                    res.status(422).json({
                        success: false,
                        error: {
                            code: 'INVALID_TIMESTAMPS',
                            message: `Invalid check-out time format: '${rawCheckOut}'.`,
                        },
                    });
                    return;
                }
                cleanCheckOut = parsedOut.instant.toISOString();
            }
            else {
                cleanCheckOut = null;
            }
            computedHours = 0;
            otHours = 0;
        }
        else if (rawCheckIn && rawCheckOut) {
            const shiftForOt = await shiftRepository
                .resolveEmployeeShift(emp, validated.date, companyId)
                .catch(() => null);
            const fallbackPaidHours = shiftForOt && Number(shiftForOt.workingHours) > 0 ? Number(shiftForOt.workingHours) : 9;
            const otPolicyCtx = await loadBackendOvertimePolicyContext({ query }, emp, validated.date, fallbackPaidHours);
            const effectiveBreakMinutes = validated.breakDurationMinutes !== undefined
                ? Math.max(0, Math.round(Number(validated.breakDurationMinutes) || 0))
                : Math.max(0, Math.round(Number(shiftForOt?.breakDurationMins ?? 0) || 0));
            const session = resolveOvernightAttendanceSession({
                attendanceDate: validated.date,
                checkIn: rawCheckIn,
                checkOut: rawCheckOut,
                unpaidBreakMinutes: effectiveBreakMinutes,
                deductBreakAlways: validated.breakDurationMinutes !== undefined && effectiveBreakMinutes > 0,
                allowAutoRollSameDateIsoCheckOut: true,
                otThresholdHours: otPolicyCtx.paidWorkingHours,
                otEligibleAfterMinutes: otPolicyCtx.eligibilityMinutes,
                roundToNearest30Minutes: otPolicyCtx.roundToNearest30Minutes,
                otEligible: otPolicyCtx.eligible,
                enforceDailyOtCap: otPolicyCtx.enforceDailyOtCap,
                maxDailyOtHours: otPolicyCtx.maxDailyOtHours,
            });
            if (!session.isValid) {
                res.status(422).json({
                    success: false,
                    error: {
                        code: 'INVALID_TIMESTAMPS',
                        message: session.errorMessage || 'Check-out time cannot be earlier than check-in time.',
                    },
                });
                return;
            }
            cleanCheckIn = session.checkInIso;
            cleanCheckOut = session.checkOutIso;
            if (computedHours === undefined || computedHours <= 0) {
                computedHours = session.workingHours;
            }
            if (validated.otHours !== undefined) {
                otHours = validated.otHours;
            }
            else {
                otHours = session.otHours;
            }
        }
        else {
            if (rawCheckIn) {
                const parsedIn = parseTimeOrIsoInTimezone(rawCheckIn, validated.date);
                if (!parsedIn) {
                    res.status(422).json({
                        success: false,
                        error: {
                            code: 'INVALID_TIMESTAMPS',
                            message: `Invalid check-in time format: '${rawCheckIn}'.`,
                        },
                    });
                    return;
                }
                cleanCheckIn = parsedIn.instant.toISOString();
            }
            if (rawCheckOut) {
                const parsedOut = parseTimeOrIsoInTimezone(rawCheckOut, validated.date);
                if (!parsedOut) {
                    res.status(422).json({
                        success: false,
                        error: {
                            code: 'INVALID_TIMESTAMPS',
                            message: `Invalid check-out time format: '${rawCheckOut}'.`,
                        },
                    });
                    return;
                }
                cleanCheckOut = parsedOut.instant.toISOString();
            }
            if (effectiveRequestedStatus === 'Half Day' && (!computedHours || computedHours <= 0)) {
                computedHours = 4.0;
            }
        }
        let { dbStatus, dbMethod, lateStatus } = mapCorrectionStatusToDbEnum(effectiveRequestedStatus);
        let lateDurationMinutes = 0;
        let earlyCheckoutMinutes = 0;
        let resolvedShift = null;
        let effectivePolicy = null;
        let allShiftsForRerank = [];
        // 2. Authoritative Shift + Grace Punctuality Re-evaluation for working attendance
        const isWorkingPunctualityStatus = !isNonWorking &&
            !isFinalMu &&
            effectiveRequestedStatus !== 'Half Day';
        if (isWorkingPunctualityStatus && cleanCheckIn) {
            try {
                const methodPolicy = resolveAuthoritativeEmployeeAttendanceMethod(emp);
                const isFlexibleOrTracking = Boolean(methodPolicy &&
                    (methodPolicy.canonical === 'FLEXIBLE' ||
                        methodPolicy.canonical === 'TRACKING_FIELD' ||
                        methodPolicy.canonical === 'EXEMPT'));
                allShiftsForRerank = await shiftRepository.getShifts(companyId, validated.date).catch(() => []);
                // Preserve historical shift_id already stamped on this date's attendance record (or sibling duplicate row)
                // so later shift reassignments do not retroactively distort punctuality on earlier dates.
                const recordedShiftIdOnDate = existingRec?.shift_id ||
                    (existingRecResult?.rows || []).find((r) => r?.shift_id)?.shift_id ||
                    null;
                const recordedShiftMatch = recordedShiftIdOnDate
                    ? allShiftsForRerank.find((s) => String(s.id) === String(recordedShiftIdOnDate))
                    : null;
                resolvedShift =
                    recordedShiftMatch ||
                        (await shiftRepository.resolveEmployeeShift(emp, validated.date, companyId).catch(() => null));
                const activePolicies = await loadActiveLatePoliciesFromDb(undefined, companyId).catch(() => []);
                effectivePolicy = resolveEffectiveLatePolicyForEmployee(activePolicies, emp, resolvedShift);
                if (isFlexibleOrTracking || validated.waiveLate === true) {
                    lateDurationMinutes = 0;
                    lateStatus = 'On Time';
                    if (dbStatus === 'Late') {
                        dbStatus = 'Present';
                    }
                }
                else {
                    const shiftStartStr = resolvedShift?.startTime ? String(resolvedShift.startTime).slice(0, 5) : '09:00';
                    const parsedShiftStart = parseTimeOrIsoInTimezone(shiftStartStr, validated.date);
                    const checkInInstant = new Date(cleanCheckIn);
                    if (parsedShiftStart && !Number.isNaN(checkInInstant.getTime())) {
                        const priorLateCount = UUID_REGEX.test(String(employeeDbId || ''))
                            ? await countEmployeeMonthlyLateOccurrences(employeeDbId, validated.date).catch(() => 0)
                            : 0;
                        const punctuality = evaluateCheckInPunctualityAndPenalty({
                            checkInTime: checkInInstant,
                            shiftStartDateTime: parsedShiftStart.instant,
                            policy: effectivePolicy,
                            previousMonthlyLateCount: priorLateCount,
                        });
                        if (!punctuality.isLate) {
                            // Corrected punch-in is ON TIME / within grace: automatically clear Late status & minutes!
                            lateDurationMinutes = 0;
                            lateStatus = punctuality.isWithinGrace ? 'Within Grace' : 'On Time';
                            if (dbStatus === 'Late') {
                                dbStatus = 'Present';
                            }
                        }
                        else {
                            lateDurationMinutes = punctuality.lateDurationMinutes;
                            lateStatus = punctuality.lateStatus;
                            if (dbStatus === 'Present' || dbStatus === 'Late') {
                                dbStatus = 'Late';
                            }
                        }
                    }
                }
                // Preserve independent early-departure consequence when check-out is before shift end
                if (cleanCheckOut && resolvedShift?.endTime) {
                    const shiftEndStr = String(resolvedShift.endTime).slice(0, 5);
                    const shiftStartStr = resolvedShift?.startTime ? String(resolvedShift.startTime).slice(0, 5) : '09:00';
                    const parsedStart = parseTimeOrIsoInTimezone(shiftStartStr, validated.date);
                    const parsedEnd = parseTimeOrIsoInTimezone(shiftEndStr, validated.date);
                    if (parsedStart && parsedEnd) {
                        let shiftEndMs = parsedEnd.instant.getTime();
                        if (shiftEndMs <= parsedStart.instant.getTime()) {
                            shiftEndMs += 24 * 60 * 60_000; // overnight shift end
                        }
                        const outMs = new Date(cleanCheckOut).getTime();
                        if (outMs < shiftEndMs) {
                            earlyCheckoutMinutes = Math.max(0, Math.round((shiftEndMs - outMs) / 60_000));
                        }
                    }
                }
            }
            catch (evalErr) {
                console.warn('[correctAttendance] Shift/late re-evaluation notice:', evalErr?.message || evalErr);
            }
        }
        else if (dbStatus === 'Late') {
            lateDurationMinutes = Number(existingRec?.late_duration_minutes ?? 1);
        }
        else {
            lateDurationMinutes = 0;
        }
        const oldValues = existingRec
            ? {
                status: existingRec.status,
                checkIn: existingRec.check_in,
                checkOut: existingRec.check_out,
                workingHours: existingRec.working_hours,
                lateStatus: existingRec.late_status,
                lateDurationMinutes: Number(existingRec.late_duration_minutes ?? 0),
                earlyCheckoutMinutes: Number(existingRec.early_checkout_minutes ?? 0),
                correctionVersion: currentCorrectionVersion,
            }
            : null;
        const nextCorrectionVersion = currentCorrectionVersion + 1;
        const correctedAtIso = new Date().toISOString();
        const originalCheckInVal = existingRec?.original_check_in ?? existingRec?.check_in ?? null;
        const originalCheckOutVal = existingRec?.original_check_out ?? existingRec?.check_out ?? null;
        const originalStatusVal = existingRec?.original_status ?? existingRec?.status ?? null;
        // Preserve structured JSON notes without corrupting existing GPS/location/method metadata
        let mergedNotesObj = {};
        if (existingRec?.notes && typeof existingRec.notes === 'string') {
            const trimmed = existingRec.notes.trim();
            if (trimmed.startsWith('{')) {
                try {
                    mergedNotesObj = JSON.parse(trimmed);
                }
                catch {
                    mergedNotesObj = { legacyNotes: trimmed };
                }
            }
            else if (trimmed) {
                mergedNotesObj = { legacyNotes: trimmed };
            }
        }
        const existingHistory = Array.isArray(mergedNotesObj.correctionHistory) ? mergedNotesObj.correctionHistory : [];
        const notePayload = JSON.stringify({
            ...mergedNotesObj,
            lateDurationMinutes,
            earlyCheckoutMinutes,
            lateStatus,
            isCorrected: true,
            correctionVersion: nextCorrectionVersion,
            correctedBy: user.email,
            correctedAt: correctedAtIso,
            correctionReason: validated.reason,
            originalCheckIn: originalCheckInVal,
            originalCheckOut: originalCheckOutVal,
            originalStatus: originalStatusVal,
            waiveLate: Boolean(validated.waiveLate),
            shiftName: resolvedShift?.shiftName || mergedNotesObj.shiftName,
            shiftStartTime: resolvedShift?.startTime || mergedNotesObj.shiftStartTime,
            gracePeriodMins: effectivePolicy?.graceTimeMinutes ?? mergedNotesObj.gracePeriodMins,
            correctionHistory: [
                ...existingHistory.slice(-19),
                {
                    revision: nextCorrectionVersion,
                    actor: user.email,
                    role: user.role,
                    at: correctedAtIso,
                    reason: validated.reason,
                    oldStatus: oldValues?.status ?? null,
                    newStatus: dbStatus,
                    oldCheckIn: oldValues?.checkIn ?? null,
                    newCheckIn: cleanCheckIn,
                    oldCheckOut: oldValues?.checkOut ?? null,
                    newCheckOut: cleanCheckOut,
                    oldLateMinutes: oldValues?.lateDurationMinutes ?? 0,
                    newLateMinutes: lateDurationMinutes,
                },
            ],
        });
        let hasCorrCols = false;
        try {
            const hasColFn = dbConfig['hasDatabaseColumn'];
            if (typeof hasColFn === 'function') {
                hasCorrCols = await hasColFn('attendance_records', 'is_corrected').catch(() => false);
            }
        }
        catch {
            hasCorrCols = false;
        }
        const resolvedShiftUuid = resolvedShift?.id && UUID_REGEX.test(String(resolvedShift.id)) ? resolvedShift.id : null;
        // Guard against legacy duplicate attendance_records rows on the same date:
        // If another sibling row on (employee_id, shift_date) already owns resolvedShiftUuid,
        // either target that row or avoid mutating shift_id into a UNIQUE (employee_id, shift_id, shift_date) collision.
        const existingRowsList = existingRecResult?.rows || [];
        let targetExistingRec = existingRec;
        let safeShiftUuidForUpdate = resolvedShiftUuid;
        if (existingRec && existingRowsList.length > 1 && resolvedShiftUuid) {
            const siblingWithShift = existingRowsList.find((r) => r.id !== existingRec.id && String(r.shift_id || '') === String(resolvedShiftUuid));
            if (siblingWithShift) {
                if (Number(existingRec.correction_version ?? 0) === 0 && !existingRec.is_corrected) {
                    // Prefer updating the sibling row that already owns the canonical shift_id
                    targetExistingRec = siblingWithShift;
                }
                else {
                    // Keep existingRec's current shift_id to avoid 23505 unique_employee_shift_date collision
                    safeShiftUuidForUpdate = null;
                }
            }
        }
        let updatedRecord = null;
        if (targetExistingRec) {
            const updateResult = hasCorrCols
                ? await query(`UPDATE public.attendance_records
             SET status = $1::hr_attendance_status,
                 check_in = $2::timestamptz,
                 check_out = $3::timestamptz,
                 working_hours = $4,
                 calculated_ot_hours = $5,
                 late_status = $6,
                 late_duration_minutes = $7,
                 early_checkout_minutes = $8,
                 method = $9,
                 notes = $10,
                 shift_id = COALESCE($11::uuid, shift_id),
                 original_check_in = COALESCE(original_check_in, $12::timestamptz),
                 original_check_out = COALESCE(original_check_out, $13::timestamptz),
                 original_status = COALESCE(original_status, $14),
                 is_corrected = TRUE,
                 is_finalized = TRUE,
                 correction_version = $15,
                 corrected_by = $16,
                 corrected_at = NOW(),
                 correction_reason = $17,
                 updated_at = NOW()
             WHERE id = $18::uuid
             RETURNING *`, [
                    dbStatus,
                    cleanCheckIn,
                    cleanCheckOut,
                    computedHours || 0,
                    otHours,
                    lateStatus,
                    lateDurationMinutes,
                    earlyCheckoutMinutes,
                    dbMethod,
                    notePayload,
                    safeShiftUuidForUpdate,
                    originalCheckInVal,
                    originalCheckOutVal,
                    originalStatusVal,
                    nextCorrectionVersion,
                    user.email,
                    validated.reason,
                    targetExistingRec.id,
                ])
                : await query(`UPDATE public.attendance_records
             SET status = $1::hr_attendance_status,
                 check_in = $2::timestamptz,
                 check_out = $3::timestamptz,
                 working_hours = $4,
                 calculated_ot_hours = $5,
                 late_status = $6,
                 late_duration_minutes = $7,
                 method = $8,
                 notes = $9,
                 updated_at = NOW()
             WHERE id = $10::uuid
             RETURNING *`, [
                    dbStatus,
                    cleanCheckIn,
                    cleanCheckOut,
                    computedHours || 0,
                    otHours,
                    lateStatus,
                    lateDurationMinutes,
                    dbMethod,
                    notePayload,
                    targetExistingRec.id,
                ]);
            updatedRecord = updateResult.rows[0];
            // Remove any duplicate attendance rows for the same employee & date so stale Holiday/Absent rows never shadow this correction
            if (hasDuplicateExistingRows && UUID_REGEX.test(String(employeeDbId || ''))) {
                try {
                    await query(`DELETE FROM public.attendance_records
              WHERE employee_id = $1::uuid
                AND (date = $2::date OR shift_date = $2::date)
                AND id <> $3::uuid`, [employeeDbId, validated.date, existingRec.id]);
                }
                catch (dedupeErr) {
                    console.warn('[correctAttendance] Duplicate cleanup notice:', dedupeErr?.message || dedupeErr);
                }
            }
        }
        else {
            const insertResult = hasCorrCols
                ? await query(`INSERT INTO public.attendance_records (
               id, employee_id, date, shift_date, status, check_in, check_out, working_hours, calculated_ot_hours,
               late_status, late_duration_minutes, early_checkout_minutes, method, notes, shift_id,
               is_corrected, is_finalized, correction_version, corrected_by, corrected_at, correction_reason,
               created_at, updated_at
             ) VALUES (
               gen_random_uuid(), $1::uuid, $2::date, $2::date, $3::hr_attendance_status, $4::timestamptz, $5::timestamptz,
               $6, $7, $8, $9, $10, $11, $12, $13::uuid,
               TRUE, TRUE, $14, $15, NOW(), $16, NOW(), NOW()
             ) RETURNING *`, [
                    employeeDbId,
                    validated.date,
                    dbStatus,
                    cleanCheckIn,
                    cleanCheckOut,
                    computedHours || 0,
                    otHours,
                    lateStatus,
                    lateDurationMinutes,
                    earlyCheckoutMinutes,
                    dbMethod,
                    notePayload,
                    resolvedShiftUuid,
                    nextCorrectionVersion,
                    user.email,
                    validated.reason,
                ])
                : await query(`INSERT INTO public.attendance_records (
               id, employee_id, date, shift_date, status, check_in, check_out, working_hours, calculated_ot_hours,
               late_status, late_duration_minutes, method, notes, created_at, updated_at
             ) VALUES (
               gen_random_uuid(), $1::uuid, $2::date, $2::date, $3::hr_attendance_status, $4::timestamptz, $5::timestamptz,
               $6, $7, $8, $9, $10, $11, NOW(), NOW()
             ) RETURNING *`, [
                    employeeDbId,
                    validated.date,
                    dbStatus,
                    cleanCheckIn,
                    cleanCheckOut,
                    computedHours || 0,
                    otHours,
                    lateStatus,
                    lateDurationMinutes,
                    dbMethod,
                    notePayload,
                ]);
            updatedRecord = insertResult.rows[0];
        }
        if (!updatedRecord) {
            res.status(500).json({
                success: false,
                error: {
                    code: 'ATTENDANCE_PERSIST_FAILED',
                    message: 'Attendance correction could not be persisted to the database.',
                },
            });
            return;
        }
        const newValues = {
            status: updatedRecord.status || dbStatus,
            checkIn: updatedRecord.check_in ?? cleanCheckIn,
            checkOut: updatedRecord.check_out ?? cleanCheckOut,
            workingHours: Number(updatedRecord.working_hours ?? computedHours ?? 0),
            otHours: Number(updatedRecord.calculated_ot_hours ?? otHours ?? 0),
            lateStatus: updatedRecord.late_status || lateStatus,
            lateDurationMinutes: Number(updatedRecord.late_duration_minutes ?? lateDurationMinutes),
            earlyCheckoutMinutes: Number(updatedRecord.early_checkout_minutes ?? earlyCheckoutMinutes),
            correctionVersion: nextCorrectionVersion,
        };
        // 3. Post-commit period-wide late re-ranking & payroll lifecycle propagation (only on real DB)
        let rerankSummary = null;
        let payrollImpact = null;
        if (hasCorrCols && UUID_REGEX.test(String(employeeDbId || ''))) {
            try {
                if (!effectivePolicy) {
                    const activePolicies = await loadActiveLatePoliciesFromDb(undefined, companyId).catch(() => []);
                    allShiftsForRerank = allShiftsForRerank.length
                        ? allShiftsForRerank
                        : await shiftRepository.getShifts(companyId, validated.date).catch(() => []);
                    resolvedShift = resolvedShift || await shiftRepository.resolveEmployeeShift(emp, validated.date, companyId).catch(() => null);
                    effectivePolicy = resolveEffectiveLatePolicyForEmployee(activePolicies, emp, resolvedShift);
                }
                rerankSummary = await rerankEmployeeMonthlyLateRecords({
                    employeeUuid: employeeDbId,
                    employee: emp,
                    yearMonth: validated.date.slice(0, 7),
                    policy: effectivePolicy,
                    shifts: allShiftsForRerank,
                    assignedShift: resolvedShift,
                });
            }
            catch (rerankErr) {
                console.warn('[correctAttendance] Monthly late re-rank notice:', rerankErr?.message || rerankErr);
            }
            // Propagate to affected payroll period (Draft -> auto-recalculate; Processed/Approved -> mark needs_recalculation; Paid -> adjustment diff)
            try {
                const [yrStr, moStr] = validated.date.split('-');
                const corrYear = Number(yrStr);
                const corrMonth = Number(moStr);
                const { payrollService } = await import('../services/payrollService.js');
                if (typeof payrollService.handleAttendanceCorrectionImpact === 'function') {
                    payrollImpact = await payrollService.handleAttendanceCorrectionImpact({
                        employeeId: canonicalEmpId,
                        employeeUuid: employeeDbId,
                        payrollMonth: corrMonth,
                        payrollYear: corrYear,
                        actorEmail: user.email,
                        reason: `Attendance correction on ${validated.date}: ${validated.reason}`,
                        correctionVersion: nextCorrectionVersion,
                    });
                }
            }
            catch (payErr) {
                console.warn('[correctAttendance] Payroll propagation notice:', payErr?.message || payErr);
            }
            // Record dedicated append-only attendance_correction_audit_logs entry
            try {
                await query(`INSERT INTO public.attendance_correction_audit_logs (
             attendance_record_id, employee_id, employee_code, attendance_date, revision_number,
             actor_email, actor_role, reason, old_values, new_values, payroll_impact
           ) VALUES ($1::uuid, $2::uuid, $3, $4::date, $5, $6, $7, $8, $9::jsonb, $10::jsonb, $11::jsonb)`, [
                    updatedRecord.id || null,
                    employeeDbId,
                    canonicalEmpId,
                    validated.date,
                    nextCorrectionVersion,
                    user.email,
                    user.role,
                    validated.reason,
                    JSON.stringify(oldValues || {}),
                    JSON.stringify(newValues),
                    JSON.stringify(payrollImpact || {}),
                ]);
            }
            catch {
                // Optional table before Migration 043
            }
        }
        // Record audit trail in auth_audit_logs
        try {
            await auditRepository.recordLog('ATTENDANCE_CORRECTION', canonicalEmpId, user.email, {
                targetEmployeeId: canonicalEmpId,
                date: validated.date,
                reason: validated.reason,
                editor: user.email,
                role: user.role,
                revision: nextCorrectionVersion,
                oldValues,
                newValues,
                payrollImpact,
            });
        }
        catch (auditErr) {
            console.warn('[correctAttendance] Error recording audit log:', auditErr?.message || auditErr);
        }
        res.status(200).json({
            success: true,
            message: `Attendance for employee ${canonicalEmpId} on ${validated.date} corrected successfully.`,
            data: {
                record: updatedRecord,
                effectiveLateness: {
                    status: newValues.status,
                    lateStatus: newValues.lateStatus,
                    lateDurationMinutes: newValues.lateDurationMinutes,
                    earlyCheckoutMinutes: newValues.earlyCheckoutMinutes,
                    remainingMonthlyLateCount: rerankSummary?.remainingLateCount ?? null,
                    correctionVersion: nextCorrectionVersion,
                },
                payrollImpact,
                audit: {
                    fieldChanged: `Attendance Correction (${oldValues?.status || 'None'} -> ${newValues.status})`,
                    oldValue: oldValues
                        ? `Status: ${oldValues.status}, In: ${oldValues.checkIn || '-'}, Out: ${oldValues.checkOut || '-'}, LateMins: ${oldValues.lateDurationMinutes}`
                        : 'No Previous Record',
                    newValue: `Status: ${newValues.status}, In: ${newValues.checkIn || '-'}, Out: ${newValues.checkOut || '-'}, LateMins: ${newValues.lateDurationMinutes}, Hours: ${newValues.workingHours}`,
                    reason: validated.reason,
                    changedBy: user.email,
                    timestamp: correctedAtIso,
                    revision: nextCorrectionVersion,
                },
            },
        });
    }
    catch (err) {
        next(err);
    }
};
//# sourceMappingURL=attendanceController.js.map