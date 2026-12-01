// ==============================================================================
// BUSINZ Enterprise HRMS — Authoritative Attendance Verification Method Service
// Single source of truth for normalizing and enforcing employee attendance modes.
// NEVER derive geofence bypass or tracking authority from untrusted client payloads.
// ==============================================================================

export type CanonicalAttendanceMethod =
  | 'FACE_ATTENDANCE'
  | 'BIOMETRIC_FINGERPRINT'
  | 'FLEXIBLE'
  | 'TRACKING_FIELD'
  | 'EXEMPT';

export type StoredAttendanceMethodLabel =
  | 'Face Attendance'
  | 'Biometric Fingerprint'
  | 'Flexible'
  | 'Tracking Field'
  | 'Exempt';

export interface AttendanceMethodPolicy {
  canonical: CanonicalAttendanceMethod;
  /** Canonical persisted/display label returned by APIs */
  label: StoredAttendanceMethodLabel;
  /** Whether the office geofence (e.g. 300m radius) applies by default */
  officeGeofenceRequired: boolean;
  /** Whether valid GPS coordinates from any location are allowed without office geofence */
  allowAnyValidGps: boolean;
  /** Whether continuous duty-time GPS route tracking runs between Punch In and Punch Out */
  dutyTrackingRequired: boolean;
  /** Whether a fresh face photo capture is required by default */
  facePhotoRequired: boolean;
  /** Whether valid GPS coordinates are strictly mandatory on Punch In / Punch Out */
  gpsCoordinatesMandatory: boolean;
  /** Whether the 3-hour pre-shift early check-in gate is bypassed */
  bypassShiftWindow: boolean;
}

const POLICIES: Record<CanonicalAttendanceMethod, AttendanceMethodPolicy> = {
  FACE_ATTENDANCE: {
    canonical: 'FACE_ATTENDANCE',
    label: 'Face Attendance',
    officeGeofenceRequired: true,
    allowAnyValidGps: false,
    dutyTrackingRequired: false,
    facePhotoRequired: true,
    gpsCoordinatesMandatory: false, // Mandatory when company geofence is enabled
    bypassShiftWindow: false,
  },
  BIOMETRIC_FINGERPRINT: {
    canonical: 'BIOMETRIC_FINGERPRINT',
    label: 'Biometric Fingerprint',
    officeGeofenceRequired: false,
    allowAnyValidGps: false,
    dutyTrackingRequired: false,
    facePhotoRequired: false,
    gpsCoordinatesMandatory: false,
    bypassShiftWindow: false,
  },
  FLEXIBLE: {
    canonical: 'FLEXIBLE',
    label: 'Flexible',
    officeGeofenceRequired: false,
    allowAnyValidGps: true,
    dutyTrackingRequired: false,
    facePhotoRequired: true,
    gpsCoordinatesMandatory: true,
    bypassShiftWindow: true,
  },
  TRACKING_FIELD: {
    canonical: 'TRACKING_FIELD',
    label: 'Tracking Field',
    officeGeofenceRequired: false,
    allowAnyValidGps: true,
    dutyTrackingRequired: true,
    facePhotoRequired: true,
    gpsCoordinatesMandatory: true,
    bypassShiftWindow: true,
  },
  EXEMPT: {
    canonical: 'EXEMPT',
    label: 'Exempt',
    officeGeofenceRequired: false,
    allowAnyValidGps: false,
    dutyTrackingRequired: false,
    facePhotoRequired: false,
    gpsCoordinatesMandatory: false,
    bypassShiftWindow: true,
  },
};

export const ALLOWED_ATTENDANCE_METHOD_INPUTS = [
  'Face Attendance',
  'Face Scan',
  'Face Recognition',
  'FACE_ATTENDANCE',
  'Biometric Fingerprint',
  'Biometric',
  'Biometric Device',
  'BIOMETRIC_FINGERPRINT',
  'Flexible',
  'FLEXIBLE',
  'Tracking Field',
  'Tracking Field (NEW)',
  'TRACKING_FIELD',
  'Exempt',
  'EXEMPT',
] as const;

export function isValidAttendanceMethodInput(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  const normalized = raw.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!normalized) return false;
  return (
    normalized === 'face attendance' ||
    normalized === 'face scan' ||
    normalized === 'face recognition' ||
    normalized === 'face_attendance' ||
    normalized === 'biometric fingerprint' ||
    normalized === 'biometric' ||
    normalized === 'biometric device' ||
    normalized === 'biometric_fingerprint' ||
    normalized === 'flexible' ||
    normalized === 'daily field work' ||
    normalized === 'tracking field' ||
    normalized === 'tracking field (new)' ||
    normalized === 'tracking_field' ||
    normalized === 'permanent field' ||
    normalized === 'exempt'
  );
}

/**
 * Normalizes any legacy or UI attendance verification method string into a canonical policy.
 * Defaults safely to FACE_ATTENDANCE (most restrictive office rule) if unknown or missing.
 */
export function resolveAttendanceMethodPolicy(raw?: unknown): AttendanceMethodPolicy {
  const clean = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');

  if (
    clean === 'tracking field' ||
    clean === 'tracking field (new)' ||
    clean === 'tracking_field' ||
    clean === 'permanent field' ||
    clean.includes('tracking field')
  ) {
    return POLICIES.TRACKING_FIELD;
  }

  if (
    clean === 'flexible' ||
    clean === 'daily field work' ||
    clean === 'flexible attendance'
  ) {
    return POLICIES.FLEXIBLE;
  }

  if (
    clean === 'biometric fingerprint' ||
    clean === 'biometric' ||
    clean === 'biometric device' ||
    clean === 'biometric_fingerprint'
  ) {
    return POLICIES.BIOMETRIC_FINGERPRINT;
  }

  if (clean === 'exempt') {
    return POLICIES.EXEMPT;
  }

  return POLICIES.FACE_ATTENDANCE;
}

/**
 * Normalizes an attendance method string for authoritative storage in PostgreSQL
 * `employees.attendance_method` and `profile_data.attendanceMethod`.
 */
export function normalizeStoredAttendanceMethod(raw?: unknown): StoredAttendanceMethodLabel {
  return resolveAttendanceMethodPolicy(raw).label;
}

/**
 * Extracts and resolves the authoritative attendance verification method strictly
 * from a PostgreSQL employee record (NEVER from an untrusted client punch request).
 */
export function resolveAuthoritativeEmployeeAttendanceMethod(
  employee: {
    attendance_method?: string | null;
    attendanceMethod?: string | null;
    profile_data?: Record<string, any> | null;
  } | null | undefined
): AttendanceMethodPolicy {
  if (!employee) {
    return POLICIES.FACE_ATTENDANCE;
  }
  const raw =
    (typeof employee.attendance_method === 'string' && employee.attendance_method.trim()
      ? employee.attendance_method
      : undefined) ||
    (typeof employee.attendanceMethod === 'string' && employee.attendanceMethod.trim()
      ? employee.attendanceMethod
      : undefined) ||
    (typeof employee.profile_data?.attendanceMethod === 'string' &&
    employee.profile_data.attendanceMethod.trim()
      ? employee.profile_data.attendanceMethod
      : undefined);

  return resolveAttendanceMethodPolicy(raw);
}
